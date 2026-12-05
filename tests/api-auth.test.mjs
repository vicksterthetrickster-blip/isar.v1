// Sign-in checks on the server (api/_server.js requireUser, finding V4) and the
// tools/check-api-auth.mjs rules that every endpoint checks the sign-in (finding A1).

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { requireUser, appUrl } from '../isar.v1/api/_server.js';
import { problemsIn, PUBLIC_ENDPOINTS } from '../tools/check-api-auth.mjs';
import { mockFetch, json, supabaseUsers, fakeRequest, fakeResponse, quietLogs } from './helpers/api.mjs';

let net = null;
let logs = null;
afterEach(() => { if (net) net.restore(); if (logs) logs.restore(); net = logs = null; delete process.env.ISAR_APP_URL; });

test('V4: a signed-in person is returned and nothing is sent yet', async () => {
    net = mockFetch([supabaseUsers({ good: { id: 'u1' } })]);
    const res = fakeResponse();
    assert.deepEqual(await requireUser(fakeRequest({ token: 'good' }), res), { id: 'u1' });
    assert.equal(res.statusCode, null);
});

test('V4: no pass, or a pass Supabase rejects, is "not signed in" (401)', async () => {
    net = mockFetch([supabaseUsers({})]);
    for (const request of [fakeRequest(), fakeRequest({ token: 'expired' })]) {
        const res = fakeResponse();
        assert.equal(await requireUser(request, res), null);
        assert.equal(res.statusCode, 401);
        assert.equal(res.body.error, 'Sign in to Isar first.');
    }
});

test('V4: Supabase unreachable or failing is "couldn\'t check" (503), not "sign in"', async () => {
    logs = quietLogs();
    const replies = [
        () => { throw new TypeError('fetch failed'); },
        () => json(500, { message: 'boom' }),
        () => json(503, {}),
        () => json(429, {})
    ];
    for (const reply of replies) {
        net = mockFetch([[/auth\/v1\/user/, reply]]);
        const res = fakeResponse();
        assert.equal(await requireUser(fakeRequest({ token: 'good' }), res), null);
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.error, 'Couldn\'t check your sign-in. Try again shortly.');
        net.restore();
    }
    net = null;
});

test('V4: the sign-in check has a timeout', async () => {
    net = mockFetch([supabaseUsers({ good: { id: 'u1' } })]);
    await requireUser(fakeRequest({ token: 'good' }), fakeResponse());
    assert.ok(net.calls[0].options.signal instanceof AbortSignal);
});

test('A1 check: an endpoint without requireUser fails, unless it is listed as public', () => {
    const withCheck = 'const user = await requireUser(request, response);';
    assert.deepEqual(problemsIn('bank-new.js', withCheck), []);
    assert.equal(problemsIn('bank-new.js', 'export default async function handler() {}').length, 1);
    // A mention in a comment doesn't count.
    assert.equal(problemsIn('bank-new.js', '// requireUser(request) goes here\nexport default 1;').length, 1);
    assert.deepEqual(problemsIn('status.js', 'export default 1;'), []);
    assert.ok(Object.values(PUBLIC_ENDPOINTS).every(reason => reason.length > 20), 'every public endpoint gives a reason');
});

test('A1 check: an endpoint importing a provider adapter directly fails (it would skip the owner gate)', () => {
    const text = 'import * as banksync from \'./_provider-banksync.js\';\nawait requireUser(request, response);';
    assert.equal(problemsIn('bank-new.js', text).length, 1);
});

test('S9: the return address comes from ISAR_APP_URL when set', () => {
    process.env.ISAR_APP_URL = 'https://isar.example/';
    assert.equal(appUrl(fakeRequest({ headers: { host: 'evil.example' } })), 'https://isar.example/');
});

test('S9: without ISAR_APP_URL, only Isar\'s own addresses are accepted', () => {
    const at = host => appUrl(fakeRequest({ headers: { host } }));
    assert.equal(at('isarv1-isarv1.vercel.app'), 'https://isarv1-isarv1.vercel.app/');
    assert.equal(at('isarv1-git-main-isarv1.vercel.app'), 'https://isarv1-git-main-isarv1.vercel.app/');
    assert.equal(at('localhost:3000'), 'http://localhost:3000/');
    assert.equal(at('evil.example'), null);
    assert.equal(at('isarv1-isarv1.vercel.app.evil.example'), null);
    assert.equal(at('other-project.vercel.app'), null);
    assert.equal(at(''), null);
});
