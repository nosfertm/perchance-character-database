/**
 * Author panel routes of the edge API (see docs/superpowers/specs/2026-12-11-author-panel-design.md).
 *
 * Kept free of `cloudflare:workers` imports so Node tests can import it; index.js only
 * wires the routes to the handlers below. `deps` is { fetch, env, now } where `now()`
 * returns the current time in milliseconds.
 *
 * The Worker never decompresses, parses or re-encodes an upload: the base64 the browser
 * sent goes straight into the GitHub blob request, and the size caps are estimated from
 * the base64 length.
 */

const INBOX_BRANCH = 'panel-inbox';
const DAILY_LIMIT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const COMMIT_ATTEMPTS = 3;

const MAX_SHARE_BYTES = 2 * 1024 * 1024;
const MAX_AVATAR_BYTES = 300 * 1024;
const MAX_REQUEST_BYTES = 4 * 1024 * 1024; // both base64 payloads plus the metadata
const MAX_DESCRIPTION = 2000;
const MAX_TAGS = 40;
const MAX_LABEL = 60;                      // longest category name or tag
const MAX_EXCERPT = 4000;

const AI_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const CATEGORIES_TTL = 60 * 60;            // seconds the categories.json fetch stays cached

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_ID_PATTERN = /^[\w-]{1,64}$/;   // also keeps the id safe inside a PostgREST filter
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ACTIONS = ['create', 'update', 'delete'];

/* --------------------------------- Helpers -------------------------------- */

const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
});

const invalid = detail => json({ error: 'invalid', detail }, 400);

// Same as supabaseServiceHeaders in index.js (it cannot be imported from here); new-style keys (sb_secret_...) go only in `apikey`
function serviceHeaders(env, extra = {}) {
    const key = env.SUPABASE_SERVICE_KEY || env.SUPABASE_ANON_KEY;
    const headers = { apikey: key, Accept: 'application/json', ...extra };
    if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
    return headers;
}

// Rows of a PostgREST query, or the total of a `Prefer: count=exact` query when asked for it
async function rest(deps, path, { count = false } = {}) {
    const headers = serviceHeaders(deps.env, count ? { Prefer: 'count=exact' } : {});
    const response = await deps.fetch(`${deps.env.SUPABASE_URL}/rest/v1/${path}`, { headers });
    if (!response.ok) throw new Error(`Supabase ${path.split('?')[0]} failed: ${response.status}`);
    if (!count) return response.json();
    return Number(/\/(\d+)$/.exec(response.headers.get('content-range') || '')?.[1] ?? 0);
}

/**
 * Lower-case file id from a share link ("...?data=Name~<id>.gz", "%7E" too) or a direct
 * file link, or null. Copy of shareFileId in docs/js/share-file.js: the Worker bundle
 * cannot import from docs/ (the test asserts that both agree).
 */
const SHARE_LINK_ID = /(?:~|%7e)([^~?&#/%]+)\.gz/i;
const DIRECT_LINK_ID = /^https?:\/\/(?:user\.uploads\.dev|user-uploads\.perchance\.org)\/file\/([^/?#]+)\.gz(?:[?#].*)?$/i;

export function shareFileId(input) {
    const text = String(input ?? '').trim();
    const match = DIRECT_LINK_ID.exec(text) ?? SHARE_LINK_ID.exec(text);
    return match ? match[1].toLowerCase() : null;
}

/**
 * File id of a share link the panel accepts for a character: exactly the link Perchance
 * gives out ("https://perchance.org/ai-character-chat?data=<name>~<32 hex>.gz", "%7E" too).
 * The link is stored and later opened by the site, so nothing else (other hosts, other
 * schemes, direct file links) may pass. Returns the lower-case id or null.
 */
const PANEL_SHARE_LINK = /^https:\/\/perchance\.org\/ai-character-chat\?data=[^&#\s]*(?:~|%7E)([0-9a-f]{32})\.gz$/i;

export const panelShareLinkId = input => PANEL_SHARE_LINK.exec(String(input ?? '').trim())?.[1].toLowerCase() ?? null;

// Decoded size of a base64 text, estimated without decoding it
const decodedSize = base64 => Math.floor(base64.length * 3 / 4);

/* ----------------------------------- Auth --------------------------------- */

/** The user behind a `Authorization: Bearer <access_token>` header, or null. */
export async function verifyUser(request, { fetch, env }) {
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ')) return null;

    const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth }
    });
    if (!response.ok) return null;
    const user = await response.json();
    return typeof user?.id === 'string' ? { id: user.id } : null;
}

// { user } or { response } (the 401 to send back)
async function authenticate(request, deps) {
    const user = await verifyUser(request, deps);
    if (user) return { user };
    const error = (request.headers.get('Authorization') || '').startsWith('Bearer ') ? 'Invalid session' : 'Login required';
    return { response: json({ error }, 401) };
}

/* ------------------------------ Submission checks ------------------------- */

// Failures that are not the author's doing (the inbox or the queue was down, the link did not match the file
// before it could cost the author anything real): they do not use up a daily slot
const FREE_FAILURES = ['share-link-mismatch', 'share-file-unavailable', 'inbox-unavailable', 'queue-unavailable'];

// Submissions of the user in the last 24 h (every status counts, except the FREE_FAILURES)
function countRecent(user, deps) {
    const since = new Date(deps.now() - DAY_MS).toISOString();
    const counted = `or=(status.neq.failed,error.is.null,error.not.in.(${FREE_FAILURES.join(',')}))`;
    return rest(
        deps, `character_submissions?user_id=eq.${user.id}&created_at=gte.${since}&${counted}&select=id&limit=1`, { count: true }
    );
}

/**
 * Daily limit, owner, busy and duplicate checks (network I/O only, in that order).
 * These give the clear answer in the common case; the unique indexes on queued rows
 * and the re-count after the insert (handleSubmit) settle concurrent submissions.
 * Returns { ok: true, profile } or { ok: false, status, error }.
 */
export async function checkSubmission(meta, user, deps) {
    if (await countRecent(user, deps) >= DAILY_LIMIT) return { ok: false, status: 429, error: 'daily-limit' };

    const [profile = { nickname: null, is_admin: false }] = await rest(
        deps, `user_profiles?id=eq.${user.id}&select=nickname,is_admin`
    );

    const characterId = meta.characterId;
    if (meta.action !== 'create') {
        const [row] = await rest(deps, `characters?id=eq.${characterId}&select=author_id`);
        if (!row) return { ok: false, status: 404, error: 'not-found' };
        if (row.author_id !== user.id && !profile.is_admin) return { ok: false, status: 403, error: 'not-owner' };

        const queued = await rest(deps, `character_submissions?character_id=eq.${characterId}&status=eq.queued&select=id&limit=1`);
        if (queued.length) return { ok: false, status: 409, error: 'busy' };
    }

    if (meta.action !== 'delete') {
        const fileId = panelShareLinkId(meta.shareUrl);
        if (fileId) {
            const exclude = meta.action === 'update' ? `&id=neq.${characterId}` : '';
            const [inCatalog, inQueue] = await Promise.all([
                rest(deps, `characters?share_url=ilike.*${fileId}.gz*${exclude}&select=id&limit=1`),
                rest(deps, `character_submissions?share_file_id=eq.${fileId}&status=eq.queued&select=id&limit=1`)
            ]);
            if (inCatalog.length || inQueue.length) return { ok: false, status: 409, error: 'duplicate' };
        }
    }

    return { ok: true, profile };
}

/* ------------------------------- Inbox commit ----------------------------- */

const githubHeaders = env => ({
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'perchance-db-api'
});

/**
 * One commit on the panel-inbox branch with the Git Data API. `files` are
 * { path, base64 } (binary, sent as given) or { path, text }. Retries from the
 * start when the branch moved meanwhile (422 on the ref update). Returns the commit sha.
 */
export async function commitToInbox(files, message, deps) {
    const { env } = deps;
    const api = `https://api.github.com/repos/${env.GITHUB_REPO}/git`;
    const headers = githubHeaders(env);
    const call = (path, method = 'GET', body) => deps.fetch(`${api}/${path}`, {
        method,
        headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        body
    });
    const read = async (response, step) => {
        if (!response.ok) throw new Error(`inbox ${step} failed: ${response.status}`);
        return response.json();
    };

    // Blobs are content-addressed, so a retry reuses them
    const blobs = [];
    const blobSha = async index => {
        if (blobs[index]) return blobs[index];
        const file = files[index];
        // Concatenated by hand: the base64 is never decoded or re-encoded (the caller checked its alphabet)
        const body = file.base64 !== undefined
            ? `{"content":"${file.base64}","encoding":"base64"}`
            : JSON.stringify({ content: file.text, encoding: 'utf-8' });
        return (blobs[index] = (await read(await call('blobs', 'POST', body), 'blob')).sha);
    };

    for (let attempt = 1; attempt <= COMMIT_ATTEMPTS; attempt++) {
        const ref = await read(await call(`ref/heads/${INBOX_BRANCH}`), 'ref');
        const head = ref.object.sha;
        const commit = await read(await call(`commits/${head}`), 'commit');

        const tree = [];
        for (let i = 0; i < files.length; i++) {
            tree.push({ path: files[i].path, mode: '100644', type: 'blob', sha: await blobSha(i) });
        }
        const newTree = await read(await call('trees', 'POST', JSON.stringify({ base_tree: commit.tree.sha, tree })), 'tree');
        const created = await read(
            await call('commits', 'POST', JSON.stringify({ message, tree: newTree.sha, parents: [head] })), 'new commit'
        );

        const update = await call(`refs/heads/${INBOX_BRANCH}`, 'PATCH', JSON.stringify({ sha: created.sha, force: false }));
        if (update.ok) return created.sha;
        if (update.status !== 422) throw new Error(`inbox ref update failed: ${update.status}`);
    }
    throw new Error('inbox ref kept moving');
}

/**
 * Starts the panel-publish workflow. The inbox commit cannot: GitHub runs a push-triggered
 * workflow from the pushed branch, and panel-inbox holds no workflows. A repository_dispatch
 * runs the default branch's workflow (the token's Contents: write covers it). A failure is
 * only logged: the workflow's hourly run picks the entry up.
 */
export async function startPublish(deps) {
    const { env } = deps;
    try {
        const response = await deps.fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
            method: 'POST',
            headers: { ...githubHeaders(env), 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_type: 'panel-inbox' })
        });
        if (!response.ok) console.error(`panel-publish dispatch failed: ${response.status}`);
    } catch (error) {
        console.error(error);
    }
}

/* ------------------------------ POST /panel/submit ------------------------ */

// Returns { value } with the normalized meta, or { detail } with a short user-safe reason
function parseMeta(raw) {
    let meta;
    try {
        meta = JSON.parse(raw);
    } catch {
        return { detail: 'meta is not valid JSON' };
    }
    if (!meta || typeof meta !== 'object') return { detail: 'meta must be an object' };
    if (!ACTIONS.includes(meta.action)) return { detail: 'action must be create, update or delete' };

    const value = { action: meta.action, characterId: null, shareUrl: null, form: null, imageNsfw: meta.imageNsfw === true };

    if (meta.action !== 'create') {
        if (typeof meta.characterId !== 'string' || !UUID_PATTERN.test(meta.characterId)) {
            return { detail: 'characterId must be a uuid' };
        }
        value.characterId = meta.characterId.toLowerCase();
    }
    if (meta.action === 'delete') return { value };

    const form = meta.form;
    if (!form || typeof form !== 'object') return { detail: 'form is required' };
    if (typeof form.description !== 'string' || form.description.length > MAX_DESCRIPTION) {
        return { detail: `description must be text up to ${MAX_DESCRIPTION} characters` };
    }
    if (form.rating !== 'sfw' && form.rating !== 'nsfw') return { detail: 'rating must be sfw or nsfw' };
    const visibility = form.visibility ?? 'public';
    if (visibility !== 'public' && visibility !== 'private') return { detail: 'visibility must be public or private' };
    if (!form.tags || typeof form.tags !== 'object' || Array.isArray(form.tags)) return { detail: 'tags must be an object' };

    let total = 0;
    const tags = {};
    for (const [category, list] of Object.entries(form.tags)) {
        if (!category || category.length > MAX_LABEL) return { detail: 'tag category name is invalid' };
        if (!Array.isArray(list)) return { detail: 'tags must list strings per category' };
        for (const tag of list) {
            if (typeof tag !== 'string' || !tag.trim() || tag.length > MAX_LABEL) return { detail: 'a tag is invalid' };
        }
        total += list.length;
        tags[category] = list;
    }
    if (total > MAX_TAGS) return { detail: `at most ${MAX_TAGS} tags` };

    value.form = { description: form.description, rating: form.rating, visibility, tags, aiSuggested: form.aiSuggested === true };
    value.shareUrl = typeof meta.shareUrl === 'string' ? meta.shareUrl : null;
    return { value };
}

export async function handleSubmit(request, deps) {
    const auth = await authenticate(request, deps);
    if (auth.response) return auth.response;
    const { user } = auth;

    if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) return json({ error: 'too-large' }, 413);

    let form;
    try {
        form = await request.formData();
    } catch {
        return invalid('the request must be multipart/form-data');
    }

    const parsed = parseMeta(form.get('meta'));
    if (!parsed.value) return invalid(parsed.detail);
    const meta = parsed.value;

    const field = name => {
        const value = form.get(name);
        return typeof value === 'string' && value ? value : null;
    };
    const shareGz = meta.action === 'delete' ? null : field('shareGz');
    const avatarWebp = meta.action === 'delete' ? null : field('avatarWebp');
    if (meta.action === 'create' && !(shareGz && avatarWebp)) return invalid('shareGz and avatarWebp are required');

    let shareId = null;
    if (shareGz) {
        shareId = panelShareLinkId(meta.shareUrl);
        if (!shareId) return invalid('share-link');
        meta.shareUrl = meta.shareUrl.trim();
        if (decodedSize(shareGz) > MAX_SHARE_BYTES) return invalid('share file is over 2 MB');
        if (!BASE64_PATTERN.test(shareGz)) return invalid('shareGz is not base64');
    }
    if (avatarWebp) {
        if (decodedSize(avatarWebp) > MAX_AVATAR_BYTES) return invalid('avatar is over 300 KB');
        if (!BASE64_PATTERN.test(avatarWebp)) return invalid('avatarWebp is not base64');
    }
    // An update without a new share file does not look at the link (nor at duplicates)
    meta.shareUrl = shareGz ? meta.shareUrl : null;

    const check = await checkSubmission(meta, user, deps);
    if (!check.ok) return json({ error: check.error }, check.status);

    const submissionId = crypto.randomUUID();
    const folder = `inbox/${submissionId}`;
    const files = [{
        path: `${folder}/request.json`,
        text: JSON.stringify({
            submissionId,
            action: meta.action,
            userId: user.id,
            author: check.profile.nickname || 'Anonymous',
            characterId: meta.characterId,
            shareUrl: meta.shareUrl,
            shareFileId: shareId,
            form: meta.form,
            imageNsfw: meta.imageNsfw,
            createdAt: new Date(deps.now()).toISOString()
        })
    }];
    if (shareGz) files.push({ path: `${folder}/share.gz`, base64: shareGz });
    if (avatarWebp) files.push({ path: `${folder}/avatar.webp`, base64: avatarWebp });

    // The queued row goes in first: the unique indexes on queued rows reject a concurrent submission
    // for the same share file or character, and the re-count below settles the daily limit
    const inserted = await deps.fetch(`${deps.env.SUPABASE_URL}/rest/v1/character_submissions`, {
        method: 'POST',
        headers: serviceHeaders(deps.env, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: JSON.stringify({
            id: submissionId,
            user_id: user.id,
            character_id: meta.characterId,
            share_file_id: shareId,
            action: meta.action,
            status: 'queued'
        })
    });
    if (!inserted.ok) {
        const body = await inserted.text();
        if (inserted.status === 409 || body.includes('23505')) {
            return json({ error: body.includes('queued_character_idx') ? 'busy' : 'duplicate' }, 409);
        }
        console.error(`character_submissions insert failed: ${inserted.status} ${body}`);
        return json({ error: 'queue-unavailable' }, 502);
    }

    try {
        if (await countRecent(user, deps) > DAILY_LIMIT) {
            await writeRow(deps, 'DELETE', submissionId);
            return json({ error: 'daily-limit' }, 429);
        }
        await commitToInbox(files, `Queue ${meta.action} submission ${submissionId}`, deps);
    } catch (error) {
        console.error(error);
        // A queued row without an inbox entry would block the share file and the character
        await writeRow(deps, 'PATCH', submissionId, {
            status: 'failed', error: 'inbox-unavailable', updated_at: new Date(deps.now()).toISOString()
        }).catch(console.error);
        return json({ error: 'inbox-unavailable' }, 502);
    }

    await startPublish(deps);
    return json({ submissionId }, 202);
}

// PATCH or DELETE of one character_submissions row (throws when Supabase refuses)
async function writeRow(deps, method, id, body) {
    const response = await deps.fetch(`${deps.env.SUPABASE_URL}/rest/v1/character_submissions?id=eq.${id}`, {
        method,
        headers: serviceHeaders(deps.env, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`character_submissions ${method} failed: ${response.status}`);
}

/* --------------------------- GET /panel/share-file ------------------------ */

// Passes the body through, failing the stream when it grows past the cap
function capBytes(body, limit) {
    let seen = 0;
    return body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            seen += chunk.byteLength;
            if (seen > limit) controller.error(new Error('share file is over 2 MB'));
            else controller.enqueue(chunk);
        }
    }));
}

export async function handleShareFile(request, deps) {
    const auth = await authenticate(request, deps);
    if (auth.response) return auth.response;

    const fileId = shareFileId(new URL(request.url).searchParams.get('url'));
    if (!fileId || !FILE_ID_PATTERN.test(fileId)) return json({ error: 'invalid-link' }, 400);

    const upstream = await deps.fetch(`https://user.uploads.dev/file/${fileId}.gz`);
    if (!upstream.ok) return json({ error: 'share-file-unavailable' }, 502);

    const length = Number(upstream.headers.get('content-length'));
    if (length > MAX_SHARE_BYTES) return json({ error: 'too-large' }, 413);

    // Streamed, never buffered; counted only when the upstream did not announce its size
    const body = length > 0 || !upstream.body ? upstream.body : capBytes(upstream.body, MAX_SHARE_BYTES);
    return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/gzip', 'Cache-Control': 'private, no-store' }
    });
}

/* -------------------------- POST /panel/suggest-tags ---------------------- */

// Tags the model proposed, limited to known category names (case-insensitive) and sane values
function cleanSuggestedTags(raw, categoryNames) {
    const byLowerCase = new Map(categoryNames.map(name => [name.toLowerCase(), name]));
    const tags = {};
    let total = 0;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return tags;
    for (const [category, list] of Object.entries(raw)) {
        const name = byLowerCase.get(String(category).trim().toLowerCase());
        if (!name || !Array.isArray(list)) continue;
        const kept = [];
        for (const tag of list) {
            const text = typeof tag === 'string' ? tag.trim() : '';
            if (!text || text.length > MAX_LABEL || kept.includes(text) || total >= MAX_TAGS) continue;
            kept.push(text);
            total++;
        }
        if (kept.length) tags[name] = kept;
    }
    return tags;
}

// The model may wrap the JSON in prose or a code fence
function parseModelJson(output) {
    if (output && typeof output === 'object') return output;
    const text = String(output ?? '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('no JSON in the model output');
    return JSON.parse(text.slice(start, end + 1));
}

export async function handleSuggestTags(request, deps) {
    const auth = await authenticate(request, deps);
    if (auth.response) return auth.response;

    let input;
    try {
        input = await request.json();
    } catch {
        return invalid('the body must be JSON');
    }
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const excerpt = typeof input?.excerpt === 'string' ? input.excerpt : '';
    if (!name || name.length > 200) return invalid('name is required (up to 200 characters)');
    if (excerpt.length > MAX_EXCERPT) return invalid(`excerpt is over ${MAX_EXCERPT} characters`);

    try {
        const { env } = deps;
        const response = await deps.fetch(
            `https://raw.githubusercontent.com/${env.GITHUB_REPO}/${env.GITHUB_BRANCH}/categories.json`,
            { cf: { cacheTtl: CATEGORIES_TTL } }
        );
        if (!response.ok) throw new Error(`categories.json: ${response.status}`);
        const categories = await response.json();
        const names = categories.map(category => category.name);

        const catalog = categories.map(category => {
            const options = Object.values(category.tags || {}).flat().slice(0, 25);
            return `- ${category.name}: ${category.description || ''}${options.length ? ` (e.g. ${options.join(', ')})` : ''}`;
        }).join('\n');

        const result = await env.AI.run(AI_MODEL, {
            max_tokens: 600,
            messages: [
                {
                    role: 'system',
                    content: 'You label roleplay characters for a catalog. Answer with one JSON object only, no other text: '
                        + '{"description": "<one or two sentences, max 400 characters>", "tags": {"<category>": ["<tag>", ...]}}. '
                        + 'Use only these categories as keys of "tags" and only tags that clearly fit the character:\n' + catalog
                },
                { role: 'user', content: `Character name: ${name}\n\nCharacter text:\n${excerpt}` }
            ]
        });

        const parsed = parseModelJson(result?.response);
        const description = typeof parsed.description === 'string' ? parsed.description.trim().slice(0, MAX_DESCRIPTION) : '';
        return json({ description, tags: cleanSuggestedTags(parsed.tags, names) });
    } catch (error) {
        console.error(error);
        return json({ error: 'ai-unavailable' }, 502);
    }
}
