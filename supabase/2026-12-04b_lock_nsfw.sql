-- ---------------------------------------------------------------------------
-- Lock NSFW content behind login at the database level
--
-- 1. get_catalog returns every character with full content. Only the
--    Cloudflare Worker (service role / secret key) may call it; the worker
--    strips NSFW content for visitors without a valid content token.
-- 2. Anonymous REST reads of public.characters no longer include NSFW rows.
--
-- Run AFTER the worker has the SUPABASE_SERVICE_KEY secret, otherwise the
-- hourly catalog refresh fails (the site keeps serving the last cached copy).
-- ---------------------------------------------------------------------------

revoke execute on function public.get_catalog() from public, anon, authenticated;
grant execute on function public.get_catalog() to service_role;

drop policy if exists "Public can view approved characters" on public.characters;
create policy "Public can view approved characters"
    on public.characters
    for select
    using (is_approved = true and (is_nsfw = false or auth.uid() is not null));
