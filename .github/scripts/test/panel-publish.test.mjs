import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { applyBuild, buildAll, finishResults, formatSummary, listInboxEntries } from '../panel-publish.mjs';

const fixture = fs.readFileSync(new URL('./fixtures/share-small.gz', import.meta.url));
const categories = JSON.parse(fs.readFileSync(new URL('../../../categories.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-11T12:00:00.000Z');
const USER = '8b0e7f0e-1d3c-4a52-9a54-4f3f3d6f2a11';
const AVATAR = Buffer.from('RIFF....WEBPfake-avatar');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'panel-publish-'));
const shares = new Map(); // file id -> share file served for it

// The fixture with another role instruction: a different character with the same name
function otherShare(text) {
    const data = JSON.parse(zlib.gunzipSync(fixture).toString('utf8'));
    data.addCharacter.roleInstruction = text;
    return zlib.gzipSync(JSON.stringify(data));
}

/** Writes inbox/<id>/ (request.json, share.gz, avatar.webp) into `inbox` and returns its directory. */
function inboxEntry(inbox, id, overrides = {}, share = fixture) {
    const dir = path.join(inbox, id);
    fs.mkdirSync(dir, { recursive: true });
    const fileId = overrides.shareFileId === undefined ? 'a'.repeat(32) : overrides.shareFileId;
    const request = {
        submissionId: id,
        action: 'create',
        userId: USER,
        author: 'Zoe Author',
        characterId: null,
        shareUrl: fileId ? `https://perchance.org/ai-character-chat?data=Asoda~${fileId}.gz` : null,
        shareFileId: fileId,
        form: { description: 'A caring character.', rating: 'sfw', tags: { Species: ['Cat'] }, aiSuggested: false },
        imageNsfw: false,
        createdAt: NOW.toISOString(),
        ...overrides
    };
    fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify(request));
    if (request.action === 'create') {
        fs.writeFileSync(path.join(dir, 'share.gz'), share);
        if (fileId) shares.set(fileId, share);
        fs.writeFileSync(path.join(dir, 'avatar.webp'), AVATAR);
    }
    return dir;
}

const options = (root, extra = {}) => ({ root, now: () => NOW, upload: async () => null, categories, fetchShare: async id => shares.get(id) ?? fixture, ...extra });
const charactersOf = (root, rating) => {
    const dir = path.join(root, 'ai-character-chat', 'characters', rating);
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};

/** A fake Supabase client: `existing` is the set of characters ids; every call is recorded. */
function fakeDb(existing = []) {
    const calls = [];
    return {
        calls,
        async request(method, pathAndQuery, { body } = {}) {
            calls.push({ method, pathAndQuery, body });
            if (method === 'GET') {
                const id = /characters\?id=eq\.([^&]+)/.exec(pathAndQuery)?.[1];
                return existing.includes(decodeURIComponent(id)) ? [{ id }] : [];
            }
            return null;
        }
    };
}

test('listInboxEntries orders by createdAt, ties by submissionId, and skips files', () => {
    const inbox = tempDir();
    inboxEntry(inbox, 'sub-c', { createdAt: '2026-12-11T10:00:00.000Z' });
    inboxEntry(inbox, 'sub-b', { createdAt: '2026-12-11T09:00:00.000Z' });
    inboxEntry(inbox, 'sub-a', { createdAt: '2026-12-11T09:00:00.000Z' });
    fs.writeFileSync(path.join(inbox, '.gitkeep'), '');
    assert.deepEqual(listInboxEntries(inbox).map(entry => entry.name), ['sub-a', 'sub-b', 'sub-c']);
    assert.deepEqual(listInboxEntries(path.join(inbox, 'missing')), []);
});

test('listInboxEntries keeps an entry without a readable request.json (build reports it)', () => {
    const inbox = tempDir();
    fs.mkdirSync(path.join(inbox, 'broken'));
    inboxEntry(inbox, 'sub-a');
    assert.deepEqual(listInboxEntries(inbox).map(entry => entry.name).sort(), ['broken', 'sub-a']);
});

test('applyBuild removes first, then writes', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'old', 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'old', 'src', 'a.txt'), 'a');
    fs.writeFileSync(path.join(root, 'old', 'manifest.json'), '{}');
    // The same folder is removed and rewritten: the write must survive
    applyBuild(root, {
        removes: ['old'],
        writes: new Map([['old/manifest.json', '{"n":1}'], ['new/avatar.webp', Buffer.from('x')]])
    });
    assert.equal(fs.existsSync(path.join(root, 'old', 'src')), false);
    assert.equal(fs.readFileSync(path.join(root, 'old', 'manifest.json'), 'utf8'), '{"n":1}');
    assert.equal(fs.readFileSync(path.join(root, 'new', 'avatar.webp')).toString(), 'x');
});

test('buildAll builds two same-name creates into distinct folders, in order', async () => {
    const root = tempDir();
    const inbox = path.join(tempDir(), 'inbox');
    // sub-a is older but sorts after: createdAt decides
    inboxEntry(inbox, 'sub-z', { createdAt: '2026-12-11T08:00:00.000Z' });
    inboxEntry(inbox, 'sub-a', { createdAt: '2026-12-11T09:00:00.000Z', shareFileId: 'b'.repeat(32) },
        otherShare('Another Asoda altogether, with a role instruction of her own.'));

    const results = await buildAll(inbox, options(root));
    assert.deepEqual(results.map(r => [r.submissionId, r.action, r.error, r.entry]),
        [['sub-z', 'create', null, 'sub-z'], ['sub-a', 'create', null, 'sub-a']]);
    assert.deepEqual(charactersOf(root, 'sfw'), ['Asoda by Zoe_Author', 'Asoda by Zoe_Author_2']);
    assert.ok(results[0].characterId && results[1].characterId && results[0].characterId !== results[1].characterId);
    // Only the documented keys (plus the inbox directory name) reach the results file
    assert.deepEqual(Object.keys(results[0]).sort(),
        ['action', 'author', 'characterId', 'entry', 'error', 'folder', 'name', 'private', 'submissionId']);
});

test('buildAll records a failed entry and does not apply its writes', async () => {
    const root = tempDir();
    const inbox = path.join(tempDir(), 'inbox');
    inboxEntry(inbox, 'sub-1', { createdAt: '2026-12-11T08:00:00.000Z', form: null });
    inboxEntry(inbox, 'sub-2', { createdAt: '2026-12-11T09:00:00.000Z' });

    const results = await buildAll(inbox, options(root));
    assert.equal(results[0].submissionId, 'sub-1');
    assert.equal(results[0].error, 'invalid-request');
    assert.equal(results[1].error, null);
    assert.deepEqual(charactersOf(root, 'sfw'), ['Asoda by Zoe_Author']);
});

test('buildAll deletes a folder and hides the character after the delete is applied', async () => {
    const root = tempDir();
    const inbox = path.join(tempDir(), 'inbox');
    inboxEntry(inbox, 'sub-1', { createdAt: '2026-12-11T08:00:00.000Z' });
    const [created] = await buildAll(inbox, options(root));
    assert.equal(created.error, null);
    assert.deepEqual(charactersOf(root, 'sfw'), ['Asoda by Zoe_Author']);

    const second = path.join(tempDir(), 'inbox');
    inboxEntry(second, 'sub-2', { action: 'delete', characterId: created.characterId, form: null });
    const hidden = [];
    const results = await buildAll(second, options(root, {
        hide: async id => {
            // The folder is already gone when the character is hidden
            assert.deepEqual(charactersOf(root, 'sfw'), []);
            hidden.push(id);
        }
    }));
    assert.equal(results[0].error, null);
    assert.equal(results[0].action, 'delete');
    assert.equal(results[0].characterId, created.characterId);
    assert.deepEqual(hidden, [created.characterId]);
});

test('buildAll does not hide anything for a delete without a character id', async () => {
    const root = tempDir();
    const inbox = path.join(tempDir(), 'inbox');
    inboxEntry(inbox, 'sub-1', { action: 'delete', characterId: null, form: null });
    const hidden = [];
    const results = await buildAll(inbox, options(root, { hide: async id => hidden.push(id) }));
    assert.equal(results[0].error, 'not-found');
    assert.deepEqual(hidden, []);
});

test('finish marks an entry with an error as failed with that error', async () => {
    const db = fakeDb();
    const { failures, outcomes } = await finishResults(db, [
        { submissionId: 's1', characterId: null, action: 'create', error: 'invalid-share-file' }
    ], () => NOW);
    assert.deepEqual(failures, []);
    assert.deepEqual(outcomes.map(o => [o.status, o.concluded]), [['failed', true]]);
    assert.deepEqual(db.calls, [{
        method: 'PATCH',
        pathAndQuery: 'character_submissions?id=eq.s1',
        body: { status: 'failed', error: 'invalid-share-file', updated_at: NOW.toISOString() }
    }]);
});

test('finish marks a create whose row is missing as failed with the sync message', async () => {
    const db = fakeDb([]);
    await finishResults(db, [{ submissionId: 's1', characterId: 'c1', action: 'create', error: null }], () => NOW);
    const patch = db.calls.find(call => call.method === 'PATCH');
    assert.deepEqual(patch.body, {
        status: 'failed', error: 'sync rejected the folder (see the Action summary)', character_id: 'c1', updated_at: NOW.toISOString()
    });
});

test('finish marks create and update with a synced row as published', async () => {
    const db = fakeDb(['c1', 'c2']);
    await finishResults(db, [
        { submissionId: 's1', characterId: 'c1', action: 'create', error: null },
        { submissionId: 's2', characterId: 'c2', action: 'update', error: null }
    ], () => NOW);
    const patches = db.calls.filter(call => call.method === 'PATCH');
    assert.deepEqual(patches.map(p => p.pathAndQuery), ['character_submissions?id=eq.s1', 'character_submissions?id=eq.s2']);
    assert.deepEqual(patches[0].body, { status: 'published', error: null, character_id: 'c1', updated_at: NOW.toISOString() });
    assert.equal(patches[1].body.status, 'published');
});

test('finish marks a delete as published without looking at the characters table', async () => {
    const db = fakeDb([]);
    await finishResults(db, [{ submissionId: 's1', characterId: 'c1', action: 'delete', error: null }], () => NOW);
    assert.equal(db.calls.filter(call => call.method === 'GET').length, 0);
    assert.equal(db.calls[0].body.status, 'published');
});

test('finish keeps going after a row fails to update and reports it', async () => {
    const db = fakeDb(['c2']);
    const request = db.request;
    db.request = async (method, pathAndQuery, options) => {
        if (method === 'PATCH' && pathAndQuery.endsWith('s1')) throw new Error('boom');
        return request(method, pathAndQuery, options);
    };
    const { failures, outcomes } = await finishResults(db, [
        { submissionId: 's1', characterId: null, action: 'create', error: 'build-failed' },
        { submissionId: 's2', characterId: 'c2', action: 'update', error: null }
    ], () => NOW);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /s1/);
    // The row that could not be updated is not concluded, so the cleanup keeps its entry
    assert.deepEqual(outcomes.map(o => [o.submissionId, o.concluded]), [['s1', false], ['s2', true]]);
    assert.ok(db.calls.some(call => call.pathAndQuery === 'character_submissions?id=eq.s2'));
});

test('buildAll is idempotent: a second run over the same inbox builds nothing new', async () => {
    const root = tempDir();
    const inbox = path.join(tempDir(), 'inbox');
    inboxEntry(inbox, 'sub-1', { createdAt: '2026-12-11T08:00:00.000Z' });
    const [first] = await buildAll(inbox, options(root));
    const before = fs.readdirSync(path.join(root, 'ai-character-chat', 'characters', 'sfw'), { recursive: true }).sort();

    const [again] = await buildAll(inbox, options(root));
    assert.equal(again.error, null);
    assert.equal(again.characterId, first.characterId);
    assert.deepEqual(fs.readdirSync(path.join(root, 'ai-character-chat', 'characters', 'sfw'), { recursive: true }).sort(), before);
});

test('finish with syncFailed leaves a create or update without a row queued and not concluded', async () => {
    const db = fakeDb(['c2']);
    const { failures, outcomes } = await finishResults(db, [
        { submissionId: 's1', characterId: 'c1', action: 'create', error: null },
        { submissionId: 's2', characterId: 'c2', action: 'update', error: null },
        { submissionId: 's3', characterId: null, action: 'create', error: 'missing-avatar' },
        { submissionId: 's4', characterId: 'c4', action: 'delete', error: null }
    ], () => NOW, { syncFailed: true });
    assert.deepEqual(failures, []);
    assert.deepEqual(outcomes.map(o => [o.submissionId, o.status, o.concluded]),
        [['s1', 'pending', false], ['s2', 'published', true], ['s3', 'failed', true], ['s4', 'published', true]]);
    // s1 is not patched at all
    assert.deepEqual(db.calls.filter(call => call.method === 'PATCH').map(call => call.pathAndQuery),
        ['character_submissions?id=eq.s2', 'character_submissions?id=eq.s3', 'character_submissions?id=eq.s4']);
});

test('buildAll records folder, name, author and visibility for the summary', async () => {
    const root = tempDir();
    const inbox = path.join(tempDir(), 'inbox');
    inboxEntry(inbox, 'sub-1', { createdAt: '2026-12-11T08:00:00.000Z' });
    inboxEntry(inbox, 'sub-2', {
        createdAt: '2026-12-11T09:00:00.000Z', shareFileId: 'c'.repeat(32),
        form: { description: 'Hidden.', rating: 'sfw', tags: {}, visibility: 'private' }
    }, otherShare('A private Asoda.'));
    inboxEntry(inbox, 'sub-3', { createdAt: '2026-12-11T10:00:00.000Z', form: null });

    const [shown, hidden, failed] = await buildAll(inbox, options(root));
    assert.deepEqual([shown.folder, shown.name, shown.author, shown.private],
        ['ai-character-chat/characters/sfw/Asoda by Zoe_Author', 'Asoda', 'Zoe Author', false]);
    assert.equal(hidden.private, true);
    assert.deepEqual([failed.folder, failed.name, failed.author, failed.private], [null, null, null, true]);

    // A delete reads the manifest before the folder goes
    const second = path.join(tempDir(), 'inbox');
    inboxEntry(second, 'sub-4', { action: 'delete', characterId: shown.characterId, form: null });
    const [deleted] = await buildAll(second, options(root));
    assert.deepEqual([deleted.folder, deleted.name, deleted.private], [shown.folder, 'Asoda', false]);
});

test('formatSummary names public characters only and never the account', () => {
    const tree = 'https://github.com/owner/repo/tree/main';
    const summary = formatSummary([
        { submissionId: '11111111-aaaa', action: 'create', error: null, folder: 'ai-character-chat/characters/sfw/Asoda by Zoe_Author',
            name: 'Asoda | *bold*', author: 'Zoe Author', private: false, status: 'published', userId: USER },
        { submissionId: '22222222-bbbb', action: 'update', error: null, folder: 'ai-character-chat/characters/nsfw/Secret by Zoe',
            name: 'Secret', author: 'Zoe Author', private: true, status: 'published' },
        { submissionId: '33333333-cccc', action: 'create', error: 'invalid-request', folder: null, name: null, author: null, private: true, status: 'failed' },
        { submissionId: '44444444-dddd', action: 'delete', error: null, folder: 'ai-character-chat/characters/sfw/Gone by Zoe',
            name: 'Gone', author: 'Zoe Author', private: false }
    ], tree);
    assert.match(summary, /4 entries: 2 published, 1 failed, 1 built \(not marked\)\./);
    assert.ok(summary.includes(`[Asoda \\| \\*bold\\*](${tree}/ai-character-chat/characters/sfw/Asoda%20by%20Zoe_Author)`));
    assert.ok(summary.includes('| update | 🔒 private character | — | published | `22222222` |'));
    assert.ok(summary.includes('| create | — | — | failed (`invalid-request`) | `33333333` |'));
    // A deleted folder is not linked
    assert.ok(summary.includes('| delete | Gone | Zoe Author | built (not marked) | `44444444` |'));
    assert.ok(!summary.includes('Secret'));
    assert.ok(!summary.includes(USER));
    assert.match(formatSummary([]), /No entry was processed\./);
});
