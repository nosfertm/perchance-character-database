-- ---------------------------------------------------------------------------
-- Cleanup of leftovers that 2026-12-04c_least_privilege.sql made dead weight
--
--   1. Drops public.get_character_by_uuid (broken: its body no longer matches
--      its declared return type) and public.get_simple_characters (unused).
--      Every overload is dropped, whatever its signature. Nothing in docs/,
--      workers/ or tools/ calls them. Before dropping, the script stops if any
--      other function body still mentions them (plpgsql bodies are not tracked
--      as dependencies, so a plain drop would only fail later at runtime).
--   2. Keeps public.toggle_favorite(user_id, character_id): it trusts the user
--      id it is given, so the browser must never call it, but toggle_my_favorite
--      (04c) and delete_my_account (04e) call it internally with auth.uid().
--      Execute is (re)revoked from public/anon/authenticated and the function
--      is marked internal-only. Idempotent: 04c already revoked it.
--   3. Drops permissive RLS policies that grant nothing since 04c (no table
--      privileges for anon/authenticated) but would reopen the tables if grants
--      ever came back:
--        public.tags              "Public can insert tags"
--        public.images_migration  "Edit", "select"
--      public.images_migration itself is kept (old image migration); see the
--      table comment.
--
-- Untouched on purpose: get_catalog (called by the Worker with the service
-- role) and get_characters (used by get_catalog), get_my_profile,
-- get_my_favorites, toggle_my_favorite, delete_my_account.
--
-- No dependency on 2026-12-04d / 2026-12-04e: runs before or after them.
-- Requires 2026-12-04c (already applied).
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back.
-- ---------------------------------------------------------------------------

begin;

-- 1. Drop broken / unused functions --------------------------------------------

do $$
declare
    f    record;
    refs text;
begin
    -- Stop if another function still calls them
    select string_agg(p.oid::regprocedure::text, ', ') into refs
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname not in ('get_character_by_uuid', 'get_simple_characters')
      and p.prosrc ~ '\m(get_character_by_uuid|get_simple_characters)\M';

    if refs is not null then
        raise exception 'Functions still referencing the ones to drop (%): review them first', refs;
    end if;

    for f in select p.oid
             from pg_proc p
             join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
               and p.proname in ('get_character_by_uuid', 'get_simple_characters')
    loop
        raise notice 'Dropping %', f.oid::regprocedure;
        execute format('drop function %s', f.oid::regprocedure);
    end loop;
end $$;


-- 2. toggle_favorite: internal only ----------------------------------------------

do $$
declare
    f record;
begin
    for f in select p.oid
             from pg_proc p
             join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
               and p.proname = 'toggle_favorite'
    loop
        execute format('revoke all on function %s from public, anon, authenticated', f.oid::regprocedure);
        execute format('grant execute on function %s to service_role', f.oid::regprocedure);
        execute format(
            'comment on function %s is %L',
            f.oid::regprocedure,
            'INTERNAL ONLY: trusts the user id it receives. Never grant to anon/authenticated. '
            || 'Called by toggle_my_favorite and delete_my_account with auth.uid().'
        );
    end loop;
end $$;


-- 3. Dead permissive policies ----------------------------------------------------

do $$
begin
    if to_regclass('public.tags') is not null then
        drop policy if exists "Public can insert tags" on public.tags;
    end if;

    if to_regclass('public.images_migration') is not null then
        drop policy if exists "Edit"   on public.images_migration;
        drop policy if exists "select" on public.images_migration;

        comment on table public.images_migration is
            'Leftover from the old image migration. No policies and no anon/authenticated '
            'grants since 2026-12-04c/f. Can be dropped once confirmed unused.';
    end if;
end $$;


-- 4. Self-test ------------------------------------------------------------------

do $$
declare
    f record;
begin
    -- Dropped functions are gone
    if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public'
                 and p.proname in ('get_character_by_uuid', 'get_simple_characters')) then
        raise exception 'CHECK FAILED: get_character_by_uuid / get_simple_characters still exist';
    end if;

    -- Policies are gone
    if exists (select 1 from pg_policies
               where schemaname = 'public'
                 and ((tablename = 'tags' and policyname = 'Public can insert tags')
                   or (tablename = 'images_migration' and policyname in ('Edit', 'select')))) then
        raise exception 'CHECK FAILED: permissive policies on tags / images_migration still exist';
    end if;

    -- toggle_favorite is not callable from the browser
    for f in select p.oid
             from pg_proc p
             join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
               and p.proname = 'toggle_favorite'
    loop
        if has_function_privilege('anon', f.oid, 'execute')
           or has_function_privilege('authenticated', f.oid, 'execute') then
            raise exception 'CHECK FAILED: % is executable by anon/authenticated', f.oid::regprocedure;
        end if;
    end loop;

    -- Everything the site / Worker uses is still there
    if to_regprocedure('public.get_catalog()') is null then
        raise exception 'CHECK FAILED: get_catalog is missing';
    end if;
    if to_regprocedure('public.get_my_favorites()') is null then
        raise exception 'CHECK FAILED: get_my_favorites is missing';
    end if;
    if to_regprocedure('public.toggle_my_favorite(uuid)') is null then
        raise exception 'CHECK FAILED: toggle_my_favorite is missing';
    end if;
    if to_regprocedure('public.get_my_profile()') is null then
        raise exception 'CHECK FAILED: get_my_profile is missing';
    end if;
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = 'get_characters') then
        raise exception 'CHECK FAILED: get_characters is missing (get_catalog depends on it)';
    end if;
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = 'toggle_favorite') then
        raise exception 'CHECK FAILED: toggle_favorite is missing (toggle_my_favorite depends on it)';
    end if;

    -- The catalog still builds end to end (same call the Worker makes; read-only)
    perform public.get_catalog();
end $$;

notify pgrst, 'reload schema';

commit;
