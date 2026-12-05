# Edge API (Cloudflare Worker)

Serves the public catalog and repository images from Cloudflare so that browsing the
site does not consume Supabase egress. Supabase is queried only by the hourly cron.

| Route | Purpose |
| --- | --- |
| `GET /catalog` | Full public catalog (KV + edge cache, ETag) |
| `POST /catalog/refresh` | Refresh now (header `X-Refresh-Secret`) |
| `GET /img/<repo path>` | Images from GitHub, cached 30 days at the edge; `/nsfw/` requires `?t=` |
| `GET /nsfw-token` | Supabase access token -> 12h image token |
| `POST /click` | Chat/download click `{ id, kind }`; de-duplicated per visitor/day, sent to Supabase every 10 min |

## Deploy

Requires `supabase/2026-12-04_catalog.sql` and `supabase/2026-12-05_click_counters.sql` to be applied first.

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
