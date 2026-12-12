# Author panel: publish and manage characters from the site

Date: 2026-12-11. Status: approved approach, design for the owner's final review.

## Intent

Authors of Perchance AI characters should be able to publish and maintain their own characters on the site without going through the scraper or GitHub. The author pastes the Perchance share link (or drops the exported `.gz`), the site reads the file and fills every field, the author reviews, picks tags, and publishes.

Who it is for: authors sharing **their own** characters. Not for the community correcting other people's characters (that is the future social moderation module).

## Goals

- A logged-in page ("My characters") to create, edit and delete one's own characters.
- Import from a Perchance share link or a dropped `.gz`; all content fields filled from the file, nothing retyped.
- Everything stays in sync through the repository: the repo is the source, Supabase the index, the Worker the catalog.
- Minimal delay: the author sees the character at once; everyone else within about a minute.
- Entirely free: no paid plan, no free-tier limit exceeded.
- Same folder format the scraper writes, so the sync, the site and downloads work unchanged.

## Non-goals (for now)

- Claiming characters the scraper already collected (author_id is a Perchance hash on those). Planned later: the author posts a message in the Perchance chat, the scraper links that hash to the site user. The same claim will let a real author take over a character someone else uploaded first.
- Moderation queue. Characters publish immediately, like the scraper's.
- Editing characters one does not own (except the admin).
- Generating a Perchance share link for a character that only came as a `.gz` (open item, see below).

## Anti-goals

- A second source of truth: the panel must not write character content straight into Supabase.
- A spam channel: one user must not be able to flood the catalog or repost the catalog's characters as their own.
- Embedded base64 images on `main`, even in history.
- Paid plans or exceeded free-tier limits.

## Constraints (from the existing project)

- Static site: Vue 3 via CDN, Pinia, Bootstrap 5 in `docs/`, GitHub Pages. No build step.
- Worker `workers/api` on the Cloudflare free plan: 100k requests/day, ~10 ms CPU per request. It already validates Supabase access tokens (`/nsfw-token` calls `/auth/v1/user`). So the Worker must not decompress, parse, re-compress or re-host anything.
- `CatalogStore` (Durable Object) reads Supabase deltas on a 5-minute cron. Free Durable Object limits matter (reads were near 5M/day before commit `756a8761`), so any extra sync must be a delta read, never a full one (`/catalog/refresh` is a full re-read).
- GitHub: Actions are unlimited on a public repo; REST API 5,000 requests/hour per token, secondary limit ~80 content-creating requests/minute.
- Sync rules (`.github/scripts/sync-characters.mjs`): `manifest.uuid` is the row id; `manifest.shareUrl` must not be empty; `downloadPath` must be inside the folder and exist; the folder (`sfw/` or `nsfw/`) sets `is_nsfw` but the sync never clears it; `author_id` comes from `manifest.authorId` and is only written on insert; deleted folders never delete rows; two folders with the same uuid or share link are both skipped.
- Sync workflow: the `concurrency` group keeps one pending run, so a newer push cancels a waiting run and that push's folders are never synced (existing bug, fixed here).
- Pushes made with the Actions `GITHUB_TOKEN` do not trigger other workflows.
- The site's "Chat" button opens `share_url`; "Download" serves `download_path` from the repo.
- Perchance share files live at `https://user.uploads.dev/file/<id>.gz` (`user-uploads.perchance.org` is dead); the browser will likely hit CORS, so the Worker proxies them.
- The scraper's processor (`perchance_content_scraper/.github/scripts/processor/`) already reads a share file, splits `addCharacter` into `src/` files, builds the dexie import `.gz`, re-hosts embedded images on freeimage, makes a 256 px `avatar.webp`, computes dedup keys and filters tags (`raw.mjs`, `folder.mjs`, `images.mjs`, `dedup.mjs`). It is Node (`sharp`, `zlib`), which an Action can run as is.

## Approaches considered

Where the panel writes:

| | Approach | Trade-off |
| --- | --- | --- |
| **A (chosen)** | Commit to this repo through the GitHub API; the push runs the sync | One folder format and one path into the database (the decision in `plano-ingestao.md`). |
| B | Write the row and files straight into Supabase | Instant, but two sources of truth. |
| C | One GitHub issue/PR per submission | Slowest, most moving parts; the owner wants immediate publishing. |

Where the folder is built (within A):

| | Approach | Trade-off |
| --- | --- | --- |
| Worker builds and commits to `main` | Fails the free plan's 10 ms CPU on large files; ports the scraper's code to a second runtime. |
| Workers Paid ($5/month) | Not free. |
| Raw upload committed to `main`, sync builds it | Base64 images stay in `main`'s history; two commits per publish racing the scraper; still waits for the 5-minute catalog cron. |
| **Inbox branch + Action (chosen)** | The Worker commits the raw upload to `panel-inbox`; an Action builds with the scraper's code, commits the clean folder to `main`, syncs and nudges the catalog. ~1 minute end to end, free, `main` stays clean. |

The owner picked A on 2026-12-11 and the inbox branch the same day.

## Decided with the owner

1. **Ownership: first come, for now.** A character created in the panel belongs to the user who created it: `manifest.authorId` = Supabase user id, so `characters.author_id` = user id and the existing `author.html?id=<user id>` profile lists it. Nothing proves the uploader is the Perchance author; until the claim feature exists, the admin fixes disputes by hand, and the claim will later let the real author take over. Only the owner and the admin (`user_profiles.is_admin`) edit or delete. Scraped characters are not editable in the panel.
2. **The share link is the main input.** The panel accepts a link or a dropped `.gz` but always asks for the share link (the Chat button and the sync need it). Whether Perchance can open a `.gz` hosted elsewhere is an open item on the owner's side (`docs/debug/pendencias.md`).
3. **Publish immediately, with guards:** a per-user daily limit (proposed 10 actions/day); no character whose share link is already in the database (hidden rows included); nsfwjs in the browser forces `nsfw/` when it flags the avatar.
4. **Tags** from `categories.json` with autocomplete, plus a "suggest tags" button backed by a free AI.
5. **Avatar** from the file or a new upload, 256 px webp made in the browser.
6. **Edit** keeps the uuid and appends to `changelog.json`. **Delete** hides the row and removes the folder.
7. **Build in an Action from an inbox branch** (the flow below), so it is free, keeps `main` clean and takes about a minute.

## Design

### Flow

```
Author ── link or .gz ──► My characters page (browser)
   │  parse, fill fields, avatar → 256 px webp, nsfwjs, tags
   ▼
POST /panel/submit (Worker, I/O only)
   │  verify user · daily limit · owner · duplicate · size caps
   │  one commit to branch panel-inbox: inbox/<submission id>/{request.json, share.gz, avatar.webp}
   │  insert character_submissions row (status: queued)
   ▼
Action "panel-publish" (on push to panel-inbox)
   │  for every inbox entry: build the folder with the scraper's code
   │  (src/, dexie .gz, images re-hosted on freeimage, manifest, changelog)
   │  one commit to main (create / update / move / delete)
   │  run sync-characters.mjs for those folders → Supabase
   │  mark submissions published / failed (with reason)
   │  POST /catalog/sync on the Worker (delta read, not a full refresh)
   │  remove the processed inbox entries
   ▼
Catalog updated (~1 minute after the click); the panel shows "published"
```

The author's own list shows the submission immediately ("publishing…"), so the wait is only visible to them as a status.

### Site: `docs/my-characters.html` + `docs/js/my-characters.js`

- Linked from the user dropdown in `docs/components/navbar.html` ("My characters"). Requires login; otherwise shows the login modal.
- **List:** the user's characters from the catalog (`author_id === user.id`) merged with their `character_submissions` rows (queued, published, failed with the reason, or stuck when queued for more than 30 minutes).
- **New character:**
  1. Paste a share link or drop a `.gz`. A link goes through `GET /panel/share-file?url=…` (Worker proxy, logged-in only, only `user.uploads.dev` / `user-uploads.perchance.org`, size cap); a file is read locally. Decompress with `DecompressionStream('gzip')`.
  2. Read `addCharacter` and show the content fields (name, roleInstruction, reminderMessage, initialMessages, scene, user/systemCharacter, loreBookUrls, image prompt fields, customCode) read-only for review.
  3. Editable: description, rating, tags (autocomplete from `categories.json`, "suggest" button), avatar.
  4. Avatar: extract or upload, resize to 256 px webp on a canvas (first frame), run nsfwjs (loaded from a CDN only on this page).
  5. Publish → `POST /panel/submit`.
- **Edit:** same form, prefilled from the repo folder (Worker `/file/` route). "Update from a new link/file" replaces the content; metadata fields edit in place.
- **Delete:** confirm, then `POST /panel/submit` with `action: "delete"`.
- **Content is edited in Perchance (my call).** "Chat" opens Perchance's copy of the character. If the site let authors edit roleInstruction or messages, the download (repo copy) and the chat (Perchance copy) would silently differ. Content fields change only by importing a new link/file; description, rating, tags and avatar are site metadata.

### Worker (`workers/api`)

Routes, all requiring `Authorization: Bearer <Supabase access token>` verified via `/auth/v1/user` (as `/nsfw-token` does):

- `GET /panel/share-file?url=<share link>` → the share `.gz` bytes (proxy).
- `POST /panel/submit` → `{ action: create|update|delete, characterId?, shareUrl, form: { description, rating, tags }, shareGz (base64), avatarWebp (base64), imageNsfw }`.
  - Checks, all network I/O, no parsing of the share file: daily limit (count of today's `character_submissions` for the user); owner on update/delete (the row's `author_id` in Supabase, or admin); duplicate (the share file id/link against `characters.share_url` over every row, hidden ones included, excluding the character being updated); size caps on the base64 payloads; share link format.
  - Commits `inbox/<submission id>/request.json` (+ `share.gz`, `avatar.webp`) to `panel-inbox` with the Git Data API (blobs → tree → commit → ref), retrying on a non-fast-forward. The base64 the browser sent goes straight into the blob request, so the Worker never decodes it.
  - Inserts the `character_submissions` row and returns its id.
- `POST /panel/suggest-tags` → tags and a description suggestion from a free AI (Workers AI binding), constrained to `categories.json`.
- `POST /catalog/sync` (header `X-Refresh-Secret`) → `catalogStore(env).sync()` without `full`: the same delta read the cron does, so the Action can make a new character visible at once.
- Secrets: `GITHUB_TOKEN` (fine-grained PAT, contents read/write on this repo only).

### Action `.github/workflows/panel-publish.yaml`

- Trigger: push to `panel-inbox`; `concurrency` with one run at a time. Each run processes **every** entry present in `inbox/` (not only the pushed ones), so a cancelled pending run loses nothing.
- Script `.github/scripts/panel-publish.mjs`, using the scraper's processor modules (`folder.mjs`, `images.mjs`, `raw.mjs`) — vendored into this repo or checked out from the scraper; the builder picks, with a test over shared fixtures so both stay in step.
- Per entry:
  - **create:** new v4 uuid, folder `ai-character-chat/characters/<sfw|nsfw>/<Name> by <display name>/` (unique suffix like the scraper), files as the scraper writes them: `manifest.json` (`source: "PANEL"`, `authorId` = user id, `author` = profile display name), `src/*`, the share `.gz` with embedded images re-hosted on freeimage (cap 20 images; secret `FREEIMAGE_KEY`), the dexie import `character_<folder>.gz`, `avatar.webp`, `metadata.json`, `changelog.json`. The build fails the entry if any `data:image` survives.
  - **update:** same, keeping the uuid and appending to `changelog.json`; a rating or name change moves the folder.
  - **delete:** removes the folder and sets `characters.is_approved = false` (rows are not deleted, so favorites and counters are not cascaded away).
  - rating: `nsfw/` when the author picked NSFW or `imageNsfw` is true.
- One commit to `main` for all entries of the run, then `sync-characters.mjs` for exactly those folders (same process, same service key), then the submissions update, then `POST /catalog/sync`, then a commit removing the processed entries from `panel-inbox`.
- `panel-inbox` history is reset to an empty orphan commit periodically (e.g. weekly, when the inbox is empty), so raw uploads do not pile up.

### Sync changes (`sync-characters.mjs` and its workflow)

- **Dropped pushes (existing bug):** the push workflow diffs from the last commit it actually synced (a one-row `sync_state` table in Supabase), not from `github.event.before`.
- **Rating downgrade:** for `manifest.source === "PANEL"` the folder sets `is_nsfw` both ways (the owner is the "person who decides"). The panel only allows NSFW → SFW when nsfwjs does not flag the avatar.
- The panel's commits to `main` are made with the Actions token, so they do not trigger the push sync; `panel-publish` runs the sync itself. The two must not overlap on the same rows: they share a `concurrency` group, or the builder shows why overlap is harmless (writes compare before updating).

### Database: one migration in `supabase/`

- `character_submissions` (id, user_id, character_id, action, status `queued|published|failed`, error, created_at, updated_at). Written only with the service key (Worker, Action); the user reads their own rows (RLS `user_id = auth.uid()`).
- `sync_state` (one row: last synced commit).

### Limits per publish

| Piece | Use | Free limit |
| --- | --- | --- |
| Worker | 1–2 requests, I/O only | 100k requests/day, 10 ms CPU each |
| Durable Object | delta read of the changed rows | 5M reads/day |
| GitHub API | ~6–8 calls (inbox commit) | 5,000/h; ~80 creations/min |
| GitHub Actions | 1 run (several entries batch into one) | unlimited (public repo) |
| freeimage | 1 upload per embedded image | as the scraper today |
| Supabase | a few KB | 5 GB egress/month |

## Left to the builder

- Exact caps (payload sizes, field lengths, daily count) and error copy.
- Vendoring vs checking out the scraper's modules, and the shared fixtures test.
- Page layout, within the site's existing Bootstrap look.
- Whether `/panel/*` lives in `index.js` or a separate module.
- The roleInstruction-hash dedup (needs a per-character hash the Worker can look up); the share-link check is the minimum.

## Open items

- Owner: can Perchance open a `.gz` not hosted on its uploads server (would give `.gz`-only characters a Chat button)? Tracked in `docs/debug/pendencias.md`.
- Later: claim scraped characters (and disputed uploads) via a Perchance chat message.
