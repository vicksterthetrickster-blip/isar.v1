// BASELINE tests for rebuildHistoryFromTransactions in js/bankconnect.js: past balances worked
// out backwards from the first balance Isar saw. These pin what the code does TODAY.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');

// One balance seen on 10 Nov; transactions before it. txCoveredFrom is set so the test
// doesn't depend on today's date. Every transaction is in the account's currency (EUR): since
// 13 Dec, transactions without a currency are "unchecked" (see the currency tests below).
function account(extra) {
    const acc = {
        id: 'b1', currency: 'EUR', txCoveredFrom: '2026-10-01',
        history: [{ date: '2026-11-10', balance: 1000 }],
        transactions: [
            { date: '2026-11-08', amount: 200 },
            { date: '2026-11-08', amount: -20 },
            { date: '2026-11-09', amount: -50 },
            { date: '2026-11-10', amount: -5 },       // same day as the balance seen
            { date: '2026-11-11', amount: -999 }      // after it: ignored
        ],
        ...extra
    };
    if (Array.isArray(acc.transactions)) acc.transactions = acc.transactions.map(t => ({ currency: 'EUR', ...t }));
    return acc;
}

test('walks back from the seen balance, one point per day with transactions plus the start', () => {
    const app = loadBrowser(APP_FILES);
    const acc = account();
    assert.equal(app.rebuildHistoryFromTransactions(acc), true);
    // A transaction ON the seen day that was already there when the balance was read is in that
    // balance. (F4: one that books LATER that day is not; see the anchorDay tests below.)
    assert.deepEqual(plain(acc.history), [
        { date: '2026-10-01', balance: 875, fromTransactions: true },
        { date: '2026-11-08', balance: 1055, fromTransactions: true },
        { date: '2026-11-09', balance: 1005, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);
});

test('running it again changes nothing (rebuilt from scratch, never piles up)', () => {
    const app = loadBrowser(APP_FILES);
    const acc = account();
    app.rebuildHistoryFromTransactions(acc);
    const first = plain(acc.history);
    assert.equal(app.rebuildHistoryFromTransactions(acc), false);
    assert.deepEqual(plain(acc.history), first);
});

test('pending transactions only count when the balance type already includes them', () => {
    const pending = [{ date: '2026-11-09', amount: -100, category: 'Pending' }];
    const app = loadBrowser(APP_FILES);

    const booked = account({ transactions: pending });              // no balanceType: booked balance
    app.rebuildHistoryFromTransactions(booked);
    assert.deepEqual(plain(booked.history), [
        { date: '2026-10-01', balance: 1000, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);

    const available = account({ transactions: pending, balanceType: 'CLAV' });
    app.rebuildHistoryFromTransactions(available);
    assert.deepEqual(plain(available.history), [
        { date: '2026-10-01', balance: 1100, fromTransactions: true },
        { date: '2026-11-09', balance: 1000, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);
});

test('balances are rounded to cents (no floating-point tails)', () => {
    const app = loadBrowser(APP_FILES);
    const acc = account({ history: [{ date: '2026-11-10', balance: 100 }], transactions: [
        { date: '2026-11-09', amount: -0.1 }, { date: '2026-11-09', amount: -0.2 }
    ] });
    app.rebuildHistoryFromTransactions(acc);
    assert.equal(acc.history[0].balance, 100.3);
});

test('nothing to do without a seen balance or without lists', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.rebuildHistoryFromTransactions(account({ history: [] })), false);
    assert.equal(app.rebuildHistoryFromTransactions(account({ transactions: undefined })), false);
    assert.equal(app.rebuildHistoryFromTransactions(account({ history: undefined })), false);
});

// --- Currencies (13 Dec): only amounts in the account's own currency are added up ---

test('a list that mixes currencies: past balances are not worked out, only seen balances stay', () => {
    const app = loadBrowser(APP_FILES);
    // A travel card: an AUD account whose list also has baht. Before, 3,000 THB counted as $3,000.
    const card = account({ currency: 'AUD', transactions: [
        { date: '2026-11-08', amount: -20, currency: 'AUD' },
        { date: '2026-11-09', amount: -3000, currency: 'THB' }
    ] });
    card.history = [{ date: '2026-10-01', balance: 4020, fromTransactions: true }, { date: '2026-11-10', balance: 1000 }];
    assert.equal(app.rebuildHistoryFromTransactions(card), true);
    assert.deepEqual(plain(card.history), [{ date: '2026-11-10', balance: 1000 }]);
    assert.equal(app.rebuildHistoryFromTransactions(card), false);          // nothing more to remove
    assert.deepEqual(plain(app.otherCurrenciesIn(card, card.transactions)), ['THB']);
});

test('a null currency (the bank didn\'t say) counts as the account\'s own', () => {
    const app = loadBrowser(APP_FILES);
    const acc = account({ transactions: [{ date: '2026-11-09', amount: -50, currency: null }] });
    app.rebuildHistoryFromTransactions(acc);
    assert.deepEqual(plain(acc.history), [
        { date: '2026-10-01', balance: 1050, fromTransactions: true },
        { date: '2026-11-09', balance: 1000, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);
});

test('transactions saved before currencies (unchecked): the walk stops at the end of the newest unchecked day', () => {
    const app = loadBrowser(APP_FILES);
    const acc = account({ transactions: [
        { date: '2026-11-05', amount: -100, currency: 'EUR' },
        { date: '2026-11-07', amount: -70, currency: undefined },          // saved before 13 Dec
        { date: '2026-11-08', amount: -20, currency: 'EUR' },
        { date: '2026-11-09', amount: -50, currency: 'EUR' }
    ] });
    app.rebuildHistoryFromTransactions(acc);
    // Only the end of 7 Nov and later: they need only the checked transactions after them.
    assert.deepEqual(plain(acc.history), [
        { date: '2026-11-07', balance: 1070, fromTransactions: true },
        { date: '2026-11-08', balance: 1050, fromTransactions: true },
        { date: '2026-11-09', balance: 1000, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);
});

test('an unchecked transaction on the first balance\'s own day: no past balance at all', () => {
    const app = loadBrowser(APP_FILES);
    const acc = account({ transactions: [
        { date: '2026-11-09', amount: -50, currency: 'EUR' },
        { date: '2026-11-10', amount: -5, currency: undefined }
    ] });
    app.rebuildHistoryFromTransactions(acc);
    assert.deepEqual(plain(acc.history), [{ date: '2026-11-10', balance: 1000 }]);
});

test('recent unchecked transactions make the next read fetch the whole list again', () => {
    const app = loadBrowser(APP_FILES);
    const today = app.localISODate(new Date());
    assert.equal(app.hasUncheckedCurrencies({ transactions: [{ date: today, amount: -1 }] }), true);
    assert.equal(app.hasUncheckedCurrencies({ transactions: [{ date: today, amount: -1, currency: null }] }), false);
    assert.equal(app.hasUncheckedCurrencies({ transactions: [{ date: '2000-01-01', amount: -1 }] }), false);   // the bank won't send it again
    assert.equal(app.hasUncheckedCurrencies({}), false);
});

test('a mixed-currency account is listed as a bank problem, saying why', () => {
    const app = loadBrowser(APP_FILES);
    const card = { bankName: 'CommBank', name: 'Travel Money Card', currency: 'AUD', provider: 'banksync', bankAccountId: 'c1',
        transactions: [{ date: '2026-11-09', amount: -3000, currency: 'THB' }, { date: '2026-11-09', amount: -5, currency: 'EUR' }] };
    const problems = plain(app.bankTransactionProblems(card));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Travel Money Card: its transactions are in more than one currency \(AUD, EUR, THB\)/);
});
