import test from 'node:test';
import assert from 'node:assert/strict';

import { assetUpstream } from '../src/assets.js';

const UPSTREAM = 'https://raw.githubusercontent.com/owner/repo/main/ai-character-chat/characters/sfw/A%20by%20B/avatar.webp';

test('the upstream URL is unchanged without a version', () => {
    assert.equal(assetUpstream(UPSTREAM, null), UPSTREAM);
    assert.equal(assetUpstream(UPSTREAM, ''), UPSTREAM);
});

test('a version goes on the upstream URL', () => {
    assert.equal(assetUpstream(UPSTREAM, '3f2a9c01b7e4'), `${UPSTREAM}?v=3f2a9c01b7e4`);
    assert.notEqual(assetUpstream(UPSTREAM, '1.1'), assetUpstream(UPSTREAM, '1.2'));
});

test('anything that is not a plain version string is ignored', () => {
    for (const bad of ['a b', 'x&y=1', '../etc', 'a'.repeat(65), '<script>']) {
        assert.equal(assetUpstream(UPSTREAM, bad), UPSTREAM);
    }
});
