// BankSync and SnapTrade adapters, called as the owner through _providers.js.
//   F3  BankSync: a list cut short by the 5-page limit says `truncated: true`
//   F9  BankSync: the app's own `to` date is used; without it, tomorrow's UTC date (never miss today)
//   F7  SnapTrade: negative cash (margin debt) is a negative holding, not left out

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getProvider } from '../isar.v1/api/_providers.js';
import { mockFetch, json } from './helpers/api.mjs';

const OWNER = { id: 'owner-id' };
const banksync = getProvider('banksync');
const snaptrade = getProvider('snaptrade');

let net = null;
beforeEach(() => {
    process.env.ISAR_OWNER_USER_ID = OWNER.id;
    process.env.BANKSYNC_API_KEY = 'bs-test-key';
    process.env.SNAPTRADE_CLIENT_ID = 'st-client';
    process.env.SNAPTRADE_CONSUMER_KEY = 'st-key';
});
afterEach(() => { if (net) net.restore(); net = null; });

const ACCOUNT = { uid: 'acc1', accountId: 'acc1', bankId: 'cba' };
const bsTx = id => ({ id, amount: -4, date: '2026-11-20', description: 'Coffee' });

test('F3: BankSync says truncated when the 5-page limit stops it early', async () => {
    let pages = 0;
    net = mockFetch([[/banksync\.io.*\/transactions/, () => { pages++; return json(200, { success: true, data: [bsTx('t' + pages)], meta: { hasMore: true, cursor: 'c' + pages } }); }]]);
    const result = await banksync.getTransactions({ account: ACCOUNT, from: '2026-01-01', user: OWNER });
    assert.equal(pages, 5);
    assert.equal(result.truncated, true);
    assert.equal(result.transactions.length, 5);
});

test('F3: BankSync says not truncated when the list ends', async () => {
    net = mockFetch([[/banksync\.io.*\/transactions/, () => json(200, { success: true, data: [bsTx('t1')], meta: { hasMore: false } })]]);
    const result = await banksync.getTransactions({ account: ACCOUNT, from: '2026-01-01', user: OWNER });
    assert.deepEqual([result.truncated, result.transactions.length, result.skipped], [false, 1, []]);
});

test('F9: BankSync uses the app\'s own date, or tomorrow in UTC when none is sent', async () => {
    net = mockFetch([[/banksync\.io.*\/transactions/, () => json(200, { success: true, data: [], meta: { hasMore: false } })]]);
    await banksync.getTransactions({ account: ACCOUNT, from: '2026-11-01', to: '2026-11-22', user: OWNER });
    await banksync.getTransactions({ account: ACCOUNT, from: '2026-11-01', user: OWNER });
    const tomorrow = new Date();
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const [withTo, without] = net.urls();
    assert.match(withTo, /from=2026-11-01&to=2026-11-22/);
    assert.match(without, new RegExp('&to=' + tomorrow.toISOString().slice(0, 10)));
});

test('F7: SnapTrade negative cash is counted as a debt (negative holding), positive cash as cash', async () => {
    net = mockFetch([
        [/\/accounts\/all/, () => json(200, [{ id: 'st1', net_value: { amount: 9000, currency: 'AUD' } }])],
        [/\/positions\/all/, () => json(200, [{ instrument: { symbol: 'VAS', kind: 'etf' }, units: 100, price: 100, currency: 'AUD' }])],
        [/\/balances/, () => json(200, [{ currency: { code: 'AUD' }, cash: -1000.004 }, { currency: { code: 'USD' }, cash: 50 }])]
    ]);
    const result = await snaptrade.getBalance({ account: { uid: 'st1', accountId: 'st1' }, user: OWNER });
    const cash = result.holdings.filter(h => h.kind === 'cash');
    assert.deepEqual(cash.map(h => [h.symbol, h.quantity, h.price]), [['AUD', -1000, 1], ['USD', 50, 1]]);
    assert.deepEqual(result.holdingsSkipped, []);
    // Holdings add up to the broker's own value: 100 × 100 − 1000 = 9000.
    const total = result.holdings.filter(h => h.currency === 'AUD').reduce((sum, h) => sum + h.quantity * h.price, 0);
    assert.equal(total, result.balance);
});

test('SnapTrade has no transactions yet, in the shared { transactions, truncated, skipped } shape', async () => {
    assert.deepEqual(await snaptrade.getTransactions({ user: OWNER }), { transactions: [], truncated: false, skipped: [] });
});

// --- 13 Dec: each BankSync transaction keeps its currency, so the app can tell a mixed list ---
test('BankSync: each transaction says its currency (or null when the bank didn\'t)', async () => {
    net = mockFetch([[/banksync\.io.*\/transactions/, () => json(200, { success: true, data: [
        { ...bsTx('t1'), currency: 'thb' }, bsTx('t2')
    ], meta: { hasMore: false } })]]);
    const result = await banksync.getTransactions({ account: ACCOUNT, from: '2026-11-01', user: OWNER });
    assert.deepEqual(result.transactions.map(t => t.currency), ['THB', null]);
});
