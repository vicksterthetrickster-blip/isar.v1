// BASELINE tests for past exchange rates in js/rates.js (pin today's behaviour).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');

// Rates saved on this device are "1 AUD = X", one set per ECB working day.
// 6–7 Mar 2026 is a weekend in this made-up set: Fri 6th is the last working day.
const SAVED_RATES = {
    '2026-03-02': { USD: 0.70, EUR: 0.60 },
    '2026-03-03': { USD: 0.71, EUR: 0.61 },
    '2026-03-06': { USD: 0.72, EUR: 0.64 }
};

function appWithRates(rates) {
    return loadBrowser(APP_FILES, { storage: { 'isar.rateHistory.v1': JSON.stringify(rates) } });
}

test('rateDateOnOrBefore finds the newest saved date on or before the day', () => {
    const app = appWithRates(SAVED_RATES);
    assert.equal(app.rateDateOnOrBefore('2026-03-03'), '2026-03-03');    // exact day
    assert.equal(app.rateDateOnOrBefore('2026-03-04'), '2026-03-03');    // a gap uses the day before
    assert.equal(app.rateDateOnOrBefore('2026-03-08'), '2026-03-06');    // weekend uses Friday
    assert.equal(app.rateDateOnOrBefore('2099-01-01'), '2026-03-06');    // after the last day: the last day
});

test('rateDateOnOrBefore is null before the first saved day, or with nothing saved', () => {
    assert.equal(appWithRates(SAVED_RATES).rateDateOnOrBefore('2026-03-01'), null);
    assert.equal(appWithRates({}).rateDateOnOrBefore('2026-03-03'), null);
});

test('getRateOnDate converts between any two currencies through AUD', () => {
    const app = appWithRates(SAVED_RATES);
    const usdToEur = app.getRateOnDate('2026-03-08', 'USD', 'EUR');
    assert.equal(usdToEur.rateDate, '2026-03-06');
    assert.equal(usdToEur.rate, 0.64 / 0.72);
    assert.equal(app.getRateOnDate('2026-03-02', 'AUD', 'USD').rate, 0.70);
    assert.equal(app.getRateOnDate('2026-03-02', 'USD', 'JPY'), null);     // a currency we don't have
    assert.equal(app.getRateOnDate('2026-03-01', 'USD', 'EUR'), null);     // a date we don't have
});
