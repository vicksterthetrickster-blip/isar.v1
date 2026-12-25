// Reading a bank account's transactions in the browser (js/bankconnect.js): where each read
// starts (F1), how a new list joins the saved one (F8), lists cut short (F3), the local "to" date
// (F9), the day of the first balance (F4), and the server's replies (V4).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, read, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const DAY = 24 * 60 * 60 * 1000;

// A connected account whose server answers are `replies` (one per call), recording each address asked.
function appWithServer(replies) {
    const app = loadBrowser(APP_FILES);
    const asked = [];
    app.callServer = async path => { asked.push(path); return replies.shift(); };
    return { app, asked };
}
const fromOf = path => new URL(path, 'http://x').searchParams.get('from');

// --- F1: where a later read starts ---

test('F1: a read soon after the last one starts BANK_TX_OVERLAP_DAYS ago', () => {
    const app = loadBrowser(APP_FILES);
    const account = { txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, transactions: [] };
    assert.equal(app.bankTxStartDate(account), app.isoDaysAgo(10));
});

test('F1: after 30 days away, the read starts 10 days before the last complete one (no gap)', () => {
    const app = loadBrowser(APP_FILES);
    const last = Date.now() - 30 * DAY;
    const account = { txFetchedAt: last, txCompleteAt: last, transactions: [] };
    assert.equal(app.bankTxStartDate(account), app.isoDaysAgo(40));
});

test('F1: a cut-short last read doesn\'t count: the start comes from the last complete one', () => {
    const app = loadBrowser(APP_FILES);
    const account = { txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, txCompleteAt: Date.now() - 20 * DAY, txTruncated: true, transactions: [] };
    assert.equal(app.bankTxStartDate(account), app.isoDaysAgo(30));
});

test('F1: syncBankTransactions asks from the computed start, falling back to 89 days for a very long gap', async () => {
    const { app, asked } = appWithServer([{ ok: true, transactions: [], truncated: false }, { ok: true, transactions: [{ id: 'a', date: app0Today(), amount: -1 }], truncated: false }]);
    const last = Date.now() - 200 * DAY;
    const account = { provider: 'enablebanking', bankAccountId: 'u1', txFetchedAt: last, txCompleteAt: last, transactions: [] };
    assert.equal(await app.syncBankTransactions(account), true);
    assert.deepEqual(asked.map(fromOf), [app.isoDaysAgo(210), app.isoDaysAgo(89)]);
    assert.equal(account.transactions.length, 1);
});

function app0Today() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// --- F9: the browser's own date as the end ---

test('F9: every read sends to= the LOCAL date', async () => {
    const { app, asked } = appWithServer([{ ok: true, transactions: [], truncated: false }]);
    await app.syncBankTransactions({ provider: 'enablebanking', bankAccountId: 'u1', txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, transactions: [] });
    assert.equal(new URL(asked[0], 'http://x').searchParams.get('to'), app.localISODate(new Date()));
});

// --- F8: joining the new list to the saved one ---

test('F8: an old pending payment that has since booked (new id, new date) is counted once', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [
        { id: 'p1', date: '2026-11-01', amount: -40, category: 'Pending' },    // before `from`, still marked pending
        { id: 'b0', date: '2026-11-02', amount: -10 },
        { id: 'b1', date: '2026-11-12', amount: -5 }
    ];
    const incoming = [{ id: 'b2', date: '2026-11-13', amount: -40 }];          // p1, now booked
    const merged = plain(app.mergeBankTransactions(saved, incoming, '2026-11-10', false));
    assert.deepEqual(merged.map(t => t.id), ['b0', 'b2']);
    assert.equal(merged.reduce((s, t) => s + t.amount, 0), -50);
});

test('F8: the same transaction sent again (same id) replaces the saved copy, even before `from`', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'x', date: '2026-11-05', amount: -20, category: 'Pending' }];
    const incoming = [{ id: 'x', date: '2026-11-05', amount: -20, category: '' }];
    assert.deepEqual(plain(app.mergeBankTransactions(saved, incoming, '2026-11-01', false)), incoming);
    // Matched by id even when the saved copy is older than the new list's start.
    assert.deepEqual(plain(app.mergeBankTransactions([{ id: 'x', date: '2026-10-01', amount: -20 }], incoming, '2026-11-01', false)).length, 1);
});

test('F3: a cut-short list never deletes saved transactions in its window', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'a', date: '2026-11-12', amount: -5 }, { id: 'b', date: '2026-11-13', amount: -6 }];
    const incoming = [{ id: 'a', date: '2026-11-12', amount: -5 }];
    assert.deepEqual(plain(app.mergeBankTransactions(saved, incoming, '2026-11-10', true)).map(t => t.id), ['b', 'a']);
});

// --- F3: `truncated` from the server ---

test('F3: a truncated reply is marked, isn\'t a complete read, and past balances aren\'t rebuilt from it', async () => {
    const today = app0Today();
    const { app } = appWithServer([{ ok: true, truncated: true, transactions: [{ id: 'n', date: today, amount: -1 }] }]);
    const account = {
        provider: 'enablebanking', bankAccountId: 'u1', currency: 'EUR', txCoveredFrom: '2026-01-01',
        txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, txCompleteAt: Date.now() - 2 * DAY,
        transactions: [{ id: 'old', date: '2026-02-01', amount: 100 }],
        history: [{ date: today, balance: 500 }]
    };
    await app.syncBankTransactions(account);
    assert.equal(account.txTruncated, true);
    assert.ok(account.txCompleteAt < Date.now() - DAY, 'the last COMPLETE read stays as it was');
    assert.equal(app.rebuildHistoryFromTransactions(account, true), false);
    assert.deepEqual(plain(account.history), [{ date: today, balance: 500 }]);

    // The next complete reply clears the mark. (It sends `n` again: an EMPTY list would now be
    // held back by the empty-answer guard, since `n` is a booked transaction in its window.)
    app.callServer = async () => ({ ok: true, truncated: false, transactions: [{ id: 'n', date: today, amount: -1 }] });
    account.txFetchedAt = Date.now() - 7 * 60 * 60 * 1000;
    await app.syncBankTransactions(account);
    assert.equal(account.txTruncated, undefined);
    assert.ok(account.txCompleteAt > Date.now() - DAY);
});

// --- Fix 2 (25 Dec): the empty-answer guard ---
// A "complete" list with nothing in it used to delete every saved transaction in its window.

test('guard: an empty complete list keeps the saved transactions in its window', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [
        { id: 'old', date: '2026-11-01', amount: -10 },
        { id: 'b1', date: '2026-11-12', amount: -5 },
        { id: 'p1', date: '2026-11-13', amount: -7, category: 'Pending' }
    ];
    assert.deepEqual(plain(app.mergeBankTransactions(saved, [], '2026-11-10', false)).map(t => t.id), ['old', 'b1', 'p1']);
    assert.equal(app.emptyReplyWouldWipe(saved, [], '2026-11-10', false), true);
});

test('guard: a list with transactions still replaces its window, as before', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [
        { id: 'old', date: '2026-11-01', amount: -10 },
        { id: 'b1', date: '2026-11-12', amount: -5 }                          // not in the new list: dropped
    ];
    const incoming = [{ id: 'b2', date: '2026-11-14', amount: -9 }];
    assert.deepEqual(plain(app.mergeBankTransactions(saved, incoming, '2026-11-10', false)).map(t => t.id), ['old', 'b2']);
});

test('guard: a pending payment booked under a new id is counted once', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'p1', date: '2026-11-12', amount: -40, category: 'Pending' }];
    const incoming = [{ id: 'b1', date: '2026-11-13', amount: -40 }];        // p1, now booked
    const merged = plain(app.mergeBankTransactions(saved, incoming, '2026-11-10', false));
    assert.deepEqual(merged.map(t => t.id), ['b1']);
    assert.equal(merged.reduce((s, t) => s + t.amount, 0), -40);
});

test('guard: only pending transactions in the window aren\'t a glitch, so an empty list removes them', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [
        { id: 'old', date: '2026-11-01', amount: -10 },                        // before the window: kept
        { id: 'p1', date: '2026-11-12', amount: -40, category: 'Pending' }     // cancelled since
    ];
    assert.equal(app.emptyReplyWouldWipe(saved, [], '2026-11-10', false), false);
    assert.deepEqual(plain(app.mergeBankTransactions(saved, [], '2026-11-10', false)).map(t => t.id), ['old']);
});

test('guard: a cut-short list works as before (keeps everything, marked truncated)', async () => {
    const app = loadBrowser(APP_FILES);
    const saved = [{ id: 'a', date: '2026-11-12', amount: -5 }];
    assert.equal(app.emptyReplyWouldWipe(saved, [], '2026-11-10', true), false);
    assert.deepEqual(plain(app.mergeBankTransactions(saved, [], '2026-11-10', true)).map(t => t.id), ['a']);

    const today = app0Today();
    const { app: app2 } = appWithServer([{ ok: true, truncated: true, transactions: [] }]);
    const completeAt = Date.now() - 2 * DAY;
    const account = { provider: 'banksync', bankAccountId: 'u1', bankName: 'Bank', name: 'Main', currency: 'AUD', txFetchedAt: Date.now() - 7 * 60 * 60 * 1000,
        txCompleteAt: completeAt, transactions: [{ id: 'a', date: today, amount: -5, currency: 'AUD' }] };
    await app2.syncBankTransactions(account);
    assert.equal(account.txTruncated, true);
    assert.equal(account.txCompleteAt, completeAt);
    assert.deepEqual(plain(account.transactions).map(t => t.id), ['a']);
    assert.doesNotMatch(app2.bankTransactionProblems(account).join(), /sent no transactions/);
});

test('guard: an account with genuinely no transactions takes an empty list as a normal complete read', async () => {
    const { app } = appWithServer([{ ok: true, truncated: false, transactions: [] }]);
    const account = { provider: 'enablebanking', bankAccountId: 'u1', bankName: 'Bank', name: 'Savings',
        txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, txCompleteAt: Date.now() - 2 * DAY, transactions: [] };
    assert.equal(await app.syncBankTransactions(account), true);
    assert.deepEqual(plain(account.transactions), []);
    assert.ok(account.txCompleteAt > Date.now() - DAY, 'a complete read');
    assert.deepEqual(plain(app.bankTransactionProblems(account)), []);
});

test('guard: in a sync, an empty list keeps the saved ones, isn\'t a complete read, and is listed as a problem', async () => {
    const today = app0Today();
    const { app, asked } = appWithServer([
        { ok: true, truncated: false, transactions: [] },
        { ok: true, truncated: false, transactions: [{ id: 'b1', date: today, amount: -5 }, { id: 'b2', date: today, amount: -6 }] }
    ]);
    app.navigator.onLine = true;
    const completeAt = Date.now() - 2 * DAY;
    const account = { provider: 'banksync', bankAccountId: 'u1', bankName: 'Revolut', name: 'Main', currency: 'AUD',
        txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, txCompleteAt: completeAt,
        transactions: [{ id: 'old', date: '2026-01-05', amount: -1, currency: 'AUD' }, { id: 'b1', date: today, amount: -5, currency: 'AUD' }] };

    assert.equal(await app.syncBankTransactions(account), true);
    assert.deepEqual(plain(account.transactions).map(t => t.id), ['old', 'b1'], 'nothing deleted');
    assert.equal(account.txCompleteAt, completeAt, 'the last complete read stays as it was');
    assert.equal(account.txTruncated, undefined, 'not marked as cut short');
    assert.ok(account.txFetchedAt > Date.now() - 60 * 1000, 'still counts as a read, so the bank isn\'t asked again at once');
    assert.match(app.bankTransactionProblems(account).join(), /^Revolut · Main: the bank sent no transactions for days where Isar already has some/);

    // The next read starts from the last complete one again, and a real list clears the note.
    account.txFetchedAt = Date.now() - 7 * 60 * 60 * 1000;
    await app.syncBankTransactions(account);
    assert.equal(fromOf(asked[1]), fromOf(asked[0]));
    assert.deepEqual(plain(account.transactions).map(t => t.id), ['old', 'b1', 'b2']);
    assert.ok(account.txCompleteAt > Date.now() - DAY);
    assert.doesNotMatch(app.bankTransactionProblems(account).join(), /sent no transactions/);
});

// --- F4: the day of the first balance ---

function connectedOn10Nov(transactions) {
    return {
        id: 'b1', currency: 'EUR', txCoveredFrom: '2026-10-01',
        history: [{ date: '2026-11-10', balance: 1000 }],
        transactions: transactions.map(t => ({ currency: 'EUR', ...t }))     // checked (13 Dec currency rule)
    };
}

test('F4: a payment booked LATER on the day the balance was read doesn\'t shift past balances', () => {
    const app = loadBrowser(APP_FILES);
    const acc = connectedOn10Nov([
        { id: 't1', date: '2026-11-09', amount: -50 },
        { id: 't2', date: '2026-11-10', amount: -5 }        // there when the balance was read
    ]);
    assert.equal(app.rebuildHistoryFromTransactions(acc, true), true);     // first read right after the balance
    const before = plain(acc.history);
    assert.deepEqual(before, [
        { date: '2026-10-01', balance: 1055, fromTransactions: true },
        { date: '2026-11-09', balance: 1005, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);
    assert.deepEqual(plain(acc.anchorDay), { date: '2026-11-10', balance: 1000, total: -5 });

    // Next read: a -300 payment that booked that evening, after the balance was read.
    acc.transactions.push({ id: 't3', date: '2026-11-10', amount: -300, currency: 'EUR' });
    app.rebuildHistoryFromTransactions(acc, true);
    assert.deepEqual(plain(acc.history), before);       // before the fix, every past balance rose by 300
});

test('F4: if that day\'s balance is read again, the day is worked out again with the next read', () => {
    const app = loadBrowser(APP_FILES);
    const acc = connectedOn10Nov([{ id: 't2', date: '2026-11-10', amount: -5 }]);
    app.rebuildHistoryFromTransactions(acc, true);
    acc.transactions.push({ id: 't3', date: '2026-11-10', amount: -300, currency: 'EUR' });
    acc.history[acc.history.length - 1].balance = 700;    // read again later that day: now includes t3
    app.rebuildHistoryFromTransactions(acc, false);       // transactions not re-read yet: not recorded
    assert.equal(acc.anchorDay.balance, 1000);
    app.rebuildHistoryFromTransactions(acc, true);
    assert.deepEqual(plain(acc.anchorDay), { date: '2026-11-10', balance: 700, total: -305 });
    assert.equal(acc.history[0].balance, 1005);           // 1 Oct, before any of it
});

// --- V4: the server's replies ---

function reply(status, body) {
    return { ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) };
}

test('V4: readServerReply returns good answers and turns failures into plain messages', async () => {
    const app = loadBrowser(APP_FILES);
    assert.deepEqual(plain(await app.readServerReply(reply(200, { ok: true, x: 1 }))), { ok: true, x: 1 });
    await assert.rejects(app.readServerReply(reply(403, { ok: false, error: 'consent_expired' })), { message: 'consent_expired' });
    await assert.rejects(app.readServerReply(reply(401, '<html>')), { message: 'Sign in to Isar first.' });
    await assert.rejects(app.readServerReply(reply(503, '<html>')), { message: 'Couldn\'t check your sign-in. Try again shortly.' });
    await assert.rejects(app.readServerReply(reply(503, { ok: false, error: 'Couldn\'t check your sign-in. Try again shortly.' })), /Try again shortly/);
    await assert.rejects(app.readServerReply(reply(502, 'Bad gateway')), /had a problem \(502\)/);
    await assert.rejects(app.readServerReply(reply(200, 'not json')), /couldn't read/);
});

test('V5: a server call that takes too long gives up with a plain message', async () => {
    const app = loadBrowser(APP_FILES, {
        globals: {
            fetch: () => Promise.reject(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }))
        }
    });
    await assert.rejects(app.fetchWithTimeout('/api/bank-sync', {}), /took too long/);
});

// --- Server contract: skipped entries, refused reads, margin debt ---

test('skipped entries and a refused read are listed as bank problems (not only under the account)', async () => {
    const { app } = appWithServer([{ ok: true, truncated: false, transactions: [], skipped: ['2 Nov, 12.00: no in/out marker'] }]);
    app.navigator.onLine = true;
    const account = { provider: 'enablebanking', bankAccountId: 'u1', bankName: 'Bank', name: 'Main', txFetchedAt: Date.now() - 7 * 60 * 60 * 1000, transactions: [] };
    await app.syncBankTransactions(account);
    assert.match(app.bankTransactionProblems(account).join(), /couldn't be read and aren't counted: 2 Nov, 12.00: no in\/out marker/);

    app.callServer = async () => { throw new Error('That account isn\'t part of this bank connection. Connect the bank again.'); };
    const other = { provider: 'enablebanking', bankAccountId: 'u2', bankName: 'Bank', name: 'Other', transactions: [], txFetchedAt: 0 };
    await app.syncBankTransactions(other);
    assert.match(app.bankTransactionProblems(other).join(), /isn't part of this bank connection/);

    other.txError = 'consent_expired';                    // has its own "approve again" message
    assert.deepEqual(plain(app.bankTransactionProblems(other)), []);
});

test('a broker\'s margin loan (negative cash holding) lowers the account\'s value', () => {
    const app = loadBrowser(APP_FILES);
    const result = app.applyIncomingInvestment({
        provider: 'snaptrade', uid: 's1', bank: 'Broker', name: 'Margin', currency: 'AUD', investments: true,
        holdings: [
            { symbol: 'AUD', name: 'Cash', kind: 'cash', quantity: 1000, price: 1, currency: 'AUD' },
            { symbol: 'AUD', name: 'Owed to broker (margin)', kind: 'cash', quantity: -400, price: 1, currency: 'AUD' }
        ]
    });
    assert.equal(result, 'changed');
    const account = plain(read(app, 'ACCOUNTS').find(a => a.id === 'snaptrade-s1'));
    assert.equal(account.holdings.length, 2, 'the negative line is kept, not dropped');
    assert.equal(account.balance, 600);
});

// --- 13 Dec: transactions saved before they had a currency ---

test('recent transactions without a currency make the next read fetch the whole list again, once', async () => {
    const today = app0Today();
    const { app, asked } = appWithServer([
        { ok: true, truncated: false, transactions: [{ id: 'a', date: today, amount: -1, currency: 'EUR' }] },
        { ok: true, truncated: false, transactions: [] }
    ]);
    const recent = Date.now() - 7 * 60 * 60 * 1000;
    const account = { provider: 'enablebanking', bankAccountId: 'u1', currency: 'EUR', txFetchedAt: recent, txCompleteAt: recent,
        transactions: [{ id: 'a', date: today, amount: -1 }] };                   // saved before 13 Dec: no currency
    await app.syncBankTransactions(account);
    assert.deepEqual(asked.map(fromOf), [app.isoDaysAgo(730)]);                // like a first read
    assert.deepEqual(plain(account.transactions), [{ id: 'a', date: today, amount: -1, currency: 'EUR' }]);

    account.txFetchedAt = Date.now() - 7 * 60 * 60 * 1000;
    await app.syncBankTransactions(account);
    assert.equal(fromOf(asked[1]), app.isoDaysAgo(10));                       // checked now: back to the usual start
});
