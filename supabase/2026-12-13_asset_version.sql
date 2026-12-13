-- ---------------------------------------------------------------------------
-- Asset versions: an edited character is not hidden behind the asset cache
--
-- The Worker keeps avatars and repository files at the edge for 30 days (and
-- browsers keep SFW images for 7). characters.asset_version is a short hash of
-- the files the site loads through the Worker (avatar, import file,
-- manifest.json), written by the sync (.github/scripts/sync-characters.mjs).
-- get_catalog_changes adds it to each entry (only when set) and the site puts
-- it in the asset URLs as ?v=<asset_version>, so a changed file gets a new URL.
--
-- Rows get a version the next time the sync touches their folder; until then
-- the entry has no asset_version and the URLs stay as they are today.
--
-- Apply BEFORE pushing the matching sync change: the sync reads the column.
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test edits undo themselves.
-- ---------------------------------------------------------------------------

begin;

alter table public.characters add column if not exists asset_version text;

-- Replaces the 2026-12-05d version (adds asset_version)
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
            ) || case when s.asset_version is null then '{}'::jsonb
                      else jsonb_build_object('asset_version', s.asset_version) end)
            from shown s
            left join feature_map fm on fm.id = s.id
            left join tag_map tm on tm.character_id = s.id
        ), '[]'::jsonb),
        'removed', coalesce((
            select jsonb_agg(id) from changed where not coalesce(is_approved, true)
        ), '[]'::jsonb)
    );
$$;

revoke all on function public.get_catalog_changes(timestamptz) from public, anon, authenticated;
grant execute on function public.get_catalog_changes(timestamptz) to service_role;


-- Self-test ---------------------------------------------------------------------

do $$
declare
    target  uuid;
    entry   jsonb;
begin
    if has_function_privilege('anon', 'public.get_catalog_changes(timestamptz)', 'execute')
       or has_function_privilege('authenticated', 'public.get_catalog_changes(timestamptz)', 'execute') then
        raise exception 'CHECK FAILED: the browser roles can call get_catalog_changes';
    end if;

    select id into target from public.characters where coalesce(is_approved, true) limit 1;
    if target is null then
        raise notice 'No visible character to test with';
        return;
    end if;

    -- Inner block: the edits are undone by the raise at its end
    begin
        update public.characters set asset_version = 'selftest0001' where id = target;
        select c into entry from jsonb_array_elements(public.get_catalog_changes(now() - interval '1 second') -> 'characters') c
        where c ->> 'id' = target::text;
        if entry is null then
            raise exception 'CHECK FAILED: the touched character is not in the changes';
        end if;
        if entry ->> 'asset_version' is distinct from 'selftest0001' then
            raise exception 'CHECK FAILED: asset_version is not in the entry (got %)', entry ->> 'asset_version';
        end if;

        update public.characters set asset_version = null where id = target;
        select c into entry from jsonb_array_elements(public.get_catalog_changes(now() - interval '1 second') -> 'characters') c
        where c ->> 'id' = target::text;
        if entry ? 'asset_version' then
            raise exception 'CHECK FAILED: an entry without a version carries asset_version';
        end if;

        raise exception using errcode = 'ZZ999', message = 'undo test edits';
    exception when sqlstate 'ZZ999' then null;
    end;
end $$;

notify pgrst, 'reload schema';

commit;
