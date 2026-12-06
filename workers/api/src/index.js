/**
 * Perchance Character Database - edge API (Cloudflare Worker)
 *
 * Routes:
 *   GET  /catalog          Catalog served from KV + edge cache. Supabase is only
 *                          queried by the cron trigger. Without a valid content
 *                          token, NSFW characters are stripped of their content
 *                          (description, image, chat link, download path).
 *                          Its counters are only as fresh as the last content
 *                          change; the site overlays them with /stats.
 *   GET  /stats            Current counters: { id: [chat, download, favorites, trend] }.
 *   POST /catalog/refresh  Force a full refresh (header X-Refresh-Secret).
 *   GET  /img/<path>       Repository images proxied from GitHub with long cache.
 *   GET  /file/<path>      Repository text/character files (.txt, .json, .gz).
 *   GET  /nsfw-token       Exchanges a Supabase access token for a short-lived
 *                          content token (Authorization: Bearer <access_token>).
 *   POST /click            Counts a chat or download click ({ id, kind }). Clicks
 *                          are summed in the ClickCounter Durable Object and sent
 *                          to Supabase in batches.
 *
 * NSFW content (catalog fields and any path under /nsfw/) requires the content
 * token in the X-Content-Token header. It is never accepted in the URL, so a
 * copied link does not work outside the page that fetched it.
 */

import { DurableObject } from 'cloudflare:workers';

const CATALOG_KEYS = { full: 'catalog', public: 'catalog_public' };
const CATALOG_EDGE_TTL = 300;             // seconds the edge keeps the catalog before re-reading KV
const ASSET_EDGE_TTL = 60 * 60 * 24 * 30; // 30 days
const SFW_BROWSER_TTL = 60 * 60 * 24 * 7;
const CONTENT_TOKEN_TTL = 60 * 60 * 12;   // 12 hours
const TOKEN_HEADER = 'X-Content-Token';

const STATS_KEY = 'stats';
const CONTENT_HASHES_KEY = 'content_hashes'; // { id: md5 of the row's content } as of the last full refresh
const STATS_EDGE_TTL = 60;
const STATS_OVERLAP = 2 * 60 * 1000;      // re-read changes this far back (transactions committed late)
const FULL_REFRESH_UTC_HOUR = 3;          // daily full download, in case a change was not tracked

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
                return cors(await serveCatalog(request, env, ctx));
            }
            if (url.pathname === '/catalog/refresh' && request.method === 'POST') {
                if (!env.REFRESH_SECRET || request.headers.get('X-Refresh-Secret') !== env.REFRESH_SECRET) {
                    return cors(json({ error: 'Unauthorized' }, 401));
                }
                const meta = await syncCatalog(env, { full: true });
                return cors(json({ ok: true, ...meta }));
            }
            if (url.pathname === '/stats' && request.method === 'GET') {
                return cors(await serveStats(request, env, ctx));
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
        const now = new Date(event.scheduledTime);
        const full = now.getUTCHours() === FULL_REFRESH_UTC_HOUR && now.getUTCMinutes() < 5;
        ctx.waitUntil(syncCatalog(env, { full }));
    }
};

/* --------------------------------- Catalog -------------------------------- */

// get_catalog is restricted to the service role; new-style keys (sb_secret_...) go only in `apikey`
function supabaseServiceHeaders(env) {
    const key = env.SUPABASE_SERVICE_KEY || env.SUPABASE_ANON_KEY;
    const headers = { apikey: key, Accept: 'application/json' };
    if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
    return headers;
}

async function supabaseRpc(env, name, params) {
    const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { ...supabaseServiceHeaders(env), 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
    });
    if (!response.ok) throw new Error(`${name} failed: ${response.status} ${await response.text()}`);
    return response;
}

// get_catalog_changes: { generated_at, total, changes: { id: [chat, download, favorites, trend, content_md5] } }
const getCatalogChanges = async (env, since) =>
    (await supabaseRpc(env, 'get_catalog_changes', { p_since: since })).json();

const mapValues = (object, fn) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, fn(value)]));

/**
 * Downloads only the characters whose updated_at moved since the last run. The
 * full catalog is downloaded only when their content changed, a character was
 * added or removed, or once a day.
 */
async function syncCatalog(env, { full = false } = {}) {
    const stored = await env.CATALOG.getWithMetadata(STATS_KEY, { type: 'json' });
    const meta = stored.metadata || {};
    const incremental = !full && stored.value !== null && !!meta.generatedAt;
    const since = incremental ? new Date(Date.parse(meta.generatedAt) - STATS_OVERLAP).toISOString() : null;

    let result = await getCatalogChanges(env, since);
    const changed = Object.keys(result.changes || {});

    let contentChanged = !incremental || result.total !== meta.total;
    if (!contentChanged && changed.length) {
        const hashes = (await env.CATALOG.get(CONTENT_HASHES_KEY, { type: 'json' })) || {};
        contentChanged = changed.some(id => hashes[id] !== result.changes[id][4]);
    }
    if (!contentChanged && !changed.length) return { catalog: null, changed: 0 };

    let catalog = null;
    let stats;
    if (contentChanged) {
        catalog = await refreshCatalog(env);
        if (incremental) result = await getCatalogChanges(env, null);
        await env.CATALOG.put(CONTENT_HASHES_KEY, JSON.stringify(mapValues(result.changes, values => values[4])));
        stats = mapValues(result.changes, values => values.slice(0, 4));
    } else {
        // Values are absolute, so re-reading the overlap window is harmless
        stats = { ...stored.value, ...mapValues(result.changes, values => values.slice(0, 4)) };
    }

    const body = JSON.stringify(stats);
    await env.CATALOG.put(STATS_KEY, body, {
        metadata: { etag: `"${await sha256(body)}"`, generatedAt: result.generated_at, total: result.total }
    });
    return { catalog, changed: changed.length, full: contentChanged };
}

async function refreshCatalog(env) {
    const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/get_catalog`, {
        headers: supabaseServiceHeaders(env)
    });
    if (!response.ok) {
        throw new Error(`get_catalog failed: ${response.status} ${await response.text()}`);
    }

    const fullBody = await response.text();
    const etag = `"${await sha256(fullBody)}"`;
    const updatedAt = new Date().toISOString();

    // Skip the KV writes when nothing changed (KV free tier: 1000 writes/day)
    const current = await env.CATALOG.getWithMetadata(CATALOG_KEYS.public, { type: 'stream' });
    await current.value?.cancel();
    if (current.metadata?.sourceEtag === etag) {
        return { etag, updatedAt, size: fullBody.length, changed: false };
    }

    const catalog = JSON.parse(fullBody);
    const publicBody = JSON.stringify({
        ...catalog,
        characters: (catalog.characters || []).map(character => {
            if (!isNsfwCharacter(character)) return character;
            const stripped = { ...character, content_locked: true };
            NSFW_PRIVATE_FIELDS.forEach(field => delete stripped[field]);
            return stripped;
        })
    });

    await env.CATALOG.put(CATALOG_KEYS.full, fullBody, {
        metadata: { etag, sourceEtag: etag, updatedAt }
    });
    await env.CATALOG.put(CATALOG_KEYS.public, publicBody, {
        metadata: { etag: `"${await sha256(publicBody)}"`, sourceEtag: etag, updatedAt }
    });
    return { etag, updatedAt, size: fullBody.length, changed: true };
}

// Some characters flagged SFW keep their files in the nsfw folder
function isNsfwCharacter(character) {
    return character.is_nsfw === true || String(character.download_path || '').includes('/nsfw/')
        || String(character.image_path || '').includes('/nsfw/');
}

async function serveCatalog(request, env, ctx) {
    const variant = (await verifyContentToken(request.headers.get(TOKEN_HEADER), env)) ? 'full' : 'public';
    const cache = caches.default;
    const cacheKey = new Request(new URL(`/catalog?variant=${variant}`, request.url).toString(), { method: 'GET' });

    let response = await cache.match(cacheKey);
    if (!response) {
        let { value, metadata } = await env.CATALOG.getWithMetadata(CATALOG_KEYS[variant]);

        // First request after deploy, before the cron ran
        if (value === null) {
            await refreshCatalog(env);
            ({ value, metadata } = await env.CATALOG.getWithMetadata(CATALOG_KEYS[variant]));
        }

        response = new Response(value, {
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${CATALOG_EDGE_TTL}`,
                ETag: metadata?.etag || '',
                'Last-Modified': new Date(metadata?.updatedAt || Date.now()).toUTCString()
            }
        });
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    // The full variant must never be stored by shared caches outside the worker
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', variant === 'full' ? 'private, no-store' : 'public, max-age=60');
    headers.set('Vary', TOKEN_HEADER);
    headers.set('X-Catalog-Variant', variant);

    // Cloudflare weakens the ETag (W/"...") when it compresses the response
    const weakless = tag => (tag || '').replace(/^W\//, '');
    const etag = headers.get('ETag');
    if (etag && weakless(request.headers.get('If-None-Match')) === weakless(etag)) {
        return new Response(null, { status: 304, headers });
    }
    return new Response(response.body, { status: response.status, headers });
}

async function serveStats(request, env, ctx) {
    const cache = caches.default;
    const cacheKey = new Request(new URL('/stats', request.url).toString(), { method: 'GET' });

    let response = await cache.match(cacheKey);
    if (!response) {
        let { value, metadata } = await env.CATALOG.getWithMetadata(STATS_KEY);
        if (value === null) {
            await syncCatalog(env);
            ({ value, metadata } = await env.CATALOG.getWithMetadata(STATS_KEY));
        }
        response = new Response(`{"generated_at":${JSON.stringify(metadata?.generatedAt || null)},"stats":${value}}`, {
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${STATS_EDGE_TTL}`,
                ETag: metadata?.etag || ''
            }
        });
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    const weakless = tag => (tag || '').replace(/^W\//, '');
    const etag = response.headers.get('ETag');
    if (etag && weakless(request.headers.get('If-None-Match')) === weakless(etag)) {
        return new Response(null, { status: 304, headers: response.headers });
    }
    return response;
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
    const origin = await fetch(upstream, { cf: { cacheEverything: true, cacheTtl: ASSET_EDGE_TTL } });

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
