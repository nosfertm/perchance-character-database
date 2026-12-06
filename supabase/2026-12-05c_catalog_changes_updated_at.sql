-- ---------------------------------------------------------------------------
-- Incremental catalog sync on characters.updated_at
--
-- Replaces 2026-12-05b_catalog_changes.sql, which added its own change markers
-- (catalog_meta, characters.stats_changed_at and 6 triggers). The table already
-- has updated_at; it was just never maintained (last change 2025-03-28). Now:
--
--   characters_set_updated_at  keeps updated_at current on every UPDATE. That
--                              includes the counters: add_character_clicks and
--                              the existing update_character_favorites_count
--                              trigger both update characters.
--
--   get_catalog_changes(since) for the characters with updated_at > since
--                              (all of them when since is null):
--                              {id: [chat, download, favorites, trend, content_md5]}
--                              plus the total, read straight from the columns.
--                              The Worker updates the counters from it and only
--                              downloads the full catalog when a content hash
--                              changed, a character appeared or the total
--                              changed (deletion).
--
-- Tag changes do not touch characters: the scraper calls POST /catalog/refresh,
-- and the Worker does a full refresh once a day anyway.
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test edits undo themselves.
-- ---------------------------------------------------------------------------

begin;

-- 1. Remove what 05b added -----------------------------------------------------

drop trigger if exists characters_track_changes       on public.characters;
drop trigger if exists characters_catalog_content     on public.characters;
drop trigger if exists character_tags_catalog_content on public.character_tags;
drop trigger if exists tags_catalog_content           on public.tags;
drop trigger if exists categories_catalog_content     on public.categories;
drop trigger if exists user_favorites_stats           on public.user_favorites;

drop function if exists public.get_catalog_stats(timestamptz);
drop function if exists public.track_character_changes();
drop function if exists public.track_favorite_changes();
drop function if exists public.bump_catalog_content();

drop table if exists public.catalog_meta;
drop index if exists public.characters_stats_changed_at_idx;
alter table public.characters drop column if exists stats_changed_at;


-- 2. Keep updated_at current -----------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

create or replace trigger characters_set_updated_at
    before update on public.characters
    for each row
    when (old.* is distinct from new.*)
    execute function public.set_updated_at();


-- 3. What the Worker calls ------------------------------------------------------

-- Columns that are counters or bookkeeping, not catalog content
create or replace function public.get_catalog_changes(p_since timestamptz default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select jsonb_build_object(
        'generated_at', now(),
        'total', (select count(*) from public.characters),
        'changes', coalesce((
            select jsonb_object_agg(c.id, jsonb_build_array(
                coalesce(c.global_chat_clicks, 0),
                coalesce(c.global_download_clicks, 0),
                coalesce(c.global_favorites_count, 0),
                coalesce(c.global_trend_score, 0),
                md5((to_jsonb(c) - array[
                    'global_chat_clicks', 'global_download_clicks', 'global_favorites_count',
                    'global_trend_score', 'global_page_access', 'global_shapeshifter_pulls',
                    'last_trend_update', 'updated_at'
                ])::text)
            ))
            from public.characters c
            where p_since is null or c.updated_at > p_since
        ), '{}'::jsonb)
    );
$$;

revoke all on function public.get_catalog_changes(timestamptz) from public, anon, authenticated;
grant execute on function public.get_catalog_changes(timestamptz) to service_role;


-- Self-test ---------------------------------------------------------------------

do $$
declare
    target  record;
    before  jsonb;
    after   jsonb;
    total   integer;
begin
    if to_regclass('public.catalog_meta') is not null
       or exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'characters' and column_name = 'stats_changed_at') then
        raise exception 'CHECK FAILED: 05b leftovers still exist';
    end if;

    if has_function_privilege('anon', 'public.get_catalog_changes(timestamptz)', 'execute')
       or has_function_privilege('authenticated', 'public.get_catalog_changes(timestamptz)', 'execute') then
        raise exception 'CHECK FAILED: the browser roles can call get_catalog_changes';
    end if;

    -- Full list covers the whole catalog
    total := jsonb_array_length(public.get_catalog() -> 'characters');
    if (select count(*) from jsonb_object_keys(public.get_catalog_changes(null) -> 'changes')) <> total
       or (public.get_catalog_changes(null) ->> 'total')::int <> total then
        raise exception 'CHECK FAILED: get_catalog_changes(null) does not match the catalog (% characters)', total;
    end if;

    select id into target from public.characters limit 1;
    if target.id is null then
        raise notice 'No characters to test with';
        return;
    end if;

    -- Inner block: the edits are undone by the raise at its end
    begin
        before := public.get_catalog_changes(null) -> 'changes' -> target.id::text;

        -- updated_at is in the past for every row, so "since a minute ago" only sees what we touch
        if public.get_catalog_changes(now() - interval '1 minute') -> 'changes' <> '{}'::jsonb then
            raise exception 'CHECK FAILED: untouched characters show up as changed';
        end if;

        -- A counter change: listed, same content hash
        perform public.add_character_clicks(jsonb_build_array(
            jsonb_build_object('id', target.id, 'kind', 'chat', 'n', 1)));
        after := public.get_catalog_changes(now() - interval '1 minute') -> 'changes' -> target.id::text;
        if after is null then
            raise exception 'CHECK FAILED: a counter change did not update updated_at';
        end if;
        if (after ->> 0)::numeric <> (before ->> 0)::numeric + 1 or after -> 4 <> before -> 4 then
            raise exception 'CHECK FAILED: counter change: expected chat +1 and the same hash, got % -> %', before, after;
        end if;

        -- A content change: different hash
        update public.characters set name = coalesce(name, '') || ' ' where id = target.id;
        if (public.get_catalog_changes(now() - interval '1 minute') -> 'changes' -> target.id::text) -> 4 = before -> 4 then
            raise exception 'CHECK FAILED: a content change kept the same hash';
        end if;

        raise exception using errcode = 'ZZ999', message = 'undo test edits';
    exception when sqlstate 'ZZ999' then null;
    end;
end $$;

notify pgrst, 'reload schema';

commit;
