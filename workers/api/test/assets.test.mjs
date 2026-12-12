import test from 'node:test';
import assert from 'node:assert/strict';

import { assetCacheKey } from '../src/assets.js';

const UPSTREAM = 'https://raw.githubusercontent.com/owner/repo/main/ai-character-chat/characters/sfw/A%20by%20B/avatar.webp';

test('the cache key is the upstream URL without a version', () => {
    assert.equal(assetCacheKey(UPSTREAM, null), UPSTREAM);
    assert.equal(assetCacheKey(UPSTREAM, ''), UPSTREAM);
});

test('a version becomes part of the cache key', () => {
    assert.equal(assetCacheKey(UPSTREAM, '1765000000.42'), `${UPSTREAM}?v=1765000000.42`);
    assert.notEqual(assetCacheKey(UPSTREAM, '1.1'), assetCacheKey(UPSTREAM, '1.2'));
});

test('anything that is not a plain version string is ignored', () => {
    for (const bad of ['a b', 'x&y=1', '../etc', 'a'.repeat(65), '<script>']) {
        assert.equal(assetCacheKey(UPSTREAM, bad), UPSTREAM);
    }
});
