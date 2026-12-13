/**
 * Character folders -> Supabase (characters, tags, character_tags)
 *
 * The repository is the source of truth for character content; Supabase is the
 * index the Worker and the site read. This script compares each character
 * folder (ai-character-chat/characters/<sfw|nsfw>/<folder>/manifest.json + src/)
 * with its row and writes only what differs:
 *
 *   characters      content columns only (see CONTENT_COLUMNS). Counters,
 *                   is_approved, created_at and updated_at are never written on
 *                   existing rows; author_id is only set when a row is created.
 *                   Rows whose content did not change are not touched, so
 *                   characters.updated_at (and the Worker's catalog delta) only
 *                   moves for real changes.
 *                   New rows are inserted with is_approved = true, see
 *                   APPROVE_ON_INSERT.
 *   tags            new tags are created; existing tags and categories are never
 *                   updated (that would touch every character using them).
 *   character_tags  only the missing links are inserted and the extra ones
 *                   deleted.
 *
 * Rows are matched by id = manifest.uuid. Deleted folders never delete rows:
 * they are only listed in the report.
 *
 * Usage:
 *   node .github/scripts/sync-characters.mjs
 *        [--full | --base=<sha> --head=<sha> | --since-synced]
 *        [--dry-run] [--report=<file.md>]
 *
 *   --full          every folder (default when no --base is given)
 *   --base/--head   only the folders changed between two commits (git diff)
 *   --since-synced  only the folders changed since the commit stored in
 *                   sync_state.last_commit (every folder when it is unset or
 *                   cannot be fetched), up to --head (default HEAD). After a
 *                   real run the stored commit moves to the head, so a push
 *                   whose run was cancelled is picked up by the next one.
 *   --dry-run       read-only: build the report, write nothing (the stored
 *                   commit does not move)
 *
 * Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. In GitHub Actions the
 * report is also appended to the job summary.
 *
 * Plain Node 20+ (fetch), no dependencies.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const CHARACTERS_DIR = 'ai-character-chat/characters';
const RATINGS = ['sfw', 'nsfw'];
const AVATAR_FILES = ['avatar.webp', 'avatar.png', 'avatar.jpg', 'avatar.jpeg', 'avatar.gif'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Same prefix get_catalog_changes strips from image_url
const IMAGE_URL_PREFIX = /^https?:\/\/cdn\.jsdelivr\.net\/gh\/[^/]+\/[^/@]+@[^/]+\//;

const PAGE_SIZE = 1000;      // PostgREST max rows per read
const WRITE_BATCH = 20;      // rows per insert request
const LINK_BATCH = 200;      // character_tags rows per insert request
const ID_BATCH = 100;        // ids per "in.(...)" filter

// Columns the sync owns. features_* are derived from src/ (see deriveFeatures).
export const FEATURE_COLUMNS = [
    'features_avatar', 'features_roleInstruction', 'features_initialMessages', 'features_scene',
    'features_userCharacter', 'features_systemCharacter', 'features_lorebooks'
];
// asset_version: see assetVersion. is_private: manifest.visibility "private" (author panel), left out of the catalog
export const CONTENT_COLUMNS = [
    'name', 'description', 'author', 'share_url', 'download_path', 'image_url', 'is_nsfw', 'is_private', 'asset_version',
    ...FEATURE_COLUMNS
];
// Read to decide and to report, never updated
const READ_ONLY_COLUMNS = ['id', 'author_id', 'is_approved'];

// TEMPORARY, until there are moderators. characters.is_approved defaults to
// false in the database so that new characters wait for a moderator before
// the catalog shows them (get_catalog_changes / get_catalog_ids only list rows
// where is_approved is not false). Nobody moderates yet, so new rows are
// inserted already approved. When moderation exists, set this to false (or
// remove it) so new characters stay hidden until a moderator approves them.
// Existing rows are never touched: hiding a character by hand
// (is_approved = false) survives every sync.
export const APPROVE_ON_INSERT = true;

/* ------------------------------- Folders ------------------------------- */

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function readOptional(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

function readOptionalJson(file) {
    const text = readOptional(file);
    if (text == null) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

// Size buckets the existing rows use (inferred from the data: every row matches)
function sizeBucket(length, limits) {
    const names = ['tiny', 'small', 'medium', 'large'];
    for (let i = 0; i < limits.length; i++) if (length < limits[i]) return names[i];
    return 'huge';
}

/**
 * features_* columns from the folder's src/ files. Missing/empty -> null.
 *   roleInstruction  length of roleInstruction.txt: <500 tiny, <1001 small, <2001 medium, <5001 large, huge
 *   initialMessages  total length of the messages' content: <500, <1200, <5000, <10000
 *   scene            "background", "music" or "background and music" (urls set in scene.json)
 *   user/systemCharacter  true when the json sets a name, roleInstruction or avatar field
 *   lorebooks        number of lorebook urls
 */
export function deriveFeatures(dir, manifest) {
    const src = file => path.join(dir, 'src', file);

    const avatar = readOptionalJson(src('avatar.json'));
    const roleInstruction = readOptional(src('roleInstruction.txt'));
    const initialMessages = readOptionalJson(src('initialMessages.json'));
    const scene = readOptionalJson(src('scene.json'));
    const lorebooks = readOptionalJson(src('loreBookUrls.json'));

    const sceneParts = [scene?.background?.url && 'background', scene?.music?.url && 'music'].filter(Boolean);
    // A name, a role instruction or any avatar field (a reminderMessage alone does not count)
    const hasContent = value => !!value && typeof value === 'object'
        && (!!value.name || !!value.roleInstruction || (!!value.avatar && typeof value.avatar === 'object' && Object.keys(value.avatar).length > 0));

    return {
        features_avatar: !!(avatar?.url || manifest.imageUrl) || null,
        features_roleInstruction: roleInstruction == null ? null
            : sizeBucket(roleInstruction.length, [500, 1001, 2001, 5001]),
        features_initialMessages: !Array.isArray(initialMessages) ? null
            : sizeBucket(initialMessages.map(m => (m && m.content) || '').join('').length, [500, 1200, 5000, 10000]),
        features_scene: sceneParts.length ? sceneParts.join(' and ') : null,
        features_userCharacter: hasContent(readOptionalJson(src('userCharacter.json'))) || null,
        features_systemCharacter: hasContent(readOptionalJson(src('systemCharacter.json'))) || null,
        features_lorebooks: Array.isArray(lorebooks) && lorebooks.length ? lorebooks.length : null
    };
}

// manifest.categories -> [{ category, tag }] (Rating is the folder's job)
function manifestTags(categories) {
    const tags = [];
    for (const [category, value] of Object.entries(categories || {})) {
        if (category.trim().toLowerCase() === 'rating') continue;
        for (const tag of [].concat(value ?? [])) {
            if (typeof tag === 'string' && tag.trim()) tags.push({ category: category.trim(), tag: tag.trim() });
        }
    }
    return tags;
}

/**
 * Reads every character folder. Each entry: { folder, rating, dir, manifest,
 * desired, tags, errors, warnings }. `desired` holds the content columns.
 */
export function readFolders(root) {
    const folders = [];
    for (const rating of RATINGS) {
        const ratingDir = path.join(root, CHARACTERS_DIR, rating);
        if (!fs.existsSync(ratingDir)) continue;
        for (const name of fs.readdirSync(ratingDir).sort()) {
            const dir = path.join(ratingDir, name);
            if (!fs.statSync(dir).isDirectory()) continue;
            folders.push(readFolder(root, rating, name, dir));
        }
    }
    return folders;
}

function readFolder(root, rating, name, dir) {
    const folder = `${CHARACTERS_DIR}/${rating}/${name}`;
    const entry = { folder, rating, dir, manifest: null, desired: null, tags: [], errors: [], warnings: [] };

    let manifest;
    try {
        manifest = readJson(path.join(dir, 'manifest.json'));
    } catch (error) {
        entry.errors.push(fs.existsSync(path.join(dir, 'manifest.json')) ? `invalid manifest.json (${error.message})` : 'no manifest.json');
        return entry;
    }
    entry.manifest = manifest;

    const text = value => (typeof value === 'string' ? value : value == null ? '' : String(value));
    if (!UUID_PATTERN.test(text(manifest.uuid))) entry.errors.push('manifest.uuid missing or not a uuid');
    if (!text(manifest.name).trim()) entry.errors.push('manifest.name is empty');
    if (!text(manifest.shareUrl).trim()) entry.errors.push('manifest.shareUrl is empty');

    const downloadPath = text(manifest.downloadPath);
    if (!downloadPath) {
        entry.errors.push('manifest.downloadPath is empty');
    } else if (!downloadPath.startsWith(`${folder}/`)) {
        entry.errors.push(`manifest.downloadPath points outside the folder (${downloadPath})`);
    } else if (!fs.existsSync(path.join(root, downloadPath))) {
        entry.errors.push(`manifest.downloadPath file is missing (${downloadPath})`);
    }

    const manifestRating = text(manifest.categories?.Rating ?? manifest.categories?.rating).toLowerCase();
    if (manifestRating && manifestRating !== rating) {
        entry.warnings.push(`manifest rating "${manifestRating}" differs from the folder; the folder (${rating}) wins`);
    }

    const avatar = AVATAR_FILES.find(file => fs.existsSync(path.join(dir, file)));
    if (!avatar) entry.warnings.push('no avatar file');

    entry.tags = manifestTags(manifest.categories);
    entry.desired = {
        id: text(manifest.uuid).toLowerCase(),
        name: text(manifest.name),
        description: text(manifest.description),
        author: text(manifest.author),
        author_id: manifest.authorId == null ? null : String(manifest.authorId),
        share_url: text(manifest.shareUrl),
        download_path: downloadPath,
        image_url: avatar ? `${folder}/${avatar}` : null,
        is_nsfw: rating === 'nsfw',
        is_private: manifest.visibility === 'private',
        ...deriveFeatures(dir, manifest)
    };
    return entry;
}

// Two folders for one character (same uuid or same share link): the one already
// in the database is kept, the others are reported and skipped
function flagDuplicates(folders, existingIds) {
    for (const key of ['id', 'share_url']) {
        const groups = new Map();
        for (const entry of folders) {
            if (entry.errors.length || !entry.desired) continue;
            const value = entry.desired[key];
            if (!groups.has(value)) groups.set(value, []);
            groups.get(value).push(entry);
        }
        for (const group of groups.values()) {
            if (group.length < 2) continue;
            const keeper = group.filter(entry => existingIds.has(entry.desired.id));
            for (const entry of group) {
                if (keeper.length === 1 && keeper[0] === entry) continue;
                const others = group.filter(other => other !== entry).map(other => other.folder).join(', ');
                entry.errors.push(`duplicate ${key === 'id' ? 'uuid' : 'shareUrl'} of ${others}`);
            }
        }
    }
}

/* ------------------------------ Git changes ----------------------------- */

/**
 * Folders touched between two commits: { changed: Set<folder>, deleted: Set<folder> }.
 * A folder is "deleted" when its manifest.json no longer exists.
 */
export function changedFolders(root, base, head) {
    const output = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, head, '--', CHARACTERS_DIR], {
        cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
    });
    const pattern = new RegExp(`^(${CHARACTERS_DIR}/(?:${RATINGS.join('|')})/[^/]+)/`);
    const changed = new Set();
    const deleted = new Set();
    for (const file of output.split('\0').filter(Boolean)) {
        const match = file.match(pattern);
        if (!match) continue;
        (fs.existsSync(path.join(root, match[1], 'manifest.json')) ? changed : deleted).add(match[1]);
    }
    return { changed, deleted };
}

/* ------------------------------- Supabase ------------------------------- */

export function supabaseClient(url, key) {
    // New-style keys (sb_secret_...) go only in `apikey`, as in workers/api
    const baseHeaders = { apikey: key, Accept: 'application/json' };
    if (!key.startsWith('sb_')) baseHeaders.Authorization = `Bearer ${key}`;

    async function request(method, pathAndQuery, { body, prefer } = {}) {
        for (let attempt = 1; ; attempt++) {
            const response = await fetch(`${url}/rest/v1/${pathAndQuery}`, {
                method,
                headers: {
                    ...baseHeaders,
                    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                    ...(prefer ? { Prefer: prefer } : {})
                },
                body: body !== undefined ? JSON.stringify(body) : undefined
            });
            if (response.ok) {
                const text = await response.text();
                return text ? JSON.parse(text) : null;
            }
            const retry = (response.status === 429 || response.status >= 500) && attempt < 4;
            if (!retry) throw new Error(`${method} ${pathAndQuery.split('?')[0]} failed: ${response.status} ${await response.text()}`);
            await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
    }

    // Every row of a select, page by page
    async function selectAll(table, query) {
        const rows = [];
        for (let offset = 0; ; offset += PAGE_SIZE) {
            const page = await request('GET', `${table}?${query}&limit=${PAGE_SIZE}&offset=${offset}`);
            rows.push(...page);
            if (page.length < PAGE_SIZE) return rows;
        }
    }

    return { request, selectAll };
}

const inList = values => `in.(${values.map(value => `"${String(value).replace(/(["\\])/g, '\\$1')}"`).join(',')})`;
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * What the sync needs from the database. ids = null reads every character and
 * link; otherwise only those characters (tags and categories are always read
 * in full: they are small and needed to resolve names).
 */
export async function loadDatabase(db, ids = null) {
    const columns = [...READ_ONLY_COLUMNS, ...CONTENT_COLUMNS].join(',');
    let characters = [];
    let links = [];
    if (ids === null) {
        characters = await db.selectAll('characters', `select=${columns}&order=id`);
        links = await db.selectAll('character_tags', 'select=character_id,tag_id&order=character_id,tag_id');
    } else {
        for (const batch of chunks([...ids], ID_BATCH)) {
            characters.push(...await db.selectAll('characters', `select=${columns}&id=${inList(batch)}&order=id`));
            links.push(...await db.selectAll('character_tags', `select=character_id,tag_id&character_id=${inList(batch)}&order=character_id,tag_id`));
        }
    }
    const categories = await db.selectAll('categories', 'select=id,name&order=id');
    const tags = await db.selectAll('tags', 'select=id,name,category_id&order=id');
    return { characters, links, categories, tags, complete: ids === null };
}

/* ---------------------------- Synced commit ---------------------------- */

const gitSucceeds = (root, args) => {
    try {
        execFileSync('git', args, { cwd: root, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
};

// sync_state.last_commit as stored (null when unset)
export async function readSyncedCommit(db) {
    const rows = await db.request('GET', 'sync_state?select=last_commit&id=eq.1');
    return rows?.[0]?.last_commit || null;
}

/**
 * The range still to sync: { base, head }. base is sync_state.last_commit when
 * it is set and the repository has (or can fetch) that commit, else null, which
 * means every folder.
 */
export async function syncedRange(db, root, head) {
    const last = await readSyncedCommit(db);
    if (!last) return { base: null, head };
    if (gitSucceeds(root, ['cat-file', '-e', `${last}^{commit}`])
        || (gitSucceeds(root, ['fetch', '--no-tags', '--depth=1', 'origin', last])
            && gitSucceeds(root, ['cat-file', '-e', `${last}^{commit}`]))) {
        return { base: last, head };
    }
    return { base: null, head };
}

/**
 * Moves sync_state.last_commit from base to head. The filter on the current
 * value makes it optimistic: false when another run moved it meanwhile.
 */
export async function saveSyncedCommit(db, base, head) {
    const current = base ? `eq.${base}` : 'is.null';
    const rows = await db.request('PATCH', `sync_state?id=eq.1&last_commit=${current}`, {
        body: { last_commit: head, updated_at: new Date().toISOString() },
        prefer: 'return=representation'
    });
    return Array.isArray(rows) && rows.length > 0;
}

/* -------------------------------- Plan --------------------------------- */

const normalizeCategory = name => String(name).toLowerCase().replace(/[_\s]+/g, ' ').trim();
const normalizeTag = name => String(name).trim().toLowerCase();
// null, false, 0 and '' all mean "not set" (features, empty descriptions, is_nsfw null)
const sameValue = (a, b) => (a === '' || a === false || a === 0 ? null : a ?? null) === (b === '' || b === false || b === 0 ? null : b ?? null);
const imagePath = url => String(url || '').replace(IMAGE_URL_PREFIX, '');

/**
 * is_nsfw for an existing row. A row flagged NSFW whose folder is sfw/ keeps the
 * flag (a person set it), except for folders written by the author panel
 * (manifest.source = 'PANEL'): the author picks the rating there, so the folder
 * wins both ways. Returns { is_nsfw, kept }.
 */
export function nsfwDecision(row, desired, manifest) {
    if (row.is_nsfw === true && desired.is_nsfw === false && manifest?.source !== 'PANEL') {
        return { is_nsfw: true, kept: true };
    }
    return { is_nsfw: desired.is_nsfw, kept: false };
}

/**
 * Short hash of the files the site loads through the Worker: the avatars, the
 * import file and manifest.json. The site adds it to their URLs (?v=), so a
 * changed file is not hidden behind the Worker's 30-day asset cache.
 * manifest.json is hashed with LF line endings, the same on every checkout.
 */
export function assetVersion(root, entry) {
    const hash = crypto.createHash('sha256');
    const files = [...AVATAR_FILES.map(file => path.join(entry.dir, file)), path.join(entry.dir, 'manifest.json')];
    if (entry.desired.download_path) files.push(path.join(root, entry.desired.download_path));
    for (const file of files) {
        if (!fs.existsSync(file)) continue;
        let bytes = fs.readFileSync(file);
        if (path.basename(file) === 'manifest.json') bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
        hash.update(`${path.basename(file)}\0${bytes.length}\0`).update(bytes);
    }
    return hash.digest('hex').slice(0, 12);
}

/**
 * Compares folders with the database. Returns the full plan; nothing is written.
 * A database value that is `undefined` (column not read) is never compared.
 */
export function buildPlan({ folders, database, root, selected = null, deleted = new Set() }) {
    const rows = new Map(database.characters.map(row => [String(row.id).toLowerCase(), row]));
    flagDuplicates(folders, new Set(rows.keys()));

    // Categories: exact name first, then case/underscore-insensitive
    const categoryByName = new Map();
    const categoryByNorm = new Map();
    for (const category of database.categories) {
        categoryByName.set(category.name, category);
        if (!categoryByNorm.has(normalizeCategory(category.name))) categoryByNorm.set(normalizeCategory(category.name), category);
    }
    const resolveCategory = name => categoryByName.get(name) || categoryByNorm.get(normalizeCategory(name)) || null;

    // Tags per category, by lowercase name
    const tagsByKey = new Map();
    const tagById = new Map();
    for (const tag of database.tags) {
        tagById.set(String(tag.id), tag);
        const key = `${tag.category_id}|${normalizeTag(tag.name)}`;
        if (!tagsByKey.has(key)) tagsByKey.set(key, []);
        tagsByKey.get(key).push(tag);
    }
    const linksByCharacter = new Map();
    for (const link of database.links) {
        const id = String(link.character_id).toLowerCase();
        if (!linksByCharacter.has(id)) linksByCharacter.set(id, new Set());
        linksByCharacter.get(id).add(String(link.tag_id));
    }

    const newTags = new Map(); // "<category_id>|<lower name>" -> { category_id, name, category }
    const plan = {
        inserts: [], updates: [], unchanged: [], invalid: [], warnings: [], orphans: [], deleted: [...deleted].sort(),
        newTags, nsfwKept: [], authorIdDiffs: [], imageKept: [], selectedCount: 0
    };

    for (const entry of folders) {
        if (selected && !selected.has(entry.folder)) continue;
        plan.selectedCount++;
        if (entry.warnings.length) plan.warnings.push({ folder: entry.folder, warnings: entry.warnings });
        if (entry.errors.length) {
            plan.invalid.push({ folder: entry.folder, errors: entry.errors });
            continue;
        }

        const desired = { ...entry.desired };
        // Read here, for the selected folders only: it hashes their largest files
        if (entry.dir) desired.asset_version = assetVersion(root, entry);
        const row = rows.get(desired.id);

        // Tags -> ids (existing tag in the same category, else a new one)
        const current = linksByCharacter.get(desired.id) || new Set();
        const wanted = new Set();
        const wantedNew = [];
        const unknownCategories = new Set();
        for (const { category, tag } of entry.tags) {
            const cat = resolveCategory(category);
            if (!cat) {
                unknownCategories.add(category);
                continue;
            }
            const key = `${cat.id}|${normalizeTag(tag)}`;
            const candidates = tagsByKey.get(key) || [];
            const match = candidates.find(t => t.name === tag)
                || candidates.find(t => current.has(String(t.id)))
                || candidates[0];
            if (match) {
                wanted.add(String(match.id));
            } else {
                if (!newTags.has(key)) newTags.set(key, { category_id: cat.id, name: tag, category: cat.name });
                if (!wantedNew.includes(key)) wantedNew.push(key);
            }
        }
        if (unknownCategories.size) {
            plan.warnings.push({ folder: entry.folder, warnings: [`unknown categories, tags skipped: ${[...unknownCategories].join(', ')}`] });
        }
        const addTags = [...wanted].filter(id => !current.has(id));
        const removeTags = [...current].filter(id => !wanted.has(id));
        const tagLabel = id => {
            const tag = tagById.get(id);
            const category = tag && database.categories.find(c => c.id === tag.category_id);
            return tag ? `${category ? category.name : '?'}: ${tag.name}` : id;
        };
        const tagChanges = {
            add: addTags,
            addNew: wantedNew,
            remove: removeTags,
            labels: [
                ...addTags.map(id => `+${tagLabel(id)}`),
                ...wantedNew.map(key => `+${newTags.get(key).category}: ${newTags.get(key).name} (new tag)`),
                ...removeTags.map(id => `-${tagLabel(id)}`)
            ]
        };

        if (!row) {
            plan.inserts.push({ folder: entry.folder, desired, tagChanges });
            continue;
        }

        const changes = {};
        for (const column of CONTENT_COLUMNS) {
            if (row[column] === undefined) continue; // not known (offline snapshot)
            let value = desired[column];

            // Never clear an NSFW flag automatically: a person decides that
            // (panel folders follow their rating, see nsfwDecision)
            if (column === 'is_nsfw') {
                const decision = nsfwDecision(row, desired, entry.manifest);
                if (decision.kept) {
                    plan.nsfwKept.push(entry.folder);
                    continue;
                }
                value = decision.is_nsfw;
            }
            // Keep any image the row already points to while that file exists
            if (column === 'image_url') {
                const currentPath = imagePath(row.image_url);
                if (currentPath && fs.existsSync(path.join(root, currentPath))) {
                    if (value && currentPath !== value) plan.imageKept.push({ folder: entry.folder, image: currentPath });
                    continue;
                }
                if (!value) continue;
            }
            if (!sameValue(row[column], value)) {
                changes[column] = value;
            }
        }
        if (row.author_id !== undefined && String(row.author_id ?? '') !== String(desired.author_id ?? '')) {
            plan.authorIdDiffs.push({ folder: entry.folder, row: row.author_id, manifest: desired.author_id });
        }

        const tagsChanged = addTags.length || wantedNew.length || removeTags.length;
        if (Object.keys(changes).length || tagsChanged) {
            plan.updates.push({ folder: entry.folder, id: desired.id, name: desired.name, changes, before: row, tagChanges });
        } else {
            plan.unchanged.push(entry.folder);
        }
    }

    // Rows without a folder (only meaningful when every row was read)
    if (database.complete) {
        const folderIds = new Set(folders.filter(entry => entry.desired).map(entry => entry.desired.id));
        for (const row of database.characters) {
            if (!folderIds.has(String(row.id).toLowerCase())) plan.orphans.push(row);
        }
    }
    return plan;
}

/* -------------------------------- Apply -------------------------------- */

export async function applyPlan(db, plan, log = console.log) {
    // 1. New tags (ids come back from the insert)
    const tagIds = new Map();
    const pending = [...plan.newTags.entries()];
    for (const batch of chunks(pending, WRITE_BATCH)) {
        const created = await db.request('POST', 'tags?select=id,name,category_id',
            { body: batch.map(([, tag]) => ({ name: tag.name, category_id: tag.category_id })), prefer: 'return=representation' });
        for (const tag of created) tagIds.set(`${tag.category_id}|${normalizeTag(tag.name)}`, String(tag.id));
    }
    if (pending.length) log(`Created ${tagIds.size} tags`);
    const resolveNew = keys => keys.map(key => {
        if (!tagIds.has(key)) throw new Error(`New tag ${key} was not returned by the insert`);
        return tagIds.get(key);
    });

    // 2. New characters; updated_at is set so the catalog delta picks them up
    const now = new Date().toISOString();
    for (const batch of chunks(plan.inserts, WRITE_BATCH)) {
        await db.request('POST', 'characters', {
            body: batch.map(({ desired }) => ({
                ...desired,
                ...(APPROVE_ON_INSERT ? { is_approved: true } : {}),
                updated_at: now
            })),
            prefer: 'return=minimal'
        });
        log(`Inserted ${batch.length} characters`);
    }

    // 3. Changed content columns, one row at a time (only the changed columns)
    let updated = 0;
    for (const update of plan.updates) {
        if (!Object.keys(update.changes).length) continue;
        await db.request('PATCH', `characters?id=eq.${update.id}`, { body: update.changes, prefer: 'return=minimal' });
        updated++;
    }
    if (updated) log(`Updated ${updated} characters`);

    // 4. Tag links
    const additions = [];
    const removals = [];
    for (const item of [...plan.inserts.map(i => ({ ...i, id: i.desired.id })), ...plan.updates]) {
        const { add, addNew, remove } = item.tagChanges;
        for (const tagId of [...add, ...resolveNew(addNew)]) additions.push({ character_id: item.id, tag_id: tagId });
        if (remove.length) removals.push({ id: item.id, remove });
    }
    for (const batch of chunks(additions, LINK_BATCH)) {
        await db.request('POST', 'character_tags', { body: batch, prefer: 'return=minimal' });
    }
    for (const { id, remove } of removals) {
        await db.request('DELETE', `character_tags?character_id=eq.${id}&tag_id=${inList(remove)}`, { prefer: 'return=minimal' });
    }
    if (additions.length || removals.length) {
        log(`Linked ${additions.length} tags, unlinked ${removals.reduce((n, r) => n + r.remove.length, 0)}`);
    }
}

/* -------------------------------- Report ------------------------------- */

const md = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const short = value => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text == null ? 'null' : text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

export function formatReport(plan, { mode, dryRun, folderCount, rowCount }) {
    const lines = [];
    const columnCounts = {};
    let tagOnly = 0;
    for (const update of plan.updates) {
        const columns = Object.keys(update.changes);
        if (!columns.length) tagOnly++;
        for (const column of columns) columnCounts[column] = (columnCounts[column] || 0) + 1;
        if (update.tagChanges.labels.length) columnCounts['(tags)'] = (columnCounts['(tags)'] || 0) + 1;
    }
    const tagLinks = [...plan.inserts, ...plan.updates].reduce((n, item) => {
        n.add += item.tagChanges.add.length + item.tagChanges.addNew.length;
        n.remove += item.tagChanges.remove.length;
        return n;
    }, { add: 0, remove: 0 });

    lines.push(`# Character sync ${dryRun ? '(dry run)' : ''}`.trim(), '');
    lines.push(`Mode: ${mode}. Folders in the repository: ${folderCount}; processed: ${plan.selectedCount}. ` +
        `Rows read from the database: ${rowCount}${mode === 'full' ? '' : ' (only the ids of the processed folders)'}.`, '');
    lines.push('| | Count |', '| --- | --- |');
    lines.push(`| New characters | ${plan.inserts.length} |`);
    lines.push(`| Changed characters | ${plan.updates.length} (${tagOnly} only tags) |`);
    lines.push(`| Unchanged | ${plan.unchanged.length} |`);
    lines.push(`| Folders that failed validation (skipped) | ${plan.invalid.length} |`);
    lines.push(`| Rows in the database without a folder | ${mode === 'full' ? plan.orphans.length : 'n/a (full mode only)'} |`);
    lines.push(`| Deleted folders in this change | ${plan.deleted.length} |`);
    lines.push(`| New tags | ${plan.newTags.size} |`);
    lines.push(`| Tag links to add / remove | ${tagLinks.add} / ${tagLinks.remove} |`);
    lines.push('');

    if (Object.keys(columnCounts).length) {
        lines.push('## Changed columns', '', '| Column | Rows |', '| --- | --- |');
        for (const [column, count] of Object.entries(columnCounts).sort((a, b) => b[1] - a[1])) lines.push(`| ${column} | ${count} |`);
        lines.push('');
    }

    const section = (title, items, render) => {
        if (!items.length) return;
        lines.push(`## ${title} (${items.length})`, '');
        for (const item of items) lines.push(render(item));
        lines.push('');
    };

    section('Folders that failed validation', plan.invalid, item => `- \`${item.folder}\`: ${item.errors.join('; ')}`);
    section('Deleted folders (rows are kept)', plan.deleted, folder => `- \`${folder}\``);
    section('Rows in the database without a folder (kept)', plan.orphans,
        row => `- ${md(row.name)} \`${row.id}\`${row.is_approved === false ? ' (hidden: is_approved = false)' : ''}` +
            `${row.download_path ? ` (${md(row.download_path)})` : ''}`);
    section('New characters', plan.inserts, item => `- \`${item.folder}\` ${md(item.desired.name)} \`${item.desired.id}\`` +
        `${item.tagChanges.labels.length ? ` (${item.tagChanges.labels.length} tags)` : ''}`);
    section('Changed characters', plan.updates, item => {
        const parts = Object.entries(item.changes).map(([column, value]) => `${column}: ${md(short(item.before[column]))} -> ${md(short(value))}`);
        if (item.tagChanges.labels.length) parts.push(`tags ${md(item.tagChanges.labels.join(', '))}`);
        return `- \`${item.folder}\` (${md(item.name)}): ${parts.join('; ')}`;
    });
    section('New tags', [...plan.newTags.values()], tag => `- ${md(tag.category)}: ${md(tag.name)}`);
    section('NSFW flag kept (row is NSFW, folder is sfw/)', plan.nsfwKept, folder => `- \`${folder}\``);
    section('author_id differs from the manifest (never updated)', plan.authorIdDiffs,
        item => `- \`${item.folder}\`: row ${md(item.row)}, manifest ${md(item.manifest)}`);
    section('Image kept (row points to another existing file)', plan.imageKept, item => `- \`${item.folder}\` -> \`${item.image}\``);
    section('Warnings', plan.warnings, item => `- \`${item.folder}\`: ${item.warnings.join('; ')}`);
    section('Unchanged', plan.unchanged, folder => `- \`${folder}\``);
    return lines.join('\n');
}

/* --------------------------------- Main -------------------------------- */

function parseArgs(argv) {
    const args = {};
    for (const arg of argv) {
        const match = arg.match(/^--([^=]+)(?:=(.*))?$/);
        if (!match) throw new Error(`Unknown argument: ${arg}`);
        args[match[1]] = match[2] ?? true;
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const root = path.resolve(args.root || '.');
    const dryRun = !!args['dry-run'];
    const sinceSynced = !!args['since-synced'];

    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
    const db = supabaseClient(url.replace(/\/+$/, ''), key);

    let base = args.base;
    let head = args.head || 'HEAD';
    // What a real run stores afterwards: the current value (the optimistic filter) and the new one
    let synced = null;
    if (sinceSynced) {
        head = execFileSync('git', ['rev-parse', head], { cwd: root, encoding: 'utf8' }).trim();
        // The stored value, even when this checkout cannot use it as a base: it is
        // what the save below has to match
        synced = { base: await readSyncedCommit(db), head };
        if (!args.full) {
            ({ base } = await syncedRange(db, root, head));
            console.log(base ? `Syncing since the last synced commit ${base.slice(0, 7)}` : 'No usable synced commit: syncing every folder');
        }
        if (base === head) {
            console.log('Already synced up to this commit.');
            return;
        }
    }
    const full = !!args.full || !base;
    const mode = full ? 'full' : `changed (${String(base).slice(0, 7)}..${head.slice(0, 7)})`;

    let selected = null;
    let deleted = new Set();
    if (!full) {
        ({ changed: selected, deleted } = changedFolders(root, base, head));
    }

    const folders = readFolders(root);
    let database;
    if (full) {
        database = await loadDatabase(db);
    } else {
        // The changed folders' ids, plus the ids of every folder sharing a uuid or
        // share link with them (to pick the right twin)
        const touched = folders.filter(entry => selected.has(entry.folder) && entry.desired);
        const shareUrls = new Set(touched.map(entry => entry.desired.share_url));
        const ids = new Set(folders
            .filter(entry => entry.desired && (selected.has(entry.folder) || shareUrls.has(entry.desired.share_url)))
            .map(entry => entry.desired.id)
            .filter(id => UUID_PATTERN.test(id)));
        database = await loadDatabase(db, ids);
    }

    const plan = buildPlan({ folders, database, root, selected, deleted });
    const report = formatReport(plan, { mode, dryRun, folderCount: folders.length, rowCount: database.characters.length });

    if (args.report) fs.writeFileSync(args.report, `${report}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
    console.log(report.split('\n## ')[0]);
    if (process.env.GITHUB_ACTIONS && plan.invalid.length) {
        console.log(`::warning::${plan.invalid.length} character folder(s) failed validation and were skipped (see the job summary)`);
    }

    if (dryRun) {
        console.log('Dry run: nothing written.');
        return;
    }
    if (plan.inserts.length || plan.updates.length) {
        await applyPlan(db, plan);
    } else {
        console.log('Nothing to write.');
    }
    if (synced) {
        const saved = await saveSyncedCommit(db, synced.base, synced.head);
        console.log(saved ? `Synced commit is now ${synced.head.slice(0, 7)}.`
            : 'Another run moved the synced commit; leaving it as it is.');
    }
    console.log('Done.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch(error => {
        console.error(error.message || error);
        process.exit(1);
    });
}
