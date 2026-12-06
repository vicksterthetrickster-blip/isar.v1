// E3: finished bank logos live in their own IndexedDB database, never in localStorage beside the
// money data. Logos an older version left in localStorage are moved over once, then removed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, read, scriptOrder } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const OLD_KEY = 'isar.logos.v1';
const PNG = 'data:image/png;base64,AAAA';

// A small stand-in for IndexedDB: one database, one store keyed by `key`, answering on the next tick.
function fakeIndexedDB() {
    const databases = new Map();
    const answer = (result) => {
        const request = { result };
        setTimeout(() => request.onsuccess && request.onsuccess());
        return request;
    };
    const api = {
        databases,
        open(name) {
            const request = {};
            setTimeout(() => {
                const fresh = !databases.has(name);
                if (fresh) databases.set(name, new Map());
                const rows = databases.get(name);
                request.result = {
                    createObjectStore: () => {},
                    close: () => {},
                    transaction: () => ({
                        objectStore: () => ({
                            getAll: () => answer([...rows.values()].map(r => ({ ...r }))),
                            put: (row) => { rows.set(row.key, { ...row }); return answer(row.key); },
                            delete: (key) => { rows.delete(key); return answer(undefined); }
                        })
                    })
                };
                if (fresh && request.onupgradeneeded) request.onupgradeneeded();
                request.onsuccess();
            });
            return request;
        },
        deleteDatabase(name) { databases.delete(name); return {}; }
    };
    return api;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('E3: logos left in localStorage by an older version move to IndexedDB, and leave localStorage', async () => {
    const indexedDB = fakeIndexedDB();
    const app = loadBrowser(APP_FILES, {
        storage: { [OLD_KEY]: JSON.stringify({ 'westpac.com.au': PNG, 'bad.example': 'javascript:alert(1)' }) },
        globals: { indexedDB }
    });
    await read(app, 'logosLoaded');
    await settle();
    assert.equal(app.localStorage.getItem(OLD_KEY), null, 'the old localStorage copy is removed');
    assert.equal(read(app, 'logoCache')['westpac.com.au'], PNG);
    assert.equal(read(app, 'logoCache')['bad.example'], undefined, 'only real image data is kept');
    const saved = indexedDB.databases.get('isar-logos');
    assert.equal(saved.get('westpac.com.au').url, PNG);
});

test('E3: a new logo is saved to IndexedDB, never to localStorage, and comes back next visit', async () => {
    const indexedDB = fakeIndexedDB();
    const first = loadBrowser(APP_FILES, { globals: { indexedDB } });
    await read(first, 'logosLoaded');
    const before = first.localStorage.length;
    first.rememberLogo('bbva.com', PNG);
    await settle();
    assert.equal(first.localStorage.length, before, 'nothing about logos is written to localStorage');
    for (let i = 0; i < first.localStorage.length; i++) {
        assert.ok(!String(first.localStorage.getItem(first.localStorage.key(i))).includes('data:image/'));
    }

    const next = loadBrowser(APP_FILES, { globals: { indexedDB } });
    await read(next, 'logosLoaded');
    assert.equal(read(next, 'logoCache')['bbva.com'], PNG);
});

test('E3: without IndexedDB, logos still work for the visit (memory only) and the old copy is still removed', async () => {
    const app = loadBrowser(APP_FILES, { storage: { [OLD_KEY]: JSON.stringify({ 'wise.com': PNG }) } });
    await read(app, 'logosLoaded');
    assert.equal(app.localStorage.getItem(OLD_KEY), null);
    assert.equal(read(app, 'logoCache')['wise.com'], PNG);
    app.rememberLogo('n26.com', PNG);
    assert.equal(read(app, 'logoCache')['n26.com'], PNG);
});

test('E3: only the newest logos are kept', async () => {
    const indexedDB = fakeIndexedDB();
    const app = loadBrowser(APP_FILES, { globals: { indexedDB } });
    await read(app, 'logosLoaded');
    const max = read(app, 'LOGO_CACHE_MAX');
    for (let i = 0; i <= max; i++) app.rememberLogo('bank' + i + '.com', PNG);
    await settle();
    const cache = read(app, 'logoCache');
    assert.equal(Object.keys(cache).length, max);
    assert.equal(cache['bank0.com'], undefined, 'the oldest one is dropped');
    assert.equal(indexedDB.databases.get('isar-logos').size, max);
});

test('E3: clearing saved data removes the logo database too', async () => {
    const indexedDB = fakeIndexedDB();
    const app = loadBrowser(APP_FILES, { globals: { indexedDB } });
    await read(app, 'logosLoaded');
    app.rememberLogo('ing.com', PNG);
    await settle();
    app.clearLogoStore();
    assert.equal(indexedDB.databases.has('isar-logos'), false);
    assert.deepEqual(Object.keys(read(app, 'logoCache')), []);
});
