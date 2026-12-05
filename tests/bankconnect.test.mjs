// BASELINE tests for rebuildHistoryFromTransactions in js/bankconnect.js: past balances worked
// out backwards from the first balance Isar saw. These pin what the code does TODAY.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');

// One balance seen on 10 Nov; transactions before it. txCoveredFrom is set so the test
// doesn't depend on today's date.
function account(extra) {
    return {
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
