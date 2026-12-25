// F1 (UI Expert review, 25 Dec 2026): after tapping the rates refresh button, the new numbers go
// on screen as soon as the rates arrive. Before, Isar held them back until 1.2 s had passed, then
// faded the balance in from 30% with a blur for 0.55 s. Only the spinner keeps a minimum time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, scriptOrder, read } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1', 'css', 'styles.css'), 'utf8');

function fastRates() {
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ date: '2026-12-24', rates: { USD: 0.66, EUR: 0.61 } }) });
}

test('F1: a manual refresh draws the new numbers at once and holds only the spinner', async () => {
    const app = loadBrowser(APP_FILES, { globals: { fetch: fastRates } });
    const events = [];
    const at = name => () => events.push([name, Date.now()]);
    for (const name of ['revalueHoldings', 'recordDailySnapshot', 'renderPortfolioValue', 'renderGraph', 'refreshAccountViews', 'renderCurrencyMenu', 'updateRatesStatus', 'playRefreshAnimations']) {
        app[name] = at(name);
    }
    app.setRatesRefreshingUI = on => events.push([on ? 'spinner on' : 'spinner off', Date.now()]);

    const started = Date.now();
    await app.fetchLiveRates(true);

    const when = name => { const e = events.find(x => x[0] === name); assert.ok(e, name + ' ran'); return e[1] - started; };
    assert.ok(when('renderPortfolioValue') < 300, 'balance drawn ' + when('renderPortfolioValue') + ' ms after the tap');
    assert.ok(when('playRefreshAnimations') < 300, 'number change plays as the numbers change');
    assert.ok(when('spinner off') >= read(app, 'MIN_REFRESH_MS') - 20, 'spinner still kept up for its minimum time');
    const order = events.map(e => e[0]);
    assert.ok(order.indexOf('renderPortfolioValue') < order.indexOf('spinner off'));
    assert.ok(order.indexOf('updateRatesStatus') > order.indexOf('spinner off'), '"Updated" shows once the spinner stops');
    assert.equal(read(app, 'ratesRefreshing'), false);
    assert.equal(read(app, 'EXCHANGE_RATES').USD, 0.66);
});

test('F1: an automatic refresh never waits', async () => {
    const app = loadBrowser(APP_FILES, { globals: { fetch: fastRates } });
    for (const name of ['revalueHoldings', 'recordDailySnapshot', 'renderPortfolioValue', 'renderGraph', 'refreshAccountViews', 'renderCurrencyMenu', 'updateRatesStatus']) app[name] = () => {};
    const started = Date.now();
    await app.fetchLiveRates(false);
    assert.ok(Date.now() - started < 300);
});

test('F1: the number-change animation is short, opacity only, and starts readable', () => {
    const keyframes = CSS.match(/@keyframes valueRefresh \{[^\n]*\}/);
    assert.ok(keyframes, 'valueRefresh keyframes found');
    assert.doesNotMatch(keyframes[0], /blur|transform/, 'no blur or movement on a balance');
    const from = keyframes[0].match(/(?:from|0%) \{ opacity: ([\d.]+)/);
    assert.ok(from && Number(from[1]) >= 0.5, 'starts at least half visible');
    const duration = CSS.match(/\.value-refresh \{ animation: valueRefresh ([\d.]+)s/);
    assert.ok(duration && Number(duration[1]) <= 0.25, 'lasts 0.25 s or less');
});
