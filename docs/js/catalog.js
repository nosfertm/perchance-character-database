import { AppConfig } from './config.js';
import { supabase } from './supabase.js';

/**
 * Character catalog access shared by every page.
 *
 * The full public catalog (~1k characters) is fetched once from the Cloudflare
 * Worker, cached in IndexedDB and re-validated with ETag, so browsing, filtering
 * and paginating never touch Supabase. Supabase is only used for per-user data.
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

async function fetchCatalogFromWorker(etag) {
    const response = await fetch(`${AppConfig.apiBaseUrl}/catalog`, {
        headers: etag ? { 'If-None-Match': etag } : {}
    });
    if (response.status === 304) return { notModified: true };
    if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
    return { data: await response.json(), etag: response.headers.get('ETag') };
}

async function fetchCatalogFromSupabase() {
    const { data, error } = await supabase.rpc('get_catalog');
    if (error) throw new Error(error.message || 'get_catalog failed');
    return { data, etag: null };
}

let catalogPromise = null;

/**
 * Returns every public character.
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
    const cached = await cacheGet('catalog');
    const isFresh = cached && Date.now() - cached.fetchedAt < minutes(AppConfig.cache.catalogMinutes);
    if (cached && isFresh && !force) return cached.characters;

    try {
        let result;
        if (AppConfig.apiBaseUrl) {
            try {
                result = await fetchCatalogFromWorker(cached?.etag);
            } catch (workerError) {
                // A stale copy is better than hitting Supabase from every browser
                if (cached) {
                    console.warn('Worker unavailable, using cached catalog:', workerError);
                    return cached.characters;
                }
                console.warn('Worker unavailable, falling back to Supabase:', workerError);
                result = await fetchCatalogFromSupabase();
            }
        } else {
            result = await fetchCatalogFromSupabase();
        }

        if (result.notModified) {
            await cacheSet('catalog', { ...cached, fetchedAt: Date.now() });
            return cached.characters;
        }

        const characters = (result.data?.characters || []).map(normalizeCharacter);
        await cacheSet('catalog', { characters, etag: result.etag, fetchedAt: Date.now() });
        return characters;
    } catch (error) {
        if (cached) {
            console.warn('Catalog refresh failed, using cached copy:', error);
            return cached.characters;
        }
        throw error;
    }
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
    const { data, error } = await supabase.rpc('toggle_favorite', {
        user_id: userId,
        character_id: characterId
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

/* ---------------------------------- URLs ---------------------------------- */

const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

/**
 * Image URL for a character, or null when the image must not be loaded.
 * @param {Object} character
 * @param {Object} options
 * @param {string} options.mode - Result of nsfwMode()
 * @param {string|null} options.token - Result of getNsfwToken()
 */
export function imageUrlFor(character, { mode = 'locked', token = null } = {}) {
    const path = character?.image_path;
    if (!path) return null;
    if (/^https?:\/\//.test(path)) return path;

    // Some characters flagged SFW still keep their image in the nsfw folder; the worker gates by folder
    if (character.is_nsfw || path.includes('/nsfw/')) {
        if (mode === 'locked') return null;
        // Without the worker there is no gate: fall back to the public file
        if (!AppConfig.apiBaseUrl) return AppConfig.rawContentBase + encodePath(path);
        if (!token) return null;
        return `${AppConfig.apiBaseUrl}/img/${encodePath(path)}?t=${encodeURIComponent(token)}`;
    }

    return AppConfig.apiBaseUrl
        ? `${AppConfig.apiBaseUrl}/img/${encodePath(path)}`
        : AppConfig.rawContentBase + encodePath(path);
}

/** Raw GitHub URL for repository files (character downloads, prompt files). */
export function rawFileUrl(path) {
    return AppConfig.rawContentBase + encodePath(path);
}
