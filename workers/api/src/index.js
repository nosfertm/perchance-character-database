/**
 * Perchance Character Database - edge API (Cloudflare Worker)
 *
 * Routes:
 *   GET  /catalog          Catalog from the CatalogStore Durable Object + edge
 *                          cache. Without a valid content token, NSFW characters
 *                          are stripped of their content (description, image,
 *                          chat link, download path).
 *                          ?since=<version> returns only what changed after that
 *                          version: { version, delta: true, characters, removed }.
 *   POST /catalog/refresh  Re-read every character from Supabase (header
 *                          X-Refresh-Secret). Only needed if something was missed.
 *   GET  /img/<path>       Repository images proxied from GitHub with long cache.
 *   GET  /file/<path>      Repository text/character files (.txt, .json, .gz).
 *   GET  /nsfw-token       Exchanges a Supabase access token for a short-lived
 *                          content token (Authorization: Bearer <access_token>).
 *   POST /click            Counts a chat or download click ({ id, kind }). Clicks
 *                          are summed in the ClickCounter Durable Object and sent
 *                          to Supabase in batches.
 *   POST /catalog/sync     Delta read from Supabase now, the same as the cron does
 *                          (header X-Refresh-Secret). Used by the panel-publish Action.
 *
 * Author panel (all with Authorization: Bearer <access_token>; see src/panel.js):
 *   GET  /panel/share-file?url=  Streams the share .gz behind a Perchance share link.
 *   POST /panel/submit           Queues a create / update / delete on the panel-inbox
 *                                branch (multipart: meta, shareGz, avatarWebp).
 *   POST /panel/suggest-tags     Description and tags suggested by Workers AI.
 *
 * Supabase is only read by the cron (every 5 minutes), and only for the
 * characters whose updated_at moved since the previous run.
 *
 * NSFW content (catalog fields and any path under /nsfw/) requires the content
 * token in the X-Content-Token header. It is never accepted in the URL, so a
 * copied link does not work outside the page that fetched it.
 */

import { DurableObject } from 'cloudflare:workers';
import { assetCacheKey } from './assets.js';
import { handleShareFile, handleSubmit, handleSuggestTags } from './panel.js';

const CATALOG_EDGE_TTL = 60;              // seconds the edge keeps a catalog response
const SYNC_OVERLAP = 2 * 60 * 1000;       // re-read changes this far back (transactions committed late)
const VERSION_PATTERN = /^[0-9a-f-]{36}\.\d+$/;
const MAX_STORED_CATALOG = 1.9 * 1024 * 1024; // a SQLite value in a Durable Object holds at most 2 MB
const ASSET_EDGE_TTL = 60 * 60 * 24 * 30; // 30 days
const SFW_BROWSER_TTL = 60 * 60 * 24 * 7;
const CONTENT_TOKEN_TTL = 60 * 60 * 12;   // 12 hours
const TOKEN_HEADER = 'X-Content-Token';

// Clicks counted per visitor (IP, or IPv6 /64) and character per day, and per visitor per day
const CLICK_LIMITS = { chat: 3, download: 1 };
const CLICKS_PER_VISITOR_PER_DAY = 100;
const CLICK_FLUSH_INTERVAL = 3 * 60 * 1000; // ms between batches sent to Supabase
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Fields of an NSFW character that reveal its content
const NSFW_PRIVATE_FIELDS = ['description', 'image_path', 'share_url', 'download_path'];

const ASSETS = {
    img: {
        pattern: /^ai-character-chat\/[^?#]+\.(webp|png|jpe?g|gif)$/i,
        types: { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' }
    },
    file: {
        pattern: /^ai-character-chat\/[^?#]+\.(txt|json|gz)$/i,
        types: { txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8', gz: 'application/gzip' }
    }
};

export default {
    async fetch(request, env, ctx) {
        if (request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));

        const url = new URL(request.url);
        try {
            if (url.pathname === '/catalog' && request.method === 'GET') {
                return cors(await serveCatalog(request, url, env, ctx));
            }
            if (url.pathname === '/catalog/refresh' && request.method === 'POST') {
                if (!env.REFRESH_SECRET || request.headers.get('X-Refresh-Secret') !== env.REFRESH_SECRET) {
                    return cors(json({ error: 'Unauthorized' }, 401));
                }
                const result = await catalogStore(env).sync({ full: true });
                return cors(json({ ok: true, ...result }));
            }
            if (url.pathname === '/catalog/sync' && request.method === 'POST') {
                if (!env.REFRESH_SECRET || request.headers.get('X-Refresh-Secret') !== env.REFRESH_SECRET) {
                    return cors(json({ error: 'Unauthorized' }, 401));
                }
                const result = await catalogStore(env).sync();
                return cors(json({ ok: true, ...result }));
            }
            if (url.pathname.startsWith('/panel/')) {
                const response = await servePanel(request, url, env);
                if (response) return cors(response);
            }
            const assetKind = url.pathname.split('/')[1];
            if (ASSETS[assetKind] && request.method === 'GET') {
                return cors(await serveAsset(request, url, assetKind, env));
            }
            if (url.pathname === '/nsfw-token' && request.method === 'GET') {
                return cors(await issueContentToken(request, env));
            }
            if (url.pathname === '/click' && request.method === 'POST') {
                return cors(await recordClick(request, env, ctx));
            }
            return cors(json({ error: 'Not found' }, 404));
        } catch (error) {
            console.error(error);
            return cors(json({ error: 'Internal error' }, 500));
        }
    },

    // Cron trigger (every 5 minutes): the only place that reads the catalog from Supabase
    async scheduled(event, env, ctx) {
        ctx.waitUntil(catalogStore(env).sync());
    }
};

/* ------------------------------- Author panel ------------------------------ */

// Handlers live in panel.js (no cloudflare:workers import there, so Node tests can load it)
function servePanel(request, url, env) {
    // Arrow wrapper: Workers' fetch must be called without a receiver
    const deps = { fetch: (...args) => fetch(...args), env, now: () => Date.now() };
    if (url.pathname === '/panel/share-file' && request.method === 'GET') return handleShareFile(request, deps);
    if (url.pathname === '/panel/submit' && request.method === 'POST') return handleSubmit(request, deps);
    if (url.pathname === '/panel/suggest-tags' && request.method === 'POST') return handleSuggestTags(request, deps);
    return null;
}

/* --------------------------------- Supabase -------------------------------- */

// The catalog functions are restricted to the service role; new-style keys (sb_secret_...) go only in `apikey`
function supabaseServiceHeaders(env) {
    const key = env.SUPABASE_SERVICE_KEY || env.SUPABASE_ANON_KEY;
    const headers = { apikey: key, Accept: 'application/json' };
    if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
    return headers;
}

async function supabaseRpc(env, name, params = {}) {
    const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { ...supabaseServiceHeaders(env), 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
    });
    if (!response.ok) throw new Error(`${name} failed: ${response.status} ${await response.text()}`);
    return response.json();
}

/* --------------------------------- Catalog -------------------------------- */

const catalogStore = env => env.CATALOG_STORE.get(env.CATALOG_STORE.idFromName('global'));

// Some characters flagged SFW keep their files in the nsfw folder
function isNsfwCharacter(character) {
    return character.is_nsfw === true || String(character.download_path || '').includes('/nsfw/')
        || String(character.image_path || '').includes('/nsfw/');
}

function publicEntry(character) {
    if (!isNsfwCharacter(character)) return character;
    const stripped = { ...character, content_locked: true };
    NSFW_PRIVATE_FIELDS.forEach(field => delete stripped[field]);
    return stripped;
}

async function serveCatalog(request, url, env, ctx) {
    const variant = (await verifyContentToken(request.headers.get(TOKEN_HEADER), env)) ? 'full' : 'public';
    const since = url.searchParams.get('since');
    if (since && !VERSION_PATTERN.test(since)) return json({ error: 'Bad version' }, 400);

    const cache = caches.default;
    const cacheUrl = new URL('/catalog', request.url);
    cacheUrl.searchParams.set('variant', variant);
    if (since) cacheUrl.searchParams.set('since', since);
    const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });

    let response = await cache.match(cacheKey);
    if (!response) {
        const { body, version } = await catalogStore(env).read(variant, since);
        response = new Response(body, {
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${CATALOG_EDGE_TTL}`,
                ETag: `"${version}-${variant}"`
            }
        });
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    // The full variant must never be stored by shared caches outside the worker
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', variant === 'full' ? 'private, no-store' : `public, max-age=${CATALOG_EDGE_TTL}`);
    headers.set('Vary', TOKEN_HEADER);
    headers.set('X-Catalog-Variant', variant);

    // Cloudflare weakens the ETag (W/"...") when it compresses the response
    const weakless = tag => (tag || '').replace(/^W\//, '');
    const etag = headers.get('ETag');
    if (!since && etag && weakless(request.headers.get('If-None-Match')) === weakless(etag)) {
        return new Response(null, { status: 304, headers });
    }
    return new Response(response.body, { status: response.status, headers });
}

/**
 * The catalog, one row per character, kept up to date from Supabase deltas.
 *
 * Each change bumps the version; rows remember the version that last changed
 * them, and removed ids are kept, so a client can ask for just what changed
 * after the version it has. The version is "<epoch>.<n>": if this storage is
 * ever reset, the epoch changes and clients get the full catalog again.
 */
export class CatalogStore extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS entries (
                id TEXT PRIMARY KEY,
                sort_name TEXT NOT NULL,
                version INTEGER NOT NULL,
                full_body TEXT NOT NULL,
                public_body TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS entries_version ON entries (version);
            CREATE INDEX IF NOT EXISTS entries_sort ON entries (sort_name);
            CREATE TABLE IF NOT EXISTS removed (id TEXT PRIMARY KEY, version INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS built (variant TEXT PRIMARY KEY, version TEXT NOT NULL, body BLOB NOT NULL);
        `);
        if (!this.meta('epoch')) {
            this.setMeta('epoch', crypto.randomUUID());
            this.setMeta('version', '0');
        }
        this.built = {}; // variant -> full catalog body for the current version (also kept gzipped in `built`)
    }

    meta(key) {
        return this.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null;
    }

    setMeta(key, value) {
        this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value));
    }

    get version() {
        return Number(this.meta('version'));
    }

    // Kept in meta: COUNT(*) reads every row, and rows read are the scarce resource
    get count() {
        let count = this.meta('count');
        if (count === null) {
            count = this.sql.exec('SELECT COUNT(*) AS n FROM entries').one().n;
            this.setMeta('count', count);
        }
        return Number(count);
    }

    // Returns 'added' or 'updated' when the row actually changed, false otherwise
    upsert(character, version) {
        const fullBody = JSON.stringify(character);
        const current = this.sql.exec('SELECT full_body FROM entries WHERE id = ?', character.id).toArray()[0];
        if (current?.full_body === fullBody) return false;

        this.sql.exec(
            `INSERT INTO entries (id, sort_name, version, full_body, public_body) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET sort_name = excluded.sort_name, version = excluded.version,
                 full_body = excluded.full_body, public_body = excluded.public_body`,
            character.id, String(character.name || '').toLowerCase(), version, fullBody, JSON.stringify(publicEntry(character))
        );
        this.sql.exec('DELETE FROM removed WHERE id = ?', character.id);
        return current ? 'updated' : 'added';
    }

    remove(id, version) {
        if (!this.sql.exec('SELECT 1 FROM entries WHERE id = ?', id).toArray().length) return false;
        this.sql.exec('DELETE FROM entries WHERE id = ?', id);
        this.sql.exec(
            'INSERT INTO removed (id, version) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version',
            id, version
        );
        return true;
    }

    // Applies a batch of changes as one new version (synchronous: no request sees half of it)
    apply(characters, removedIds, keepOnly = null) {
        const version = this.version + 1;
        let changed = 0;
        let idsChanged = false;
        for (const character of characters) {
            const result = this.upsert(character, version);
            if (result) changed++;
            if (result === 'added') idsChanged = true;
        }
        const removeId = id => {
            if (!this.remove(id, version)) return;
            changed++;
            idsChanged = true;
        };
        removedIds.forEach(removeId);
        if (keepOnly) {
            for (const { id } of this.sql.exec('SELECT id FROM entries').toArray()) {
                if (!keepOnly.has(id)) removeId(id);
            }
        }
        if (changed) {
            this.setMeta('version', version);
            this.built = {};
        }
        // The count and the hash of the ids are recomputed on demand, only after the set of ids changes
        if (idsChanged) this.sql.exec("DELETE FROM meta WHERE key IN ('count', 'ids_hash')");
        return changed;
    }

    /**
     * Reads the characters changed since the last sync (all of them with
     * full: true) and, if the visible ids no longer match, drops the deleted ones.
     */
    async sync({ full = false } = {}) {
        const lastSync = this.meta('generated_at');
        const incremental = !full && !!lastSync && this.count > 0;
        const since = incremental ? new Date(Date.parse(lastSync) - SYNC_OVERLAP).toISOString() : null;

        const result = await supabaseRpc(this.env, 'get_catalog_changes', { p_since: since });
        const characters = result.characters || [];
        let changed = this.apply(characters, result.removed || [], incremental ? null : new Set(characters.map(c => c.id)));

        // Deleted characters only show up as a different count/hash of the ids
        if (incremental && (result.total !== this.count || result.ids_hash !== await this.idsHash())) {
            const ids = new Set(await supabaseRpc(this.env, 'get_catalog_ids'));
            const known = this.sql.exec('SELECT id FROM entries').toArray().map(row => row.id);
            const knownSet = new Set(known);
            const missing = [...ids].filter(id => !knownSet.has(id));
            if (missing.length) return this.sync({ full: true }); // a change slipped through: re-read everything
            changed += this.apply([], known.filter(id => !ids.has(id)));
        }

        this.setMeta('generated_at', result.generated_at);
        return { version: this.token(), changed, total: this.count, incremental };
    }

    async idsHash() {
        const cached = this.meta('ids_hash');
        if (cached) return cached;

        const version = this.version;
        const ids = this.sql.exec('SELECT id FROM entries').toArray().map(row => row.id).sort();
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ids.join(',')));
        const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
        // Not cached if a change landed while the digest was computed
        if (this.version === version) this.setMeta('ids_hash', hash);
        return hash;
    }

    token() {
        return `${this.meta('epoch')}.${this.version}`;
    }

    /**
     * The catalog for a variant ('full' | 'public'), or only what changed after
     * `since` when it is a version of this same storage.
     */
    async read(variant, since = null) {
        if (!this.count) await this.sync();

        const column = variant === 'full' ? 'full_body' : 'public_body';
        const version = this.token();
        const [epoch, from] = (since || '').split('.');

        if (since && epoch === this.meta('epoch') && Number(from) <= this.version) {
            const characters = this.sql.exec(`SELECT ${column} AS body FROM entries WHERE version > ?`, Number(from))
                .toArray().map(row => row.body);
            const removed = this.sql.exec('SELECT id FROM removed WHERE version > ?', Number(from))
                .toArray().map(row => row.id);
            return {
                version,
                body: `{"version":${JSON.stringify(version)},"delta":true,"characters":[${characters.join(',')}],"removed":${JSON.stringify(removed)}}`
            };
        }

        if (this.built[variant]?.version === version) return this.built[variant];

        // The object is evicted after a few idle seconds, so the built catalog is also stored:
        // one row read instead of one per character
        const stored = this.sql.exec('SELECT version, body FROM built WHERE variant = ?', variant).toArray()[0];
        if (stored?.version === version) {
            return (this.built[variant] = { version, body: await gunzip(stored.body) });
        }

        const characters = this.sql.exec(`SELECT ${column} AS body FROM entries ORDER BY sort_name`)
            .toArray().map(row => row.body);
        const built = { version, body: `{"version":${JSON.stringify(version)},"characters":[${characters.join(',')}]}` };
        const compressed = await gzip(built.body);
        if (compressed.byteLength < MAX_STORED_CATALOG && this.token() === version) {
            this.sql.exec(
                `INSERT INTO built (variant, version, body) VALUES (?, ?, ?)
                 ON CONFLICT (variant) DO UPDATE SET version = excluded.version, body = excluded.body`,
                variant, version, compressed
            );
        }
        if (this.token() === version) this.built[variant] = built;
        return built;
    }
}

/* ------------------------------ Images / files ---------------------------- */

async function serveAsset(request, url, kind, env) {
    const { pattern, types } = ASSETS[kind];

    let path;
    try {
        path = decodeURIComponent(url.pathname.slice(kind.length + 2));
    } catch {
        return new Response('Bad path', { status: 400 });
    }
    if (!pattern.test(path) || path.includes('..')) {
        return new Response('Not found', { status: 404 });
    }

    const isNsfw = path.includes('/nsfw/');
    if (isNsfw && !(await verifyContentToken(request.headers.get(TOKEN_HEADER), env))) {
        return new Response('Login required', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }

    // The token is not part of the upstream URL, so every user shares the same edge cache entry
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const upstream = `https://raw.githubusercontent.com/${env.GITHUB_REPO}/${env.GITHUB_BRANCH}/${encodedPath}`;
    // The site adds ?v=<catalog version> to the URLs of the viewer's own characters, so an edit is not hidden behind the 30-day entry
    const cacheKey = assetCacheKey(upstream, url.searchParams.get('v'));
    const origin = await fetch(upstream, { cf: { cacheEverything: true, cacheTtl: ASSET_EDGE_TTL, cacheKey } });

    if (!origin.ok) {
        return new Response('Not found', { status: origin.status === 404 ? 404 : 502 });
    }

    const headers = new Headers({
        'Content-Type': types[path.split('.').pop().toLowerCase()],
        // NSFW content must not land in shared caches outside our control
        'Cache-Control': isNsfw ? 'private, max-age=86400' : `public, max-age=${SFW_BROWSER_TTL}`,
        'X-Content-Type-Options': 'nosniff'
    });
    if (isNsfw) headers.set('Vary', TOKEN_HEADER);
    return new Response(origin.body, { status: 200, headers });
}

/* --------------------------------- Clicks --------------------------------- */

// Sent with navigator.sendBeacon (text/plain body, no CORS preflight)
async function recordClick(request, env, ctx) {
    let click;
    try {
        click = JSON.parse(await request.text());
    } catch {
        return json({ error: 'Bad request' }, 400);
    }
    if (!UUID_PATTERN.test(click?.id || '') || !Object.hasOwn(CLICK_LIMITS, click?.kind)) {
        return json({ error: 'Bad request' }, 400);
    }

    // The IP is only kept hashed, and only until the next day
    const day = new Date().toISOString().slice(0, 10);
    const visitor = await sha256(`${day}:${visitorNetwork(request.headers.get('CF-Connecting-IP') || '')}`);

    const counter = env.CLICKS.get(env.CLICKS.idFromName('global'));
    ctx.waitUntil(counter.record(click.id.toLowerCase(), click.kind, visitor, day));
    return new Response(null, { status: 204 });
}

// IPv6 devices rotate addresses inside their /64, so the /64 is the visitor
function visitorNetwork(ip) {
    if (!ip.includes(':')) return ip;
    const [head, tail] = ip.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = tail === undefined
        ? left
        : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return `${groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * Single instance that de-duplicates clicks and sums them until the next
 * alarm, which sends everything to Supabase in one request.
 */
export class ClickCounter extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.sql.exec(`
            DROP TABLE IF EXISTS seen;
            CREATE TABLE IF NOT EXISTS daily_clicks (key TEXT PRIMARY KEY, day TEXT NOT NULL, n INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS daily_visitors (visitor TEXT PRIMARY KEY, day TEXT NOT NULL, n INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS pending (
                character_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                n INTEGER NOT NULL,
                PRIMARY KEY (character_id, kind)
            );
        `);
    }

    async record(characterId, kind, visitor, day) {
        const key = `${visitor}:${characterId}:${kind}`;
        const count = (table, column, value) =>
            this.sql.exec(`SELECT n FROM ${table} WHERE ${column} = ?`, value).toArray()[0]?.n || 0;
        if (count('daily_clicks', 'key', key) >= CLICK_LIMITS[kind]) return;
        if (count('daily_visitors', 'visitor', visitor) >= CLICKS_PER_VISITOR_PER_DAY) return;

        this.sql.exec(
            `INSERT INTO daily_clicks (key, day, n) VALUES (?, ?, 1)
             ON CONFLICT (key) DO UPDATE SET n = n + 1`,
            key, day
        );
        this.sql.exec(
            `INSERT INTO daily_visitors (visitor, day, n) VALUES (?, ?, 1)
             ON CONFLICT (visitor) DO UPDATE SET n = n + 1`,
            visitor, day
        );
        this.sql.exec(
            `INSERT INTO pending (character_id, kind, n) VALUES (?, ?, 1)
             ON CONFLICT (character_id, kind) DO UPDATE SET n = n + 1`,
            characterId, kind
        );
        if ((await this.ctx.storage.getAlarm()) === null) {
            await this.ctx.storage.setAlarm(Date.now() + CLICK_FLUSH_INTERVAL);
        }
    }

    async alarm() {
        const today = new Date().toISOString().slice(0, 10);
        this.sql.exec('DELETE FROM daily_clicks WHERE day < ?', today);
        this.sql.exec('DELETE FROM daily_visitors WHERE day < ?', today);

        const batch = this.sql.exec('SELECT character_id AS id, kind, n FROM pending').toArray();
        if (!batch.length) return;

        try {
            await supabaseRpc(this.env, 'add_character_clicks', { p_clicks: batch });
        } catch (error) {
            // Keep the clicks and try again with the next batch
            console.error(error);
            await this.ctx.storage.setAlarm(Date.now() + CLICK_FLUSH_INTERVAL);
            return;
        }

        // Clicks recorded while the request was in flight stay for the next batch
        for (const { id, kind, n } of batch) {
            this.sql.exec('UPDATE pending SET n = n - ? WHERE character_id = ? AND kind = ?', n, id, kind);
        }
        this.sql.exec('DELETE FROM pending WHERE n <= 0');
        if (this.sql.exec('SELECT 1 FROM pending LIMIT 1').toArray().length) {
            await this.ctx.storage.setAlarm(Date.now() + CLICK_FLUSH_INTERVAL);
        }
    }
}

/* ------------------------------ Content token ----------------------------- */

async function issueContentToken(request, env) {
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ')) return json({ error: 'Login required' }, 401);

    // Ask Supabase Auth whether the access token is valid (tiny request, once per session)
    const userResponse = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth }
    });
    if (!userResponse.ok) return json({ error: 'Invalid session' }, 401);

    const expiresAt = Math.floor(Date.now() / 1000) + CONTENT_TOKEN_TTL;
    const token = `${expiresAt}.${await hmac(env.NSFW_TOKEN_SECRET, `nsfw:${expiresAt}`)}`;
    return json({ token, expires_at: expiresAt }, 200, { 'Cache-Control': 'no-store' });
}

async function verifyContentToken(token, env) {
    if (!token || !env.NSFW_TOKEN_SECRET) return false;
    const [exp, signature] = token.split('.');
    if (!exp || !signature || Number(exp) < Date.now() / 1000) return false;
    return signature === await hmac(env.NSFW_TOKEN_SECRET, `nsfw:${exp}`);
}

/* --------------------------------- Helpers -------------------------------- */

async function gzip(text) {
    return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}

async function gunzip(bytes) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

async function sha256(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(secret, message) {
    const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
    return btoa(String.fromCharCode(...new Uint8Array(signature)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function json(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }
    });
}

// Cookie-less API (tokens travel in headers): a wildcard origin is enough
function cors(response) {
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', `Authorization, Content-Type, If-None-Match, X-Refresh-Secret, ${TOKEN_HEADER}`);
    headers.set('Access-Control-Expose-Headers', 'ETag, X-Catalog-Variant');
    headers.set('Access-Control-Max-Age', '86400');
    return new Response(response.body, { status: response.status, headers });
}
