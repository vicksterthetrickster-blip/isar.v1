// rates.js — currency conversion, live exchange rates, net worth card and currency menu.

function convertFromBase(amountAUD, code) {
    return amountAUD * EXCHANGE_RATES[code];
}

function convertToBase(amount, sourceCurrency) {
    return amount / EXCHANGE_RATES[sourceCurrency];
}

function getPortfolioTotalAUD() {
    return ACCOUNTS.reduce((total, account) => {
        return total + convertToBase(account.balance, account.currency);
    }, 0);
}

function getPortfolioTotal(code) {
    return convertFromBase(getPortfolioTotalAUD(), code);
}

// "21 Sep, 4:43 PM": the date and time of a refresh, in the user's own timezone.
function formatRefreshStamp(d) {
    return d.getDate() + ' ' + MONTH_NAMES[d.getMonth()] + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

// "Fri 18 Sep": the date the ECB published a set of rates.
function formatRateDate(iso) {
    const d = new Date(iso + 'T00:00:00Z');
    return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + d.getUTCDate() + ' ' + MONTH_NAMES[d.getUTCMonth()];
}

function localISODate(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Re-runs a CSS animation by removing and re-adding its class.
function restartAnimation(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
}

// Two lines under the currency list:
//   line 1: WHEN this app last refreshed (today's date and time)
//   line 2: which ECB fixing those rates are from (can be an earlier working day)
function updateRatesStatus() {
    const main = document.getElementById('rates-status-text');
    const sub = document.getElementById('rates-status-sub');
    if (!main || !sub) return;

    if (ratesAreLive && !ratesLastFetchFailed) {
        main.innerText = 'Updated ' + formatRefreshStamp(ratesUpdatedAt);
        main.style.color = '#00FF85';
        sub.innerText = 'ECB fixing: ' + (ratesAsOf === localISODate(new Date()) ? 'today' : formatRateDate(ratesAsOf)) +
            (ratesNotPublished.length ? ' · not updated: ' + ratesNotPublished.join(', ') : '');
    } else if (ratesAreLive) {
        main.innerText = 'Couldn\u2019t refresh \u00b7 using last rates';
        main.style.color = '#8A8A93';
        sub.innerText = 'ECB fixing: ' + formatRateDate(ratesAsOf) + ' \u00b7 tap \u27f3 to retry';
    } else if (ratesAsOf) {
        main.innerText = 'Offline \u00b7 using saved rates';
        main.style.color = '#8A8A93';
        sub.innerText = 'ECB fixing: ' + formatRateDate(ratesAsOf) + ' \u00b7 tap \u27f3 to retry';
    } else {
        main.innerText = 'Offline \u00b7 fallback rates';
        main.style.color = '#8A8A93';
        sub.innerText = 'Couldn\u2019t reach the rate service \u00b7 tap \u27f3';
    }
    restartAnimation(document.getElementById('rates-status'), 'status-swap');
}

// Spinner + pulsing text while a refresh is in flight.
function setRatesRefreshingUI(on) {
    const btn = document.getElementById('rates-refresh-btn');
    const main = document.getElementById('rates-status-text');
    const sub = document.getElementById('rates-status-sub');
    if (btn) btn.classList.toggle('refreshing', on);
    if (!main || !sub) return;
    if (on) {
        main.innerText = 'Refreshing rates\u2026';
        main.style.color = '#8A8A93';
        main.classList.add('pulsing');
        sub.innerText = 'Fetching the latest ECB rates';
    } else {
        main.classList.remove('pulsing');
    }
}

// After a successful manual refresh the new numbers fade up briefly from 60% (opacity only, no blur),
// so the change is noticed but the balance stays readable the whole time.
function playRefreshAnimations() {
    ['balance-display', 'balance-subtext', 'curr-items'].forEach(id => restartAnimation(document.getElementById(id), 'value-refresh'));
}

// Frankfurter serves the European Central Bank's daily reference rates (free, no key).
// The ECB publishes once per working day (~16:00 CET), so the newest rates can be
// from an earlier day than today. The second address is the older host, kept as a backup.
// It asks for EVERY currency the ECB currently publishes (no list of symbols), so a
// currency the ECB stops publishing can't make the whole request fail; it's just missing
// from the answer, and fetchLiveRates() notes it in ratesNotPublished.
const RATE_SOURCES = [
    () => 'https://api.frankfurter.dev/v1/latest?base=' + BASE_CURRENCY,
    () => 'https://api.frankfurter.app/latest?from=' + BASE_CURRENCY
];
const RATE_TIMEOUT_MS = 8000;     // give up on a request after this long
const MIN_REFRESH_MS = 1200;      // a manual refresh always animates at least this long

async function fetchRatesFromAnySource() {
    let lastError = new Error('No rate source available');
    for (const buildUrl of RATE_SOURCES) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), RATE_TIMEOUT_MS);
        try {
            const response = await fetch(buildUrl(), { signal: controller.signal });
            if (!response.ok) throw new Error('Rate request failed: ' + response.status);
            const data = await response.json();
            if (!data || !data.rates || !data.date) throw new Error('Unexpected rate response');
            return data;
        } catch (err) {
            lastError = err;
        } finally {
            clearTimeout(timer);
        }
    }
    throw lastError;
}

// `manual` is true when the user taps the refresh button.
async function fetchLiveRates(manual) {
    if (ratesRefreshing) return;
    ratesRefreshing = true;
    setRatesRefreshingUI(true);
    const started = Date.now();
    let succeeded = false;

    try {
        const data = await fetchRatesFromAnySource();
        Object.keys(data.rates).forEach(code => {
            if (code in EXCHANGE_RATES && data.rates[code] > 0) EXCHANGE_RATES[code] = data.rates[code];
        });
        // Currencies in our list that the ECB didn't publish keep their last known rate.
        ratesNotPublished = Object.keys(EXCHANGE_RATES).filter(c => c !== BASE_CURRENCY && !(data.rates[c] > 0));
        if (ratesNotPublished.length) console.warn('No live rate published for: ' + ratesNotPublished.join(', ') + ' (using last known rate)');
        ratesAreLive = true;
        ratesLastFetchFailed = false;
        ratesAsOf = data.date;
        rateHistory[data.date] = Object.assign({}, data.rates);    // becomes the backup for next time
        saveRateHistory();
        ratesUpdatedAt = new Date();
        succeeded = true;
    } catch (err) {
        // Network unavailable, blocked, or API down: keep using the last known rates.
        console.warn('Live FX fetch failed, using last known rates.', err);
        ratesLastFetchFailed = true;
    }

    // The new numbers go on screen as soon as they arrive: a balance change is never held back (F1).
    try {
        revalueHoldings();          // e.g. US shares in an AUD account change value when USD moves
        recordDailySnapshot();
        renderPortfolioValue();
        renderGraph();
        refreshAccountViews();
        renderCurrencyMenu();
        if (manual && succeeded) playRefreshAnimations();

        // Only the spinner stays up long enough to read as a deliberate refresh.
        if (manual) {
            const wait = MIN_REFRESH_MS - (Date.now() - started);
            if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        }
    } finally {
        ratesRefreshing = false;
        setRatesRefreshingUI(false);
        updateRatesStatus();
    }
}

// --- Past exchange rates, one set per working day (saved on this device) ---
// Used to work out what a foreign transaction SHOULD have cost on the day it happened.
const RATE_HISTORY_KEY = 'isar.rateHistory.v1';
const RATE_HISTORY_DAYS = 745;
const rateHistory = loadRateHistory();                  // date -> { USD: 0.7, EUR: 0.6, ... }, 1 AUD = X
let rateHistoryDates = Object.keys(rateHistory).sort(); // the dates above, oldest first

function loadRateHistory() {
    try { return JSON.parse(localStorage.getItem(RATE_HISTORY_KEY)) || {}; } catch (e) { return {}; }
}

// Only the window Isar uses is kept (plus two weeks of slack, so the first days always have an
// earlier working day to fall back on). Before, every day ever downloaded stayed on the device.
function saveRateHistory() {
    const start = new Date();
    start.setDate(start.getDate() - RATE_HISTORY_DAYS - 14);
    const oldestKept = localISODate(start);
    Object.keys(rateHistory).forEach(date => { if (date < oldestKept) delete rateHistory[date]; });
    rateHistoryDates = Object.keys(rateHistory).sort();
    try { localStorage.setItem(RATE_HISTORY_KEY, JSON.stringify(rateHistory)); }
    catch (e) { console.warn('Could not save past exchange rates on this device:', e); }
}

// --- Backup rates ---
// Until today's live rates arrive (or if they can't), use the NEWEST day saved on this device,
// rather than the fixed backup rates in data.js, which get older every day. Every successful
// live download is saved as a day too (fetchLiveRates), so the backup is never older than the
// last time the app got online. The fixed rates are only used on a device's very first open.
function applySavedRates() {
    const newest = rateHistoryDates[rateHistoryDates.length - 1];
    if (!newest) return;
    Object.keys(rateHistory[newest]).forEach(code => {
        if (code in EXCHANGE_RATES && rateHistory[newest][code] > 0) EXCHANGE_RATES[code] = rateHistory[newest][code];
    });
    ratesAsOf = newest;
}

// Downloads whichever days are missing, then redraws any open transaction list.
async function refreshRateHistory() {
    const start = new Date();
    start.setDate(start.getDate() - RATE_HISTORY_DAYS);
    // Fetch from the newest day we have, or from the very start if the older days are missing
    const haveAllOlder = rateHistoryDates.length && rateHistoryDates[0] <= localISODate(new Date(start.getTime() + 7 * 864e5));
    const from = haveAllOlder ? rateHistoryDates[rateHistoryDates.length - 1] : localISODate(start);
    const today = localISODate(new Date());
    if (repairSnapshotRates()) renderGraph();       // with the days already saved on this device
    if (from >= today) return;
    try {
        const response = await fetch('https://api.frankfurter.dev/v1/' + from + '..' + today + '?base=' + BASE_CURRENCY);
        if (!response.ok) throw new Error('Rate history request failed: ' + response.status);
        const data = await response.json();
        Object.assign(rateHistory, data.rates);
        saveRateHistory();
        if (repairSnapshotRates()) renderGraph();   // snapshots taken offline get their day's real rates
        refreshAccountTransactions();
        refreshActiveTab();
    } catch (err) {
        console.warn('Could not load past exchange rates.', err);
    }
}

// The rate from one currency to another on a date: 1 `from` = rate `to`. Weekends and holidays
// use the last working day (the ECB doesn't publish then). Null if we don't have that date.
function getRateOnDate(date, from, to) {
    const rateDate = rateDateOnOrBefore(date);
    if (!rateDate) return null;
    const rates = Object.assign({ [BASE_CURRENCY]: 1 }, rateHistory[rateDate]);
    if (!rates[from] || !rates[to]) return null;
    return { rate: rates[to] / rates[from], rateDate: rateDate };
}

// Every rate on a date, in the same shape as EXCHANGE_RATES (1 AUD = X), or null if we don't
// have that date. Used to value past net worth at that day's rates (history.js).
function getRatesOnDate(date) {
    const rateDate = rateDateOnOrBefore(date);
    return rateDate ? Object.assign({ [BASE_CURRENCY]: 1 }, rateHistory[rateDate]) : null;
}

// The newest saved rate date on or before `date` (dates are sorted, so this halves the search).
function rateDateOnOrBefore(date) {
    let low = 0, high = rateHistoryDates.length - 1, found = null;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (rateHistoryDates[middle] <= date) { found = rateHistoryDates[middle]; low = middle + 1; }
        else high = middle - 1;
    }
    return found;
}

// <option> tags for every supported currency, e.g. "🇯🇵 JPY · Japanese Yen".
// Used by the link-a-bank form and the display-currency picker.
function currencyOptionsHTML(selected) {
    return CURRENCIES.map(c => '<option value="' + c.code + '"' + (c.code === selected ? ' selected' : '') + '>' +
        c.flag + ' ' + c.code + ' · ' + c.name + '</option>').join('');
}

// The one display-currency menu. It lives on Home's net-worth card; the Globe's "Measured in"
// pill passes itself as `anchor`, and the menu moves next to it (so it shows on the Globe tab
// and comes right after the pill for the keyboard). Home's button moves it back.
let currMenuHome = null;                     // where the menu sits on Home: { parent, next }
function toggleCurrencyMenu(anchor) {
    const menu = document.getElementById('curr-menu');
    if (!currMenuHome) currMenuHome = { parent: menu.parentElement, next: menu.nextSibling };
    const place = anchor ? anchor.parentElement : currMenuHome.parent;
    if (menu.parentElement !== place) {
        menu.classList.remove('open');
        if (anchor) place.appendChild(menu);
        else place.insertBefore(menu, currMenuHome.next);
    }
    menu.classList.toggle('open');
    // On a phone the pill can sit low on the screen: bring the whole menu into view (no animation)
    if (anchor && menu.classList.contains('open') && menu.scrollIntoView) menu.scrollIntoView({ block: 'nearest' });
}

// Every menu value is the sum of all account balances, converted from each
// native currency using the most recently fetched FX rates.
function renderCurrencyMenu() {
    const container = document.getElementById('curr-items');
    container.innerHTML = Object.keys(EXCHANGE_RATES).map(code => {
        const meta = CURRENCY_META[code];
        const value = getPortfolioTotal(code);
        const activeClass = code === activeCurrency ? ' active' : '';
        return `<button class="dropdown-item${activeClass}" data-id="${escapeHTML(code)}" onclick="selectCurrency(this.dataset.id)">` +
               `<span>${meta.flag} ${code}</span>` +
               `<span class="amount" style="color:#8A8A93">${formatCurrency(value, code, { whole: true })}</span>` +
               `</button>`;
    }).join('');
}

function selectCurrency(code) {
    if (!CURRENCY_META[code]) code = BASE_CURRENCY;
    activeCurrency = code;
    if (SAVED.displayCurrency !== code) { SAVED.displayCurrency = code; saveData(); }
    renderPortfolioValue();
    renderGraph();
    refreshAccountViews();
    renderCurrencyMenu();
    renderConnectTab();                       // suggested banks follow the home currency
    document.getElementById('curr-menu').classList.remove('open');
}

function renderPortfolioValue() {
    const code = activeCurrency;
    const meta = CURRENCY_META[code];
    const sub = document.getElementById('balance-subtext');

    document.getElementById('curr-label').innerText = code + ' ' + meta.flag;
    const total = getPortfolioTotal(code);
    document.getElementById('balance-display').innerText = formatCurrency(total, code);

    // Assets and debts, once there are any debts
    const debtsAUD = getDebtsTotalAUD();
    const split = document.getElementById('networth-split');
    split.hidden = !debtsAUD;
    split.innerText = 'Assets ' + formatCurrency(convertFromBase(getAssetsTotalAUD(), code), code, { whole: true }) + ' · Debts ' + formatCurrency(-Math.abs(convertFromBase(debtsAUD, code)), code, { whole: true });

    renderBalanceFreshness();

    // Change over the past month, worked out from the history records.
    const change = getPastMonthChange(code);
    if (!change) { sub.innerText = ''; return; }
    const up = change.amount >= 0;
    sub.style.color = up ? '#00FF85' : '#FF4D6D';
    sub.innerText = (up ? '↑ ' : '↓ ') + formatPercent(change.pct, { sign: 'always' }) + ' (' +
        formatAmount(change.amount, code, false, undefined, 'always') + ') past month';
}

// Under the total: how fresh the bank balances in it are (the oldest one, with an amber dot once
// it's more than a day old), and whether sample accounts are counted in it. A red "Some bank data
// isn't updating" comes first when any bank's data looks old (bankDataWarnings, bankconnect.js).
function renderBalanceFreshness() {
    const fresh = document.getElementById('balance-fresh');
    const sample = document.getElementById('balance-sample');
    if (!fresh || !sample) return;
    const now = Date.now();
    const linked = ACCOUNTS.filter(a => a.userLinked && a.bankAccountId);
    const oldest = oldestBalance(linked, now);
    const words = freshnessWords(linked, now);        // "Bank data from 15 Dec" when the bank says (accounts.js)
    fresh.hidden = !oldest || !words;
    if (oldest && words) {
        fresh.innerHTML = (firstBankDataWarning(linked, now) ? '<span class="row-stale">Some bank data isn\'t updating</span> · ' : '') +
            (oldest.stale ? staleDotHTML() : '') + words.total;
    }
    sample.hidden = !ACCOUNTS.some(a => !a.userLinked);
}
