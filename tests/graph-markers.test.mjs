// The "added" markers on the net worth and Performance graphs (js/graph.js).
// Connecting a bank adds all its accounts on the same day; they share one marker (13 Dec 2026),
// instead of one label each stacked over the line.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const day = iso => Date.parse(iso + 'T00:00:00Z');

test('accounts added on the same day share one marker that counts them', () => {
    const app = loadBrowser(APP_FILES);
    const accounts = ['Smart Access', 'NetBank Saver', 'EUR Transaction account'].map(name =>
        ({ name: name, userLinked: true, addedDate: '2026-11-16' }));
    assert.deepEqual(plain(app.getAddedMarkers(accounts)), [{ t: day('2026-11-16'), label: '3 accounts added' }]);
});

test('an account added on its own day keeps its name, and markers stay oldest first', () => {
    const app = loadBrowser(APP_FILES);
    const accounts = [
        { name: 'Revolut AUD', userLinked: true, addedDate: '2026-11-16' },
        { name: 'Revolut EUR', userLinked: true, addedDate: '2026-11-16' },
        { name: 'Cash', userLinked: true, addedDate: '2026-10-01' }
    ];
    assert.deepEqual(plain(app.getAddedMarkers(accounts)), [
        { t: day('2026-10-01'), label: 'Cash added' },
        { t: day('2026-11-16'), label: '2 accounts added' }
    ]);
});

test('sample accounts and accounts without a valid added date get no marker', () => {
    const app = loadBrowser(APP_FILES);
    const accounts = [
        { name: 'Sample', addedDate: '2026-11-16' },                         // not yours (demo data)
        { name: 'No date', userLinked: true },
        { name: 'Bad date', userLinked: true, addedDate: 'not a date' }
    ];
    assert.deepEqual(plain(app.getAddedMarkers(accounts)), []);
});

// Constible review (25 Dec 2026): the Home graph is 60px tall. Labels stack 14px a row, so five
// accounts added on nearby days spilled past the card. At most 3 rows; the rest are counted.
function drawMarkers(days) {
    const els = { 'graph-markers': { innerHTML: '' }, 'graph-markers-labels': { innerHTML: '' } };
    const app = loadBrowser(APP_FILES, {
        globals: { document: { getElementById: id => els[id] || null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} } }
    });
    const layout = { points: [{}], t0: 0, t1: 1000, W: 320, H: 60 };
    app.drawAddedMarkers('graph-markers', layout, days.map((t, i) => ({ t, label: 'Account ' + (i + 1) + ' added' })));
    const spans = [...els['graph-markers-labels'].innerHTML.matchAll(/<span style="top: (\d+)px;[^"]*">([^<]*)<\/span>/g)];
    return { lines: (els['graph-markers'].innerHTML.match(/<line /g) || []).length, spans: spans.map(m => ({ top: Number(m[1]), text: m[2] })) };
}

test('review: five markers close together show at most 3 label rows, the last counting the rest', () => {
    const { lines, spans } = drawMarkers([100, 110, 120, 130, 140]);
    assert.equal(lines, 5, 'every marker keeps its dashed line');
    assert.deepEqual(spans.map(s => s.text), ['Account 1 added', 'Account 2 added', '+3 more added']);
    assert.ok(Math.max(...spans.map(s => s.top)) + 12 <= 60, 'the lowest label ends inside the 60px graph');
});

test('review: markers far apart each keep their own label on the top row', () => {
    const { spans } = drawMarkers([0, 400, 800]);
    assert.deepEqual(spans.map(s => [s.top, s.text]), [[0, 'Account 1 added'], [0, 'Account 2 added'], [0, 'Account 3 added']]);
});
