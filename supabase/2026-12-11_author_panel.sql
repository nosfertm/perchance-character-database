-- ---------------------------------------------------------------------------
-- Author panel: character_submissions + sync_state
--
-- character_submissions: one row per create / update / delete an author sends
-- from the panel. Written ONLY by the Cloudflare Worker with the secret key
-- (service_role): it inserts a row when it queues an upload on the panel-inbox
-- branch (this also drives the daily limit: count of the user's rows in the
-- last 24 h), and the sync Action / Worker move it to published or failed.
-- Logged-in authors can only READ their own rows (RLS) to show the status of
-- their submissions on the site.
--
-- sync_state: single-row table (id = 1) holding the last commit of main that
-- the sync script has already pushed to Supabase. Written and read only by the
-- sync script with the secret key (service_role). The browser has no access.
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test row is undone.
-- ---------------------------------------------------------------------------

begin;

-- 1. Submissions ----------------------------------------------------------------

create table if not exists public.character_submissions (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references auth.users on delete cascade,
    character_id  uuid,
    share_file_id text,
    action        text check (action in ('create', 'update', 'delete')),
    status        text not null default 'queued' check (status in ('queued', 'published', 'failed')),
    error         text,
    created_at    timestamptz default now(),
    updated_at    timestamptz default now()
);

-- Daily limit (count per user over the last 24 h) and the author's own list
create index if not exists character_submissions_user_created_idx
    on public.character_submissions (user_id, created_at);

-- The sync Action matches queued rows by the share file or the character. They are
-- UNIQUE so the Worker's duplicate and busy checks cannot be raced: the second of
-- two concurrent submissions fails the insert (a delete carries no new share file).
drop index if exists public.character_submissions_queued_share_idx;
create unique index character_submissions_queued_share_idx
    on public.character_submissions (share_file_id)
    where status = 'queued' and action <> 'delete';

drop index if exists public.character_submissions_queued_character_idx;
create unique index character_submissions_queued_character_idx
    on public.character_submissions (character_id)
    where status = 'queued';

alter table public.character_submissions enable row level security;

drop policy if exists "Users can read own submissions" on public.character_submissions;
create policy "Users can read own submissions"
    on public.character_submissions
    for select
    to authenticated
    using (user_id = (select auth.uid()));

-- Browser roles: read only (limited by the policy above); never write
revoke all on public.character_submissions from public, anon, authenticated;
grant select on public.character_submissions to authenticated;
grant all on public.character_submissions to service_role;


-- 2. Sync state -----------------------------------------------------------------

create table if not exists public.sync_state (
    id          int primary key default 1 check (id = 1),
    last_commit text,
    updated_at  timestamptz default now()
);

insert into public.sync_state (id) values (1) on conflict (id) do nothing;

-- RLS on with no policy: even a future grant would not expose the row
alter table public.sync_state enable row level security;

revoke all on public.sync_state from public, anon, authenticated;
grant all on public.sync_state to service_role;


-- 3. Self-test --------------------------------------------------------------------

do $$
declare
    me    uuid;
    other uuid := gen_random_uuid();
    n     int;
begin
    -- Grants
    if has_table_privilege('anon', 'public.character_submissions', 'select')
       or has_table_privilege('anon', 'public.character_submissions', 'insert')
       or has_table_privilege('authenticated', 'public.character_submissions', 'insert')
       or has_table_privilege('authenticated', 'public.character_submissions', 'update')
       or has_table_privilege('authenticated', 'public.character_submissions', 'delete') then
        raise exception 'CHECK FAILED: the browser roles have more than select (authenticated only) on character_submissions';
    end if;

    if not has_table_privilege('authenticated', 'public.character_submissions', 'select') then
        raise exception 'CHECK FAILED: authenticated cannot select character_submissions';
    end if;

    if not has_table_privilege('service_role', 'public.character_submissions', 'insert')
       or not has_table_privilege('service_role', 'public.character_submissions', 'update')
       or not has_table_privilege('service_role', 'public.sync_state', 'update') then
        raise exception 'CHECK FAILED: service_role lacks its grants on the panel tables';
    end if;

    if has_table_privilege('anon', 'public.sync_state', 'select')
       or has_table_privilege('authenticated', 'public.sync_state', 'select')
       or has_table_privilege('anon', 'public.sync_state', 'update')
       or has_table_privilege('authenticated', 'public.sync_state', 'update') then
        raise exception 'CHECK FAILED: the browser roles can touch sync_state';
    end if;

    -- sync_state: exactly one row, id = 1, and no second row possible
    select count(*) into n from public.sync_state where id = 1;
    if n <> 1 or (select count(*) from public.sync_state) <> 1 then
        raise exception 'CHECK FAILED: sync_state must hold exactly one row (id = 1)';
    end if;

    begin
        insert into public.sync_state (id) values (2);
        raise exception 'CHECK FAILED: sync_state accepted a second row';
    exception when check_violation then null;
    end;

    -- Visitor: no access at all
    set local role anon;
    begin
        perform 1 from public.character_submissions limit 1;
        raise exception 'CHECK FAILED: anon can read character_submissions';
    exception when insufficient_privilege then null;
    end;
    reset role;

    -- Logged-in user: needs a real auth user for the foreign key
    select id into me from auth.users order by id limit 1;

    if me is null then
        raise notice 'No users to test the submission policy with';
        return;
    end if;

    -- Inner block: the test rows are undone by the raise at its end
    begin
        -- Defaults and constraints (as the table owner, like the service role)
        insert into public.character_submissions (user_id, share_file_id, action)
        values (me, 'selftest-share-file', 'create');

        select count(*) into n
        from public.character_submissions
        where user_id = me and share_file_id = 'selftest-share-file'
          and status = 'queued' and error is null and created_at is not null and updated_at is not null;
        if n <> 1 then
            raise exception 'CHECK FAILED: submission defaults (status queued, timestamps) not applied';
        end if;

        begin
            insert into public.character_submissions (user_id, action) values (me, 'rename');
            raise exception 'CHECK FAILED: character_submissions accepted an unknown action';
        exception when check_violation then null;
        end;

        begin
            insert into public.character_submissions (user_id, action, status) values (me, 'update', 'done');
            raise exception 'CHECK FAILED: character_submissions accepted an unknown status';
        exception when check_violation then null;
        end;

        -- At most one queued row per share file (the Worker maps this to a 409 duplicate)
        begin
            insert into public.character_submissions (user_id, share_file_id, action)
            values (me, 'selftest-share-file', 'create');
            raise exception 'CHECK FAILED: a second queued submission with the same share file was accepted';
        exception when unique_violation then null;
        end;

        -- The owner sees its own row
        perform set_config('request.jwt.claims',
            json_build_object('sub', me, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', me::text, true);
        set local role authenticated;

        select count(*) into n from public.character_submissions where share_file_id = 'selftest-share-file';
        if n <> 1 then
            raise exception 'CHECK FAILED: a user cannot read own submission (saw % rows)', n;
        end if;

        -- Another user sees nothing
        perform set_config('request.jwt.claims',
            json_build_object('sub', other, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', other::text, true);

        select count(*) into n from public.character_submissions where share_file_id = 'selftest-share-file';
        if n <> 0 then
            raise exception 'CHECK FAILED: a user can read another user''s submission (saw % rows)', n;
        end if;

        -- Authenticated cannot write (back as the owner of the row)
        perform set_config('request.jwt.claims',
            json_build_object('sub', me, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', me::text, true);

        begin
            insert into public.character_submissions (user_id, action) values (me, 'create');
            raise exception 'CHECK FAILED: authenticated can insert submissions';
        exception when insufficient_privilege then null;
        end;

        begin
            update public.character_submissions set status = 'published' where user_id = me;
            raise exception 'CHECK FAILED: authenticated can update submissions';
        exception when insufficient_privilege then null;
        end;

        begin
            delete from public.character_submissions where user_id = me;
            raise exception 'CHECK FAILED: authenticated can delete submissions';
        exception when insufficient_privilege then null;
        end;

        begin
            perform 1 from public.sync_state limit 1;
            raise exception 'CHECK FAILED: authenticated can read sync_state';
        exception when insufficient_privilege then null;
        end;

        reset role;

        raise exception using errcode = 'ZZ999', message = 'undo test submission';
    exception when sqlstate 'ZZ999' then null;
    end;

    -- Nothing from the test is left behind
    select count(*) into n from public.character_submissions where share_file_id = 'selftest-share-file';
    if n <> 0 then
        raise exception 'CHECK FAILED: the test submission was not undone';
    end if;
end $$;

notify pgrst, 'reload schema';

commit;
