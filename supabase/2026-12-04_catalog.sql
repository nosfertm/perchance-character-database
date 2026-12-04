-- ---------------------------------------------------------------------------
-- Public catalog + per-user favorites
--
-- Goal: stop serving the character list straight from Supabase on every page
-- view (egress). The whole public catalog is built here once and cached by the
-- Cloudflare Worker (workers/api); browsers never hit this function directly
-- unless the worker is down.
--
-- Run this in the Supabase SQL Editor. It only ADDS functions; nothing existing
-- is changed or dropped.
-- ---------------------------------------------------------------------------

-- Full public catalog, without any per-user field.
-- Reuses get_characters so the category/tag aggregation stays in one place.
create or replace function public.get_catalog()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    with src as (
        select jsonb_array_elements(
            (public.get_characters(
                page_number     => 1,
                page_size       => 100000,
                sort_by         => 'alphabetical',
                search_term     => '',
                current_user_id => null
            ))::jsonb -> 'characters'
        ) as c
    )
    select jsonb_build_object(
        'version', 1,
        'generated_at', now(),
        'characters', coalesce(jsonb_agg(
            (s.c - 'blur_nsfw' - 'nsfw_lock' - 'is_favorited' - 'imageUrl')
            || jsonb_build_object(
                -- Repository-relative path; the client decides which host serves it
                'image_path', regexp_replace(
                    coalesce(s.c ->> 'imageUrl', ''),
                    '^https?://cdn\.jsdelivr\.net/gh/[^/]+/[^/@]+@[^/]+/', ''
                ),
                'description', ch.description,
                'created_at', ch.created_at
            )
            order by lower(s.c ->> 'name')
        ), '[]'::jsonb)
    )
    from src s
    left join public.characters ch on ch.id = (s.c ->> 'id')::uuid;
$$;

revoke all on function public.get_catalog() from public;
grant execute on function public.get_catalog() to anon, authenticated;


-- IDs of the characters the CURRENT user favorited.
-- Uses auth.uid() instead of trusting a user id sent by the client.
create or replace function public.get_my_favorites()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select coalesce(jsonb_agg(f.character_id), '[]'::jsonb)
    from public.user_favorites f
    where auth.uid() is not null
      and f.user_id = auth.uid();
$$;

revoke all on function public.get_my_favorites() from public;
grant execute on function public.get_my_favorites() to authenticated;
