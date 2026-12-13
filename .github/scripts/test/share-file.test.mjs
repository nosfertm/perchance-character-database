import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import zlib from 'node:zlib';

import {
    CONTENT_FIELDS, NSFW_THRESHOLDS, avatarSource, bytesToBase64, isNsfw, readShareFile, shareFileId
} from '../../../docs/js/share-file.js';

const fixture = new URL('./fixtures/share-small.gz', import.meta.url);
const ID = 'd1249b70d5e4d44cf8e884ce440e7ff0';

test('share link and direct file link give the same id', () => {
    assert.equal(shareFileId('https://perchance.org/ai-character-chat?data=SPAMTON_G._SPAMTON~d1249b70d5e4d44cf8e884ce440e7ff0.gz'), ID);
    assert.equal(shareFileId(' https://perchance.org/ai-character-chat?data=X%7ED1249B70D5E4D44CF8E884CE440E7FF0.gz '), ID);
    assert.equal(shareFileId('https://user.uploads.dev/file/d1249b70d5e4d44cf8e884ce440e7ff0.gz'), ID);
    assert.equal(shareFileId('https://user-uploads.perchance.org/file/D1249B70D5E4D44CF8E884CE440E7FF0.gz'), ID);
    assert.equal(shareFileId('https://example.com/whatever'), null);
    assert.equal(shareFileId(''), null);
    assert.equal(shareFileId(undefined), null);
});

test('readShareFile reads the fixture', async () => {
    const { data, character } = await readShareFile(fs.readFileSync(fixture));
    assert.equal(character.name, 'Asoda');
    assert.equal(data.addCharacter, character);
});

test('readShareFile accepts an ArrayBuffer', async () => {
    const bytes = fs.readFileSync(fixture);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    assert.equal((await readShareFile(buffer)).character.name, 'Asoda');
});

test('readShareFile rejects a file without roleInstruction', async () => {
    const bytes = zlib.gzipSync(JSON.stringify({ addCharacter: { name: 'x' } }));
    await assert.rejects(readShareFile(bytes), { message: 'not-a-character' });
    const empty = zlib.gzipSync(JSON.stringify({ addCharacter: { name: 'x', roleInstruction: '' } }));
    await assert.rejects(readShareFile(empty), { message: 'not-a-character' });
});

test('readShareFile tells a Perchance export apart from a share file', async () => {
    const exported = zlib.gzipSync(JSON.stringify({
        formatName: 'dexie', formatVersion: 1,
        data: { databaseName: 'chatbot-ui-v1', data: [{ tableName: 'characters', rows: [{ name: 'x', roleInstruction: 'r' }] }] }
    }));
    await assert.rejects(readShareFile(exported), { message: 'export-file' });
});

test('CONTENT_FIELDS is the scraper SRC_FIELDS without avatar', () => {
    assert.deepEqual(CONTENT_FIELDS, [
        'name', 'roleInstruction', 'reminderMessage', 'initialMessages', 'scene', 'userCharacter',
        'systemCharacter', 'loreBookUrls', 'imagePromptPrefix', 'imagePromptSuffix',
        'imagePromptTriggers', 'customCode'
    ]);
});

test('avatarSource: none, data, url, dead host', () => {
    assert.deepEqual(avatarSource({}), { kind: 'none' });
    assert.deepEqual(avatarSource({ avatar: { url: 'not a url' } }), { kind: 'none' });
    const dataUrl = 'data:image/png;base64,AAAA';
    assert.deepEqual(avatarSource({ avatar: { url: dataUrl } }), { kind: 'data', dataUrl });
    assert.deepEqual(avatarSource({ avatar: { url: 'https://i.example.com/a.png' } }), { kind: 'url', url: 'https://i.example.com/a.png' });
    assert.equal(avatarSource({ avatar: { url: 'https://user-uploads.perchance.org/file/a.png' } }).url, 'https://user.uploads.dev/file/a.png');
});

test('isNsfw uses the scraper thresholds', () => {
    assert.deepEqual(NSFW_THRESHOLDS, { Porn: 0.7, Sexy: 0.8, Hentai: 0.7 });
    assert.equal(isNsfw([{ className: 'Sexy', probability: 0.79 }]), false);
    assert.equal(isNsfw([{ className: 'Porn', probability: 0.71 }]), true);
    assert.equal(isNsfw([{ className: 'Neutral', probability: 0.99 }]), false);
});

test('bytesToBase64 handles multi-MB input', () => {
    const bytes = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251);
    assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
    assert.equal(bytesToBase64(new Uint8Array([104, 105])), 'aGk=');
});

test('readShareFile throws invalid-share-file for text, empty and truncated input', async () => {
    const gz = zlib.gzipSync(JSON.stringify({ addCharacter: { name: 'x', roleInstruction: 'y'.repeat(2000) } }));
    for (const bytes of [new TextEncoder().encode('hello, not gzip'), new Uint8Array(0), gz.subarray(0, 20)]) {
        await assert.rejects(readShareFile(bytes), { message: 'invalid-share-file' });
    }
    const notJson = zlib.gzipSync('not json');
    await assert.rejects(readShareFile(notJson), { message: 'invalid-share-file' });
});

test('readShareFile rejects a file that inflates past the cap', async () => {
    const zeros = (await import('node:zlib')).gzipSync(Buffer.alloc(2048));
    await assert.rejects(readShareFile(zeros, { maxBytes: 1024 }), { message: 'invalid-share-file' });
    // The fixture is far below the default cap
    assert.equal((await readShareFile(fs.readFileSync(fixture))).character.name, 'Asoda');
});
