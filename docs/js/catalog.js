import { AppConfig } from './config.js';
import { supabase } from './supabase.js';

/**
 * Character catalog access shared by every page.
 *
 * The full catalog (~1k characters) is fetched once from the Cloudflare
 * Worker and cached in IndexedDB; after that only the changes since the cached
 * version are fetched. Browsing, filtering and paginating never touch Supabase,
 * which is only used for per-user data.
 */

/* ------------------------------ IndexedDB KV ------------------------------ */

const DB_NAME = 'perchance-db-cache';
const STORE = 'kv';
let dbPromise = null;

function openDb() {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }
    return dbPromise;
}

async function cacheGet(key) {
    try {
        const db = await openDb();
        return await new Promise((resolve, reject) => {
            const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
            request.onsuccess = () => resolve(request.result ?? null);
            request.onerror = () => reject(request.error);
        });
    } catch (error) {
        console.warn('Cache read failed:', error);
        return null;
    }
}

async function cacheSet(key, value) {
    try {
        const db = await openDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put(value, key);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
    } catch (error) {
        console.warn('Cache write failed:', error);
    }
}

const minutes = n => n * 60 * 1000;

const TOKEN_HEADER = 'X-Content-Token';

/* --------------------------------- Catalog -------------------------------- */

// Lowercase category keys and values so filters and templates can compare directly
function normalizeCharacter(character) {
    const categories = {};
    Object.entries(character.categories || {}).forEach(([key, value]) => {
        const lower = v => (typeof v === 'string' ? v.toLowerCase() : v);
        categories[key.toLowerCase()] = Array.isArray(value) ? value.map(lower) : lower(value);
    });
    return { ...character, categories };
}

/**
 * Full catalog, or only the changes after `since` (a version from a previous answer).
 * @returns {Promise<{version, delta, characters, removed, variant}>}
 */
async function fetchCatalog(since, token) {
    const headers = token ? { [TOKEN_HEADER]: token } : {};
    const query = since ? `?since=${encodeURIComponent(since)}` : '';

    const response = await fetch(`${AppConfig.apiBaseUrl}/catalog${query}`, { headers });
    if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
    const data = await response.json();
    return {
        version: data.version,
        delta: data.delta === true,
        characters: data.characters || [],
        removed: data.removed || [],
        variant: response.headers.get('X-Catalog-Variant') || 'public'
    };
}

let catalogPromise = null;
let loadedVersion = null;

/**
 * Version of the catalog answer in use ("<epoch>.<n>", it moves whenever any character changes), or null.
 * The catalog rows carry no version of their own, so this is what a page passes as `v` to
 * imageUrlFor / loadProtectedImage / fetchRepoFile to get past the 30-day asset cache for characters
 * that were just edited. Use it only for the viewer's own characters: it changes every image URL it touches.
 */
export function catalogVersion() {
    return loadedVersion;
}

/**
 * Returns every public character. Logged-in users get the full variant, with
 * NSFW content; everyone else gets NSFW characters without their content.
 * @param {Object} options
 * @param {boolean} options.force - Ignore the freshness window and re-validate now
 * @returns {Promise<Array>}
 */
export function loadCatalog({ force = false } = {}) {
    if (!catalogPromise || force) {
        catalogPromise = loadCatalogUncached(force).catch(error => {
            catalogPromise = null;
            throw error;
        });
    }
    return catalogPromise;
}

async function loadCatalogUncached(force) {
    const characters = await loadCatalogContent(force);
    applyClickBoosts(characters);
    return characters;
}

async function loadCatalogContent(force) {
    const token = await getNsfwToken();
    const wantedVariant = token ? 'full' : 'public';

    // A cached copy of the other variant (login/logout since then), or from before versions, is not reused
    let cached = await cacheGet('catalog');
    if (cached && (cached.variant !== wantedVariant || !cached.version)) cached = null;

    const isFresh = cached && Date.now() - cached.fetchedAt < minutes(AppConfig.cache.catalogMinutes);
    if (cached && isFresh && !force) {
        loadedVersion = cached.version;
        return cached.characters;
    }

    try {
        // With a cached copy, only what changed since its version
        const result = await fetchCatalog(cached?.version, token);

        let characters;
        if (result.delta) {
            const byId = new Map(cached.characters.map(character => [character.id, character]));
            result.removed.forEach(id => byId.delete(id));
            result.characters.forEach(character => byId.set(character.id, normalizeCharacter(character)));
            characters = [...byId.values()];
        } else {
            characters = result.characters.map(normalizeCharacter);
        }

        await cacheSet('catalog', { characters, version: result.version, variant: result.variant, fetchedAt: Date.now() });
        loadedVersion = result.version;
        return characters;
    } catch (error) {
        if (cached) {
            console.warn('Catalog refresh failed, using cached copy:', error);
            loadedVersion = cached.version;
            return cached.characters;
        }
        throw error;
    }
}

/* ------------------------------ Click counters ---------------------------- */

const CLICK_FIELDS = { chat: 'chat_clicks', download: 'download_clicks' };
// Same limits as the worker: clicks past them are not counted anywhere
const CLICK_LIMITS = { chat: 3, download: 1 };
const CLICK_BOOSTS_KEY = 'click_boosts';
const CLICK_BOOST_TTL = minutes(30);

const today = () => new Date().toISOString().slice(0, 10);

// { "<id>:<kind>": { day, sent, base, n, at } }: clicks sent today, and the ones
// the counters do not show yet (displayed as base + n)
function readClickBoosts() {
    try {
        return JSON.parse(localStorage.getItem(CLICK_BOOSTS_KEY) || '{}') || {};
    } catch {
        return {};
    }
}

function writeClickBoosts(boosts) {
    try {
        localStorage.setItem(CLICK_BOOSTS_KEY, JSON.stringify(boosts));
    } catch { /* storage unavailable: the boost just lasts until reload */ }
}

/**
 * Shows the user's own recent clicks until the counters include them (or the
 * TTL expires). Expects the counters just loaded from the server.
 */
function applyClickBoosts(characters) {
    const boosts = readClickBoosts();
    const byId = new Map(characters.map(character => [character.id, character]));

    for (const [key, entry] of Object.entries(boosts)) {
        const [id, kind] = key.split(':');
        const character = byId.get(id);
        const field = CLICK_FIELDS[kind];

        if (entry.n > 0 && character && field) {
            const server = character[field] || 0;
            if (server >= entry.base + entry.n || Date.now() - entry.at > CLICK_BOOST_TTL) {
                entry.n = 0;
            } else {
                character[field] = entry.base + entry.n;
            }
        }
        if (!entry.n && entry.day !== today()) delete boosts[key];
    }
    writeClickBoosts(boosts);
}

/**
 * Counts a chat or download click and shows it right away. Fire-and-forget:
 * the worker de-duplicates and batches them.
 * @param {Object} character - The displayed (reactive) character; its counter is updated
 * @param {'chat'|'download'} kind
 * @param {string|null} userId - Logged-in user; clicks on their own characters are not counted
 */
export function trackClick(character, kind, userId = null) {
    if (!AppConfig.apiBaseUrl || !character?.id || !CLICK_FIELDS[kind]) return;
    if (userId && character.author_id === userId) return;

    const boosts = readClickBoosts();
    const key = `${character.id}:${kind}`;
    let entry = boosts[key];
    if (!entry || entry.day !== today()) entry = { day: today(), sent: 0, base: 0, n: 0, at: 0 };
    if (entry.sent >= CLICK_LIMITS[kind]) return;

    const field = CLICK_FIELDS[kind];
    if (!entry.n) entry.base = character[field] || 0;
    entry.sent += 1;
    entry.n += 1;
    entry.at = Date.now();
    boosts[key] = entry;
    writeClickBoosts(boosts);
    character[field] = entry.base + entry.n;

    const url = `${AppConfig.apiBaseUrl}/click`;
    // A string body is sent as text/plain, which needs no CORS preflight
    const body = JSON.stringify({ id: character.id, kind });
    try {
        if (navigator.sendBeacon?.(url, body)) return;
    } catch { /* fall back to fetch */ }
    fetch(url, { method: 'POST', body, keepalive: true }).catch(() => {});
}

/* ------------------------------- Categories ------------------------------- */

// Category names in data are inconsistent ("Age Group", "age_group"); this is the shared key
export const categoryKey = name => String(name).toLowerCase().replace(/_/g, ' ').trim();

/**
 * Filter metadata from categories.json (GitHub, not Supabase).
 * @returns {Promise<Array<{key, name, description, nsfwOnly, labels: Map, nsfwTags: Set}>>}
 */
export async function loadCategories() {
    const cached = await cacheGet('categories');
    let raw = cached?.data;

    if (!cached || Date.now() - cached.fetchedAt > minutes(AppConfig.cache.categoriesMinutes)) {
        try {
            const response = await fetch(AppConfig.categoriesUrl);
            if (!response.ok) throw new Error(`categories.json request failed (${response.status})`);
            raw = await response.json();
            await cacheSet('categories', { data: raw, fetchedAt: Date.now() });
        } catch (error) {
            if (!raw) throw error;
            console.warn('Using cached categories:', error);
        }
    }

    // Merge duplicated categories ("Age Group" + "Age_group") into one entry
    const byKey = new Map();
    for (const category of raw || []) {
        const key = categoryKey(category.name);
        const entry = byKey.get(key) || {
            key,
            name: category.name.replace(/_/g, ' '),
            description: category.description,
            nsfwOnly: !!category.nsfw_only,
            labels: new Map(),
            nsfwTags: new Set()
        };
        (category.tags?.general || []).forEach(tag => entry.labels.set(tag.toLowerCase(), tag));
        (category.tags?.nsfw || []).forEach(tag => {
            entry.labels.set(tag.toLowerCase(), tag);
            entry.nsfwTags.add(tag.toLowerCase());
        });
        byKey.set(key, entry);
    }
    return [...byKey.values()];
}

/* -------------------------------- Favorites ------------------------------- */

/**
 * IDs favorited by the logged-in user (empty when logged out).
 * @returns {Promise<Set<string>>}
 */
export async function loadFavoriteIds() {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return new Set();

    const { data, error } = await supabase.rpc('get_my_favorites');
    if (error) {
        console.error('Error loading favorites:', error);
        return new Set();
    }
    return new Set(data || []);
}

/**
 * Toggles a favorite and returns the action performed ('added' | 'removed').
 * @param {string} userId
 * @param {string} characterId
 */
export async function toggleFavorite(userId, characterId) {
    // The database uses the logged-in user's id; userId is not sent
    const { data, error } = await supabase.rpc('toggle_my_favorite', {
        p_character_id: characterId
    });
    if (error || data?.error) throw new Error(error?.message || data?.error || 'toggle_favorite failed');
    return data;
}

/* ---------------------------------- NSFW ---------------------------------- */

/**
 * How NSFW images should be displayed for this user.
 * - 'locked'  : logged out, the image is never requested
 * - 'blurred' : logged in with blur enabled (default), click to reveal
 * - 'visible' : logged in with blur disabled in the settings
 * @param {Object} userData - piniaUser().userData
 * @param {boolean} isLoggedIn
 */
export function nsfwMode(userData, isLoggedIn) {
    if (!isLoggedIn || !userData?.id) return 'locked';
    return userData.blur_nsfw === false ? 'visible' : 'blurred';
}

const NSFW_TOKEN_KEY = 'nsfw_image_token';

/**
 * Short-lived token that lets the worker serve NSFW images to logged-in users.
 * @returns {Promise<string|null>}
 */
export async function getNsfwToken() {
    if (!AppConfig.apiBaseUrl) return null;

    try {
        const stored = JSON.parse(sessionStorage.getItem(NSFW_TOKEN_KEY) || 'null');
        // Renew 5 minutes before it expires
        if (stored && stored.expires_at * 1000 - Date.now() > minutes(5)) return stored.token;
    } catch { /* ignore malformed storage */ }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return null;

    try {
        const response = await fetch(`${AppConfig.apiBaseUrl}/nsfw-token`, {
            headers: { Authorization: `Bearer ${session.access_token}` }
        });
        if (!response.ok) return null;
        const result = await response.json();
        sessionStorage.setItem(NSFW_TOKEN_KEY, JSON.stringify(result));
        return result.token;
    } catch (error) {
        console.warn('Could not get NSFW image token:', error);
        return null;
    }
}

export function clearNsfwToken() {
    sessionStorage.removeItem(NSFW_TOKEN_KEY);
}

/** Forget everything that depends on the session (called on logout). */
export async function clearSessionCache() {
    clearNsfwToken();
    catalogPromise = null;
    await cacheSet('catalog', null);
}

/* ---------------------------------- URLs ---------------------------------- */

const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

/**
 * Whether the character's content is NSFW-gated.
 * Some characters flagged SFW still keep their files in the nsfw folder (the worker gates by folder).
 */
export function isNsfwContent(character) {
    return !!character && (character.is_nsfw === true || character.content_locked === true
        || String(character.image_path || '').includes('/nsfw/')
        || String(character.download_path || '').includes('/nsfw/'));
}

/**
 * Plain URL for a SFW image, or null for NSFW images (use loadProtectedImage).
 * @param {Object} character
 * @param {string} [v] - Cache-busting version (see catalogVersion); only for the viewer's own characters
 */
export function imageUrlFor(character, v = null) {
    const path = character?.image_path;
    if (!path || isNsfwContent(character)) return null;
    if (/^https?:\/\//.test(path)) return path;
    return `${AppConfig.apiBaseUrl}/img/${encodePath(path)}${versionQuery(v)}`;
}

// "?v=<version>" for the Worker's asset routes (their edge cache key includes it), or nothing
const versionQuery = v => (v ? `?v=${encodeURIComponent(v)}` : '');

const protectedImages = new Map(); // path + version -> Promise<string|null> (object URL)

/**
 * Downloads an NSFW image with the content token in a header and returns a
 * page-local object URL, so the image cannot be opened from a copied link.
 * @param {Object} character
 * @param {string|null} token - Result of getNsfwToken()
 * @param {string} [v] - Cache-busting version (see catalogVersion)
 * @returns {Promise<string|null>}
 */
export function loadProtectedImage(character, token, v = null) {
    const path = character?.image_path;
    if (!path || !token) return Promise.resolve(null);

    const key = `${path}${versionQuery(v)}`;
    if (!protectedImages.has(key)) {
        const request = fetch(`${AppConfig.apiBaseUrl}/img/${encodePath(path)}${versionQuery(v)}`, { headers: { [TOKEN_HEADER]: token } })
            .then(response => (response.ok ? response.blob() : null))
            .then(blob => (blob ? URL.createObjectURL(blob) : null))
            .catch(error => {
                console.warn('Could not load protected image:', error);
                return null;
            });
        protectedImages.set(key, request);
        // Allow a retry later if it failed
        request.then(url => { if (!url) protectedImages.delete(key); });
    }
    return protectedImages.get(key);
}

/**
 * Fetches a repository text file (prompt, initial messages...). NSFW paths need the token.
 * @param {string} path
 * @param {string|null} token
 * @param {string} [v] - Cache-busting version (see catalogVersion)
 * @returns {Promise<string>}
 */
export async function fetchRepoFile(path, token = null, v = null) {
    const headers = token ? { [TOKEN_HEADER]: token } : {};
    const response = await fetch(`${AppConfig.apiBaseUrl}/file/${encodePath(path)}${versionQuery(v)}`, { headers });
    if (response.status === 403) throw new Error('Login required');
    if (!response.ok) throw new Error(`Failed to fetch file (${response.status})`);
    return response.text();
}

/**
 * Downloads a character file. NSFW files go through the worker with the token.
 * @param {string} path
 * @param {string|null} token
 * @param {string} [v] - Cache-busting version (see catalogVersion); only matters for NSFW files, SFW ones come straight from GitHub
 */
export async function downloadRepoFile(path, token = null, v = null) {
    if (!path) return;
    if (!path.includes('/nsfw/')) {
        window.open(AppConfig.rawContentBase + encodePath(path), '_blank');
        return;
    }

    const response = await fetch(`${AppConfig.apiBaseUrl}/file/${encodePath(path)}${versionQuery(v)}`, { headers: { [TOKEN_HEADER]: token || '' } });
    if (!response.ok) throw new Error(response.status === 403 ? 'Login required' : `Download failed (${response.status})`);

    const url = URL.createObjectURL(await response.blob());
    const link = Object.assign(document.createElement('a'), { href: url, download: path.split('/').pop() });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
