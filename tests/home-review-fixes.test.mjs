// Fixes from the fintech UI and efficiency review (5 Dec 2026):
//   U1  balance freshness (balanceAt, "Updated 2h ago", amber dot after a day)
//   E2  coming back to the app reads the banks at most every 5 minutes
//   U9  regular payments: cleaned payee names, weekly / monthly / yearly
//   E6  getHistoryRecords is worked out once until something it uses changes
//   U7  "Download my data" and confirming by typing DELETE

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, read, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const HOUR = 3600 * 1000;

// --- U1: freshness ---

test('U1: balanceAt is one of the fields saved with an account, and new accounts start with it', () => {
    const app = loadBrowser(APP_FILES);
    assert.ok(read(app, 'ACCOUNT_FIELDS').includes('balanceAt'));
    const before = Date.now();
    const account = app.makeAccount({ id: 'a', name: 'Cash', balance: 10, currency: 'AUD' });
    assert.ok(account.balanceAt >= before && account.balanceAt <= Date.now());
});

test('U1: an account saved before balanceAt existed uses its newest history point', () => {
    const app = loadBrowser(APP_FILES);
    const old = { history: [{ date: '2026-12-01', time: '09:30', balance: 5 }, { date: '2026-12-03', balance: 6, fromTransactions: true }] };
    assert.equal(app.balanceTime(old), new Date(2026, 11, 1, 9, 30).getTime());     // the one worked out from payments doesn't count
    assert.equal(app.balanceTime({ balanceAt: 1234 }), 1234);
    assert.equal(app.balanceTime({}), null);
});

test('U1: only a connected account more than a day old gets the amber dot', () => {
    const app = loadBrowser(APP_FILES);
    const now = Date.parse('2026-12-05T12:00:00Z');
    assert.equal(app.isBalanceStale({ bankAccountId: 'x', balanceAt: now - 25 * HOUR }, now), true);
    assert.equal(app.isBalanceStale({ bankAccountId: 'x', balanceAt: now - 23 * HOUR }, now), false);
    assert.equal(app.isBalanceStale({ balanceAt: now - 90 * 24 * HOUR }, now), false);       // typed in by hand: no dot
    const oldest = app.oldestBalance([{ bankAccountId: 'a', balanceAt: now - 2 * HOUR }, { bankAccountId: 'b', balanceAt: now - 30 * HOUR }], now);
    assert.deepEqual(plain(oldest), { time: now - 30 * HOUR, stale: true });
});

test('U1: rows say "Updated …" for your accounts and show a Sample chip for sample ones', () => {
    const app = loadBrowser(APP_FILES);
    const mine = app.rowFreshnessHTML([{ userLinked: true, bankAccountId: 'x', balanceAt: Date.now() - 2 * HOUR }]);
    assert.match(mine, /Updated 2h ago/);
    assert.doesNotMatch(mine, /stale-dot/);
    assert.match(app.rowFreshnessHTML([{ userLinked: true, bankAccountId: 'x', balanceAt: Date.now() - 48 * HOUR }]), /stale-dot/);
    assert.match(app.rowFreshnessHTML([{ id: 'westpac' }]), /sample-chip/);       // U8
});

test('U1: a bank read records balanceAt, but only counts as a change to save every 6 hours', () => {
    const app = loadBrowser(APP_FILES);
    const now = Date.parse('2026-12-05T12:00:00Z');
    const account = {};
    assert.equal(app.noteBalanceRead(account, now), true);                 // never read before: save it
    assert.equal(account.balanceAt, now);
    assert.equal(app.noteBalanceRead(account, now + HOUR), false);         // read again soon: memory only
    assert.equal(account.balanceAt, now + HOUR);
    assert.equal(app.noteBalanceRead(account, now + 8 * HOUR), true);
});

test('U1: an unchanged balance from the bank still updates balanceAt', () => {
    const app = loadBrowser(APP_FILES);
    const accounts = read(app, 'ACCOUNTS');
    accounts.push({ id: 'eb-1', provider: 'enablebanking', bankAccountId: '1', name: 'Main', currency: 'EUR', balance: 50,
        history: [{ date: '2026-12-01', balance: 50 }], userLinked: true, balanceAt: Date.now() - 3 * HOUR });
    const before = Date.now();
    app.applyIncomingAccount({ provider: 'enablebanking', uid: '1', balance: 50, currency: 'EUR' });
    assert.ok(accounts[accounts.length - 1].balanceAt >= before);
});

// --- E2: sync cooldown ---

test('E2: coming back reads the banks only if the last read was 5 minutes ago or more', () => {
    const app = loadBrowser(APP_FILES);
    const now = Date.parse('2026-12-05T12:00:00Z');
    assert.equal(app.bankSyncDue(now - 4 * 60000, 0, now), false);
    assert.equal(app.bankSyncDue(now - 5 * 60000, 0, now), true);
    assert.equal(app.bankSyncDue(0, 0, now), true);                       // never read this visit
});

test('E2: after starting a bank connection the next return always reads, so the new bank shows', () => {
    const app = loadBrowser(APP_FILES);
    const now = Date.parse('2026-12-05T12:00:00Z');
    assert.equal(app.bankSyncDue(now - 60000, now - 30000, now), true);
    assert.equal(app.bankSyncDue(now - 30000, now - 60000, now), false);   // already read since
});

test('fix 8: back in the app, "Updated X ago" is drawn again even when no bank read is due', () => {
    const app = loadBrowser(APP_FILES);
    const calls = [];
    app.renderAccountRows = () => calls.push('rows');
    app.renderBalanceFreshness = () => calls.push('freshness');
    app.syncConnectedBanks = () => calls.push('sync');
    read(app, 'lastBankSyncAt = Date.now()');                           // read a minute ago: none due
    app.appReturned();
    assert.deepEqual(calls, ['rows', 'freshness']);
    read(app, 'lastBankSyncAt = 0');
    app.appReturned();
    assert.deepEqual(calls.slice(2), ['rows', 'freshness', 'sync']);
});

test('fix 8: an account valued from its holdings notes when its value was last worked out', () => {
    const app = loadBrowser(APP_FILES);
    const account = app.makeAccount({ id: 'broker', name: 'Broker', balance: 0, currency: 'AUD', category: 'investment' });
    account.balanceAt = 1;
    account.holdings = [{ id: 'h1', kind: 'cash', symbol: 'AUD', name: 'Cash', quantity: 1, price: 250, currency: 'AUD' }];
    read(app, 'ACCOUNTS').push(account);
    const before = Date.now();
    app.revalueHoldings();
    assert.equal(account.balance, 250);
    assert.ok(account.balanceAt >= before, 'balanceAt moved on with the new value');
});

test('fix 9: pull to refresh keeps spinning until a bank read that was already running ends', async () => {
    const app = loadBrowser(APP_FILES, { storage: { 'isar.auth.v1': JSON.stringify({ session: { userId: 'u1' } }) } });
    read(app, 'cloudReady = true');
    let answer = null;
    app.callServer = () => new Promise(resolve => { answer = resolve; });
    app.fetchLiveRates = async () => {};
    app.refreshHoldingPrices = async () => {};
    app.renderBalanceFreshness = () => {};
    app.renderAccountRows = () => {};
    app.reportBankProblems = () => {};
    const first = app.syncConnectedBanks();                    // e.g. the 5-minute timer
    assert.equal(app.syncConnectedBanks(), first, 'asking again gives the same read');
    let done = false;
    const refresh = app.refreshHome().then(() => { done = true; });
    assert.equal(app.refreshHome(), app.refreshHome(), 'one refresh at a time');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(done, false, 'still spinning while the bank read runs');
    answer({ ok: true, accounts: [] });
    await refresh;
    assert.equal(done, true);
    assert.notEqual(app.syncConnectedBanks(), first, 'a later ask starts a new read');
});

test('fix 9: a refresh button works without a touch screen, and spins until done', async () => {
    const app = loadBrowser(APP_FILES);
    const classes = new Set();
    const button = { classList: { add: c => classes.add(c), remove: c => classes.delete(c) }, setAttribute: () => {}, removeAttribute: () => {} };
    app.document.getElementById = id => (id === 'refresh-btn' ? button : null);
    let finish;
    app.refreshHome = () => new Promise(resolve => { finish = resolve; });
    const clicked = app.refreshFromButton();
    assert.ok(classes.has('spinning'));
    finish();
    await clicked;
    assert.ok(!classes.has('spinning'));
});

// --- U9: regular payments ---

test('U9: payee names are cleaned before grouping', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.cleanMerchantName('NETFLIX.COM 4829 SYDNEY 12/03'), 'netflix.com sydney');
    assert.equal(app.cleanMerchantName('Netflix.com 5531 Sydney 12/04'), 'netflix.com sydney');
    assert.equal(app.cleanMerchantName('Spotify P1A2B3C4'), 'spotify');
    assert.equal(app.cleanMerchantName('  Gym-Co, Ref #00123  '), 'gym-co ref');
    assert.equal(app.cleanMerchantName('12345'), '');
    assert.equal(app.cleanMerchantName(undefined), '');
});

function appWithPayments(payments) {
    const app = loadBrowser(APP_FILES);
    read(app, 'ACCOUNTS').push({ id: 'bank', name: 'Bank', currency: 'AUD', balance: 0, userLinked: true,
        history: [], transactions: payments.map((p, i) => Object.assign({ id: 't' + i, category: 'Bills' }, p)) });
    return app;
}

const TODAY = '2026-12-05';
const daysAgo = n => { const d = new Date(TODAY + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

test('U9: a monthly payment with a changing reference is found once, valued for a year', () => {
    const app = appWithPayments([
        { date: daysAgo(65), amount: -15.99, description: 'NETFLIX.COM 4829 12/10' },
        { date: daysAgo(35), amount: -15.99, description: 'NETFLIX.COM 5531 12/11' },
        { date: daysAgo(5), amount: -15.99, description: 'NETFLIX.COM 7710 12/12' }
    ]);
    const found = plain(app.getRecurringPayments(TODAY));
    assert.equal(found.length, 1);
    assert.equal(found[0].every, 'monthly');
    assert.equal(found[0].description, 'NETFLIX.COM 7710 12/12');           // the newest payment's own words
    assert.ok(Math.abs(found[0].yearly - 15.99 * 12) < 1e-9);
});

test('U9: weekly and yearly payments are found too', () => {
    const app = appWithPayments([
        { date: daysAgo(21), amount: -12, description: 'Gym Co 001' },
        { date: daysAgo(14), amount: -12, description: 'Gym Co 002' },
        { date: daysAgo(7), amount: -12, description: 'Gym Co 003' },
        { date: daysAgo(0), amount: -12, description: 'Gym Co 004' },
        { date: daysAgo(380), amount: -600, description: 'CarInsure Policy 2025' },
        { date: daysAgo(15), amount: -640, description: 'CarInsure Policy 2026' }
    ]);
    const found = plain(app.getRecurringPayments(TODAY));
    const byName = Object.fromEntries(found.map(r => [r.every, r]));
    assert.deepEqual(found.map(r => r.every).sort(), ['weekly', 'yearly']);
    assert.ok(Math.abs(byName.weekly.yearly - 12 * 52) < 1e-9);
    assert.ok(Math.abs(byName.yearly.yearly - 620) < 1e-9);
});

test('U9: irregular gaps, very different amounts and one-off payments are not regular', () => {
    const app = appWithPayments([
        { date: daysAgo(70), amount: -20, description: 'Cafe' },
        { date: daysAgo(50), amount: -20, description: 'Cafe' },
        { date: daysAgo(3), amount: -20, description: 'Cafe' },
        { date: daysAgo(60), amount: -10, description: 'Power bill' },
        { date: daysAgo(30), amount: -90, description: 'Power bill' },
        { date: daysAgo(0), amount: -10, description: 'Power bill' },
        { date: daysAgo(200), amount: -300, description: 'Flight' }
    ]);
    assert.deepEqual(plain(app.getRecurringPayments(TODAY)), []);
});

// --- E6: history memo ---

function countingApp() {
    const app = loadBrowser(APP_FILES);
    const build = app.buildHistoryRecords;
    let builds = 0;
    app.buildHistoryRecords = () => { builds++; return build(); };
    read(app, 'ACCOUNTS').push({ id: 'acc', currency: 'USD', balance: 100, userLinked: true, historySource: 'bank',
        history: [{ date: '2026-01-10', balance: 50 }] });
    return { app, builds: () => builds };
}

test('E6: asking again with nothing changed reuses the records', () => {
    const { app, builds } = countingApp();
    const first = app.getHistoryRecords();
    app.getHistorySeries('AUD', 'All Time');
    app.getPastMonthChange('AUD');
    assert.equal(app.getHistoryRecords(), first);
    assert.equal(builds(), 1);
});

test('E6: a new balance, a new snapshot, new rates or a save all rebuild them', () => {
    const { app, builds } = countingApp();
    const total = () => app.getRecordTotal(app.getHistoryRecords().at(-1), 'AUD');
    const start = total();

    read(app, 'ACCOUNTS').at(-1).balance = 200;                     // a balance changed
    assert.ok(Math.abs(total() - start * 2) < 1e-9);
    assert.equal(builds(), 2);

    read(app, 'EXCHANGE_RATES').USD = read(app, 'EXCHANGE_RATES').USD / 2;      // rates changed
    assert.ok(Math.abs(total() - start * 4) < 1e-9);
    assert.equal(builds(), 3);

    read(app, 'SAVED').snapshots.push({ date: '2026-02-01', balances: { acc: 70 }, rates: { AUD: 1, USD: 0.7 } });
    assert.ok(plain(app.getHistoryRecords()).some(r => r.date === '2026-02-01'));
    assert.equal(builds(), 4);

    app.saveData();                                                 // e.g. a snapshot's rates repaired in place
    app.getHistoryRecords();
    assert.equal(builds(), 5);
});

test('E6: the history added to an account in place is seen', () => {
    const { app } = countingApp();
    app.getHistoryRecords();
    read(app, 'ACCOUNTS').at(-1).history.push({ date: '2026-03-01', balance: 80 });
    assert.ok(plain(app.getHistoryRecords()).some(r => r.date === '2026-03-01'));
});

// --- U7: data export and typed confirmation ---

test('U7: only exactly DELETE confirms', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.isDeleteTyped('DELETE'), true);
    assert.equal(app.isDeleteTyped('  DELETE '), true);
    for (const text of ['delete', 'DELET', 'DELETE!', '', undefined]) assert.equal(app.isDeleteTyped(text), false);
});

test('U7: the export has your accounts as saved, snapshots and settings, and no provider session ids', () => {
    const app = loadBrowser(APP_FILES);
    read(app, 'ACCOUNTS').push(app.makeAccount({ id: 'mine', name: 'Savings', balance: 42, currency: 'EUR', notSaved: 'x' }));
    read(app, 'SAVED').snapshots.push({ date: '2026-12-01', balances: { mine: 40 }, rates: { AUD: 1 } });
    const now = Date.parse('2026-12-05T10:00:00Z');
    const data = plain(app.buildDataExport(now, [{ provider: 'enablebanking', bank_name: 'BBVA', accounts: [] }]));
    assert.equal(data.exportedAt, '2026-12-05T10:00:00.000Z');
    assert.equal(data.version, read(app, 'APP_VERSION'));
    assert.deepEqual(data.accounts.map(a => a.id), ['mine']);
    assert.equal(data.accounts[0].notSaved, undefined, 'exactly the saved fields');
    assert.equal(data.snapshots.length, 1);
    assert.equal(data.bankConnections[0].bank_name, 'BBVA');
    assert.ok(!read(app, 'EXPORT_CONNECTION_COLUMNS').includes('session_id'));
});

// --- E5: the globe only keeps drawing while something on it moves ---

test('E5: with less motion asked for, a still globe stops asking for frames', () => {
    const still = loadBrowser(APP_FILES, { globals: { matchMedia: () => ({ matches: true, addEventListener: () => {} }) } });
    assert.equal(still.globeIsMoving(), false);
    still.selectGlobeCurrency('EUR');                              // turning towards a place: moving
    assert.equal(still.globeIsMoving(), true);
    const moving = loadBrowser(APP_FILES);                         // motion allowed: it spins and pulses
    assert.equal(moving.globeIsMoving(), true);
});
