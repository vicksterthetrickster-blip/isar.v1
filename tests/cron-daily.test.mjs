// The once-a-day server job (api/cron-daily.js): it reads every connected account's balance
// with nobody signed in and saves one daily_snapshots row per person per day.
// What's proven here:
//   - only Vercel's scheduler gets in (CRON_SECRET), and with no secret or no service-role key
//     it refuses to run at all, without touching the database or any bank
//   - one row per person, with the app's account ids, per-currency totals in whole cents, and no
//     names, account numbers or tokens; nothing is written to user_data or bank_connections
//   - one person failing never stops the others; an ended consent is skipped, not retried
//   - background reads (no Psu-* headers), at most one per person per day, inside the time limit
//   - the answer and the logs hold counts only

import { test, afterEach } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import handler, { runDaily, totalsByCurrency, dailyOrder, snapshotRow, ROWS_PER_PERSON, CONNECTIONS_PER_PERSON, ACCOUNTS_PER_PERSON } from '../isar.v1/api/cron-daily.js';
import { errorKind as reasonOf } from '../isar.v1/api/_server.js';
import { mockFetch, json, fakeRequest, fakeResponse, setEnableBankingKeys } from './helpers/api.mjs';

const SECRET = 'test-cron-secret-that-is-long-enough-0123456789';
const SERVICE_KEY = 'test-service-role-key';
const TODAY = new Date().toISOString().slice(0, 10);
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const D = '00000000-0000-4000-8000-00000000000d';
const FUTURE = new Date(Date.now() + 30 * 864e5).toISOString();
const PAST = new Date(Date.now() - 864e5).toISOString();

setEnableBankingKeys();
let net = null;
let logs = null;
afterEach(() => {
    if (net) net.restore();
    if (logs) logs.restore();
    net = null;
    logs = null;
    delete process.env.CRON_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

// Collects console.log / error / warn so a test can check nothing private was logged.
function captureLogs() {
    const lines = [];
    const saved = { log: console.log, error: console.error, warn: console.warn };
    for (const name of Object.keys(saved)) console[name] = (...args) => lines.push(args.map(a => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    return { text: () => lines.join('\n'), restore: () => Object.assign(console, saved) };
}

const connection = (id, userId, accounts, extra = {}) => ({ id, user_id: userId, provider: 'enablebanking', session_id: 'sess-' + id, accounts, valid_until: FUTURE, ...extra });

// A: two good accounts. B: consent ran out (valid_until in the past). C: the bank fails.
// D: already has today's row. E (owner-only BankSync, not the owner): refused without a call.
const CONNECTIONS = [
    connection('c-a', A, [{ uid: 'acc-a1', currency: 'EUR' }, { uid: 'acc-a2', currency: 'EUR' }]),
    connection('c-b', B, [{ uid: 'acc-b1', currency: 'EUR' }], { valid_until: PAST }),
    connection('c-c', C, [{ uid: 'acc-c1', currency: 'EUR' }]),
    connection('c-d', D, [{ uid: 'acc-d1', currency: 'EUR' }]),
    connection('c-e', C, [{ uid: 'bs-1', currency: 'AUD', bankId: 'bank-1' }], { provider: 'banksync' })
];
const BALANCES = { 'acc-a1': '0.10', 'acc-a2': '0.20' };

// A pretend Supabase + Enable Banking. `claimed`: days already in cron_runs.
// `rows`: every bank_connections row (default CONNECTIONS); per-person reads honour `limit`.
function world({ saveFails = [], claimed = new Set(), rows = CONNECTIONS } = {}) {
    const writes = [];
    const pageOf = (url, list) => {
        const limit = Number(url.match(/limit=(\d+)/)[1]), offset = Number((url.match(/offset=(\d+)/) || [])[1] || 0);
        return list.slice(offset, offset + limit);
    };
    return {
        writes,
        claimed,
        net: mockFetch([
            [/rest\/v1\/cron_runs$/, (url, options) => {
                const { job, day } = JSON.parse(options.body);
                if (claimed.has(job + ':' + day)) return json(409, { code: '23505', message: 'duplicate key' });
                claimed.add(job + ':' + day);
                return new Response(null, { status: 201 });
            }],
            [/rest\/v1\/cron_runs\?job=eq\./, () => new Response(null, { status: 204 })],
            [/rest\/v1\/bank_connections\?select=user_id/, url => json(200, pageOf(url, rows.map(r => ({ user_id: r.user_id })))) ],
            [/rest\/v1\/bank_connections\?user_id=eq\./, url => {
                const id = url.match(/user_id=eq\.([^&]+)/)[1];
                return json(200, pageOf(url, rows.filter(r => r.user_id === id)));
            }],
            [/rest\/v1\/daily_snapshots\?day=eq\./, url => json(200, pageOf(url, [{ user_id: D }]))],
            [/rest\/v1\/daily_snapshots\?on_conflict=user_id,day/, (url, options) => {
                const row = JSON.parse(options.body);
                if (saveFails.includes(row.user_id)) return json(500, { code: 'XX000', message: 'boom for ' + row.user_id });
                writes.push({ row, options });
                return new Response(null, { status: 201 });
            }],
            [/rest\/v1\/daily_snapshots\?day=lt\./, () => new Response(null, { status: 204 })],
            [/api\.enablebanking\.com\/sessions\/sess-c-a$/, () => json(200, { status: 'AUTHORIZED', accounts: ['acc-a1', 'acc-a2'] })],
            [/api\.enablebanking\.com\/sessions\/sess-c-c$/, () => json(200, { status: 'AUTHORIZED', accounts: ['acc-c1'] })],
            [/api\.enablebanking\.com\/accounts\/acc-c1\/balances/, () => json(500, { message: 'bank down for acc-c1' })],
            [/api\.enablebanking\.com\/accounts\/([^/]+)\/balances/, url => {
                const uid = url.match(/accounts\/([^/]+)\/balances/)[1];
                return json(200, { balances: [{ balance_type: 'CLBD', balance_amount: { amount: BALANCES[uid], currency: 'EUR' } }] });
            }]
        ])
    };
}

const cronRequest = (auth = 'Bearer ' + SECRET) => fakeRequest({ headers: auth ? { authorization: auth } : {} });

async function call(request) {
    const res = fakeResponse();
    await handler(request, res);
    return res;
}

test('refuses to run without a CRON_SECRET (fail closed), and touches nothing', async () => {
    net = mockFetch([]);                    // any request at all fails the test
    logs = captureLogs();
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const res = await call(cronRequest('Bearer '));
    assert.equal(res.statusCode, 503);
    process.env.CRON_SECRET = 'too-short';
    assert.equal((await call(cronRequest('Bearer too-short'))).statusCode, 503, 'a short secret counts as none');
    assert.equal(net.calls.length, 0);
});

test('refuses a wrong, missing or differently-shaped secret', async () => {
    net = mockFetch([]);
    process.env.CRON_SECRET = SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    for (const auth of [null, 'Bearer wrong', SECRET, 'Bearer ' + SECRET + 'x', 'bearer ' + SECRET, 'Bearer ' + SECRET.slice(0, -1)]) {
        const res = await call(cronRequest(auth));
        assert.equal(res.statusCode, 401, String(auth));
        assert.deepEqual(Object.keys(res.body), ['ok', 'error']);
    }
    assert.equal(net.calls.length, 0);
});

test('refuses to run without the service-role key, and touches nothing', async () => {
    net = mockFetch([]);
    logs = captureLogs();
    process.env.CRON_SECRET = SECRET;
    const res = await call(cronRequest());
    assert.equal(res.statusCode, 503);
    assert.equal(net.calls.length, 0);
});

test('saves one row per person; one failure does not stop the others; answer and logs hold counts only', async () => {
    process.env.CRON_SECRET = SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const w = world();
    net = w.net;
    logs = captureLogs();
    const res = await call(cronRequest());

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
        ok: true, day: TODAY, people: 4, alreadyDone: 1, saved: 1, nothingRead: 2, failed: 0, skippedForTime: 0,
        accountsRead: 2, accountsFailed: 2, needsReapproval: 1, connectionsOverLimit: 0, overCap: 0
    });

    // A's row: the app's account ids, balances as the bank sent them, totals in whole cents.
    assert.equal(w.writes.length, 1);
    assert.deepEqual(w.writes[0].row, {
        user_id: A, day: TODAY,
        balances: { 'enablebanking-acc-a1': 0.1, 'enablebanking-acc-a2': 0.2 },
        totals: { EUR: 0.3 },
        accounts_read: 2, accounts_failed: 0, needs_reapproval: 0
    });
    assert.match(w.writes[0].options.headers.Prefer, /resolution=merge-duplicates/);

    // Only daily_snapshots is written; user_data and bank_connections are never written.
    const writesTo = net.calls.filter(c => (c.options.method || 'GET') !== 'GET' && /supabase\.co/.test(c.url)).map(c => c.url.split('/rest/v1/')[1].split('?')[0]);
    assert.deepEqual([...new Set(writesTo)].sort(), ['cron_runs', 'daily_snapshots'], 'its own claim, and the snapshots');
    assert.equal(net.count('user_data'), 0);

    // The database is used with the service-role key; banks never see it.
    net.calls.filter(c => /supabase\.co\/rest/.test(c.url)).forEach(c => assert.equal(c.options.headers.apikey, SERVICE_KEY));
    net.calls.filter(c => /enablebanking/.test(c.url)).forEach(c => {
        assert.ok(!JSON.stringify(c.options.headers).includes(SERVICE_KEY));
        assert.ok(!Object.keys(c.options.headers).some(h => /^psu-/i.test(h)), 'a background read: no Psu-* headers');
    });

    // D already had today's row; B's consent ran out; E's BankSync isn't allowed for C: no calls.
    assert.equal(net.count('acc-d1'), 0);
    assert.equal(net.count('sess-c-b'), 0);
    assert.equal(net.count('banksync'), 0);
    // C's bank failed once: asked once, not retried.
    assert.equal(net.count('accounts/acc-c1/balances'), 1);

    // Nothing private in the answer or the logs.
    const said = JSON.stringify(res.body) + '\n' + logs.text();
    for (const secret of [A, B, C, D, 'acc-a1', 'acc-c1', 'sess-', '0.1', '0.3', SECRET, SERVICE_KEY, 'bank down']) {
        assert.ok(!said.includes(secret), 'must not say ' + secret);
    }
});

test('a database refusal for one person is counted, and the others are still saved', async () => {
    const w = world({ saveFails: [A] });
    net = w.net;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    logs = captureLogs();
    const extra = connection('c-f', '00000000-0000-4000-8000-00000000000f', [{ uid: 'acc-a1', currency: 'EUR' }], { session_id: 'sess-c-a' });
    CONNECTIONS.push(extra);
    try {
        const summary = await runDaily({ day: TODAY, deadline: Date.now() + 60000 });
        assert.equal(summary.failed, 1);
        assert.equal(summary.saved, 1);
        assert.equal(w.writes[0].row.user_id, extra.user_id);
        assert.ok(!logs.text().includes(A) && !logs.text().includes('boom'));
        assert.match(logs.text(), /Error 500 XX000/);
    } finally {
        CONNECTIONS.pop();
    }
});

test('no bank read starts once the time is up; those people are counted, not lost silently', async () => {
    const w = world();
    net = w.net;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const summary = await runDaily({ day: TODAY, deadline: Date.now() - 1 });
    assert.equal(summary.skippedForTime, 3);
    assert.equal(summary.saved, 0);
    assert.equal(net.count('enablebanking'), 0);
});

test('totals: each currency on its own, in whole minor units (no floating-point dust)', () => {
    assert.deepEqual(totalsByCurrency([
        { currency: 'EUR', balance: 0.1 }, { currency: 'EUR', balance: 0.2 },
        { currency: 'JPY', balance: 1500 }, { currency: 'JPY', balance: 2 },
        { currency: 'KWD', balance: 1.001 }, { currency: 'KWD', balance: 2.002 },
        { currency: 'AUD', balance: -10.05 }, { currency: 'AUD', balance: 5 }
    ]), { AUD: -5.05, EUR: 0.3, JPY: 1502, KWD: 3.003 });
    assert.deepEqual(totalsByCurrency([]), {});
});

test('the saved row holds only balances, totals and counts', () => {
    const row = snapshotRow(A, TODAY, { balances: { 'enablebanking-x': 1 }, entries: [{ currency: 'EUR', balance: 1 }], accountsRead: 1, accountsFailed: 0, needsReapproval: 0 });
    assert.deepEqual(Object.keys(row).sort(), ['accounts_failed', 'accounts_read', 'balances', 'day', 'needs_reapproval', 'totals', 'user_id']);
});

test('the order people are read in changes from day to day, and nobody is dropped', () => {
    const ids = Array.from({ length: 20 }, (_, i) => '00000000-0000-4000-8000-0000000000' + String(i).padStart(2, '0'));
    const one = dailyOrder(ids, '2026-12-13');
    assert.deepEqual([...one].sort(), [...ids].sort());
    assert.deepEqual(dailyOrder(ids, '2026-12-13'), one, 'the same day gives the same order');
    assert.notDeepEqual(dailyOrder(ids, '2026-12-14'), one);
});

test('log lines name the kind of failure, never its message', () => {
    const error = Object.assign(new Error('Revolut account GB00REVO123 refused'), { status: 403 });
    assert.equal(reasonOf(error), 'Error 403');
    assert.equal(reasonOf(Object.assign(new Error('x'), { cause: { name: 'TimeoutError' } })), 'Error TimeoutError');
});

// --- Security review fixes (13 Dec, .claude/constible/reports/2026-12-13-daily-snapshots-security.md) ---

test('finding 2: a second delivery of the same day claims nothing and reads no bank', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const w = world();
    net = w.net;
    const first = await runDaily({ day: TODAY, deadline: Date.now() + 60000 });
    assert.equal(first.saved, 1);
    const bankCalls = net.count('enablebanking');
    const second = await runDaily({ day: TODAY, deadline: Date.now() + 60000 });
    assert.deepEqual(second, { alreadyRan: true });
    assert.equal(net.count('enablebanking'), bankCalls, 'no bank was asked again');
    assert.equal(w.writes.length, 1);
    // Both runs at the same moment: only one wins the claim.
    net.restore();
    net = world().net;
    const results = await Promise.all([runDaily({ day: TODAY, deadline: Date.now() + 60000 }), runDaily({ day: TODAY, deadline: Date.now() + 60000 })]);
    assert.equal(results.filter(r => r.alreadyRan).length, 1);
});

test('finding 2: the "already done" list is read in pages, not cut off at 1,000', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const many = Array.from({ length: 2500 }, (_, i) => connection('m' + i, '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), [], {}));
    const w = world({ rows: many });
    net = w.net;
    const summary = await runDaily({ day: TODAY, deadline: Date.now() - 1 });
    assert.equal(summary.people, 2500, 'every person found across 3 pages');
    assert.ok(net.count('select=user_id&order=user_id&limit=1000&offset=2000') === 1);
});

test('finding 1: one person\'s rows, connections and accounts are capped, and the rest is counted', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const accounts = n => Array.from({ length: n }, (_, i) => ({ uid: 'acc-a1', currency: 'EUR', i }));
    // 60 rows, each with 3 accounts that Enable Banking says belong to the session.
    const flood = Array.from({ length: 60 }, (_, i) => connection('c-a', A, accounts(3), { id: 'flood-' + i }));
    const w = world({ rows: flood });
    net = w.net;
    const summary = await runDaily({ day: TODAY, deadline: Date.now() + 60000 });
    const rowsAsked = net.calls.filter(c => /bank_connections\?user_id=eq\./.test(c.url));
    assert.equal(rowsAsked.length, 1);
    assert.match(rowsAsked[0].url, new RegExp('limit=' + (ROWS_PER_PERSON + 1) + '$'));
    const balanceReads = net.count('/balances');
    assert.ok(balanceReads <= ACCOUNTS_PER_PERSON, 'at most ' + ACCOUNTS_PER_PERSON + ' accounts read, got ' + balanceReads);
    assert.ok(Math.ceil(balanceReads / 3) <= CONNECTIONS_PER_PERSON);
    assert.ok(summary.overCap > 0);
    assert.equal(summary.accountsRead, balanceReads);
});

test('finding 1: one person\'s connections are read one after another, not all at once', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    const rows = Array.from({ length: 5 }, (_, i) => connection('c-a', A, [{ uid: 'acc-a1', currency: 'EUR' }], { id: 'seq-' + i }));
    let open = 0, most = 0;
    const w = world({ rows });
    net = w.net;
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        if (!String(url).includes('/balances')) return original(url, options);
        open++; most = Math.max(most, open);
        await new Promise(resolve => setTimeout(resolve, 5));
        open--;
        return original(url, options);
    };
    try {
        await runDaily({ day: TODAY, deadline: Date.now() + 60000 });
    } finally {
        globalThis.fetch = original;
    }
    assert.equal(most, 1);
});

test('finding 3: provider files log the kind of a failure only, never an error object or an account id', () => {
    const API = new URL('../isar.v1/api/', import.meta.url);
    for (const file of readdirSync(API).filter(f => /^_provider-.*\.js$/.test(f))) {
        const code = readFileSync(new URL(file, API), 'utf8');
        for (const call of code.match(/console\.(log|warn|error)\([^;]*\);/g) || []) {
            assert.ok(!/\b(uid|accountId|session_id|connection\.id)\b/.test(call), file + ': ' + call);
            assert.ok(!/,\s*(e|err|error)\s*\)\s*;$/.test(call), file + ' logs a whole error object: ' + call);
        }
    }
});
