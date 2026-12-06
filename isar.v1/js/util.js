// util.js — small helpers every other file uses. Loaded right after data.js, before anything
// that builds HTML, so they exist wherever they're needed.

// Makes text safe to put inside HTML (and inside a "quoted" attribute). Use it on anything that
// came from a person or a provider: bank names, account names, transaction descriptions, ids.
function escapeHTML(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// True if the person has asked their phone or computer for less motion. The browser keeps the
// answer up to date, so it's looked up once and then only read.
let reducedMotionQuery = null;
function prefersReducedMotion() {
    if (!reducedMotionQuery) reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    return reducedMotionQuery.matches;
}

// Runs `done` once `el`'s CSS animation or transition has finished, instead of guessing its
// length with a timer. If the element has no animation (e.g. reduced motion turns it off), `done`
// runs straight away; `maxMs` is a safety net in case the browser never reports the end.
function whenAnimationEnds(el, done, maxMs) {
    let finished = false;
    let timer = null;
    const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        el.removeEventListener('animationend', onEnd);
        el.removeEventListener('transitionend', onEnd);
        done();
    };
    const onEnd = e => { if (e.target === el) finish(); };
    const style = getComputedStyle(el);
    const animated = style.animationName && style.animationName !== 'none' && parseFloat(style.animationDuration) > 0;
    const transitioned = parseFloat(style.transitionDuration) > 0;
    if (!animated && !transitioned) return finish();
    el.addEventListener('animationend', onEnd);
    el.addEventListener('transitionend', onEnd);
    timer = setTimeout(finish, maxMs || 1000);
}

// --- Money on screen ---
// Every amount in Isar is formatted here, by the browser's own Intl.NumberFormat, so it follows
// the reader's number style (1,234.56 in Australia, 1.234,56 in Germany) and each currency's own
// decimals (JPY and KRW have none, most have 2). Before, amounts were hand-built from 'en-US'
// with a fixed 2 decimals, so a yen balance showed "¥1,235.00".
//   whole: true      rounds to whole units (totals, menus, subtotals)
//   sign: 'always'   puts + in front of positive amounts too (changes: "+$12.00")
//   maxDigits: n     allows up to n decimals (small share and coin prices)
// Negative amounts get a real minus sign (−) in front. An amount that rounds to zero gets no sign.
const moneyFormatters = new Map();

function moneyLocale() {
    return (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
}

function moneyFormatter(code, options) {
    const locale = options.locale || moneyLocale();
    const key = locale + '|' + code + '|' + (options.whole ? 'w' : '') + '|' + (options.maxDigits || '');
    let formatter = moneyFormatters.get(key);
    if (formatter) return formatter;
    const settings = { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' };
    if (options.whole) { settings.minimumFractionDigits = 0; settings.maximumFractionDigits = 0; }
    else if (options.maxDigits) settings.maximumFractionDigits = options.maxDigits;
    try {
        formatter = new Intl.NumberFormat(locale, settings);
    } catch (e) {
        // Older browsers don't know 'narrowSymbol', and a made-up locale is refused: fall back.
        delete settings.currencyDisplay;
        try { formatter = new Intl.NumberFormat(locale, settings); } catch (e2) { formatter = new Intl.NumberFormat('en-US', settings); }
    }
    moneyFormatters.set(key, formatter);
    return formatter;
}

// An amount that isn't a number (a missing balance, a failed sum) shows as a dash, never as a
// made-up $0.00 that looks like a real balance.
const NO_AMOUNT = '—';

// Hide balances (U3): while it's on, every amount is written as •••• right here, at the source.
// So no amount reaches the screen, a pop-up, a toast, a chart's label, the globe's canvas or a
// screen reader, wherever it's shown. (styles.css also masks the amount boxes, for anything
// that isn't written by formatCurrency.) The setting lives in data.js, loaded after this file.
const HIDDEN_AMOUNT = '••••';

function amountsHidden() {
    return typeof USER_SETTINGS !== 'undefined' && !!USER_SETTINGS.hideBalances;
}

function formatCurrency(amount, code, options) {
    const opts = options || {};
    const value = Number(amount);
    if (!Number.isFinite(value)) return NO_AMOUNT;
    if (amountsHidden()) return HIDDEN_AMOUNT;
    const formatter = moneyFormatter(code, opts);
    const decimals = formatter.resolvedOptions().maximumFractionDigits;
    const showsAsZero = Math.round(Math.abs(value) * Math.pow(10, decimals)) === 0;
    const sign = showsAsZero ? '' : value < 0 ? '−' : opts.sign === 'always' ? '+' : '';
    return sign + formatter.format(Math.abs(value));
}

// --- Percentages and quantities, in the reader's number style too ---
// formatPercent(3.25) is "3.3%" here and "3,3 %" in Germany. `pct` is already a percentage
// (3.25 means 3.25%). sign: 'always' puts + on positive values; negatives get a real minus sign;
// a value that rounds to zero gets no sign. decimals: 1 unless given. Not a number (or null): "—".
// formatQuantity(0.12345678) keeps up to 8 decimals (coins), with the reader's separators.
const numberFormatters = new Map();

function numberFormatter(locale, settings) {
    const key = locale + '|' + JSON.stringify(settings);
    let formatter = numberFormatters.get(key);
    if (!formatter) {
        try { formatter = new Intl.NumberFormat(locale, settings); } catch (e) { formatter = new Intl.NumberFormat('en-US', settings); }
        numberFormatters.set(key, formatter);
    }
    return formatter;
}

function formatPercent(pct, options) {
    const opts = options || {};
    const value = Number(pct);
    if (pct === null || !Number.isFinite(value)) return NO_AMOUNT;
    const decimals = opts.decimals === undefined ? 1 : opts.decimals;
    const formatter = numberFormatter(opts.locale || moneyLocale(), { style: 'percent', minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    const showsAsZero = Math.round(Math.abs(value) * Math.pow(10, decimals)) === 0;
    const sign = showsAsZero ? '' : value < 0 ? '−' : opts.sign === 'always' ? '+' : '';
    return sign + formatter.format(Math.abs(value) / 100);
}

function formatQuantity(quantity, options) {
    const opts = options || {};
    const value = Number(quantity);
    if (quantity === null || !Number.isFinite(value)) return NO_AMOUNT;
    return numberFormatter(opts.locale || moneyLocale(), { maximumFractionDigits: opts.maxDigits === undefined ? 8 : opts.maxDigits }).format(value);
}

// --- How long ago ---
// "just now", "5m ago", "2h ago", "3d ago", then "4mo ago". `then` and `now` are times in ms.
function formatTimeAgo(then, now) {
    const minutes = Math.max(0, Math.floor(((now === undefined ? Date.now() : now) - then) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return minutes + 'm ago';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + 'h ago';
    const days = Math.floor(hours / 24);
    if (days < 60) return days + 'd ago';
    return Math.floor(days / 30) + 'mo ago';
}
