// BankSync: which balance Isar shows (18 Dec).
// Everyday and savings accounts show the AVAILABLE balance (what the bank's app shows: pending
// card payments already taken off). Credit cards, overdrafts and anything unclear keep the booked
// balance, so unused credit is never shown as money you have.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chooseBalance } from '../isar.v1/api/_provider-banksync.js';
import { getProvider } from '../isar.v1/api/_providers.js';
import { mockFetch, json } from './helpers/api.mjs';
import { loadBrowser, scriptOrder, plain } from './helpers/load-browser.mjs';

// The real Revolut EUR account's shape (amounts from the live data, 18 Dec).
const revolutEur = extra => ({
    id: 'rev-eur', bankId: 'rev', accountName: 'EUR Transaction Account', accountType: 'checking',
    balance: 103.64, availableBalance: 70.65, currency: 'AUD', creditLimit: 0, ...extra
});

test('checking account with available below booked: shows available (what the bank app shows)', () => {
    assert.deepEqual(chooseBalance(revolutEur()), { balance: 70.65, balanceType: 'available' });
    // creditLimit missing counts as no credit; type spelling doesn't matter.
    assert.deepEqual(chooseBalance(revolutEur({ creditLimit: undefined, accountType: 'Savings' })), { balance: 70.65, balanceType: 'available' });
    // Equal amounts (THB/AUD pockets): same number, still marked available.
    assert.deepEqual(chooseBalance(revolutEur({ balance: 0.19, availableBalance: 0.19 })), { balance: 0.19, balanceType: 'available' });
});

test('credit card with a credit limit: keeps the booked balance, never the spare credit', () => {
    const card = { id: 'cc', accountType: 'credit', balance: -1200, availableBalance: 3800, creditLimit: 5000 };
    assert.deepEqual(chooseBalance(card), { balance: -1200, balanceType: 'current' });
    // Even if BankSync labelled it "checking", a credit limit means credit: booked balance kept.
    assert.deepEqual(chooseBalance({ ...card, accountType: 'checking' }), { balance: -1200, balanceType: 'current' });
    // Not a deposit type (a loan, an unknown type): booked balance kept.
    assert.deepEqual(chooseBalance({ ...card, accountType: 'loan', creditLimit: 0 }), { balance: -1200, balanceType: 'current' });
    assert.deepEqual(chooseBalance({ ...card, accountType: undefined, creditLimit: 0 }), { balance: -1200, balanceType: 'current' });
});

test('everyday account whose available is MORE than booked (an overdraft in it): keeps booked', () => {
    assert.deepEqual(chooseBalance(revolutEur({ balance: 50, availableBalance: 1050 })), { balance: 50, balanceType: 'current' });
});

test('available missing or null: falls back to the booked balance', () => {
    assert.deepEqual(chooseBalance(revolutEur({ availableBalance: null })), { balance: 103.64, balanceType: 'current' });
    assert.deepEqual(chooseBalance(revolutEur({ availableBalance: undefined })), { balance: 103.64, balanceType: 'current' });
    // Both missing: no number, so getBalance says "no balance yet" instead of showing $0.
    assert.ok(Number.isNaN(chooseBalance(revolutEur({ balance: null, availableBalance: null })).balance));
});

// --- Through the real getBalance, as the app and the daily snapshot (cron-daily.js) call it ---
const OWNER = { id: 'owner-id' };
let net = null;
beforeEach(() => {
    process.env.ISAR_OWNER_USER_ID = OWNER.id;
    process.env.BANKSYNC_API_KEY = 'bs-test-key';
});
afterEach(() => { if (net) net.restore(); net = null; });

test('getBalance returns the available balance and says balanceType "available"', async () => {
    // A bank id no other test uses: the adapter remembers answers for 5 minutes.
    net = mockFetch([[/banksync\.io\/v1\/banks\/rev-test\/accounts$/, () => json(200, { success: true, data: [
        revolutEur({ bankId: 'rev-test' }),
        { id: 'cc-1', accountName: 'Credit Card', accountType: 'credit', balance: -1200, availableBalance: 3800, currency: 'AUD', creditLimit: 5000 }
    ] })]]);
    const banksync = getProvider('banksync');
    const eur = await banksync.getBalance({ account: { uid: 'rev-eur', accountId: 'rev-eur', bankId: 'rev-test' }, user: OWNER });
    assert.deepEqual(eur, { balance: 70.65, currency: 'EUR', balanceType: 'available' });
    const card = await banksync.getBalance({ account: { uid: 'cc-1', accountId: 'cc-1', bankId: 'rev-test' }, user: OWNER });
    assert.deepEqual(card, { balance: -1200, currency: 'AUD', balanceType: 'current' });
});

test('the app treats balanceType "available" as already including pending payments', () => {
    // The server sends lowercase "available"; bankconnect.js compares in upper case.
    const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'));
    const acc = {
        id: 'b1', currency: 'EUR', txCoveredFrom: '2026-10-01', balanceType: 'available',
        history: [{ date: '2026-11-10', balance: 1000 }],
        transactions: [{ date: '2026-11-09', amount: -100, category: 'Pending', currency: 'EUR' }]
    };
    app.rebuildHistoryFromTransactions(acc);
    assert.deepEqual(plain(acc.history), [
        { date: '2026-10-01', balance: 1100, fromTransactions: true },
        { date: '2026-11-09', balance: 1000, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);
});
