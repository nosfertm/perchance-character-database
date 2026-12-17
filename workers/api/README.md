# Edge API (Cloudflare Worker)

Serves the public catalog and repository images from Cloudflare so that browsing the
site does not consume Supabase egress. Supabase is queried only by the cron (every
5 min), and only for the characters whose `updated_at` moved since the previous run.
The catalog lives in the `CatalogStore` Durable Object, one row per character.

| Route | Purpose |
| --- | --- |
| `GET /catalog` | Full catalog `{ version, characters }` (60 s edge cache); NSFW content only with `X-Content-Token` |
| `GET /catalog?since=<version>` | Only what changed after that version: `{ version, delta: true, characters, removed }` |
| `POST /catalog/refresh` | Re-read every character now (header `X-Refresh-Secret`); only needed if a change was missed |
| `GET /img/<repo path>` | SFW images: static assets (no Worker run). NSFW, or added since the last deploy: from GitHub, cached 30 days at the edge; `/nsfw/` requires `X-Content-Token` |
| `GET /file/<repo path>` | Character files (.txt, .json, .gz); `/nsfw/` requires `X-Content-Token` |
| `GET /nsfw-token` | Supabase access token -> 12h content token |
| `POST /catalog/sync` | Delta read from Supabase now (header `X-Refresh-Secret`); the panel-publish Action calls it after publishing |
| `GET /panel/share-file?url=` | Author panel: streams the share `.gz` behind a share link (login required, max 2 MB) |
| `POST /panel/submit` | Author panel: queues a create/update/delete on the `panel-inbox` branch (login required) |
| `POST /panel/suggest-tags` | Author panel: description and tags suggested by Workers AI (login required) |
| `POST /click` | Chat/download click `{ id, kind }`; per visitor (IP or IPv6 /64) and day: 3 chats and 1 download per character, 100 clicks in total; sent to Supabase every 3 min |

## Deploy

Requires `supabase/2026-12-05_click_counters.sql`, `supabase/2026-12-05c_catalog_changes_updated_at.sql`
and `supabase/2026-12-05d_catalog_deltas.sql` to be applied first.

```sh
cd workers/api
npx wrangler login
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put SUPABASE_SERVICE_KEY  # secret key (service_role)
npx wrangler secret put NSFW_TOKEN_SECRET     # long random string
npx wrangler secret put REFRESH_SECRET        # long random string
npx wrangler secret put GITHUB_TOKEN          # fine-grained PAT, contents read/write on this repo (author panel)
node scripts/build-assets.mjs                 # SFW images -> public/ (static assets)
npx wrangler deploy
curl https://db.characters.quest/catalog | head -c 300
```

New characters, edits, tag changes and hidden/deleted characters reach the site
through the cron; no manual refresh is needed.

The `Deploy Worker` workflow (`.github/workflows/deploy-worker.yaml`) runs the same build and
deploy on every push to the Worker or to the SFW images, and once a day. Static asset requests
do not count towards the free plan's 100,000 requests per day; everything else does.
