// Saving accounts (A3), saving on the device (V1), snapshot exchange rates (F5) and combining
// this device's data with the online copy (F6/V2), in the browser code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, read, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const SIGNED_OUT_KEY = 'isar.savedData.v1.signed-out';     // STORAGE_KEY with nobody signed in

// --- A3: one list of account fields ---

test('A3: saveLinkedAccounts keeps every ACCOUNT_FIELDS field, and they all load back', () => {
    const app = loadBrowser(APP_FILES);
    const fields = plain(read(app, 'ACCOUNT_FIELDS'));
    const account = { userLinked: true };
    fields.forEach(f => { account[f] = 'value-of-' + f; });
    Object.assign(account, { id: 'acc-1', balance: 12.5, currency: 'EUR', history: [{ date: '2026-11-01', balance: 12.5 }] });
    read(app, 'ACCOUNTS').push(account);
    app.saveLinkedAccounts();

    const saved = JSON.parse(app.localStorage.getItem(SIGNED_OUT_KEY)).linkedAccounts;
    assert.equal(saved.length, 1);
    fields.forEach(f => assert.deepEqual(saved[0][f], plain(account[f]), 'saved: ' + f));

    const reloaded = loadBrowser(APP_FILES, { storage: { [SIGNED_OUT_KEY]: app.localStorage.getItem(SIGNED_OUT_KEY) } });
    const back = plain(read(reloaded, 'ACCOUNTS').find(a => a.id === 'acc-1'));
    fields.forEach(f => assert.deepEqual(back[f], plain(account[f]), 'loaded: ' + f));
});

test('A3: an account saved in the old shape still loads', () => {
    const old = { linkedAccounts: [{ id: 'linked-abc', bankName: 'Old Bank', name: 'Old Bank', balance: 5, currency: 'EUR', ebUid: 'u9' }] };
    const app = loadBrowser(APP_FILES, { storage: { [SIGNED_OUT_KEY]: JSON.stringify(old) } });
    const account = plain(read(app, 'ACCOUNTS').find(a => a.id === 'linked-abc'));
    assert.equal(account.provider, 'enablebanking');
    assert.equal(account.bankAccountId, 'u9');
    assert.equal(account.userLinked, true);
});

test('A3: makeAccount fills in the usual starting values, and what is given wins', () => {
    const app = loadBrowser(APP_FILES);
    const account = plain(app.makeAccount({ id: 'm1', name: 'savings', balance: 10, currency: 'AUD', addedDate: '2026-11-01' }));
    assert.equal(account.letter, 'S');
    assert.equal(account.userLinked, true);
    assert.equal(account.history[0].date, '2026-11-01');
    assert.equal(account.history[0].balance, 10);
    assert.equal(app.makeAccount({ id: 'm2', name: 'x', balance: 1, currency: 'AUD', color: '#123456' }).color, '#123456');
});

// --- A6: nothing runs on load ---

test('A6: loading storage.js changes nothing until initStorage() runs', () => {
    const app = loadBrowser(APP_FILES, { init: false });
    const sampleCount = read(app, 'ACCOUNTS').length;
    assert.ok(sampleCount > 0, 'the sample accounts are still there before start-up');
    app.initStorage();
    assert.equal(read(app, 'ACCOUNTS').length, 0, 'a real user with sample data off starts with only their own accounts');
});

// --- V1: saving on the device ---

test('V1: a failed save shows one warning per visit, not one per save', () => {
    const app = loadBrowser(APP_FILES);
    let notices = 0;
    app.showNotice = () => { notices++; };
    app.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    app.saveData();
    app.saveData();
    assert.equal(notices, 1);
});

test('V1: past exchange rates older than the window Isar uses are dropped when saving', () => {
    const app = loadBrowser(APP_FILES, { storage: { 'isar.rateHistory.v1': JSON.stringify({ '2019-01-02': { USD: 0.7 }, [app0Today()]: { USD: 0.65 } }) } });
    app.saveRateHistory();
    assert.deepEqual(Object.keys(JSON.parse(app.localStorage.getItem('isar.rateHistory.v1'))), [app0Today()]);
});

function app0Today() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// --- F5: snapshots' exchange rates ---

test('F5: a snapshot notes which ECB day its rates are from (null = built-in backup rates)', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.buildSnapshot('2026-11-01').ratesDate, null);
});

test('F5: snapshots taken on stale or backup rates get their own day\'s ECB rates; others are left alone', () => {
    const app0 = loadBrowser(APP_FILES);
    const builtIn = { AUD: 1 };
    plain(read(app0, 'CURRENCIES')).forEach(c => { builtIn[c.code] = c.fallback; });
    builtIn.AUD = 1;
    const snapshots = [
        { date: '2026-03-03', balances: {}, rates: { AUD: 1, USD: 0.5 }, ratesDate: '2026-02-01' },     // offline: weeks-old rates
        { date: '2026-03-04', balances: {}, rates: { AUD: 1, USD: 0.69 }, ratesDate: '2026-03-04' },    // live
        { date: '2026-03-05', balances: {}, rates: Object.assign({}, builtIn), ratesDate: null },       // backup rates
        { date: '2026-03-06', balances: {}, rates: Object.assign({}, builtIn) },                        // old shape, backup rates
        { date: '2026-03-09', balances: {}, rates: { AUD: 1, USD: 0.42 } }                              // old shape, unknown: kept
    ];
    const app = loadBrowser(APP_FILES, { storage: {
        [SIGNED_OUT_KEY]: JSON.stringify({ snapshots }),
        'isar.rateHistory.v1': JSON.stringify({ '2026-03-02': { USD: 0.7 }, '2026-03-04': { USD: 0.71 }, '2026-03-06': { USD: 0.72 } })
    } });
    assert.equal(app.repairSnapshotRates(), true);
    const after = plain(read(app, 'SAVED').snapshots);
    assert.equal(after[0].rates.USD, 0.7);
    assert.equal(after[0].ratesDate, '2026-03-02');
    assert.equal(after[1].rates.USD, 0.69);              // live rates are never replaced
    assert.equal(after[2].rates.USD, 0.71);
    assert.equal(after[2].ratesDate, '2026-03-04');
    assert.equal(after[3].rates.USD, 0.72);
    assert.equal(after[4].rates.USD, 0.42);
    assert.equal(after[4].ratesDate, undefined);
    assert.equal(after[2].rates.EUR, builtIn.EUR, 'a currency the history lacks keeps the snapshot\'s rate');
    assert.equal(app.repairSnapshotRates(), false, 'running again changes nothing');
});

// --- F6 / V2: combining this device's copy with the online one ---

test('F6: combining keeps both devices\' accounts, snapshots by date and transactions by id', () => {
    const app = loadBrowser(APP_FILES);
    const local = {
        settings: { notifications: true }, displayCurrency: 'EUR', setupDone: true,
        snapshots: [{ date: '2026-11-01', balances: { a: 1 }, rates: {} }, { date: '2026-11-03', balances: { a: 3 }, rates: {} }],
        linkedAccounts: [
            { id: 'a', name: 'Here name', balance: 3, currency: 'EUR', txFetchedAt: 200,
                history: [{ date: '2026-11-01', balance: 1 }, { date: '2026-11-03', balance: 3 }],
                transactions: [{ id: 't1', date: '2026-11-01', amount: -1 }, { id: 't3', date: '2026-11-03', amount: -3 }] },
            { id: 'only-here', name: 'New here', balance: 9, currency: 'EUR' }
        ]
    };
    const remote = {
        settings: { notifications: false }, displayCurrency: 'USD', setupDone: false,
        snapshots: [{ date: '2026-11-01', balances: { a: 100 }, rates: {} }, { date: '2026-11-02', balances: { a: 2 }, rates: {} }],
        linkedAccounts: [
            { id: 'a', name: 'There name', balance: 2, currency: 'EUR', txFetchedAt: 100,
                history: [{ date: '2026-11-02', balance: 2 }],
                transactions: [{ id: 't1', date: '2026-11-01', amount: -1 }, { id: 't2', date: '2026-11-02', amount: -2 },
                    { id: 'p', date: '2026-10-30', amount: -50, category: 'Pending' }] },
            { id: 'only-there', name: 'New there', balance: 7, currency: 'EUR' }
        ]
    };
    const merged = plain(app.mergeSavedData(local, remote, true));      // this device changed last

    assert.equal(merged.displayCurrency, 'EUR');
    assert.equal(merged.settings.notifications, true);
    assert.equal(merged.setupDone, true);
    assert.deepEqual(merged.snapshots.map(s => s.date), ['2026-11-01', '2026-11-02', '2026-11-03']);
    assert.equal(merged.snapshots[0].balances.a, 1, 'the same day: the newer copy wins');
    assert.deepEqual(merged.linkedAccounts.map(a => a.id).sort(), ['a', 'only-here', 'only-there']);

    const a = merged.linkedAccounts.find(x => x.id === 'a');
    assert.equal(a.name, 'Here name');
    assert.deepEqual(a.history.map(h => h.date), ['2026-11-01', '2026-11-02', '2026-11-03']);
    assert.deepEqual(a.transactions.map(t => t.id).sort(), ['t1', 't2', 't3'], 'by id, once each; the staler copy\'s pending one is dropped');
    assert.equal(a.txFetchedAt, 200);
});

test('F6: with the online copy newer, its details win, and still nothing from this device is lost', () => {
    const app = loadBrowser(APP_FILES);
    const local = { displayCurrency: 'EUR', linkedAccounts: [{ id: 'mine', name: 'x', balance: 1, currency: 'EUR' }], snapshots: [] };
    const remote = { displayCurrency: 'USD', linkedAccounts: [], snapshots: [{ date: '2026-11-02', balances: {}, rates: {} }] };
    const merged = plain(app.mergeSavedData(local, remote, false));
    assert.equal(merged.displayCurrency, 'USD');
    assert.deepEqual(merged.linkedAccounts.map(a => a.id), ['mine']);
    assert.equal(merged.snapshots.length, 1);
});

test('F6: copies with missing or broken parts combine without throwing', () => {
    const app = loadBrowser(APP_FILES);
    const merged = plain(app.mergeSavedData({ linkedAccounts: [null, { id: 'a', balance: 1, currency: 'EUR' }] }, {}, true));
    assert.deepEqual(merged.linkedAccounts.map(a => a.id), ['a']);
    assert.deepEqual(merged.snapshots, []);
});

test('V2: no internet shows "offline"; a server refusal shows a notice, once per visit', () => {
    const app = loadBrowser(APP_FILES);
    let notices = 0;
    app.showNotice = () => { notices++; };
    app.navigator.onLine = true;
    app.reportCloudFailure({ message: 'TypeError: Failed to fetch' }, 'title');
    assert.equal(notices, 0);
    app.reportCloudFailure({ message: 'new row violates row-level security policy', code: '42501' }, 'title');
    app.reportCloudFailure({ message: 'new row violates row-level security policy', code: '42501' }, 'title');
    assert.equal(notices, 1);
    app.navigator.onLine = false;
    assert.equal(app.isOfflineError({ message: 'anything' }), true);
});
