/**
 * Perchance Character Database - edge API (Cloudflare Worker)
 *
 * Routes:
 *   GET  /catalog          Public catalog, served from KV + edge cache.
 *                          Supabase is only queried by the cron trigger.
 *   POST /catalog/refresh  Force a KV refresh (header X-Refresh-Secret).
 *   GET  /img/<path>       Repository images proxied from GitHub with long cache.
 *                          Paths under /nsfw/ require a valid ?t=<token>.
 *   GET  /nsfw-token       Exchanges a Supabase access token for a short-lived
 *                          image token (Authorization: Bearer <access_token>).
 */

const CATALOG_KEY = 'catalog';
const CATALOG_EDGE_TTL = 300;             // seconds the edge keeps the catalog before re-reading KV
const IMAGE_EDGE_TTL = 60 * 60 * 24 * 30; // 30 days
const SFW_IMAGE_BROWSER_TTL = 60 * 60 * 24 * 7;
const NSFW_TOKEN_TTL = 60 * 60 * 12;      // 12 hours
const IMAGE_PATH = /^ai-character-chat\/[^?#]+\.(webp|png|jpe?g|gif)$/i;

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
            if (url.pathname.startsWith('/img/') && request.method === 'GET') {
                return await serveImage(url, env);
            }
            if (url.pathname === '/nsfw-token' && request.method === 'GET') {
                return cors(await issueNsfwToken(request, env));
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

async function refreshCatalog(env) {
    const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/get_catalog`, {
        headers: {
            apikey: env.SUPABASE_ANON_KEY,
            Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
            Accept: 'application/json'
        }
    });
    if (!response.ok) {
        throw new Error(`get_catalog failed: ${response.status} ${await response.text()}`);
    }

    const body = await response.text();
    const etag = `"${await sha256(body)}"`;
    const meta = { etag, updatedAt: new Date().toISOString(), size: body.length };

    // Skip the KV write when nothing changed (KV free tier: 1000 writes/day)
    const current = await env.CATALOG.getWithMetadata(CATALOG_KEY, { type: 'stream' });
    if (current.metadata?.etag === etag) {
        await current.value?.cancel();
        return { ...meta, changed: false };
    }
    await current.value?.cancel();

    await env.CATALOG.put(CATALOG_KEY, body, { metadata: meta });
    return { ...meta, changed: true };
}

async function serveCatalog(request, env, ctx) {
    const cache = caches.default;
    const cacheKey = new Request(new URL('/catalog', request.url).toString(), { method: 'GET' });

    let response = await cache.match(cacheKey);
    if (!response) {
        let { value, metadata } = await env.CATALOG.getWithMetadata(CATALOG_KEY);

        // First request after deploy, before the cron ran
        if (value === null) {
            await refreshCatalog(env);
            ({ value, metadata } = await env.CATALOG.getWithMetadata(CATALOG_KEY));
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

    // Cloudflare weakens the ETag (W/"...") when it compresses the response
    const weakless = tag => (tag || '').replace(/^W\//, '');
    const etag = response.headers.get('ETag');
    if (etag && weakless(request.headers.get('If-None-Match')) === weakless(etag)) {
        return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return response;
}

/* --------------------------------- Images --------------------------------- */

async function serveImage(url, env) {
    let path;
    try {
        path = decodeURIComponent(url.pathname.slice('/img/'.length));
    } catch {
        return new Response('Bad path', { status: 400 });
    }
    if (!IMAGE_PATH.test(path) || path.includes('..')) {
        return new Response('Not found', { status: 404 });
    }

    const isNsfw = path.includes('/nsfw/');
    if (isNsfw && !(await verifyNsfwToken(url.searchParams.get('t'), env))) {
        return new Response('Login required', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }

    // The token is not part of the upstream URL, so every user shares the same edge cache entry
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const upstream = `https://raw.githubusercontent.com/${env.GITHUB_REPO}/${env.GITHUB_BRANCH}/${encodedPath}`;
    const origin = await fetch(upstream, { cf: { cacheEverything: true, cacheTtl: IMAGE_EDGE_TTL } });

    if (!origin.ok) {
        return new Response('Not found', { status: origin.status === 404 ? 404 : 502 });
    }

    const headers = new Headers({
        'Content-Type': contentTypeFor(path),
        // NSFW images must not land in shared caches outside our control
        'Cache-Control': isNsfw ? 'private, max-age=86400' : `public, max-age=${SFW_IMAGE_BROWSER_TTL}`,
        'X-Content-Type-Options': 'nosniff'
    });
    return new Response(origin.body, { status: 200, headers });
}

function contentTypeFor(path) {
    const ext = path.split('.').pop().toLowerCase();
    return { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' }[ext];
}

/* ------------------------------- NSFW token ------------------------------- */

async function issueNsfwToken(request, env) {
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ')) return json({ error: 'Login required' }, 401);

    // Ask Supabase Auth whether the access token is valid (tiny request, once per session)
    const userResponse = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth }
    });
    if (!userResponse.ok) return json({ error: 'Invalid session' }, 401);

    const expiresAt = Math.floor(Date.now() / 1000) + NSFW_TOKEN_TTL;
    const token = `${expiresAt}.${await hmac(env.NSFW_TOKEN_SECRET, `nsfw:${expiresAt}`)}`;
    return json({ token, expires_at: expiresAt }, 200, { 'Cache-Control': 'no-store' });
}

async function verifyNsfwToken(token, env) {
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

// Public, cookie-less API: a wildcard origin is enough
function cors(response) {
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match, X-Refresh-Secret');
    headers.set('Access-Control-Expose-Headers', 'ETag');
    headers.set('Access-Control-Max-Age', '86400');
    return new Response(response.body, { status: response.status, headers });
}
