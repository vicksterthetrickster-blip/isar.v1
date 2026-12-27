// Globe exchange rates (UI Expert, 26 Dec 2026). Replaces the "Measured in" pill, the currency
// picker and the −20..20% slider with: a currency sheet (tap a place), a "Currency risk" summary
// card, and a "This week" pill that opens "Rate moves". Rates: ECB data via Frankfurter (forex.js).
// 1. The maths, on fixed made-up series: dates, cross rates, changes, 1-year stats, typical year
//    (volatility), bad year, shock (worst 12 months), what rates did to today's balance, events.
// 2. Fetching: one request for all your currencies, codes only; saved for the day; offline uses
//    the saved copy; nothing saved + offline = a clear "couldn't load"; a code the ECB lacks.
// 3. The sheets: normal, no rate history, the display currency itself, Hide balances.
// 4. The pill ranks your biggest 1-week movers; the card total is whole units (no drift).
// 5. The page: the old pill, picker and slider are gone; the chart never drags the sheet.
// 6. Review fixes (Constible money + security, 26 Dec 2026): Typical/Bad from real 12-month moves
//    (a trending currency like TRY), holdings counted in their own currency, one ECB rate per
//    sheet, debts on the card, overdrawn accounts, stopped currencies, saved-copy checks, size
//    caps, forgetting the copy on sign-out / clear / delete, a display currency other than AUD.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, read, plain, scriptOrder } from './helpers/load-browser.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'isar.v1');
const HTML = readFileSync(join(APP, 'index.html'), 'utf8');
const CSS = readFileSync(join(APP, 'css', 'styles.css'), 'utf8');
const noop = () => {};
const DEMO = { 'isar.auth.v1': JSON.stringify({ session: { demo: true } }) };     // sample accounts: AUD, EUR, GBP, USD

// Every weekday (an ECB working day, near enough) from `start` to `end`, as YYYY-MM-DD.
function weekdays(start, end) {
    const out = [];
    for (let t = Date.parse(start + 'T00:00:00Z'); t <= Date.parse(end + 'T00:00:00Z'); t += 864e5) {
        const day = new Date(t).getUTCDay();
        if (day !== 0 && day !== 6) out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
}
const points = (dates, price) => dates.map((date, i) => ({ date, t: Date.parse(date + 'T00:00:00Z'), value: price(i, date) }));

// Every calendar day from `start` to `end` (a 12-month step then always lands on a real point).
function everyDay(start, end) {
    const out = [];
    for (let t = Date.parse(start + 'T00:00:00Z'); t <= Date.parse(end + 'T00:00:00Z'); t += 864e5) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
}

// A Frankfurter answer (1 AUD = X) where 1 `code` costs prices[code](i, date) AUD on day i
// (null: no rate that day).
function frankfurter(dates, prices) {
    const rates = {};
    dates.forEach((date, i) => {
        rates[date] = {};
        Object.keys(prices).forEach(code => { const p = prices[code](i, date); if (p !== null) rates[date][code] = 1 / p; });
    });
    return { amount: 1, base: 'AUD', start_date: dates[0], end_date: dates[dates.length - 1], rates };
}

function load(options) {
    const opts = options || {};
    const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'), {
        storage: Object.assign({}, DEMO, opts.storage),
        globals: Object.assign({ document: opts.document || {
            getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
            addEventListener: noop, removeEventListener: noop, createElement: () => ({ style: {} }),
            documentElement: { style: {} }, body: { style: {} }
        } }, opts.fetch ? { fetch: opts.fetch } : {})
    });
    app.refreshActiveTab = noop;                 // main.js isn't loaded
    return app;
}
const setSeries = (app, series) => { app.__series = series; read(app, 'fxSeries = __series'); };

// --- 1. The maths ---

test('dates: months and years roll back to a real day; lookups find the working day before', () => {
    const app = load();
    assert.equal(app.shiftDate('2026-12-24', 0, -1), '2026-11-24');
    assert.equal(app.shiftDate('2026-03-31', 0, -1), '2026-02-28');
    assert.equal(app.shiftDate('2024-02-29', 0, 0, -1), '2023-02-28');
    assert.equal(app.shiftDate('2026-12-24', -7), '2026-12-17');
    const pts = points(['2026-12-18', '2026-12-21', '2026-12-22'], i => i + 1);
    assert.equal(app.pointOnOrBefore(pts, '2026-12-20').date, '2026-12-18', 'a weekend uses Friday');
    assert.equal(app.pointOnOrBefore(pts, '2026-12-17'), null);
});

test('cross rates: 1 GBP in AUD and in EUR from AUD-based ECB rates; codes the ECB lacks are dropped', () => {
    const app = load();
    const dates = ['2026-12-23', '2026-12-24'];
    const data = frankfurter(dates, { GBP: () => 2, EUR: () => 1.6 });
    const series = app.parseFxSeries(data, ['EUR', 'GBP', 'ISK'], '2026-12-24');
    assert.deepEqual(plain(series.codes), ['EUR', 'GBP']);
    assert.deepEqual(plain(series.asked), ['EUR', 'GBP', 'ISK'], 'ISK was asked for: not asked again today');
    assert.equal(app.pairPoints(series, 'GBP', 'AUD')[1].value, 2);
    assert.ok(Math.abs(app.pairPoints(series, 'GBP', 'EUR')[1].value - 1.25) < 1e-12, '2 AUD / 1.6 AUD');
    assert.ok(Math.abs(app.pairPoints(series, 'AUD', 'GBP')[0].value - 0.5) < 1e-12);
    assert.deepEqual(plain(app.pairPoints(series, 'ISK', 'AUD')), []);
    assert.throws(() => app.parseFxSeries({ base: 'USD', rates: {} }, ['GBP'], 'x'), /Unexpected/);
});

test('changes: 1 day, 1 week, 1 month, 1 year; null where history is too short', () => {
    const app = load();
    const dates = weekdays('2025-12-01', '2026-12-24');
    const pts = points(dates, (i, d) => d >= '2026-12-24' ? 1.1 : d >= '2026-12-17' ? 1.0 : d >= '2026-11-24' ? 0.8 : 0.5);
    const c = app.rateChanges(pts);
    assert.ok(Math.abs(c.d1 - 10) < 1e-9, '1.0 -> 1.1');
    assert.ok(Math.abs(c.w1 - 10) < 1e-9, 'on 17 Dec it was 1.0');
    assert.ok(Math.abs(c.m1 - 37.5) < 1e-9, 'on 24 Nov it was 0.8');
    assert.ok(Math.abs(c.y1 - 120) < 1e-9, 'on 24 Dec 2025 it was 0.5');
    assert.equal(app.rateChanges(pts.slice(-3)).y1, null);
    const stats = app.yearStats(pts);
    assert.equal(stats.high.value, 1.1);
    assert.equal(stats.low.value, 0.5);
    assert.ok(stats.vsAverage > 0, 'today is above the 1-year average');
});

test('typical year: 1 standard deviation of daily log returns over 2 years, scaled by √(days a year)', () => {
    const app = load();
    // Every day alternates up and down by exactly 1% (log): the daily standard deviation is 0.01,
    // and there are about 260.9 weekdays a year, so a typical year is about 0.01 × √260.9 = 16.2%.
    const pts = points(weekdays('2022-01-03', '2026-12-24'), i => Math.exp(0.01 * (i % 2)));
    const vol = app.annualVolatility(pts);
    assert.ok(Math.abs(vol - 0.01 * Math.sqrt(260.9)) < 0.0005, 'got ' + vol);
    assert.equal(app.annualVolatility(points(weekdays('2026-11-01', '2026-12-24'), i => 1 + i / 100)), null, 'under 60 days: no claim');
    assert.equal(app.annualVolatility(points(weekdays('2024-01-01', '2026-12-24'), () => 2)), 0, 'a flat rate never moves');
});

test('shock: the worst 12-month fall (or rise, for money owed) in the history, with its dates', () => {
    const app = load();
    const dates = weekdays('2015-01-01', '2020-12-31');
    const pts = points(dates, (i, d) => d < '2016-06-01' ? 1 : d < '2016-12-01' ? 1 - 0.2 * (Date.parse(d) - Date.parse('2016-06-01')) / (Date.parse('2016-12-01') - Date.parse('2016-06-01'))
        : d < '2018-06-01' ? 0.8 : d < '2018-12-01' ? 0.8 + 0.4 * (Date.parse(d) - Date.parse('2018-06-01')) / (Date.parse('2018-12-01') - Date.parse('2018-06-01')) : 1.2);
    const fall = app.worstYearMove(pts, -1);
    assert.ok(Math.abs(fall.pct + 20) < 1e-9, 'fell 20%: ' + fall.pct);
    assert.ok(fall.from < '2016-06-01' && fall.to >= '2016-12-01', fall.from + ' to ' + fall.to);
    assert.ok(Math.abs(app.worstYearMove(pts, 1).pct - 50) < 1e-9, '0.8 -> 1.2');
    assert.equal(app.worstYearMove(pts.slice(0, 100), -1), null, 'less than a year: no shock');

    // Scenarios on $10,000 held: shock = −$2,000. On $10,000 owed, the rise hurts: −$5,000.
    const held = app.fxScenarios(pts, 10000), owed = app.fxScenarios(pts, -10000);
    assert.equal(held.shock.change, -2000);
    assert.equal(owed.shock.change, -5000);
    assert.ok(owed.shock.pct > 0, 'a rise, for money owed');
});

// A price of 2.0 in even years and 2.2 in odd years, every calendar day: every 12-month move is
// either +10% (even to odd) or −1/11 = −9.09% (odd to even). From 24 Dec 2021 to 24 Dec 2026,
// 732 of the moves are falls and 730 rises, so the middle-sized move is 9.09%.
const SAW_DAYS = everyDay('2021-12-24', '2026-12-24');
const saw = (i, date) => Number(date.slice(0, 4)) % 2 ? 2.2 : 2.0;

test('M1 scenarios: typical = middle-sized real 12-month move, bad = 1 in 10 against you, whole units', () => {
    const app = load();
    const pts = points(SAW_DAYS, saw);
    const moves = app.yearMoves(pts);
    assert.equal(moves.length, 1462);
    assert.equal(moves.filter(m => m < 0).length, 732);
    const held = app.fxScenarios(pts, 22000), owed = app.fxScenarios(pts, -22000);
    assert.equal(held.method, 'history');
    assert.ok(Math.abs(held.typical.pct - 100 / 11) < 1e-9, 'typical ' + held.typical.pct);
    assert.equal(held.typical.change, 2000, '22,000 × 1/11');
    assert.ok(Math.abs(held.bad.pct + 100 / 11) < 1e-9, 'held: a fall');
    assert.equal(held.bad.change, -2000);
    assert.ok(Math.abs(owed.bad.pct - 10) < 1e-9, 'owed: a rise of 10%');
    assert.equal(owed.bad.change, -2200);
    assert.equal(held.trend, null, 'up and down in turn: no trend');
    for (const k of ['typical', 'bad', 'shock']) assert.ok(Number.isInteger(held[k].change), k + ' is whole');
});

test('M1: a currency that falls most years (like TRY against AUD) gets a Bad year at least as big as its real typical fall, and a plain warning', () => {
    const app = load();
    // About −20% a year, with a ±3% wobble, for 10 years.
    const days = weekdays('2016-12-26', '2026-12-24');
    const pts = points(days, (i, d) => Math.exp(-0.223 * (Date.parse(d) - Date.parse('2016-12-26')) / (365.25 * 864e5)) * (1 + 0.03 * Math.sin(i / 9)));
    // The real 12-month moves of the last 5 years, worked out here by hand (no app code).
    const real = [];
    for (let i = 0; i < pts.length; i++) {
        const before = new Date(pts[i].t); before.setUTCFullYear(before.getUTCFullYear() - 1);
        const from = [...pts].reverse().find(p => p.t <= before.getTime());
        if (from && from.date >= '2021-12-24') real.push((pts[i].value / from.value - 1) * 100);
    }
    real.sort((a, b) => a - b);
    const typicalFall = real[Math.floor(real.length / 2)];
    assert.ok(typicalFall < -15, 'it really falls about 20% most years: ' + typicalFall);
    const s = app.fxScenarios(pts, 10000);
    assert.ok(s.bad.pct <= typicalFall, 'Bad ' + s.bad.pct.toFixed(1) + '% is at least the typical real fall ' + typicalFall.toFixed(1) + '%');
    assert.equal(s.trend, 'fell');
    const old = -2 * app.annualVolatility(pts) * 100;
    assert.ok(old > typicalFall, 'the old 2σ "bad year" (' + old.toFixed(1) + '%) was milder than a normal year: the bug');
    assert.equal(app.fxScenarios(pts, -10000).bad.pct, 0, 'owed: it never rose, so a bad year is no change, never a gain');
    assert.equal(app.fxTrendText('TRY', 'AUD', 'fell'), 'TRY has fallen against AUD in most recent years.');
});

test('M5: with under 2 years of history, typical and bad come from daily moves, as real (log) moves', () => {
    const app = load();
    const pts = points(weekdays('2025-06-01', '2026-12-24'), i => Math.exp(0.01 * (i % 2)));
    assert.equal(app.yearMoves(pts), null);
    const vol = app.annualVolatility(pts);
    const held = app.fxScenarios(pts, 10000), owed = app.fxScenarios(pts, -10000);
    assert.equal(held.method, 'volatility');
    assert.ok(Math.abs(held.bad.pct - (Math.exp(-2 * vol) - 1) * 100) < 1e-9);
    assert.ok(Math.abs(owed.bad.pct - (Math.exp(2 * vol) - 1) * 100) < 1e-9);
    assert.ok(owed.bad.pct > 200 * vol, 'a rise is bigger than the straight-line 2σ');
    assert.ok(Math.abs(held.typical.pct - (1 - Math.exp(-vol)) * 100) < 1e-9);
});

test('rate effect: today\'s balance at the newest ECB price minus at the price then (not a realised gain)', () => {
    const app = load();
    const pts = points(['2025-12-24', '2026-06-01', '2026-12-24'], i => [1, 1.1, 1.25][i]);
    const effect = app.rateEffect(pts, 800, '2025-12-24');
    assert.equal(effect.change, 200, '800 × (1.25 − 1)');
    assert.equal(effect.since, '2025-12-24');
    assert.equal(app.rateEffect(pts, -800, '2025-12-24').change, -200, 'owed money: a stronger currency costs you');
    assert.equal(app.rateEffect(pts, 800, '2020-01-01'), null, 'no history that far back');
    assert.equal(app.fxValueAtLast(pts, 800), 1000, '800 × 1.25: the same price the sheet shows');
});

test('events: a new 1-year high this week, and the biggest daily move this month', () => {
    const app = load();
    const dates = weekdays('2025-06-01', '2026-12-24');
    const pts = points(dates, (i, d) => d === '2026-12-22' ? 1.5 : d === '2026-12-10' ? 0.9 : 1);
    const e = app.recentEvents(pts);
    assert.equal(e.high, '2026-12-22');
    assert.equal(e.low, null, '0.9 on 10 Dec isn\'t in the last week');
    assert.equal(e.bigDay.date, '2026-12-22', '+50% beats −10%');
    assert.ok(Math.abs(e.bigDay.pct - 50) < 1e-9);
    assert.equal(app.recentEvents(points(weekdays('2026-11-01', '2026-12-24'), () => 1)).high, null, 'under a year: no 1-year claim');
});

test('movers: biggest 1-week move first, either way; unknown last', () => {
    const app = load();
    const ranked = app.rankMovers([{ code: 'EUR', w1: 0.5 }, { code: 'JPY', w1: null }, { code: 'USD', w1: -2.3 }, { code: 'GBP', w1: 1.2 }]);
    assert.deepEqual(plain(ranked.map(m => m.code)), ['USD', 'GBP', 'EUR', 'JPY']);
});

// --- 2. Fetching and saving ---

function fakeFetch(answer) {
    const calls = [];
    const fn = url => {
        calls.push(String(url));
        if (answer === 'offline') return Promise.reject(new TypeError('offline'));
        return Promise.resolve({ ok: true, status: 200, json: async () => answer });
    };
    return { fn, calls };
}
const DATES = weekdays('2022-01-03', '2026-12-24');
const PRICES = { EUR: i => 1.6 + 0.01 * (i % 2), GBP: i => 1.9 + 0.02 * (i % 3), USD: i => 1.5 - 0.01 * (i % 2) };

test('fetch: one request for every currency, codes only, saved for the day and not asked again', async () => {
    const net = fakeFetch(frankfurter(DATES, PRICES));
    const app = load({ fetch: net.fn });
    await app.ensureFxSeries();
    const calls = net.calls.filter(u => u.includes('frankfurter'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'https://api.frankfurter.dev/v1/2010-01-01..?base=AUD&symbols=EUR,GBP,USD');
    const saved = JSON.parse(read(app, 'localStorage').getItem('isar.fxSeries.v1'));
    assert.equal(saved.fetchedOn, app.localISODate(new Date()));
    assert.deepEqual(saved.codes, ['EUR', 'GBP', 'USD']);
    assert.ok(!JSON.stringify(saved).includes('12400'), 'no balance is saved with the rates');
    await app.ensureFxSeries();
    assert.equal(net.calls.filter(u => u.includes('frankfurter')).length, 1, 'today\'s copy is reused');
    assert.equal(app.fxSeriesStatus('GBP', 'AUD'), 'ready');
});

test('offline: an older saved copy is used and says so; no retry storm; Try again forces one', async () => {
    const old = load().parseFxSeries(frankfurter(DATES, PRICES), ['EUR', 'GBP', 'USD'], '2026-12-20');
    const net = fakeFetch('offline');
    const app = load({ fetch: net.fn, storage: { 'isar.fxSeries.v1': JSON.stringify(old) } });
    assert.equal(app.fxSeriesStatus('GBP', 'AUD'), 'ready', 'usable before the request ends');
    await app.ensureFxSeries();
    assert.equal(app.fxSeriesStatus('GBP', 'AUD'), 'saved');
    assert.match(app.fxFooterHTML('saved'), /Couldn't refresh: showing the copy saved on 20 Dec 2026\./);
    await app.ensureFxSeries();
    assert.equal(net.calls.length, 1, 'not tried again straight away');
    await app.ensureFxSeries(true);
    assert.equal(net.calls.length, 2, 'Try again asks again');
});

test('offline with nothing saved: "couldn\'t load", with a Try again button', async () => {
    const app = load({ fetch: fakeFetch('offline').fn });
    assert.equal(app.fxSeriesStatus('GBP', 'AUD'), 'loading');
    await app.ensureFxSeries();
    assert.equal(app.fxSeriesStatus('GBP', 'AUD'), 'none');
    const html = app.forexSheetBodyHTML('GBP', 'AUD', 'none');
    assert.match(html, /Couldn't load the rate history\. Check your connection and try again\./);
    assert.match(html, /onclick="retryForex\(\)"/);
});

// --- 3. The sheets ---

function readyApp() {
    const app = load();
    setSeries(app, app.parseFxSeries(frankfurter(DATES, PRICES), ['EUR', 'GBP', 'USD'], app.localISODate(new Date()), Date.now()));
    return app;
}

test('sheet: rate now, 1D/1M/1Y with arrows and signs, 1-year range, your balance, three what-ifs, source', () => {
    const app = readyApp();
    const html = app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    assert.match(html, /1 GBP = \$1\.9\d\d AUD/);
    assert.match(html, /<small>1D<\/small> <span class="fx-num fx-(up|down)"><span aria-hidden="true">[▲▼]<\/span> [+−]/);
    for (const text of ['1-year high', '1-year low', 'than its 1-year average against AUD', 'What it means for you', 'You hold ',
        'At the rate on 24 Dec 2025, today\'s GBP would be worth ', 'not money made or lost',
        '>Typical year<', '>Bad year<', '>Shock<', 'How we work this out: we take every 12-month stretch of GBP against AUD in the last 5 years.',
        'Typical year is the middle-sized move, up or down', 'Bad year is a fall that only 1 in 10 of them beat.',
        'All on today\'s balance at the ECB rate of 24 Dec 2026; none of it is a forecast.',
        'Rates from the European Central Bank, updated weekdays around 16:00 CET. Last update: Thu 24 Dec. Not financial advice.']) {
        assert.ok(html.includes(text), 'shows: ' + text);
    }
    assert.match(html, /data-sheet-nodrag="true"/);
    assert.match(html, /id="fx-chart-summary" class="visually-hidden"/, 'the chart has a summary for screen readers');
    for (const id of ['1M', '6M', '1Y', '5Y']) assert.ok(html.includes('data-id="' + id + '"'), id + ' period');
});

test('sheet: a currency with no ECB rate, and the display currency itself', () => {
    const app = readyApp();
    read(app, 'fxSeries').asked.push('ISK');
    assert.equal(app.fxSeriesStatus('ISK', 'AUD'), 'uncovered');
    assert.match(app.forexSheetBodyHTML('ISK', 'AUD', 'uncovered'), /No rate history for ISK against AUD\./);
    const own = app.forexSheetBodyHTML('AUD', 'AUD', 'display');
    assert.match(own, /AUD is your display currency, so it can't move against itself/);
    assert.doesNotMatch(own, /Typical year/);
});

test('sheet with Hide balances: every amount of yours is ••••, the exchange rates still show', () => {
    const app = readyApp();
    const amounts = html => [...html.matchAll(/class="amount">([^<]*)</g)].map(m => m[1]);
    const shown = amounts(app.forexSheetBodyHTML('GBP', 'AUD', 'ready'));
    assert.ok(shown.length >= 5 && shown.every(a => /\d/.test(a)), 'with it off: real amounts');
    read(app, 'USER_SETTINGS').hideBalances = true;
    const html = app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    const hidden = amounts(html);
    assert.equal(hidden.length, shown.length);
    assert.ok(hidden.every(a => /^±?••••$/.test(a)), hidden.join(' | '));
    assert.match(html, /1 GBP = \$1\.9\d\d AUD/, 'a rate is public, not your money');
    const moves = app.rateMovesHTML('AUD', app.fxHeldCodes(read(app, 'ACCOUNTS'), 'AUD'));
    assert.ok(amounts(moves).every(a => a === '••••'), 'Rate moves sheet too');
});

test('tapping a place turns the globe to it and opens its sheet', () => {
    const app = readyApp();
    let opened = null;
    app.openModal = html => { opened = html; };
    app.openGlobePlace('GBP');
    assert.equal(read(app, 'globeSelected'), 'GBP');
    assert.match(opened, /id="fx-sheet" class="fx-sheet" data-code="GBP"/);
    assert.match(opened, /<h3 id="modal-heading" class="sheet-title">GBP · /);
    app.openGlobePlace('GBP');
    assert.equal(read(app, 'globeSelected'), 'GBP', 'a second tap opens it again, it doesn\'t unselect');
});

// --- 4. The pill and the card ---

// A small page: only the elements the Globe tab writes to.
function page() {
    const els = {};
    const el = id => els[id] || (els[id] = { id, innerText: '', innerHTML: '', hidden: false, style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; } });
    return { els, document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop,
        createElement: () => ({ style: {} }), documentElement: { style: {} }, body: { style: {} } } };
}

test('pill: "This week" shows your two biggest movers, with arrows and signs; a full label for screen readers', () => {
    const p = page();
    const app = load({ document: p.document });
    const dates = weekdays('2025-01-01', '2026-12-24');
    const week = i => i >= dates.length - 5;          // the last 5 working days
    setSeries(app, app.parseFxSeries(frankfurter(dates, { EUR: i => week(i) ? 1.005 : 1, GBP: i => week(i) ? 1.03 : 1, USD: i => week(i) ? 0.99 : 1 }),
        ['EUR', 'GBP', 'USD'], app.localISODate(new Date()), Date.now()));
    app.renderFxHighlights();
    const pill = p.els['fx-highlights-btn'];
    assert.equal(pill.hidden, false);
    assert.equal(pill.innerHTML, 'This week: GBP <span class="fx-num fx-up"><span aria-hidden="true">▲</span> +3.0%</span> · USD <span class="fx-num fx-down"><span aria-hidden="true">▼</span> −1.0%</span> <span aria-hidden="true">›</span>');
    assert.equal(pill.getAttribute('aria-label'), 'This week against AUD: GBP up 3.0%, USD down 1.0%. Show rate moves');
});

// An app with only `accounts`, 1 GBP = 2 AUD at the app's rates, and the sawtooth GBP history.
function sawApp(accounts, display) {
    const p = page();
    const app = load({ document: p.document });
    read(app, 'ACCOUNTS').splice(0, Infinity, ...accounts);
    read(app, 'EXCHANGE_RATES').GBP = 0.5;
    read(app, 'EXCHANGE_RATES').EUR = 0.625;
    if (display) read(app, 'activeCurrency = "' + display + '"');
    setSeries(app, app.parseFxSeries(frankfurter(SAW_DAYS, { GBP: saw, EUR: () => 1.6 }), ['EUR', 'GBP'], app.localISODate(new Date()), Date.now()));
    return { app, els: p.els };
}
const cash = (id, currency, balance) => ({ id, name: id, type: 'Checking', balance, currency, group: 'cash' });
const debt = (id, currency, balance) => ({ id, name: id, type: 'Credit card', balance, currency, group: 'debts', kind: 'creditCard' });

test('card: share outside the display currency, and a typical-year total pinned to a known number', () => {
    const { app, els } = sawApp([cash('aud', 'AUD', 10000), cash('gbp', 'GBP', 11000)]);
    app.renderGlobeTab();
    assert.equal(els['exposure-result'].innerHTML, '<strong class="fx-num amount">69%</strong> of your money is outside AUD. ' +
        'In a typical year, rate moves could change your money outside AUD by about <span class="amount">±$2,000 AUD</span>.');
    assert.equal(els['exposure-note'].hidden, false);
});

test('M4 card: debts only outside AUD, and holding and owing the same currency', () => {
    const owesOnly = sawApp([cash('aud', 'AUD', 10000), debt('card', 'GBP', -5000)]);
    owesOnly.app.renderGlobeTab();
    assert.equal(owesOnly.els['exposure-result'].innerHTML, 'All your money is in AUD, but you owe money in other currencies. ' +
        'In a typical year, rate moves could change your debts outside AUD by about <span class="amount">±$909 AUD</span>.', '10,000 × 1/11');
    assert.equal(owesOnly.els['exposure-note'].hidden, false);

    const both = sawApp([cash('aud', 'AUD', 10000), cash('gbp', 'GBP', 11000), debt('card', 'GBP', -1000)]);
    both.app.renderGlobeTab();
    assert.match(both.els['exposure-result'].innerHTML, /could change your money and debts outside AUD by about <span class="amount">±\$1,818 AUD<\/span>\.$/, '20,000 × 1/11');
    const sheet = both.app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    assert.ok(sheet.includes('You hold <span class="amount">£11,000.00 GBP</span> and owe <span class="amount">£1,000.00 GBP</span>: ≈ <span class="amount">$20,000 AUD</span> in all, at the ECB rate of 24 Dec 2026.'), sheet);
});

test('S3 card: Hide balances hides the share too', () => {
    const { app, els } = sawApp([cash('aud', 'AUD', 10000), cash('gbp', 'GBP', 11000)]);
    read(app, 'USER_SETTINGS').hideBalances = true;
    app.renderGlobeTab();
    const html = els['exposure-result'].innerHTML;
    assert.ok(html.startsWith('<strong class="fx-num amount">••••</strong> of your money'), html);
    assert.ok(!/\d/.test(html), 'no number of yours shows: ' + html);
});

test('M6: an overdrawn everyday account is money owed, never "you hold"', () => {
    const { app } = sawApp([cash('aud', 'AUD', 10000), cash('gbp', 'GBP', -200)]);
    const e = app.fxExposure(read(app, 'ACCOUNTS'), 'GBP', 'AUD');
    assert.equal(e.held, 0);
    assert.equal(e.owed, -200);
    const html = app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    assert.ok(html.includes('You owe <span class="amount">£200.00 GBP</span>: ≈ <span class="amount">−$400 AUD</span> in all'), html);
    assert.ok(!html.includes('You hold'));
    assert.match(html, /today's GBP debt would be <span class="amount">\$\d+ AUD<\/span> (smaller|bigger)\./);
});

test('M2: holdings count in their own currency, so US shares in an AUD broker account are USD', () => {
    const app = load();
    const accounts = read(app, 'ACCOUNTS');
    // Demo: Crypto.com (USD account, $15,400 of holdings) and the AUD Interactive Brokers account
    // holding NVIDIA (25 × $190) and Apple (15 × $260).
    assert.equal(app.fxExposure(accounts, 'USD', 'AUD').held, 15400 + 4750 + 3900);
    const own = { id: 'ib', name: 'Broker', type: 'Brokerage', balance: 0, currency: 'AUD', group: 'investments', holdings: [
        { id: 'h1', symbol: 'NVDA', name: 'NVIDIA', kind: 'stock', quantity: 10, price: 200, currency: 'USD' },
        { id: 'h2', symbol: 'AUD', name: 'Cash', kind: 'cash', quantity: 500, price: 1, currency: 'AUD' }] };
    accounts.splice(0, Infinity, own);
    assert.deepEqual(plain(app.fxHeldCodes(accounts, 'AUD')), ['USD']);
    assert.deepEqual(plain(app.fxCodesFor(accounts, 'AUD')), ['USD']);
    const groups = app.getHoldings();
    assert.deepEqual(plain(groups.map(g => [g.code, g.native])).sort(), [['AUD', 500], ['USD', 2000]]);
    assert.equal(groups.find(g => g.code === 'USD').accounts[0].name, 'Broker');
});

test('M3: the sheet values your balance at the rate it shows: rate × amount = the balance shown', () => {
    const app = readyApp();
    const points = app.pairPoints(read(app, 'fxSeries'), 'GBP', 'AUD'), last = points[points.length - 1];
    const html = app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    const shown = '≈ <span class="amount">' + app.formatAmount(12400 * last.value, 'AUD', true) + '</span> in all, at the ECB rate of 24 Dec 2026.';
    assert.ok(html.includes(shown), shown);
    assert.ok(html.includes('1 GBP = ' + app.formatFxRate(last.value, 'AUD')));
    const s = app.fxScenarios(points, 12400 * last.value);
    assert.ok(html.includes('±' + app.formatCurrency(s.typical.change, 'AUD', { whole: true })), 'the chip uses the same value');
});

test('M3: the copy is fetched again once the ECB should have published a newer day, not before', () => {
    const app = load();
    const at = iso => Date.parse(iso);
    assert.equal(app.latestEcbDate(at('2026-12-24T15:00:00Z')), '2026-12-23', 'Thu, before 16:00 UTC: Wednesday');
    assert.equal(app.latestEcbDate(at('2026-12-24T16:30:00Z')), '2026-12-24');
    assert.equal(app.latestEcbDate(at('2026-12-26T10:00:00Z')), '2026-12-25', 'Saturday: Friday');
    assert.equal(app.latestEcbDate(at('2026-12-28T09:00:00Z')), '2026-12-25', 'Monday morning: Friday');
    const series = { asked: ['GBP'], dates: ['2026-12-22', '2026-12-23'], fetchedAt: 0 };
    const thuEvening = at('2026-12-24T17:00:00Z');
    assert.equal(app.fxSeriesFresh(series, ['GBP'], thuEvening), false, 'Thursday\'s rate should be out: ask again');
    assert.equal(app.fxSeriesFresh(series, ['GBP'], at('2026-12-24T12:00:00Z')), true, 'not out yet');
    assert.equal(app.fxSeriesFresh(Object.assign({}, series, { fetchedAt: thuEvening - 3600e3 }), ['GBP'], thuEvening), true, 'fetched an hour ago (an ECB holiday): not again yet');
    assert.equal(app.fxSeriesFresh(Object.assign({}, series, { fetchedAt: thuEvening - 4 * 3600e3 }), ['GBP'], thuEvening), false);
    assert.equal(app.fxSeriesFresh(series, ['GBP', 'USD'], at('2026-12-24T12:00:00Z')), false, 'a new currency: ask');
});

test('M7: Frankfurter\'s day before 2010 is dropped, so "since 2010" means it', () => {
    const app = load();
    const series = app.parseFxSeries(frankfurter(['2009-12-31', '2010-01-04'], { GBP: () => 2 }), ['GBP'], '2026-12-24');
    assert.deepEqual(plain(series.dates), ['2010-01-04']);
});

test('M8: the rate effect reads as the balance at the old rate, and Rate moves says what its amount is', () => {
    // 11,000 GBP: 2.2 AUD each on 24 Dec 2025, 2.0 now, so at the old rate it's worth 11,000 × 0.2 more.
    const held = sawApp([cash('gbp', 'GBP', 11000)]).app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    assert.ok(held.includes('At the rate on 24 Dec 2025, today\'s GBP would be worth <span class="amount">$2,200 AUD</span> more. That\'s only what the rate did, not money made or lost.'), held);
    const owed = sawApp([debt('card', 'GBP', -1000)]).app.forexSheetBodyHTML('GBP', 'AUD', 'ready');
    assert.ok(owed.includes('At the rate on 24 Dec 2025, today\'s GBP debt would be <span class="amount">$200 AUD</span> bigger.'), 'the debt was worth more then');
    const app = readyApp();
    const moves = app.rateMovesHTML('AUD', app.fxHeldCodes(read(app, 'ACCOUNTS'), 'AUD'));
    assert.match(moves, /<small><span class="amount">[+−]\$[\d,]+ AUD<\/span> on today's balance<\/small>/);
});

test('M9: a currency the ECB stopped publishing is marked as stopped, with its own last date', () => {
    const app = load();
    const dates = weekdays('2022-01-03', '2026-12-24');
    setSeries(app, app.parseFxSeries(frankfurter(dates, { EUR: () => 1.6, GBP: (i, d) => d <= '2026-11-30' ? 2 : null, USD: () => 1.5 }),
        ['EUR', 'GBP', 'USD'], app.localISODate(new Date()), Date.now()));
    assert.equal(app.fxSeriesStatus('GBP', 'AUD'), 'stopped');
    assert.equal(app.fxSeriesStatus('USD', 'AUD'), 'ready');
    assert.match(app.forexSheetBodyHTML('GBP', 'AUD', 'stopped'), /hasn't published a rate for GBP since 30 Nov 2026/);
    assert.ok(!app.fxWeekMovers('AUD').some(m => m.code === 'GBP'), 'not in "This week"');
    assert.match(app.rateMovesHTML('AUD', app.fxHeldCodes(read(app, 'ACCOUNTS'), 'AUD')), /No rate since 30 Nov 2026/);
});

test('display currency EUR: the card and the sheet work against EUR, with AUD as one of your currencies', () => {
    const { app, els } = sawApp([cash('aud', 'AUD', 10000), cash('gbp', 'GBP', 11000)], 'EUR');
    app.renderGlobeTab();
    assert.match(els['exposure-result'].innerHTML, /^<strong class="fx-num amount">100%<\/strong> of your money is outside EUR\. In a typical year, rate moves could change your money outside EUR by about <span class="amount">±€[\d,]+ EUR<\/span>\.$/);
    const gbp = app.forexSheetBodyHTML('GBP', 'EUR', 'ready');
    assert.ok(gbp.includes('1 GBP = €1.250 EUR'), '2.0 AUD / 1.6 AUD');
    assert.ok(gbp.includes('≈ <span class="amount">€13,750 EUR</span> in all, at the ECB rate of 24 Dec 2026.'), '11,000 × 1.25');
    const aud = app.forexSheetBodyHTML('AUD', 'EUR', 'ready');
    assert.ok(aud.includes('1 AUD = €0.6250 EUR'));
    assert.match(app.forexSheetBodyHTML('EUR', 'EUR', 'display'), /EUR is your display currency/);
});

// --- Security fixes ---

test('S1: signing out, "Clear saved data" and "Delete my account" remove the saved rate history and bank country', async () => {
    const saved = load().parseFxSeries(frankfurter(DATES, PRICES), ['EUR', 'GBP', 'USD'], '2026-12-24');
    const fresh = () => {
        const app = load({ storage: { 'isar.fxSeries.v1': JSON.stringify(saved), 'isar.bankCountry': 'GB' } });
        app.location.reload = noop;
        assert.ok(read(app, 'fxSeries'), 'loaded from the device');
        return app;
    };
    const gone = (app, path) => {
        assert.equal(app.localStorage.getItem('isar.fxSeries.v1'), null, path + ': rate history removed');
        assert.equal(app.localStorage.getItem('isar.bankCountry'), null, path + ': bank country removed');
        assert.equal(read(app, 'fxSeries'), null, path + ': and not kept in memory');
    };
    const a = fresh(); await a.signOut(); gone(a, 'sign out');
    const b = fresh(); b.showTypedConfirm = (t, m, l, onConfirm) => onConfirm(); await b.resetSavedData(); gone(b, 'clear saved data');
    const c = fresh(); await c.forgetThisDevice(); gone(c, 'delete my account');
});

test('S2: the privacy page says Frankfurter gets your currency codes, in normal text', () => {
    const page = readFileSync(join(APP, 'privacy.html'), 'utf8');
    assert.ok(page.includes('<p>Frankfurter (exchange rates) receives the currency codes of your accounts, such as EUR or GBP, to send their rate history — never amounts or account names.</p>'));
    assert.match(readFileSync(join(APP, 'js', 'support.js'), 'utf8'), /Frankfurter, for European Central Bank exchange rates: it receives the currency codes of your accounts/);
});

test('S4: impossible dates and broken saved copies are never used', () => {
    const app = load();
    const series = app.parseFxSeries(frankfurter(['2026-13-45', '2026-02-30', '2026-12-24'], { GBP: () => 2 }), ['GBP'], '2026-12-24');
    assert.deepEqual(plain(series.dates), ['2026-12-24']);
    assert.equal(app.isRealISODate('2024-02-29'), true);
    assert.equal(app.isRealISODate('2026-02-29'), false);
    const good = app.parseFxSeries(frankfurter(DATES, PRICES), ['EUR', 'GBP', 'USD'], '2026-12-24');
    assert.equal(app.isValidFxSeries(plain(good)), true);
    const broken = [
        Object.assign(plain(good), { dates: ['2026-13-45'].concat(plain(good).dates.slice(1)) }),
        Object.assign(plain(good), { rates: Object.assign(plain(good).rates, { GBP: [2] }) }),
        Object.assign(plain(good), { dates: plain(good).dates.slice().reverse() }),
        Object.assign(plain(good), { fetchedOn: 'yesterday' })
    ];
    for (const s of broken) {
        const loaded = load({ storage: { 'isar.fxSeries.v1': JSON.stringify(s) } });
        assert.equal(read(loaded, 'fxSeries'), null);
    }
});

test('S5: an answer too big to be real is refused, rates are kept to 6 figures, and a full device drops the rate copy to save your data', () => {
    const app = load();
    const many = weekdays('1990-01-01', '2026-12-24').filter(d => d >= '2010-01-01');
    assert.ok(many.length < 8000);
    const tooMany = everyDay('2010-01-01', '2032-01-01');
    assert.throws(() => app.parseFxSeries(frankfurter(tooMany, { GBP: () => 2 }), ['GBP'], 'x'), /too big/);
    assert.throws(() => app.parseFxSeries(frankfurter(['2026-12-24'], { GBP: () => 2 }), Array.from({ length: 41 }, (_, i) => 'A' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26))), 'x'), /too big/);
    const rounded = app.parseFxSeries({ base: 'AUD', rates: { '2026-12-24': { GBP: 0.123456789 } } }, ['GBP'], 'x');
    assert.equal(rounded.rates.GBP[0], 0.123457);

    const full = load({ storage: { 'isar.fxSeries.v1': 'x'.repeat(10) } });
    const store = full.localStorage, setItem = store.setItem;
    store.setItem = (key, value) => { if (store.getItem('isar.fxSeries.v1') !== null) throw new Error('QuotaExceededError'); setItem(key, value); };
    let warned = false;
    full.showNotice = () => { warned = true; };
    full.saveData();
    assert.equal(store.getItem('isar.fxSeries.v1'), null, 'the rate copy made room');
    assert.ok(store.getItem(read(full, 'STORAGE_KEY')), 'your data was saved');
    assert.equal(warned, false);
});

test('S6: only real dates from the rate service go into the saved past rates', async () => {
    const answer = { base: 'AUD', rates: { '2026-12-24': { USD: 0.65 }, '2026-13-45': { USD: 1 }, constructor: { USD: 1 }, '2026-12-23': 5 } };
    const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'), {
        globals: { fetch: async () => ({ ok: true, json: async () => answer }) }
    });
    app.refreshActiveTab = noop;
    await app.refreshRateHistory();
    const history = read(app, 'rateHistory');
    assert.deepEqual(Object.keys(history).filter(k => Object.prototype.hasOwnProperty.call(history, k)), ['2026-12-24']);
});

// --- 5. The page ---

test('page: the "Measured in" pill, the currency picker and the slider are gone; Home keeps its own menu', () => {
    for (const gone of ['exposure-curr-btn', 'exposure-currency', 'exposure-move', 'Measured in', 'toggleCurrencyMenu(this)', 'setExposureMove', 'setExposureCurrency']) {
        assert.ok(!HTML.includes(gone), gone + ' removed from index.html');
    }
    assert.match(HTML, /<button id="fx-highlights-btn" class="fx-pill interactive-btn" aria-haspopup="dialog" onclick="openRateMoves\(\)" hidden><\/button>/);
    assert.match(HTML, />Currency risk</);
    assert.match(HTML, /Not a forecast\./);
    const order = scriptOrder();
    assert.ok(order.indexOf('forex.js') > order.indexOf('rates.js') && order.indexOf('forexsheets.js') > order.indexOf('forex.js'));
    const rates = readFileSync(join(APP, 'js', 'rates.js'), 'utf8');
    assert.match(rates, /function toggleCurrencyMenu\(\) \{\s*document\.getElementById\('curr-menu'\)\.classList\.toggle\('open'\);\s*\}/);
    const ui = readFileSync(join(APP, 'js', 'ui.js'), 'utf8');
    assert.match(ui, /\['curr-menu', 'curr-btn'\],/);
    assert.match(ui, /closest\('\[data-sheet-nodrag\]'\)\) return;/, 'a finger on the chart never drags the sheet');
    assert.match(CSS, /#fx-svg \{[^}]*touch-action: none;/);
    assert.match(CSS, /\.fx-tf button \{[^}]*min-height: 44px;/);
    assert.match(CSS, /\.fx-chip \{[^}]*min-height: 44px;/);
    assert.match(CSS, /\.fx-pill \{[^}]*min-height: 44px;/);
});

test('privacy: the rate request carries currency codes only, and the page may reach that host', () => {
    const app = load();
    const url = app.fxSeriesUrl(app.fxCodesFor(read(app, 'ACCOUNTS'), 'AUD'));
    assert.match(url, /^https:\/\/api\.frankfurter\.dev\/v1\/2010-01-01\.\.\?base=AUD&symbols=[A-Z]{3}(,[A-Z]{3})*$/);
    const vercel = readFileSync(join(APP, 'vercel.json'), 'utf8');
    assert.match(vercel, /connect-src[^"]*https:\/\/api\.frankfurter\.dev/);
});
