-- ---------------------------------------------------------------------------
-- Chat / download counters (characters.global_chat_clicks / global_download_clicks,
-- exposed by get_characters as chat_clicks / download_clicks)
--
-- The browser never writes here. Clicks go to the Cloudflare Worker (POST
-- /click), which de-duplicates them per visitor and day, sums them in a Durable
-- Object and sends one batch every few minutes with the secret key
-- (service_role). The new totals reach the site with the next catalog refresh
-- (hourly cron).
--
-- Runs in a single transaction and tests itself before committing: any error
-- or failed check rolls everything back. The test increments one character and
-- undoes it.
-- ---------------------------------------------------------------------------

begin;

-- p_clicks: [{"id": "<character uuid>", "kind": "chat" | "download", "n": 3}, ...]
-- Unknown ids, other kinds and malformed items are ignored.
-- Returns how many characters were updated.
create or replace function public.add_character_clicks(p_clicks jsonb)
returns integer
language sql
volatile
security definer
set search_path = public
as $$
    with items as (
        select (e ->> 'id')::uuid as id,
               e ->> 'kind' as kind,
               least(greatest((e ->> 'n')::int, 0), 100000) as n
        from jsonb_array_elements(coalesce(p_clicks, '[]'::jsonb)) e
        where jsonb_typeof(e) = 'object'
          and e ->> 'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          and e ->> 'kind' in ('chat', 'download')
          and e ->> 'n' ~ '^[0-9]{1,9}$'
    ),
    totals as (
        select id,
               sum(n) filter (where kind = 'chat')     as chat,
               sum(n) filter (where kind = 'download') as download
        from items
        group by id
    ),
    updated as (
        update public.characters ch
        set global_chat_clicks     = coalesce(ch.global_chat_clicks, 0)     + coalesce(t.chat, 0),
            global_download_clicks = coalesce(ch.global_download_clicks, 0) + coalesce(t.download, 0)
        from totals t
        where ch.id = t.id
        returning 1
    )
    select count(*)::int from updated;
$$;

-- Only the Worker (service_role) may call it
revoke all on function public.add_character_clicks(jsonb) from public, anon, authenticated;
grant execute on function public.add_character_clicks(jsonb) to service_role;


-- Self-test -------------------------------------------------------------------

do $$
declare
    target  record;
    after   record;
    updated integer;
begin
    if has_function_privilege('anon', 'public.add_character_clicks(jsonb)', 'execute')
       or has_function_privilege('authenticated', 'public.add_character_clicks(jsonb)', 'execute') then
        raise exception 'CHECK FAILED: the browser roles can call add_character_clicks';
    end if;

    if public.add_character_clicks('[]'::jsonb) <> 0 or public.add_character_clicks(null) <> 0 then
        raise exception 'CHECK FAILED: an empty batch updated something';
    end if;

    select id, coalesce(global_chat_clicks, 0) as chat, coalesce(global_download_clicks, 0) as download
    into target
    from public.characters
    limit 1;

    if target.id is null then
        raise notice 'No characters to test the increment with';
        return;
    end if;

    -- Inner block: the increment is undone by the raise at its end
    begin
        updated := public.add_character_clicks(jsonb_build_array(
            jsonb_build_object('id', target.id, 'kind', 'chat', 'n', 2),
            jsonb_build_object('id', target.id, 'kind', 'download', 'n', 1),
            jsonb_build_object('id', target.id, 'kind', 'favorite', 'n', 5),
            jsonb_build_object('id', 'not-a-uuid', 'kind', 'chat', 'n', 1),
            jsonb_build_object('id', target.id, 'kind', 'chat', 'n', -4),
            '"garbage"'::jsonb
        ));

        select coalesce(global_chat_clicks, 0) as chat, coalesce(global_download_clicks, 0) as download
        into after
        from public.characters
        where id = target.id;

        if updated <> 1 or after.chat <> target.chat + 2 or after.download <> target.download + 1 then
            raise exception 'CHECK FAILED: expected 1 row, chat +2, download +1; got % row(s), chat %->%, download %->%',
                updated, target.chat, after.chat, target.download, after.download;
        end if;

        raise exception using errcode = 'ZZ999', message = 'undo test increment';
    exception when sqlstate 'ZZ999' then null;
    end;
end $$;

notify pgrst, 'reload schema';

commit;
