// E4: the service worker (isar.v1/sw.js) keeps only the app's own files. It must never answer or
// store a request to Isar's server, Supabase, a bank or any other site: no money data in a cache.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');
const ORIGIN = 'https://isarv1-isarv1.vercel.app';

function fakeCaches() {
    const stores = new Map();
    const open = async name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name);
        const keyOf = r => (typeof r === 'string' ? new URL(r, ORIGIN + '/').href : r.url);
        return {
            put: async (request, response) => { store.set(keyOf(request), response); },
            match: async (request, options = {}) => {
                const key = keyOf(request);
                return store.get(options.ignoreSearch ? key.split('?')[0] : key);
            },
            addAll: async urls => { urls.forEach(u => store.set(keyOf(u), new Response('saved ' + u))); }
        };
    };
    return { stores, open, keys: async () => [...stores.keys()], delete: async name => stores.delete(name) };
}

function loadWorker({ fetch } = {}) {
    const listeners = {};
    const caches = fakeCaches();
    const context = {
        console, URL, Response, Request, Promise,
        caches,
        fetch: fetch || (async () => new Response('from network')),
        self: null,
        importScripts: (...files) => files.forEach(f => vm.runInContext(readFileSync(join(APP, f), 'utf8'), context)),
        addEventListener: (type, fn) => { listeners[type] = fn; }
    };
    context.self = context;
    context.self.location = new URL(ORIGIN + '/sw.js');
    context.self.skipWaiting = () => Promise.resolve();
    context.self.clients = { claim: () => Promise.resolve() };
    vm.createContext(context);
    vm.runInContext(readFileSync(join(APP, 'sw.js'), 'utf8'), context);
    return { context, listeners, caches };
}

// Dispatches a fetch event; returns the answer, or null if the worker left it to the browser.
async function dispatch(worker, url, init = {}) {
    let answer = null;
    const request = new Request(url, init);
    Object.defineProperty(request, 'mode', { value: init.mode || 'cors' });
    worker.listeners.fetch({ request, respondWith: p => { answer = p; } });
    return answer ? await answer : null;
}

test('E4: only this site\'s own page, styles, scripts and icons count as the app shell', () => {
    const { context } = loadWorker();
    const yes = ['/', '/index.html', '/privacy.html', '/css/styles.css', '/js/accounts.js', '/js/version.js', '/icons/icon-192.png', '/manifest.webmanifest'];
    const no = [
        '/api/bank-sync', '/api/delete-account', '/api/status', '/api',
        '/?code=abc&state=xyz',                                 // back from a bank
        '/js/accounts.js?v=2', '/secret.json', '/js/../api/x.js'
    ];
    for (const path of yes) assert.equal(context.isShellRequest(new Request(ORIGIN + path)), true, path);
    for (const path of no) assert.equal(context.isShellRequest(new Request(ORIGIN + path)), false, path);
    for (const url of [
        'https://ditlmphsrvglmetljxdl.supabase.co/rest/v1/user_data', 'https://ditlmphsrvglmetljxdl.supabase.co/auth/v1/user',
        'https://api.frankfurter.dev/v1/latest', 'https://img.logo.dev/x', 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js'
    ]) assert.equal(context.isShellRequest(new Request(url)), false, url);
    assert.equal(context.isShellRequest(new Request(ORIGIN + '/js/main.js', { method: 'POST', body: 'x' })), false);
});

test('E4: the cache is named after the app version', () => {
    const { context } = loadWorker();
    const version = vm.runInContext('APP_VERSION', context);
    assert.equal(vm.runInContext('SHELL_CACHE', context), 'isar-shell-' + version);
});

test('E4: server and Supabase requests are never answered or stored by the worker', async () => {
    const worker = loadWorker();
    assert.equal(await dispatch(worker, ORIGIN + '/api/bank-sync'), null);
    assert.equal(await dispatch(worker, 'https://ditlmphsrvglmetljxdl.supabase.co/rest/v1/user_data'), null);
    assert.equal(worker.caches.stores.size, 0, 'nothing was even opened');
});

test('E4: app files come from the network first (updates land), and are kept for offline', async () => {
    let online = true;
    // A same-site answer, as the browser marks it ('basic'); node's Response can't say so itself.
    const sameSite = body => Object.defineProperty(new Response(body), 'type', { value: 'basic' });
    const worker = loadWorker({ fetch: async () => { if (!online) throw new TypeError('offline'); return sameSite('new version'); } });
    const fresh = await dispatch(worker, ORIGIN + '/js/accounts.js');
    assert.equal(await fresh.text(), 'new version');
    online = false;
    const offline = await dispatch(worker, ORIGIN + '/js/accounts.js');
    assert.equal(await offline.text(), 'new version');
});

test('E4: an error page from the network is passed on but never kept', async () => {
    const worker = loadWorker({ fetch: async () => new Response('oops', { status: 500 }) });
    const reply = await dispatch(worker, ORIGIN + '/css/styles.css');
    assert.equal(reply.status, 500);
    const cache = worker.caches.stores.get(vm.runInContext('SHELL_CACHE', worker.context));
    assert.equal(cache.has(ORIGIN + '/css/styles.css'), false);
});

test('E4: a new version deletes the old app caches, and only Isar\'s own', async () => {
    const worker = loadWorker();
    await worker.caches.open('isar-shell-0.9.0');
    await worker.caches.open('someone-elses-cache');
    let done;
    worker.listeners.activate({ waitUntil: p => { done = p; } });
    await done;
    const names = await worker.caches.keys();
    assert.ok(!names.includes('isar-shell-0.9.0'));
    assert.ok(names.includes('someone-elses-cache'));
});
