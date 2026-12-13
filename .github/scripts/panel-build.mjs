/**
 * Builds the character folder for one author panel submission (an entry of the
 * panel-inbox branch: inbox/<submissionId>/request.json, share.gz, avatar.webp).
 *
 * The folder files come from the scraper's own builder (buildCharacterFiles), so a
 * panel folder has the same format as a scraped one, with manifest.source = "PANEL".
 * The scraper's processor modules are loaded from SCRAPER_DIR (default: the
 * perchance_content_scraper checkout beside this repo).
 *
 * buildEntry never writes to disk: it returns what to write and what to remove, with
 * paths relative to the repo root, and the Action applies it (removes first).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RATINGS = ['sfw', 'nsfw'];
const MAX_IMAGES = 20;

const scrapers = new Map();

// The scraper's folder.mjs and images.mjs, loaded once per SCRAPER_DIR
function loadScraper() {
    const dir = path.resolve(process.env.SCRAPER_DIR ?? path.join(REPO_ROOT, '..', 'perchance_content_scraper'));
    if (!scrapers.has(dir)) {
        const load = name => import(pathToFileURL(path.join(dir, '.github/scripts/processor', name)).href);
        const loading = Promise.all([load('folder.mjs'), load('images.mjs')]).then(([folder, images]) => ({ ...folder, ...images }));
        loading.catch(() => scrapers.delete(dir));
        scrapers.set(dir, loading);
    }
    return scrapers.get(dir);
}

// The collector's sanitizeString (perchance_comment_scraper.js)
function sanitizeString(str) {
    if (!str) return 'unnamed';
    return str
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[\p{C}\p{Zl}\p{Zp}\p{Cf}]+/gu, '')
        .replace(/[\/\\:*?"<>|#@!%^&=`[\]{}$;,+]+/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+/g, '_')
        .replace(/[^a-zA-Z0-9\p{L}\p{M}\p{N}_-]/gu, '')
        .replace(/_{2,}/g, '_')
        .replace(/^[-_ ]+|[-_ ]+$/g, '')
        .trim();
}

const MAX_FOLDER_NAME = 100;

// First `limit` code points (never half a surrogate pair), without trailing separators; 'unnamed' when nothing is left
function cutPart(text, limit) {
    return Array.from(text).slice(0, Math.max(limit, 0)).join('').replace(/[-_ ]+$/, '') || 'unnamed';
}

/**
 * "<Name> by <Author>" as the collector names its folders: sanitized parts, 'unnamed' when empty,
 * 100 code points at most. The name is cut first; the author only when it alone leaves no room.
 */
export function folderBaseName(name, author) {
    const part = value => sanitizeString(String(value ?? '')) || 'unnamed';
    const separator = ' by ';
    let authorText = part(author);
    // Keep at least one code point for the name
    const authorLimit = MAX_FOLDER_NAME - separator.length - 1;
    if (Array.from(authorText).length > authorLimit) authorText = cutPart(authorText, authorLimit);
    const nameLimit = MAX_FOLDER_NAME - separator.length - Array.from(authorText).length;
    return `${cutPart(part(name), nameLimit)}${separator}${authorText}`;
}

const json = value => JSON.stringify(value, null, 2);
const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/** The first character folder whose manifest matches: { rating, name, folder, dir, manifest } or null. */
function findFolderBy(root, charactersDir, matches) {
    for (const rating of RATINGS) {
        const ratingDir = path.join(root, charactersDir, rating);
        if (!fs.existsSync(ratingDir)) continue;
        for (const name of fs.readdirSync(ratingDir)) {
            const dir = path.join(ratingDir, name);
            const manifest = readJson(path.join(dir, 'manifest.json'));
            if (manifest && matches(manifest)) {
                return { rating, name, folder: `${charactersDir}/${rating}/${name}`, dir, manifest };
            }
        }
    }
    return null;
}

/** The folder of a character, found by manifest.uuid. */
function findFolder(root, characterId, charactersDir) {
    const wanted = String(characterId ?? '').toLowerCase();
    if (!wanted) return null;
    return findFolderBy(root, charactersDir, manifest => String(manifest.uuid ?? '').toLowerCase() === wanted);
}

// Every file of a folder as relative path -> Buffer
function readTree(dir) {
    const files = new Map();
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = path.join(entry.parentPath ?? entry.path, entry.name);
        files.set(path.relative(dir, full).replaceAll('\\', '/'), fs.readFileSync(full));
    }
    return files;
}

// Replaces a folder prefix in every string of a value (manifest paths when a folder moves)
function movePaths(value, from, to) {
    if (typeof value === 'string') return value.startsWith(`${from}/`) ? `${to}${value.slice(from.length)}` : value;
    if (Array.isArray(value)) return value.map(item => movePaths(item, from, to));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, movePaths(v, from, to)]));
    return value;
}

// 1.0.0 -> 1.1.0
function nextMinor(version) {
    const match = /^(\d+)\.(\d+)\.\d+$/.exec(String(version ?? ''));
    return match ? `${match[1]}.${Number(match[2]) + 1}.0` : '1.1.0';
}

function updatedChangelog(previous, date) {
    const version = nextMinor(previous?.currentVersion);
    const now = date.toISOString();
    return {
        currentVersion: version,
        created: previous?.created ?? now,
        lastUpdated: now,
        history: [...(Array.isArray(previous?.history) ? previous.history : []),
            { version, date: now, type: 'update', changes: ['Updated via the author panel'] }]
    };
}

/**
 * Keeps only the tags categories.json lists (spelled as listed): the general ones, plus the nsfw ones for an nsfw
 * character. A category marked nsfw_only is dropped for an sfw character. The sync inserts tags it does not know
 * into the global tags table, so this is what keeps a crafted request from adding arbitrary ones.
 */
export function restrictTags(tags, categories, rating) {
    const result = {};
    for (const [name, values] of Object.entries(tags)) {
        const category = categories.find(c => c.name === name);
        if (!category || (category.nsfw_only && rating !== 'nsfw')) continue;
        const allowed = new Map();
        for (const tag of [...(category.tags?.general ?? []), ...(rating === 'nsfw' ? category.tags?.nsfw ?? [] : [])]) {
            allowed.set(tag.toLowerCase(), tag);
        }
        const kept = [...new Set([].concat(values).map(tag => allowed.get(String(tag).trim().toLowerCase())).filter(Boolean))];
        if (kept.length) result[name] = kept;
    }
    return result;
}

// Distinct embedded images of the share file, counted by the scraper's own replacement code
async function countEmbeddedImages(data, replaceDataImages) {
    let count = 0;
    await replaceDataImages(structuredClone(data), async () => `https://example.invalid/${++count}`);
    return count;
}

/**
 * The share file Perchance serves for a file id, or null when it cannot be fetched.
 * The panel only trusts a pasted share link when the uploaded file is byte for byte this one.
 */
export async function fetchShareFile(fileId) {
    try {
        const response = await fetch(`https://user.uploads.dev/file/${fileId}.gz`, { signal: AbortSignal.timeout(20000) });
        return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
    } catch {
        return null;
    }
}

// Near copies: word 5-grams of the role instruction (the scraper's normalizeText), Jaccard at or over this
export const SIMILAR_THRESHOLD = 0.9;
const SHINGLE_WORDS = 5;

const normalizeRole = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

function shingles(words) {
    const set = new Set();
    for (let i = 0; i + SHINGLE_WORDS <= Math.max(words.length, SHINGLE_WORDS); i++) {
        set.add(words.slice(i, i + SHINGLE_WORDS).join(' '));
    }
    return set;
}

function jaccard(a, b) {
    let shared = 0;
    for (const item of a) if (b.has(item)) shared++;
    return shared / (a.size + b.size - shared);
}

/**
 * A published character whose role instruction is the same as `roleInstruction` (exact, after
 * normalizing case and spaces), or at least SIMILAR_THRESHOLD alike and from another author.
 * An author may publish variations of their own template; a copy of anyone's character is refused.
 * Returns { folder, exact, score } or null. `exclude` is the folder being updated.
 */
export function findCopy(root, charactersDir, roleInstruction, { exclude = null, authorId = null } = {}) {
    const text = normalizeRole(roleInstruction);
    if (!text) return null;
    const words = text.split(' ');
    let mine = null;
    let best = null;
    for (const rating of RATINGS) {
        const ratingDir = path.join(root, charactersDir, rating);
        if (!fs.existsSync(ratingDir)) continue;
        for (const name of fs.readdirSync(ratingDir)) {
            const folder = `${charactersDir}/${rating}/${name}`;
            if (folder === exclude) continue;
            let other;
            try {
                other = normalizeRole(fs.readFileSync(path.join(ratingDir, name, 'src', 'roleInstruction.txt'), 'utf8'));
            } catch {
                continue;
            }
            if (!other) continue;
            if (other === text) return { folder, exact: true, score: 1 };

            // Jaccard at or over the threshold needs word counts at least that close
            const otherWords = other.split(' ');
            if (Math.min(words.length, otherWords.length) < SIMILAR_THRESHOLD * Math.max(words.length, otherWords.length)) continue;
            mine ??= shingles(words);
            const score = jaccard(mine, shingles(otherWords));
            if (score < SIMILAR_THRESHOLD || (best && score <= best.score)) continue;
            const owner = readJson(path.join(ratingDir, name, 'manifest.json'))?.authorId;
            if (authorId && owner != null && String(owner) === String(authorId)) continue;
            best = { folder, exact: false, score };
        }
    }
    return best;
}

/**
 * Builds the files of a character from its share file (create, or update with a new share.gz).
 * Returns { files: Map<relative path, content>, folderName } or { error }.
 */
async function buildFromShare({ scraper, root, request, shareGz, avatarWebp, rating, visibility, previous, taken, tags, description, form, author, uuid, now, upload }) {
    let data;
    try {
        data = JSON.parse(zlib.gunzipSync(shareGz).toString('utf8'));
    } catch {
        return { error: 'invalid-share-file' };
    }
    const character = data?.addCharacter;
    if (!character || typeof character.roleInstruction !== 'string' || !character.roleInstruction.trim()) return { error: 'invalid-share-file' };

    // Already in the catalog: the same character re-shared under a new link, or a near copy of someone else's
    const copy = findCopy(root, scraper.CHARACTERS_DIR, character.roleInstruction, {
        exclude: previous?.folder ?? null,
        authorId: previous ? previous.manifest.authorId ?? request.userId : request.userId
    });
    if (copy) {
        console.log(`${request.submissionId}: ${copy.exact ? 'same as' : `${Math.round(copy.score * 100)}% like`} ${copy.folder}`);
        return { error: copy.exact ? 'duplicate-content' : 'similar-content' };
    }

    if (await countEmbeddedImages(data, scraper.replaceDataImages) > MAX_IMAGES) return { error: 'too-many-images' };
    const safeUpload = async buffer => {
        try {
            return await upload(buffer);
        } catch {
            return null;
        }
    };
    if (!await scraper.replaceDataImages(data, safeUpload)) return { error: 'image-upload-failed' };

    const folderName = scraper.uniqueFolderName(folderBaseName(character.name, author), taken);
    const fileId = request.shareFileId || sha256(shareGz).slice(0, 32);
    const source = scraper.avatarSource(data.addCharacter);
    const avatarUrl = source.kind === 'url' ? source.url : (!avatarWebp && previous?.manifest.imageUrl) || '';

    let files;
    try {
        files = scraper.buildCharacterFiles({
            entry: {
                folder: folderName,
                data,
                metadata: {
                    characterName: String(character.name ?? ''), link: request.shareUrl, fileId: `${fileId}.gz`,
                    authorName: author, authorId: request.userId, folderName
                },
                captured: null,
                gzName: `${fileId}.gz`,
                fileHash: sha256(shareGz)
            },
            analysis: { description, categories: tags },
            rating, folderName, avatarWebp, avatarUrl, nsfwPredictions: null, uuid, now
        });
    } catch (error) {
        console.error(`buildCharacterFiles: ${error.message}`);
        return { error: /data:image/.test(error.message) ? 'data-image-left' : 'build-failed' };
    }

    // buildCharacterFiles writes what the scraper knows; the panel's own fields go on top
    const manifest = JSON.parse(files.get('manifest.json'));
    manifest.source = 'PANEL';
    manifest.visibility = visibility;
    // An update keeps the creator, so an admin's edit does not re-attribute the character
    manifest.authorId = previous ? previous.manifest.authorId ?? request.userId : request.userId;
    manifest.author = previous ? previous.manifest.author ?? author : author;
    // The create's submission id marks the folder, so a retried create finds it instead of building a twin
    const createdBy = previous ? previous.manifest.panelSubmissionId : request.submissionId;
    if (createdBy) manifest.panelSubmissionId = createdBy;
    manifest.downloadPath = `${scraper.CHARACTERS_DIR}/${rating}/${folderName}/character_${folderName}.gz`;
    if (previous) {
        for (const key of ['forkedFrom', 'shapeShifter_Pulls', 'galleryChat_Clicks', 'galleryDownload_Clicks', 'groupSettings']) {
            if (previous.manifest[key] !== undefined) manifest[key] = previous.manifest[key];
        }
    }
    files.set('manifest.json', json(manifest));
    if (!form?.aiSuggested) files.delete('aiAnalysis.json');

    if (previous) {
        files.set('changelog.json', json(updatedChangelog(readJson(path.join(previous.dir, 'changelog.json')), now)));
    } else {
        const created = now.toISOString();
        files.set('changelog.json', json({
            currentVersion: '1.0.0', created, lastUpdated: created,
            history: [{ version: '1.0.0', date: created, type: 'initial', changes: ['Published via the author panel'] }]
        }));
    }
    return { files, folderName };
}

/**
 * Builds one inbox entry.
 * opts: { root (repo checkout), now (Date, or function returning one), upload(buffer) -> url | null, categories (categories.json),
 *   fetchShare(fileId) -> Buffer | null (the file behind the share link; default downloads it from user.uploads.dev) }
 * Returns { action, submissionId, characterId, folder, writes: Map<repo path, Buffer|string>, removes: string[],
 *   hide: string|null, error: string|null }. A removes entry is a file or a whole folder; apply removes before writes.
 * A create whose submission already built a folder (manifest.panelSubmissionId) returns that folder's uuid
 * with nothing to write, and a delete of a folder that is already gone succeeds (with hide), so a retried
 * entry is harmless.
 * Errors are short codes (they reach the author): invalid-request, invalid-share-file, too-many-images,
 * image-upload-failed, data-image-left, missing-avatar, not-found, build-failed, share-link-mismatch,
 * share-file-unavailable, not-panel-character, duplicate-content, similar-content.
 */
export async function buildEntry(entryDir, { root, now, upload = async () => null, categories = [], fetchShare = fetchShareFile }) {
    const request = readJson(path.join(entryDir, 'request.json')) ?? {};
    const result = {
        action: request.action ?? null, submissionId: request.submissionId ?? path.basename(entryDir),
        characterId: request.characterId ?? null, folder: null, writes: new Map(), removes: [], hide: null, error: null
    };
    const fail = error => ({ ...result, writes: new Map(), removes: [], hide: null, error });

    if (!['create', 'update', 'delete'].includes(request.action)) return fail('invalid-request');
    if (request.shareFileId != null && !/^[0-9a-f]{32}$/.test(request.shareFileId)) return fail('invalid-request');
    try {
        const scraper = await loadScraper();
        const date = new Date(typeof now === 'function' ? now() : now ?? Date.now());
        const read = name => fs.existsSync(path.join(entryDir, name)) ? fs.readFileSync(path.join(entryDir, name)) : null;
        const dir = scraper.CHARACTERS_DIR;

        if (request.action === 'create' && request.submissionId) {
            const built = findFolderBy(root, dir, manifest => manifest.panelSubmissionId === request.submissionId);
            if (built) return { ...result, characterId: built.manifest.uuid, folder: built.folder };
        }

        const previous = request.action === 'create' ? null : findFolder(root, request.characterId, dir);
        if (request.action !== 'create') {
            // A delete whose folder is already gone (a retried entry) still hides the character
            if (!previous && request.action === 'delete' && request.characterId) return { ...result, hide: request.characterId };
            if (!previous) return fail('not-found');
            // The panel only edits what it published (an admin's edit of a scraped folder is refused too)
            if (request.action === 'update' && previous.manifest.source !== 'PANEL') return fail('not-panel-character');
            result.folder = previous.folder;
        }

        if (request.action === 'delete') {
            result.removes = [previous.folder];
            result.hide = request.characterId;
            return result;
        }

        const form = request.form ?? null;
        if (request.action === 'create' && !form) return fail('invalid-request');
        const author = previous ? (previous.manifest.author || request.author || 'Anonymous') : (request.author || 'Anonymous');
        const known = categories.map(category => category.name);
        const rating = form
            ? (form.rating === 'nsfw' || request.imageNsfw === true ? 'nsfw' : 'sfw')
            : previous.rating;
        const description = form ? String(form.description ?? '') : String(previous.manifest.description ?? '');
        // "private": left out of the catalog, listed only to the author
        const visibility = (form ? form.visibility : previous.manifest.visibility) === 'private' ? 'private' : 'public';
        const tags = restrictTags(
            scraper.filterCategories(form ? form.tags : previous.manifest.categories, known), categories, rating
        );

        const shareGz = read('share.gz');
        const avatarWebp = read('avatar.webp');
        if (request.action === 'create') {
            if (!shareGz) return fail('invalid-share-file');
            if (!avatarWebp) return fail('missing-avatar');
        }

        // The uploaded file must be the one behind the share link (the Worker always sets shareFileId with a share.gz)
        if (shareGz && request.shareFileId) {
            const remote = await fetchShare(request.shareFileId);
            if (!remote) return fail('share-file-unavailable');
            if (!Buffer.from(remote).equals(shareGz)) return fail('share-link-mismatch');
        }

        // A folder name is taken by any other folder, under either rating, ignoring case:
        // two names that differ only in case collide in a Windows or macOS checkout
        const taken = name => RATINGS.some(r => {
            const parent = path.join(root, dir, r);
            return fs.existsSync(parent) && fs.readdirSync(parent).some(other =>
                other.toLowerCase() === name.toLowerCase() && `${dir}/${r}/${other}` !== previous?.folder);
        });

        let folder, files, folderName, importRename = null;
        const writes = new Map();
        const uuid = previous ? previous.manifest.uuid : crypto.randomUUID();

        if (shareGz) {
            const built = await buildFromShare({
                scraper, root, request, shareGz, avatarWebp, rating, visibility, previous, taken, tags, description, form, author, uuid, now: date, upload
            });
            if (built.error) return fail(built.error);
            ({ files, folderName } = built);
            folder = `${dir}/${rating}/${folderName}`;
            for (const [rel, content] of files) writes.set(`${folder}/${rel}`, content);
        } else {
            // Metadata only: manifest.description, .categories and .visibility, the avatar; the rest of the folder stays
            folderName = rating === previous.rating ? previous.name : scraper.uniqueFolderName(previous.name, taken);
            folder = `${dir}/${rating}/${folderName}`;
            const manifest = movePaths(
                { ...previous.manifest, description, visibility, categories: { Rating: rating, ...tags } },
                previous.folder, folder
            );
            // The import file keeps its name unless the folder moves; then it is renamed after the folder
            const oldImport = path.posix.basename(String(previous.manifest.downloadPath ?? '')) || `character_${previous.name}.gz`;
            importRename = folder === previous.folder ? null : [oldImport, `character_${folderName}.gz`];
            manifest.downloadPath = `${folder}/${importRename ? importRename[1] : oldImport}`;
            writes.set(`${folder}/manifest.json`, json(manifest));
            writes.set(`${folder}/changelog.json`, json(updatedChangelog(readJson(path.join(previous.dir, 'changelog.json')), date)));
            if (avatarWebp) writes.set(`${folder}/avatar.webp`, avatarWebp);
        }

        const removes = [];
        if (previous) {
            const old = readTree(previous.dir);
            if (folder !== previous.folder) {
                // The folder moves (new rating or name): everything not rebuilt comes along
                removes.push(previous.folder);
                if (!shareGz) {
                    for (const [rel, content] of old) {
                        const target = importRename && rel === importRename[0] ? importRename[1] : rel;
                        if (!writes.has(`${folder}/${target}`)) writes.set(`${folder}/${target}`, content);
                    }
                } else if (!avatarWebp && old.has('avatar.webp')) {
                    writes.set(`${folder}/avatar.webp`, old.get('avatar.webp'));
                }
            } else if (shareGz) {
                // Same folder rebuilt: old src/, share .gz and import .gz go; the avatar stays unless replaced
                for (const rel of old.keys()) {
                    if (!writes.has(`${folder}/${rel}`) && !(rel === 'avatar.webp' && !avatarWebp)) removes.push(`${folder}/${rel}`);
                }
            }
        }

        // Nothing with an embedded image may reach main (description and tags come from the form)
        for (const [rel, content] of writes) {
            if (rel.endsWith('.webp')) continue;
            let text;
            try {
                text = rel.endsWith('.gz') ? zlib.gunzipSync(content).toString('utf8') : String(content);
            } catch {
                text = String(content);
            }
            if (scraper.hasDataImage(text)) return fail('data-image-left');
        }

        return { ...result, characterId: uuid, folder, writes, removes };
    } catch (error) {
        console.error(`buildEntry ${result.submissionId}: ${error.stack || error}`);
        return fail('build-failed');
    }
}
