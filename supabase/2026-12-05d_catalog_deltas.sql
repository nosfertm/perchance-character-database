-- ---------------------------------------------------------------------------
-- Catalog deltas: the Worker only ever downloads what changed
--
-- get_catalog_changes(since) now returns the catalog entries themselves (same
-- shape as get_catalog) for the characters whose updated_at moved, instead of
-- counters + a content hash. The Worker keeps one row per character and never
-- needs the full catalog again (except the very first time, since = null).
--
--   get_catalog_changes(since) -> {
--       generated_at,
--       total, ids_hash          visible characters: count and sha256 of the
--                                sorted ids; the Worker compares them to its own
--                                copy to notice deletions
--       characters: [...]        visible characters changed since `since`
--       removed: [...]           ids changed since `since` that are now hidden
--   }
--   get_catalog_ids()        -> every visible id; only called when the
--                               count/hash do not match
--
-- Visible = is_approved is not false (community moderation will set it to
-- false; null and true stay listed, as today).
--
-- Tags live in other tables, so these triggers touch characters.updated_at:
--   character_tags insert/update/delete -> the character
--   tags update                          -> every character with the tag
--   categories update                    -> every character with a tag in it
--
-- The entries are built here directly from the tables (the logic get_catalog
-- borrowed from get_characters). get_catalog and get_characters are left in
-- place for now; the self-test compares the new entries with get_catalog.
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test edits undo themselves.
-- ---------------------------------------------------------------------------

begin;

-- 1. Tag changes touch the character -------------------------------------------

create or replace function public.touch_character_from_tag_link()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    update public.characters
    set updated_at = now()
    where id in (
        case when tg_op <> 'DELETE' then new.character_id end,
        case when tg_op <> 'INSERT' then old.character_id end
    );
    return null;
end;
$$;

create or replace function public.touch_characters_from_tag()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    update public.characters
    set updated_at = now()
    where id in (select character_id from public.character_tags where tag_id = new.id);
    return null;
end;
$$;

create or replace function public.touch_characters_from_category()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    update public.characters
    set updated_at = now()
    where id in (
        select ct.character_id
        from public.character_tags ct
        join public.tags t on t.id = ct.tag_id
        where t.category_id = new.id
    );
    return null;
end;
$$;

revoke all on function public.touch_character_from_tag_link() from public, anon, authenticated;
revoke all on function public.touch_characters_from_tag()     from public, anon, authenticated;
revoke all on function public.touch_characters_from_category() from public, anon, authenticated;

create or replace trigger character_tags_touch_character
    after insert or update or delete on public.character_tags
    for each row execute function public.touch_character_from_tag_link();

create or replace trigger tags_touch_characters
    after update on public.tags
    for each row
    when (old.* is distinct from new.*)
    execute function public.touch_characters_from_tag();

create or replace trigger categories_touch_characters
    after update on public.categories
    for each row
    when (old.* is distinct from new.*)
    execute function public.touch_characters_from_category();


-- 2. Catalog entries --------------------------------------------------------------

-- Replaces the 05c version (counters + content hash)
create or replace function public.get_catalog_changes(p_since timestamptz default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    with changed as (
        select c.*
        from public.characters c
        where p_since is null or c.updated_at > p_since
    ),
    shown as (
        select * from changed where coalesce(is_approved, true)
    ),
    -- {category: [tags]}
    tag_lists as (
        select ct.character_id, cat.name as category, jsonb_agg(t.name order by t.name) as tags
        from shown s
        join public.character_tags ct on ct.character_id = s.id
        join public.tags t on t.id = ct.tag_id
        join public.categories cat on cat.id = t.category_id
        group by ct.character_id, cat.name
    ),
    tag_map as (
        select character_id, jsonb_object_agg(category, tags) as categories
        from tag_lists
        group by character_id
    ),
    -- {features_x: [value]} for the features that are set
    feature_map as (
        select s.id, jsonb_object_agg(f.key, jsonb_build_array(f.value)) as features
        from shown s,
        lateral jsonb_each(jsonb_build_object(
            'features_avatar',              s."features_avatar",
            'features_customCode',          s."features_customCode"::text,
            'features_custom_code',         s."features_custom_code"::text,
            'features_imagePromptPrefix',   s."features_imagePromptPrefix"::text,
            'features_imagePromptSuffix',   s."features_imagePromptSuffix"::text,
            'features_imagePromptTriggers', s."features_imagePromptTriggers"::text,
            'features_initialMessages',     s."features_initialMessages"::text,
            'features_lorebooks',           s."features_lorebooks",
            'features_reminderMessage',     s."features_reminderMessage"::text,
            'features_roleInstruction',     s."features_roleInstruction"::text,
            'features_scene',               s."features_scene"::text,
            'features_systemCharacter',     s."features_systemCharacter",
            'features_userCharacter',       s."features_userCharacter"
        )) f(key, value)
        where f.value not in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
        group by s.id
    ),
    visible as (
        select id from public.characters where coalesce(is_approved, true)
    )
    select jsonb_build_object(
        'generated_at', now(),
        'total', (select count(*) from visible),
        'ids_hash', encode(sha256(convert_to(
            coalesce((select string_agg(id::text, ',' order by id::text collate "C") from visible), ''),
            'UTF8')), 'hex'),
        'characters', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id',              s.id,
                'name',            s.name,
                'author',          s.author,
                'author_id',       s.author_id,
                'share_url',       s.share_url,
                'download_path',   s.download_path,
                'is_nsfw',         s.is_nsfw,
                'favorites_count', s.global_favorites_count,
                'trend_score',     s.global_trend_score,
                'chat_clicks',     s.global_chat_clicks,
                'download_clicks', s.global_download_clicks,
                'categories',      jsonb_build_object('rating', jsonb_build_array(case when s.is_nsfw then 'nsfw' else 'sfw' end))
                                   || coalesce(fm.features, '{}'::jsonb)
                                   || coalesce(tm.categories, '{}'::jsonb),
                -- Repository-relative path; the client decides which host serves it
                'image_path',      regexp_replace(coalesce(s.image_url, ''),
                                       '^https?://cdn\.jsdelivr\.net/gh/[^/]+/[^/@]+@[^/]+/', ''),
                'description',     s.description,
                'created_at',      s.created_at
            ))
            from shown s
            left join feature_map fm on fm.id = s.id
            left join tag_map tm on tm.character_id = s.id
        ), '[]'::jsonb),
        'removed', coalesce((
            select jsonb_agg(id) from changed where not coalesce(is_approved, true)
        ), '[]'::jsonb)
    );
$$;

create or replace function public.get_catalog_ids()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select coalesce(jsonb_agg(id), '[]'::jsonb)
    from public.characters
    where coalesce(is_approved, true);
$$;

revoke all on function public.get_catalog_changes(timestamptz) from public, anon, authenticated;
revoke all on function public.get_catalog_ids()                from public, anon, authenticated;
grant execute on function public.get_catalog_changes(timestamptz) to service_role;
grant execute on function public.get_catalog_ids()                to service_role;


-- Self-test ---------------------------------------------------------------------

do $$
declare
    result      jsonb;
    old_count   integer;
    mismatches  integer;
    example     text;
    link        record;
begin
    if has_function_privilege('anon', 'public.get_catalog_changes(timestamptz)', 'execute')
       or has_function_privilege('authenticated', 'public.get_catalog_ids()', 'execute') then
        raise exception 'CHECK FAILED: the browser roles can call the catalog functions';
    end if;

    -- Same characters as today's catalog, minus the ones with is_approved = false
    -- (get_catalog never filtered on it; they leave the site from now on)
    raise notice 'Hidden from now on (is_approved = false): %',
        coalesce((select string_agg(name || ' [' || id || ']', ', ') from public.characters where is_approved = false), 'none');

    result    := public.get_catalog_changes(null);
    old_count := jsonb_array_length(public.get_catalog() -> 'characters')
                 - (select count(*) from public.characters where is_approved = false);
    if jsonb_array_length(result -> 'characters') <> old_count or (result ->> 'total')::int <> old_count
       or jsonb_array_length(public.get_catalog_ids()) <> old_count then
        raise exception 'CHECK FAILED: % characters now, % expected',
            jsonb_array_length(result -> 'characters'), old_count;
    end if;

    -- Same entries, field by field (tag order inside a category may differ)
    with norm as (
        select src, c ->> 'id' as id,
               (c - 'categories') as fields,
               (select jsonb_object_agg(k, (select jsonb_agg(e order by e) from jsonb_array_elements(v) e))
                from jsonb_each(c -> 'categories') x(k, v)) as categories
        from (
            select 'old' as src, c from jsonb_array_elements(public.get_catalog() -> 'characters') c
            union all
            select 'new', c from jsonb_array_elements(result -> 'characters') c
        ) all_entries
    )
    select count(*), min(o.id)
    into mismatches, example
    from norm o
    join norm n on n.id = o.id and n.src = 'new'
    where o.src = 'old'
      and (o.fields is distinct from n.fields or o.categories is distinct from n.categories);

    if mismatches > 0 then
        raise exception 'CHECK FAILED: % entries differ from get_catalog (e.g. %)', mismatches, example;
    end if;

    -- Untouched characters are not listed
    if jsonb_array_length(public.get_catalog_changes(now() + interval '1 minute') -> 'characters') <> 0 then
        raise exception 'CHECK FAILED: get_catalog_changes(future) returned characters';
    end if;

    select ct.* into link from public.character_tags ct limit 1;
    if link.character_id is null then
        raise notice 'No tag links to test the triggers with';
        return;
    end if;

    -- Inner block: the edits are undone by the raise at its end
    begin
        -- Removing a tag touches the character
        delete from public.character_tags where character_id = link.character_id and tag_id = link.tag_id;
        if (select updated_at from public.characters where id = link.character_id) <> now() then
            raise exception 'CHECK FAILED: removing a tag did not touch the character';
        end if;
        if not exists (
            select 1 from jsonb_array_elements(public.get_catalog_changes(now() - interval '1 second') -> 'characters') c
            where c ->> 'id' = link.character_id::text
        ) then
            raise exception 'CHECK FAILED: the retagged character is not in the changes';
        end if;

        -- Hiding a character lists it as removed
        update public.characters set is_approved = false where id = link.character_id;
        if not (public.get_catalog_changes(now() - interval '1 second') -> 'removed') ? link.character_id::text then
            raise exception 'CHECK FAILED: a hidden character is not in removed';
        end if;

        raise exception using errcode = 'ZZ999', message = 'undo test edits';
    exception when sqlstate 'ZZ999' then null;
    end;
end $$;

notify pgrst, 'reload schema';

commit;
