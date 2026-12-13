// U7: "Delete my account" (api/delete-account.js) and the rule that only that file may use the
// Supabase service-role key (tools/check-api-auth.mjs, serviceKeyProblems).

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, { USER_TABLES } from '../isar.v1/api/delete-account.js';
import { serviceKeyProblems, SERVICE_KEY_FILES } from '../tools/check-api-auth.mjs';
import { mockFetch, json, supabaseUsers, fakeRequest, fakeResponse, quietLogs, setEnableBankingKeys } from './helpers/api.mjs';

const ME = '11111111-2222-4333-8444-555555555555';
const SOMEONE_ELSE = '99999999-8888-4777-8666-555555555555';
const SERVICE_KEY = 'test-service-key';

let net = null;
let logs = null;
afterEach(() => {
    if (net) net.restore();
    if (logs) logs.restore();
    net = logs = null;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

// Supabase as the endpoint sees it: who the pass belongs to, row deletes (and the read that checks
// them), and the admin delete. By default the delete removes one row and the check finds none.
const deletedOneRow = (url, options) => json(200, options.method === 'DELETE' ? [{ user_id: ME }] : []);
const CONNECTIONS_READ = 'bank_connections?select=provider%2Csession_id';
function supabase({ rowsReply = deletedOneRow, adminReply = () => json(200, {}), connections = [], sessionReply = () => json(200, { message: 'OK' }) } = {}) {
    return mockFetch([
        supabaseUsers({ good: { id: ME } }),
        [/\/rest\/v1\/bank_connections\?select=provider/, () => json(200, connections)],
        [/api\.enablebanking\.com\/sessions\//, sessionReply],
        [/\/rest\/v1\//, rowsReply],
        [/\/auth\/v1\/admin\/users\//, adminReply]
    ]);
}

async function call(request) {
    const res = fakeResponse();
    await handler(request, res);
    return res;
}

const deleteRequest = (body = { confirm: 'DELETE' }) => fakeRequest({ token: 'good', method: 'POST', body });

test('U7: without a valid sign-in nothing is deleted (401)', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    net = supabase();
    const res = await call(fakeRequest({ token: 'stolen-or-expired', method: 'POST', body: { confirm: 'DELETE' } }));
    assert.equal(res.statusCode, 401);
    assert.equal(net.count('/rest/v1/'), 0);
    assert.equal(net.count('/admin/'), 0);
});

test('U7: only POST, and only with confirm: "DELETE"', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    net = supabase();
    assert.equal((await call(fakeRequest({ token: 'good', method: 'GET' }))).statusCode, 405);
    for (const body of [undefined, {}, { confirm: 'delete' }, { confirm: true }]) {
        assert.equal((await call(fakeRequest({ token: 'good', method: 'POST', body }))).statusCode, 400);
    }
    assert.equal(net.count('/rest/v1/'), 0);
    assert.equal(net.count('/admin/'), 0);
});

test('U7: without the service key in Vercel nothing at all is deleted (503)', async () => {
    logs = quietLogs();
    net = supabase();
    const res = await call(deleteRequest());
    assert.equal(res.statusCode, 503);
    assert.equal(net.count('/rest/v1/'), 0, 'no half-deleted account');
    assert.equal(net.count('/admin/'), 0);
});

test('U7: deletes the caller\'s rows as them, then their sign-in, by the id Supabase gave', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    net = supabase();
    // An id in the body is ignored: the account deleted is always the caller's own.
    const res = await call(deleteRequest({ confirm: 'DELETE', userId: SOMEONE_ELSE, id: SOMEONE_ELSE }));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true });
    assert.equal(res.headers['cache-control'], 'no-store');

    const rowCalls = net.calls.filter(c => c.url.includes('/rest/v1/') && !c.url.includes(CONNECTIONS_READ));
    // Per table: the delete, then a read as the person that must find nothing left.
    assert.deepEqual(rowCalls.map(c => (c.options.method || 'GET') + ' ' + c.url.split('/rest/v1/')[1]),
        USER_TABLES.flatMap(t => ['DELETE', 'GET'].map(m => m + ' ' + t + '?user_id=eq.' + ME + '&select=user_id')));
    for (const c of rowCalls) {
        assert.equal(c.options.headers.authorization, 'Bearer good', 'rows are deleted with the person\'s own pass');
        assert.ok(!JSON.stringify(c.options.headers).includes(SERVICE_KEY), 'the master key never touches the rows');
    }
    assert.ok(rowCalls.filter(c => c.options.method === 'DELETE').every(c => c.options.headers.Prefer === 'return=representation'));
    const admin = net.calls.filter(c => c.url.includes('/admin/'));
    assert.equal(admin.length, 1);
    assert.ok(admin[0].url.endsWith('/auth/v1/admin/users/' + ME));
    assert.equal(admin[0].options.method, 'DELETE');
    assert.equal(admin[0].options.headers.apikey, SERVICE_KEY);
    assert.ok(!net.urls().some(u => u.includes(SOMEONE_ELSE)));
    assert.ok(!JSON.stringify(res.body).includes(SERVICE_KEY));
});

test('U7: a refused row delete stops before the sign-in is deleted', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    logs = quietLogs();
    net = supabase({ rowsReply: () => json(500, { message: 'db down' }) });
    const res = await call(deleteRequest());
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, 'rows_not_deleted');
    assert.equal(net.count('/admin/'), 0);
    assert.ok(!res.body.error.includes('db down'), 'database detail stays in the server log');
});

test('M2: a delete the database silently skipped (no delete rule) is caught, and the sign-in is kept', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    logs = quietLogs();
    // Without a "delete own rows" policy Supabase answers 200 with nothing deleted, and the rows stay.
    net = supabase({ rowsReply: (url, options) => json(200, options.method === 'DELETE' ? [] : [{ user_id: ME }]) });
    const res = await call(deleteRequest());
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, 'rows_not_deleted');
    assert.equal(net.count('/admin/'), 0, 'the sign-in is not deleted while data is left');
    assert.equal(net.count(/\/rest\/v1\/\w+\?user_id=/), 2, 'stops at the first table');
});

test('M2: a check that can\'t be read counts as rows left', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    logs = quietLogs();
    net = supabase({ rowsReply: (url, options) => (options.method === 'DELETE' ? json(200, []) : json(500, { message: 'down' })) });
    const res = await call(deleteRequest());
    assert.equal(res.statusCode, 502);
    assert.equal(net.count('/admin/'), 0);
});

test('M3: each Enable Banking connection is ended at the provider (bank consent), before the rows go', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    setEnableBankingKeys();
    net = supabase({ connections: [
        { provider: null, session_id: 'old-row-session' },              // saved before providers were recorded
        { provider: 'enablebanking', session_id: 'eb-session' },
        { provider: 'snaptrade', session_id: 'snap-user' },             // has no endConnection: left alone
        { provider: 'enablebanking', session_id: null }
    ] });
    const res = await call(deleteRequest());
    assert.equal(res.statusCode, 200);
    const ended = net.calls.filter(c => c.url.includes('api.enablebanking.com/sessions/'));
    assert.deepEqual(ended.map(c => c.options.method + ' ' + c.url.split('/sessions/')[1]).sort(),
        ['DELETE eb-session', 'DELETE old-row-session']);
    assert.ok(ended.every(c => /^Bearer /.test(c.options.headers.Authorization) && !c.options.headers.Authorization.includes(SERVICE_KEY)));
    const firstRowDelete = net.calls.findIndex(c => c.options.method === 'DELETE' && c.url.includes('/rest/v1/'));
    assert.ok(net.calls.indexOf(ended[0]) < firstRowDelete && net.calls.indexOf(ended[1]) < firstRowDelete);
    assert.ok(!net.urls().some(u => u.includes('snaptrade')));
});

test('M3: a provider that fails to end a connection never stops the delete (logged only)', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    setEnableBankingKeys();
    logs = quietLogs();
    net = supabase({ connections: [{ provider: 'enablebanking', session_id: 'eb-session' }], sessionReply: () => json(500, { message: 'down' }) });
    const res = await call(deleteRequest());
    assert.equal(res.statusCode, 200);
    assert.equal(net.count('/admin/'), 1);
    assert.ok(logs.logged.some(args => String(args[0]).includes('couldn\'t end a enablebanking connection')));
    assert.ok(!JSON.stringify(res.body).includes('down'));
});

test('M1: every failure says how far it got (code)', async () => {
    logs = quietLogs();
    net = supabase();
    assert.equal((await call(deleteRequest())).body.code, 'nothing_deleted', 'no service key');
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    assert.equal((await call(deleteRequest({}))).body.code, 'nothing_deleted', 'not confirmed');
    net.restore();
    net = supabase({ adminReply: () => json(500, { msg: 'nope' }) });
    assert.equal((await call(deleteRequest())).body.code, 'rows_deleted', 'data gone, sign-in left');
});

test('U7: a failed sign-in delete says so; an already-deleted one (404) counts as done', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    logs = quietLogs();
    net = supabase({ adminReply: () => json(500, { msg: 'nope' }) });
    const failed = await call(deleteRequest());
    assert.equal(failed.statusCode, 502);
    assert.match(failed.body.error, /sign-in couldn't be/);
    net.restore();
    net = supabase({ adminReply: () => json(404, { msg: 'User not found' }) });
    assert.equal((await call(deleteRequest())).statusCode, 200);
});

test('U7: only ' + SERVICE_KEY_FILES.join(' and ') + ' may name the service-role key, never the browser', () => {
    for (const file of SERVICE_KEY_FILES) {
        assert.deepEqual(serviceKeyProblems({ ['api/' + file]: 'process.env.SUPABASE_SERVICE_ROLE_KEY' }), []);
    }
    assert.equal(serviceKeyProblems({ 'api/cron-daily.js': 'process.env.SUPABASE_SERVICE_ROLE_KEY' }).length, 1);
    assert.equal(serviceKeyProblems({ 'api/bank-sync.js': 'process.env.SUPABASE_SERVICE_ROLE_KEY' }).length, 1);
    assert.equal(serviceKeyProblems({ 'js/cloud.js': 'const key = "service_role"' }).length, 1);
    assert.equal(serviceKeyProblems({ 'index.html': '<script>SUPABASE_SERVICE_ROLE_KEY</script>' }).length, 1);
    assert.deepEqual(serviceKeyProblems({ 'js/auth.js': 'const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_x"' }), []);
});
