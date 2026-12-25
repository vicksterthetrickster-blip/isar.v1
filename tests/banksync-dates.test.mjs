// BankSync: which day a transaction is shown on (25 Dec), and the raw transactions on the
// "What BankSync sends" screen.
// Booked Revolut payments showed 1-2 days late: BankSync's `date` is the day a payment SETTLED.
// `authorizedDate` (the day you paid) is now used when BankSync sends it, `date` otherwise.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as banksyncModule from '../isar.v1/api/_provider-banksync.js';
import { getProvider } from '../isar.v1/api/_providers.js';
import { mockFetch, json } from './helpers/api.mjs';
import { loadBrowser, scriptOrder, plain } from './helpers/load-browser.mjs';

const OWNER = { id: 'owner-id' };
const banksync = getProvider('banksync');
const day = tx => banksyncModule.transactionDate(tx);

let net = null;
beforeEach(() => {
    process.env.ISAR_OWNER_USER_ID = OWNER.id;
    process.env.BANKSYNC_API_KEY = 'bs-test-key';
});
afterEach(() => { if (net) net.restore(); net = null; });

// --- The date rule ---

test('dates: authorizedDate (the day you paid) wins over date (the day it settled)', () => {
    // The Bolt ride paid 15 Dec that Isar showed on 17 Dec.
    assert.equal(day({ date: '2026-12-17', authorizedDate: '2026-12-15' }), '2026-12-15');
});

test('dates: no authorizedDate, null, empty or not a date: date is used, as before', () => {
    assert.equal(day({ date: '2026-12-17' }), '2026-12-17');
    assert.equal(day({ date: '2026-12-17', authorizedDate: null }), '2026-12-17');
    assert.equal(day({ date: '2026-12-17', authorizedDate: '' }), '2026-12-17');
    assert.equal(day({ date: '2026-12-17', authorizedDate: 'yesterday' }), '2026-12-17');
    assert.equal(day({ date: '2026-12-17', authorizedDate: 20261215 }), '2026-12-17');
});

test('dates: only authorizedDate: it is used; neither: no date (the entry is skipped, as before)', () => {
    assert.equal(day({ authorizedDate: '2026-12-15' }), '2026-12-15');
    assert.equal(day({ date: null, authorizedDate: null }), null);
    assert.equal(day({}), null);
});

test('dates: a time with an offset keeps the calendar day written, never shifted to UTC', () => {
    // 10:59 on 15 Dec in Sydney is 23:59 on 14 Dec in UTC. The day written (15th) is kept.
    assert.equal(day({ date: '2026-12-17T00:00:00+11:00', authorizedDate: '2026-12-15T10:59:00+11:00' }), '2026-12-15');
    assert.equal(day({ date: '2026-12-17', authorizedDate: '2026-12-15T23:30:00Z' }), '2026-12-15');
});

test('dates: an authorizedDate AFTER date is not "when you paid", so date is kept', () => {
    assert.equal(day({ date: '2026-12-17', authorizedDate: '2026-12-19' }), '2026-12-17');
    // Same day: either is right.
    assert.equal(day({ date: '2026-12-24', authorizedDate: '2026-12-24' }), '2026-12-24');
});

// --- Through the real getTransactions, as the app calls it ---

test('getTransactions dates booked payments by authorizedDate and pending ones as before', async () => {
    net = mockFetch([[/banksync\.io.*\/transactions/, () => json(200, { success: true, meta: { hasMore: false }, data: [
        { id: 'tx-booked', amount: -12.5, currency: 'EUR', date: '2026-12-17', authorizedDate: '2026-12-15', description: 'Ride', category: 'Transport', pending: false },
        { id: 'tx-old-shape', amount: -3, currency: 'EUR', date: '2026-12-14', description: 'Coffee', category: 'Food', pending: false },
        { id: 'tx-pending', amount: -21.9, currency: 'EUR', date: '2026-12-24', description: 'Ride', category: 'Transport', pending: true }
    ] })]]);
    const result = await banksync.getTransactions({ account: { uid: 'acc1', accountId: 'acc1', bankId: 'dates-bank' }, from: '2026-12-10', to: '2026-12-25', user: OWNER });
    assert.deepEqual(result.transactions.map(t => [t.id, t.date, t.category]), [
        ['bs-tx-booked', '2026-12-15', 'Transport'],
        ['bs-tx-old-shape', '2026-12-14', 'Food'],
        ['bs-tx-pending', '2026-12-24', 'Pending']
    ]);
});

// --- What the app does with the new dates (js/bankconnect.js mergeBankTransactions) ---

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');

test('merge: a saved payment with the old (settled) day is replaced by the same id with the new day', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'bs-a', date: '2026-12-17', amount: -12.5, category: 'Transport' }];
    // The new day (15th) is even before the read's `from` (16th): replaced by id, never doubled.
    const incoming = [{ id: 'bs-a', date: '2026-12-15', amount: -12.5, category: 'Transport' }];
    assert.deepEqual(plain(app.mergeBankTransactions(saved, incoming, '2026-12-16', false)), incoming);
});

test('merge: a pending payment that books under a new id on the same day is counted once', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'bs-p', date: '2026-12-24', amount: -21.9, category: 'Pending' }];
    const incoming = [{ id: 'bs-b', date: '2026-12-24', amount: -21.9, category: 'Transport' }];
    const merged = plain(app.mergeBankTransactions(saved, incoming, '2026-12-16', false));
    assert.deepEqual(merged.map(t => t.id), ['bs-b']);
});

test('merge: a saved payment from before the read\'s window keeps its old day (no re-read is forced)', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'bs-old', date: '2026-11-20', amount: -8, category: 'Food' }];
    const incoming = [{ id: 'bs-new', date: '2026-12-20', amount: -5, category: 'Food' }];
    assert.deepEqual(plain(app.mergeBankTransactions(saved, incoming, '2026-12-15', false)).map(t => [t.id, t.date]),
        [['bs-old', '2026-11-20'], ['bs-new', '2026-12-20']]);
});

// --- The raw transactions on "What BankSync sends" ---

function rawTx(n, extra) {
    return { id: 'raw-' + n, amount: -n, currency: 'EUR', date: '2026-12-' + String(10 + n).padStart(2, '0'), description: 'Shop ' + n,
        pending: false, accountNumber: '062000123456' + n, cardholder: 'Sam Example', links: { self: 'https://example.test/x' }, ...extra };
}

test('raw view: each account carries its 10 most recent transactions, masked, links removed', async () => {
    const list = Array.from({ length: 12 }, (_, i) => rawTx(i + 1, i === 11 ? { authorizedDate: '2026-12-20' } : {}));
    net = mockFetch([
        [/banksync\.io\/v1\/banks\/raw-bank\/accounts$/, () => json(200, { success: true, data: [
            { id: 'acc-eur', accountName: 'EUR Transaction Account', accountNumber: '062000999988887777', balance: 5, links: { self: 'x' } }
        ] })],
        [/banksync\.io\/v1\/banks\/raw-bank\/accounts\/acc-eur\/transactions\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
            () => json(200, { success: true, data: list, meta: { hasMore: true, cursor: 'next' } })]
    ]);
    const accounts = await banksync.rawAccounts({ connection: { session_id: 'raw-bank' }, user: OWNER });
    assert.equal(accounts.length, 1);
    const [account] = accounts;
    assert.equal(account.accountNumber, '…7777');
    assert.equal('links' in account, false);
    const txs = account.isarRawTransactions;
    assert.equal(txs.length, 10);
    assert.deepEqual(txs.map(t => t.id), ['raw-12', 'raw-11', 'raw-10', 'raw-9', 'raw-8', 'raw-7', 'raw-6', 'raw-5', 'raw-4', 'raw-3']);
    // Exactly as sent (authorizedDate visible when it comes), apart from the masking.
    assert.equal(txs[0].authorizedDate, '2026-12-20');
    assert.equal(txs[0].date, '2026-12-22');
    for (const t of txs) {
        assert.match(t.accountNumber, /^…\d{4}$/);
        assert.equal(t.cardholder, '(hidden)');
        assert.equal('links' in t, false);
    }
    // First page only: no cursor follow-up. One request for the accounts, one for the transactions.
    assert.equal(net.calls.length, 2);
});

test('raw view: stays inside BankSync\'s 10 requests a minute (6 accounts at most, stops on 429)', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => 'acc-' + i);
    let txCalls = 0;
    net = mockFetch([
        [/banksync\.io\/v1\/banks\/many-bank\/accounts$/, () => json(200, { success: true, data: ids.map(id => ({ id, balance: 1 })) })],
        [/\/transactions\?/, () => { txCalls++; return json(200, { success: true, data: [rawTx(1)] }); }]
    ]);
    const accounts = await banksync.rawAccounts({ connection: { session_id: 'many-bank' }, user: OWNER });
    assert.equal(accounts.length, 8);
    assert.equal(txCalls, 6);
    assert.ok(Array.isArray(accounts[5].isarRawTransactions));
    assert.match(accounts[6].isarRawTransactions.error, /first 6 accounts/);
    net.restore();

    let limited = 0;
    net = mockFetch([
        [/banksync\.io\/v1\/banks\/busy-bank\/accounts$/, () => json(200, { success: true, data: ids.slice(0, 3).map(id => ({ id, balance: 1 })) })],
        [/\/transactions\?/, () => { limited++; return json(429, { success: false, error: 'slow down' }); }]
    ]);
    const busy = await banksync.rawAccounts({ connection: { session_id: 'busy-bank' }, user: OWNER });
    assert.equal(limited, 1);                                        // no more asking once limited
    assert.match(busy[0].isarRawTransactions.error, /limiting requests/);
    assert.match(busy[1].isarRawTransactions.error, /limiting requests/);
    assert.doesNotMatch(JSON.stringify(busy), /slow down/);          // never BankSync's raw reply
});

test('raw view: anyone but the owner is refused before BankSync is asked', async () => {
    net = mockFetch([]);
    await assert.rejects(async () => banksync.rawAccounts({ connection: { session_id: 'raw-bank' }, user: { id: 'someone-else' } }), { code: 'owner_only' });
});
