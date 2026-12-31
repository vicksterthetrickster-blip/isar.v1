// graph.js — draws the line graphs and their labels.

function formatGraphDate(t, withDay) {
    const d = new Date(t);
    return withDay
        ? d.getUTCDate() + ' ' + MONTH_NAMES[d.getUTCMonth()]
        : MONTH_NAMES[d.getUTCMonth()] + " '" + String(d.getUTCFullYear()).slice(2);
}

// Draws a series into the SVG/label elements named in `ids`, sized WxH (default 320x70).
// Used by the net worth graph, each account's detail graph, and the performance graph.
// Returns the layout it drew with (t0, t1, xOf, yOf) so a caller can add its own overlays,
// such as the performance screen's touch-scrub guide line and dot.
function drawGraph(points, ids, size) {
    const line = document.getElementById(ids.line);
    const area = document.getElementById(ids.area);
    const svg = document.getElementById(ids.svg);
    const labels = document.getElementById(ids.labels);
    const empty = document.getElementById(ids.empty);
    const pctEl = document.getElementById(ids.pct);
    const W = (size && size.w) || 320, H = (size && size.h) || 70;
    const TOP = H * 0.08, BOTTOM = H - H * 0.14;

    const t0 = points.length ? points[0].t : 0;
    const t1 = points.length ? points[points.length - 1].t : 0;
    if (points.length < 2 || t1 === t0) {
        line.setAttribute('d', '');
        area.setAttribute('d', '');
        labels.innerHTML = '';
        empty.style.display = 'block';
        if (pctEl) pctEl.innerText = '—';
        return { points: [], t0, t1, W, H, TOP, BOTTOM, xOf: () => W / 2, yOf: () => H / 2 };
    }
    empty.style.display = 'none';

    const values = points.map(p => p.value);
    const min = Math.min(...values), max = Math.max(...values);
    const xOf = p => ((p.t - t0) / (t1 - t0)) * W;                       // spaced by real date
    const yOf = p => max === min ? (TOP + BOTTOM) / 2 : BOTTOM - ((p.value - min) / (max - min)) * (BOTTOM - TOP);

    const path = 'M ' + points.map(p => xOf(p).toFixed(1) + ' ' + yOf(p).toFixed(1)).join(' L ');
    line.setAttribute('d', path);
    area.setAttribute('d', path + ' L ' + W + ' ' + H + ' L 0 ' + H + ' Z');

    // Change over the visible window, in the selected currency. Uses the like-for-like
    // totals (lfl) so an account added mid-window doesn't count as growth.
    const first = points[0].lfl, last = points[points.length - 1].lfl;
    const up = last >= first;
    const color = up ? '#00FF85' : '#FF4D6D';
    svg.style.color = color;
    if (pctEl) {
        pctEl.parentElement.style.color = color;
        const pct = percentChange(first, last);        // also right for debts and negative totals
        pctEl.innerText = formatPercent(pct, { sign: 'always' });
    }

    // Six evenly spaced date labels across the visible window.
    const withDay = (t1 - t0) / 864e5 <= 200;
    let html = '';
    for (let i = 0; i < 6; i++) html += '<span>' + formatGraphDate(t0 + (t1 - t0) * i / 5, withDay) + '</span>';
    labels.innerHTML = html;

    return { points, t0, t1, W, H, TOP, BOTTOM, xOf, yOf };
}

// "Added" markers for linked accounts that have an addedDate, oldest first: one per day.
// Accounts added on the same day share one marker ("9 accounts added"). Connecting a bank brings
// in all its accounts at once, and one label each stacked into a pile over the line (13 Dec).
function getAddedMarkers(accounts) {
    const namesByDay = new Map();
    accounts.filter(a => a.userLinked && a.addedDate).forEach(a => {
        const t = Date.parse(a.addedDate + 'T00:00:00Z');
        if (isNaN(t)) return;
        if (!namesByDay.has(t)) namesByDay.set(t, []);
        namesByDay.get(t).push(a.name);
    });
    return Array.from(namesByDay, ([t, names]) => ({
        t: t,
        label: names.length === 1 ? names[0] + ' added' : names.length + ' accounts added'
    })).sort((a, b) => a.t - b.t);
}

// Draws a dashed line + label for each marker inside the window `layout` (from drawGraph)
// into the SVG group `groupId`. Labels close together are stacked so they don't overlap.
// The labels are HTML in the box over the graph (id `groupId + '-labels'`, class
// .graph-marker-labels), not SVG text: the graph SVG is stretched to fit its card
// (preserveAspectRatio="none"), which squashed SVG text to ~8px and pulled it sideways (F9).
const MARKER_ROW_PX = 14;           // one stacked label row: 12px text + a little air
const MARKER_CLOSE_X = 110;         // labels nearer than this (graph units, about px) stack
// The account screen graph is 60px tall (the Home card has no markers since 31 Dec 2026):
// 3 rows fit (0, 14, 28px + 12px text). Past that, the third row
// says "+N more added" and the rest keep only their dashed line (Constible review, 25 Dec 2026).
const MARKER_MAX_ROWS = 3;

function drawAddedMarkers(groupId, layout, markers) {
    const g = document.getElementById(groupId);
    if (!g) return;
    const labels = document.getElementById(groupId + '-labels');
    const inWindow = layout.points.length ? markers.filter(m => m.t >= layout.t0 && m.t <= layout.t1) : [];
    let lastX = -Infinity, row = 0, lastRow = null;
    const placed = inWindow.map(m => {
        const x = (m.t - layout.t0) / (layout.t1 - layout.t0) * layout.W;
        row = x - lastX < MARKER_CLOSE_X ? row + 1 : 0;
        lastX = x;
        const nearRight = x > layout.W * 0.7;        // near the right edge the label hangs to the left of its line
        const share = (nearRight ? layout.W - x : x) / layout.W * 100;
        const p = { m, x, row, text: m.label, hidden: row >= MARKER_MAX_ROWS, side: (nearRight ? 'right: ' : 'left: ') + `calc(${share.toFixed(2)}% + 3px);` };
        if (row === MARKER_MAX_ROWS - 1) lastRow = { p, count: 1 };
        else if (p.hidden) { lastRow.count++; lastRow.p.text = '+' + lastRow.count + ' more added'; }
        return p;
    });
    g.innerHTML = placed.map(p =>
        '<line x1="' + p.x.toFixed(1) + '" x2="' + p.x.toFixed(1) + '" y1="0" y2="' + layout.H + '" stroke="#71717A" stroke-width="1" stroke-dasharray="3,3" vector-effect="non-scaling-stroke"/>'
    ).join('');
    if (labels) labels.innerHTML = placed.filter(p => !p.hidden).map(p =>
        '<span style="top: ' + (p.row * MARKER_ROW_PX) + 'px; ' + p.side + '">' + escapeHTML(p.text) + '</span>'
    ).join('');
}

function graphTitle(prefix, label, clipped, points) {
    return prefix + ' (' + label + (clipped && points.length ? ' · since ' + formatGraphDate(points[0].t, false) : '') + ')';
}

// The small Home card graph has no "added" markers: the dashed lines and labels crowded it.
// They show only on the Performance screen, which opens when you tap the card (31 Dec 2026).
function renderGraph() {
    const { points, clipped } = getHistorySeries(activeCurrency, activeTimeframe);
    document.getElementById('timeframe-title').innerText = graphTitle('Performance', activeTimeframe, clipped, points);
    drawGraph(points, { line: 'graph-line', area: 'graph-area', svg: 'graph-svg', labels: 'graph-labels', empty: 'graph-empty', pct: 'timeframe-pct' });
}

// Shared by the home card and the performance screen, which both plot activeTimeframe.
function setTimeframe(label) {
    activeTimeframe = label;
    renderGraph();
    renderPerfTimeframes();
    if (performanceOpen) renderPerformanceScreen();
}
