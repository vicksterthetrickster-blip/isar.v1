// Enable Banking adapter (api/_provider-enablebanking.js) and the endpoints that use it.
//   S1   an account uid must belong to the connection's approved session before it's read
//   F3   a list cut short by the page limit says `truncated: true`
//   F9   the app's own "today" (`to`) is passed on as date_to
//   F10  a missing credit/debit marker is never guessed
//   V5   every request has a timeout

import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getProvider } from '../isar.v1/api/_providers.js';
import { toIsarTransaction } from '../isar.v1/api/_provider-enablebanking.js';
import bankSync from '../isar.v1/api/bank-sync.js';
import bankTransactions from '../isar.v1/api/bank-transactions.js';
import { mockFetch, json, supabaseUsers, supabaseRows, fakeRequest, fakeResponse, setEnableBankingKeys, quietLogs } from './helpers/api.mjs';

const eb = getProvider('enablebanking');
const ME = { id: 'u1' };
const CONNECTION = { id: 'c1', provider: 'enablebanking', bank_name: 'imagin', bank_country: 'ES', session_id: 'sess-mine', accounts: [{ uid: 'acct-mine', currency: 'EUR' }, { uid: 'acct-mine-2', currency: 'EUR' }] };

let net = null;
let logs = null;
before(setEnableBankingKeys);
afterEach(() => { if (net) net.restore(); if (logs) logs.restore(); net = logs = null; });

const session = (uids, status = 'AUTHORIZED') => [/\/sessions\/sess-mine$/, () => json(200, { status, accounts: uids })];
const balances = [/\/accounts\/[^/]+\/balances$/, () => json(200, { balances: [{ balance_type: 'CLAV', balance_amount: { amount: '12.50', currency: 'EUR' } }] })];

// --- S1 ---
test('S1: an account in the connection\'s session is read', async () => {
    net = mockFetch([session(['acct-mine', 'acct-mine-2']), balances]);
    const result = await eb.getBalance({ connection: CONNECTION, account: CONNECTION.accounts[0], request: fakeRequest() });
    assert.equal(result.balance, 12.5);
});

test('S1: an account uid pasted into the row but not in its session is refused, and never read', async () => {
    logs = quietLogs();
    net = mockFetch([session(['acct-mine']), balances, [/\/transactions/, () => json(200, { transactions: [] })]]);
    const someoneElses = { uid: 'acct-of-someone-else' };
    await assert.rejects(eb.getBalance({ connection: CONNECTION, account: someoneElses, request: fakeRequest() }), { code: 'account_not_in_session', status: 403 });
    await assert.rejects(eb.getTransactions({ connection: CONNECTION, account: someoneElses, from: '2026-11-01', request: fakeRequest() }), { code: 'account_not_in_session' });
    assert.equal(net.count('/balances'), 0);
    assert.equal(net.count('/transactions'), 0);
});

test('S1: a row with no session id is refused', async () => {
    net = mockFetch([balances]);
    await assert.rejects(eb.getBalance({ connection: { ...CONNECTION, session_id: null }, account: CONNECTION.accounts[0], request: fakeRequest() }), { status: 403 });
    assert.equal(net.calls.length, 0);
});

test('S1: an ended session reads as consent_expired', async () => {
    net = mockFetch([session(['acct-mine'], 'EXPIRED'), balances]);
    await assert.rejects(eb.getBalance({ connection: CONNECTION, account: CONNECTION.accounts[0], request: fakeRequest() }), { message: 'consent_expired' });
    assert.equal(net.count('/balances'), 0);
});

test('S1: session accounts given as objects ({ uid }) are understood too', async () => {
    net = mockFetch([session([{ uid: 'acct-mine' }]), balances]);
    const result = await eb.getBalance({ connection: CONNECTION, account: CONNECTION.accounts[0], request: fakeRequest() });
    assert.equal(result.currency, 'EUR');
});

test('S1: bank-sync asks for the session once per request, and reports a foreign uid per account', async () => {
    logs = quietLogs();
    const row = { ...CONNECTION, accounts: [...CONNECTION.accounts, { uid: 'acct-of-someone-else' }] };
    net = mockFetch([supabaseUsers({ me: ME }), supabaseRows([row]), session(['acct-mine', 'acct-mine-2']), balances]);
    const res = fakeResponse();
    await bankSync(fakeRequest({ token: 'me' }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(net.count('/sessions/'), 1);
    assert.equal(net.count('/balances'), 2);
    assert.equal(res.body.accounts[0].balance, 12.5);
    assert.equal(res.body.accounts[2].error, 'That account isn\'t part of this bank connection. Connect the bank again.');
});

// --- F3 / F9 ---
test('F3: a list that hits the 20-page limit says truncated; a finished one doesn\'t', async () => {
    let pages = 0;
    net = mockFetch([session(['acct-mine']), [/\/transactions/, () => {
        pages++;
        return json(200, { transactions: [{ credit_debit_indicator: 'DBIT', booking_date: '2026-11-01', transaction_amount: { amount: '1', currency: 'EUR' }, entry_reference: 'p' + pages }], continuation_key: 'more' });
    }]]);
    const cut = await eb.getTransactions({ connection: CONNECTION, account: CONNECTION.accounts[0], from: '2026-01-01', request: fakeRequest() });
    assert.equal(pages, 20);
    assert.equal(cut.truncated, true);
    assert.equal(cut.transactions.length, 20);
    net.restore();

    net = mockFetch([session(['acct-mine']), [/\/transactions/, () => json(200, { transactions: [] })]]);
    const whole = await eb.getTransactions({ connection: CONNECTION, account: CONNECTION.accounts[0], from: '2026-01-01', request: fakeRequest() });
    assert.equal(whole.truncated, false);
});

test('F9: the app\'s own date is sent as date_to; without it, no end date is sent', async () => {
    net = mockFetch([session(['acct-mine']), [/\/transactions/, () => json(200, { transactions: [] })]]);
    await eb.getTransactions({ connection: CONNECTION, account: CONNECTION.accounts[0], from: '2026-11-01', to: '2026-11-22', request: fakeRequest() });
    await eb.getTransactions({ connection: CONNECTION, account: CONNECTION.accounts[0], from: '2026-11-01', request: fakeRequest() });
    const urls = net.urls().filter(u => u.includes('/transactions'));
    assert.match(urls[0], /date_from=2026-11-01&date_to=2026-11-22/);
    assert.doesNotMatch(urls[1], /date_to/);
});

// --- F10 ---
const tx = (fields) => ({ booking_date: '2026-11-20', entry_reference: 'r1', ...fields });

test('F10: the CRDT/DBIT marker decides the direction', () => {
    assert.equal(toIsarTransaction(tx({ credit_debit_indicator: 'CRDT', transaction_amount: { amount: '5.00', currency: 'EUR' } }), 0).amount, 5);
    assert.equal(toIsarTransaction(tx({ credit_debit_indicator: 'DBIT', transaction_amount: { amount: '5.00', currency: 'EUR' } }), 0).amount, -5);
});

test('F10: no marker, but a signed amount: the sign decides', () => {
    assert.equal(toIsarTransaction(tx({ transaction_amount: { amount: '-7.25', currency: 'EUR' } }), 0).amount, -7.25);
    assert.equal(toIsarTransaction(tx({ transaction_amount: { amount: '+7.25', currency: 'EUR' } }), 0).amount, 7.25);
});

test('F10: no marker and an unsigned amount is a problem, not guessed as spending', () => {
    const result = toIsarTransaction(tx({ transaction_amount: { amount: '19.99', currency: 'EUR' } }), 0);
    assert.equal(result.amount, undefined);
    assert.match(result.problem, /2026-11-20 · 19\.99 EUR/);
});

test('F10: getTransactions keeps the readable ones and lists the problem in `skipped`', async () => {
    net = mockFetch([session(['acct-mine']), [/\/transactions/, () => json(200, { transactions: [
        tx({ credit_debit_indicator: 'DBIT', transaction_amount: { amount: '3', currency: 'EUR' } }),
        tx({ entry_reference: 'r2', transaction_amount: { amount: '19.99', currency: 'EUR' } })
    ] })]]);
    const result = await eb.getTransactions({ connection: CONNECTION, account: CONNECTION.accounts[0], from: '2026-11-01', request: fakeRequest() });
    assert.deepEqual(result.transactions.map(t => t.amount), [-3]);
    assert.equal(result.skipped.length, 1);
});

// --- V5 ---
test('V5: every Enable Banking request has a timeout', async () => {
    net = mockFetch([session(['acct-mine']), balances]);
    await eb.getBalance({ connection: CONNECTION, account: CONNECTION.accounts[0], request: fakeRequest() });
    assert.ok(net.calls.length >= 2);
    assert.ok(net.calls.every(c => c.options.signal instanceof AbortSignal));
});

test('V5/S7: a bank that doesn\'t answer gives a plain message', async () => {
    logs = quietLogs();
    net = mockFetch([[/enablebanking/, () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); }]]);
    await assert.rejects(eb.getBalance({ connection: CONNECTION, account: CONNECTION.accounts[0], request: fakeRequest() }), { message: 'The bank didn\'t answer (timed out).' });
});

// --- The bank-transactions endpoint ---
function transactionsRequest(query) {
    return fakeRequest({ token: 'me', query: { provider: 'enablebanking', uid: 'acct-mine', from: '2026-11-01', ...query } });
}

test('F3/F9: bank-transactions always answers `truncated` (a boolean) and passes `to` on', async () => {
    net = mockFetch([supabaseUsers({ me: ME }), supabaseRows([CONNECTION]), session(['acct-mine']), [/\/transactions/, () => json(200, { transactions: [] })]]);
    const res = fakeResponse();
    await bankTransactions(transactionsRequest({ to: '2026-11-22' }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, from: '2026-11-01', to: '2026-11-22', transactions: [], truncated: false, skipped: [] });
    assert.ok(net.urls().some(u => u.includes('date_to=2026-11-22')));
});

test('F9: bank-transactions refuses a `to` that isn\'t a real day on or after `from`', async () => {
    net = mockFetch([supabaseUsers({ me: ME })]);
    for (const to of ['2026-13-01', '2026-02-30', 'tomorrow', '2026-10-31']) {
        const res = fakeResponse();
        await bankTransactions(transactionsRequest({ to }), res);
        assert.equal(res.statusCode, 400, to);
    }
});

test('S7: a provider\'s internal detail is logged, and the browser gets a plain message', async () => {
    logs = quietLogs();
    net = mockFetch([supabaseUsers({ me: ME }), supabaseRows([CONNECTION]), session(['acct-mine']),
        [/\/transactions/, () => json(500, { message: 'internal: aspsp gateway 10.0.0.7 failed' })]]);
    const res = fakeResponse();
    await bankTransactions(transactionsRequest({}), res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.error, 'Couldn\'t read this account\'s transactions. Try again shortly.');
    assert.ok(logs.logged.some(args => String(args[1] && args[1].message).includes('10.0.0.7')));
});

test('S1: bank-transactions refuses a uid that isn\'t in the session (403)', async () => {
    logs = quietLogs();
    const row = { ...CONNECTION, accounts: [{ uid: 'acct-of-someone-else' }] };
    net = mockFetch([supabaseUsers({ me: ME }), supabaseRows([row]), session(['acct-mine'])]);
    const res = fakeResponse();
    await bankTransactions(transactionsRequest({ uid: 'acct-of-someone-else' }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(net.count('/transactions'), 0);
});

// --- 13 Dec: each transaction keeps its currency, so the app can tell a mixed list ---
test('each transaction says its currency (or null when the bank didn\'t)', () => {
    assert.equal(toIsarTransaction(tx({ credit_debit_indicator: 'DBIT', transaction_amount: { amount: '5.00', currency: 'thb' } }), 0).currency, 'THB');
    assert.equal(toIsarTransaction(tx({ credit_debit_indicator: 'DBIT', transaction_amount: { amount: '5.00' } }), 0).currency, null);
});
