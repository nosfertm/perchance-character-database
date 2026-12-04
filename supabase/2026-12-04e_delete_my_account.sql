-- ---------------------------------------------------------------------------
-- Account deletion from the settings page
--
-- Since 2026-12-04c_least_privilege.sql the browser can no longer delete rows
-- itself, and removing an auth.users row always needs elevated rights. This
-- function runs as its owner and only ever touches the caller's own data
-- (auth.uid()), so the browser just calls rpc('delete_my_account').
--
-- Deletes, in order:
--   1. favorites (through toggle_favorite, so its counters stay correct)
--   2. the profile row
--   3. the avatar object(s) under user-avatars/<uid>/
--   4. the auth.users row (sessions, identities, ... cascade from it)
--
-- Avatar: the site first removes <uid>/avatar.png with the Storage API (allowed
-- by the "Avatar owner can delete own file" policy from 04d), which also deletes
-- the file itself. The SQL delete here is only a fallback: it removes the
-- metadata row but may leave the stored blob orphaned, and newer Supabase
-- versions block direct deletes on storage.objects. Any error there is ignored
-- so it never prevents the account from being deleted.
--
-- If another table references auth.users without "on delete cascade" (e.g. a
-- character or request linked to the user), step 4 fails and the whole call is
-- rolled back: nothing is deleted and the browser shows the error.
--
-- Runs in a single transaction and tests itself as anon/authenticated before
-- committing: any error or failed check rolls everything back.
-- ---------------------------------------------------------------------------

begin;

create or replace function public.delete_my_account()
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
    me  uuid := auth.uid();
    fav record;
begin
    if me is null then
        raise exception 'Not authenticated' using errcode = '28000';
    end if;

    -- 1. Favorites: toggling an existing favorite removes it and updates counters
    for fav in select character_id from public.user_favorites where user_id = me
    loop
        perform public.toggle_favorite(me, fav.character_id);
    end loop;

    -- Anything the toggle did not remove
    delete from public.user_favorites where user_id = me;

    -- 2. Profile
    delete from public.user_profiles where id = me;

    -- 3. Avatar fallback (see header: the client normally removed it already)
    begin
        delete from storage.objects
        where bucket_id = 'user-avatars'
          and name like me::text || '/%';
    exception when others then
        raise notice 'Avatar objects not deleted for %: %', me, sqlerrm;
    end;

    -- 4. Auth user
    delete from auth.users where id = me;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;


-- Self-test as the browser roles ----------------------------------------------

do $$
begin
    if to_regprocedure('public.delete_my_account()') is null then
        raise exception 'CHECK FAILED: delete_my_account does not exist';
    end if;

    -- Visitor
    set local role anon;

    begin
        perform public.delete_my_account();
        raise exception 'CHECK FAILED: anon can call delete_my_account';
    exception when insufficient_privilege then null;
    end;

    reset role;

    -- Authenticated role without a user id must be refused before deleting anything
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    set local role authenticated;

    begin
        perform public.delete_my_account();
        raise exception 'CHECK FAILED: delete_my_account ran without auth.uid()';
    exception when invalid_authorization_specification then null;
    end;

    reset role;
end $$;

notify pgrst, 'reload schema';

commit;
