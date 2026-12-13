import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { assetVersion, buildPlan, nsfwDecision, readSyncedCommit, saveSyncedCommit, syncedRange } from '../sync-characters.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// A throwaway repository with one commit
function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(dir, 'file.txt'), 'one\n');
    git(dir, 'add', 'file.txt');
    git(dir, 'commit', '-q', '-m', 'first');
    return dir;
}

const tmpRepo = makeRepo();
test.after(() => fs.rmSync(tmpRepo, { recursive: true, force: true }));

test('PANEL folder moved to sfw clears is_nsfw', () => {
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: false }, { source: 'PANEL' }), { is_nsfw: false, kept: false });
});

test('scraper folder moved to sfw keeps is_nsfw', () => {
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: false }, { source: 'SCRAPER' }), { is_nsfw: true, kept: true });
});

test('folders without a source keep is_nsfw', () => {
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: false }, {}), { is_nsfw: true, kept: true });
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: false }, null), { is_nsfw: true, kept: true });
});

test('other rating changes follow the folder', () => {
    assert.deepEqual(nsfwDecision({ is_nsfw: false }, { is_nsfw: true }, { source: 'SCRAPER' }), { is_nsfw: true, kept: false });
    assert.deepEqual(nsfwDecision({ is_nsfw: true }, { is_nsfw: true }, { source: 'PANEL' }), { is_nsfw: true, kept: false });
    assert.deepEqual(nsfwDecision({ is_nsfw: null }, { is_nsfw: false }, { source: 'SCRAPER' }), { is_nsfw: false, kept: false });
});

test('syncedRange falls back to full when sync_state is empty', async () => {
    const db = { request: async () => [{ last_commit: null }] };
    assert.deepEqual(await syncedRange(db, tmpRepo, 'HEAD'), { base: null, head: 'HEAD' });
});

test('syncedRange falls back to full when there is no sync_state row', async () => {
    const db = { request: async () => [] };
    assert.deepEqual(await syncedRange(db, tmpRepo, 'HEAD'), { base: null, head: 'HEAD' });
});

test('syncedRange returns the stored commit when the repository has it', async () => {
    const sha = git(tmpRepo, 'rev-parse', 'HEAD');
    const db = { request: async () => [{ last_commit: sha }] };
    assert.deepEqual(await syncedRange(db, tmpRepo, 'HEAD'), { base: sha, head: 'HEAD' });
});

test('syncedRange falls back to full when the stored commit cannot be fetched', async () => {
    const db = { request: async () => [{ last_commit: '1234567890123456789012345678901234567890' }] };
    assert.deepEqual(await syncedRange(db, tmpRepo, 'HEAD'), { base: null, head: 'HEAD' });
});

test('saveSyncedCommit sends the optimistic filter', async () => {
    const calls = [];
    const db = { request: async (method, pathAndQuery, options) => { calls.push({ method, pathAndQuery, options }); return [{ id: 1 }]; } };
    assert.equal(await saveSyncedCommit(db, 'abc', 'def'), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'PATCH');
    assert.equal(calls[0].pathAndQuery, 'sync_state?id=eq.1&last_commit=eq.abc');
    assert.equal(calls[0].options.body.last_commit, 'def');
    assert.ok(!Number.isNaN(Date.parse(calls[0].options.body.updated_at)));
    assert.equal(calls[0].options.prefer, 'return=representation');
});

test('saveSyncedCommit matches an unset commit with is.null', async () => {
    const calls = [];
    const db = { request: async (method, pathAndQuery) => { calls.push(pathAndQuery); return [{ id: 1 }]; } };
    assert.equal(await saveSyncedCommit(db, null, 'def'), true);
    assert.equal(calls[0], 'sync_state?id=eq.1&last_commit=is.null');
});

test('saveSyncedCommit returns false when another run moved the commit', async () => {
    const db = { request: async () => [] };
    assert.equal(await saveSyncedCommit(db, 'abc', 'def'), false);
});

test('readSyncedCommit returns the stored commit or null', async () => {
    assert.equal(await readSyncedCommit({ request: async () => [{ last_commit: 'abc' }] }), 'abc');
    assert.equal(await readSyncedCommit({ request: async () => [{ last_commit: null }] }), null);
    assert.equal(await readSyncedCommit({ request: async () => [] }), null);
});

// buildPlan with one folder, a row marked NSFW and the folder in sfw/
function planFor(source) {
    const desired = { id: 'a'.repeat(8) + '-aaaa-aaaa-aaaa-' + 'a'.repeat(12), name: 'X', share_url: 'u', is_nsfw: false };
    const entry = { folder: 'f/sfw/X', rating: 'sfw', manifest: { source }, desired, tags: [], errors: [], warnings: [] };
    const row = { id: desired.id, is_nsfw: true };
    const database = { characters: [row], links: [], categories: [], tags: [], complete: false };
    return buildPlan({ folders: [entry], database, root: tmpRepo });
}

test('buildPlan clears is_nsfw for a PANEL folder and reports nothing kept', () => {
    const plan = planFor('PANEL');
    assert.deepEqual(plan.updates[0].changes, { is_nsfw: false });
    assert.deepEqual(plan.nsfwKept, []);
});

test('buildPlan keeps is_nsfw for a scraper folder and reports it', () => {
    const plan = planFor('SCRAPER');
    assert.equal(plan.updates.length, 0);
    assert.deepEqual(plan.nsfwKept, ['f/sfw/X']);
});

// A character folder with an avatar, an import file and a manifest
function assetFolder() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-assets-'));
    const folder = 'ai-character-chat/characters/sfw/X by Y';
    const dir = path.join(root, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'avatar.webp'), 'avatar-1');
    fs.writeFileSync(path.join(dir, 'character_X by Y.gz'), 'gz-1');
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{\n  "name": "X"\n}');
    const entry = { folder, rating: 'sfw', dir, desired: { download_path: `${folder}/character_X by Y.gz` } };
    return { root, dir, entry };
}

test('assetVersion is a short hash that moves with the avatar, the import file and the manifest', () => {
    const { root, dir, entry } = assetFolder();
    const first = assetVersion(root, entry);
    assert.match(first, /^[0-9a-f]{12}$/);
    assert.equal(assetVersion(root, entry), first);

    for (const [file, content] of [['avatar.webp', 'avatar-2'], ['character_X by Y.gz', 'gz-2'], ['manifest.json', '{"name": "Z"}']]) {
        const before = assetVersion(root, entry);
        fs.writeFileSync(path.join(dir, file), content);
        assert.notEqual(assetVersion(root, entry), before, file);
    }
});

test('assetVersion ignores the line endings of manifest.json', () => {
    const { root, dir, entry } = assetFolder();
    const lf = assetVersion(root, entry);
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{\r\n  "name": "X"\r\n}');
    assert.equal(assetVersion(root, entry), lf);
});

test('buildPlan writes asset_version on inserts and when it changed', () => {
    const { root, entry } = assetFolder();
    entry.desired = { ...entry.desired, id: 'b'.repeat(8) + '-bbbb-bbbb-bbbb-' + 'b'.repeat(12), name: 'X', share_url: 'u', is_nsfw: false };
    Object.assign(entry, { manifest: {}, tags: [], errors: [], warnings: [] });
    const version = assetVersion(root, entry);
    const empty = { characters: [], links: [], categories: [], tags: [], complete: false };
    assert.equal(buildPlan({ folders: [entry], database: empty, root }).inserts[0].desired.asset_version, version);

    const row = { id: entry.desired.id, asset_version: 'old' };
    const changed = buildPlan({ folders: [entry], database: { ...empty, characters: [row] }, root });
    assert.deepEqual(changed.updates[0].changes, { asset_version: version });

    const same = buildPlan({ folders: [entry], database: { ...empty, characters: [{ ...row, asset_version: version }] }, root });
    assert.deepEqual(same.updates, []);
});
