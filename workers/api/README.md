# Edge API (Cloudflare Worker)

Serves the public catalog and repository images from Cloudflare so that browsing the
site does not consume Supabase egress. Supabase is queried only by the cron (every
5 min), which downloads the counters that changed and, only when its content changed,
the full catalog.

| Route | Purpose |
| --- | --- |
| `GET /catalog` | Full public catalog (KV + edge cache, ETag) |
| `POST /catalog/refresh` | Refresh now (header `X-Refresh-Secret`) |
| `GET /img/<repo path>` | Images from GitHub, cached 30 days at the edge; `/nsfw/` requires `?t=` |
| `GET /nsfw-token` | Supabase access token -> 12h image token |
| `GET /stats` | Current counters `{ id: [chat, download, favorites, trend] }` (KV + 60 s edge cache) |
| `POST /click` | Chat/download click `{ id, kind }`; per visitor (IP or IPv6 /64) and day: 3 chats and 1 download per character, 100 clicks in total; sent to Supabase every 3 min |

## Deploy

Requires `supabase/2026-12-04_catalog.sql`, `supabase/2026-12-05_click_counters.sql` and `supabase/2026-12-05c_catalog_changes_updated_at.sql` to be applied first.

```sh
cd workers/api
npx wrangler login
npx wrangler kv namespace create CATALOG     # put the id in wrangler.toml
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put NSFW_TOKEN_SECRET     # long random string
npx wrangler secret put REFRESH_SECRET        # long random string
npx wrangler deploy
curl https://db.characters.quest/catalog | head -c 300
```

After the scraper adds characters, refresh without waiting for the cron:

```sh
curl -X POST -H "X-Refresh-Secret: <secret>" https://db.characters.quest/catalog/refresh
```
