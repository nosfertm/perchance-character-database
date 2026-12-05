-- ---------------------------------------------------------------------------
-- Incremental catalog sync for the Cloudflare Worker
--
-- Before: the Worker downloaded the whole catalog (~380 KB gzip) every hour,
-- even when nothing changed, and any new click or favorite changed it.
-- Now, every 5 minutes, it calls get_catalog_stats(since), which returns:
--   content_version  changes only when catalog content changes (characters,
--                    tags, categories); the Worker downloads the full catalog
--                    only then (plus once a day as a safety net)
--   stats            {id: [chat, download, favorites, trend]} for the
--                    characters whose counters changed after `since`
--
-- How changes are tracked:
--   catalog_meta.content_changed_at  bumped by triggers on characters (only
--                                    when a non-counter column changes),
--                                    character_tags, tags and categories
--   characters.stats_changed_at      set when a counter column changes, or a
--                                    favorite of the character is added/removed
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test edits undo themselves.
-- ---------------------------------------------------------------------------

begin;

-- 1. Change markers -----------------------------------------------------------

create table if not exists public.catalog_meta (
    id                 boolean primary key default true check (id),
    content_changed_at timestamptz not null default clock_timestamp()
);
insert into public.catalog_meta default values on conflict do nothing;

alter table public.catalog_meta enable row level security;
revoke all on public.catalog_meta from public, anon, authenticated;
grant all on public.catalog_meta to service_role;

alter table public.characters
    add column if not exists stats_changed_at timestamptz not null default clock_timestamp();
create index if not exists characters_stats_changed_at_idx on public.characters (stats_changed_at);


-- 2. Triggers -----------------------------------------------------------------

-- clock_timestamp(), not now(): two changes in the same transaction still differ,
-- and a long transaction does not stamp its changes in the past

create or replace function public.bump_catalog_content()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.catalog_meta set content_changed_at = clock_timestamp();
    return null;
end;
$$;

-- Counters (and bookkeeping columns) do not change the catalog content
create or replace function public.track_character_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    not_content constant text[] := array[
        'global_chat_clicks', 'global_download_clicks', 'global_favorites_count', 'global_trend_score',
        'global_page_access', 'global_shapeshifter_pulls', 'last_trend_update', 'updated_at', 'stats_changed_at'
    ];
begin
    if (to_jsonb(new) - not_content) is distinct from (to_jsonb(old) - not_content) then
        update public.catalog_meta set content_changed_at = clock_timestamp();
    end if;

    if new.global_chat_clicks       is distinct from old.global_chat_clicks
       or new.global_download_clicks is distinct from old.global_download_clicks
       or new.global_favorites_count is distinct from old.global_favorites_count
       or new.global_trend_score     is distinct from old.global_trend_score then
        new.stats_changed_at := clock_timestamp();
    end if;
    return new;
end;
$$;

-- The favorites count may be computed from user_favorites, so mark it here too
create or replace function public.track_favorite_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.characters
    set stats_changed_at = clock_timestamp()
    where id = coalesce(new.character_id, old.character_id);
    return null;
end;
$$;

revoke all on function public.bump_catalog_content()    from public, anon, authenticated;
revoke all on function public.track_character_changes() from public, anon, authenticated;
revoke all on function public.track_favorite_changes()  from public, anon, authenticated;

create or replace trigger characters_track_changes
    before update on public.characters
    for each row execute function public.track_character_changes();

create or replace trigger characters_catalog_content
    after insert or delete or truncate on public.characters
    for each statement execute function public.bump_catalog_content();

create or replace trigger character_tags_catalog_content
    after insert or update or delete or truncate on public.character_tags
    for each statement execute function public.bump_catalog_content();

create or replace trigger tags_catalog_content
    after insert or update or delete or truncate on public.tags
    for each statement execute function public.bump_catalog_content();

create or replace trigger categories_catalog_content
    after insert or update or delete or truncate on public.categories
    for each statement execute function public.bump_catalog_content();

create or replace trigger user_favorites_stats
    after insert or delete on public.user_favorites
    for each row execute function public.track_favorite_changes();


-- 3. What the Worker calls ----------------------------------------------------

-- p_since null: every character. The counters come from get_catalog, so they
-- always match the catalog (same visibility rules, same favorites count).
create or replace function public.get_catalog_stats(p_since timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    stats jsonb := '{}'::jsonb;
begin
    if p_since is null or exists (select 1 from public.characters where stats_changed_at > p_since) then
        select coalesce(jsonb_object_agg(c ->> 'id', jsonb_build_array(
                   coalesce((c ->> 'chat_clicks')::numeric, 0),
                   coalesce((c ->> 'download_clicks')::numeric, 0),
                   coalesce((c ->> 'favorites_count')::numeric, 0),
                   coalesce((c ->> 'trend_score')::numeric, 0)
               )), '{}'::jsonb)
        into stats
        from jsonb_array_elements(public.get_catalog() -> 'characters') c
        where p_since is null
           or exists (select 1 from public.characters ch
                      where ch.id = (c ->> 'id')::uuid and ch.stats_changed_at > p_since);
    end if;

    return jsonb_build_object(
        'generated_at', now(),
        'content_version', (select content_changed_at from public.catalog_meta),
        'stats', stats
    );
end;
$$;

revoke all on function public.get_catalog_stats(timestamptz) from public, anon, authenticated;
grant execute on function public.get_catalog_stats(timestamptz) to service_role;


-- Self-test -------------------------------------------------------------------

do $$
declare
    target   record;
    v0       timestamptz;
    v1       timestamptz;
    s1       timestamptz;
    result   jsonb;
    total    integer;
begin
    if has_function_privilege('anon', 'public.get_catalog_stats(timestamptz)', 'execute')
       or has_function_privilege('authenticated', 'public.get_catalog_stats(timestamptz)', 'execute') then
        raise exception 'CHECK FAILED: the browser roles can call get_catalog_stats';
    end if;

    -- Full stats cover the whole catalog
    total  := jsonb_array_length(public.get_catalog() -> 'characters');
    result := public.get_catalog_stats(null);
    if (select count(*) from jsonb_object_keys(result -> 'stats')) <> total then
        raise exception 'CHECK FAILED: get_catalog_stats(null) has % entries, catalog has %',
            (select count(*) from jsonb_object_keys(result -> 'stats')), total;
    end if;
    if result ->> 'content_version' is null then
        raise exception 'CHECK FAILED: content_version is missing';
    end if;

    -- Nothing changed in the future
    if public.get_catalog_stats(clock_timestamp() + interval '1 day') -> 'stats' <> '{}'::jsonb then
        raise exception 'CHECK FAILED: get_catalog_stats(future) returned changes';
    end if;

    select id, stats_changed_at into target from public.characters limit 1;
    if target.id is null then
        raise notice 'No characters to test the triggers with';
        return;
    end if;

    -- Inner block: the edits are undone by the raise at its end
    begin
        v0 := (select content_changed_at from public.catalog_meta);

        -- A counter change marks the stats, not the content
        update public.characters set global_chat_clicks = coalesce(global_chat_clicks, 0) + 1 where id = target.id;
        select stats_changed_at into s1 from public.characters where id = target.id;
        v1 := (select content_changed_at from public.catalog_meta);
        if s1 <= target.stats_changed_at then
            raise exception 'CHECK FAILED: a counter change did not set stats_changed_at';
        end if;
        if v1 <> v0 then
            raise exception 'CHECK FAILED: a counter change bumped the content version';
        end if;
        if not (public.get_catalog_stats(s1 - interval '1 second') -> 'stats') ? target.id::text then
            raise exception 'CHECK FAILED: get_catalog_stats(since) misses the changed character';
        end if;

        -- A content change bumps the content version
        update public.characters set name = coalesce(name, '') || ' ' where id = target.id;
        if (select content_changed_at from public.catalog_meta) <= v1 then
            raise exception 'CHECK FAILED: a content change did not bump the content version';
        end if;

        raise exception using errcode = 'ZZ999', message = 'undo test edits';
    exception when sqlstate 'ZZ999' then null;
    end;
end $$;

notify pgrst, 'reload schema';

commit;
