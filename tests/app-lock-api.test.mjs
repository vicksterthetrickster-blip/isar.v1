// The app lock on Isar's server: api/lock.js (PIN and passkeys) and every other endpoint refusing a
// locked sign-in.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mockFetch, json, supabaseUsers, fakeRequest, fakeResponse, quietLogs } from './helpers/api.mjs';
import { makePhone } from './helpers/passkey.mjs';
import lock from '../isar.v1/api/lock.js';
import { PUBLIC_ENDPOINTS, lockProblems } from '../tools/check-api-auth.mjs';

const USER = '11111111-2222-3333-4444-555555555555';
const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const pass = claims => 'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y';
const TOKEN = pass({ sub: USER, session_id: SESSION });
const NO_SESSION = pass({ sub: USER });
const KEY = 'test-service-key';
const PIN = '739146';

let net, logs, before;
beforeEach(() => {
    before = { ...process.env };
    process.env.SUPABASE_SERVICE_ROLE_KEY = KEY;
    process.env.ISAR_APP_URL = 'https://isar.test';
    logs = quietLogs();
});
afterEach(() => {
    if (net) net.restore();
    logs.restore();
    process.env = before;
});

const users = supabaseUsers({ [TOKEN]: { id: USER }, [NO_SESSION]: { id: USER } });
const bodyOf = options => JSON.parse(options.body);

async function post(body, { token = TOKEN, method = 'POST' } = {}) {
    const res = fakeResponse();
    await lock(fakeRequest({ token, method, body }), res);
    return res;
}

// A tiny stand-in for the database's passkey functions: each one-time number can be taken once.
function passkeyDatabase({ phone, challenge = 'CHALLENGE_1', unlocked = [], added = [] }) {
    let waiting = challenge, count = 0;
    return [
        users,
        ['rpc/app_lock_server_take', () => {
            if (!waiting) return json(200, { ok: false, code: 'challenge' });
            waiting = null;
            return json(200, { ok: true, challenge, public_key: phone.jwk });
        }],
        ['rpc/app_lock_server_passkey', (url, options) => {
            const body = bodyOf(options);
            if (body.p_sign_count <= count) return json(200, { ok: false, code: 'passkey' });
            count = body.p_sign_count;
            unlocked.push(body);
            return json(200, { ok: true });
        }],
        ['rpc/app_lock_server_add_passkey', (url, options) => { added.push(bodyOf(options)); return json(200, { ok: true }); }]
    ];
}

test('a PIN: who and which sign-in come from the pass, never from the body', async () => {
    let sent;
    net = mockFetch([users, ['rpc/app_lock_server_pin', (url, options) => { sent = { body: bodyOf(options), key: options.headers.apikey }; return json(200, { ok: true }); }]]);
    const res = await post({ action: 'pin', purpose: 'unlock', pin: PIN, p_user: 'someone-else', user: 'someone-else', p_session: 'x' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true });
    assert.deepEqual(sent, { key: KEY, body: { p_user: USER, p_session: SESSION, p_purpose: 'unlock', p_pin: PIN } });
    assert.equal(net.count('app_lock_open'), 0, 'a locked sign-in must be able to ask');
});

test('wrong PINs: tries left, then dead; the PIN is never in an answer or a log', async () => {
    let left = 2;
    net = mockFetch([users, ['rpc/app_lock_server_pin', () => json(200, --left ? { ok: false, code: 'wrong_pin', attempts_left: left } : { ok: false, code: 'pin_dead', attempts_left: 0 })]]);
    const first = await post({ action: 'pin', pin: PIN });
    assert.deepEqual([first.statusCode, first.body.code, first.body.attemptsLeft], [403, 'wrong_pin', 1]);
    const second = await post({ action: 'pin', pin: PIN });
    assert.deepEqual([second.statusCode, second.body.code], [403, 'pin_dead']);
    net.restore();
    net = mockFetch([users, ['rpc/app_lock_server_pin', () => json(500, { code: 'XX000', message: 'failed for ' + PIN })]]);
    const broken = await post({ action: 'pin', pin: PIN });
    assert.deepEqual([broken.statusCode, broken.body.code], [503, 'unavailable']);
    assert.ok(!JSON.stringify([first.body, second.body, broken.body, logs.logged]).includes(PIN));
});

test('signed out, no sign-in id, no server key, unknown action: refused before the database is asked', async () => {
    net = mockFetch([users]);
    assert.equal((await post({ action: 'pin', pin: PIN }, { token: 'forged' })).statusCode, 401);
    assert.equal((await post({ action: 'pin', pin: PIN }, { token: NO_SESSION })).statusCode, 401);
    assert.equal((await post({ action: 'anything' })).statusCode, 400);
    assert.deepEqual((await post(undefined, { method: 'GET' })).body, { ok: true, ready: true });
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.deepEqual((await post(undefined, { method: 'GET' })).body, { ok: true, ready: false });
    assert.equal((await post({ action: 'pin', pin: PIN })).statusCode, 503);
    assert.equal(net.count('/rest/v1/'), 0);
});

test('Face ID: a good answer unlocks; the same answer again does not', async () => {
    const phone = makePhone(), unlocked = [];
    net = mockFetch(passkeyDatabase({ phone, unlocked }));
    const credential = phone.unlock({ challenge: 'CHALLENGE_1' });
    assert.equal((await post({ action: 'passkey', purpose: 'unlock', credential })).statusCode, 200);
    assert.deepEqual([unlocked[0].p_user, unlocked[0].p_session, unlocked[0].p_credential_id], [USER, SESSION, phone.id]);
    const replay = await post({ action: 'passkey', purpose: 'unlock', credential });
    assert.deepEqual([replay.statusCode, replay.body.code], [400, 'challenge']);
    assert.equal(unlocked.length, 1);
});

test('Face ID: a bad answer never reaches "unlock", and spends the one-time number', async () => {
    for (const bad of [{ challenge: 'OLD' }, { origin: 'https://evil.example' }, { rpId: 'evil.example' }, { flags: 1 }, { key: 'other' }]) {
        const phone = makePhone(), unlocked = [];
        net = mockFetch(passkeyDatabase({ phone, unlocked }));
        const answer = bad.key ? makePhone().unlock({ challenge: 'CHALLENGE_1' }) : phone.unlock({ challenge: 'CHALLENGE_1', ...bad });
        const res = await post({ action: 'passkey', purpose: 'unlock', credential: { ...answer, id: phone.id } });
        assert.deepEqual([res.statusCode, res.body.code], [403, 'passkey'], JSON.stringify(bad));
        const second = await post({ action: 'passkey', purpose: 'unlock', credential: phone.unlock({ challenge: 'CHALLENGE_1' }) });
        assert.equal(second.body.code, 'challenge', 'one number, one try');
        assert.equal(unlocked.length, 0);
        net.restore();
    }
});

test('adding Face ID saves the public key only, under a plain name', async () => {
    const phone = makePhone(), added = [];
    net = mockFetch(passkeyDatabase({ phone, added }));
    const res = await post({ action: 'add-passkey', name: '<img src=x onerror=alert(1)>', credential: phone.register({ challenge: 'CHALLENGE_1' }) });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(Object.keys(added[0].p_public_key).sort(), ['crv', 'kty', 'x', 'y']);
    assert.match(added[0].p_name, /^[A-Za-z0-9 .-]+$/);
});

// --- Every other endpoint ---
const endpoints = readdirSync(new URL('../isar.v1/api/', import.meta.url))
    .filter(f => f.endsWith('.js') && !f.startsWith('_') && !f.startsWith('cron-') && f !== 'lock.js' && !Object.hasOwn(PUBLIC_ENDPOINTS, f));

async function callAll(lockAnswer) {
    const answers = [];
    for (const file of endpoints) {
        const handler = (await import('../isar.v1/api/' + file)).default;
        for (const method of ['GET', 'POST']) {
            net = mockFetch([users, ['rpc/app_lock_open', lockAnswer]]);           // anything else asked for fails the test
            const res = fakeResponse();
            await handler(fakeRequest({ token: TOKEN, method, query: { bank: 'x', country: 'ES', provider: 'enablebanking' }, body: { confirm: 'DELETE', code: 'c', state: 's' } }), res);
            const other = net.urls().filter(u => !/auth\/v1\/user$|app_lock_open$/.test(u));
            net.restore();
            assert.deepEqual(other, [], file + ' ' + method + ' reached something else');
            if (res.statusCode !== 405) answers.push([file, res.statusCode]);
        }
    }
    return answers;
}

test('a locked sign-in gets 423 from every endpoint, before any bank or table is touched', async () => {
    assert.ok(endpoints.length >= 6, endpoints.join());
    const answers = await callAll(() => json(200, false));
    assert.deepEqual([...new Set(answers.map(a => a[0]))], endpoints, 'every one answered');
    answers.forEach(([file, status]) => assert.equal(status, 423, file));
});

test('the lock can\'t be checked (outage, odd answer): refused, never let through', async () => {
    for (const reply of [() => json(500, {}), () => json(404, { code: 'other' }), () => json(401, {}), () => { throw new TypeError('network'); }]) {
        (await callAll(reply)).forEach(([file, status]) => assert.equal(status, 503, file));
    }
    for (const odd of [null, 'true', 1, {}]) (await callAll(() => json(200, odd))).forEach(([file, status]) => assert.equal(status, 423, file));
});

test('the bank list: a locked owner sees no broker list, and nobody\'s own banks', async () => {
    const { default: banks, clearBankListCache } = await import('../isar.v1/api/banks.js');
    clearBankListCache();
    process.env.ISAR_OWNER_USER_ID = USER;
    net = mockFetch([users, ['rpc/app_lock_open', () => json(200, false)]]);
    const res = fakeResponse();
    await banks(fakeRequest({ token: TOKEN, query: { country: 'AU' } }), res);
    assert.equal(res.statusCode, 423);
});

test('check-api-auth rule 5: nobody else may answer a locked sign-in, and lock.js may only call the lock\'s functions', () => {
    const good = 'import { serviceRest } from \'./_service-role.js\';\nexport default async function h(a, b) { await requireUser(a, b); serviceRest(\'rpc/app_lock_server_pin\', {}); }';
    assert.deepEqual(lockProblems('lock.js', good), []);
    assert.equal(lockProblems('bank-sync.js', 'requireUser(a, b, undefined, { allowLocked: true })').length, 1);
    assert.ok(lockProblems('lock.js', good.replace('rpc/app_lock_server_pin', 'user_data')).length);
    assert.ok(lockProblems('lock.js', good.replace('\'rpc/app_lock_server_pin\'', 'path')).length);
    assert.ok(lockProblems('lock.js', good + '\nconst other = serviceRest;').length);
    assert.ok(lockProblems('lock.js', good.replace('await requireUser(a, b); ', '')).length);
});
