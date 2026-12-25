// performance.js — Performance screen: stats, contributions, graph scrubbing and hover.

// --- Performance detail screen ---

// Statistics for a set of graph points, all computed from the data itself, in MONEY, not %
// (13 Dec). Net worth moves mostly because money is paid in and spent, not because it "performs":
// a pay-in onto a near-empty account showed as +2112 %, and the % stats said nothing useful.
//  - step changes are the $ move between each consecutive pair of snapshots
//  - the typical swing is the standard deviation of those $ moves
//  - drawdown is the largest $ fall from a high point at any point in the window
function computeStepStats(points) {
    if (points.length < 2) return null;
    const steps = [];
    for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1], cur = points[i];
        const amount = cur.value - prev.value;
        if (!isFinite(amount)) continue;
        steps.push({ t: cur.t, amount: amount });
    }
    if (!steps.length) return null;

    const best = steps.reduce((a, b) => (b.amount > a.amount ? b : a));
    const worst = steps.reduce((a, b) => (b.amount < a.amount ? b : a));
    const up = steps.filter(s => s.amount > 0).length;
    const down = steps.filter(s => s.amount < 0).length;

    const mean = steps.reduce((s, x) => s + x.amount, 0) / steps.length;
    const variance = steps.reduce((s, x) => s + (x.amount - mean) ** 2, 0) / steps.length;
    const swing = Math.sqrt(variance);

    return { best, worst, up, down, flat: steps.length - up - down, swing };
}

// Largest fall in money from a high point within the window, with the dates it ran between.
function computeDrawdown(points) {
    if (points.length < 2) return null;
    let peak = points[0], worst = null;
    for (const p of points) {
        if (p.value > peak.value) peak = p;
        const fall = p.value - peak.value;
        if (!worst || fall < worst.amount) worst = { amount: fall, peak, trough: p };
    }
    return worst && worst.amount < 0 ? worst : null;
}

// The average change per month over the window, using the ACTUAL elapsed time between the first
// and last point (records are not evenly spaced). It replaced a yearly growth %, which compounded
// pay-ins and spending as if they were returns (−99.8 % a year on a real cash account).
function computeMonthlyChange(points) {
    if (points.length < 2) return null;
    const first = points[0], last = points[points.length - 1];
    const days = (last.t - first.t) / 864e5;
    if (days < 1) return null;
    return (last.value - first.value) / (days / (365.25 / 12));
}

// Each account's $ change over the window, valued in `code` at each end's own rates.
function computeContributions(label, code) {
    const { records } = getRecordsInWindow(label);
    if (records.length < 2) return [];
    const first = records[0], last = records[records.length - 1];
    return ACCOUNTS.map(account => {
        const startValue = getAccountRecordValue(first, account, code);
        const endValue = getAccountRecordValue(last, account, code);
        if (startValue === null || endValue === null) return null;
        return {
            account, startValue, endValue,
            delta: endValue - startValue,
            pct: percentChange(startValue, endValue)
        };
    }).filter(Boolean).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

function renderPerfTimeframes() {
    const el = document.getElementById('perf-timeframes');
    if (!el) return;
    el.innerHTML = PERF_TIMEFRAMES.map(pair => {
        const active = pair[1] === activeTimeframe;
        return '<button class="interactive-btn perf-timeframe-btn" data-id="' + escapeHTML(pair[1]) + '" aria-pressed="' + active + '" onclick="setTimeframe(this.dataset.id)" style="' +
            'border: 1px solid ' + (active ? '#00FF85' : '#27272A') + '; background: ' + (active ? '#27272A' : '#18181B') + '; ' +
            'color: ' + (active ? '#00FF85' : '#fff') + '; font-weight: ' + (active ? '700' : '600') + ';">' + pair[0] + '</button>';
    }).join('');
}

// Summary card: shows the window's start/end by default, or a scrubbed point mid-drag.
function renderPerfSummary(points, clipped) {
    const asOf = document.getElementById('perf-asof');
    const total = document.getElementById('perf-total');
    const change = document.getElementById('perf-change');
    if (points.length < 2) {
        asOf.innerText = '';
        total.innerText = points.length ? formatCurrency(points[0].value, activeCurrency) : '—';
        change.innerText = 'Not enough history in this window yet';
        change.style.color = '#8A8A93';
        return;
    }
    // The total shows everything; the change is like-for-like (lfl).
    const first = points[0], last = points[points.length - 1];
    const up = last.lfl >= first.lfl;
    asOf.innerText = graphTitle(activeTimeframe, activeTimeframe, clipped, points).replace(activeTimeframe + ' (', '').replace(')', '') || ('As of ' + formatGraphDate(last.t, true));
    asOf.innerText = 'As of ' + formatGraphDate(last.t, true) + (clipped ? ' · since ' + formatGraphDate(first.t, false) : '');
    total.innerText = formatCurrency(last.value, activeCurrency);
    change.style.color = up ? '#00FF85' : '#FF4D6D';
    const pct = percentChange(first.lfl, last.lfl);
    const amount = formatAmount(last.lfl - first.lfl, activeCurrency, false, undefined, 'always');
    // No % when the window starts at 0 (nothing to measure against); the amount is still right.
    change.innerText = (pct === null ? amount : (up ? '↑ ' : '↓ ') + formatPercent(pct, { sign: 'always' }) + ' (' + amount + ')') + ' over ' + activeTimeframe.toLowerCase();
}

// While dragging: show the value/date under the finger instead of the window summary.
function renderPerfScrub(points, idx) {
    const p = points[idx];
    const first = points[0];
    const up = p.lfl >= first.lfl;
    document.getElementById('perf-asof').innerText = formatGraphDate(p.t, true);
    document.getElementById('perf-total').innerText = formatCurrency(p.value, activeCurrency);
    const change = document.getElementById('perf-change');
    change.style.color = up ? '#00FF85' : '#FF4D6D';
    const pct = percentChange(first.lfl, p.lfl);
    change.innerText = pct === null
        ? formatCurrency(p.lfl - first.lfl, activeCurrency, { sign: 'always' }) + ' since ' + formatGraphDate(first.t, false)
        : (up ? '↑ ' : '↓ ') + formatPercent(pct, { sign: 'always' }) + ' since ' + formatGraphDate(first.t, false);
}

function renderPerfStats(points) {
    // Stats use the like-for-like totals, so a newly linked bank isn't counted as a gain.
    const base = points.map(p => ({ t: p.t, value: p.lfl }));
    const steps = computeStepStats(base);
    const drawdown = computeDrawdown(base);
    const monthly = computeMonthlyChange(base);

    const bestV = document.getElementById('perf-best-value'), bestS = document.getElementById('perf-best-sub');
    const worstV = document.getElementById('perf-worst-value'), worstS = document.getElementById('perf-worst-sub');
    const volV = document.getElementById('perf-vol-value');
    const udV = document.getElementById('perf-updown-value'), udS = document.getElementById('perf-updown-sub');
    const annV = document.getElementById('perf-annualized-value');

    if (!steps) {
        [bestV, worstV, volV, udV, annV].forEach(el => el.innerText = '—');
        [bestS, worstS, udS].forEach(el => el.innerText = 'Not enough snapshots yet');
        document.getElementById('perf-drawdown-value').innerText = '—';
        document.getElementById('perf-drawdown-sub').innerText = '';
        return;
    }

    bestV.innerText = formatCurrency(steps.best.amount, activeCurrency, { sign: 'always' });
    bestS.innerText = formatGraphDate(steps.best.t, true);
    worstV.innerText = formatCurrency(steps.worst.amount, activeCurrency, { sign: 'always' });
    worstS.innerText = formatGraphDate(steps.worst.t, true);
    volV.innerText = '±' + formatCurrency(steps.swing, activeCurrency);
    udV.innerText = steps.up + ' / ' + steps.down;
    udS.innerText = steps.flat ? steps.flat + ' unchanged' : 'across ' + (steps.up + steps.down + steps.flat) + ' snapshots';

    const ddV = document.getElementById('perf-drawdown-value'), ddS = document.getElementById('perf-drawdown-sub');
    if (drawdown) {
        ddV.innerText = formatCurrency(drawdown.amount, activeCurrency, { sign: 'always' });
        ddV.style.color = '#FF4D6D';
        ddS.innerText = formatGraphDate(drawdown.peak.t, true) + ' → ' + formatGraphDate(drawdown.trough.t, true);
    } else {
        ddV.innerText = formatCurrency(0, activeCurrency);
        ddV.style.color = '';
        ddS.innerText = 'No decline in this window';
    }

    annV.innerText = monthly === null ? '—' : formatCurrency(monthly, activeCurrency, { sign: 'always' });
    annV.style.color = monthly === null ? '' : (monthly >= 0 ? '#00FF85' : '#FF4D6D');
}

function perfMoverRowHTML(m) {
    const up = m.delta >= 0;
    return '<div class="settings-row" style="cursor: pointer;" role="button" tabindex="0" data-id="' + escapeHTML(m.account.id) + '" onclick="closePerformance(); openAccount(this.dataset.id)">' +
        '<span class="row-label">' +
            bankIconHTML(m.account, 28) +
            escapeHTML(m.account.name) +
        '</span>' +
        '<span style="text-align: right;">' +
            '<div class="amount" style="color: ' + (up ? '#00FF85' : '#FF4D6D') + ';">' + formatCurrency(m.delta, activeCurrency, { sign: 'always' }) + '</div>' +
            '<div class="row-value">' + formatPercent(m.pct, { sign: 'always' }) + '</div>' +
        '</span>' +
    '</div>';
}

function renderPerfContrib() {
    const contributions = computeContributions(activeTimeframe, activeCurrency);
    const el = document.getElementById('perf-contrib');
    el.innerHTML = contributions.length
        ? contributions.map(perfMoverRowHTML).join('')
        : '<div class="settings-row" style="cursor: default;"><span class="row-label" style="color: #8A8A93;">Not enough history in this window yet</span></div>';
}

function renderPerformanceScreen() {
    const { points, clipped } = getHistorySeries(activeCurrency, activeTimeframe);
    renderPerfTimeframes();
    renderPerfSummary(points, clipped);
    perfLayout = drawGraph(points, { line: 'perf-graph-line', area: 'perf-graph-area', svg: 'perf-graph-svg', labels: 'perf-graph-labels', empty: 'perf-graph-empty', pct: null }, { w: 320, h: 150 });
    drawAddedMarkers('perf-graph-markers', perfLayout, getAddedMarkers(ACCOUNTS));
    hidePerfScrub();
    renderPerfStats(points);
    renderPerfContrib();
}

function openPerformance() {
    performanceOpen = true;
    renderPerformanceScreen();
    document.getElementById('perf-screen').classList.add('open');
    document.getElementById('perf-content').scrollTop = 0;
}

function closePerformance() {
    performanceOpen = false;
    document.getElementById('perf-screen').classList.remove('open');
}

// Finds the plotted point nearest a horizontal position (0..W) within a graph's layout.
function nearestPointIndex(points, layout, xPos) {
    if (!points.length) return -1;
    const targetT = layout.t0 + (xPos / layout.W) * (layout.t1 - layout.t0);
    let best = 0, bestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
        const dist = Math.abs(points[i].t - targetT);
        if (dist < bestDist) { bestDist = dist; best = i; }
    }
    return best;
}

function showPerfScrub(clientX) {
    if (!perfLayout || perfLayout.points.length < 2) return;
    const svg = document.getElementById('perf-graph-svg');
    const rect = svg.getBoundingClientRect();
    const xPos = Math.max(0, Math.min(perfLayout.W, (clientX - rect.left) / rect.width * perfLayout.W));
    const idx = nearestPointIndex(perfLayout.points, perfLayout, xPos);
    const p = perfLayout.points[idx];

    const guide = document.getElementById('perf-guide'), dot = document.getElementById('perf-dot');
    const x = perfLayout.xOf(p), y = perfLayout.yOf(p);
    guide.setAttribute('x1', x); guide.setAttribute('x2', x); guide.setAttribute('opacity', '1');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1');

    renderPerfScrub(perfLayout.points, idx);
}

function hidePerfScrub() {
    const guide = document.getElementById('perf-guide'), dot = document.getElementById('perf-dot');
    if (guide) guide.setAttribute('opacity', '0');
    if (dot) dot.setAttribute('opacity', '0');
    perfScrubActive = false;
    const { points, clipped } = getHistorySeries(activeCurrency, activeTimeframe);
    renderPerfSummary(points, clipped);
}

// --- Mouse hover: crosshair + tooltip (desktop). Separate from the touch-drag
// scrub above so a mouse doesn't need to be held down to inspect the graph. ---

// Positions the tooltip in the graph card's own coordinate space, and keeps
// it from spilling past the card's left/right edge.
function positionPerfTooltip(x, y) {
    const svg = document.getElementById('perf-graph-svg');
    const card = svg.closest('.card');          // the tooltip's box (the SVG sits in a .graph-wrap inside it)
    const svgRect = svg.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const tooltip = document.getElementById('perf-tooltip');

    let px = (x / perfLayout.W) * svgRect.width + (svgRect.left - cardRect.left);
    const py = (y / perfLayout.H) * svgRect.height + (svgRect.top - cardRect.top);
    const half = tooltip.offsetWidth / 2 || 40;
    px = Math.max(half + 4, Math.min(cardRect.width - half - 4, px));

    tooltip.style.left = px + 'px';
    tooltip.style.top = py + 'px';
}

function showPerfHover(clientX) {
    if (!perfLayout || perfLayout.points.length < 2) return;
    const svg = document.getElementById('perf-graph-svg');
    const rect = svg.getBoundingClientRect();
    const xPos = Math.max(0, Math.min(perfLayout.W, (clientX - rect.left) / rect.width * perfLayout.W));
    const idx = nearestPointIndex(perfLayout.points, perfLayout, xPos);
    const p = perfLayout.points[idx];
    const x = perfLayout.xOf(p), y = perfLayout.yOf(p);

    const guideX = document.getElementById('perf-guide');
    guideX.setAttribute('x1', x); guideX.setAttribute('x2', x); guideX.setAttribute('opacity', '1');
    const guideY = document.getElementById('perf-guide-y');
    guideY.setAttribute('y1', y); guideY.setAttribute('y2', y); guideY.setAttribute('opacity', '1');
    const dot = document.getElementById('perf-dot');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1');

    document.getElementById('perf-tooltip-date').innerText = formatGraphDate(p.t, true);
    document.getElementById('perf-tooltip-value').innerText = formatCurrency(p.value, activeCurrency);
    document.getElementById('perf-tooltip').style.opacity = '1';
    positionPerfTooltip(x, y);

    renderPerfScrub(perfLayout.points, idx);   // keeps the summary card in sync too
}

function hidePerfHover() {
    document.getElementById('perf-guide').setAttribute('opacity', '0');
    document.getElementById('perf-guide-y').setAttribute('opacity', '0');
    document.getElementById('perf-dot').setAttribute('opacity', '0');
    document.getElementById('perf-tooltip').style.opacity = '0';
    const { points, clipped } = getHistorySeries(activeCurrency, activeTimeframe);
    renderPerfSummary(points, clipped);
}

function initPerfHover() {
    const svg = document.getElementById('perf-graph-svg');
    svg.addEventListener('mouseenter', e => showPerfHover(e.clientX));
    svg.addEventListener('mousemove', e => showPerfHover(e.clientX));
    svg.addEventListener('mouseleave', hidePerfHover);
}

// Touch/drag to inspect any point on the performance graph.
function initPerfScrub() {
    const svg = document.getElementById('perf-graph-svg');
    const clientXOf = e => (e.touches && e.touches.length ? e.touches[0].clientX : e.clientX);
    svg.addEventListener('pointerdown', e => { perfScrubActive = true; showPerfScrub(clientXOf(e)); if (svg.setPointerCapture && e.pointerId != null) svg.setPointerCapture(e.pointerId); e.preventDefault(); });
    svg.addEventListener('pointermove', e => { if (perfScrubActive) { showPerfScrub(clientXOf(e)); e.preventDefault(); } });
    svg.addEventListener('pointerup', hidePerfScrub);
    svg.addEventListener('pointercancel', hidePerfScrub);
    svg.addEventListener('pointerleave', () => { if (perfScrubActive) hidePerfScrub(); });
}
