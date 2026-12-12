# Author Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Logged-in authors publish, edit and delete their own Perchance characters from the site by pasting a share link or dropping the exported `.gz`.

**Architecture:** The browser parses the share file and fills the form. The Worker checks login, limits, ownership and duplicates (network I/O only) and commits the raw upload to the `panel-inbox` branch. An Action builds the character folder with the scraper's processor modules, commits it to `main`, runs the sync to Supabase, records each submission's status and asks the Worker to read the catalog delta at once.

**Tech Stack:** Vue 3 + Pinia + Bootstrap 5 via CDN (no build), Cloudflare Worker (free plan), Supabase (PostgREST + SQL migrations), GitHub Actions + Git Data API, Node 24 `node --test`, the scraper's processor modules (`sharp`, `zlib`).

**Spec:** `docs/superpowers/specs/2026-12-11-author-panel-design.md`

## Global Constraints

- Everything free: Cloudflare free plan (10 ms CPU per request, 50 subrequests), GitHub Actions on a public repo, Supabase free plan. The Worker never decompresses, parses or re-encodes uploads.
- The repo is the source of truth; the panel never writes character content to Supabase. Only `characters.is_approved = false` on delete and the `character_submissions` / `sync_state` rows are written directly.
- No `data:image` base64 may reach `main`.
- Folder format = what the scraper's `buildCharacterFiles` writes, with `manifest.source = "PANEL"`, `manifest.authorId` = Supabase user id, `manifest.author` = `user_profiles.nickname` (fallback `Anonymous`).
- Daily limit: 10 submissions (create + update + delete) per user per rolling 24 h.
- Upload caps: share `.gz` ≤ 2 MB, `avatar.webp` ≤ 300 KB, description ≤ 2,000 chars, ≤ 40 tags.
- Embedded images re-hosted on freeimage, at most 20 distinct images per character.
- nsfwjs thresholds as the scraper: `{ Porn: 0.7, Sexy: 0.8, Hentai: 0.7 }`; any one over → NSFW.
- Content fields (roleInstruction, messages, etc.) are read-only in the panel; only description, rating, tags and avatar are edited on the site.
- Code, comments, SQL, commit messages and docs in English. Commits as `nosfertm <nosfertm@gmail.com>`; the owner pushes.
- Match the surrounding code: 4-space indent, ES modules, JSDoc-style block comments only where the existing files use them.

## Review Focus

1. Names with emoji, accents or only symbols (e.g. `✨`, `L'yra`) must still give a valid, unique folder (`unnamed` when the sanitizer empties it) — test in Task 5.
2. Share links pasted in other shapes (URL-encoded `%7E`, trailing spaces, a direct `user.uploads.dev/file/<id>.gz` link) must resolve to the same file id — test in Task 3.
3. The same share link submitted twice before the first one is synced (double click, two tabs) must be rejected the second time — the duplicate check also looks at queued submissions — test in Task 4.
4. An edit or delete sent while an earlier submission for the same character is still queued must be rejected with a clear message — test in Task 4.
5. A share file without any avatar (or with a dead image URL) must ask for an upload instead of failing at build time — test in Task 3 (`avatarSource` returns `none`) and the page requires an avatar before Publish.

---

### Task 1: Database migration

**Files:**
- Create: `supabase/2026-12-11_author_panel.sql`

**Interfaces:**
- Produces: table `public.character_submissions (id uuid pk default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade, character_id uuid, share_file_id text, action text check in ('create','update','delete'), status text not null default 'queued' check in ('queued','published','failed'), error text, created_at timestamptz default now(), updated_at timestamptz default now())`, index `(user_id, created_at)`, index `(share_file_id) where status = 'queued'`, index `(character_id) where status = 'queued'`. RLS on; policy select `user_id = auth.uid()` for `authenticated`; no insert/update/delete grants to `anon`/`authenticated`; all to `service_role`.
- Produces: table `public.sync_state (id int primary key default 1 check (id = 1), last_commit text, updated_at timestamptz default now())`, one row inserted; no grants to `anon`/`authenticated`.

- [ ] **Step 1: Write the migration** in the style of `supabase/2026-12-05_click_counters.sql`: header comment explaining who writes each table, `begin;` … self-test block (insert a submission as service role, check RLS hides it from another `auth.uid()` set via `set local request.jwt.claims`, roll the test row back) … `commit;`.
- [ ] **Step 2: Add the owner step** to `docs/debug/pendencias.md` ("apply `supabase/2026-12-11_author_panel.sql` in the SQL editor") — the owner applies migrations; Claude does not have database access.
- [ ] **Step 3: Commit**

```bash
git add supabase/2026-12-11_author_panel.sql
git commit -m "Add the author panel tables (submissions, sync state)"
```

---

### Task 2: Sync — resume from the last synced commit; PANEL ratings both ways

**Files:**
- Modify: `.github/scripts/sync-characters.mjs` (`parseArgs`, `main`, `buildPlan` NSFW rule near line 446, new exports)
- Modify: `.github/workflows/sync-characters-to-supabase.yaml` (range step)
- Create: `.github/scripts/test/sync-characters.test.mjs`

**Interfaces:**
- Produces: `export function nsfwDecision(row, desired, manifest) -> { is_nsfw: boolean, kept: boolean }` — row NSFW + folder sfw keeps NSFW (`kept: true`) unless `manifest.source === 'PANEL'`.
- Produces: `export async function syncedRange(db, root, head) -> { base: string|null, head: string }` — reads `sync_state.last_commit`; `base: null` (full) when unset or not fetchable (`git cat-file -e`, then `git fetch --no-tags --depth=1 origin <sha>`).
- Produces: `export async function saveSyncedCommit(db, base, head) -> boolean` — `PATCH sync_state?id=eq.1&last_commit=<eq.base | is.null>` with `{ last_commit: head }`; false when another run moved it.
- Produces: CLI flag `--since-synced` (also used by Task 6).

- [ ] **Step 1: Write the failing tests**

```js
test('PANEL folder moved to sfw clears is_nsfw', () => {
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: false }, { source: 'PANEL' }), { is_nsfw: false, kept: false });
});
test('scraper folder moved to sfw keeps is_nsfw', () => {
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: false }, { source: 'SCRAPER' }), { is_nsfw: true, kept: true });
});
test('syncedRange falls back to full when sync_state is empty', async () => {
    const db = { request: async () => [{ last_commit: null }] };
    assert.deepEqual(await syncedRange(db, tmpRepo, 'HEAD'), { base: null, head: 'HEAD' });
});
test('saveSyncedCommit sends the optimistic filter', async () => { /* fake db.request records the path; expect 'sync_state?id=eq.1&last_commit=eq.abc' */ });
```

`tmpRepo`: a `git init` in `fs.mkdtempSync` with one commit (helper in the test file).

- [ ] **Step 2: Run and see them fail** — `node --test .github/scripts/test/` → FAIL, `nsfwDecision is not a function`.
- [ ] **Step 3: Implement** the three exports; `buildPlan` calls `nsfwDecision` where it now pushes to `plan.nsfwKept`; `buildPlan` needs `entry.manifest` (already set by `readFolder`). In `main`, `--since-synced` → `syncedRange`, then the existing `--base/--head` path (or `--full` when `base` is null); after `applyPlan` (not on dry run, also when there was nothing to write) → `saveSyncedCommit`. Update the header comment's usage block.
- [ ] **Step 4: Run tests** — PASS.
- [ ] **Step 5: Workflow** — push events run `node .github/scripts/sync-characters.mjs --since-synced --report=sync-report.md`; drop the "Pick the folders to sync" step for push events (the script fetches the base commit itself); keep `workflow_dispatch` as is. Update the workflow header comment (why: a cancelled pending run no longer loses folders).
- [ ] **Step 6: Dry run locally** — `node .github/scripts/sync-characters.mjs --base=HEAD~1 --head=HEAD --dry-run` without env → expected: exits with the "SUPABASE_URL" error, proving argument parsing still works (no service key locally).
- [ ] **Step 7: Commit** — `git commit -m "Sync from the last synced commit; panel ratings follow the folder"`.

---

### Task 3: Share-file module for the browser

**Files:**
- Create: `docs/js/share-file.js`
- Create: `.github/scripts/test/share-file.test.mjs` (imports `../../../docs/js/share-file.js`)
- Create: `.github/scripts/test/fixtures/share-small.gz` (copy of `ai-character-chat/characters/sfw/Asoda by s4pph1r3/2375bbce1cb8c066942544e91486f661.gz`, name `Asoda`)

**Interfaces:**
- Produces (pure, Node- and browser-safe; uses `DecompressionStream`, no DOM):
  - `shareFileId(input: string) -> string|null` — lower-case id from a share link (`…?data=Name~<id>.gz`, URL-encoded `%7E` too) or a direct `user.uploads.dev|user-uploads.perchance.org/file/<id>.gz` link; trims.
  - `async readShareFile(bytes: ArrayBuffer|Uint8Array) -> { data, character }` — gunzip + JSON; throws `Error('not-a-character')` when `data.addCharacter?.roleInstruction` is empty.
  - `CONTENT_FIELDS: string[]` — `name, roleInstruction, reminderMessage, initialMessages, scene, userCharacter, systemCharacter, loreBookUrls, imagePromptPrefix, imagePromptSuffix, imagePromptTriggers, customCode` (same set as the scraper's `SRC_FIELDS` minus `avatar`).
  - `avatarSource(character) -> { kind: 'data', dataUrl } | { kind: 'url', url } | { kind: 'none' }` — same rules as the scraper's `images.mjs` (dead `user-uploads.perchance.org` host rewritten to `user.uploads.dev`).
  - `NSFW_THRESHOLDS`, `isNsfw(predictions) -> boolean` — same as scraper `nsfw.mjs`.
  - `bytesToBase64(bytes) -> string`.
- Browser-only helper, same file, not unit-tested: `async toAvatarWebp(blobOrUrl) -> Blob` (canvas, first frame, fit inside 256 px, `quality 0.8`).

- [ ] **Step 1: Write the failing tests**

```js
test('share link and direct file link give the same id', () => {
    assert.equal(shareFileId('https://perchance.org/ai-character-chat?data=SPAMTON_G._SPAMTON~d1249b70d5e4d44cf8e884ce440e7ff0.gz'), 'd1249b70d5e4d44cf8e884ce440e7ff0');
    assert.equal(shareFileId(' https://perchance.org/ai-character-chat?data=X%7ED1249B70D5E4D44CF8E884CE440E7FF0.gz '), 'd1249b70d5e4d44cf8e884ce440e7ff0');
    assert.equal(shareFileId('https://user.uploads.dev/file/d1249b70d5e4d44cf8e884ce440e7ff0.gz'), 'd1249b70d5e4d44cf8e884ce440e7ff0');
    assert.equal(shareFileId('https://example.com/whatever'), null);
});
test('readShareFile reads the fixture', async () => {
    const { character } = await readShareFile(fs.readFileSync(fixture));
    assert.equal(character.name, 'Asoda');
});
test('readShareFile rejects a file without roleInstruction', async () => { /* gzip {addCharacter:{name:'x'}} → rejects 'not-a-character' */ });
test('avatarSource: none, data, dead host', () => {
    assert.deepEqual(avatarSource({}), { kind: 'none' });
    assert.equal(avatarSource({ avatar: { url: 'https://user-uploads.perchance.org/file/a.png' } }).url, 'https://user.uploads.dev/file/a.png');
});
test('isNsfw uses the scraper thresholds', () => {
    assert.equal(isNsfw([{ className: 'Sexy', probability: 0.79 }]), false);
    assert.equal(isNsfw([{ className: 'Porn', probability: 0.71 }]), true);
});
```

- [ ] **Step 2: Run** `node --test .github/scripts/test/` → FAIL (module missing).
- [ ] **Step 3: Implement** `docs/js/share-file.js`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Add the share-file reader for the author panel"`.

---

### Task 4: Worker panel routes

**Files:**
- Create: `workers/api/src/panel.js`
- Modify: `workers/api/src/index.js` (route table + header comment; `panel.js` builds its own service headers from `deps.env` so it never imports `index.js`)
- Modify: `workers/api/wrangler.toml` (`[ai] binding = "AI"`; secret list comment: `GITHUB_TOKEN`)
- Create: `workers/api/test/panel.test.mjs`

**Interfaces:**
- Consumes: `shareFileId` from Task 3 (import `../../../docs/js/share-file.js` is not possible in the bundle → copy the 10-line function into `panel.js` with a comment pointing to `docs/js/share-file.js`; the test asserts both agree on the Task 3 cases).
- Consumes: tables from Task 1.
- Produces routes (all `Authorization: Bearer <access_token>`, verified with `/auth/v1/user`; 401 `{ error: 'Login required' | 'Invalid session' }`):
  - `GET /panel/share-file?url=` → streams `https://user.uploads.dev/file/<id>.gz` (no buffering), 400 for a bad link, 413 over 2 MB (`content-length`).
  - `POST /panel/submit` (multipart: `meta` JSON `{ action, characterId?, shareUrl, form: { description, rating: 'sfw'|'nsfw', tags: { [category]: string[] }, aiSuggested: boolean }, imageNsfw: boolean }`, `shareGz` base64 text (create: required; update: optional), `avatarWebp` base64 text (create: required; update: optional)) → `202 { submissionId }`; errors `400 invalid`, `403 not-owner`, `409 duplicate | busy`, `429 daily-limit`.
  - `POST /panel/suggest-tags` (JSON `{ name, excerpt }`, excerpt ≤ 4,000 chars) → `{ description, tags }` from Workers AI (`@cf/meta/llama-3.1-8b-instruct`), tags filtered to `categories.json` category names.
  - `POST /catalog/sync` (header `X-Refresh-Secret`) → `{ ok: true, ...await catalogStore(env).sync() }` (delta, never `full`).
- Produces in `panel.js` (exported for tests; `deps = { fetch, env, now }`):
  - `async verifyUser(request, deps) -> { id } | null`
  - `async checkSubmission(meta, user, deps) -> { ok: true, profile } | { ok: false, status, error }` — order: daily limit (`character_submissions?user_id=eq.<id>&created_at=gte.<now-24h>`, `Prefer: count=exact`) → owner (update/delete: `characters?id=eq.<id>&select=author_id`; admin via `user_profiles.is_admin`) → busy (a `queued` submission for the same `character_id`) → duplicate (`characters?share_url=ilike.*~<fileId>.gz*&select=id` excluding `characterId`, plus `character_submissions?share_file_id=eq.<fileId>&status=eq.queued`).
  - `async commitToInbox(files: { path, base64?, text? }[], message, deps) -> commitSha` — Git Data API on `refs/heads/panel-inbox`: get ref → get commit → `POST blobs` (body built by string concatenation, never re-encoding the base64) → `POST trees` with `base_tree` → `POST commits` → `PATCH refs` (`force: false`); on 422 retry from "get ref", 3 attempts.
  - Inbox layout: `inbox/<submissionId>/request.json` (`{ submissionId, action, userId, author, characterId, shareUrl, shareFileId, form, imageNsfw, createdAt }`), `inbox/<submissionId>/share.gz`, `inbox/<submissionId>/avatar.webp`.
- Order in `/panel/submit`: verify → parse multipart (`request.formData()`) → caps → `checkSubmission` → generate `submissionId` (`crypto.randomUUID()`) → `commitToInbox` → insert `character_submissions` (status `queued`). A commit failure returns 502 and inserts nothing.

- [ ] **Step 1: Write the failing tests** with a fake `fetch` that routes by URL and records calls:

```js
test('daily limit returns 429 at 10', async () => { /* count header content-range 0-9/10 → { ok:false, status:429, error:'daily-limit' } */ });
test('update by a non-owner is 403', async () => { /* characters author_id = other, is_admin false */ });
test('admin may update any character', async () => {});
test('second create with a queued share file id is 409 duplicate', async () => {});
test('update while a queued submission exists for the character is 409 busy', async () => {});
test('commitToInbox retries on 422 and keeps the base64 untouched', async () => {
    // first PATCH refs → 422, second → 200; assert the blob body contains the exact base64 string sent
});
test('shareFileId copy agrees with docs/js/share-file.js', () => { /* the Task 3 cases */ });
```

- [ ] **Step 2: Run** `node --test workers/api/test/` → FAIL.
- [ ] **Step 3: Implement** `panel.js` and wire the routes in `index.js` (add them to the header route list).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Local smoke test** — `cd workers/api && npx wrangler dev --local`; `curl -i -X POST http://127.0.0.1:8787/panel/submit` → `401 {"error":"Login required"}`; `curl -i "http://127.0.0.1:8787/panel/share-file?url=x"` → 401.
- [ ] **Step 6: Commit** — `git commit -m "Add the author panel routes to the Worker"`.

---

### Task 5: Folder builder for inbox entries

**Files:**
- Create: `.github/scripts/panel-build.mjs`
- Create: `.github/scripts/test/panel-build.test.mjs`

**Interfaces:**
- Consumes: the scraper's modules, imported from `process.env.SCRAPER_DIR` (default `../perchance_content_scraper`) + `/.github/scripts/processor/`: `buildCharacterFiles`, `uniqueFolderName`, `filterCategories` (`folder.mjs`), `replaceDataImages`, `hasDataImage`, `uploadFreeimage` (`images.mjs`). Inbox layout from Task 4.
- Produces:
  - `folderBaseName(name, author) -> string` — the scraper collector's `sanitizeString` rules (`perchance_comment_scraper.js` lines 137–151) applied to each part, `'unnamed'` when empty, `` `${name} by ${author}` ``, cut to 100 chars.
  - `async buildEntry(entryDir, { root, now, upload, categories }) -> { action, submissionId, characterId, writes: Map<relPath, Buffer|string>, removes: string[], hide: string|null, error: string|null }` — paths relative to the repo root.
    - create: new `crypto.randomUUID()`, rating = `nsfw` if `form.rating === 'nsfw' || imageNsfw`, folder `ai-character-chat/characters/<rating>/<uniqueFolderName(folderBaseName(...))>`; `entry` for `buildCharacterFiles` = `{ folder, data, metadata: { characterName, link: shareUrl, fileId: '<id>.gz', authorName: author, authorId: userId, folderName }, captured: null, gzName: '<id>.gz', fileHash: sha256(share.gz) }`, `analysis = { description: form.description, categories: filterCategories(form.tags, categories) }`; after building, set `manifest.source = 'PANEL'`, `manifest.authorId = userId`, `manifest.author = author`; changelog `changes: ['Published via the author panel']`; drop `aiAnalysis.json` unless `form.aiSuggested`. Distinct embedded images > 20 → `error: 'too-many-images'`; any upload failure → `error: 'image-upload-failed'`.
    - update: read the existing folder by `characterId` (scan `manifest.uuid` under both ratings); new `share.gz` → rebuild like create keeping uuid and `changelog.created`, removing the old `src/`, old share `.gz` and old import `.gz`; no new `share.gz` → only `manifest.description`, `manifest.categories`, avatar. New rating or new name → `removes` the old folder and writes the new one. Changelog: bump minor version, `type: 'update'`.
    - delete: `removes` the folder, `hide = characterId`.
  - The function never writes to disk; Task 6 applies `writes`/`removes`.

- [ ] **Step 1: Write the failing tests** (fixture: Task 3's `share-small.gz` in a temp inbox entry; `upload` fake returns `https://iili.io/x.png`; temp repo root with one existing panel folder for update/delete):

```js
test('folderBaseName handles emoji-only and accented names', () => {
    assert.equal(folderBaseName('✨✨', 'Zoë'), 'unnamed by Zoe');
    assert.equal(folderBaseName("L'yra the Elder", 'Lex'), 'Lyra_the_Elder by Lex');
});
test('create writes a PANEL manifest that passes the sync validation', async () => {
    const result = await buildEntry(dir, opts);
    const manifest = JSON.parse(result.writes.get(`${result.folder}/manifest.json`));
    assert.equal(manifest.source, 'PANEL');
    assert.equal(manifest.authorId, request.userId);
    // apply writes into the temp root, then readFolders(root) from sync-characters.mjs reports no errors for it
});
test('imageNsfw forces the nsfw folder', async () => {});
test('no data:image survives in any written file', async () => {});
test('more than 20 embedded images fails the entry', async () => {});
test('metadata-only update keeps src/ and the uuid, bumps changelog', async () => {});
test('rating change moves the folder', async () => {});
test('delete removes the folder and hides the uuid', async () => {});
```

- [ ] **Step 2: Run** `node --test .github/scripts/test/` (scraper checked out beside this repo, `npm ci` done there) → FAIL.
- [ ] **Step 3: Implement** `panel-build.mjs`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Build character folders from author panel submissions"`.

---

### Task 6: Publish Action

**Files:**
- Create: `.github/scripts/panel-publish.mjs`
- Create: `.github/workflows/panel-publish.yaml`
- Create: `.github/scripts/test/panel-publish.test.mjs`

**Interfaces:**
- Consumes: `buildEntry` (Task 5), `supabaseClient`, `--since-synced` (Task 2), `/catalog/sync` (Task 4).
- Produces: `panel-publish.mjs build --inbox=<dir> --root=<repo>` → applies every entry's writes/removes to `<root>`, writes `panel-results.json` (`[{ submissionId, characterId, action, error }]`), PATCHes `characters?id=eq.<hide>` `{ is_approved: false }`; `panel-publish.mjs finish --results=panel-results.json` → per result: `error` → `failed` with the error; delete → `published`; create/update → `published` if `characters?id=eq.<characterId>` exists, else `failed` with `'sync rejected the folder (see the Action summary)'`; PATCHes `character_submissions` (`status`, `error`, `character_id`, `updated_at`).
- Workflow:
  - `on: push: branches: [panel-inbox]` + `schedule: '0 4 * * 1'` (weekly reset) + `workflow_dispatch`.
  - `concurrency: { group: panel-publish, cancel-in-progress: false }`; `permissions: contents: write`.
  - Job steps: checkout `main` (path `db`, `fetch-depth: 2`), checkout `panel-inbox` (path `inbox`), checkout `nosfertm/perchance_content_scraper` `main` (path `scraper`, then `npm ci` in it), Node 24; if `inbox/inbox` empty → skip to reset; `build`; commit in `db` as `github-actions[bot]` with message `Publish N character(s) from the author panel`, `git push` with up to 3 `git pull --rebase` retries; `node db/.github/scripts/sync-characters.mjs --since-synced --report=sync-report.md` (env `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`); `finish`; `curl -fsS -X POST -H "X-Refresh-Secret: $WORKER_REFRESH_SECRET" https://db.characters.quest/catalog/sync`; in `inbox`, `git rm -r` the processed `inbox/<id>` dirs, commit, push (retry on reject).
  - Schedule run: when `inbox/` is empty, replace `panel-inbox` with an orphan commit holding `inbox/.gitkeep` (`git push --force`).
  - Secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (exist), `FREEIMAGE_KEY`, `WORKER_REFRESH_SECRET` (owner adds).

- [ ] **Step 1: Write the failing tests** for `finish` with a fake db: error → failed; missing row → failed with the sync message; present row → published.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** both subcommands. **Step 4: Run** → PASS.
- [ ] **Step 5: Lint the workflow** — `npx --yes @action-validator/cli .github/workflows/panel-publish.yaml` → no errors.
- [ ] **Step 6: Commit** — `git commit -m "Add the author panel publish Action"`.

---

### Task 7: "My characters" page

**Files:**
- Create: `docs/my-characters.html` (head copied from `docs/user-settings.html`; nsfwjs + tfjs from jsdelivr with exact pinned versions, loaded only here)
- Create: `docs/js/my-characters.js` (`mountPage` like `docs/js/user-settings.js`)
- Create: `docs/js/panel-api.js`
- Create: `docs/css/my-characters.css`
- Modify: `docs/components/navbar.html` (dropdown item `My characters` → `my-characters.html`, icon `fa-pen-to-square`, after "My profile")

**Interfaces:**
- Consumes: Task 3 module; Task 4 routes; `loadCatalog`, `loadCategories`, `getNsfwToken`, `fetchRepoFile` (`docs/js/catalog.js`); `supabase` (`docs/js/supabase.js`) for the session and for `character_submissions` (RLS read).
- Produces `panel-api.js`: `fetchShareFile(link) -> ArrayBuffer`, `submitCharacter({ meta, shareGz?, avatarWebp? }) -> { submissionId }`, `suggestTags({ name, excerpt }) -> { description, tags }`, `class PanelError extends Error { status; code }`.

Behaviour (manual verification, the site has no UI test harness):
- Not logged in → the login modal; the form state is kept in memory, so a 401 mid-publish reopens login and the same Publish retries.
- List = catalog rows with `author_id === user.id` merged with `character_submissions` (badges: Publishing…, Published, Failed: <error>, Stuck after 30 min). Poll every 15 s while any is queued.
- New: link field + drop zone → `readShareFile` → content fields read-only (collapsed long text) → editable description (with "Suggest" → `suggestTags`), rating, tag picker from `loadCategories()` with autocomplete, avatar (from `avatarSource`, else required upload) → `toAvatarWebp` → nsfwjs → if NSFW, rating locked to NSFW with a note.
- Edit: prefill from `fetchRepoFile(<folder>/manifest.json)`; "Replace from a new link/file"; NSFW → SFW allowed only when nsfwjs passes the current avatar.
- Delete: Bootstrap confirm modal (no `confirm()`), then submit `action: 'delete'`.
- Error codes → copy: `daily-limit` "You reached today's limit of 10 changes.", `duplicate` "This character is already in the catalog.", `busy` "This character is still being published. Try again in a minute.", `not-owner` "You can only change your own characters.", `not-a-character` "This file is not a Perchance character."

- [ ] **Step 1: Build the page.**
- [ ] **Step 2: Verify in the browser** (Live Server `http://127.0.0.1:5500/docs/my-characters.html`, `wrangler dev --local` with `apiBaseUrl` pointed at it temporarily, never committed): load `https://perchance.org/ai-character-chat?data=Asoda~2375bbce1cb8c066942544e91486f661.gz` → fields fill; drop the fixture `.gz` → same; no avatar file → Publish disabled until upload; console has no errors. Screenshot for the owner.
- [ ] **Step 3: Commit** — `git commit -m "Add the My characters page"`.

---

### Task 8: Docs, owner steps, deploy

**Files:**
- Modify: `docs/debug/projeto.md` (pieces table + data flow: panel → inbox → Action → main → sync → `/catalog/sync`), `docs/debug/plano-ingestao.md` (phase 5 panel state), `docs/debug/pendencias.md`, `workers/api/README.md` (routes, secrets).

- [ ] **Step 1: Owner steps in `pendencias.md`:** apply the Task 1 migration; create branch `panel-inbox` with `inbox/.gitkeep`; fine-grained PAT (contents read/write, this repo only) → `npx wrangler secret put GITHUB_TOKEN`; repo secrets `FREEIMAGE_KEY` (same as the scraper's) and `WORKER_REFRESH_SECRET` (= the Worker's `REFRESH_SECRET`); push.
- [ ] **Step 2: Deploy the Worker** — ask the owner first; then `cd workers/api && npx wrangler deploy`; check `curl -i -X POST https://db.characters.quest/panel/submit` → 401.
- [ ] **Step 3: End-to-end check with the owner** — publish one test character, watch the Action, see it in the catalog within ~1–2 min, edit its description, delete it; it leaves the catalog.
- [ ] **Step 4: Commit** — `git commit -m "Document the author panel"`.
