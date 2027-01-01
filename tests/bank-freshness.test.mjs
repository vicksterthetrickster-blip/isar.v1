// Stale bank data warning (fix 1, 20 Dec 2026).
// In Dec 2026 BankSync's Revolut feed froze (transactions stopped about 9 Dec, balances on 15 Dec)
// while every read still "worked", so Isar said "Updated just now" for 9 days. These tests pin the
// three warnings (bank status, old balanceAsOf, balance moving with no new transactions) and the
// cases that must NOT warn (fresh data, unknown balanceAsOf, a quiet account, other providers).

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { bankStatusOf } from '../isar.v1/api/_provider-banksync.js';
import { getProvider } from '../isar.v1/api/_providers.js';
import bankSync from '../isar.v1/api/bank-sync.js';
import { mockFetch, json, supabaseUsers, supabaseRows, fakeRequest, fakeResponse, quietLogs } from './helpers/api.mjs';
import { loadBrowser, scriptOrder, read, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const HOUR = 3600 * 1000;

// ---------------------------------------------------------------------------------------------
// Server: what BankSync says about the bank
// ---------------------------------------------------------------------------------------------

test('bankStatusOf reads only BankSync\'s documented status values', () => {
    assert.equal(bankStatusOf({ status: 'connected' }), 'connected');
    assert.equal(bankStatusOf({ status: 'Error' }), 'error');
    assert.equal(bankStatusOf({ connectionStatus: { connected: false } }), 'error');
    assert.equal(bankStatusOf({ connectionStatus: { connected: true } }), 'connected');
    assert.equal(bankStatusOf({ connectionStatus: { status: 'error' } }), 'error');
    // Missing or unknown: null, never a false alarm.
    assert.equal(bankStatusOf({}), null);
    assert.equal(bankStatusOf(null), null);
    assert.equal(bankStatusOf({ connectionStatus: { status: 'something-new' } }), null);
});

const OWNER = { id: 'owner-id' };
let net = null;
let logs = null;
beforeEach(() => {
    process.env.ISAR_OWNER_USER_ID = OWNER.id;
    process.env.BANKSYNC_API_KEY = 'bs-test-key';
    logs = quietLogs();
});
afterEach(() => { if (net) net.restore(); logs.restore(); net = null; });

// The adapter remembers /banks for 5 minutes, so every test sees the same bank list.
const BANKS = [
    { id: 'frozen', name: 'Revolut', status: 'error' },
    { id: 'fresh', name: 'CommBank', status: 'connected' },
    { id: 'broken', name: 'Other', connectionStatus: { connected: true } },
    { id: 'sync', name: 'Revolut', status: 'connected' }
];
const account = (id, bankId) => ({ id, bankId, accountName: 'AUD Account', accountType: 'checking', balance: 10, availableBalance: 10, currency: 'AUD' });

function bankSyncRoutes(balanceReplies) {
    return [
        [/banksync\.io\/v1\/banks$/, () => json(200, { success: true, data: BANKS })],
        [/banksync\.io\/v1\/banks\/(\w+)\/accounts\/[\w-]+\/balances$/, url => balanceReplies[url.match(/banks\/(\w+)\//)[1]]()],
        [/banksync\.io\/v1\/banks\/(\w+)\/accounts$/, url => { const id = url.match(/banks\/(\w+)\/accounts/)[1]; return json(200, { success: true, data: [account(id + '-1', id)] }); }]
    ];
}

test('bankFeed: bank status plus balanceAsOf and retrievedAt from one balance request, remembered for an hour', async () => {
    net = mockFetch(bankSyncRoutes({
        frozen: () => json(200, { success: true, data: { balanceAsOf: '2026-12-15T02:00:00Z', retrievedAt: '2026-12-20T01:00:00Z', amount: 10 } })
    }));
    const banksync = getProvider('banksync');
    const feed = await banksync.bankFeed({ connection: { session_id: 'frozen' }, user: OWNER });
    assert.deepEqual(feed, { status: 'error', asOf: '2026-12-15T02:00:00.000Z', retrievedAt: '2026-12-20T01:00:00.000Z' });
    await banksync.bankFeed({ connection: { session_id: 'frozen' }, user: OWNER });
    assert.equal(net.count('/balances'), 1, 'asked once, not on every 5-minute sync (BankSync allows 10 requests a minute)');
});

test('bankFeed: a failed balance request means "unknown" (nulls), not an error', async () => {
    net = mockFetch(bankSyncRoutes({ broken: () => json(500, { success: false, error: 'down' }) }));
    const feed = await getProvider('banksync').bankFeed({ connection: { session_id: 'broken' }, user: OWNER });
    assert.deepEqual(feed, { status: 'connected', asOf: null, retrievedAt: null });
});

test('bank-sync sends the bank\'s feed with each account it read', async () => {
    net = mockFetch([
        supabaseUsers({ owner: OWNER }),
        supabaseRows([{ id: 'c1', provider: 'banksync', bank_name: 'Revolut', bank_country: 'AU', session_id: 'sync',
            accounts: [{ uid: 'sync-1', accountId: 'sync-1', bankId: 'sync', name: 'AUD Account', currency: 'AUD' }] }]),
        ...bankSyncRoutes({ sync: () => json(200, { success: true, data: { balanceAsOf: null, retrievedAt: '2026-12-20T01:00:00Z' } }) })
    ]);
    const res = fakeResponse();
    await bankSync(fakeRequest({ token: 'owner' }), res);
    assert.equal(res.statusCode, 200);
    const entry = res.body.accounts.find(a => a.uid === 'sync-1');
    assert.equal(entry.balance, 10);
    assert.deepEqual(entry.feed, { status: 'connected', asOf: null, retrievedAt: '2026-12-20T01:00:00.000Z' });
});

test('other providers have no bankFeed, so bank-sync sends no feed for them', () => {
    assert.equal(getProvider('enablebanking').bankFeed, undefined);
    assert.equal(getProvider('snaptrade').bankFeed, undefined);
});

// ---------------------------------------------------------------------------------------------
// App: when to warn
// ---------------------------------------------------------------------------------------------

const NOW = new Date(2026, 11, 16, 12, 0).getTime();      // 16 Dec 2026, noon, local time

function revolut(extra) {
    return {
        id: 'banksync-r1', userLinked: true, provider: 'banksync', bankAccountId: 'r1', bankName: 'Revolut', name: 'AUD Account',
        currency: 'AUD', balanceAt: NOW - 5 * 60 * 1000,
        history: [{ date: '2026-12-01', balance: 100 }],
        transactions: [{ id: 't1', date: '2026-12-14', amount: -5, currency: 'AUD' }],
        ...extra
    };
}

const feed = (extra) => ({ status: 'connected', asOf: NOW - 2 * HOUR, retrievedAt: NOW - HOUR, ...extra });
const shorts = (app, acc) => plain(app.bankDataWarnings(acc, NOW)).map(w => w.short);

test('fresh data: no warning, and the row says when the bank\'s data is from', () => {
    const app = loadBrowser(APP_FILES);
    const acc = revolut({ bankFeed: feed() });
    assert.deepEqual(shorts(app, acc), []);
    assert.deepEqual(plain(app.bankTransactionProblems(acc, NOW)), []);
    assert.equal(plain(app.freshnessWords([acc], NOW)).row, 'Bank data from 2h ago');
});

test('BankSync says the bank\'s status is "error": warns for the whole bank', () => {
    const app = loadBrowser(APP_FILES);
    const acc = revolut({ bankFeed: feed({ status: 'error' }) });
    assert.deepEqual(shorts(app, acc), ['Bank connection problem']);
    const problems = plain(app.bankTransactionProblems(acc, NOW));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^Revolut: BankSync reports this bank's connection as "error"/);
    assert.match(problems[0], /BankSync app/);
});

test('balanceAsOf more than 2 days old: "Not updating since <day>"', () => {
    const app = loadBrowser(APP_FILES);
    const asOf = new Date(2026, 11, 13, 9, 0).getTime();     // 3 days before NOW
    const acc = revolut({ bankFeed: feed({ asOf }) });
    assert.deepEqual(shorts(app, acc), ['Not updating since 13 Dec']);
    assert.match(plain(app.bankTransactionProblems(acc, NOW))[0], /^Revolut: the bank hasn't refreshed its data since 13 Dec \(3 days ago\)/);
    // The row turns red with the warning instead of "Updated just now".
    const row = app.rowFreshnessHTML([acc]);
    assert.match(row, /row-stale/);
    assert.match(row, /Not updating since 13 Dec/);
    assert.doesNotMatch(row, /Updated|just now/);
    // Just under 2 days: one missed daily refresh is normal, no warning yet.
    assert.deepEqual(shorts(app, revolut({ bankFeed: feed({ asOf: NOW - 47 * HOUR }) })), []);
});

test('null balanceAsOf is unknown, not stale: no warning on its own', () => {
    const app = loadBrowser(APP_FILES);
    const acc = revolut({ bankFeed: feed({ asOf: null }) });
    assert.deepEqual(shorts(app, acc), []);
    // Without the bank's date, BankSync's answer may be old data: the row says "Checked", not "Updated".
    assert.equal(plain(app.freshnessWords([acc], NOW)).row, 'Checked 5m ago · transactions to 14 Dec');
    assert.equal(plain(app.freshnessWords([acc], NOW)).total, 'Bank balances checked 5m ago');
    // ...unless BankSync itself hasn't read the bank for over 2 days: then the data is at least that old.
    const notRead = revolut({ bankFeed: feed({ asOf: null, retrievedAt: new Date(2026, 11, 12, 8, 0).getTime() }) });
    assert.deepEqual(shorts(app, notRead), ['Not updating since 12 Dec']);
});

test('balance moving with no new transactions: warns (the Revolut freeze, 9-15 Dec)', () => {
    const app = loadBrowser(APP_FILES);
    const acc = revolut({
        bankFeed: feed(),
        transactions: [{ id: 't1', date: '2026-12-09', amount: -20, currency: 'AUD' }],
        history: [
            { date: '2026-12-09', balance: 100 },
            { date: '2026-12-12', balance: 90 },     // within 3 days of the last transaction: not counted
            { date: '2026-12-14', balance: 75 },
            { date: '2026-12-15', balance: 60 }
        ]
    });
    assert.deepEqual(shorts(app, acc), ['No new transactions since 9 Dec']);
    const problem = plain(app.bankTransactionProblems(acc, NOW))[0];
    assert.match(problem, /^Revolut · AUD Account: no new transactions since 9 Dec, but the balance has changed since then/);
    assert.match(problem, /BankSync's transaction sync may be stuck\. Reconnect the bank in the BankSync app/);
});

test('no transaction-gap warning: quiet account, monthly interest, a move within the grace days, worked-out points', () => {
    const app = loadBrowser(APP_FILES);
    const quiet = revolut({
        bankFeed: feed(),
        transactions: [{ id: 't1', date: '2026-10-01', amount: 500, currency: 'AUD' }],
        history: [{ date: '2026-10-01', balance: 500 }, { date: '2026-12-10', balance: 500 }, { date: '2026-12-15', balance: 500 }]
    });
    assert.deepEqual(shorts(app, quiet), [], 'no spending: the balance never moves');

    const interest = revolut({
        bankFeed: feed(),
        transactions: [{ id: 't1', date: '2026-10-01', amount: 500, currency: 'AUD' }],
        history: [{ date: '2026-10-01', balance: 500 }, { date: '2026-11-01', balance: 501 }, { date: '2026-12-01', balance: 502 }]
    });
    assert.deepEqual(shorts(app, interest), [], 'interest moves it once a month, never twice in 14 days');

    const lagging = revolut({
        bankFeed: feed(),
        transactions: [{ id: 't1', date: '2026-12-13', amount: -5, currency: 'AUD' }],
        history: [{ date: '2026-12-13', balance: 100 }, { date: '2026-12-15', balance: 90 }, { date: '2026-12-16', balance: 80 }]
    });
    assert.deepEqual(shorts(app, lagging), [], 'moves within 3 days of the newest transaction: the bank may list them late');

    const worked = revolut({
        bankFeed: feed(),
        transactions: [{ id: 't1', date: '2026-12-01', amount: -5, currency: 'AUD' }],
        history: [{ date: '2026-12-10', balance: 90, fromTransactions: true }, { date: '2026-12-12', balance: 80, fromTransactions: true }, { date: '2026-12-15', balance: 80 }]
    });
    assert.deepEqual(shorts(app, worked), [], 'only balances Isar actually read count, not ones worked out from transactions');

    assert.deepEqual(shorts(app, revolut({ transactions: undefined })), [], 'no transactions read yet');
    assert.deepEqual(shorts(app, revolut({ transactions: [] })), []);
});

test('other providers and old saved accounts: no feed means no warning, and wording is unchanged', () => {
    const app = loadBrowser(APP_FILES);
    const imagin = { id: 'eb-1', userLinked: true, provider: 'enablebanking', bankAccountId: 'eb1', bankName: 'imagin', name: 'Cuenta',
        currency: 'EUR', balanceAt: NOW - 2 * HOUR, history: [{ date: '2026-12-15', balance: 50 }],
        transactions: [{ id: 'x', date: '2026-12-15', amount: -3, currency: 'EUR' }] };
    assert.deepEqual(shorts(app, imagin), []);
    assert.equal(plain(app.freshnessWords([imagin], NOW)).row, 'Updated 2h ago');
    // A BankSync account saved before bankFeed existed, a broken saved value, a typed-in account, a broker.
    assert.deepEqual(shorts(app, revolut()), []);
    assert.deepEqual(shorts(app, revolut({ bankFeed: 'nonsense' })), []);
    assert.deepEqual(shorts(app, { id: 'cash', userLinked: true, name: 'Cash', balance: 5, currency: 'AUD' }), []);
    assert.deepEqual(shorts(app, { id: 'st', userLinked: true, provider: 'snaptrade', bankAccountId: 's1', group: 'investments' }), []);
});

test('readBankFeed turns the server\'s feed into saved times, and copes with missing fields', () => {
    const app = loadBrowser(APP_FILES);
    assert.deepEqual(plain(app.readBankFeed({ status: 'Connected', asOf: '2026-12-15T02:00:00.000Z', retrievedAt: null })),
        { status: 'connected', asOf: Date.parse('2026-12-15T02:00:00.000Z'), retrievedAt: null });
    assert.equal(app.readBankFeed(undefined), null);
    assert.equal(app.readBankFeed('x'), null);
    assert.equal(app.readBankFeed({ status: null, asOf: 'not a date', retrievedAt: 12 }), null);
});

test('a bank read keeps the feed on the account, saves it only when it matters, and drops it when gone', () => {
    const app = loadBrowser(APP_FILES);
    assert.ok(read(app, 'ACCOUNT_FIELDS').includes('bankFeed'), 'saved with the account, so a reload still knows');
    const acc = {};
    assert.equal(app.noteBankFeed(acc, { status: 'connected', asOf: 1000, retrievedAt: 5000 }), true);
    assert.equal(app.noteBankFeed(acc, { status: 'connected', asOf: 1000, retrievedAt: 5000 + HOUR }), false, 'only BankSync\'s read time moved');
    assert.equal(acc.bankFeed.retrievedAt, 5000 + HOUR, 'but memory has the latest');
    assert.equal(app.noteBankFeed(acc, { status: 'error', asOf: 1000, retrievedAt: 5000 + HOUR }), true);
    assert.equal(app.noteBankFeed(acc, null), true);
    assert.equal(acc.bankFeed, undefined);
    assert.equal(app.noteBankFeed(acc, null), false);
});

test('applyIncomingAccount stores the feed from bank-sync, for new and existing accounts', () => {
    const app = loadBrowser(APP_FILES);
    const asOf = '2026-12-15T02:00:00.000Z';
    const incoming = { provider: 'banksync', uid: 'r9', bank: 'Revolut', name: 'AUD Account', currency: 'AUD', balance: 10,
        feed: { status: 'connected', asOf, retrievedAt: asOf } };
    assert.equal(app.applyIncomingAccount(incoming), 'changed');
    const saved = read(app, 'ACCOUNTS').find(a => a.bankAccountId === 'r9');
    assert.equal(saved.bankFeed.asOf, Date.parse(asOf));
    assert.equal(app.applyIncomingAccount({ ...incoming, feed: { ...incoming.feed, status: 'error' } }), 'changed');
    assert.equal(saved.bankFeed.status, 'error');
    // A provider that sends no feed (or stops sending it): the old one is dropped, not kept forever.
    assert.equal(app.applyIncomingAccount({ ...incoming, feed: undefined }), 'changed');
    assert.equal(saved.bankFeed, undefined);
});

// ---------------------------------------------------------------------------------------------
// The tightened transaction-gap rule (31 Dec): BankSync's Revolut transactions stopped on 24 Dec
// while its balance kept updating, and the old rule (two moves, all 3+ days after the newest
// transaction) stayed quiet. A move counts only when the balance point BEFORE it is from a day
// after the newest transaction, so no listed transaction can explain it.
// ---------------------------------------------------------------------------------------------

const DEC31 = new Date(2026, 11, 31, 12, 0).getTime();     // 31 Dec 2026, noon, local time
const gapShorts = (app, acc) => plain(app.bankDataWarnings(acc, DEC31)).map(w => w.short);

function revolutEur(extra) {
    return revolut({ bankAccountId: 'eur', name: 'EUR Account', currency: 'EUR', balanceAt: DEC31 - 5 * 60 * 1000,
        bankFeed: { status: 'connected', asOf: null, retrievedAt: null }, ...extra });
}

test('the 24 Dec freeze: balance keeps moving, transactions stop at 24 Dec: warns, and the row says how far they go', () => {
    const app = loadBrowser(APP_FILES);
    const acc = revolutEur({
        transactions: [{ id: 'a', date: '2026-12-22', amount: -22.11, currency: 'EUR' }, { id: 'b', date: '2026-12-24', amount: -24.96, currency: 'EUR' }],
        history: [
            { date: '2026-12-20', balance: 120 },
            { date: '2026-12-24', balance: 84.5 },      // the newest transaction's own day: may include it
            { date: '2026-12-26', balance: 80 },        // first move with nothing listed after it
            { date: '2026-12-27', balance: 75.2 },      // seen 4 days ago: it should be listed by now
            { date: '2026-12-30', balance: 62.58 }
        ]
    });
    assert.deepEqual(gapShorts(app, acc), ['No new transactions since 24 Dec']);
    const problem = plain(app.bankTransactionProblems(acc, DEC31)).find(p => /no new transactions/.test(p));
    assert.match(problem, /^Revolut · EUR Account: no new transactions since 24 Dec, but the balance has changed since then/);
    assert.match(problem, /Reconnect the bank in the BankSync app/);
    assert.match(app.rowFreshnessHTML([acc]), /row-stale.*No new transactions since 24 Dec/);
    // Without the warning (healthy), the row says "Checked …" plus the newest transaction's day.
    const healthy = revolutEur({ transactions: [{ id: 'c', date: '2026-12-30', amount: -3, currency: 'EUR' }], history: [{ date: '2026-12-30', balance: 50 }] });
    assert.equal(plain(app.freshnessWords([healthy], DEC31)).row, 'Checked 5m ago · transactions to 30 Dec');
});

test('one unexplained move warns only once it is more than 3 days old (a pending payment settles first)', () => {
    const app = loadBrowser(APP_FILES);
    const tx = [{ id: 'a', date: '2026-12-20', amount: -5, currency: 'EUR' }];
    const old = revolutEur({ transactions: tx, history: [{ date: '2026-12-21', balance: 90 }, { date: '2026-12-27', balance: 70 }] });
    assert.deepEqual(gapShorts(app, old), ['No new transactions since 20 Dec']);
    const recent = revolutEur({ transactions: tx, history: [{ date: '2026-12-21', balance: 90 }, { date: '2026-12-30', balance: 70 }] });
    assert.deepEqual(gapShorts(app, recent), [], 'seen yesterday: the payment may still be pending, so no alarm yet');
});

test('idle pockets stay quiet: no transactions, or old ones with a balance that never moves (Revolut THB and AUD)', () => {
    const app = loadBrowser(APP_FILES);
    const thb = revolutEur({ bankAccountId: 'thb', name: 'THB Account', currency: 'THB', transactions: [], history: [{ date: '2026-11-20', balance: 0.19 }] });
    assert.deepEqual(gapShorts(app, thb), []);
    const aud = revolutEur({ bankAccountId: 'aud', name: 'AUD Account', currency: 'AUD',
        transactions: [{ id: 'z', date: '2026-11-02', amount: -10, currency: 'AUD' }],
        history: [{ date: '2026-11-02', balance: 0.91 }, { date: '2026-11-20', balance: 0.91 }] });
    assert.deepEqual(gapShorts(app, aud), []);
});

test('a healthy account stays quiet, even when Isar sees balance changes a day late and today\'s payment is pending', () => {
    const app = loadBrowser(APP_FILES);
    const flowing = revolutEur({
        transactions: [{ id: 'a', date: '2026-12-25', amount: -5, currency: 'EUR' }, { id: 'b', date: '2026-12-27', amount: -7, currency: 'EUR' },
            { id: 'c', date: '2026-12-29', amount: -4, currency: 'EUR' }],
        history: [
            { date: '2026-12-26', balance: 95 },       // 25 Dec's payment, seen the next day
            { date: '2026-12-28', balance: 88 },       // 27 Dec's, seen the next day
            { date: '2026-12-30', balance: 84 },       // 29 Dec's, seen the next day
            { date: '2026-12-31', balance: 80 }        // today's payment: still pending, not listed yet
        ]
    });
    assert.deepEqual(gapShorts(app, flowing), []);
});
