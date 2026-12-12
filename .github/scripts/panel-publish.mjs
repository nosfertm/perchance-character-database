/**
 * Publishes the author panel's inbox (the panel-inbox branch) in the panel-publish Action.
 *
 *   node panel-publish.mjs build  --inbox=<dir> --root=<repo checkout> [--results=panel-results.json]
 *   node panel-publish.mjs finish [--results=panel-results.json] [--sync-failed]
 *
 * build   builds every inbox entry with panel-build.mjs, oldest first, applying each entry's
 *         removes and writes to <root> before building the next one (so two creates with the
 *         same name get distinct folders). A failed entry is recorded with its error and
 *         leaves <root> alone. A deleted character is hidden (characters.is_approved = false).
 *         Writes the results file: [{ submissionId, characterId, action, error, entry }]
 *         (entry is the inbox directory name, for the cleanup).
 * finish  moves each submission row to published or failed. A create or update is published
 *         only when the sync really wrote its characters row. With --sync-failed (the sync step
 *         failed) a create or update whose row is missing is left queued: it is "pending", not
 *         failed, and the next run finishes it. The results file is rewritten with
 *         status and concluded (published/failed: true, pending or not updated: false) per entry;
 *         the cleanup step removes only the concluded entries from the inbox.
 *
 * Environment: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (hide, finish), FREEIMAGE_TOKEN
 * (re-hosting embedded images), SCRAPER_DIR (the scraper checkout, see panel-build.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildEntry } from './panel-build.mjs';
import { supabaseClient } from './sync-characters.mjs';

const SYNC_REJECTED = 'sync rejected the folder (see the Action summary)';

// A request.json that cannot be read sorts last; build then reports it as invalid-request
function createdAtOf(dir) {
    try {
        const time = Date.parse(JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8')).createdAt);
        return Number.isNaN(time) ? Infinity : time;
    } catch {
        return Infinity;
    }
}

/** The entry directories of an inbox, oldest first (ties by name): [{ name, dir }]. */
export function listInboxEntries(inboxDir) {
    if (!fs.existsSync(inboxDir)) return [];
    return fs.readdirSync(inboxDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => ({ name: entry.name, dir: path.join(inboxDir, entry.name), createdAt: createdAtOf(path.join(inboxDir, entry.name)) }))
        .sort((a, b) => (a.createdAt === b.createdAt ? 0 : a.createdAt < b.createdAt ? -1 : 1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map(({ name, dir }) => ({ name, dir }));
}

/** Applies the removes (files or whole folders), then the writes, of a buildEntry result under `root`. */
export function applyBuild(root, result) {
    for (const rel of result.removes) fs.rmSync(path.join(root, rel), { recursive: true, force: true });
    for (const [rel, content] of result.writes) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
}

/**
 * Builds every entry of the inbox in order, applying each successful one to opts.root.
 * opts: { root, now, upload, categories, hide(characterId) } (hide runs after a delete was applied).
 * Returns the results: [{ submissionId, characterId, action, error, entry }].
 */
export async function buildAll(inboxDir, { hide, ...opts }) {
    const results = [];
    for (const { name, dir } of listInboxEntries(inboxDir)) {
        const built = await buildEntry(dir, opts);
        if (!built.error) {
            applyBuild(opts.root, built);
            if (built.hide && hide) await hide(built.hide);
        }
        console.log(`${name}: ${built.action ?? 'invalid'} ${built.error ? `FAILED (${built.error})` : 'built'}`);
        results.push({ submissionId: built.submissionId, characterId: built.characterId, action: built.action, error: built.error, entry: name });
    }
    return results;
}

/**
 * Moves each submission row to its final status. `now` is a function returning a Date.
 * With opts.syncFailed, a create or update without its characters row stays queued ('pending').
 * Returns { failures, outcomes }: the messages of the rows that could not be updated (the others are
 * still done), and every result with status ('published', 'failed', 'pending' or 'unchanged' when the
 * update failed) and concluded (true only for a row now published or failed).
 */
export async function finishResults(db, results, now = () => new Date(), { syncFailed = false } = {}) {
    const failures = [];
    const outcomes = [];
    for (const result of results) {
        try {
            let status = 'published';
            let error = null;
            if (result.error) {
                status = 'failed';
                error = result.error;
            } else if (result.action !== 'delete') {
                const rows = await db.request('GET', `characters?id=eq.${encodeURIComponent(result.characterId)}&select=id&limit=1`);
                if (!rows?.length) {
                    if (syncFailed) {
                        status = 'pending';
                    } else {
                        status = 'failed';
                        error = SYNC_REJECTED;
                    }
                }
            }
            if (status === 'pending') {
                console.log(`${result.submissionId}: pending (the sync failed; kept for the next run)`);
                outcomes.push({ ...result, status, concluded: false });
                continue;
            }
            const body = { status, error, updated_at: new Date(now()).toISOString() };
            if (result.characterId) body.character_id = result.characterId;
            await db.request('PATCH', `character_submissions?id=eq.${encodeURIComponent(result.submissionId)}`, { body });
            console.log(`${result.submissionId}: ${status}${error ? ` (${error})` : ''}`);
            outcomes.push({ ...result, status, concluded: true });
        } catch (e) {
            failures.push(`${result.submissionId}: ${e.message || e}`);
            outcomes.push({ ...result, status: 'unchanged', concluded: false });
        }
    }
    return { failures, outcomes };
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

function supabaseFromEnv() {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
    return supabaseClient(url.replace(/\/+$/, ''), key);
}

// Re-hosts an embedded image on freeimage with the scraper's uploader; null without a token (the entry then fails)
function freeimageUpload() {
    const token = process.env.FREEIMAGE_TOKEN;
    if (!token) return async () => null;
    const scraperDir = path.resolve(process.env.SCRAPER_DIR
        ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..', 'perchance_content_scraper'));
    const images = import(pathToFileURL(path.join(scraperDir, '.github/scripts/processor/images.mjs')).href);
    return async buffer => (await images).uploadFreeimage(buffer, token);
}

async function runBuild(args) {
    if (!args.inbox || !args.root) throw new Error('build needs --inbox=<dir> and --root=<repo checkout>');
    const root = path.resolve(args.root);
    const categories = JSON.parse(fs.readFileSync(path.join(root, 'categories.json'), 'utf8'));
    let db;
    const results = await buildAll(path.resolve(args.inbox), {
        root,
        now: () => new Date(),
        upload: freeimageUpload(),
        categories,
        hide: async id => {
            db ??= supabaseFromEnv();
            await db.request('PATCH', `characters?id=eq.${encodeURIComponent(id)}`, { body: { is_approved: false } });
        }
    });
    fs.writeFileSync(args.results || 'panel-results.json', JSON.stringify(results, null, 2));
    const built = results.filter(result => !result.error).length;
    console.log(`Built ${built} of ${results.length} entries.`);
}

async function runFinish(args) {
    const file = args.results || 'panel-results.json';
    const results = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { failures, outcomes } = await finishResults(supabaseFromEnv(), results, () => new Date(), { syncFailed: !!args['sync-failed'] });
    fs.writeFileSync(file, JSON.stringify(outcomes, null, 2));
    if (failures.length) throw new Error(`Could not update ${failures.length} submission(s):\n${failures.join('\n')}`);
}

async function main() {
    const [command, ...rest] = process.argv.slice(2);
    const args = parseArgs(rest);
    if (command === 'build') await runBuild(args);
    else if (command === 'finish') await runFinish(args);
    else throw new Error('Usage: panel-publish.mjs build --inbox=<dir> --root=<repo> | finish [--results=<file>] [--sync-failed]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch(error => {
        console.error(error.message || error);
        process.exit(1);
    });
}
