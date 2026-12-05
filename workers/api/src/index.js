/**
 * Perchance Character Database - edge API (Cloudflare Worker)
 *
 * Routes:
 *   GET  /catalog          Catalog served from KV + edge cache. Supabase is only
 *                          queried by the cron trigger. Without a valid content
 *                          token, NSFW characters are stripped of their content
 *                          (description, image, chat link, download path).
 *   POST /catalog/refresh  Force a KV refresh (header X-Refresh-Secret).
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

const CLICK_KINDS = ['chat', 'download'];
const CLICK_FLUSH_INTERVAL = 10 * 60 * 1000; // ms between batches sent to Supabase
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
                const meta = await refreshCatalog(env);
                return cors(json({ ok: true, ...meta }));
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

    // Cron trigger: the only place that reads the catalog from Supabase
    async scheduled(event, env, ctx) {
        ctx.waitUntil(refreshCatalog(env));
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
    if (!UUID_PATTERN.test(click?.id || '') || !CLICK_KINDS.includes(click?.kind)) {
        return json({ error: 'Bad request' }, 400);
    }

    // One click per visitor, character and kind per day; the IP is only kept hashed
    const day = new Date().toISOString().slice(0, 10);
    const visitor = await sha256(`${day}:${request.headers.get('CF-Connecting-IP') || ''}`);

    const counter = env.CLICKS.get(env.CLICKS.idFromName('global'));
    ctx.waitUntil(counter.record(click.id.toLowerCase(), click.kind, visitor, day));
    return new Response(null, { status: 204 });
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
            CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY, day TEXT NOT NULL);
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
        if (this.sql.exec('SELECT 1 FROM seen WHERE key = ?', key).toArray().length) return;

        this.sql.exec('INSERT INTO seen (key, day) VALUES (?, ?)', key, day);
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
        this.sql.exec('DELETE FROM seen WHERE day < ?', today);

        const batch = this.sql.exec('SELECT character_id AS id, kind, n FROM pending').toArray();
        if (!batch.length) return;

        try {
            const response = await fetch(`${this.env.SUPABASE_URL}/rest/v1/rpc/add_character_clicks`, {
                method: 'POST',
                headers: { ...supabaseServiceHeaders(this.env), 'Content-Type': 'application/json' },
                body: JSON.stringify({ p_clicks: batch })
            });
            if (!response.ok) throw new Error(`add_character_clicks failed: ${response.status} ${await response.text()}`);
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
