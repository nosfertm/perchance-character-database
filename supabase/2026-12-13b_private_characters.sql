-- ---------------------------------------------------------------------------
-- Private characters: published by the author panel, listed only to the author
--
-- characters.is_private is written by the sync from manifest.visibility
-- ("private" | "public", set in the author panel). A private character:
--   - is left out of the catalog: get_catalog_changes lists it in `removed`
--     (like is_approved = false) and get_catalog_ids leaves it out, so the
--     Worker drops it and every page stops showing it;
--   - is listed to its author by get_my_private_characters() (logged-in
--     users, same entry shape as the catalog plus "is_private": true).
-- The repository is public, so its files stay readable on GitHub: private
-- means "not listed on the site", not secret.
--
-- The entries are now built by catalog_entries(ids), shared by both
-- functions; the self-test checks the catalog did not change.
--
-- Apply BEFORE pushing the matching sync change: the sync reads the column.
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test edits undo themselves.
-- ---------------------------------------------------------------------------

begin;

alter table public.characters add column if not exists is_private boolean not null default false;

-- Today's catalog, compared with the new functions in the self-test
create temp table catalog_before on commit drop as
    select public.get_catalog_changes(null) as result, public.get_catalog_ids() as ids;


-- 1. Catalog entries of a set of characters -----------------------------------

create or replace function public.catalog_entries(p_ids text[])
returns jsonb
language sql
stable
set search_path = public
as $$
    with shown as (
        select * from public.characters where id::text = any(p_ids)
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
    )
    select coalesce((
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
                  else jsonb_build_object('asset_version', s.asset_version) end
          || case when s.is_private then '{"is_private": true}'::jsonb else '{}'::jsonb end)
        from shown s
        left join feature_map fm on fm.id = s.id
        left join tag_map tm on tm.character_id = s.id
    ), '[]'::jsonb);
$$;

revoke all on function public.catalog_entries(text[]) from public, anon, authenticated;


-- 2. The catalog leaves private characters out -------------------------------------

-- Replaces the 2026-12-13 version (visible = approved and not private)
create or replace function public.get_catalog_changes(p_since timestamptz default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    with changed as (
        select id, coalesce(is_approved, true) and not is_private as listed
        from public.characters
        where p_since is null or updated_at > p_since
    ),
    visible as (
        select id from public.characters where coalesce(is_approved, true) and not is_private
    )
    select jsonb_build_object(
        'generated_at', now(),
        'total', (select count(*) from visible),
        'ids_hash', encode(sha256(convert_to(
            coalesce((select string_agg(id::text, ',' order by id::text collate "C") from visible), ''),
            'UTF8')), 'hex'),
        'characters', public.catalog_entries(array(select id::text from changed where listed)),
        'removed', coalesce((select jsonb_agg(id) from changed where not listed), '[]'::jsonb)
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
    where coalesce(is_approved, true) and not is_private;
$$;

revoke all on function public.get_catalog_changes(timestamptz) from public, anon, authenticated;
revoke all on function public.get_catalog_ids()                from public, anon, authenticated;
grant execute on function public.get_catalog_changes(timestamptz) to service_role;
grant execute on function public.get_catalog_ids()                to service_role;


-- 3. The author's own private characters --------------------------------------------

create or replace function public.get_my_private_characters()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select public.catalog_entries(array(
        select id::text from public.characters
        where auth.uid() is not null
          and author_id::text = auth.uid()::text
          and is_private
          and coalesce(is_approved, true)
    ));
$$;

revoke all on function public.get_my_private_characters() from public, anon;
grant execute on function public.get_my_private_characters() to authenticated;


-- Self-test ---------------------------------------------------------------------

do $$
declare
    before      jsonb;
    after       jsonb;
    mismatches  integer;
    example     text;
    target      record;
    claims      text;
    mine        jsonb;
begin
    if has_function_privilege('anon', 'public.get_my_private_characters()', 'execute')
       or has_function_privilege('anon', 'public.catalog_entries(text[])', 'execute')
       or has_function_privilege('authenticated', 'public.catalog_entries(text[])', 'execute')
       or has_function_privilege('authenticated', 'public.get_catalog_changes(timestamptz)', 'execute') then
        raise exception 'CHECK FAILED: a browser role can call an internal catalog function';
    end if;

    -- Nobody is private yet: the catalog is the same as before, entry by entry
    select result into before from catalog_before;
    after := public.get_catalog_changes(null);
    if (after ->> 'total') is distinct from (before ->> 'total')
       or (after ->> 'ids_hash') is distinct from (before ->> 'ids_hash')
       or jsonb_array_length(after -> 'characters') <> jsonb_array_length(before -> 'characters')
       or (public.get_catalog_ids() <@ (select ids from catalog_before)) is not true
       or jsonb_array_length(public.get_catalog_ids()) <> jsonb_array_length((select ids from catalog_before)) then
        raise exception 'CHECK FAILED: the catalog changed (% characters now, % before)',
            jsonb_array_length(after -> 'characters'), jsonb_array_length(before -> 'characters');
    end if;

    with entries as (
        select 'old' as src, c from jsonb_array_elements(before -> 'characters') c
        union all
        select 'new', c from jsonb_array_elements(after -> 'characters') c
    )
    select count(*), min(o.c ->> 'id')
    into mismatches, example
    from entries o
    left join entries n on n.src = 'new' and n.c ->> 'id' = o.c ->> 'id'
    where o.src = 'old' and o.c is distinct from n.c;
    if mismatches > 0 then
        raise exception 'CHECK FAILED: % entries differ from before (e.g. %)', mismatches, example;
    end if;

    -- A character with a uuid author (made by the panel), else any visible one
    select id, author_id::text as author into target
    from public.characters
    where coalesce(is_approved, true)
    order by (author_id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') desc nulls last
    limit 1;
    if target.id is null then
        raise notice 'No visible character to test with';
        return;
    end if;

    -- Inner block: the edits are undone by the raise at its end
    begin
        update public.characters set is_private = true where id = target.id;

        after := public.get_catalog_changes(now() - interval '1 second');
        if not (after -> 'removed') ? target.id::text then
            raise exception 'CHECK FAILED: a private character is not in removed';
        end if;
        if exists (select 1 from jsonb_array_elements(after -> 'characters') c where c ->> 'id' = target.id::text) then
            raise exception 'CHECK FAILED: a private character is in the catalog';
        end if;
        if (after ->> 'total')::int <> (before ->> 'total')::int - 1
           or public.get_catalog_ids() ? target.id::text then
            raise exception 'CHECK FAILED: a private character is still counted in the catalog';
        end if;

        -- Its author sees it (auth.uid() reads the request's JWT claims)
        if target.author ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            claims := current_setting('request.jwt.claims', true);
            perform set_config('request.jwt.claims', json_build_object('sub', target.author, 'role', 'authenticated')::text, true);
            perform set_config('request.jwt.claim.sub', target.author, true);
            mine := public.get_my_private_characters();
            perform set_config('request.jwt.claims', coalesce(claims, ''), true);
            perform set_config('request.jwt.claim.sub', '', true);
            if not exists (
                select 1 from jsonb_array_elements(mine) c
                where c ->> 'id' = target.id::text and (c -> 'is_private') = 'true'::jsonb
            ) then
                raise exception 'CHECK FAILED: the author does not see the private character';
            end if;
        else
            raise notice 'No character with a uuid author: get_my_private_characters not tested';
        end if;

        -- Nobody else does
        claims := current_setting('request.jwt.claims', true);
        perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000000000', 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
        mine := public.get_my_private_characters();
        perform set_config('request.jwt.claims', coalesce(claims, ''), true);
        perform set_config('request.jwt.claim.sub', '', true);
        if jsonb_array_length(mine) <> 0 then
            raise exception 'CHECK FAILED: another user sees private characters';
        end if;

        raise exception using errcode = 'ZZ999', message = 'undo test edits';
    exception when sqlstate 'ZZ999' then null;
    end;
end $$;

notify pgrst, 'reload schema';

commit;
