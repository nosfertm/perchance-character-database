import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { SIMILAR_THRESHOLD, buildEntry, findCopy, folderBaseName } from '../panel-build.mjs';
import { readFolders } from '../sync-characters.mjs';

const fixture = fs.readFileSync(new URL('./fixtures/share-small.gz', import.meta.url));
const categories = JSON.parse(fs.readFileSync(new URL('../../../categories.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-11T12:00:00.000Z');
const USER = '8b0e7f0e-1d3c-4a52-9a54-4f3f3d6f2a11';
const AVATAR = Buffer.from('RIFF....WEBPfake-avatar');
const IMAGE_TEXT = 'A'.repeat(200);

// What "user.uploads.dev" serves per file id: every inbox entry's share file, so a plain entry matches its link
const served = new Map();
const fetchShare = async id => served.get(id) ?? null;

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'panel-build-'));
const dataUrl = n => `data:image/png;base64,${Buffer.from(`image-${n}-${IMAGE_TEXT}`).toString('base64')}`;
const shareUrl = id => `https://perchance.org/ai-character-chat?data=Asoda~${id}.gz`;

// Fake uploader: one distinct url per distinct image, and a call counter
function fakeUpload() {
    const seen = new Map();
    const upload = async buffer => {
        upload.calls++;
        const key = buffer.toString('base64');
        if (!seen.has(key)) seen.set(key, `https://iili.io/img${seen.size}.png`);
        return seen.get(key);
    };
    upload.calls = 0;
    return upload;
}

function shareFile(edit) {
    const data = JSON.parse(zlib.gunzipSync(fixture).toString('utf8'));
    if (edit) edit(data);
    return zlib.gzipSync(JSON.stringify(data));
}

/** Writes an inbox entry and returns its directory. */
function inboxEntry(overrides = {}, { share = fixture, avatar = AVATAR } = {}) {
    const dir = path.join(tempDir(), 'inbox', 'sub-1');
    fs.mkdirSync(dir, { recursive: true });
    const id = overrides.shareFileId === undefined ? 'a'.repeat(32) : overrides.shareFileId;
    const request = {
        submissionId: 'sub-1',
        action: 'create',
        userId: USER,
        author: 'Zoë Author',
        characterId: null,
        shareUrl: id ? shareUrl(id) : null,
        shareFileId: id,
        form: { description: 'A caring character.', rating: 'sfw', tags: { Species: ['Cat'], Personality: ['Kind', 'Quiet'], Bogus: ['x'] }, aiSuggested: false },
        imageNsfw: false,
        createdAt: NOW.toISOString(),
        ...overrides
    };
    fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify(request));
    if (share) fs.writeFileSync(path.join(dir, 'share.gz'), share);
    if (share && id) served.set(id, share);
    if (avatar) fs.writeFileSync(path.join(dir, 'avatar.webp'), avatar);
    return dir;
}

const options = (root, extra = {}) => ({ root, now: () => NOW, upload: fakeUpload(), categories, fetchShare, ...extra });

/** Applies a result the way the Action will: removes first, then writes. */
function apply(root, result) {
    for (const rel of result.removes) fs.rmSync(path.join(root, rel), { recursive: true, force: true });
    for (const [rel, content] of result.writes) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content);
    }
}

const json = (result, file) => JSON.parse(result.writes.get(`${result.folder}/${file}`));
const listFiles = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => path.relative(dir, path.join(e.parentPath, e.name)).replaceAll('\\', '/')).sort();

/** Creates a panel folder in a fresh root and returns { root, created }. */
async function existingFolder(extra = {}, entryOptions = {}) {
    const root = tempDir();
    const created = await buildEntry(inboxEntry(extra, entryOptions), options(root));
    assert.equal(created.error, null);
    apply(root, created);
    return { root, created };
}

const updateRequest = (created, overrides = {}) => ({
    action: 'update',
    submissionId: 'sub-2',
    characterId: created.characterId,
    shareUrl: null,
    shareFileId: null,
    ...overrides
});

test('folderBaseName handles emoji-only and accented names', () => {
    assert.equal(folderBaseName('✨✨', 'Zoë'), 'unnamed by Zoe');
    assert.equal(folderBaseName("L'yra the Elder", 'Lex'), 'Lyra_the_Elder by Lex');
    assert.equal(folderBaseName('', ''), 'unnamed by unnamed');
    assert.equal(folderBaseName('x'.repeat(200), 'y').length, 100);
});

test('folderBaseName cuts by code points and never leaves a dangling separator', () => {
    // 99-char name: the whole "<name> by <author>" fits in 100 code points
    const long = folderBaseName('n'.repeat(99), 'y');
    assert.equal(long, `${'n'.repeat(95)} by y`);
    assert.equal(Array.from(long).length, 100);
    // Cut right after an underscore: the underscore goes too
    assert.equal(folderBaseName(`${'a'.repeat(94)}_${'b'.repeat(10)}`, 'y'), `${'a'.repeat(94)} by y`);
    // Astral letter at the boundary stays whole or goes whole
    const astral = folderBaseName(`${'a'.repeat(94)}𐐀𐐀b`, 'y');
    assert.equal(astral, `${'a'.repeat(94)}𐐀 by y`);
    assert.ok(!/[�-�](?![�-�])|(?<![�-�])[�-�]/.test(astral));
    assert.ok(Array.from(astral).length <= 100);
    // An author that alone is too long is cut, and the name keeps room
    const huge = folderBaseName('Name', 'z'.repeat(300));
    assert.equal(Array.from(huge).length, 100);
    assert.ok(huge.startsWith('N by z') || huge.startsWith('Name by z'));
    // Nothing left of a part -> unnamed
    assert.equal(folderBaseName('___', 'y'), 'unnamed by y');
});

test('create writes a PANEL manifest that passes the sync validation', async () => {
    const root = tempDir();
    const result = await buildEntry(inboxEntry(), options(root));
    assert.equal(result.error, null);
    assert.equal(result.action, 'create');
    assert.equal(result.submissionId, 'sub-1');
    assert.equal(result.folder, 'ai-character-chat/characters/sfw/Asoda by Zoe_Author');
    assert.equal(result.hide, null);
    assert.deepEqual(result.removes, []);

    const manifest = json(result, 'manifest.json');
    assert.equal(manifest.source, 'PANEL');
    assert.equal(manifest.authorId, USER);
    assert.equal(manifest.author, 'Zoë Author');
    assert.equal(manifest.uuid, result.characterId);
    assert.equal(manifest.description, 'A caring character.');
    assert.equal(manifest.shareUrl, shareUrl('a'.repeat(32)));
    assert.deepEqual(manifest.categories, { Rating: 'sfw', Species: ['Cat'], Personality: ['Kind', 'Quiet'] });
    assert.equal(manifest.imageUrl, 'https://user.uploads.dev/file/bdde8d88d5ae4b1a32029ff517fc8432.jpg');
    assert.equal(manifest.downloadPath, `${result.folder}/character_Asoda by Zoe_Author.gz`);

    assert.ok(result.writes.has(`${result.folder}/${'a'.repeat(32)}.gz`));
    assert.ok(result.writes.has(`${result.folder}/src/roleInstruction.txt`));
    assert.deepEqual(result.writes.get(`${result.folder}/avatar.webp`), AVATAR);
    assert.ok(!result.writes.has(`${result.folder}/aiAnalysis.json`));

    const changelog = json(result, 'changelog.json');
    assert.equal(changelog.currentVersion, '1.0.0');
    assert.deepEqual(changelog.history, [{ version: '1.0.0', date: NOW.toISOString(), type: 'initial', changes: ['Published via the author panel'] }]);
    assert.equal(json(result, 'metadata.json').fileId, `${'a'.repeat(32)}.gz`);

    apply(root, result);
    const found = readFolders(root);
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].errors, []);
    assert.equal(found[0].desired.author_id, USER);
});

test('create keeps aiAnalysis.json only when the tags were AI suggested', async () => {
    const dir = inboxEntry({ form: { description: 'd', rating: 'sfw', tags: {}, aiSuggested: true } });
    const result = await buildEntry(dir, options(tempDir()));
    assert.equal(result.error, null);
    assert.ok(result.writes.has(`${result.folder}/aiAnalysis.json`));
});

test('a taken folder name gets a numeric suffix', async () => {
    const { root, created } = await existingFolder();
    const share = shareFile(data => { data.addCharacter.roleInstruction = 'Another Asoda altogether, with a role instruction of her own.'; });
    const second = await buildEntry(inboxEntry({ submissionId: 'sub-2', shareFileId: 'b'.repeat(32), shareUrl: shareUrl('b'.repeat(32)) }, { share }), options(root));
    assert.equal(second.folder, `${created.folder}_2`);
    assert.notEqual(second.characterId, created.characterId);
});

test('a folder name taken in another case also gets a numeric suffix', async () => {
    const root = tempDir();
    const other = path.join(root, 'ai-character-chat/characters/sfw/ASODA BY ZOE_AUTHOR');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'note.txt'), 'taken');
    const result = await buildEntry(inboxEntry(), options(root));
    assert.equal(result.folder, 'ai-character-chat/characters/sfw/Asoda by Zoe_Author_2');
});

test('imageNsfw forces the nsfw folder', async () => {
    const result = await buildEntry(inboxEntry({ imageNsfw: true }), options(tempDir()));
    assert.equal(result.folder, 'ai-character-chat/characters/nsfw/Asoda by Zoe_Author');
    assert.equal(json(result, 'manifest.json').categories.Rating, 'nsfw');
    const fromForm = await buildEntry(inboxEntry({ form: { description: 'd', rating: 'nsfw', tags: {}, aiSuggested: false } }), options(tempDir()));
    assert.ok(fromForm.folder.includes('/nsfw/'));
});

test('no data:image survives in any written file', async () => {
    const share = shareFile(data => {
        data.addCharacter.avatar.url = dataUrl(0);
        data.addCharacter.reminderMessage = `look ${dataUrl(1)} and again ${dataUrl(1)}`;
        data.addCharacter.userCharacter = { name: 'u', avatar: { url: dataUrl(2) } };
        data.quickAdd = { metaImage: dataUrl(3) };
    });
    const upload = fakeUpload();
    const result = await buildEntry(inboxEntry({}, { share }), options(tempDir(), { upload }));
    assert.equal(result.error, null);
    assert.equal(upload.calls, 4);
    for (const [file, content] of result.writes) {
        if (file.endsWith('.webp')) continue;
        const text = file.endsWith('.gz') ? zlib.gunzipSync(content).toString('utf8') : String(content);
        assert.ok(!text.includes('data:image/'), `${file} holds a data:image`);
    }
    // The embedded avatar is re-hosted and its url goes in the manifest
    const stored = JSON.parse(zlib.gunzipSync(result.writes.get(`${result.folder}/${'a'.repeat(32)}.gz`)).toString('utf8'));
    assert.match(stored.addCharacter.avatar.url, /^https:\/\/iili\.io\/img\d\.png$/);
    assert.equal(json(result, 'manifest.json').imageUrl, stored.addCharacter.avatar.url);
    assert.equal(stored.quickAdd.metaImage, 'https://iili.io/img3.png');
});

test('more than 20 embedded images fails the entry', async () => {
    const share = shareFile(data => {
        data.addCharacter.customData = Array.from({ length: 21 }, (_, n) => dataUrl(n));
    });
    const upload = fakeUpload();
    const result = await buildEntry(inboxEntry({}, { share }), options(tempDir(), { upload }));
    assert.equal(result.error, 'too-many-images');
    assert.equal(upload.calls, 0);
    assert.equal(result.writes.size, 0);
    assert.deepEqual(result.removes, []);
    assert.equal(result.hide, null);

    // Exactly 20 is fine
    const ok = shareFile(data => { data.addCharacter.customData = Array.from({ length: 20 }, (_, n) => dataUrl(n)); });
    assert.equal((await buildEntry(inboxEntry({}, { share: ok }), options(tempDir()))).error, null);
});

test('a failed image upload fails the entry', async () => {
    const share = shareFile(data => { data.addCharacter.avatar.url = dataUrl(0); });
    const result = await buildEntry(inboxEntry({}, { share }), options(tempDir(), { upload: async () => null }));
    assert.equal(result.error, 'image-upload-failed');
    assert.equal(result.writes.size, 0);
});

test('an unreadable share file fails the entry', async () => {
    const garbage = await buildEntry(inboxEntry({}, { share: Buffer.from('not gzip') }), options(tempDir()));
    assert.equal(garbage.error, 'invalid-share-file');
    const noRole = await buildEntry(inboxEntry({}, { share: zlib.gzipSync(JSON.stringify({ addCharacter: { name: 'x' } })) }), options(tempDir()));
    assert.equal(noRole.error, 'invalid-share-file');
});

test('metadata-only update keeps src/ and the uuid, bumps changelog', async () => {
    const { root, created } = await existingFolder();
    const dir = inboxEntry(updateRequest(created, {
        form: { description: 'New description.', rating: 'sfw', tags: { Species: ['Fox'] }, aiSuggested: false }
    }), { share: null, avatar: null });
    const result = await buildEntry(dir, options(root, { now: () => new Date('2026-12-12T08:00:00.000Z') }));

    assert.equal(result.error, null);
    assert.equal(result.action, 'update');
    assert.equal(result.characterId, created.characterId);
    assert.equal(result.folder, created.folder);
    assert.deepEqual(result.removes, []);
    assert.deepEqual([...result.writes.keys()].sort(), [`${created.folder}/changelog.json`, `${created.folder}/manifest.json`]);

    const manifest = json(result, 'manifest.json');
    assert.equal(manifest.uuid, created.characterId);
    assert.equal(manifest.description, 'New description.');
    assert.deepEqual(manifest.categories, { Rating: 'sfw', Species: ['Fox'] });
    assert.equal(manifest.source, 'PANEL');
    assert.equal(manifest.downloadPath, json(created, 'manifest.json').downloadPath);

    const changelog = json(result, 'changelog.json');
    assert.equal(changelog.currentVersion, '1.1.0');
    assert.equal(changelog.created, json(created, 'changelog.json').created);
    assert.equal(changelog.lastUpdated, '2026-12-12T08:00:00.000Z');
    assert.equal(changelog.history.length, 2);
    assert.deepEqual(changelog.history.at(-1), { version: '1.1.0', date: '2026-12-12T08:00:00.000Z', type: 'update', changes: ['Updated via the author panel'] });

    apply(root, result);
    assert.deepEqual(readFolders(root).map(f => f.errors), [[]]);
});

test('a new avatar alone rewrites avatar.webp only', async () => {
    const { root, created } = await existingFolder();
    const fresh = Buffer.from('RIFF....WEBPnew-avatar');
    const dir = inboxEntry(updateRequest(created, {
        form: { description: 'd', rating: 'sfw', tags: {}, aiSuggested: false }
    }), { share: null, avatar: fresh });
    const result = await buildEntry(dir, options(root));
    assert.deepEqual(result.writes.get(`${created.folder}/avatar.webp`), fresh);
    assert.deepEqual(result.removes, []);
});

test('update with a new share file rebuilds the folder and drops the old files', async () => {
    const { root, created } = await existingFolder();
    const share = shareFile(data => { data.addCharacter.roleInstruction = 'A completely different role.'; delete data.addCharacter.reminderMessage; });
    const id = 'c'.repeat(32);
    const dir = inboxEntry(updateRequest(created, {
        shareUrl: shareUrl(id), shareFileId: id,
        form: { description: 'Rebuilt.', rating: 'sfw', tags: {}, aiSuggested: false }
    }), { share, avatar: null });
    const before = listFiles(path.join(root, created.folder));
    const result = await buildEntry(dir, options(root));

    assert.equal(result.error, null);
    assert.equal(result.folder, created.folder);
    const manifest = json(result, 'manifest.json');
    assert.equal(manifest.uuid, created.characterId);
    assert.equal(manifest.shareUrl, shareUrl(id));
    assert.equal(json(result, 'changelog.json').created, json(created, 'changelog.json').created);
    assert.equal(json(result, 'changelog.json').currentVersion, '1.1.0');
    assert.ok(!result.writes.has(`${created.folder}/avatar.webp`));

    // The old share file goes, the avatar stays
    assert.ok(result.removes.includes(`${created.folder}/${'a'.repeat(32)}.gz`));
    assert.ok(!result.removes.includes(`${created.folder}/avatar.webp`));
    assert.ok(!result.removes.some(rel => result.writes.has(rel)));

    apply(root, result);
    const after = listFiles(path.join(root, created.folder));
    assert.ok(before.includes(`${'a'.repeat(32)}.gz`) && !after.includes(`${'a'.repeat(32)}.gz`));
    assert.ok(after.includes(`${id}.gz`) && after.includes('avatar.webp'));
    assert.ok(!after.includes('src/reminderMessage.txt'));
    assert.equal(fs.readFileSync(path.join(root, created.folder, 'src/roleInstruction.txt'), 'utf8'), 'A completely different role.');
    assert.deepEqual(readFolders(root).map(f => f.errors), [[]]);
});

test('rating change moves the folder', async () => {
    const { root, created } = await existingFolder();
    const dir = inboxEntry(updateRequest(created, {
        form: { description: 'Now spicy.', rating: 'nsfw', tags: { Species: ['Cat'] }, aiSuggested: false }
    }), { share: null, avatar: null });
    const result = await buildEntry(dir, options(root));

    assert.equal(result.error, null);
    assert.equal(result.folder, 'ai-character-chat/characters/nsfw/Asoda by Zoe_Author');
    assert.deepEqual(result.removes, [created.folder]);
    assert.deepEqual(result.writes.get(`${result.folder}/avatar.webp`), AVATAR);
    assert.ok(result.writes.has(`${result.folder}/src/roleInstruction.txt`));
    const manifest = json(result, 'manifest.json');
    assert.equal(manifest.downloadPath, `${result.folder}/character_Asoda by Zoe_Author.gz`);
    assert.equal(manifest.categories.Rating, 'nsfw');
    assert.equal(manifest.uuid, created.characterId);

    apply(root, result);
    const folders = readFolders(root);
    assert.equal(folders.length, 1);
    assert.deepEqual(folders[0].errors, []);
    assert.equal(folders[0].rating, 'nsfw');
});

test('update of an unknown character fails with not-found', async () => {
    const root = tempDir();
    const dir = inboxEntry({ action: 'update', characterId: '11111111-1111-4111-8111-111111111111', shareUrl: null, shareFileId: null }, { share: null, avatar: null });
    assert.equal((await buildEntry(dir, options(root))).error, 'not-found');
});

test('delete removes the folder and hides the uuid', async () => {
    const { root, created } = await existingFolder();
    const dir = inboxEntry({ action: 'delete', characterId: created.characterId, shareUrl: null, shareFileId: null, form: undefined }, { share: null, avatar: null });
    const result = await buildEntry(dir, options(root));
    assert.equal(result.error, null);
    assert.equal(result.action, 'delete');
    assert.deepEqual(result.removes, [created.folder]);
    assert.equal(result.hide, created.characterId);
    assert.equal(result.writes.size, 0);
    assert.equal(result.folder, created.folder);

    const missing = await buildEntry(inboxEntry({ action: 'delete', characterId: '11111111-1111-4111-8111-111111111111', shareUrl: null, shareFileId: null }, { share: null, avatar: null }), options(root));
    // A folder that is already gone (a retried delete) succeeds and hides the character again
    assert.equal(missing.error, null);
    assert.equal(missing.hide, '11111111-1111-4111-8111-111111111111');
    assert.deepEqual(missing.removes, []);
    assert.equal(missing.writes.size, 0);
    assert.equal(missing.folder, null);
});

test('a create rebuilt after its folder exists writes nothing and returns the same uuid', async () => {
    const { root, created } = await existingFolder();
    assert.equal(json(created, 'manifest.json').panelSubmissionId, 'sub-1');
    const again = await buildEntry(inboxEntry(), options(root));
    assert.equal(again.error, null);
    assert.equal(again.action, 'create');
    assert.equal(again.characterId, created.characterId);
    assert.equal(again.folder, created.folder);
    assert.equal(again.writes.size, 0);
    assert.deepEqual(again.removes, []);
    assert.equal(again.hide, null);
    // A different submission with the same share file is a copy of the published character
    const other = await buildEntry(inboxEntry({ submissionId: 'sub-9' }), options(root));
    assert.equal(other.error, 'duplicate-content');
});

test('an update keeps manifest.panelSubmissionId, with or without a new share file', async () => {
    const { root, created } = await existingFolder();
    const meta = await buildEntry(inboxEntry(updateRequest(created, { form: { description: 'New', rating: 'sfw', tags: {}, aiSuggested: false } }), { share: null, avatar: null }), options(root));
    assert.equal(json(meta, 'manifest.json').panelSubmissionId, 'sub-1');
    const rebuilt = await buildEntry(inboxEntry(updateRequest(created, { form: { description: 'New', rating: 'sfw', tags: {}, aiSuggested: false } }), { avatar: null }), options(root));
    assert.equal(rebuilt.error, null);
    assert.equal(json(rebuilt, 'manifest.json').panelSubmissionId, 'sub-1');
});

test('buildEntry never writes to the repo root', async () => {
    const { root, created } = await existingFolder();
    const snapshot = listFiles(root);
    await buildEntry(inboxEntry(updateRequest(created, { form: { description: 'x', rating: 'nsfw', tags: {}, aiSuggested: false } }), { share: null, avatar: null }), options(root));
    await buildEntry(inboxEntry({ action: 'delete', characterId: created.characterId }, { share: null, avatar: null }), options(root));
    assert.deepEqual(listFiles(root), snapshot);
});

test('a metadata-only update cannot smuggle a data:image through the form', async () => {
    const { root, created } = await existingFolder();
    const image = `data:image/png;base64,${'A'.repeat(200)}`;
    const dir = inboxEntry(updateRequest(created, {
        form: { description: `look ${image}`, rating: 'sfw', tags: {}, aiSuggested: false }
    }), { share: null, avatar: null });
    const result = await buildEntry(dir, options(root));
    assert.equal(result.error, 'data-image-left');
    assert.equal(result.writes.size, 0);
    assert.deepEqual(result.removes, []);
    assert.equal(result.hide, null);

    const viaTag = inboxEntry(updateRequest(created, {
        form: { description: 'd', rating: 'sfw', tags: { Species: [image] }, aiSuggested: false }
    }), { share: null, avatar: null });
    // A tag that is not in the catalog never gets that far: it is dropped
    const dropped = await buildEntry(viaTag, options(root));
    assert.equal(dropped.error, null);
    assert.ok(![...dropped.writes.values()].some(content => /data:image/.test(String(content))));
});

test('a share file id that is not 32 hex digits is rejected', async () => {
    for (const bad of ['../../x', 'A'.repeat(32), 'a'.repeat(31)]) {
        const result = await buildEntry(inboxEntry({ shareFileId: bad }), options(tempDir()));
        assert.equal(result.error, 'invalid-request');
        assert.equal(result.writes.size, 0);
    }
});

test('a suffixed folder name on a metadata-only move keeps downloadPath valid', async () => {
    const { root, created } = await existingFolder();
    // The same name is already taken under the other rating (a folder that was not made by the panel)
    const taken = path.join(root, 'ai-character-chat/characters/nsfw/Asoda by Zoe_Author');
    fs.mkdirSync(taken, { recursive: true });
    fs.writeFileSync(path.join(taken, 'note.txt'), 'taken');

    const dir = inboxEntry(updateRequest(created, {
        form: { description: 'Moving.', rating: 'nsfw', tags: {}, aiSuggested: false }
    }), { share: null, avatar: null });
    const result = await buildEntry(dir, options(root));
    assert.equal(result.error, null);
    assert.equal(result.folder, 'ai-character-chat/characters/nsfw/Asoda by Zoe_Author_2');
    const manifest = json(result, 'manifest.json');
    assert.equal(manifest.downloadPath, `${result.folder}/character_Asoda by Zoe_Author_2.gz`);
    assert.ok(result.writes.has(manifest.downloadPath));
    assert.ok(![...result.writes.keys()].includes(`${result.folder}/character_Asoda by Zoe_Author.gz`));

    apply(root, result);
    const folders = readFolders(root);
    const moved = folders.find(f => f.manifest?.uuid === created.characterId);
    assert.equal(moved.folder, result.folder);
    assert.deepEqual(moved.errors, []);
});

test('create requires the uploaded file to be the one behind the share link', async () => {
    const id = 'c'.repeat(32);
    const ok = await buildEntry(inboxEntry({ shareFileId: id }), options(tempDir()));
    assert.equal(ok.error, null);

    const other = shareFile(data => { data.addCharacter.name = 'Someone else'; });
    const mismatch = await buildEntry(inboxEntry({ shareFileId: id }), options(tempDir(), { fetchShare: async () => other }));
    assert.equal(mismatch.error, 'share-link-mismatch');
    assert.equal(mismatch.writes.size, 0);

    const unavailable = await buildEntry(inboxEntry({ shareFileId: id }), options(tempDir(), { fetchShare: async () => null }));
    assert.equal(unavailable.error, 'share-file-unavailable');
});

test('update with a new share file is checked against its link; a retried create is not fetched again', async () => {
    const { root, created } = await existingFolder();
    const other = shareFile(data => { data.addCharacter.name = 'Another'; });
    const dir = inboxEntry(updateRequest(created, { shareUrl: shareUrl('d'.repeat(32)), shareFileId: 'd'.repeat(32) }), { avatar: null });
    const mismatch = await buildEntry(dir, options(root, { fetchShare: async () => other }));
    assert.equal(mismatch.error, 'share-link-mismatch');

    // The same create again finds its folder first and never reaches the download
    const again = await buildEntry(inboxEntry(), options(root, { fetchShare: async () => { throw new Error('fetched'); } }));
    assert.equal(again.error, null);
    assert.equal(again.characterId, created.characterId);
});

test('tags the catalog does not list are dropped and the canonical spelling is applied', async () => {
    const form = { description: 'd', rating: 'sfw', tags: { Species: ['cat', 'Totally Invented'], Personality: [' KIND '], Bogus: ['x'] }, aiSuggested: false };
    const result = await buildEntry(inboxEntry({ form }), options(tempDir()));
    assert.equal(result.error, null);
    assert.deepEqual(json(result, 'manifest.json').categories, { Rating: 'sfw', Species: ['Cat'], Personality: ['Kind'] });
});

test('an nsfw tag is dropped on an sfw character and kept on an nsfw one', async () => {
    const nsfwTag = categories.find(c => c.name === 'Species').tags.nsfw[0];
    const tags = { Species: ['Cat', nsfwTag] };
    const sfw = await buildEntry(inboxEntry({ form: { description: 'd', rating: 'sfw', tags, aiSuggested: false } }), options(tempDir()));
    assert.deepEqual(json(sfw, 'manifest.json').categories.Species, ['Cat']);
    const nsfw = await buildEntry(inboxEntry({ form: { description: 'd', rating: 'nsfw', tags, aiSuggested: false } }), options(tempDir()));
    assert.deepEqual(json(nsfw, 'manifest.json').categories.Species, ['Cat', nsfwTag]);
});

test('an nsfw_only category is dropped on an sfw character', async () => {
    const only = categories.find(c => c.nsfw_only);
    const tag = only.tags.general[0];
    const tags = { Species: ['Cat'], [only.name]: [tag] };
    const sfw = await buildEntry(inboxEntry({ form: { description: 'd', rating: 'sfw', tags, aiSuggested: false } }), options(tempDir()));
    assert.ok(!(only.name in json(sfw, 'manifest.json').categories));
    const nsfw = await buildEntry(inboxEntry({ form: { description: 'd', rating: 'nsfw', tags, aiSuggested: false } }), options(tempDir()));
    assert.deepEqual(json(nsfw, 'manifest.json').categories[only.name], [tag]);
});

test('an update keeps the creator, even when another author id sends it', async () => {
    const { root, created } = await existingFolder();
    const before = json(created, 'manifest.json');
    const other = '99999999-9999-4999-8999-999999999999';
    const meta = await buildEntry(inboxEntry(updateRequest(created, { userId: other, author: 'An Admin', form: { description: 'x', rating: 'sfw', tags: {}, aiSuggested: false } }), { share: null, avatar: null }), options(root));
    assert.equal(json(meta, 'manifest.json').authorId, before.authorId);
    assert.equal(json(meta, 'manifest.json').author, before.author);
    const id = 'd'.repeat(32);
    const rebuilt = await buildEntry(inboxEntry(updateRequest(created, { userId: other, author: 'An Admin', shareUrl: shareUrl(id), shareFileId: id, form: { description: 'x', rating: 'sfw', tags: {}, aiSuggested: false } }), { avatar: null }), options(root));
    assert.equal(rebuilt.error, null);
    assert.equal(rebuilt.folder, created.folder);
    assert.equal(json(rebuilt, 'manifest.json').authorId, before.authorId);
    assert.equal(json(rebuilt, 'manifest.json').author, before.author);
});

test('an update of a folder the panel did not publish is refused', async () => {
    const { root, created } = await existingFolder();
    const file = path.join(root, created.folder, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.source = 'SCRAPER';
    fs.writeFileSync(file, JSON.stringify(manifest));
    const result = await buildEntry(inboxEntry(updateRequest(created, { form: { description: 'x', rating: 'sfw', tags: {}, aiSuggested: false } }), { share: null, avatar: null }), options(root));
    assert.equal(result.error, 'not-panel-character');
    assert.equal(result.writes.size, 0);
});

test('visibility goes in the manifest and reaches the sync as is_private', async () => {
    const { root, created } = await existingFolder({
        form: { description: 'd', rating: 'sfw', visibility: 'private', tags: {}, aiSuggested: false }
    });
    assert.equal(json(created, 'manifest.json').visibility, 'private');
    assert.equal(readFolders(root)[0].desired.is_private, true);

    // A metadata-only update makes it public again
    const dir = inboxEntry(updateRequest(created, {
        form: { description: 'd', rating: 'sfw', visibility: 'public', tags: {}, aiSuggested: false }
    }), { share: null, avatar: null });
    const result = await buildEntry(dir, options(root));
    assert.equal(result.error, null);
    assert.equal(json(result, 'manifest.json').visibility, 'public');
    apply(root, result);
    assert.equal(readFolders(root)[0].desired.is_private, false);
});

test('visibility defaults to public', async () => {
    const result = await buildEntry(inboxEntry(), options(tempDir()));
    assert.equal(json(result, 'manifest.json').visibility, 'public');
});

/* --------------------------------- Copies --------------------------------- */

const ROLE = Array.from({ length: 60 }, (_, i) => `sentence ${i} about the character and her world`).join('. ');
// The same text with one word changed in every 30th sentence: well over the threshold
const NEAR = ROLE.split('. ').map((line, i) => (i % 30 === 0 ? line.replace('world', 'town') : line)).join('. ');
const withRole = text => shareFile(data => { data.addCharacter.roleInstruction = text; });

test('a re-shared copy of a published character is refused, whatever the case and spacing', async () => {
    const { root } = await existingFolder({}, { share: withRole(ROLE) });
    const copy = withRole(`  ${ROLE.toUpperCase().replaceAll(' ', '   ')} `);
    const result = await buildEntry(inboxEntry({ submissionId: 'sub-2', shareFileId: 'b'.repeat(32), shareUrl: shareUrl('b'.repeat(32)) }, { share: copy }), options(root));
    assert.equal(result.error, 'duplicate-content');
    assert.equal(result.writes.size, 0);
});

test("a near copy of another author's character is refused", async () => {
    const { root } = await existingFolder({ userId: '11111111-1111-4111-8111-111111111111' }, { share: withRole(ROLE) });
    const result = await buildEntry(inboxEntry({ submissionId: 'sub-2', shareFileId: 'b'.repeat(32), shareUrl: shareUrl('b'.repeat(32)) }, { share: withRole(NEAR) }), options(root));
    assert.equal(result.error, 'similar-content');
});

test('an author may publish a near copy of their own character', async () => {
    const { root } = await existingFolder({}, { share: withRole(ROLE) });
    const result = await buildEntry(inboxEntry({ submissionId: 'sub-2', shareFileId: 'b'.repeat(32), shareUrl: shareUrl('b'.repeat(32)) }, { share: withRole(NEAR) }), options(root));
    assert.equal(result.error, null);
});

test('an update is not compared with its own folder', async () => {
    const { root, created } = await existingFolder({}, { share: withRole(ROLE) });
    const dir = inboxEntry(updateRequest(created, {
        shareFileId: 'c'.repeat(32), shareUrl: shareUrl('c'.repeat(32)),
        form: { description: 'd', rating: 'sfw', tags: {}, aiSuggested: false }
    }), { share: withRole(NEAR), avatar: null });
    const result = await buildEntry(dir, options(root));
    assert.equal(result.error, null);
});

test('findCopy scores near copies and ignores unrelated text', async () => {
    const { root, created } = await existingFolder({}, { share: withRole(ROLE) });
    const near = findCopy(root, 'ai-character-chat/characters', NEAR);
    assert.equal(near.folder, created.folder);
    assert.equal(near.exact, false);
    assert.ok(near.score >= SIMILAR_THRESHOLD && near.score < 1);
    assert.equal(findCopy(root, 'ai-character-chat/characters', 'A completely different character with nothing in common.'), null);
    assert.equal(findCopy(root, 'ai-character-chat/characters', ROLE, { exclude: created.folder }), null);
});
