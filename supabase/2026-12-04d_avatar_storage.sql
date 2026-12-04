-- ---------------------------------------------------------------------------
-- Avatar uploads: each user may only write <their id>/avatar.png in the
-- user-avatars bucket, up to 100 KB (same limit as the settings page).
--
-- The bucket stays public, so avatars load through getPublicUrl without any
-- SELECT policy for visitors. Listing other users' files is no longer possible.
--
-- Replaces every existing policy on storage.objects. It stops if there is any
-- bucket other than user-avatars, so rules for other buckets are not lost.
-- ---------------------------------------------------------------------------

begin;

do $$
declare
    others text;
    p      record;
begin
    select string_agg(id, ', ') into others from storage.buckets where id <> 'user-avatars';
    if others is not null then
        raise exception 'Other buckets exist (%): review their policies before running this', others;
    end if;

    for p in select policyname from pg_policies
             where schemaname = 'storage' and tablename = 'objects'
    loop
        execute format('drop policy %I on storage.objects', p.policyname);
    end loop;
end $$;

update storage.buckets
set file_size_limit    = 102400,
    allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/gif']
where id = 'user-avatars';

-- upsert: true needs SELECT + INSERT + UPDATE on the object
create policy "Avatar owner can read own file"
    on storage.objects for select to authenticated
    using (bucket_id = 'user-avatars' and name = auth.uid()::text || '/avatar.png');

create policy "Avatar owner can upload own file"
    on storage.objects for insert to authenticated
    with check (bucket_id = 'user-avatars' and name = auth.uid()::text || '/avatar.png');

create policy "Avatar owner can replace own file"
    on storage.objects for update to authenticated
    using (bucket_id = 'user-avatars' and name = auth.uid()::text || '/avatar.png')
    with check (bucket_id = 'user-avatars' and name = auth.uid()::text || '/avatar.png');

create policy "Avatar owner can delete own file"
    on storage.objects for delete to authenticated
    using (bucket_id = 'user-avatars' and name = auth.uid()::text || '/avatar.png');

commit;
