// The app's side of the app lock (js/lock.js, js/security.js, js/storage.js). The rules themselves are in
// the database; here: nothing opens without the server's yes, the copy on the device is unreadable
// while locked, nothing unsaved is lost, and everything works as before without a lock.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { loadBrowser, read, plain, scriptOrder } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const SESSION = { userId: '11111111-2222-3333-4444-555555555555', name: 'Test', email: 't@example.com' };
const DATA_KEY = 'isar.savedData.v1.user-' + SESSION.userId;
const META_KEY = 'isar.cloudSync.v1.user-' + SESSION.userId;
const NOTE_KEY = 'isar.lock.v1.user-' + SESSION.userId;
const MONEY = { linkedAccounts: [{ id: 'a1', bank: 'Secret Bank', currency: 'EUR', balance: 4321.09 }], settings: {}, setupDone: true };
const DEVICE_KEY = Buffer.alloc(32, 7).toString('base64');

const OPEN = { ok: true, enabled: true, open: true, idle_seconds: 300, max_session_seconds: 604800, attempts_left: 5, passkey_count: 0, expires_in_ms: 300000, sign_out_in_ms: 9e6, device_key: DEVICE_KEY, passkeys: [] };
const LOCKED = { ok: true, enabled: true, open: false, sign_out: false, pin_dead: false, attempts_left: 5, idle_seconds: 300, max_session_seconds: 604800, passkey_count: 0 };
const OFF = { ok: true, enabled: false, open: true };
const MISSING = { error: { code: 'PGRST202', message: 'no function' } };
const OFFLINE = { error: { message: 'TypeError: Failed to fetch' } };

// Gives every element the app asks for, so the lock screen's state can be read back.
function fakePage() {
    const elements = {};
    const listeners = {};
    const make = id => elements[id] || (elements[id] = {
        id, hidden: true, innerText: '', innerHTML: '', value: '', dataset: {}, style: {}, scrollTop: 0,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, focus() {}, querySelector: () => null, setAttribute() {}, removeAttribute() {}, addEventListener() {}
    });
    return {
        elements, listeners,
        document: {
            hidden: false, readyState: 'complete',
            getElementById: make, querySelector: () => null, querySelectorAll: () => [],
            addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); }, removeEventListener() {},
            createElement: () => make('made'), documentElement: make('html'), body: make('body')
        }
    };
}

// `state`: what app_lock_state answers (or a function). `row`: the online copy.
function lockApp({ storage = {}, state = LOCKED, row = null } = {}) {
    const asked = [];
    const answers = { state, row };
    const page = fakePage();
    const client = {
        rpc: async (name, args) => {
            asked.push([name, args]);
            const own = answers[name];
            const reply = own !== undefined ? own : name === 'app_lock_lock' ? { ok: true } : typeof answers.state === 'function' ? answers.state() : answers.state;
            return reply && reply.error ? { data: null, error: reply.error } : { data: reply, error: null };
        },
        from: () => ({
            select: () => ({ eq: () => ({ maybeSingle: async () => (answers.row && answers.row.error ? { data: null, error: answers.row.error } : { data: answers.row, error: null }) }) }),
            upsert: () => { asked.push(['upsert']); return { select: () => ({ single: async () => ({ data: { updated_at: 'new' }, error: null }) }) }; }
        }),
        auth: { signOut: async () => { asked.push(['signOut']); }, signInWithPassword: async () => ({ data: {}, error: null }) }
    };
    const app = loadBrowser(APP_FILES, {
        init: false,
        storage: { 'isar.auth.v1': JSON.stringify({ session: SESSION }), ...storage },
        globals: {
            supabase: { createClient: () => client }, document: page.document, crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, performance,
            navigator: { onLine: true, userAgent: 'node-test' }
        }
    });
    const seen = { reloads: 0, opened: 0, asked, answers, elements: page.elements, listeners: page.listeners, toasts: [] };
    app.location.reload = () => { seen.reloads++; };
    app.openApp = () => { seen.opened++; };
    app.showToast = m => seen.toasts.push(m);
    app.showNotice = m => seen.toasts.push(m);
    return { app, seen };
}

const stored = app => app.localStorage.getItem(DATA_KEY);
const everything = app => { let all = ''; for (let i = 0; i < app.localStorage.length; i++) all += app.localStorage.getItem(app.localStorage.key(i)); return all; };
const stop = app => { app.stopLockWatch(); };
async function sealed(data) {
    const { app } = lockApp();
    return app.sealText(JSON.stringify(data), await app.importDeviceKey(DEVICE_KEY), DATA_KEY);
}

test('the encrypted copy: unreadable, opens with the key, refuses a change or another place', async () => {
    const { app } = lockApp();
    const key = await app.importDeviceKey(DEVICE_KEY), text = JSON.stringify(MONEY);
    const raw = await app.sealText(text, key, DATA_KEY);
    assert.ok(app.isSealed(raw) && !/Secret Bank|4321/.test(raw));
    assert.notEqual(raw, await app.sealText(text, key, DATA_KEY), 'a new random number each time');
    assert.equal(await app.unsealText(raw, key, DATA_KEY), text);
    assert.equal(await app.unsealText(raw, key, 'another place'), null);
    assert.equal(await app.unsealText(raw, await app.importDeviceKey(Buffer.alloc(32, 8).toString('base64')), DATA_KEY), null);
    const broken = JSON.parse(raw);
    broken.data = (broken.data[0] === 'A' ? 'B' : 'A') + broken.data.slice(1);
    assert.equal(await app.unsealText(JSON.stringify(broken), key, DATA_KEY), null);
    await assert.rejects(webcrypto.subtle.exportKey('raw', key), 'the key can\'t be read back out');
});

test('no lock: starts as before, offline too, and before the migration', async () => {
    for (const state of [OFF, MISSING, OFFLINE]) {
        const { app, seen } = lockApp({ storage: { [DATA_KEY]: JSON.stringify(MONEY) }, state });
        assert.equal(app.needsUnlock(), false);
        app.initStorage();
        assert.equal(read(app, 'SAVED.linkedAccounts.length'), 1);
        assert.equal(await app.checkLockOnOpen(), true);
        app.saveData();
        assert.match(stored(app), /Secret Bank/, 'still a plain copy');
        assert.equal(seen.reloads, 0);
    }
});

test('locked, offline, server error, or functions missing: never opens, never writes, loads nothing', async () => {
    const copy = await sealed(MONEY);
    for (const state of [LOCKED, OFFLINE, MISSING, { error: { message: 'boom' } }, { ok: false, code: 'sign_in' }, null, {}]) {
        const { app, seen } = lockApp({ storage: { [DATA_KEY]: copy, [NOTE_KEY]: '{"on":true}' }, state });
        assert.equal(app.needsUnlock(), true);
        app.initCloud();
        await app.openThroughLock();
        assert.equal(seen.opened, 0);
        assert.equal(read(app, 'SAVED.linkedAccounts.length'), 0);
        app.saveData();                                     // whatever calls this
        assert.equal(stored(app), copy, 'the copy is untouched');
    }
});

test('deleting the note, or the copy, or making one up, doesn\'t open anything', async () => {
    const { app } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY) } });
    assert.equal(app.needsUnlock(), true, 'the encrypted copy alone is enough to ask');
    app.initStorage();                                      // skipping the lock screen by hand
    assert.equal(read(app, 'SAVED.linkedAccounts.length'), 0, 'nothing readable behind it');

    const wiped = lockApp({ state: LOCKED });               // no note, no copy: the database still says no
    wiped.app.initStorage();
    assert.equal(await wiped.app.checkLockOnOpen(), false);
    assert.equal(wiped.seen.reloads, 1);
    assert.equal(wiped.app.needsUnlock(), true);
});

test('unlocked: the copy opens, later saves are encrypted, and the key is nowhere on the device', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: OPEN });
    app.initCloud();
    await app.openThroughLock();
    assert.equal(seen.opened, 1);
    assert.equal(read(app, 'SAVED.linkedAccounts[0].balance'), 4321.09);
    read(app, 'SAVED.linkedAccounts[0].balance = 99.5');
    app.saveData();
    app.saveData();
    await app.deviceCopySaved();
    assert.ok(app.isSealed(stored(app)));
    assert.ok(!everything(app).includes(DEVICE_KEY) && !everything(app).includes('Secret Bank'));
    const text = await app.unsealText(stored(app), await app.importDeviceKey(DEVICE_KEY), DATA_KEY);
    assert.equal(JSON.parse(text).linkedAccounts[0].balance, 99.5, 'the newest save');
    stop(app);
});

test('no copy here: your data is fetched first; if that fails, it stays shut instead of opening empty', async () => {
    const { app, seen } = lockApp({ storage: { [NOTE_KEY]: '{"on":true}' }, state: OPEN, row: { error: { message: 'boom' } } });
    app.initCloud();
    await app.openThroughLock();
    assert.equal(seen.opened, 0);
    seen.answers.row = { data: MONEY, updated_at: 'v1' };
    await app.checkAtGate();
    assert.equal(seen.opened, 1);
    assert.equal(read(app, 'SAVED.linkedAccounts.length'), 1);
    assert.equal(read(app, 'cloudMeta.version'), 'v1');
    assert.ok(app.isSealed(stored(app)));
    stop(app);
});

test('a plain copy from before the lock: removed if uploaded, kept and then encrypted if not', async () => {
    const plainCopy = JSON.stringify(MONEY);
    const uploaded = lockApp({ storage: { [DATA_KEY]: plainCopy, [NOTE_KEY]: '{"on":true}', [META_KEY]: '{"version":"v1","dirtyAt":null}' } });
    uploaded.app.initCloud();
    await uploaded.app.openThroughLock();
    assert.equal(stored(uploaded.app), null);

    const waiting = lockApp({ storage: { [DATA_KEY]: plainCopy, [NOTE_KEY]: '{"on":true}', [META_KEY]: '{"version":"v1","dirtyAt":"2027-01-01"}' } });
    waiting.app.initCloud();
    await waiting.app.openThroughLock();
    assert.equal(stored(waiting.app), plainCopy, 'a change that never uploaded isn\'t thrown away');
    waiting.seen.answers.state = OPEN;
    await waiting.app.checkAtGate();
    assert.ok(waiting.app.isSealed(stored(waiting.app)));
    assert.equal(read(waiting.app, 'SAVED.linkedAccounts.length'), 1);
    assert.equal(read(waiting.app, 'cloudMeta.dirtyAt'), '2027-01-01', 'still waiting to upload');
    stop(waiting.app);
});

test('the lock turned off elsewhere: the encrypted copy opens and becomes a plain one again', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: { ...OFF, device_key: DEVICE_KEY } });
    app.initCloud();
    await app.openThroughLock();
    assert.equal(seen.opened, 1);
    assert.match(stored(app), /Secret Bank/);
    assert.equal(app.localStorage.getItem(NOTE_KEY), null);
});

test('locking: waits for the last save, tells the server, reloads; a half-done lock locks first next time', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: OPEN });
    app.initCloud();
    await app.openThroughLock();
    seen.answers.app_lock_lock = OFFLINE;
    read(app, 'SAVED.linkedAccounts[0].balance = 1');
    app.saveData();
    await app.lockNow();
    assert.equal(seen.reloads, 1);
    assert.equal(seen.elements['lock-cover'].hidden, false, 'covered while it reloads');
    assert.equal(JSON.parse(await app.unsealText(stored(app), await app.importDeviceKey(DEVICE_KEY), DATA_KEY)).linkedAccounts[0].balance, 1);
    const note = app.localStorage.getItem(NOTE_KEY);
    assert.match(note, /lockFirst/);

    // Reopened at once: the server would still say "open", so it's told to lock before it's asked.
    const again = lockApp({ storage: { [DATA_KEY]: stored(app), [NOTE_KEY]: note } });
    let locked = false;
    again.seen.answers.state = () => (locked ? LOCKED : OPEN);
    Object.defineProperty(again.seen.answers, 'app_lock_lock', { get: () => { locked = true; return { ok: true }; } });
    again.app.initCloud();
    await again.app.openThroughLock();
    assert.equal(again.seen.opened, 0);
    stop(app);
});

test('time\'s up: covers and locks even if the server can\'t be reached; before that, offline is fine', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: OPEN });
    app.initCloud();
    await app.openThroughLock();
    seen.answers.state = OFFLINE;
    assert.equal(await app.recheckLock(), true, 'a short outage doesn\'t lock');
    read(app, 'lockEndsAtSteady = 0');                      // the clock that can't be set back
    assert.equal(await app.recheckLock(), false);
    assert.equal(seen.reloads, 1);
    assert.equal(seen.elements['lock-cover'].hidden, false);
    stop(app);
});

test('only real taps keep it open: refreshing, saving and syncing never do', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: OPEN, row: { data: MONEY, updated_at: 'v1' } });
    app.initCloud();
    await app.openThroughLock();
    const touches = () => seen.asked.filter(a => a[0] === 'app_lock_touch').length;
    app.saveData();
    app.keepCloudInSync();
    await app.syncConnectedBanks().catch(() => {});
    await app.recheckLock();
    assert.equal(touches(), 0);
    seen.listeners.pointerdown.forEach(fn => fn({}));
    seen.listeners.pointerdown.forEach(fn => fn({}));
    assert.equal(touches(), 1, 'sent at most every 10 seconds');
    stop(app);
});

test('"Immediately": leaving covers at once, and locks even if the phone froze the app first', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: { ...OPEN, idle_seconds: 0 } });
    app.initCloud();
    await app.openThroughLock();
    app.lockAppLeft();
    assert.equal(seen.elements['lock-cover'].hidden, false);
    read(app, 'lockLeftAt -= 20000');
    app.lockAppReturned();
    assert.equal(seen.elements['lock-cover'].hidden, false, 'nothing shows on the way back');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(seen.reloads, 1);
    stop(app);
});

test('"Immediately": closed by the phone before any timer runs, the next opening still locks', async () => {
    const { app } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: { ...OPEN, idle_seconds: 0 } });
    app.initCloud();
    await app.openThroughLock();
    app.lockAppLeft();
    const note = app.localStorage.getItem(NOTE_KEY);
    assert.match(note, /lockFirst/, 'noted at once, not after the timer');
    read(app, 'clearTimeout(lockHideTimer)');               // the phone closed Isar: the timer never runs

    // Reopened within the minute the server still calls "open": it's told to lock before it's asked.
    const again = lockApp({ storage: { [DATA_KEY]: stored(app), [NOTE_KEY]: note } });
    let locked = false;
    again.seen.answers.state = () => (locked ? LOCKED : { ...OPEN, idle_seconds: 0 });
    Object.defineProperty(again.seen.answers, 'app_lock_lock', { get: () => { locked = true; return { ok: true }; } });
    again.app.initCloud();
    await again.app.openThroughLock();
    assert.equal(again.seen.opened, 0);
    assert.equal(again.seen.elements['lock-pin'].hidden, false, 'asks for the PIN');
    stop(app);
});

test('"Immediately": back within a blink, or the page reloading itself, doesn\'t lock', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: { ...OPEN, idle_seconds: 0 } });
    app.initCloud();
    await app.openThroughLock();
    app.lockAppLeft();
    app.lockAppReturned();
    assert.doesNotMatch(app.localStorage.getItem(NOTE_KEY), /lockFirst/);
    assert.equal(seen.elements['lock-cover'].hidden, true);

    read(app, 'lockUnloading = true');                      // what beforeunload does on a reload
    app.lockAppLeft();
    assert.doesNotMatch(app.localStorage.getItem(NOTE_KEY), /lockFirst/);
    read(app, 'clearTimeout(lockHideTimer)');
    assert.equal(seen.reloads, 0);
    stop(app);
});

test('another tab without the key can\'t put a readable copy over the encrypted one', async () => {
    const copy = await sealed(MONEY);
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: JSON.stringify(MONEY) }, state: OFF });
    app.initStorage();
    app.localStorage.setItem(DATA_KEY, copy);               // the other tab turned the lock on
    app.saveData();
    await new Promise(r => setTimeout(r, 5));
    assert.equal(stored(app), copy);
    assert.equal(seen.reloads, 1);
});

test('the online copy reads as empty for a locked sign-in: that\'s not a new account', async () => {
    const { app, seen } = lockApp({ storage: {}, state: LOCKED, row: null });
    app.initStorage();
    app.initCloud();
    await app.syncWithCloud();
    assert.equal(seen.asked.filter(a => a[0] === 'upsert').length, 0, 'nothing uploaded over your data');
    assert.equal(seen.reloads, 1);
});

test('turning on encrypts the copy and the leftovers; turning off puts them back', async () => {
    const OLD = 'isar.savedData.v1';
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: JSON.stringify(MONEY), [OLD]: JSON.stringify(MONEY) }, state: OPEN });
    app.initStorage();
    app.initCloud();
    await app.encryptDeviceCopy(OPEN);
    assert.ok(!everything(app).includes('Secret Bank'), 'no readable money data left');
    app.startLockWatch(OPEN);
    seen.answers.app_lock_disable = { ...OFF, device_key: DEVICE_KEY };
    app.startTurnOffLock();
    await read(app, 'proofThen')();
    assert.match(stored(app), /Secret Bank/);
    assert.match(app.localStorage.getItem(OLD), /Secret Bank/);
    assert.equal(read(app, 'lockWatching'), false);
    assert.equal(app.localStorage.getItem(NOTE_KEY), null);
});

test('signing out locks the sign-in and removes the copy; the timed log out says why, once', async () => {
    const { app, seen } = lockApp({ storage: { [DATA_KEY]: await sealed(MONEY), [NOTE_KEY]: '{"on":true}' }, state: { ...LOCKED, sign_out: true } });
    app.initCloud();
    await app.openThroughLock();
    const names = seen.asked.map(a => a[0]);
    assert.ok(names.indexOf('app_lock_lock') >= 0 && names.indexOf('app_lock_lock') < names.indexOf('signOut'), 'locked while the pass still works');
    assert.equal(stored(app), null);
    assert.equal(app.localStorage.getItem(NOTE_KEY), null);
    assert.equal(JSON.parse(app.localStorage.getItem('isar.auth.v1')).session, null);
    assert.equal(seen.reloads, 1);
    assert.match(app.takeSignedOutNote(), /timed log out/);
    assert.equal(app.takeSignedOutNote(), '');
});

test('a bank\'s one-time code survives "locked", so it still works after unlocking', async () => {
    const { app } = lockApp({ storage: {}, state: OFF });
    app.initStorage();
    app.initCloud();
    const KEY = read(app, 'BANK_RETURN_KEY');
    const waiting = JSON.stringify({ code: 'c', state: 's', at: Date.now() });
    app.localStorage.setItem(KEY, waiting);
    assert.ok(app.pendingBankReturn(), 'the test\'s shape is the app\'s');
    app.cloudSettled = async () => true;
    app.callServer = async () => { throw Object.assign(new Error('Isar is locked.'), { code: 'locked' }); };
    await app.finishBankConnect();
    assert.equal(app.localStorage.getItem(KEY), waiting);
    app.callServer = async () => { throw new Error('The bank said no.'); };
    await app.finishBankConnect();
    assert.equal(app.localStorage.getItem(KEY), null);
});

test('the Security pages: demo and missing migration say so; on and off show their own choices', async () => {
    const pageOf = async (state, ready) => {
        const { app, seen } = lockApp({ storage: {}, state });
        app.initStorage();
        app.callServer = async () => ({ ok: true, ready });
        if (state === OPEN) app.startLockWatch(OPEN);
        await app.openSecurity();
        const html = seen.elements['security-page'].innerHTML;
        stop(app);
        return html;
    };
    assert.match(await pageOf(MISSING, false), /Not available yet/);
    assert.match(await pageOf(OFF, false), /Not available yet/, 'the server key is missing');
    assert.match(await pageOf(OFF, true), /openTurnOnLock/);
    assert.match(await pageOf(OPEN, true), /Lock now[\s\S]*Change PIN[\s\S]*Auto-lock[\s\S]*Timed log out[\s\S]*Sign out other devices[\s\S]*Turn off app lock/);

    const demo = lockApp({ storage: { 'isar.auth.v1': '{"session":{"demo":true}}' } });
    assert.equal(demo.app.needsUnlock(), false);
    await demo.app.openSecurity();
    assert.match(demo.seen.elements['info-content'].innerHTML, /isn't available in the demo/);
    assert.equal(demo.seen.asked.length, 0);
});

test('the browser code holds no PIN check: no hash, no attempt counter, no stored PIN', async () => {
    const { readFileSync } = await import('node:fs');
    const code = ['lock.js', 'security.js', 'storage.js'].map(f => readFileSync(new URL('../isar.v1/js/' + f, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')).join('\n');
    assert.ok(!/digest\(|deriveBits|deriveKey|PBKDF2|pin_hash/i.test(code));
    assert.ok(!/setItem\([^;]*\bpin\b/i.test(code));
    assert.deepEqual(plain([...code.matchAll(/console\.\w+\([^;]*\bpin\b/gi)]), []);
});
