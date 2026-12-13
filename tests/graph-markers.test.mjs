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
