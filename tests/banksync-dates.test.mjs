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

// --- Your own day, from the moment the bank posted it (1 Jan 2027) ---
// BankSync's days are Sydney days. In Spain, a payment after about 14:00 showed the next day.
// When BankSync also sends `providerPostingDateTime` (a real moment, UTC), the app puts it in
// your time zone and moves the day back by one only when that proves the payment was then.

const posted = tx => banksyncModule.postedMoment(tx);

function inZone(zone, fn) {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try { return fn(); } finally {
        if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
    }
}

test('posted moment: a full time with a zone is passed on in UTC', () => {
    // The Revolut top-up from the raw data (25 Dec).
    assert.equal(posted({ providerPostingDateTime: '2026-12-23T14:29:33Z' }), '2026-12-23T14:29:33.000Z');
    assert.equal(posted({ providerPostingDateTime: '2026-12-31T07:15:00+11:00' }), '2026-12-30T20:15:00.000Z');
});

test('posted moment: missing, a day only, midnight, no zone or not a time: null (nothing changes)', () => {
    assert.equal(posted({}), null);
    assert.equal(posted({ providerPostingDateTime: null }), null);
    assert.equal(posted({ providerPostingDateTime: '2026-12-23' }), null);
    assert.equal(posted({ providerPostingDateTime: '2026-12-31T00:00:00+11:00' }), null);   // a day written as a time
    assert.equal(posted({ providerPostingDateTime: '2026-12-31T00:00:00Z' }), null);
    assert.equal(posted({ providerPostingDateTime: '2026-12-31T00:00:00.000Z' }), null);
    assert.equal(posted({ providerPostingDateTime: '2026-12-23T14:29:33' }), null);          // which zone? unknown
    assert.equal(posted({ providerPostingDateTime: 'yesterday' }), null);
    assert.equal(posted({ providerPostingDateTime: 1767000000000 }), null);
});

test('getTransactions sends postedAt with each transaction, and keeps the id and Sydney day', async () => {
    net = mockFetch([[/banksync\.io.*\/transactions/, () => json(200, { success: true, meta: { hasMore: false }, data: [
        { id: 'tx-topup', amount: 50, currency: 'EUR', date: '2026-12-24', authorizedDate: '2026-12-24', providerPostingDateTime: '2026-12-23T14:29:33Z', description: 'Top-up', category: 'Transfer', pending: false },
        { id: 'tx-plain', amount: -3, currency: 'AUD', date: '2026-12-31', description: 'Coffee', category: 'Food', pending: false }
    ] })]]);
    const result = await banksync.getTransactions({ account: { uid: 'acc1', accountId: 'acc1', bankId: 'posted-bank' }, from: '2026-12-20', to: '2027-01-02', user: OWNER });
    assert.deepEqual(result.transactions.map(t => [t.id, t.date, t.postedAt]), [
        ['bs-tx-topup', '2026-12-24', '2026-12-23T14:29:33.000Z'],
        ['bs-tx-plain', '2026-12-31', null]
    ]);
});

test('your day: in Spain, a moment on the Sydney day before moves the payment back one day', () => {
    const app = loadBrowser(APP_FILES);
    inZone('Europe/Madrid', () => {
        // Top-up at 15:29 on 23 Dec in Spain; BankSync said 24 Dec.
        assert.equal(app.bankDayInYourZone({ id: 'bs-t', date: '2026-12-24', amount: 50, postedAt: '2026-12-23T14:29:33.000Z' }).date, '2026-12-23');
        // Across the new year: 21:15 on 31 Dec in Spain, BankSync said 1 Jan.
        assert.equal(app.bankDayInYourZone({ id: 'bs-y', date: '2027-01-01', amount: -9, postedAt: '2026-12-31T20:15:00.000Z' }).date, '2026-12-31');
    });
});

test('your day: a moment that proves nothing leaves the day alone (never later, never 2 days)', () => {
    const app = loadBrowser(APP_FILES);
    inZone('Europe/Madrid', () => {
        // A card payment paid on the 15th that posted on the 17th: the 15th stays.
        assert.equal(app.bankDayInYourZone({ id: 'bs-b', date: '2026-12-15', amount: -12.5, postedAt: '2026-12-17T03:00:00.000Z' }).date, '2026-12-15');
        // Same day in Spain: unchanged.
        assert.equal(app.bankDayInYourZone({ id: 'bs-m', date: '2026-12-24', amount: -1, postedAt: '2026-12-24T09:00:00.000Z' }).date, '2026-12-24');
        // Two days before: odd data, not trusted.
        assert.equal(app.bankDayInYourZone({ id: 'bs-o', date: '2026-12-24', amount: -1, postedAt: '2026-12-21T20:00:00.000Z' }).date, '2026-12-24');
        // Bad or missing moment: unchanged.
        assert.equal(app.bankDayInYourZone({ id: 'bs-x', date: '2026-12-24', amount: -1, postedAt: 'soon' }).date, '2026-12-24');
        assert.equal(app.bankDayInYourZone({ id: 'bs-n', date: '2026-12-24', amount: -1, postedAt: null }).date, '2026-12-24');
    });
    // In Sydney, BankSync's day already is your day.
    inZone('Australia/Sydney', () => {
        assert.equal(app.bankDayInYourZone({ id: 'bs-t', date: '2026-12-24', amount: 50, postedAt: '2026-12-23T14:29:33.000Z' }).date, '2026-12-24');
    });
});

test('your day: postedAt is never saved, and transactions without it (Enable Banking) are untouched', () => {
    const app = loadBrowser(APP_FILES);
    const eb = { id: 'eb-1', date: '2026-12-24', amount: -4, category: 'Food' };
    assert.equal(app.bankDayInYourZone(eb), eb);
    const out = inZone('Europe/Madrid', () => plain(app.bankDayInYourZone({ id: 'bs-t', date: '2026-12-24', amount: 50, category: 'Transfer', postedAt: '2026-12-23T14:29:33.000Z' })));
    assert.deepEqual(out, { id: 'bs-t', date: '2026-12-23', amount: 50, category: 'Transfer' });
});

test('your day: a saved copy with the Sydney day is replaced by id, never doubled', () => {
    const app = loadBrowser(APP_FILES);
    const account = { provider: 'banksync', bankAccountId: 'acc1', transactions: [
        { id: 'bs-t', date: '2026-12-24', amount: 50, category: 'Transfer' },
        { id: 'bs-old', date: '2026-12-10', amount: -8, category: 'Food' }
    ] };
    inZone('Europe/Madrid', () => app.useBankTransactions(account, { transactions: [
        { id: 'bs-t', date: '2026-12-24', amount: 50, category: 'Transfer', postedAt: '2026-12-23T14:29:33.000Z' }
    ], truncated: false }, '2026-12-24', false, false));
    assert.deepEqual(plain(account.transactions).map(t => [t.id, t.date, 'postedAt' in t]).sort(),
        [['bs-old', '2026-12-10', false], ['bs-t', '2026-12-23', false]]);
});

// --- CommBank's shapes (1 Jan 2027). Made-up amounts and ids; the dates and times follow the raw data. ---

test('posted moment: exact midnight in Sydney is a day written as a time, so it is ignored', () => {
    // Travel Money card: 13:00:00Z in summer (AEDT, UTC+11) and 14:00:00Z in winter (AEST, UTC+10).
    assert.equal(posted({ providerPostingDateTime: '2026-12-20T13:00:00Z' }), null);
    assert.equal(posted({ providerPostingDateTime: '2026-12-20T13:00:00.000Z' }), null);
    assert.equal(posted({ providerPostingDateTime: '2026-06-20T14:00:00Z' }), null);
    // A real moment a second or a fraction away from it is kept.
    assert.equal(posted({ providerPostingDateTime: '2026-12-20T13:00:01Z' }), '2026-12-20T13:00:01.000Z');
    assert.equal(posted({ providerPostingDateTime: '2026-12-20T13:00:00.5Z' }), '2026-12-20T13:00:00.500Z');
    // 13:00Z in winter is 23:00 in Sydney: a real moment.
    assert.equal(posted({ providerPostingDateTime: '2026-06-20T13:00:00Z' }), '2026-06-20T13:00:00.000Z');
    // A 2-digit fraction, as CommBank sends.
    assert.equal(posted({ providerPostingDateTime: '2026-12-30T12:16:08.54Z' }), '2026-12-30T12:16:08.540Z');
});

test('CommBank shapes, end to end in Spain: only the evening ones move back a day', async () => {
    const tx = (id, date, authorizedDate, providerPostingDateTime) =>
        ({ id, amount: -1, currency: 'AUD', date, authorizedDate, providerPostingDateTime, description: 'Made up', category: 'Other', pending: false });
    net = mockFetch([[/banksync\.io.*\/transactions/, () => json(200, { success: true, meta: { hasMore: false }, data: [
        tx('fast-in', '2026-12-31', '2026-12-31', '2026-12-30T18:19:44.718Z'),
        tx('interest', '2027-01-01', '2027-01-01', '2026-12-31T19:58:37.77Z'),
        tx('fee', '2026-12-30', '2026-12-30', '2026-12-30T12:49:00Z'),
        tx('card-night', '2026-12-30', '2026-12-30', '2026-12-30T02:35:00Z'),
        tx('card-auth-earlier', '2026-12-27', '2026-12-26', '2026-12-27T01:23:00Z'),
        tx('card-afternoon', '2026-12-25', '2026-12-24', '2026-12-24T14:55:56Z'),
        tx('travel', '2026-12-21', '2026-12-17', '2026-12-20T13:00:00Z')
    ] })]]);
    const result = await banksync.getTransactions({ account: { uid: 'cba1', accountId: 'cba1', bankId: 'cba-shapes' }, from: '2026-12-10', to: '2027-01-02', user: OWNER });
    const app = loadBrowser(APP_FILES);
    const days = inZone('Europe/Madrid', () => result.transactions.map(t => [t.id, app.bankDayInYourZone(t).date]));
    assert.deepEqual(days, [
        ['bs-fast-in', '2026-12-30'],          // 19:19 on 30 Dec in Spain (BankSync said 31 Dec)
        ['bs-interest', '2026-12-31'],         // 20:58 on 31 Dec in Spain (BankSync said 1 Jan)
        ['bs-fee', '2026-12-30'],
        ['bs-card-night', '2026-12-30'],
        ['bs-card-auth-earlier', '2026-12-26'], // authorizedDate, as before
        ['bs-card-afternoon', '2026-12-24'],    // authorizedDate, as before
        ['bs-travel', '2026-12-17']             // Sydney midnight ignored; authorizedDate wins
    ]);
});
