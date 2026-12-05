// Loads Isar's browser files (isar.v1/js) into a sandbox, so tests can call their functions.
//
// The browser files are plain scripts that share one global scope, so they're run one after
// another in the same node:vm context, just like <script> tags. The sandbox has only the bare
// minimum of a browser: an in-memory localStorage, a do-nothing `document`, and a `fetch` that
// always fails (tests never touch the network).
//
//   const app = loadBrowser(['data.js', 'auth.js', 'storage.js', 'state.js', 'history.js']);
//   app.getRecordTotal(record, 'USD', accounts);     // functions are on the context
//   read(app, 'ACCOUNTS').push({...});               // const/let globals need read()
//   plain(result)                                    // copy a result out of the sandbox for deepStrictEqual

import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'isar.v1', 'js');
const INDEX_HTML = join(JS_DIR, '..', 'index.html');

// Every local script in index.html, in the order the page loads them (e.g. 'data.js').
export function scriptOrder() {
    const html = readFileSync(INDEX_HTML, 'utf8');
    return [...html.matchAll(/<script\b[^>]*\bsrc="js\/([^"]+)"/g)].map(m => m[1]);
}

function memoryStorage(initial) {
    const items = new Map(Object.entries(initial || {}));
    return {
        getItem: key => (items.has(key) ? items.get(key) : null),
        setItem: (key, value) => { items.set(key, String(value)); },
        removeItem: key => { items.delete(key); },
        clear: () => { items.clear(); },
        key: index => [...items.keys()][index] ?? null,
        get length() { return items.size; }
    };
}

// `files`: names in isar.v1/js, loaded in the order given (keep index.html's order).
// `storage`: localStorage contents to start with, e.g. { 'isar.rateHistory.v1': '{...}' }.
// `globals`: anything extra to put on the global object before loading.
// `init`: false to skip main.js's start-up steps (initStorage, initCloud); on by default.
export function loadBrowser(files, { storage, globals, init } = {}) {
    const noop = () => {};
    const classList = { add: noop, remove: noop, toggle: noop, contains: () => false };
    const context = {
        console,
        localStorage: memoryStorage(storage),
        sessionStorage: memoryStorage(),
        document: {
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: noop,
            removeEventListener: noop,
            createElement: () => ({ style: {}, classList, appendChild: noop, setAttribute: noop, addEventListener: noop }),
            documentElement: { style: {}, classList },
            body: { style: {}, classList, appendChild: noop }
        },
        navigator: { onLine: false, userAgent: 'node-test' },
        location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/', search: '', hash: '' },
        history: { replaceState: noop, pushState: noop },
        fetch: () => Promise.reject(new TypeError('fetch is disabled in tests')),
        addEventListener: noop,
        removeEventListener: noop,
        matchMedia: () => ({ matches: false, addEventListener: noop }),
        requestAnimationFrame: noop,
        cancelAnimationFrame: noop,
        setTimeout, clearTimeout, setInterval, clearInterval,
        AbortController,
        ...globals
    };
    context.window = context;
    context.self = context;
    vm.createContext(context);
    for (const file of files) {
        const path = join(JS_DIR, file);
        vm.runInContext(readFileSync(path, 'utf8'), context, { filename: path });
    }
    // The start-up steps main.js runs before anything else (saved data, then the cloud's notes).
    if (init !== false) {
        if (typeof context.initStorage === 'function') context.initStorage();
        if (typeof context.initCloud === 'function') context.initCloud();
    }
    return context;
}

// The value of a global expression inside the sandbox. Needed for `const`/`let` globals
// (ACCOUNTS, SAVED, EXCHANGE_RATES...), which, as in a browser, aren't properties of `window`.
export function read(context, expression) {
    return vm.runInContext(expression, context);
}

// A plain copy of a value made inside the sandbox. Its arrays and objects come from the
// sandbox's own Array/Object, which assert.deepStrictEqual treats as different from node's.
export function plain(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
