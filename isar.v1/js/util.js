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

// --- Motion that follows the finger (swipe-back, pull to refresh, the pop-up sheet, the globe) ---
// Plain maths, so it can be tested; ui.js and globe.js use it.

// iOS-style rubber band: how far something moves when pulled `x` px past an edge, in a view `d` px
// long. At first it moves about 55% of the finger, then less and less, and never as far as `d`, so
// there's no hard stop. The curve and its 0.55 were worked out by people outside Apple from iOS's
// scroll view (UIScrollView, 2013); Apple has never published them.
function rubberBand(x, d, c = 0.55) {
    if (!(x > 0) || !(d > 0)) return 0;
    return (1 - 1 / (x * c / d + 1)) * d;
}

// The other way round: how far the finger must have pulled for the rubber band to show `y` px.
// Used when a finger catches something that's springing back, so it carries on from where it is.
function rubberBandInverse(y, d, c = 0.55) {
    if (!(y > 0) || !(d > 0)) return 0;
    if (y >= d) return Infinity;
    return y * d / (c * (d - y));
}

// How fast the finger was moving when it let go, in px per second (+ = towards bigger x).
// `samples`: the latest moves, oldest first, as { x, t } with t in ms (performance.now()).
// Only the last `windowMs` count, so a quick flick that slowed down at the end isn't "fast", and
// a slow drag that ends in a flick is. If the finger stood still before letting go, it's 0.
function releaseVelocity(samples, now, windowMs = 100) {
    const n = samples ? samples.length : 0;
    if (n < 2) return 0;
    const last = samples[n - 1];
    if (now - last.t > windowMs) return 0;
    let i = n - 2;
    while (i > 0 && last.t - samples[i - 1].t <= windowMs) i--;
    const elapsed = last.t - samples[i].t;
    return elapsed > 0 ? (last.x - samples[i].x) / elapsed * 1000 : 0;
}

// Keeps a gesture's move history short: adds one move and drops the oldest past 20 (enough for 100 ms even
// on screens that report moves 120+ times a second).
function addMoveSample(samples, x, t) {
    samples.push({ x, t });
    if (samples.length > 20) samples.shift();
}

// Where a flick would coast to if nothing stopped it, like an iOS list slowing down by itself.
// 0.998 is UIScrollView's "normal" slow-down per ms (Apple's WWDC 2018 talk "Designing Fluid
// Interfaces" used this in sample code; the exact formula there is a reconstruction).
function projectMomentum(position, velocity, rate = 0.998) {
    return position + (velocity / 1000) * rate / (1 - rate);
}

// One step of a spring (mass 1), described the way Apple describes them: `duration` in seconds
// (how quick it feels) and `bounce` (0 = no overshoot, the calm choice for money screens).
// `s` is { x, v }: position and speed (px and px per second). It keeps its speed, so a spring
// started from a flick carries the finger's speed, and nothing jolts. Returns true once at rest.
function springStep(s, target, dt, duration = 0.5, bounce = 0) {
    const zeta = bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
    const k = (2 * Math.PI / duration) ** 2;
    const b = 4 * Math.PI * zeta / duration;
    s.v += (-k * (s.x - target) - b * s.v) * dt;
    s.x += s.v * dt;
    return Math.abs(s.v) < 2 && Math.abs(s.x - target) < 0.5;
}

// Runs a spring from `from` (moving at `velocity` px/s) to `to`, calling onFrame(x) every frame and
// onDone() when it settles. Returns stop(), which halts it and gives back where it was, so a new
// touch can take over mid-flight. With "reduce motion" on, it goes straight to the end.
function runSpring(from, velocity, to, duration, onFrame, onDone) {
    const s = { x: from, v: velocity };
    if (prefersReducedMotion()) {
        s.x = to; s.v = 0;
        onFrame(to);
        if (onDone) onDone();
        return () => s;
    }
    let last = performance.now(), stopped = false;
    let frame = requestAnimationFrame(function step(now) {
        const dt = Math.min(1 / 30, Math.max(0, now - last) / 1000);   // survives dropped frames
        last = now;
        const done = springStep(s, to, dt, duration);
        onFrame(done ? to : s.x);
        if (stopped) return;                     // onFrame itself stopped it
        if (done) { frame = null; if (onDone) onDone(); }
        else frame = requestAnimationFrame(step);
    });
    return () => {
        stopped = true;
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        return s;
    };
}

// --- Slide-over screens and keyboard / screen-reader focus (F3) ---
// Only the screen on top can be reached. Everything under it (the main header, tabs and tab bar,
// and any lower screen) is made `inert`: it can't be tabbed to, tapped or read out by VoiceOver.
// Closed screens are inert too, so Tab never wanders into a screen that's off to the side.
// When a screen slides in, focus moves to its Back button (so a screen reader starts there and
// reads the new screen). When the top screen closes, focus goes back to what opened it (e.g. the
// account row), or to the same row redrawn (matched by data-id) if the list was rebuilt.
//   base:            elements always underneath (the main app)
//   screensTopFirst: the slide-over screens, the one drawn on top first
//   memory:          an object this keeps between calls ({} to start)
function updateScreenAccess(base, screensTopFirst, memory) {
    const open = screensTopFirst.filter(s => s.classList.contains('open'));
    const top = open[0] || null;
    const wasOpen = memory.open || [];
    const prevTop = wasOpen[0] || null;
    const returnTo = memory.returnTo || (memory.returnTo = new Map());
    open.forEach(s => { if (!wasOpen.includes(s)) returnTo.set(s, document.activeElement); });
    memory.open = open;
    base.forEach(el => { el.inert = !!top; });
    screensTopFirst.forEach(s => { s.inert = s !== top; });
    if (top === prevTop) return;
    let target = null;
    if (top && !wasOpen.includes(top)) target = top.querySelector('.back-btn');     // a screen slid in
    else if (prevTop && !open.includes(prevTop)) target = sameElementNow(returnTo.get(prevTop));   // the top one closed
    wasOpen.forEach(s => { if (!open.includes(s)) returnTo.delete(s); });
    if (target && !target.closest('[inert]')) target.focus({ preventScroll: true });
}

// The element itself if it's still on the page; otherwise the redrawn copy with the same
// class and data-id (lists are rebuilt after a save), or null.
function sameElementNow(el) {
    if (!el) return null;
    if (el.isConnected) return el;
    const id = el.dataset && el.dataset.id;
    if (!id) return null;
    return [...document.querySelectorAll('[data-id]')].find(x => x.dataset.id === id && x.className === el.className) || null;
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

// --- Reading an amount someone typed or pasted (F2) ---
// parseMoneyInput reads '1234.50', '1,234.50', '1.234,50', '1 234,50', "1'234.50", '$1,234' and
// '12,34,567' (Indian grouping). Anything else ('12k', '1e5', letters, misplaced separators) is NaN,
// never a guess, because a wrong read changes saved money. Spaces and apostrophes are dropped, and
// a currency sign or 3-letter code before or after the number is set aside (readMoneyInput checks
// the code against the box's currency). With both a comma and a dot, the last one is the decimal
// mark. Only one case is ambiguous: a single separator followed by exactly three digits ('1,234' or
// '1.234'). The reader's own number style decides it, the same style Isar shows amounts in (en: 1234
// and 1.234; de: 1.234 and 1234). A minus sign is kept, so the form can say "can't be negative"
// instead of guessing. Arabic-Indic and Persian digits are read too (latinDigits).
function decimalMarkOf(locale) {
    const part = numberFormatter(locale, {}).formatToParts(1.5).find(p => p.type === 'decimal');
    // Arabic and Persian write the decimal mark as '٫'. Typed text has it turned into '.' first
    // (latinDigits), so here it counts as a dot. Before, '٫' never matched, and "12.500" was 12500.
    return part && part.value === ',' ? ',' : '.';
}

// '١٢٫٥' and '۱۲٫۵' (Arabic-Indic and Persian digits, as Isar itself shows them in those languages)
// become '12.5': the Arabic decimal mark '٫' is a dot and its thousands mark '٬' a comma. The
// invisible direction marks that come with copied Arabic text are dropped.
function latinDigits(text) {
    return String(text)
        .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
        .replace(/\u066B/g, '.').replace(/\u066C/g, ',')
        .replace(/[\u200E\u200F\u061C]/g, '');
}

// The pieces of a typed amount: { value, digits, fraction, code }, or null when it can't be read.
// digits/fraction are the digits before and after the decimal mark; code is a 3-letter currency
// code typed with it ('' if none).
function readNumberText(raw, locale) {
    const codes = [];
    const takeCode = code => { if (code) codes.push(code); return ''; };
    let s = latinDigits(raw).replace(/[\s'’]/g, '')
        .replace(/^([-−]?)(?:([A-Z]{3})|[A-Z]{0,2}\p{Sc})/u, (m, sign, code) => sign + takeCode(code))
        .replace(/(?:\p{Sc}|([A-Z]{3}))$/u, (m, code) => takeCode(code))
        .replace(/^−/, '-');
    if (codes.length === 2 && codes[0] !== codes[1]) return null;           // 'USD 5 EUR'
    const negative = s[0] === '-';
    if (negative) s = s.slice(1);
    if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    let decimal = '';
    if (lastDot >= 0 && lastComma >= 0) {
        decimal = lastDot > lastComma ? '.' : ',';
    } else if (lastDot >= 0 || lastComma >= 0) {
        const mark = lastDot >= 0 ? '.' : ',';
        const at = s.indexOf(mark);
        if (at !== s.lastIndexOf(mark)) decimal = '';                               // '1,234,567': grouping
        else if (s.length - at - 1 !== 3 || at === 0 || s[0] === '0') decimal = mark;  // '1,5', '.125', '0,125'
        else decimal = decimalMarkOf(locale || moneyLocale()) === mark ? mark : '';
    }
    const group = decimal === '.' ? ',' : decimal === ',' ? '.' : lastDot >= 0 ? '.' : ',';

    const parts = decimal ? s.split(decimal) : [s];
    if (parts.length > 2) return null;
    const whole = parts[0];
    const fraction = parts[1] || '';
    if (!/^\d*$/.test(fraction)) return null;
    if (whole.includes(group)) {
        const g = group === '.' ? '\\.' : ',';
        const western = new RegExp('^[1-9]\\d{0,2}(' + g + '\\d{3})+$');
        const indian = new RegExp('^[1-9]\\d?(' + g + '\\d{2})*' + g + '\\d{3}$');
        if (!western.test(whole) && !indian.test(whole)) return null;
    } else if (!/^\d*$/.test(whole)) {
        return null;
    }
    const digits = whole.split(group).join('');
    if (digits === '' && fraction === '') return null;
    const value = Number((digits || '0') + '.' + (fraction || '0'));
    return { value: negative && value ? -value : value, digits, fraction, code: codes[0] || '' };
}

function parseMoneyInput(raw, locale) {
    const read = readNumberText(raw, locale);
    return read ? read.value : NaN;
}

// Above this, a typed amount is refused: no one's balance is a trillion, and past about 9 × 10^13
// JavaScript can't hold every cent exactly (9007199254740993 turns into ...992; 400 nines into
// Infinity).
const MONEY_INPUT_MAX = 1e12;
const QUANTITY_DECIMALS = 8;                // coins come in 0.00000001 steps

// Error examples are written in Latin digits ('1,234.50', not '١٬٢٣٤٫٥٠'), with the reader's
// own separators: the form reads both, and Latin digits are what a phone keypad types.
function latinNumberFormatter(locale, settings) {
    return numberFormatter(locale, Object.assign({ numberingSystem: 'latn' }, settings));
}

function unreadableNumber(typed, locale, what, decimals) {
    const example = latinNumberFormatter(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(1234.5);
    const shown = typed.length > 20 ? typed.slice(0, 20) + '…' : typed;
    return { error: 'Couldn’t read “' + shown + '” as ' + what + '. Type it like ' + example + '.' };
}

// How many decimals a currency uses: 2 for AUD, 0 for JPY, 3 for KWD. 2 when it isn't known.
function currencyDecimals(code) {
    if (!code) return 2;
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits; } catch (e) { return 2; }
}

// For the money boxes: { amount } when it's a number of 0 or more, otherwise { error } saying
// what's wrong in plain words, with an example written in the reader's own number style.
// options.currency: the currency the box is in. A different 3-letter code typed with the amount
// ('USD 50' in an AUD box) is refused, not quietly dropped, and so are more decimals than the
// currency uses ('12,3456'), instead of being rounded away. options.currencyFixed: true when the
// form has no currency box to change (Update balance). options.locale: for tests.
function readMoneyInput(raw, options) {
    const opts = options || {};
    const locale = opts.locale || moneyLocale();
    const typed = String(raw).trim();
    if (typed === '') return { error: 'Enter an amount.' };
    const read = readNumberText(typed, locale);
    if (!read) return unreadableNumber(typed, locale, 'an amount', 2);
    const currency = opts.currency;
    if (currency && read.code && read.code !== currency) {
        return { error: opts.currencyFixed
            ? 'This amount is in ' + currency + '. Type it without “' + read.code + '”.'
            : 'You typed ' + read.code + ', but the currency picked is ' + currency + '. Pick ' + read.code + ' in the currency box, or leave “' + read.code + '” out.' };
    }
    const amount = read.value;
    if (!Number.isFinite(amount) || Math.abs(amount) > MONEY_INPUT_MAX || !Number.isSafeInteger(Math.round(Math.abs(amount) * 100))) {
        return { error: 'That amount is too large.' };
    }
    if (amount < 0) return { error: 'The amount can’t be negative.' };
    const places = currencyDecimals(currency);
    if (read.fraction.length > places) {
        // '12,3456' or '1.234' is most likely a thousands separator in the wrong style: offer that reading.
        const grouped = read.fraction.length >= 3 && /^[1-9]/.test(read.digits)
            ? ' Did you mean ' + latinNumberFormatter(locale, { maximumFractionDigits: 0 }).format(Number(read.digits + read.fraction)) + '?'
            : '';
        return { error: (currency ? currency + ' amounts have ' : 'Amounts have ') +
            (places ? 'at most ' + places + ' decimal place' + (places === 1 ? '' : 's') : 'no decimal places') + '.' + grouped };
    }
    return { amount };
}

// For boxes that hold a number of things, not money: units, coins, a price per unit. Read the same
// way as amounts (separators, the reader's style, other scripts), but kept as typed, with up to
// 8 decimals and no currency rule. { quantity } or { error }.
function readQuantityInput(raw, options) {
    const opts = options || {};
    const locale = opts.locale || moneyLocale();
    const typed = String(raw).trim();
    if (typed === '') return { error: 'Enter a number.' };
    const read = readNumberText(typed, locale);
    if (!read) return unreadableNumber(typed, locale, 'a number', 1);
    if (!Number.isFinite(read.value) || Math.abs(read.value) > MONEY_INPUT_MAX) return { error: 'That number is too large.' };
    if (read.value < 0) return { error: 'The number can’t be negative.' };
    if (read.fraction.length > QUANTITY_DECIMALS) return { error: 'Use at most ' + QUANTITY_DECIMALS + ' decimal places.' };
    return { quantity: read.value };
}

// A number written into a form box to start with: the reader's own decimal mark, Latin digits, no
// thousands separators, at most maxDigits decimals, and never '1e+21' or '1e-7' (what String()
// gives). So readMoneyInput and readQuantityInput read it back unchanged, in any number style
// (German '1234,567', not '1234.567', which reads as 1234567 there).
function numberInputValue(value, maxDigits, locale) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    return latinNumberFormatter(locale || moneyLocale(), { useGrouping: false, maximumFractionDigits: maxDigits }).format(n);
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
