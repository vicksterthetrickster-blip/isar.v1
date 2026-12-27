// forexsheets.js — what the Globe tab shows about exchange rates (data and maths: forex.js):
//   - the "Currency risk" card under the globe: how much of your money is outside the display
//     currency, and what a typical year of rate moves could do to it
//   - the "This week" pill: your currencies that moved most against the display currency
//   - the currency sheet (tap a place on the globe or in the list): rate, chart, 1-year range,
//     what it means for your balance, and three what-if scenarios from that pair's real history
//   - the "Rate moves" sheet (tap the pill): every currency you hold, its week, notable days
// Exchange rates are public, so they show even with Hide balances on; every amount of YOUR money
// goes through formatCurrency / formatAmount, which write •••• then.

const FX_RANGES = { '1M': [0, 1], '6M': [0, 6], '1Y': [1, 0], '5Y': [5, 0] };   // chart periods: [years, months]
const FX_SOURCE_NOTE = 'Rates from the European Central Bank, updated weekdays around 16:00 CET.';

let fxSheetRange = '1Y';            // the chart period in the currency sheet
let fxSheetScenario = 'typical';    // the what-if picked in the currency sheet
let fxChartLayout = null;           // drawGraph's layout for the sheet chart, for touch-scrubbing

// --- Small formatters ---

// "$1.951 AUD": an exchange rate, 4 significant figures (so ¥ rates keep their digits too).
// A rate isn't anyone's money, so it shows with Hide balances on.
function formatFxRate(rate, code) {
    if (!(rate > 0) || !isFinite(rate)) return NO_AMOUNT;
    const settings = { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', minimumSignificantDigits: 4, maximumSignificantDigits: 4 };
    let text;
    try { text = new Intl.NumberFormat(moneyLocale(), settings).format(rate); }
    catch (e) { delete settings.currencyDisplay; text = new Intl.NumberFormat('en-US', settings).format(rate); }
    return text.includes(code) ? text : text + ' ' + code;
}

// "▲ +1.2%" (up) or "▼ −2.3%" (down): an arrow AND a sign, so it never depends on colour alone.
// The arrow is hidden from screen readers; the sign already says it.
function fxChangeHTML(pct) {
    const text = formatPercent(pct, { sign: 'always' });
    if (pct === null || !/[+−]/.test(text)) return '<span class="fx-num">' + text + '</span>';
    const up = pct > 0;
    return '<span class="fx-num ' + (up ? 'fx-up' : 'fx-down') + '"><span aria-hidden="true">' + (up ? '▲' : '▼') + '</span> ' + text + '</span>';
}

// "up 1.2%" / "down 2.3%" / "unchanged", for labels read out by screen readers.
function fxChangeWords(pct) {
    const text = formatPercent(Math.abs(pct));
    if (pct === null || !/[+−]/.test(formatPercent(pct, { sign: 'always' }))) return 'unchanged';
    return (pct > 0 ? 'up ' : 'down ') + text;
}

// "Jun 2016": a month and a full year, for the shock period. Dates come from saved data, so
// callers put the result through escapeHTML like any other text.
function formatMonthYear(iso) {
    return MONTH_NAMES[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
}

// "24 Dec 2025"
function formatDayMonthYear(iso) {
    return Number(iso.slice(8, 10)) + ' ' + MONTH_NAMES[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
}

// The sheets' last line: where the rates come from and how old they are.
function fxFooterHTML(status) {
    const last = fxSeries && fxSeries.dates.length ? fxSeries.dates[fxSeries.dates.length - 1] : null;
    return '<p class="fx-foot">' + FX_SOURCE_NOTE + (last ? ' Last update: ' + formatRateDate(last) + '.' : '') + ' Not financial advice.' +
        (status === 'saved' && fxSeries ? ' Couldn\'t refresh: showing the copy saved on ' + escapeHTML(formatDayMonthYear(fxSeries.fetchedOn)) + '.' : '') + '</p>';
}

// "TRY has fallen against AUD in most recent years." for a trend from fxScenarios (null: none).
function fxTrendText(code, display, trend) {
    if (!trend) return '';
    return escapeHTML(code) + ' has ' + (trend === 'fell' ? 'fallen' : 'risen') + ' against ' + escapeHTML(display) + ' in most recent years.';
}

// True when a trend works against you: a falling currency you hold, a rising one you owe.
function fxTrendAgainst(trend, native) {
    return (trend === 'fell' && native > 0) || (trend === 'rose' && native < 0);
}

// --- The card under the globe ---

// "32% of your money is outside AUD. In a typical year, rate moves could change your money and
// debts outside AUD by about ±$2,100 AUD." The total adds up each currency's typical-year move
// (fxScenarios, already whole units) on your net balance in it, valued at the same ECB rate as its
// sheet, as if they all moved the same way at once: an upper estimate, because currencies rarely
// all move together. The share comes from the globe's list (assets only); the total counts what
// you owe in other currencies too, and the sentence says so.
function renderExposure(holdings) {
    const card = document.getElementById('exposure-card'), result = document.getElementById('exposure-result');
    const note = document.getElementById('exposure-note');
    const display = activeCurrency, d = escapeHTML(display);
    const codes = fxHeldCodes(ACCOUNTS, display);
    card.hidden = !holdings.length && !codes.length;
    if (card.hidden) return;
    const share = holdings.filter(h => h.code !== display).reduce((sum, h) => sum + h.share, 0);
    const exposures = codes.map(code => fxExposure(ACCOUNTS, code, display));
    const owes = exposures.some(e => e.owed < 0);
    note.hidden = !codes.length || (!share && !owes);
    if (note.hidden) {
        result.innerText = 'All your money is in ' + display + ', so exchange rates can\'t change what it\'s worth in ' + display + '.';
        return;
    }
    ensureFxSeries();
    let total = 0, loading = false;
    const missing = [], trends = [];
    codes.forEach((code, i) => {
        const status = fxSeriesStatus(code, display);
        if (status === 'loading') { loading = true; return; }
        const points = status === 'ready' || status === 'saved' ? pairPoints(fxSeries, code, display) : [];
        const scenarios = points.length ? fxScenarios(points, fxValueAtLast(points, exposures[i].native)) : null;
        if (scenarios && scenarios.typical) total += scenarios.typical.change; else missing.push(code);
        if (scenarios && fxTrendAgainst(scenarios.trend, exposures[i].native)) trends.push(fxTrendText(code, display, scenarios.trend));
    });
    // A share is about your money, so Hide balances hides it too (at the source and on screen).
    const shareText = amountsHidden() ? HIDDEN_AMOUNT : formatPercent(share * 100, { decimals: 0 });
    const outside = share > 0
        ? '<strong class="fx-num amount">' + escapeHTML(shareText) + '</strong> of your money is outside ' + d + '. '
        : 'All your money is in ' + d + ', but you owe money in other currencies. ';
    const what = share > 0 && owes ? 'your money and debts outside ' + d : owes ? 'your debts outside ' + d : 'your money outside ' + d;
    let moves;
    if (loading) moves = 'Working out typical rate moves…';
    else if (missing.length === codes.length) moves = 'Rate history isn\'t available right now, so typical moves can\'t be worked out.';
    else {
        moves = 'In a typical year, rate moves could change ' + what + ' by about <span class="amount">±' + escapeHTML(formatAmount(total, display, true)) + '</span>.' +
            (missing.length ? ' Not counted: ' + escapeHTML(missing.join(', ')) + ' (no up-to-date rate history).' : '') +
            (trends.length ? ' ' + trends.join(' ') : '');
    }
    result.innerHTML = outside + moves;
}

// --- The "This week" pill ---

// Your currencies' 1-week change against the display currency, biggest move first.
function fxWeekMovers(display) {
    return rankMovers(fxHeldCodes(ACCOUNTS, display)
        .filter(code => fxSeriesHas(fxSeries, code, display))
        .map(code => ({ code: code, w1: rateChanges(pairPoints(fxSeries, code, display)).w1 })));
}

function renderFxHighlights() {
    const pill = document.getElementById('fx-highlights-btn');
    const display = activeCurrency;
    const codes = fxHeldCodes(ACCOUNTS, display);
    pill.hidden = !codes.length;
    if (!codes.length) return;
    const top = fxWeekMovers(display).filter(m => m.w1 !== null).slice(0, 2);
    pill.innerHTML = (top.length
        ? 'This week: ' + top.map(m => escapeHTML(m.code) + ' ' + fxChangeHTML(m.w1)).join(' · ')
        : 'This week\'s rate moves') + ' <span aria-hidden="true">›</span>';
    pill.setAttribute('aria-label', top.length
        ? 'This week against ' + display + ': ' + top.map(m => m.code + ' ' + fxChangeWords(m.w1)).join(', ') + '. Show rate moves'
        : 'Show this week\'s rate moves');
}

// --- The currency sheet ---

function openForexSheet(code) {
    const meta = CURRENCY_META[code];
    if (!meta) return;
    const display = activeCurrency;
    fxSheetScenario = 'typical';
    openModal(
        '<div id="fx-sheet" class="fx-sheet" data-code="' + escapeHTML(code) + '">' +
            '<div class="fx-head"><span class="fx-flag" aria-hidden="true">' + meta.flag + '</span><div>' +
                '<h3 id="modal-heading" class="sheet-title">' + escapeHTML(code + ' · ' + meta.name) + '</h3>' +
                '<div class="sheet-text">' + (code === display ? 'Your display currency' : 'Against your display currency, ' + escapeHTML(display)) + '</div>' +
            '</div></div>' +
            '<div id="fx-sheet-body" class="fx-sheet"></div>' +
            '<button onclick="closeModalAndReset()" class="interactive-btn sheet-btn">Done</button>' +
        '</div>');
    renderForexSheetBody();
    ensureFxSeries();
}

// Draws the sheet's content for its currency, in whatever state the rate history is in.
function renderForexSheetBody() {
    const sheet = document.getElementById('fx-sheet'), body = document.getElementById('fx-sheet-body');
    if (!sheet || !body) return;
    const code = sheet.dataset.code, display = activeCurrency;
    const status = code === display ? 'display' : fxSeriesStatus(code, display);
    body.innerHTML = forexSheetBodyHTML(code, display, status);
    body.setAttribute('aria-busy', String(status === 'loading'));
    if (status === 'ready' || status === 'saved') { drawFxChart(); initFxChart(); }
}

// "You hold £12,000.00 GBP and owe £500.00 GBP: ≈ $22,400 AUD in all, at the ECB rate of 24 Dec 2026."
// With the pair's `points`, the value is at its newest ECB price, the rate shown at the top of
// the sheet (fxValueAtLast); without them (still loading, no history) at the app's current rates.
// An overdrawn account counts as money you owe (fxExposure).
function fxBalanceHTML(code, display, exposure, points) {
    if (!exposure.held && !exposure.owed) return '<p class="fx-text">You don\'t have any ' + escapeHTML(code) + ' right now, so its rate doesn\'t change your money.</p>';
    const native = amount => '<span class="amount">' + escapeHTML(formatAmount(Math.abs(amount), code)) + '</span>';
    const parts = [];
    if (exposure.held) parts.push('hold ' + native(exposure.held));
    if (exposure.owed) parts.push('owe ' + native(exposure.owed));
    const last = points && points[points.length - 1];
    const value = last ? fxValueAtLast(points, exposure.native) : exposure.value;
    return '<p class="fx-text">You ' + parts.join(' and ') +
        (code === display ? '.' : ': ≈ <span class="amount">' + escapeHTML(formatAmount(value, display, true)) + '</span> in all, ' +
            (last ? 'at the ECB rate of ' + escapeHTML(formatDayMonthYear(last.date)) + '.' : 'at today\'s rate.')) + '</p>';
}

function forexSheetBodyHTML(code, display, status) {
    const exposure = fxExposure(ACCOUNTS, code, display);
    if (status === 'display') {
        return fxBalanceHTML(code, display, exposure) +
            '<p class="fx-text">' + escapeHTML(code) + ' is your display currency, so it can\'t move against itself: 1 ' + escapeHTML(code) + ' is always 1 ' + escapeHTML(code) + '.</p>' +
            '<p class="fx-how">To see it against another currency, change your display currency on Home.</p>';
    }
    if (status === 'loading') return '<p class="fx-text" role="status">Loading rate history…</p>' + fxBalanceHTML(code, display, exposure);
    if (status === 'none') {
        return '<p class="fx-text" role="status">Couldn\'t load the rate history. Check your connection and try again.</p>' +
            '<button onclick="retryForex()" class="interactive-btn sheet-btn">Try again</button>' + fxBalanceHTML(code, display, exposure);
    }
    if (status === 'uncovered') {
        return '<p class="fx-text">No rate history for ' + escapeHTML(code) + ' against ' + escapeHTML(display) + '. The European Central Bank doesn\'t publish a rate for it, so there\'s nothing to chart.</p>' +
            fxBalanceHTML(code, display, exposure) + fxFooterHTML(status);
    }
    if (status === 'stopped') {
        const stopped = fxStopped(fxSeries, code, display);
        return '<p class="fx-text">The European Central Bank hasn\'t published a rate for ' + escapeHTML(stopped.code) + ' since ' + escapeHTML(formatDayMonthYear(stopped.date)) +
            ', so there\'s no up-to-date rate to chart or work out what-ifs from.</p>' + fxBalanceHTML(code, display, exposure) + fxFooterHTML(status);
    }
    const points = pairPoints(fxSeries, code, display), last = points[points.length - 1];
    const changes = rateChanges(points), stats = yearStats(points);
    const c = escapeHTML(code), d = escapeHTML(display);
    const change = (label, pct) => '<span class="fx-change"><small>' + label + '</small> ' + fxChangeHTML(pct) + '</span>';
    const vsAverage = stats.vsAverage;
    const average = Math.abs(vsAverage) < 0.5 ? c + ' is close to its 1-year average against ' + d + '.'
        : c + ' is ' + formatPercent(Math.abs(vsAverage), { decimals: 0 }) + (vsAverage < 0 ? ' weaker' : ' stronger') + ' than its 1-year average against ' + d + '.';
    return '<div>' +
            '<div class="fx-big fx-num">1 ' + c + ' = ' + escapeHTML(formatFxRate(last.value, display)) + '</div>' +
            '<div id="fx-rate-sub" class="fx-sub fx-num" data-text="' + escapeHTML('1 ' + display + ' = ' + formatFxRate(1 / last.value, code)) + '">1 ' + d + ' = ' + escapeHTML(formatFxRate(1 / last.value, code)) + '</div>' +
        '</div>' +
        '<div class="fx-changes">' + change('1D', changes.d1) + change('1M', changes.m1) + change('1Y', changes.y1) + '</div>' +
        '<div class="fx-tf" role="group" aria-label="Chart period">' + Object.keys(FX_RANGES).map(id =>
            '<button class="interactive-btn" data-id="' + id + '" aria-pressed="' + (id === fxSheetRange) + '" onclick="setFxRange(this.dataset.id)">' + id + '</button>').join('') + '</div>' +
        '<div class="graph-wrap" data-sheet-nodrag="true">' +
            '<svg id="fx-svg" viewBox="0 0 320 120" preserveAspectRatio="none" aria-hidden="true">' +
                '<defs><linearGradient id="grad-fx" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="currentColor" stop-opacity="0.25"/><stop offset="100%" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>' +
                '<path id="fx-area" d="" fill="url(#grad-fx)"/>' +
                '<path id="fx-line" d="" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>' +
                '<line id="fx-guide" x1="0" y1="0" x2="0" y2="120" style="stroke: var(--c-faint);" stroke-width="1" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" opacity="0"/>' +
                '<circle id="fx-dot" cx="0" cy="0" r="4" fill="currentColor" style="stroke: var(--c-bg);" stroke-width="2" opacity="0"/>' +
            '</svg>' +
        '</div>' +
        '<div id="fx-empty" class="fx-how" style="display: none;">Not enough history for this period.</div>' +
        '<div id="fx-labels" class="fx-labels"></div>' +
        '<p id="fx-chart-summary" class="visually-hidden"></p>' +
        '<p class="fx-how">Touch and drag the chart to see a day.</p>' +
        '<div class="stat-grid">' +
            '<div class="stat-tile"><span class="stat-tile-label">1-year high</span><span class="stat-tile-value">' + escapeHTML(formatFxRate(stats.high.value, display)) + '</span><span class="stat-tile-sub">' + escapeHTML(formatGraphDate(stats.high.t, true)) + '</span></div>' +
            '<div class="stat-tile"><span class="stat-tile-label">1-year low</span><span class="stat-tile-value">' + escapeHTML(formatFxRate(stats.low.value, display)) + '</span><span class="stat-tile-sub">' + escapeHTML(formatGraphDate(stats.low.t, true)) + '</span></div>' +
        '</div>' +
        '<p class="fx-text">' + average + '</p>' +
        '<div class="fx-sheet">' +
            '<div class="section-label" style="margin-bottom: 0;">What it means for you</div>' +
            fxBalanceHTML(code, display, exposure, points) +
            (exposure.held || exposure.owed ? fxYouHTML(code, display, points, exposure) : '') +
        '</div>' +
        fxFooterHTML(status);
}

// "At the rate on 24 Dec 2025, today's GBP would be worth $2,000 less." What the past year's rate
// moves did to today's balance, said as the balance at the old rate, so it doesn't read as a
// gain or loss. For money owed it's the debt that would be smaller or bigger.
function fxEffectHTML(code, display, effect, native) {
    const c = escapeHTML(code), on = 'At the rate on ' + escapeHTML(formatDayMonthYear(effect.since)) + ', today\'s ' + c;
    const money = '<span class="amount">' + escapeHTML(formatAmount(Math.abs(effect.change), display, true)) + '</span>';
    const text = !effect.change ? on + ' would be worth about the same.'
        : native < 0 ? on + ' debt would be ' + money + (effect.change < 0 ? ' smaller.' : ' bigger.')
        : on + ' would be worth ' + money + (effect.change > 0 ? ' less.' : ' more.');
    return '<p class="fx-text">' + text + ' That\'s only what the rate did, not money made or lost.</p>';
}

// The rate-effect line, the three what-if chips, the picked one in words, and how it's worked out.
// Everything here values your balance at the pair's newest ECB price (fxValueAtLast), the rate at
// the top of the sheet, so the numbers agree with each other and with the card under the globe.
function fxYouHTML(code, display, points, exposure) {
    const c = escapeHTML(code), d = escapeHTML(display), last = points[points.length - 1];
    const effect = rateEffect(points, exposure.native, shiftDate(last.date, 0, 0, -1));
    const scenarios = fxScenarios(points, fxValueAtLast(points, exposure.native));
    const chip = (id, label, text) => '<button class="interactive-btn fx-chip" data-id="' + id + '" aria-pressed="' + (id === fxSheetScenario) + '" onclick="setFxScenario(this.dataset.id)">' +
        '<span>' + label + '</span><strong class="amount">' + escapeHTML(text) + '</strong></button>';
    const whole = amount => formatCurrency(amount, display, { whole: true, sign: 'always' });
    const chips = [];
    if (scenarios.typical) chips.push(chip('typical', 'Typical year', '±' + formatCurrency(scenarios.typical.change, display, { whole: true })));
    if (scenarios.bad) chips.push(chip('bad', 'Bad year', whole(scenarios.bad.change)));
    if (scenarios.shock) chips.push(chip('shock', 'Shock', whole(scenarios.shock.change)));
    const against = exposure.native < 0 ? 'rise' : 'fall';
    const since = FX_SERIES_START.slice(0, 4), on = escapeHTML(formatDayMonthYear(last.date));
    const how = scenarios.method === 'history'
        ? 'How we work this out: we take every 12-month stretch of ' + c + ' against ' + d + ' in the last ' + FX_HISTORY_YEARS + ' years. Typical year is the middle-sized move, up or down (half were bigger, half smaller). ' +
            'Bad year is a ' + against + ' that only 1 in ' + Math.round(1 / FX_BAD_SHARE) + ' of them beat. Shock is the worst 12 months for you in the rate history since ' + since + '. '
        : 'How we work this out: ' + c + ' has under ' + FX_HISTORY_MIN_YEARS + ' years of rate history against ' + d + ', so Typical year is one standard deviation of its daily moves over that time, scaled to a year, as a ' + against + '. ' +
            'Bad year is twice that. Shock is the worst 12 months for you in the rate history since ' + since + '. ';
    const trend = scenarios.trend ? '<p class="fx-text">' + fxTrendText(code, display, scenarios.trend) +
        ' So its typical year has been a ' + (scenarios.trend === 'fell' ? 'fall' : 'rise') + ', not a move either way.</p>' : '';
    return (effect ? fxEffectHTML(code, display, effect, exposure.native) : '') + trend +
        (chips.length ? '<div class="fx-chips" role="group" aria-label="What if">' + chips.join('') + '</div>' +
            '<p id="fx-scenario-text" class="fx-text" aria-live="polite">' + fxScenarioText(code, display, scenarios) + '</p>' +
            '<p class="fx-how">' + how + 'All on today\'s balance at the ECB rate of ' + on + '; none of it is a forecast.</p>'
            : '<p class="fx-how">Not enough rate history yet to say what a typical year looks like.</p>');
}

// The picked scenario in words (all three are always worked out; the chips choose which is told).
function fxScenarioText(code, display, scenarios) {
    const c = escapeHTML(code), d = escapeHTML(display);
    const money = (amount, sign) => '<span class="amount">' + escapeHTML(formatAmount(amount, display, true, undefined, sign)) + '</span>';
    const pct = value => formatPercent(Math.abs(value));
    const s = scenarios[fxSheetScenario] || scenarios.typical;
    const history = scenarios.method === 'history', years = FX_HISTORY_YEARS;
    if (!s) return '';
    if (s === scenarios.typical) return 'In a typical year ' + c + ' moves about ' + pct(s.pct) + ' against ' + d + ', up or down' +
        (history ? ' (the middle-sized of its 12-month moves over the last ' + years + ' years)' : '') + '. On today\'s balance that\'s about ±' + money(s.change) + '.';
    if (s === scenarios.bad && history && !s.pct) return 'Over the last ' + years + ' years, at least 9 in 10 of ' + c + '\'s 12-month moves against ' + d +
        ' went your way, so a bad year by that measure is about no change. Shock shows its worst 12 months for you.';
    if (s === scenarios.bad) return 'In a bad year ' + (history ? '(worse for you than 9 in 10 of its 12-month moves over the last ' + years + ' years) ' : '(twice the typical move) ') +
        c + ' could ' + (s.pct < 0 ? 'fall ' : 'rise ') + pct(s.pct) + ' against ' + d + '. On today\'s balance that\'s ' + money(s.change, 'always') + '.';
    return 'The worst 12 months for you since ' + FX_SERIES_START.slice(0, 4) + ': ' + c + (s.pct < 0 ? ' fell ' : ' rose ') + pct(s.pct) + ' against ' + d +
        ' (' + escapeHTML(formatMonthYear(s.from) + ' – ' + formatMonthYear(s.to)) + '). The same move on today\'s balance: ' + money(s.change, 'always') + '.';
}

function setFxScenario(id) {
    fxSheetScenario = id;
    const sheet = document.getElementById('fx-sheet');
    if (!sheet) return;
    const code = sheet.dataset.code, display = activeCurrency;
    document.querySelectorAll('.fx-chip').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
    const text = document.getElementById('fx-scenario-text');
    const points = pairPoints(fxSeries, code, display);
    if (text) text.innerHTML = fxScenarioText(code, display, fxScenarios(points, fxValueAtLast(points, fxExposure(ACCOUNTS, code, display).native)));
}

function setFxRange(id) {
    if (!FX_RANGES[id]) return;
    fxSheetRange = id;
    document.querySelectorAll('.fx-tf button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
    drawFxChart();
}

function retryForex() {
    ensureFxSeries(true);
    renderForexSheetBody();
    renderRateMovesBody();
}

// --- The sheet's chart: same drawing as the other graphs (graph.js), touch-and-drag to read a day ---

// The pair's prices over the picked period, as graph points.
function fxChartPoints(points, range) {
    const last = points[points.length - 1];
    if (!last) return [];
    const [years, months] = FX_RANGES[range] || FX_RANGES['1Y'];
    const start = shiftDate(last.date, 0, -months, -years);
    return points.filter(p => p.date >= start).map(p => ({ t: p.t, date: p.date, value: p.value, lfl: p.value }));
}

function drawFxChart() {
    const sheet = document.getElementById('fx-sheet');
    if (!sheet || !document.getElementById('fx-svg')) return;
    const code = sheet.dataset.code, display = activeCurrency;
    const points = fxChartPoints(pairPoints(fxSeries, code, display), fxSheetRange);
    fxChartLayout = drawGraph(points, { line: 'fx-line', area: 'fx-area', svg: 'fx-svg', labels: 'fx-labels', empty: 'fx-empty' }, { w: 320, h: 120 });
    const summary = document.getElementById('fx-chart-summary');
    if (!summary || points.length < 2) { if (summary) summary.innerText = ''; return; }
    let high = points[0], low = points[0];
    points.forEach(p => { if (p.value > high.value) high = p; if (p.value < low.value) low = p; });
    const first = points[0], last = points[points.length - 1];
    summary.innerText = 'Chart, ' + fxSheetRange + ': 1 ' + code + ' went from ' + formatFxRate(first.value, display) + ' on ' + formatGraphDate(first.t, true) +
        ' to ' + formatFxRate(last.value, display) + ' on ' + formatGraphDate(last.t, true) + ', ' + fxChangeWords(rateChange(first.value, last.value)) +
        '. Highest ' + formatFxRate(high.value, display) + ' on ' + formatGraphDate(high.t, true) + ', lowest ' + formatFxRate(low.value, display) + ' on ' + formatGraphDate(low.t, true) + '.';
}

// Under the finger (or the mouse): a guide line, a dot, and that day's rate in place of the
// "1 AUD = …" line. Let go (or leave) and it goes back.
function showFxPoint(clientX) {
    const svg = document.getElementById('fx-svg'), sub = document.getElementById('fx-rate-sub'), sheet = document.getElementById('fx-sheet');
    if (!svg || !sub || !sheet || !fxChartLayout || fxChartLayout.points.length < 2) return;
    const rect = svg.getBoundingClientRect();
    const xPos = Math.max(0, Math.min(fxChartLayout.W, (clientX - rect.left) / rect.width * fxChartLayout.W));
    const p = fxChartLayout.points[nearestPointIndex(fxChartLayout.points, fxChartLayout, xPos)];
    const x = fxChartLayout.xOf(p), y = fxChartLayout.yOf(p);
    const guide = document.getElementById('fx-guide'), dot = document.getElementById('fx-dot');
    guide.setAttribute('x1', x); guide.setAttribute('x2', x); guide.setAttribute('opacity', '1');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1');
    sub.innerText = formatGraphDate(p.t, true) + ' ' + p.date.slice(0, 4) + ': 1 ' + sheet.dataset.code + ' = ' + formatFxRate(p.value, activeCurrency);
}

function hideFxPoint() {
    const sub = document.getElementById('fx-rate-sub');
    ['fx-guide', 'fx-dot'].forEach(id => { const el = document.getElementById(id); if (el) el.setAttribute('opacity', '0'); });
    if (sub) sub.innerText = sub.dataset.text;
}

// The sheet doesn't start a drag-to-close from the chart (data-sheet-nodrag, ui.js), and the
// chart has touch-action: none (styles.css), so a finger on it only reads the chart.
function initFxChart() {
    const svg = document.getElementById('fx-svg');
    if (!svg || !svg.addEventListener) return;
    let down = false;
    svg.addEventListener('pointerdown', e => {
        down = true;
        if (svg.setPointerCapture && e.pointerId != null) svg.setPointerCapture(e.pointerId);
        showFxPoint(e.clientX);
        e.preventDefault();
    });
    svg.addEventListener('pointermove', e => { if (down || e.pointerType === 'mouse') showFxPoint(e.clientX); });
    svg.addEventListener('pointerup', e => { down = false; if (e.pointerType !== 'mouse') hideFxPoint(); });
    svg.addEventListener('pointercancel', () => { down = false; hideFxPoint(); });
    svg.addEventListener('pointerleave', () => { down = false; hideFxPoint(); });
}

// --- The "Rate moves" sheet (from the pill) ---

function openRateMoves() {
    openModal(
        '<div id="fx-moves" class="fx-sheet">' +
            '<div><h3 id="modal-heading" class="sheet-title">Rate moves</h3>' +
            '<p class="sheet-text">Your currencies against ' + escapeHTML(activeCurrency) + ' over the past week. Tap one for more.</p></div>' +
            '<div id="fx-moves-body" class="fx-sheet"></div>' +
            '<button onclick="closeModalAndReset()" class="interactive-btn sheet-btn">Done</button>' +
        '</div>');
    renderRateMovesBody();
    ensureFxSeries();
}

function renderRateMovesBody() {
    const body = document.getElementById('fx-moves-body');
    if (!body) return;
    const display = activeCurrency;
    const codes = fxHeldCodes(ACCOUNTS, display);
    const statuses = codes.map(code => fxSeriesStatus(code, display));
    const loading = statuses.includes('loading'), none = statuses.includes('none');
    body.setAttribute('aria-busy', String(loading));
    body.innerHTML = rateMovesHTML(display, codes) +
        (loading ? '<p class="fx-text" role="status">Loading rate history…</p>' : '') +
        (none ? '<p class="fx-text" role="status">Couldn\'t load the rate history. Check your connection and try again.</p><button onclick="retryForex()" class="interactive-btn sheet-btn">Try again</button>' : '') +
        fxFooterHTML(statuses.includes('saved') ? 'saved' : 'ready');
}

// One row per currency you hold: its week, what that week did to your balance in it, and the
// notable days (new 1-year high/low this week, biggest daily move in the past month).
function rateMovesHTML(display, codes) {
    const movers = fxWeekMovers(display);
    const ranked = movers.map(m => m.code).concat(codes.filter(code => !movers.some(m => m.code === code)));
    return ranked.map(code => {
        const meta = CURRENCY_META[code], has = fxSeriesHas(fxSeries, code, display);
        const points = has ? pairPoints(fxSeries, code, display) : [];
        const last = points[points.length - 1];
        const w1 = last ? rateChanges(points).w1 : null;
        const effect = last ? rateEffect(points, fxExposure(ACCOUNTS, code, display).native, shiftDate(last.date, -7)) : null;
        const events = last ? recentEvents(points) : {};
        const notes = [];
        if (events.high) notes.push('New 1-year high on ' + formatGraphDate(Date.parse(events.high + 'T00:00:00Z'), true));
        if (events.low) notes.push('New 1-year low on ' + formatGraphDate(Date.parse(events.low + 'T00:00:00Z'), true));
        if (events.bigDay) notes.push('Biggest day in the past month: ' + fxChangeHTML(events.bigDay.pct) + ' on ' + formatGraphDate(Date.parse(events.bigDay.date + 'T00:00:00Z'), true));
        const status = last ? null : fxSeriesStatus(code, display), stopped = status === 'stopped' ? fxStopped(fxSeries, code, display) : null;
        if (status === 'uncovered') notes.push('No rate history for ' + escapeHTML(code));
        if (stopped) notes.push('No rate since ' + escapeHTML(formatDayMonthYear(stopped.date)));
        return '<button class="globe-row fx-move-row" data-code="' + escapeHTML(code) + '" aria-haspopup="dialog" onclick="openForexSheet(this.dataset.code)">' +
            '<span class="globe-flag" aria-hidden="true">' + meta.flag + '</span>' +
            '<span class="globe-place">' + escapeHTML(code + ' · ' + meta.name) + notes.map(n => '<small>' + n + '</small>').join('') + '</span>' +
            '<span class="fx-move-value">' + (w1 === null ? '<span class="fx-num">—</span>' : fxChangeHTML(w1)) +
                (effect ? '<small><span class="amount">' + escapeHTML(formatAmount(effect.change, display, true, undefined, 'always')) + '</span> on today\'s balance</small>' : '') + '</span>' +
        '</button>';
    }).join('');
}

// The rate history arrived (or failed): redraw the Globe tab and any open rate sheet.
function onFxSeriesUpdate() {
    refreshActiveTab();
    renderForexSheetBody();
    renderRateMovesBody();
}
