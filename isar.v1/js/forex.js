// forex.js — exchange-rate history for the Globe tab: how each of your currencies has moved
// against your display currency, and what that means for your balances.
//
// Data: the European Central Bank's daily reference rates, served free (no key) by Frankfurter
// (api.frankfurter.dev, the same service rates.js uses). ONE request for all your currencies since
// 2010; only currency codes are sent, never a balance. The answer is kept on this device
// (isar.fxSeries.v1) and fetched again once the ECB should have published a newer day (weekdays
// after 16:00 UTC); offline, the saved copy is used and its date is shown. It holds public rates
// only, but its list of codes says which currencies you hold, so signing out, "Clear saved data"
// and "Delete my account" remove it (forgetFxSeries).
//
// The maths is in small pure functions (no page, no network), so it's easy to check and test:
//   pairPoints        the price of 1 `code` in `display`, one point per ECB working day
//   rateChanges       1 day / 1 week / 1 month / 1 year change of that price, in %
//   yearStats         1-year high, low, average, and how far today's price is from that average
//   yearMoves         every real 12-month move in the last 5 years: "typical year" is the
//                     middle-sized one, "bad year" one that only 1 in 10 beat for you
//   fxTrend           whether the price went mostly one way over those years (TRY against AUD)
//   annualVolatility  with under 2 years of history only: 1 standard deviation of daily log
//                     returns, scaled to a year (× √ working days per year)
//   worstYearMove     "shock": the worst 12-month move in the whole history (since 2010)
//   fxScenarios       what a typical year, a bad year and the shock would do to a balance
//   rateEffect        what the rate moves since a date did to TODAY's balance (not a realised gain)
//   recentEvents      new 1-year high/low this week, biggest daily move in the past month
//   rankMovers        your currencies, biggest 1-week move first

const FX_SERIES_KEY = 'isar.fxSeries.v1';
const FX_SERIES_START = '2010-01-01';      // "Shock" looks back this far (includes 2016's Brexit vote, 2020's Covid crash, 2022)
const FX_HISTORY_YEARS = 5;                // "Typical" and "Bad year" come from the real 12-month moves of the last 5 years
const FX_HISTORY_MIN_YEARS = 2;            // with less history than this, they come from daily moves instead (annualVolatility)
const FX_BAD_SHARE = 0.1;                  // "Bad year": only 1 in 10 of those 12-month moves were worse for you
const FX_TREND_SHARE = 0.75;               // a trend: at least 3 in 4 of those 12-month moves went the same way...
const FX_TREND_MIN_PCT = 5;                // ...and the middle one was at least 5%
const FX_VOL_YEARS = 2;                    // the fallback "typical year" is measured over the last 2 years
const FX_MIN_POINTS = 60;                  // fewer working days than this (about 3 months) is too little to say what's typical
const FX_STALE_DAYS = 7;                   // a currency whose newest rate is this much older than the rest has stopped (RUB, March 2022)
const FX_MAX_DATES = 8000;                 // a bigger answer is refused: about 30 years of working days (2010 to ~2040)
const FX_MAX_CODES = 40;                   // and so is one for more currencies than the ECB publishes (about 30)
const FX_PUBLISH_HOUR_UTC = 16;            // the ECB publishes around 16:00 CET (15:00 UTC in winter); an hour later to be safe
const FX_FRESH_MS = 3 * 60 * 60 * 1000;    // after a fetch, not asked again for this long even if the newest day hasn't come (ECB holidays)
const FX_TIMEOUT_MS = 15000;               // a bigger answer than today's rates, so a little longer than RATE_TIMEOUT_MS
const FX_RETRY_MS = 5 * 60 * 1000;         // after a failed request, wait this long before trying again by itself
const DAY_MS = 864e5;

let fxSeries = loadFxSeries();             // the newest copy: from this device, then from the network
let fxSeriesLoad = null;                   // the request in flight, if any
let fxSeriesFailedAt = 0;                  // when the last request failed (0: it didn't)
let fxSeriesRound = 0;                     // goes up when the copy is forgotten, so a request already in flight isn't saved

// --- Dates (YYYY-MM-DD, in UTC so no timezone can shift a day) ---

// `iso` moved by whole days, months or years: shiftDate('2026-12-24', 0, -1) is '2026-11-24'.
// A month end that doesn't exist rolls back to the last day (31 Mar - 1 month = 28/29 Feb).
function shiftDate(iso, days, months, years) {
    const d = new Date(iso + 'T00:00:00Z');
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCFullYear(d.getUTCFullYear() + (years || 0));
    d.setUTCMonth(d.getUTCMonth() + (months || 0));
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, lastDay));
    d.setUTCDate(d.getUTCDate() + (days || 0));
    return d.toISOString().slice(0, 10);
}

// The last point on or before `iso` (points are oldest first), or null if they all come after it.
function pointOnOrBefore(points, iso) {
    let low = 0, high = points.length - 1, found = null;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (points[middle].date <= iso) { found = points[middle]; low = middle + 1; }
        else high = middle - 1;
    }
    return found;
}

// --- The rate series ---

// The newest day the ECB should have published by `now` (ms): today (UTC) from 16:00 UTC on a
// weekday, otherwise the weekday before. ECB holidays (25 Dec, 1 Jan…) aren't known here, so on
// those FX_FRESH_MS stops the copy being fetched again and again.
function latestEcbDate(now) {
    let iso = new Date(now).toISOString().slice(0, 10);
    if (new Date(now).getUTCHours() < FX_PUBLISH_HOUR_UTC) iso = shiftDate(iso, -1);
    const weekend = d => { const day = new Date(d + 'T00:00:00Z').getUTCDay(); return day === 0 || day === 6; };
    while (weekend(iso)) iso = shiftDate(iso, -1);
    return iso;
}

// The currencies the Globe needs rates for: every currency your money is in (accounts and their
// holdings, moneyByCurrency) and the display currency, minus the base (AUD, which the ECB rates
// are fetched against), only known 3-letter codes.
function fxCodesFor(accounts, display) {
    const codes = new Set(moneyByCurrency(accounts).map(p => p.code));
    codes.add(display);
    return [...codes].filter(c => c !== BASE_CURRENCY && /^[A-Z]{3}$/.test(c) && c in EXCHANGE_RATES).sort();
}

function fxSeriesUrl(codes) {
    return 'https://api.frankfurter.dev/v1/' + FX_SERIES_START + '..?base=' + BASE_CURRENCY + '&symbols=' + codes.join(',');
}

// Frankfurter's answer ({ base, rates: { date: { GBP: 0.51, ... } } }, 1 AUD = X) in a compact
// shape for saving: one list of dates and, per currency, one list of rates (null on a day it's
// missing). `asked`: every code requested, so a code the ECB doesn't publish isn't asked for again
// and again; `codes`: the ones that came back. Only real dates from FX_SERIES_START on are kept
// (Frankfurter also sends the working day before it), rates are kept to 6 significant figures
// (the ECB publishes 5 or 6), and an answer too big to be real is refused.
function parseFxSeries(data, codes, fetchedOn, fetchedAt) {
    if (!data || data.base !== BASE_CURRENCY || !data.rates || typeof data.rates !== 'object') throw new Error('Unexpected rate history response');
    const dates = Object.keys(data.rates).filter(d => isRealISODate(d) && d >= FX_SERIES_START).sort();
    if (!dates.length) throw new Error('Rate history response has no dates');
    if (dates.length > FX_MAX_DATES || codes.length > FX_MAX_CODES) throw new Error('Rate history response is too big');
    const rates = {};
    codes.forEach(code => {
        const list = dates.map(d => { const r = data.rates[d] && data.rates[d][code]; return typeof r === 'number' && r > 0 && isFinite(r) ? Number(r.toPrecision(6)) : null; });
        if (list.some(r => r !== null)) rates[code] = list;
    });
    return { v: 1, base: BASE_CURRENCY, fetchedOn: fetchedOn, fetchedAt: fetchedAt || 0, asked: codes.slice(), codes: Object.keys(rates), dates: dates, rates: rates };
}

// A saved copy is only used if it has exactly the shape parseFxSeries makes: real dates, oldest
// first, and per currency one rate (or null) for every date. Anything else (an older version, a
// copy edited by hand) is ignored and fetched again, so nothing later can trip over it.
function isValidFxSeries(s) {
    if (!s || s.v !== 1 || s.base !== BASE_CURRENCY || !isRealISODate(s.fetchedOn) || !Array.isArray(s.asked) || !Array.isArray(s.dates)) return false;
    if (!s.dates.length || s.dates.length > FX_MAX_DATES || !s.dates.every((d, i) => isRealISODate(d) && (i === 0 || s.dates[i - 1] < d))) return false;
    if (!s.asked.every(c => typeof c === 'string' && /^[A-Z]{3}$/.test(c))) return false;
    if (!s.rates || typeof s.rates !== 'object' || Array.isArray(s.rates)) return false;
    const codes = Object.keys(s.rates);
    return codes.length <= FX_MAX_CODES && codes.every(c => /^[A-Z]{3}$/.test(c) && Array.isArray(s.rates[c]) && s.rates[c].length === s.dates.length &&
        s.rates[c].every(r => r === null || (typeof r === 'number' && r > 0 && isFinite(r))));
}

function loadFxSeries() {
    try {
        const s = JSON.parse(localStorage.getItem(FX_SERIES_KEY));
        return isValidFxSeries(s) ? s : null;
    } catch (e) { return null; }
}

function saveFxSeries(series) {
    try { localStorage.setItem(FX_SERIES_KEY, JSON.stringify(series)); }
    catch (e) { console.warn('Could not save the rate history on this device:', e); }
}

// Sign-out, "Clear saved data" and "Delete my account" (auth.js, dataprivacy.js): the saved rate
// history lists the currencies you hold, so it leaves this device with the rest of your data.
function forgetFxSeries() {
    try { localStorage.removeItem(FX_SERIES_KEY); } catch (e) {}
    fxSeries = null;
    fxSeriesFailedAt = 0;
    fxSeriesRound++;
}

// True when `series` asked for every code in `codes` and is as new as it can be at `now` (ms):
// it has the newest day the ECB should have published, or it was fetched less than FX_FRESH_MS ago.
function fxSeriesFresh(series, codes, now) {
    if (!series || !codes.every(c => series.asked.includes(c))) return false;
    const newest = series.dates[series.dates.length - 1];
    const age = now - (series.fetchedAt || 0);
    return newest >= latestEcbDate(now) || (series.fetchedAt > 0 && age >= 0 && age < FX_FRESH_MS);
}

// The newest date `code` has a rate on (AUD, the base, has one on every date). Null if none.
function fxLastDate(series, code) {
    const list = series.rates[code];
    if (code === BASE_CURRENCY) return series.dates[series.dates.length - 1];
    if (!list) return null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i] !== null) return series.dates[i];
    return null;
}

// When the ECB has stopped publishing `code` or `display` (it stopped the rouble in March 2022):
// { code, date } of the first one whose newest rate is over FX_STALE_DAYS older than the newest
// date of all. Null when both are up to date.
function fxStopped(series, code, display) {
    if (!series) return null;
    const cutoff = shiftDate(series.dates[series.dates.length - 1], -FX_STALE_DAYS);
    const stopped = [code, display].find(c => !!series.rates[c] && fxLastDate(series, c) < cutoff);
    return stopped ? { code: stopped, date: fxLastDate(series, stopped) } : null;
}

// True when `series` has rates for both `code` and `display` (fresh or not), whether or not they're up to date.
function fxSeriesHasRates(series, code, display) {
    const has = c => c === BASE_CURRENCY || (!!series && !!series.rates[c]);
    return !!series && has(code) && has(display);
}

// True when `series` can draw `code` against `display` up to its newest date.
function fxSeriesHas(series, code, display) {
    return fxSeriesHasRates(series, code, display) && !fxStopped(series, code, display);
}

async function fetchFxSeries(codes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
    try {
        const response = await fetch(fxSeriesUrl(codes), { signal: controller.signal });
        if (!response.ok) throw new Error('Rate history request failed: ' + response.status);
        const now = Date.now();
        return parseFxSeries(await response.json(), codes, localISODate(new Date(now)), now);
    } finally {
        clearTimeout(timer);
    }
}

// Makes sure the rate history covers today's currencies: does nothing if the copy already does
// and is up to date (fxSeriesFresh), otherwise fetches it once (a second call shares the same
// request). On failure the saved copy stays in use, and it isn't tried again for FX_RETRY_MS
// unless `force` (the Retry button). Calls onFxSeriesUpdate() (forexsheets.js) when a request
// ends, so the Globe can redraw.
function ensureFxSeries(force) {
    const codes = fxCodesFor(ACCOUNTS, activeCurrency);
    if (!codes.length || fxSeriesFresh(fxSeries, codes, Date.now())) return Promise.resolve(fxSeries);
    if (fxSeriesLoad) return fxSeriesLoad;
    if (!force && fxSeriesFailedAt && Date.now() - fxSeriesFailedAt < FX_RETRY_MS) return Promise.resolve(fxSeries);
    const round = fxSeriesRound;
    fxSeriesLoad = fetchFxSeries(codes)
        .then(series => { if (round !== fxSeriesRound) return; fxSeries = series; fxSeriesFailedAt = 0; saveFxSeries(series); },
              err => { console.warn('Could not load the rate history.', err); if (round === fxSeriesRound) fxSeriesFailedAt = Date.now(); })
        .then(() => {
            fxSeriesLoad = null;
            try { onFxSeriesUpdate(); } catch (e) { console.warn('Could not redraw after the rate history arrived.', e); }
            return fxSeries;
        });
    return fxSeriesLoad;
}

// What the screen can say about `code` against `display` right now: 'ready', 'saved' (an older
// copy, because the last request failed), 'stopped' (the ECB stopped publishing one of them:
// fxStopped says when), 'uncovered' (asked for, but the ECB has no rate for it), 'loading', or
// 'none' (nothing usable and the request failed).
function fxSeriesStatus(code, display) {
    if (fxSeriesHas(fxSeries, code, display)) return fxSeriesFailedAt && !fxSeriesLoad ? 'saved' : 'ready';
    if (fxSeriesHasRates(fxSeries, code, display)) return 'stopped';
    const asked = c => c === BASE_CURRENCY || (!!fxSeries && fxSeries.asked.includes(c));
    if (fxSeries && asked(code) && asked(display) && !fxSeriesLoad) return 'uncovered';
    return fxSeriesLoad || !fxSeriesFailedAt ? 'loading' : 'none';
}

// --- Maths (pure) ---

// The price of 1 `code` in `display`, oldest first: { date, t (ms), value }. Rates are 1 AUD = X,
// so 1 code = rate[display] / rate[code] (AUD's own rate is 1). Days missing either rate are skipped.
function pairPoints(series, code, display) {
    if (!fxSeriesHasRates(series, code, display) || code === display) return [];
    const from = code === BASE_CURRENCY ? null : series.rates[code];
    const to = display === BASE_CURRENCY ? null : series.rates[display];
    const points = [];
    series.dates.forEach((date, i) => {
        const a = from ? from[i] : 1, b = to ? to[i] : 1;
        if (a > 0 && b > 0) points.push({ date: date, t: Date.parse(date + 'T00:00:00Z'), value: b / a });
    });
    return points;
}

// % change from `from` to `to` (both prices above 0).
function rateChange(from, to) {
    return from > 0 && to > 0 ? (to / from - 1) * 100 : null;
}

// Change of the newest price since the last working day (d1) and since 1 week, 1 month and
// 1 year before the newest date (the price on that day, or the working day before). Null where
// the history doesn't reach back that far.
function rateChanges(points) {
    const last = points[points.length - 1];
    if (!last) return { d1: null, w1: null, m1: null, y1: null };
    const since = iso => { const p = pointOnOrBefore(points, iso); return p && p !== last ? rateChange(p.value, last.value) : null; };
    return {
        d1: points.length > 1 ? rateChange(points[points.length - 2].value, last.value) : null,
        w1: since(shiftDate(last.date, -7)),
        m1: since(shiftDate(last.date, 0, -1)),
        y1: since(shiftDate(last.date, 0, 0, -1))
    };
}

// The last year of prices (after the date 1 year before the newest): highest, lowest, the plain
// average of the daily prices, and how far the newest price is from that average, in %.
function yearStats(points) {
    const last = points[points.length - 1];
    if (!last) return null;
    const start = shiftDate(last.date, 0, 0, -1);
    const year = points.filter(p => p.date > start);
    let high = year[0], low = year[0], sum = 0;
    year.forEach(p => { if (p.value > high.value) high = p; if (p.value < low.value) low = p; sum += p.value; });
    const average = sum / year.length;
    return { high: high, low: low, average: average, vsAverage: rateChange(average, last.value), full: points[0].date <= start };
}

// The fallback "typical year", for under FX_HISTORY_MIN_YEARS of history: how much this price
// usually moves in a year, as a log fraction (0.08 ≈ 8%). Daily log returns ln(p[i] / p[i-1]) over the last FX_VOL_YEARS years; their sample standard
// deviation (n - 1), scaled to a year by √(returns per year), counted from the data itself
// (about 255 ECB working days). It takes the trend out (the mean), so it says how bumpy the
// ride is, not which way it goes: that's why it's only the fallback. Null with too little history.
function annualVolatility(points, years) {
    const last = points[points.length - 1];
    if (!last) return null;
    const start = shiftDate(last.date, 0, 0, -(years || FX_VOL_YEARS));
    const window = points.filter(p => p.date >= start);
    if (window.length < FX_MIN_POINTS) return null;
    const returns = [];
    for (let i = 1; i < window.length; i++) returns.push(Math.log(window[i].value / window[i - 1].value));
    const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
    const variance = returns.reduce((s, r) => s + (r - mean) * (r - mean), 0) / (returns.length - 1);
    const spanYears = (window[window.length - 1].t - window[0].t) / (365.25 * DAY_MS);
    return Math.sqrt(variance * returns.length / spanYears);
}

// "Shock": the worst 12-month move in the whole history. For every day, the % change since the
// same date a year earlier (or the working day before it); the biggest fall (direction -1) or
// the biggest rise (direction +1). { pct, from, to } or null with less than a year of history.
function worstYearMove(points, direction) {
    let worst = null, j = 0;
    if (!points.length) return null;
    for (let i = 0; i < points.length; i++) {
        const yearBefore = shiftDate(points[i].date, 0, 0, -1);
        if (points[0].date > yearBefore) continue;
        while (j + 1 < points.length && points[j + 1].date <= yearBefore) j++;
        const pct = rateChange(points[j].value, points[i].value);
        if (!worst || pct * direction > worst.pct * direction) worst = { pct: pct, from: points[j].date, to: points[i].date };
    }
    return worst;
}

// Every real 12-month move of the price in the last `years` years (FX_HISTORY_YEARS), in %: for
// each day, the change since the same date a year before (or the working day before it), for
// every 12-month stretch that starts inside those years. Unlike annualVolatility it keeps the
// trend: a currency that fell 20% most years shows falls of about 20%. Null with under
// FX_HISTORY_MIN_YEARS of history, which isn't enough stretches to say what's typical.
function yearMoves(points, years) {
    const last = points[points.length - 1];
    if (!last || points[0].date > shiftDate(last.date, 0, 0, -FX_HISTORY_MIN_YEARS)) return null;
    const start = shiftDate(last.date, 0, 0, -(years || FX_HISTORY_YEARS));
    const moves = [];
    let j = 0;
    for (let i = 0; i < points.length; i++) {
        const yearBefore = shiftDate(points[i].date, 0, 0, -1);
        if (yearBefore < start || points[0].date > yearBefore) continue;
        while (j + 1 < points.length && points[j + 1].date <= yearBefore) j++;
        moves.push(rateChange(points[j].value, points[i].value));
    }
    return moves.length ? moves : null;
}

// The value `share` of the way up a list of numbers (0.5: the middle one, 0.1: one that only
// 1 in 10 are below), in between two values where it falls between them.
function percentile(values, share) {
    const sorted = values.slice().sort((a, b) => a - b);
    const at = (sorted.length - 1) * share, below = Math.floor(at);
    return below + 1 < sorted.length ? sorted[below] + (sorted[below + 1] - sorted[below]) * (at - below) : sorted[below];
}

// 'fell' or 'rose' when the price went mostly one way over the last years: at least 3 in 4 of
// its 12-month moves (yearMoves) went that way and the middle one was at least FX_TREND_MIN_PCT.
// Null when there's no strong trend, or no moves to tell from.
function fxTrend(moves) {
    if (!moves || !moves.length) return null;
    const middle = percentile(moves, 0.5);
    const share = dir => moves.filter(m => m * dir > 0).length / moves.length;
    if (middle <= -FX_TREND_MIN_PCT && share(-1) >= FX_TREND_SHARE) return 'fell';
    if (middle >= FX_TREND_MIN_PCT && share(1) >= FX_TREND_SHARE) return 'rose';
    return null;
}

// What each scenario would do to `exposure`: your net balance in that currency (what you hold
// minus what you owe), valued in the display currency. Moves are counted the way that costs you:
// a fall for money you hold, a rise for money you owe. Amounts are rounded to whole units of the
// display currency HERE, once, so a total added up from them never drifts by a cent.
// With FX_HISTORY_MIN_YEARS or more of history (method 'history', from yearMoves):
//   typical: the middle-sized 12-month move, either way (`change` is its size, shown with ±)
//   bad:     a 12-month move against you that only 1 in 10 were worse than (never in your favour:
//            if 9 in 10 went your way, a bad year is no change)
// With less (method 'volatility', from annualVolatility σ, a log move, so a fall is e^−σ − 1 and
// a rise e^σ − 1, which is bigger):
//   typical: a 1σ move against you, shown with ±;  bad: a 2σ move against you
// Either way:
//   shock:   the worst 12-month move against you since 2010 (worstYearMove)
//   trend:   'fell' / 'rose' / null (fxTrend), so a strong one-way trend can be told plainly
function fxScenarios(points, exposure) {
    const against = exposure < 0 ? 1 : -1;
    const shock = worstYearMove(points, against);
    const cost = pct => Math.round(exposure * pct / 100);
    const moves = yearMoves(points);
    let typicalPct = null, badPct = null, method = null;
    if (moves) {
        method = 'history';
        typicalPct = percentile(moves.map(Math.abs), 0.5);
        badPct = against < 0 ? Math.min(0, percentile(moves, FX_BAD_SHARE)) : Math.max(0, percentile(moves, 1 - FX_BAD_SHARE));
    } else {
        const vol = annualVolatility(points);
        if (vol !== null) {
            method = 'volatility';
            typicalPct = Math.abs(Math.exp(against * vol) - 1) * 100;
            badPct = (Math.exp(against * 2 * vol) - 1) * 100;
        }
    }
    return {
        method: method,
        trend: fxTrend(moves),
        typical: typicalPct === null ? null : { pct: typicalPct, change: Math.abs(cost(typicalPct)) },
        bad: badPct === null ? null : { pct: badPct, change: cost(badPct) },
        shock: shock ? { pct: shock.pct, from: shock.from, to: shock.to, change: cost(shock.pct) } : null
    };
}

// `native` (an amount in the pair's currency) in the display currency at the pair's newest price:
// the same ECB rate the sheet shows, so rate × amount is exactly the value shown next to it.
function fxValueAtLast(points, native) {
    const last = points[points.length - 1];
    return last ? native * last.value : 0;
}

// What the rate moves since `iso` did to TODAY's balance: `native` (today's balance in the pair's
// currency) at the newest price minus the same balance at that day's price, in the display
// currency, rounded to whole units. Both at ECB prices from the same series, so it never mixes
// rates. A measure of exposure, not money gained or lost.
function rateEffect(points, native, iso) {
    const last = points[points.length - 1], then = pointOnOrBefore(points, iso);
    if (!last || !then || then === last) return null;
    return { change: Math.round(native * (last.value - then.value)), since: then.date };
}

// Things worth knowing from the last few weeks, from the rates alone:
//   high / low: a date in the last 7 days when the price was the highest / lowest of the 365 days up to it
//   bigDay: the biggest one-day move in the last month, { pct, date }
function recentEvents(points) {
    const last = points[points.length - 1];
    const events = { high: null, low: null, bigDay: null };
    if (!last || points.length < 2) return events;
    const weekStart = shiftDate(last.date, -7), monthStart = shiftDate(last.date, 0, -1);
    for (let i = points.length - 1; i > 0 && points[i].date > monthStart; i--) {
        const p = points[i], pct = rateChange(points[i - 1].value, p.value);
        if (!events.bigDay || Math.abs(pct) > Math.abs(events.bigDay.pct)) events.bigDay = { pct: pct, date: p.date };
        if (p.date <= weekStart || (events.high && events.low)) continue;
        const yearBefore = shiftDate(p.date, 0, 0, -1);
        if (points[0].date > yearBefore) continue;               // less than a year of history: no "1-year" claim
        let max = -Infinity, min = Infinity;
        for (let k = i; k >= 0 && points[k].date > yearBefore; k--) { max = Math.max(max, points[k].value); min = Math.min(min, points[k].value); }
        if (!events.high && p.value >= max) events.high = p.date;
        if (!events.low && p.value <= min) events.low = p.date;
    }
    return events;
}

// Your currencies, biggest 1-week move first (either way); those without a 1-week change last.
function rankMovers(list) {
    return list.slice().sort((a, b) => (b.w1 === null ? -1 : Math.abs(b.w1)) - (a.w1 === null ? -1 : Math.abs(a.w1)));
}

// --- Your balance in one currency ---

// Your money in `code`, in that currency, counting holdings in their own currency
// (moneyByCurrency): what you hold (`held`) and what you owe (`owed`, negative: debts, an
// overdrawn account, money owed to a broker), and the two together (`native`). `value` is `native`
// in the display currency at the app's current rates, converted the same way as everywhere else
// (globe list, net worth); `heldValue` is the `held` part of it.
function fxExposure(accounts, code, display) {
    let held = 0, owed = 0, value = 0, heldValue = 0;
    moneyByCurrency(accounts).filter(p => p.code === code).forEach(p => {
        const inDisplay = convertFromBase(convertToBase(p.native, code), display);
        if (p.native < 0) owed += p.native; else { held += p.native; heldValue += inDisplay; }
        value += inDisplay;
    });
    return { held: held, owed: owed, native: held + owed, value: value, heldValue: heldValue };
}

// The currencies your money is in (accounts and holdings) other than `display`, biggest net
// balance (either way) first.
function fxHeldCodes(accounts, display) {
    const codes = [...new Set(moneyByCurrency(accounts).map(p => p.code))].filter(c => c !== display && CURRENCY_META[c]);
    const size = c => Math.abs(fxExposure(accounts, c, display).value);
    return codes.sort((a, b) => size(b) - size(a));
}
