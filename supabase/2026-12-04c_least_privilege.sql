-- ---------------------------------------------------------------------------
-- Least privilege for the public API (anon / authenticated)
--
-- After the Cloudflare Worker took over the catalog, the browser only needs:
--   anon / authenticated -> public fields of public profiles (author page)
--   authenticated        -> own full profile (get_my_profile), update own
--                           editable fields, favorites
-- Everything else (catalog, characters, tags, ...) is read by the Worker with
-- the secret key (service_role), which bypasses grants and RLS.
--
-- Revoking table privileges closes every permissive RLS policy at once
-- (tags insert, images_migration update, requests, characters via REST...),
-- because Postgres checks GRANTs before RLS.
--
-- Supersedes 2026-12-04b_lock_nsfw.sql (never applied).
-- Avatar storage rules are in 2026-12-04d_avatar_storage.sql.
--
-- BEFORE running:
--   1. Worker has SUPABASE_SERVICE_KEY (npx wrangler secret put SUPABASE_SERVICE_KEY)
--   2. POST /catalog/refresh works with it
--   3. The site using supabase.js/author.js/catalog.js from this commit is deployed
-- Anything writing to the database with the anon key (instead of the secret
-- key) stops working. Re-grant only what it needs.
--
-- Runs in a single transaction and tests itself as anon/authenticated before
-- committing: any error or failed check rolls everything back.
-- ---------------------------------------------------------------------------

begin;

-- 1. Start from zero ----------------------------------------------------------

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

-- New tables/functions created from the dashboard no longer open themselves up
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;

-- Internal roles keep what they had through PUBLIC (Worker, signup triggers)
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role, supabase_auth_admin;


-- 2. Profiles -----------------------------------------------------------------

-- Same public fields for everyone; private fields (show_nsfw, blur_nsfw,
-- is_admin, ...) are only readable through get_my_profile()
grant select (id, nickname, bio, avatar_url, public_profile, enable_giscus)
    on public.user_profiles to anon, authenticated;

-- Only user-editable columns (no self-promotion to is_admin)
grant update (nickname, bio, avatar_url, public_profile, show_nsfw, blur_nsfw)
    on public.user_profiles to authenticated;

-- Replace every existing policy: no leftover open rule, no admin policy calling
-- a helper function that anon/authenticated can no longer execute
alter table public.user_profiles enable row level security;

do $$
declare
    p record;
begin
    for p in select policyname from pg_policies
             where schemaname = 'public' and tablename = 'user_profiles'
    loop
        execute format('drop policy %I on public.user_profiles', p.policyname);
    end loop;
end $$;

create policy "Profiles are visible when public or own"
    on public.user_profiles
    for select
    to anon, authenticated
    using (public_profile = true or auth.uid() = id);

create policy "Users can update own profile row"
    on public.user_profiles
    for update
    to authenticated
    using (auth.uid() = id)
    with check (auth.uid() = id);

-- The logged-in user's full profile row
create or replace function public.get_my_profile()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select to_jsonb(p)
    from public.user_profiles p
    where auth.uid() is not null
      and p.id = auth.uid();
$$;


-- 3. Favorites ----------------------------------------------------------------

-- toggle_favorite trusts the user_id sent by the browser. This wrapper always
-- passes the caller's own id and keeps the original logic (counters etc.).
-- language sql so a signature mismatch fails here, not later in the browser.
create or replace function public.toggle_my_favorite(p_character_id uuid)
returns jsonb
language sql
volatile
security definer
set search_path = public
as $$
    select to_jsonb(public.toggle_favorite(auth.uid(), p_character_id))
    where auth.uid() is not null;
$$;


-- 4. Functions the browser may call -------------------------------------------

revoke all on function public.get_my_profile()           from public, anon;
revoke all on function public.toggle_my_favorite(uuid)   from public, anon;
grant execute on function public.get_my_profile()         to authenticated;
grant execute on function public.get_my_favorites()       to authenticated;
grant execute on function public.toggle_my_favorite(uuid) to authenticated;


-- 5. Self-test as the browser roles ---------------------------------------------

do $$
declare
    me    uuid;
    other uuid;
    n     int;
begin
    select id into me    from public.user_profiles order by id limit 1;
    select id into other from public.user_profiles where id <> me order by id limit 1;

    -- Visitor
    set local role anon;

    perform id, nickname, bio, avatar_url, public_profile, enable_giscus from public.user_profiles limit 1;

    begin
        perform show_nsfw from public.user_profiles limit 1;
        raise exception 'CHECK FAILED: anon can read user_profiles.show_nsfw';
    exception when insufficient_privilege then null;
    end;

    begin
        perform 1 from public.characters limit 1;
        raise exception 'CHECK FAILED: anon can read characters';
    exception when insufficient_privilege then null;
    end;

    begin
        perform public.get_catalog();
        raise exception 'CHECK FAILED: anon can call get_catalog';
    exception when insufficient_privilege then null;
    end;

    begin
        perform public.get_characters(1, 1, 'alphabetical', '', null);
        raise exception 'CHECK FAILED: anon can call get_characters';
    exception when insufficient_privilege or undefined_function then null;
    end;

    reset role;

    -- Logged-in user (impersonating the first profile; the no-op update may
    -- bump its updated_at through a trigger, nothing else changes)
    if me is not null then
        perform set_config('request.jwt.claims',
            json_build_object('sub', me, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', me::text, true);
        set local role authenticated;

        if public.get_my_profile() is null then
            raise exception 'CHECK FAILED: get_my_profile returned nothing';
        end if;

        perform public.get_my_favorites();

        update public.user_profiles set nickname = nickname where id = me;
        get diagnostics n = row_count;
        if n <> 1 then
            raise exception 'CHECK FAILED: user cannot update own profile';
        end if;

        if other is not null then
            update public.user_profiles set nickname = nickname where id = other;
            get diagnostics n = row_count;
            if n <> 0 then
                raise exception 'CHECK FAILED: user can update another profile';
            end if;
        end if;

        begin
            perform show_nsfw from public.user_profiles where id <> me limit 1;
            raise exception 'CHECK FAILED: authenticated can read other users'' show_nsfw';
        exception when insufficient_privilege then null;
        end;

        begin
            perform public.toggle_favorite(me, null::uuid);
            raise exception 'CHECK FAILED: authenticated can call toggle_favorite directly';
        exception when insufficient_privilege then null;
        end;

        reset role;
    end if;
end $$;

notify pgrst, 'reload schema';

commit;


-- ---------------------------------------------------------------------------
-- Optional review (run separately): what anon/authenticated can still touch
-- ---------------------------------------------------------------------------
-- select grantee, table_name, privilege_type
-- from information_schema.role_table_grants
-- where table_schema = 'public' and grantee in ('anon', 'authenticated')
-- union all
-- select grantee, table_name || '.' || column_name, privilege_type
-- from information_schema.column_privileges
-- where table_schema = 'public' and grantee in ('anon', 'authenticated')
-- union all
-- select grantee, routine_name, privilege_type
-- from information_schema.role_routine_grants
-- where routine_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC')
-- order by 1, 2;
