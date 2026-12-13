// BASELINE tests for js/history.js: they pin what the code does TODAY, so a later change
// can't alter net-worth totals without a test noticing. If a fix changes one of these on
// purpose, update the expected value and say why in the fix log.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, read, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');

// Rates are "1 AUD = X". So 100 USD at USD 0.5 is 200 AUD.
const RECORD = { date: '2026-03-01', balances: { usd: 100, aud: 50 }, rates: { AUD: 1, USD: 0.5, EUR: 0.25 } };
const ACCTS = [{ id: 'usd', currency: 'USD' }, { id: 'aud', currency: 'AUD' }];

test('getRecordTotalAUD converts each balance at the record\'s own rate', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.getRecordTotalAUD(RECORD, ACCTS), 250);       // 100/0.5 + 50/1
});

test('getRecordTotal converts the AUD total into the asked currency', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.getRecordTotal(RECORD, 'AUD', ACCTS), 250);
    assert.equal(app.getRecordTotal(RECORD, 'USD', ACCTS), 125);
    assert.equal(app.getRecordTotal(RECORD, 'EUR', ACCTS), 62.5);
});

test('an account with no balance on the date is skipped, not counted as 0', () => {
    const app = loadBrowser(APP_FILES);
    const accounts = ACCTS.concat([{ id: 'later', currency: 'USD' }]);
    assert.equal(app.getRecordTotal(RECORD, 'AUD', accounts), 250);
});

test('a missing rate makes the whole record unvaluable (null), never a wrong number', () => {
    const app = loadBrowser(APP_FILES);
    const noUsdRate = { ...RECORD, rates: { AUD: 1, EUR: 0.25 } };
    assert.equal(app.getRecordTotal(noUsdRate, 'AUD', ACCTS), null);      // an account's currency
    assert.equal(app.getRecordTotal(RECORD, 'JPY', ACCTS), null);         // the target currency
});

test('getRecordTotal uses ACCOUNTS when no account list is given', () => {
    const app = loadBrowser(APP_FILES);
    read(app, 'ACCOUNTS').push({ id: 'usd', currency: 'USD', balance: 0 });
    assert.equal(app.getRecordTotal(RECORD, 'AUD'), 200);
});

test('getHistoryRecords merges snapshots, account history and today, each at its own day\'s rates', () => {
    // Saved rate history has 9 Jan only; the 15 Jan snapshot carries its own rates.
    const app = loadBrowser(APP_FILES, {
        storage: { 'isar.rateHistory.v1': JSON.stringify({ '2026-01-09': { USD: 0.65, EUR: 0.6 } }) }
    });
    read(app, 'ACCOUNTS').push({
        id: 'acc1', currency: 'USD', balance: 300, userLinked: true, historySource: 'bank',
        history: [{ date: '2026-01-10', balance: 100 }, { date: '2026-02-10', balance: 200 }]
    });
    read(app, 'SAVED').snapshots.push({ date: '2026-01-15', balances: {}, rates: { AUD: 1, USD: 0.6 } });
    const today = app.localISODate(new Date());
    const fallbackUSD = read(app, 'EXCHANGE_RATES').USD;

    const records = plain(app.getHistoryRecords());
    assert.deepEqual(records.map(r => r.date), ['2026-01-10', '2026-01-15', '2026-02-10', today]);
    assert.deepEqual(records.map(r => r.balances), [{ acc1: 100 }, { acc1: 100 }, { acc1: 200 }, { acc1: 300 }]);
    // Precedence: the record's own rates, then the saved rate history on or before the date,
    // then today's rates as a last resort.
    assert.equal(records[0].rates.USD, 0.65);
    assert.equal(records[1].rates.USD, 0.6);
    assert.equal(records[2].rates.USD, 0.65);
    assert.equal(records[3].rates.USD, fallbackUSD);
    assert.equal(records[0].rates.AUD, 1);
    assert.equal(app.getRecordTotal(records[1], 'AUD'), 100 / 0.6);
});

test('percentChange measures against the size of the start, and refuses a zero start', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.percentChange(100, 110), 10);
    assert.equal(app.percentChange(-1000, -800), 20);       // a shrinking debt is a gain
    assert.equal(app.percentChange(0, 50), null);
    assert.equal(app.percentChange(null, 50), null);
});

// --- 13 Dec: the line ends at the last real bank read ---

test('a bank balance not read today: the line ends on the day of its last read, valued at that day\'s rates', () => {
    const day = n => { const d = new Date(Date.now() - n * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const app = loadBrowser(APP_FILES, { storage: { 'isar.rateHistory.v1': JSON.stringify({ [day(27)]: { USD: 0.5 } }) } });
    const read27 = Date.now() - 27 * 864e5;
    read(app, 'ACCOUNTS').push(
        { id: 'bank', currency: 'AUD', balance: 300, userLinked: true, bankAccountId: 'u1', historySource: 'bank', balanceAt: read27,
            history: [{ date: day(40), balance: 500, fromTransactions: true }, { date: day(27), balance: 300 }] },
        { id: 'cash', currency: 'AUD', balance: 100, userLinked: true, historySource: 'manual',
            history: [{ date: day(60), balance: 100 }, { date: day(3), balance: 100 }] }
    );
    read(app, 'SAVED').snapshots.push({ date: day(1), balances: { bank: 300, cash: 100 }, rates: { AUD: 1 } });   // stale copy

    const records = plain(app.getHistoryRecords());
    assert.equal(records[records.length - 1].date, day(27));              // no flat line to today
    assert.deepEqual(records[records.length - 1].balances, { bank: 300, cash: 100 });
    assert.ok(records.every(r => r.date <= day(27)));
    assert.equal(records[records.length - 1].rates.USD, 0.5);             // that day's rate, not today's
});

test('a bank read today, or no bank at all: the line ends today as before', () => {
    const app = loadBrowser(APP_FILES);
    const today = app.localISODate(new Date());
    read(app, 'ACCOUNTS').push({ id: 'bank', currency: 'AUD', balance: 300, userLinked: true, bankAccountId: 'u1', balanceAt: Date.now(),
        history: [{ date: today, balance: 300 }] });
    const records = plain(app.getHistoryRecords());
    assert.equal(records[records.length - 1].date, today);
});

test('a bank read happening later makes the records rebuild (the end date is in the fingerprint)', () => {
    const app = loadBrowser(APP_FILES);
    const today = app.localISODate(new Date());
    const bank = { id: 'bank', currency: 'AUD', balance: 300, userLinked: true, bankAccountId: 'u1', balanceAt: Date.now() - 5 * 864e5,
        history: [{ date: app.localISODate(new Date(Date.now() - 5 * 864e5)), balance: 300 }] };
    read(app, 'ACCOUNTS').push(bank);
    assert.notEqual(app.getHistoryRecords().slice(-1)[0].date, today);
    bank.balanceAt = Date.now();                                            // read again, same balance
    assert.equal(app.getHistoryRecords().slice(-1)[0].date, today);
});
