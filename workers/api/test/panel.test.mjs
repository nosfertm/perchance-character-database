import test from 'node:test';
import assert from 'node:assert/strict';

import {
    checkSubmission, commitToInbox, handleShareFile, handleSubmit, handleSuggestTags, shareFileId, verifyUser
} from '../src/panel.js';
import { shareFileId as browserShareFileId } from '../../../docs/js/share-file.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CHARACTER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ID = 'd1249b70d5e4d44cf8e884ce440e7ff0';
const SHARE_URL = `https://perchance.org/ai-character-chat?data=Name~${ID}.gz`;
const NOW = Date.parse('2026-12-11T12:00:00Z');

const ENV = {
    SUPABASE_URL: 'https://sb.test',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_KEY: 'sb_secret_key',
    GITHUB_REPO: 'owner/repo',
    GITHUB_BRANCH: 'main',
    GITHUB_TOKEN: 'ghp_token'
};

const reply = (body, init = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), init);

// Fake fetch: the first router that answers (returns a Response) wins; every call is recorded
function fakeFetch(...routers) {
    const calls = [];
    const fn = async (url, init = {}) => {
        calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
        for (const router of routers) {
            const response = await router(String(url), init);
            if (response) return response;
        }
        throw new Error(`unrouted ${init.method || 'GET'} ${url}`);
    };
    fn.calls = calls;
    return fn;
}

// Supabase REST/Auth routes for the checks; every option is a row set or a flag
function supabase({
    count = 0, profile = { nickname: 'Ann', is_admin: false }, characterAuthor = USER, characterMissing = false,
    queuedForCharacter = [], duplicates = [], queuedShare = [], insertStatus = 201, insertBody = ''
} = {}) {
    let countCalls = 0; // `count` may be a list: the answer of each successive count query
    return (url, init) => {
        if (!url.startsWith(ENV.SUPABASE_URL)) return null;
        const path = url.slice(ENV.SUPABASE_URL.length);
        if (path.startsWith('/auth/v1/user')) {
            return init.headers.Authorization === 'Bearer good' ? reply({ id: USER }) : reply({}, { status: 401 });
        }
        if ((init.method || 'GET') === 'POST' && path.startsWith('/rest/v1/character_submissions')) {
            return new Response(insertBody || null, { status: insertStatus });
        }
        if (['PATCH', 'DELETE'].includes(init.method) && path.startsWith('/rest/v1/character_submissions?id=eq.')) {
            return new Response(null, { status: 204 });
        }
        if (path.startsWith('/rest/v1/character_submissions?user_id=eq.')) {
            const total = Array.isArray(count) ? count[Math.min(countCalls++, count.length - 1)] : count;
            return reply([], { headers: { 'content-range': total ? `0-${total - 1}/${total}` : '*/0' } });
        }
        if (path.startsWith('/rest/v1/user_profiles')) return reply(profile ? [profile] : []);
        if (path.startsWith('/rest/v1/characters?id=eq.')) {
            return reply(characterMissing ? [] : [{ author_id: characterAuthor }]);
        }
        if (path.startsWith('/rest/v1/character_submissions?character_id=eq.')) return reply(queuedForCharacter);
        if (path.startsWith('/rest/v1/characters?share_url=ilike.')) return reply(duplicates);
        if (path.startsWith('/rest/v1/character_submissions?share_file_id=eq.')) return reply(queuedShare);
        return null;
    };
}

// GitHub Git Data API routes; `patchStatuses` is consumed one per PATCH of the ref
function github(patchStatuses = [200]) {
    const state = { blobs: [], trees: [], commits: [], patches: [], dispatches: [] };
    const router = (url, init) => {
        if (url === 'https://api.github.com/repos/owner/repo/dispatches') {
            state.dispatches.push(JSON.parse(init.body));
            return new Response(null, { status: 204 });
        }
        const match = /^https:\/\/api\.github\.com\/repos\/owner\/repo\/git\/(.*)$/.exec(url);
        if (!match) return null;
        const route = match[1];
        const method = init.method || 'GET';
        if (method === 'GET' && route === 'ref/heads/panel-inbox') return reply({ object: { sha: 'commit0' } });
        if (method === 'GET' && route === 'commits/commit0') return reply({ tree: { sha: 'tree0' } });
        if (method === 'POST' && route === 'blobs') {
            state.blobs.push(init.body);
            return reply({ sha: `blob${state.blobs.length}` }, { status: 201 });
        }
        if (method === 'POST' && route === 'trees') {
            state.trees.push(JSON.parse(init.body));
            return reply({ sha: 'tree1' }, { status: 201 });
        }
        if (method === 'POST' && route === 'commits') {
            state.commits.push(JSON.parse(init.body));
            return reply({ sha: 'commit1' }, { status: 201 });
        }
        if (method === 'PATCH' && route === 'refs/heads/panel-inbox') {
            state.patches.push(JSON.parse(init.body));
            const status = patchStatuses[Math.min(state.patches.length - 1, patchStatuses.length - 1)];
            return reply({}, { status });
        }
        return null;
    };
    return Object.assign(router, { state });
}

const deps = (...routers) => ({ fetch: fakeFetch(...routers), env: ENV, now: () => NOW });

/* ------------------------------- shareFileId ------------------------------ */

test('shareFileId copy agrees with docs/js/share-file.js', () => {
    const cases = [
        'https://perchance.org/ai-character-chat?data=SPAMTON_G._SPAMTON~d1249b70d5e4d44cf8e884ce440e7ff0.gz',
        ' https://perchance.org/ai-character-chat?data=X%7ED1249B70D5E4D44CF8E884CE440E7FF0.gz ',
        'https://user.uploads.dev/file/d1249b70d5e4d44cf8e884ce440e7ff0.gz',
        'https://user-uploads.perchance.org/file/D1249B70D5E4D44CF8E884CE440E7FF0.gz',
        'https://example.com/whatever', '', undefined, null
    ];
    for (const input of cases) assert.equal(shareFileId(input), browserShareFileId(input), String(input));
    assert.equal(shareFileId(SHARE_URL), ID);
});

/* ------------------------------- verifyUser ------------------------------- */

test('verifyUser returns the user id for a valid token and null otherwise', async () => {
    const request = token => new Request('https://api.test/x', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const d = deps(supabase());
    assert.deepEqual(await verifyUser(request('good'), d), { id: USER });
    assert.equal(await verifyUser(request('bad'), d), null);
    assert.equal(await verifyUser(request(null), d), null);
    const call = d.fetch.calls[0];
    assert.equal(call.url, 'https://sb.test/auth/v1/user');
    assert.equal(call.headers.apikey, 'anon-key');
});

/* ----------------------------- checkSubmission ---------------------------- */

const createMeta = { action: 'create', shareUrl: SHARE_URL };

test('daily limit returns 429 at 10', async () => {
    const d = deps(supabase({ count: 10 }));
    assert.deepEqual(await checkSubmission(createMeta, { id: USER }, d), { ok: false, status: 429, error: 'daily-limit' });
    const call = d.fetch.calls[0];
    assert.match(call.url, new RegExp(`character_submissions\\?user_id=eq\\.${USER}&created_at=gte\\.`));
    assert.ok(decodeURIComponent(call.url).includes(new Date(NOW - 24 * 3600 * 1000).toISOString()));
    assert.equal(call.headers.Prefer, 'count=exact');
    assert.equal(call.headers.apikey, 'sb_secret_key');
    assert.equal(call.headers.Authorization, undefined);
});

test('the daily count skips failures outside the author control and keeps every other row', async () => {
    const d = deps(supabase({ count: 0 }));
    await checkSubmission(createMeta, { id: USER }, d);
    const url = decodeURIComponent(d.fetch.calls[0].url);
    assert.ok(url.includes(
        '&or=(status.neq.failed,error.is.null,error.not.in.(share-link-mismatch,share-file-unavailable,inbox-unavailable,queue-unavailable))&'
    ));
});

test('the re-count after the insert carries the same filter', async () => {
    const d = deps(supabase({ count: [0, 0] }), github());
    await handleSubmit(submitRequest(), d);
    const counts = d.fetch.calls.filter(c => c.headers?.Prefer === 'count=exact');
    assert.equal(counts.length, 2);
    for (const call of counts) assert.ok(decodeURIComponent(call.url).includes('error.not.in.(share-link-mismatch,'));
});

test('nine submissions in the last day still pass', async () => {
    const result = await checkSubmission(createMeta, { id: USER }, deps(supabase({ count: 9 })));
    assert.equal(result.ok, true);
    assert.equal(result.profile.nickname, 'Ann');
});

test('update by a non-owner is 403', async () => {
    const meta = { action: 'update', characterId: CHARACTER };
    const result = await checkSubmission(meta, { id: USER }, deps(supabase({ characterAuthor: OTHER })));
    assert.deepEqual(result, { ok: false, status: 403, error: 'not-owner' });
});

test('delete by a non-owner is 403 and the owner passes', async () => {
    const meta = { action: 'delete', characterId: CHARACTER };
    assert.equal((await checkSubmission(meta, { id: USER }, deps(supabase({ characterAuthor: OTHER })))).status, 403);
    assert.equal((await checkSubmission(meta, { id: USER }, deps(supabase()))).ok, true);
});

test('admin may update any character', async () => {
    const meta = { action: 'update', characterId: CHARACTER };
    const d = deps(supabase({ characterAuthor: OTHER, profile: { nickname: 'Root', is_admin: true } }));
    const result = await checkSubmission(meta, { id: USER }, d);
    assert.equal(result.ok, true);
    assert.equal(result.profile.is_admin, true);
});

test('updating a character that does not exist is 404', async () => {
    const meta = { action: 'update', characterId: CHARACTER };
    const result = await checkSubmission(meta, { id: USER }, deps(supabase({ characterMissing: true })));
    assert.deepEqual(result, { ok: false, status: 404, error: 'not-found' });
});

test('update while a queued submission exists for the character is 409 busy', async () => {
    const meta = { action: 'update', characterId: CHARACTER, shareUrl: SHARE_URL };
    const d = deps(supabase({ queuedForCharacter: [{ id: 's1' }], duplicates: [{ id: 'dup' }] }));
    const result = await checkSubmission(meta, { id: USER }, d);
    assert.deepEqual(result, { ok: false, status: 409, error: 'busy' });
    assert.ok(d.fetch.calls.some(c => c.url.includes(`character_id=eq.${CHARACTER}&status=eq.queued`)));
});

test('a create whose share file id is already in the catalog is 409 duplicate', async () => {
    const d = deps(supabase({ duplicates: [{ id: 'x' }] }));
    const result = await checkSubmission(createMeta, { id: USER }, d);
    assert.deepEqual(result, { ok: false, status: 409, error: 'duplicate' });
    const lookup = d.fetch.calls.find(c => c.url.includes('characters?share_url=ilike.'));
    assert.ok(lookup.url.includes(`share_url=ilike.*${ID}.gz*`));
    assert.ok(!lookup.url.includes('id=neq.'));
});

test('second create with a queued share file id is 409 duplicate', async () => {
    const d = deps(supabase({ queuedShare: [{ id: 's1' }] }));
    const result = await checkSubmission(createMeta, { id: USER }, d);
    assert.deepEqual(result, { ok: false, status: 409, error: 'duplicate' });
    assert.ok(d.fetch.calls.some(c => c.url.includes(`share_file_id=eq.${ID}&status=eq.queued`)));
});

test('the duplicate check of an update excludes the character being updated', async () => {
    const meta = { action: 'update', characterId: CHARACTER, shareUrl: SHARE_URL };
    const d = deps(supabase());
    assert.equal((await checkSubmission(meta, { id: USER }, d)).ok, true);
    const lookup = d.fetch.calls.find(c => c.url.includes('characters?share_url=ilike.'));
    assert.ok(lookup.url.includes(`id=neq.${CHARACTER}`));
});

test('delete skips the duplicate check', async () => {
    const meta = { action: 'delete', characterId: CHARACTER, shareUrl: SHARE_URL };
    const d = deps(supabase({ duplicates: [{ id: 'x' }], queuedShare: [{ id: 's' }] }));
    assert.equal((await checkSubmission(meta, { id: USER }, d)).ok, true);
    assert.ok(!d.fetch.calls.some(c => c.url.includes('share_url=ilike') || c.url.includes('share_file_id=eq.')));
});

/* ------------------------------ commitToInbox ----------------------------- */

test('commitToInbox retries on 422 and keeps the base64 untouched', async () => {
    const base64 = 'QUJD+/9fZGVm0123456789==';
    const gh = github([422, 200]);
    const d = deps(gh);
    const sha = await commitToInbox([
        { path: 'inbox/s1/request.json', text: '{"a":"b\\n"}' },
        { path: 'inbox/s1/share.gz', base64 }
    ], 'Queue create s1', d);

    assert.equal(sha, 'commit1');
    assert.equal(gh.state.patches.length, 2);
    assert.deepEqual(gh.state.patches[1], { sha: 'commit1', force: false });
    // The base64 text is in the blob request exactly as given (not decoded, not re-encoded)
    assert.ok(gh.state.blobs.includes(`{"content":"${base64}","encoding":"base64"}`));
    assert.ok(gh.state.blobs.includes(JSON.stringify({ content: '{"a":"b\\n"}', encoding: 'utf-8' })));
    // The retry builds a new commit on the tree of the head it read again
    assert.equal(gh.state.commits.length, 2);
    assert.deepEqual(gh.state.commits[1].parents, ['commit0']);
    assert.equal(gh.state.trees[0].base_tree, 'tree0');
    assert.deepEqual(gh.state.trees[0].tree.map(entry => entry.path), ['inbox/s1/request.json', 'inbox/s1/share.gz']);
    const auth = d.fetch.calls[0].headers;
    assert.equal(auth.Authorization, 'Bearer ghp_token');
    assert.ok(auth['User-Agent']);
});

test('commitToInbox gives up after three attempts', async () => {
    const gh = github([422]);
    await assert.rejects(commitToInbox([{ path: 'a', text: 'x' }], 'm', deps(gh)), /inbox/);
    assert.equal(gh.state.patches.length, 3);
});

test('commitToInbox fails on any other error status', async () => {
    const gh = github([500]);
    await assert.rejects(commitToInbox([{ path: 'a', text: 'x' }], 'm', deps(gh)), /inbox/);
    assert.equal(gh.state.patches.length, 1);
});

/* ------------------------------ POST /panel/submit ------------------------ */

const metaOf = (overrides = {}) => ({
    action: 'create',
    shareUrl: SHARE_URL,
    form: { description: 'A short description', rating: 'sfw', tags: { Species: ['Elf'], Genre: ['Fantasy', 'Romance'] }, aiSuggested: false },
    imageNsfw: false,
    ...overrides
});

function submitRequest({ meta = metaOf(), shareGz = 'QUJD', avatarWebp = 'REVG', token = 'good', fields = {} } = {}) {
    const form = new FormData();
    if (meta !== undefined) form.set('meta', typeof meta === 'string' ? meta : JSON.stringify(meta));
    if (shareGz !== null) form.set('shareGz', shareGz);
    if (avatarWebp !== null) form.set('avatarWebp', avatarWebp);
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return new Request('https://api.test/panel/submit', {
        method: 'POST', body: form, headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
}

const bodyOf = async response => JSON.parse(await response.text());

test('submit without a token is 401 Login required, with a bad one Invalid session', async () => {
    const r1 = await handleSubmit(submitRequest({ token: null }), deps(supabase()));
    assert.equal(r1.status, 401);
    assert.deepEqual(await bodyOf(r1), { error: 'Login required' });
    const r2 = await handleSubmit(submitRequest({ token: 'bad' }), deps(supabase()));
    assert.equal(r2.status, 401);
    assert.deepEqual(await bodyOf(r2), { error: 'Invalid session' });
});

test('submit queues a create: row first, then the inbox commit', async () => {
    const gh = github();
    const d = deps(supabase(), gh);
    const response = await handleSubmit(submitRequest(), d);
    assert.equal(response.status, 202);
    const { submissionId } = await bodyOf(response);
    assert.match(submissionId, /^[0-9a-f-]{36}$/);

    // request.json, share.gz and avatar.webp in inbox/<submissionId>/
    assert.deepEqual(gh.state.trees[0].tree.map(entry => entry.path), [
        `inbox/${submissionId}/request.json`, `inbox/${submissionId}/share.gz`, `inbox/${submissionId}/avatar.webp`
    ]);
    const requestJson = JSON.parse(JSON.parse(gh.state.blobs[0]).content);
    assert.deepEqual(requestJson, {
        submissionId, action: 'create', userId: USER, author: 'Ann', characterId: null, shareUrl: SHARE_URL,
        shareFileId: ID, form: { ...metaOf().form, visibility: 'public' }, imageNsfw: false, createdAt: new Date(NOW).toISOString()
    });
    assert.ok(gh.state.blobs.includes('{"content":"QUJD","encoding":"base64"}'));
    assert.ok(gh.state.blobs.includes('{"content":"REVG","encoding":"base64"}'));

    // The row is inserted first (it reserves the share file and the character), then re-counted, then committed
    const urls = d.fetch.calls.map(c => `${c.method} ${c.url}`);
    const commitAt = urls.findIndex(u => u.startsWith('PATCH https://api.github.com'));
    const insertAt = urls.findIndex(u => u.startsWith('POST https://sb.test/rest/v1/character_submissions'));
    const recountAt = urls.findLastIndex(u => u.includes('character_submissions?user_id=eq.'));
    assert.ok(insertAt > 0 && recountAt > insertAt && commitAt > recountAt);

    // Then the publish workflow is started
    const dispatchAt = urls.indexOf('POST https://api.github.com/repos/owner/repo/dispatches');
    assert.ok(dispatchAt > commitAt);
    assert.deepEqual(gh.state.dispatches, [{ event_type: 'panel-inbox' }]);

    const insert = d.fetch.calls[insertAt];
    assert.deepEqual(JSON.parse(insert.body), {
        id: submissionId, user_id: USER, character_id: null, share_file_id: ID, action: 'create', status: 'queued'
    });
    assert.equal(insert.headers.apikey, 'sb_secret_key');
});

test('author falls back to Anonymous', async () => {
    const gh = github();
    const response = await handleSubmit(submitRequest(), deps(supabase({ profile: { nickname: null, is_admin: false } }), gh));
    assert.equal(response.status, 202);
    assert.equal(JSON.parse(JSON.parse(gh.state.blobs[0]).content).author, 'Anonymous');
});

test('a commit failure marks the row failed and answers 502', async () => {
    const gh = github([500]);
    const d = deps(supabase(), gh);
    const response = await handleSubmit(submitRequest(), d);
    assert.equal(response.status, 502);
    assert.deepEqual(await bodyOf(response), { error: 'inbox-unavailable' });

    const insert = d.fetch.calls.find(c => c.method === 'POST' && c.url.includes('/rest/v1/character_submissions'));
    const { id } = JSON.parse(insert.body);
    const patch = d.fetch.calls.find(c => c.method === 'PATCH' && c.url.includes('/rest/v1/'));
    assert.equal(patch.url, `https://sb.test/rest/v1/character_submissions?id=eq.${id}`);
    assert.deepEqual(JSON.parse(patch.body), { status: 'failed', error: 'inbox-unavailable', updated_at: new Date(NOW).toISOString() });
    assert.equal(patch.headers.apikey, 'sb_secret_key');
});

test('a re-count over the daily limit deletes the row, answers 429 and commits nothing', async () => {
    const gh = github();
    const d = deps(supabase({ count: [9, 11] }), gh);
    const response = await handleSubmit(submitRequest(), d);
    assert.equal(response.status, 429);
    assert.deepEqual(await bodyOf(response), { error: 'daily-limit' });

    const insert = d.fetch.calls.find(c => c.method === 'POST' && c.url.includes('/rest/v1/character_submissions'));
    const { id } = JSON.parse(insert.body);
    const removal = d.fetch.calls.find(c => c.method === 'DELETE');
    assert.equal(removal.url, `https://sb.test/rest/v1/character_submissions?id=eq.${id}`);
    assert.equal(gh.state.blobs.length, 0);
    assert.ok(!d.fetch.calls.some(c => c.method === 'PATCH'));
});

test('a re-count of exactly 10 (this submission included) is allowed', async () => {
    const response = await handleSubmit(submitRequest(), deps(supabase({ count: [9, 10] }), github()));
    assert.equal(response.status, 202);
});

test('an insert rejected by the unique share file index is 409 duplicate and commits nothing', async () => {
    const gh = github();
    const body = JSON.stringify({
        code: '23505', details: 'Key (share_file_id)=(x) already exists.',
        message: 'duplicate key value violates unique constraint "character_submissions_queued_share_idx"'
    });
    const response = await handleSubmit(submitRequest(), deps(supabase({ insertStatus: 409, insertBody: body }), gh));
    assert.equal(response.status, 409);
    assert.deepEqual(await bodyOf(response), { error: 'duplicate' });
    assert.equal(gh.state.blobs.length, 0);
});

test('an insert rejected by the unique character index is 409 busy', async () => {
    const body = JSON.stringify({
        code: '23505', details: 'Key (character_id)=(x) already exists.',
        message: 'duplicate key value violates unique constraint "character_submissions_queued_character_idx"'
    });
    const meta = { action: 'delete', characterId: CHARACTER };
    const request = submitRequest({ meta, shareGz: null, avatarWebp: null });
    const response = await handleSubmit(request, deps(supabase({ insertStatus: 409, insertBody: body }), github()));
    assert.equal(response.status, 409);
    assert.deepEqual(await bodyOf(response), { error: 'busy' });
});

test('any other insert failure is 502 and commits nothing', async () => {
    const gh = github();
    const response = await handleSubmit(submitRequest(), deps(supabase({ insertStatus: 500 }), gh));
    assert.equal(response.status, 502);
    assert.equal(gh.state.blobs.length, 0);
});

test('check failures come back with their status and commit nothing', async () => {
    const gh = github();
    const response = await handleSubmit(submitRequest(), deps(supabase({ count: 10 }), gh));
    assert.equal(response.status, 429);
    assert.deepEqual(await bodyOf(response), { error: 'daily-limit' });
    assert.equal(gh.state.blobs.length, 0);
});

test('share file over 2 MB (estimated from the base64 length) is 400 invalid', async () => {
    const atLimit = 'A'.repeat(Math.floor(2 * 1024 * 1024 * 4 / 3));
    const over = 'A'.repeat(Math.floor(2 * 1024 * 1024 * 4 / 3) + 4);
    assert.equal((await handleSubmit(submitRequest({ shareGz: atLimit }), deps(supabase(), github()))).status, 202);
    const response = await handleSubmit(submitRequest({ shareGz: over }), deps(supabase(), github()));
    assert.equal(response.status, 400);
    assert.equal((await bodyOf(response)).error, 'invalid');
});

test('avatar over 300 KB is 400 invalid', async () => {
    const over = 'A'.repeat(Math.floor(300 * 1024 * 4 / 3) + 4);
    const response = await handleSubmit(submitRequest({ avatarWebp: over }), deps(supabase(), github()));
    assert.equal(response.status, 400);
});

test('invalid meta is 400 invalid with a detail', async () => {
    const cases = {
        'action': metaOf({ action: 'merge' }),
        'rating': metaOf({ form: { ...metaOf().form, rating: 'mature' } }),
        'visibility': metaOf({ form: { ...metaOf().form, visibility: 'hidden' } }),
        'description': metaOf({ form: { ...metaOf().form, description: 'x'.repeat(2001) } }),
        'tags (41)': metaOf({ form: { ...metaOf().form, tags: { A: Array.from({ length: 41 }, (_, i) => `t${i}`) } } }),
        'tags (shape)': metaOf({ form: { ...metaOf().form, tags: { A: 'x' } } }),
        'share link': metaOf({ shareUrl: 'https://example.com/none' }),
        'update without characterId': metaOf({ action: 'update', characterId: undefined }),
        'update with a bad characterId': metaOf({ action: 'update', characterId: 'nope' })
    };
    for (const [name, meta] of Object.entries(cases)) {
        const response = await handleSubmit(submitRequest({ meta }), deps(supabase(), github()));
        assert.equal(response.status, 400, name);
        const body = await bodyOf(response);
        assert.equal(body.error, 'invalid', name);
        assert.ok(body.detail, name);
    }
    assert.equal((await handleSubmit(submitRequest({ meta: '{not json' }), deps(supabase(), github()))).status, 400);
});

test('a private character keeps its visibility in request.json', async () => {
    const gh = github();
    const meta = metaOf({ form: { ...metaOf().form, visibility: 'private' } });
    const response = await handleSubmit(submitRequest({ meta }), deps(supabase(), gh));
    assert.equal(response.status, 202);
    assert.equal(JSON.parse(JSON.parse(gh.state.blobs[0]).content).form.visibility, 'private');
});

test('create requires shareGz and avatarWebp, and they must be base64', async () => {
    for (const options of [{ shareGz: null }, { avatarWebp: null }, { shareGz: 'a"b' }, { avatarWebp: 'x\\y' }]) {
        const response = await handleSubmit(submitRequest(options), deps(supabase(), github()));
        assert.equal(response.status, 400, JSON.stringify(options));
    }
});

test('an update without new files commits only request.json', async () => {
    const gh = github();
    const meta = metaOf({ action: 'update', characterId: CHARACTER, shareUrl: undefined });
    const d = deps(supabase(), gh);
    const response = await handleSubmit(submitRequest({ meta, shareGz: null, avatarWebp: null }), d);
    assert.equal(response.status, 202);
    const { submissionId } = await bodyOf(response);
    assert.deepEqual(gh.state.trees[0].tree.map(entry => entry.path), [`inbox/${submissionId}/request.json`]);
    const insert = d.fetch.calls.find(c => c.method === 'POST' && c.url.includes('/rest/v1/character_submissions'));
    assert.equal(JSON.parse(insert.body).character_id, CHARACTER);
    assert.equal(JSON.parse(insert.body).share_file_id, null);
});

test('an update with a new share file requires the link', async () => {
    const meta = metaOf({ action: 'update', characterId: CHARACTER, shareUrl: undefined });
    const response = await handleSubmit(submitRequest({ meta }), deps(supabase(), github()));
    assert.equal(response.status, 400);
});

test('a delete needs only characterId and commits only request.json', async () => {
    const gh = github();
    const meta = { action: 'delete', characterId: CHARACTER };
    const response = await handleSubmit(submitRequest({ meta, shareGz: null, avatarWebp: null }), deps(supabase(), gh));
    assert.equal(response.status, 202);
    assert.equal(gh.state.trees[0].tree.length, 1);
    const requestJson = JSON.parse(JSON.parse(gh.state.blobs[0]).content);
    assert.equal(requestJson.action, 'delete');
    assert.equal(requestJson.characterId, CHARACTER);
    assert.equal(requestJson.shareFileId, null);
});

test('only a perchance.org share link is accepted as shareUrl', async () => {
    const hostile = [
        `javascript:alert(document.domain)//~${ID}.gz`,
        `https://evil.example/login?x=~${ID}.gz`,
        `https://user.uploads.dev/file/${ID}.gz`,
        `http://perchance.org/ai-character-chat?data=Name~${ID}.gz`,
        `https://perchance.org.evil.example/ai-character-chat?data=Name~${ID}.gz`,
        `https://perchance.org/ai-character-chat?data=Name~${ID}.gz&x=1`,
        `https://perchance.org/ai-character-chat?data=Name~${ID}.gz#frag`,
        'https://perchance.org/ai-character-chat?data=Name~abc123.gz'
    ];
    for (const shareUrl of hostile) {
        for (const action of ['create', 'update']) {
            const meta = metaOf({ action, shareUrl, characterId: action === 'update' ? CHARACTER : undefined });
            const gh = github();
            const response = await handleSubmit(submitRequest({ meta }), deps(supabase(), gh));
            assert.equal(response.status, 400, `${action} ${shareUrl}`);
            assert.deepEqual(await bodyOf(response), { error: 'invalid', detail: 'share-link' }, shareUrl);
            assert.equal(gh.state.blobs.length, 0);
        }
    }
});

test('a %7E share link is accepted and its id is lower-cased', async () => {
    const gh = github();
    const shareUrl = `https://perchance.org/ai-character-chat?data=Some%20Name%7E${ID.toUpperCase()}.gz`;
    const d = deps(supabase(), gh);
    const response = await handleSubmit(submitRequest({ meta: metaOf({ shareUrl }) }), d);
    assert.equal(response.status, 202);
    const requestJson = JSON.parse(JSON.parse(gh.state.blobs[0]).content);
    assert.equal(requestJson.shareFileId, ID);
    assert.equal(requestJson.shareUrl, shareUrl);
    const lookup = d.fetch.calls.find(c => c.url.includes('characters?share_url=ilike.'));
    assert.ok(lookup.url.includes(`share_url=ilike.*${ID}.gz*`));
});

/* --------------------------- GET /panel/share-file ------------------------ */

const shareFileRequest = (url, token = 'good') => new Request(
    `https://api.test/panel/share-file?url=${encodeURIComponent(url)}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} }
);

test('share-file requires a login', async () => {
    assert.equal((await handleShareFile(shareFileRequest(SHARE_URL, null), deps(supabase()))).status, 401);
});

test('share-file rejects a link without a file id', async () => {
    const response = await handleShareFile(shareFileRequest('https://example.com/x'), deps(supabase()));
    assert.equal(response.status, 400);
    assert.deepEqual(await bodyOf(response), { error: 'invalid-link' });
});

test('share-file streams the upstream file', async () => {
    const upstream = () => reply('GZBYTES', { headers: { 'content-length': '7' } });
    const d = deps(supabase(), (url) => (url.startsWith('https://user.uploads.dev/') ? upstream() : null));
    const response = await handleShareFile(shareFileRequest(SHARE_URL), d);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'GZBYTES');
    assert.ok(d.fetch.calls.some(c => c.url === `https://user.uploads.dev/file/${ID}.gz`));
});

test('share-file maps an upstream failure to 502 and a big file to 413', async () => {
    const missing = deps(supabase(), url => (url.startsWith('https://user.uploads.dev/') ? reply('no', { status: 404 }) : null));
    const r1 = await handleShareFile(shareFileRequest(SHARE_URL), missing);
    assert.equal(r1.status, 502);
    assert.deepEqual(await bodyOf(r1), { error: 'share-file-unavailable' });

    const big = deps(supabase(), url => (url.startsWith('https://user.uploads.dev/')
        ? reply('x', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }) : null));
    const r2 = await handleShareFile(shareFileRequest(SHARE_URL), big);
    assert.equal(r2.status, 413);
});

test('share-file stops a body without content-length that grows past 2 MB', async () => {
    const stream = new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); }
    });
    const d = deps(supabase(), url => (url.startsWith('https://user.uploads.dev/') ? new Response(stream) : null));
    const response = await handleShareFile(shareFileRequest(SHARE_URL), d);
    await assert.rejects(response.arrayBuffer());
});

/* -------------------------- POST /panel/suggest-tags ---------------------- */

const CATEGORIES = [
    { name: 'Species', description: 'Race', tags: { general: ['Elf', 'Human'], nsfw: [] } },
    { name: 'Genre', description: 'Kind of story', tags: { general: ['Fantasy'], nsfw: ['Smut'] } }
];

const categoriesRoute = url => (url === 'https://raw.githubusercontent.com/owner/repo/main/categories.json' ? reply(CATEGORIES) : null);

function suggestRequest(body, token = 'good') {
    return new Request('https://api.test/panel/suggest-tags', {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
    });
}

const fakeAi = response => ({
    calls: [],
    async run(model, input) {
        this.calls.push({ model, input });
        if (response instanceof Error) throw response;
        return { response };
    }
});

test('suggest-tags returns a description and tags limited to known categories', async () => {
    const ai = fakeAi('Sure! ```json\n{"description":"A kind elf.","tags":{"Species":["Elf"],"Bogus":["x"],"Genre":["Fantasy",3]}}\n```');
    const d = { ...deps(supabase(), categoriesRoute), env: { ...ENV, AI: ai } };
    const response = await handleSuggestTags(suggestRequest({ name: 'Elara', excerpt: 'An elf who...' }), d);
    assert.equal(response.status, 200);
    assert.deepEqual(await bodyOf(response), { description: 'A kind elf.', tags: { Species: ['Elf'], Genre: ['Fantasy'] } });
    assert.equal(ai.calls[0].model, '@cf/meta/llama-3.1-8b-instruct');
    const prompt = JSON.stringify(ai.calls[0].input.messages);
    assert.ok(prompt.includes('Elara') && prompt.includes('Species'));
    const categoriesCall = d.fetch.calls.find(c => c.url.endsWith('/categories.json'));
    assert.ok(categoriesCall);
});

test('suggest-tags answers 502 ai-unavailable when the model fails or returns junk', async () => {
    for (const ai of [fakeAi(new Error('boom')), fakeAi('no json here'), fakeAi('{"description":')]) {
        const d = { ...deps(supabase(), categoriesRoute), env: { ...ENV, AI: ai } };
        const response = await handleSuggestTags(suggestRequest({ name: 'E', excerpt: 'x' }), d);
        assert.equal(response.status, 502);
        assert.deepEqual(await bodyOf(response), { error: 'ai-unavailable' });
    }
});

test('suggest-tags validates its input and requires a login', async () => {
    const ai = fakeAi('{}');
    const d = { ...deps(supabase(), categoriesRoute), env: { ...ENV, AI: ai } };
    assert.equal((await handleSuggestTags(suggestRequest({ name: 'E', excerpt: 'x'.repeat(4001) }), d)).status, 400);
    assert.equal((await handleSuggestTags(suggestRequest({ excerpt: 'x' }), d)).status, 400);
    assert.equal((await handleSuggestTags(suggestRequest({ name: 'E', excerpt: 'x' }, null), d)).status, 401);
    assert.equal(ai.calls.length, 0);
});
