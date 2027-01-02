// lock.js — the lock screen: PIN, Face ID, auto-lock and timed log out, from the app's side.
//
// IMPORTANT: nothing in this file protects anything by itself. Anyone can read and change this code in
// their own browser. What protects your data:
//   - the database refuses a locked sign-in every row of money data, by its own clock
//     (supabase/migrations/20270102000000_app_lock.sql)
//   - Isar's server refuses a locked sign-in too (requireUser in api/_server.js)
//   - the copy on this device is encrypted, and only the database has the key (storage.js)
// The PIN and Face ID are checked on the server (api/lock.js). This file only asks, and shows the answer.
// Skip the screen and there is nothing behind it: no data is loaded before the server says yes.
//
// The path through it:
//   needsUnlock()  -> openThroughLock() -> PIN or Face ID -> openWithState() -> openApp() (main.js)
//   while open: startLockWatch() tells the server about real taps, and reloads the page to lock
//   (a reload empties the page's memory, so nothing is left behind the lock screen).
// The settings for it are in security.js.

// What this device remembers: { on: true } and, while locking (or left with "Immediately"),
// { on: true, lockFirst: true }. Not a
// secret and not trusted: deleting it opens nothing. It only decides which screen shows first.
function lockNoteKeyFor(session) {
    return 'isar.lock.v1.user-' + session.userId;
}

const LOCK_ANSWER_MS = 10000;            // how long to wait for the database about the lock
const LOCK_TOUCH_EVERY_MS = 10000;       // "still in use" is sent at most this often
const LOCK_CHALLENGE_MS = 4 * 60 * 1000; // a passkey's one-time number lasts 5 minutes on the server

let lockState = null;                    // the database's latest answer (app_lock_state)
let lockWatching = false;                // the app is open with the lock on
let lockGateOpen = false;               // the lock screen is showing
let lockClosing = false;                 // locking: the page is about to reload
let lockEndsAt = 0;                      // when the server will lock this, by this device's clock...
let lockEndsAtSteady = 0;                // ...and by one that can't be set back (performance.now)
let lockTimer = null;
let lockHideTimer = null;
let lockLeftAt = 0;                      // when you last left the app
let lastLockTouch = 0;
let lockChallenge = null;                // a passkey request fetched ahead of the tap (iPhone wants the tap to open Face ID directly)

function hasLockableSession() {
    return !!AUTH_SESSION && !AUTH_SESSION.demo;
}

function readLockNote(session) {
    try {
        const note = JSON.parse(localStorage.getItem(lockNoteKeyFor(session || AUTH_SESSION)));
        return note && typeof note === 'object' ? note : {};
    } catch (e) {
        return {};
    }
}

function writeLockNote(note, session) {
    try {
        const key = lockNoteKeyFor(session || AUTH_SESSION);
        if (note) localStorage.setItem(key, JSON.stringify(note));
        else localStorage.removeItem(key);
    } catch (e) {}
}

// On start-up (main.js): must this device go through the lock screen first?
function needsUnlock() {
    if (!hasLockableSession()) return false;
    let stored = null;
    try { stored = localStorage.getItem(STORAGE_KEY); } catch (e) {}
    return readLockNote().on === true || isSealed(stored);
}

// --- Asking the database ---
function withinTime(promise, ms) {
    let timer;
    const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Isar\'s server took too long to answer. Try again.')), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const LOCK_MESSAGES = {
    sign_in: 'Sign in again first.',
    password_needed: 'Enter your password first.',
    password_wait: 'Your password was changed in the last 24 hours. For safety, a new PIN can only be set a day after that. Your current PIN and Face ID still work.',
    pin_shape: 'A PIN is 4 to 6 digits.',
    pin_easy: 'That PIN is too easy to guess. Avoid runs like 1234, repeats and patterns.',
    pin_dead: 'Too many wrong PINs. Sign in with your password to choose a new one.',
    already_on: 'The app lock is already on.',
    not_on: 'The app lock is off.',
    locked: 'Isar is locked.',
    proof_needed: 'That took too long. Confirm it\'s you again.',
    too_many: 'You already have 10 passkeys. Remove one first.'
};

// Calls one of the app_lock_... functions as you. Gives back its answer; a refusal is an error with
// its `code`. `notInstalled` = the database doesn't have the lock yet.
async function lockRpc(name, args, ms) {
    requireSupabase();
    const { data, error } = await withinTime(SUPABASE_CLIENT.rpc(name, args || {}), ms || LOCK_ANSWER_MS);
    if (error) {
        if (error.code === 'PGRST202') throw Object.assign(new Error('The app lock isn\'t available yet.'), { notInstalled: true });
        throw new Error(isOfflineError(error) ? 'Can\'t reach Isar. Check your internet connection and try again.' : 'Isar couldn\'t check the lock. Try again shortly.');
    }
    if (!data || data.ok !== true) {
        const code = (data && data.code) || '';
        throw Object.assign(new Error(LOCK_MESSAGES[code] || 'That didn\'t work. Try again.'), { code: code });
    }
    return data;
}

// Right after signing in (auth.js, signin.js): finds out if this account has the lock on, so the app
// starts at the lock screen. Not being able to ask is fine: the database still refuses, and the app
// asks again when it opens (checkLockOnOpen).
async function learnLock(session) {
    try {
        const state = await lockRpc('app_lock_state');
        if (state.enabled) writeLockNote({ on: true }, session);
    } catch (e) {}
}

// Opened without the lock screen, because this device doesn't know of a lock. It may have been
// turned on from another device. False = it was, and the page is reloading to the lock screen.
async function checkLockOnOpen() {
    if (!hasLockableSession() || lockWatching) return true;
    try {
        const state = await lockRpc('app_lock_state');
        if (!state.enabled) return true;
        writeLockNote({ on: true });
    } catch (e) {
        return true;                     // offline, or no lock in the database yet: as before the lock existed
    }
    reloadToLock();
    return false;
}

// --- The lock screen ---
const LOCK_VIEWS = ['lock-wait', 'lock-pin', 'lock-password', 'lock-newpin'];

function showLockView(id) {
    document.getElementById('lock-screen').hidden = false;
    LOCK_VIEWS.forEach(view => { document.getElementById(view).hidden = view !== id; });
    document.querySelectorAll('.lock-error').forEach(el => { el.hidden = true; });
    const first = document.querySelector('#' + id + ' input');
    if (first) { first.value = ''; first.focus({ preventScroll: true }); }
}

function showLockError(id, message) {
    const el = document.getElementById(id);
    el.innerText = message;
    el.hidden = false;
}

// The app underneath is empty at this point; this keeps keyboards and screen readers out of it too.
function setAppInert(on) {
    document.querySelectorAll('.phone-frame > .header, .phone-frame > .content, .phone-frame > .nav-bar').forEach(el => { el.inert = on; });
}

async function openThroughLock() {
    lockGateOpen = true;
    closeDeviceCopy();                   // storage.js
    setAppInert(true);
    await checkAtGate();
}

async function checkAtGate() {
    showLockView('lock-wait');
    document.getElementById('lock-wait-text').innerText = 'Checking…';
    document.getElementById('lock-retry').hidden = true;
    try {
        // You pressed "Lock now" (or left the app) and the server may not have heard: tell it first,
        // so a quick reopen can't slip in on the old unlock.
        if (readLockNote().lockFirst) {
            await lockRpc('app_lock_lock');
            writeLockNote({ on: true });
        }
        await continueWithState(await lockRpc('app_lock_state'));
    } catch (e) {
        // Never opens anything: no answer means locked.
        document.getElementById('lock-wait-text').innerText = e.notInstalled ? 'Isar can\'t check the lock right now. Try again shortly.'
            : e.message + ' While the app lock is on, Isar needs the internet to open.';
        document.getElementById('lock-retry').hidden = false;
    }
}

async function continueWithState(state) {
    if (state.enabled && state.sign_out) return timedSignOut();
    if (state.open) return openWithState(state);
    lockState = state;
    writeLockNote({ on: true });
    dropPlainCopy();
    showPinView();
}

// The lock was turned on from another device while this one still held a readable copy. Anything
// already uploaded is removed now; a change that never uploaded waits, and is encrypted once you unlock.
function dropPlainCopy() {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored || isSealed(stored) || cloudMeta.dirtyAt) return;
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(CLOUD_META_KEY);
    } catch (e) {}
}

function showPinView() {
    const sub = document.getElementById('lock-sub');
    const dead = lockState.pin_dead === true;
    sub.innerText = dead ? LOCK_MESSAGES.pin_dead : lockState.attempts_left < 5 ? attemptsText(lockState.attempts_left) : 'Enter your PIN.';
    document.getElementById('lock-pin-entry').hidden = dead;
    document.getElementById('lock-forgot').innerText = dead ? 'Use my password' : 'Forgot PIN?';
    const face = document.getElementById('lock-face');
    face.hidden = !(lockState.passkey_count > 0 && canUsePasskeys());
    face.innerText = 'Unlock with ' + passkeyName();
    showLockView('lock-pin');
    if (!face.hidden) prepareChallenge('unlock').catch(() => {});
}

function attemptsText(left) {
    return left === 1 ? '1 try left. After that, you need your password.' : left + ' tries left.';
}

// The keypad types into the same box a keyboard does.
function pressPinKey(button) {
    const input = document.getElementById('lock-pin-input');
    const key = button.dataset.key;
    if (key === 'back') input.value = input.value.slice(0, -1);
    else if (input.value.length < 6) input.value += key;
}

async function submitLockPin(event) {
    event.preventDefault();
    const input = document.getElementById('lock-pin-input');
    const pin = input.value;
    if (!/^\d{4,6}$/.test(pin)) return showLockError('lock-error', LOCK_MESSAGES.pin_shape);
    input.value = '';                    // the PIN stays on screen and in memory no longer than needed
    await runLockStep(event.target, 'lock-error', () => unlockWith({ action: 'pin', pin: pin }));
}

async function unlockWithPasskey(button) {
    await runLockStep(button.form, 'lock-error', async () => {
        const credential = await askPasskey('unlock');
        await unlockWith({ action: 'passkey', credential: credential });
    });
}

async function unlockWith(body) {
    try {
        await callServer('/api/lock', { method: 'POST', body: Object.assign({ purpose: 'unlock' }, body) });
    } catch (e) {
        if (e.code === 'pin_dead') { lockState.pin_dead = true; showPinView(); return; }
        if (e.code === 'wrong_pin' && typeof e.attemptsLeft === 'number') {
            lockState.attempts_left = e.attemptsLeft;
            throw new Error('Wrong PIN. ' + attemptsText(e.attemptsLeft), { cause: e });
        }
        if (e.code === 'not_on') return checkAtGate();
        throw e;
    }
    await continueWithState(await lockRpc('app_lock_state'));
}

// Runs one step of the lock screen or the security pages with its button busy, and shows what went wrong.
let lockStepRunning = false;
async function runLockStep(form, errorId, step) {
    if (lockStepRunning) return;
    lockStepRunning = true;
    const button = form && form.querySelector('button[type="submit"]');
    document.getElementById(errorId).hidden = true;
    if (button) button.classList.add('loading');
    try {
        await step();
    } catch (e) {
        if (document.getElementById(errorId)) showLockError(errorId, e.message);
    } finally {
        lockStepRunning = false;
        if (button) button.classList.remove('loading');
    }
}

// --- Forgot PIN: the password, then a new PIN ---
function openForgotPin() {
    if (lockState.fresh_password && !lockState.password_wait) return showLockView('lock-newpin');     // signed in a moment ago
    document.getElementById('lock-email').innerText = AUTH_SESSION.email;
    showLockView('lock-password');
}

// Typing the password makes a new sign-in, which the database can see is fresh.
async function signInAgain(password) {
    if (!password) throw new Error('Enter your password.');
    requireSupabase();
    const { error } = await SUPABASE_CLIENT.auth.signInWithPassword({ email: AUTH_SESSION.email, password: password });
    if (error) throw friendlyAuthError(error);
}

async function submitLockPassword(event) {
    event.preventDefault();
    const input = document.getElementById('lock-password-input');
    await runLockStep(event.target, 'lock-password-error', async () => {
        await signInAgain(input.value);
        input.value = '';
        lockState = await lockRpc('app_lock_state');
        if (!lockState.enabled) return checkAtGate();
        if (lockState.password_wait) throw new Error(LOCK_MESSAGES.password_wait);
        showLockView('lock-newpin');
    });
}

// Both boxes, checked against each other here; whether the PIN is good enough is the database's call.
function readNewPin(firstId, secondId) {
    const first = document.getElementById(firstId).value, second = document.getElementById(secondId).value;
    if (!/^\d{4,6}$/.test(first)) throw new Error(LOCK_MESSAGES.pin_shape);
    if (first !== second) throw new Error('The two PINs aren\'t the same.');
    return first;
}

async function submitLockNewPin(event) {
    event.preventDefault();
    await runLockStep(event.target, 'lock-newpin-error', async () => {
        const state = await lockRpc('app_lock_reset_pin', { p_pin: readNewPin('lock-newpin-1', 'lock-newpin-2') });
        document.getElementById('lock-newpin-1').value = document.getElementById('lock-newpin-2').value = '';
        await continueWithState(state);
    });
}

function signOutFromLock() {
    showConfirmDialog('Sign out of Isar?', 'You\'ll need your password, and then your PIN or Face ID, to open it again.', 'Sign out', confirmSignOut);
}

// The timed log out: the server has already stopped answering this sign-in; this ends it here.
const SIGNED_OUT_NOTE = 'isar.signedOutBecause';
async function timedSignOut() {
    try { sessionStorage.setItem(SIGNED_OUT_NOTE, 'time'); } catch (e) {}
    await signOut();
    location.reload();
}

// Why the sign-in screen is showing, once (signin.js).
function takeSignedOutNote() {
    try {
        const note = sessionStorage.getItem(SIGNED_OUT_NOTE);
        sessionStorage.removeItem(SIGNED_OUT_NOTE);
        return note === 'time' ? 'You were signed out because you chose a timed log out. Sign in again.' : '';
    } catch (e) {
        return '';
    }
}

// --- Unlocked: open the copy on this device, then the app ---
async function importDeviceKey(base64) {
    return crypto.subtle.importKey('raw', base64ToBytes(base64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function openWithState(state) {
    const key = state.device_key ? await importDeviceKey(state.device_key) : null;
    const stored = localStorage.getItem(STORAGE_KEY);
    let text = stored;
    if (isSealed(stored)) text = key ? await unsealText(stored, key, STORAGE_KEY) : null;
    // No usable copy here (a new device, or it was removed): fetch yours first. Starting empty would
    // look like you deleted everything.
    if (text === null) {
        const row = await fetchCloudRow(AUTH_SESSION.userId).catch(e => {
            throw new Error('Isar couldn\'t fetch your data. Try again shortly.', { cause: e });
        });
        localStorage.removeItem(CLOUD_META_KEY);
        if (row) {
            text = JSON.stringify(row.data);
            localStorage.setItem(CLOUD_META_KEY, JSON.stringify({ version: row.updated_at, dirtyAt: null }));
        }
        initCloud();
    }
    const sealWith = state.enabled ? key : null;
    try {
        if (text === null) localStorage.removeItem(STORAGE_KEY);
        else if (state.enabled ? !isSealed(stored) || stored === text : text !== stored) storeCopy(sealWith ? await sealText(text, sealWith, STORAGE_KEY) : text);
    } catch (e) {
        localStorage.removeItem(STORAGE_KEY);     // the device is full: better no copy than a readable one
    }
    writeLockNote(state.enabled ? { on: true } : null);
    openDeviceCopy(text, sealWith);      // storage.js
    lockGateOpen = false;
    setAppInert(false);
    document.getElementById('lock-screen').hidden = true;
    if (state.enabled) startLockWatch(state);
    initStorage();
    openApp();                           // main.js
    await moveOldCopies(key, state.enabled);
}

// Copies from before real sign-in (cloud.js findDataFromBefore) hold money data in plain text too.
// Once they've been offered to you, or your account has accounts of its own, they're encrypted as
// well. Turning the lock off puts them back.
const OLD_COPY_PREFIX = 'isar.oldCopy.v1.';
async function moveOldCopies(key, sealing) {
    if (!key || (sealing && !cloudMeta.importOffered && !SAVED.linkedAccounts.length)) return;
    try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
        for (const name of keys) {
            if (sealing && isOldCopyKey(name)) {
                const sealed = await sealText(localStorage.getItem(name), key, name);
                localStorage.setItem(OLD_COPY_PREFIX + name, sealed);
                localStorage.removeItem(name);
            } else if (!sealing && name.startsWith(OLD_COPY_PREFIX)) {
                const original = name.slice(OLD_COPY_PREFIX.length);
                const text = await unsealText(localStorage.getItem(name), key, original);
                if (text === null) continue;                 // another person's, on a shared device
                localStorage.setItem(original, text);
                localStorage.removeItem(name);
            }
        }
    } catch (e) {
        console.warn('Could not move an old copy:', e);
    }
}

// --- While the app is open ---
let lockWatchStarted = false;
let lockUnloading = false;               // the page is reloading or moving on by itself, not being left
function startLockWatch(state) {
    lockWatching = true;
    applyLockState(state);
    if (lockWatchStarted) return;
    lockWatchStarted = true;
    ['pointerdown', 'touchstart', 'keydown', 'wheel'].forEach(type => document.addEventListener(type, noteLockActivity, { capture: true, passive: true }));
    document.addEventListener('visibilitychange', () => { if (document.hidden) lockAppLeft(); else lockAppReturned(); });
    window.addEventListener('pageshow', e => { if (e.persisted) { lockUnloading = false; lockAppReturned(); } });   // back from a bank's page
    // A reload or a move to another page says so first; leaving for another app or closing Isar doesn't.
    window.addEventListener('beforeunload', () => { lockUnloading = true; });
    // Locked in another tab: this one locks with it.
    window.addEventListener('storage', e => {
        if (lockWatching && e.key === lockNoteKeyFor(AUTH_SESSION) && /lockFirst/.test(e.newValue || '')) reloadToLock();
    });
}

// The lock was turned off on this device (security.js).
function stopLockWatch() {
    lockWatching = false;
    clearTimeout(lockTimer);
    clearTimeout(lockHideTimer);
    writeLockNote(null);
}

function applyLockState(state) {
    lockState = state;
    const ms = Math.max(0, Math.min(Number(state.expires_in_ms) || 0, Number(state.sign_out_in_ms) || 0));
    lockEndsAt = Date.now() + ms;
    lockEndsAtSteady = performance.now() + ms;
    clearTimeout(lockTimer);
    lockTimer = setTimeout(recheckLock, ms + 250);
}

function lockTimeUp() {
    return Date.now() >= lockEndsAt || performance.now() >= lockEndsAtSteady;
}

// Asks the server whether this is still unlocked. Closed, or time's up with no answer: locks.
async function recheckLock() {
    if (!lockWatching || lockClosing) return !lockClosing;
    if (lockTimeUp()) coverApp(true);
    try {
        const state = await lockRpc('app_lock_state');
        if (!lockWatching || lockClosing) return !lockClosing;
        if (state.open) {
            if (!state.enabled) { reloadToLock(); return false; }     // turned off elsewhere: start again without it
            applyLockState(state);
            coverApp(document.hidden);
            return true;
        }
    } catch (e) {
        if (!lockTimeUp()) return true;
    }
    reloadToLock();
    return false;
}

// A real tap or key. The 5-minute refresh and anything else the app does alone never comes here, so
// it can't keep Isar unlocked.
function noteLockActivity() {
    if (!lockWatching || lockClosing) return;
    if (lockTimeUp()) { recheckLock(); return; }
    const now = Date.now();
    if (Math.abs(now - lastLockTouch) < LOCK_TOUCH_EVERY_MS) return;
    lastLockTouch = now;
    lockRpc('app_lock_touch').then(state => {
        if (!lockWatching || lockClosing) return;
        if (state.open && state.enabled) applyLockState(state);
        else reloadToLock();
    }).catch(() => {});                  // offline: the time already given still counts down
}

// Leaving: everything is covered at once, so the app switcher shows no balances. With "Immediately",
// it locks too. The short wait tells leaving apart from the app reloading itself, which the
// browser reports the same way (a reloading page never gets to run the timer).
function lockAppLeft() {
    if (!lockWatching) return;
    coverApp(true);
    lockLeftAt = Date.now();
    if (lockState.idle_seconds !== 0) return;
    // "Immediately": note it on this device now, while the page still runs. An iPhone can freeze or
    // close Isar before any timer or server call, and the server on its own keeps a sign-in open for
    // up to a minute. With the note, the next opening locks first.
    if (!lockUnloading) writeLockNote({ on: true, lockFirst: true });
    lockHideTimer = setTimeout(lockNow, 250);
}

function lockAppReturned() {
    if (!lockWatching || lockClosing) return;
    clearTimeout(lockHideTimer);
    if (lockTimeUp()) { recheckLock(); return; }
    // "Immediately", but the phone froze the app before its timer ran: lock now, still covered.
    if (lockState.idle_seconds === 0 && lockLeftAt && Date.now() - lockLeftAt > 250) { lockNow(); return; }
    if (lockState.idle_seconds === 0) writeLockNote({ on: true });     // back within a blink: not left after all
    coverApp(false);
}

function coverApp(on) {
    const cover = document.getElementById('lock-cover');
    if (cover) cover.hidden = !on;
}

// Locks: uploads what's waiting (a locked sign-in can't), tells the server, then reloads.
async function lockNow() {
    if (!lockWatching || lockClosing) return;
    lockClosing = true;
    coverApp(true);
    writeLockNote({ on: true, lockFirst: true });       // even if closed halfway, the next opening locks first
    await withinTime(flushCloudUpload(), 3000).catch(() => {});
    await deviceCopySaved();
    try {
        await lockRpc('app_lock_lock', {}, 3000);
        writeLockNote({ on: true });
    } catch (e) {}
    location.reload();
}

// The server says locked: back to the lock screen. What's unsaved is on this device, encrypted.
async function reloadToLock() {
    if (lockGateOpen || lockClosing) return;
    lockClosing = true;
    coverApp(true);
    await deviceCopySaved();
    location.reload();
}

// Isar's server answered "locked" (bankconnect.js readServerReply).
function onServerLocked() {
    if (lockGateOpen || !hasLockableSession()) return;
    writeLockNote({ on: true });
    reloadToLock();
}

// Before something that a silently refused answer would make look done (dataprivacy.js).
async function stillUnlocked() {
    return lockWatching ? recheckLock() : true;
}

// Signing out (auth.js): the pass Supabase gave out stays valid for up to an hour, so it's locked too.
async function endLockedSession() {
    if (readLockNote().on !== true) return;
    try { await lockRpc('app_lock_lock', {}, 3000); } catch (e) {}
}

// --- Passkeys: Face ID, Touch ID, Windows Hello ---
function canUsePasskeys() {
    return typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials && window.isSecureContext !== false;
}

function passkeyName() {
    const agent = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/.test(agent)) return 'Face ID or Touch ID';
    if (/Macintosh/.test(agent)) return 'Touch ID';
    if (/Windows/.test(agent)) return 'Windows Hello';
    return 'fingerprint or face';
}

function base64urlToBytes(text) {
    return base64ToBytes(text.replace(/-/g, '+').replace(/_/g, '/'));
}

function bytesToBase64url(buffer) {
    return bytesToBase64(new Uint8Array(buffer)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function prepareChallenge(purpose) {
    const ready = lockChallenge;
    if (ready && ready.purpose === purpose && Date.now() - ready.at < LOCK_CHALLENGE_MS) return ready;
    const answer = await lockRpc('app_lock_challenge', { p_purpose: purpose });
    lockChallenge = Object.assign({}, answer, { purpose: purpose, at: Date.now() });
    return lockChallenge;
}

// Opens Face ID and gives back what the phone signed, for the server to check.
async function askPasskey(purpose) {
    const request = await prepareChallenge(purpose);
    lockChallenge = null;                // each number is used once
    let credential;
    try {
        credential = await navigator.credentials.get({
            publicKey: {
                challenge: base64urlToBytes(request.challenge),
                allowCredentials: request.credentials.map(id => ({ type: 'public-key', id: base64urlToBytes(id), transports: ['internal'] })),
                userVerification: 'required',
                timeout: 60000
            }
        });
    } catch (e) {
        prepareChallenge(purpose).catch(() => {});       // ready for another tap
        throw new Error(passkeyName() + ' didn\'t finish. Try again, or use your PIN.', { cause: e });
    }
    const r = credential.response;
    return {
        id: credential.id,
        response: {
            clientDataJSON: bytesToBase64url(r.clientDataJSON),
            authenticatorData: bytesToBase64url(r.authenticatorData),
            signature: bytesToBase64url(r.signature),
            userHandle: r.userHandle && r.userHandle.byteLength ? bytesToBase64url(r.userHandle) : undefined
        }
    };
}

// Makes a new passkey on this device (security.js), from a 'register' challenge.
async function createPasskey(request) {
    let credential;
    try {
        credential = await navigator.credentials.create({
            publicKey: {
                challenge: base64urlToBytes(request.challenge),
                rp: { name: 'Isar' },
                user: { id: new TextEncoder().encode(request.user), name: AUTH_SESSION.email, displayName: AUTH_SESSION.name },
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
                excludeCredentials: request.credentials.map(id => ({ type: 'public-key', id: base64urlToBytes(id) })),
                authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
                attestation: 'none',
                timeout: 60000
            }
        });
    } catch (e) {
        throw new Error(e && e.name === 'InvalidStateError' ? 'This device already has a passkey for Isar.' : passkeyName() + ' didn\'t finish. Go back and try again.', { cause: e });
    }
    return {
        id: credential.id,
        response: {
            clientDataJSON: bytesToBase64url(credential.response.clientDataJSON),
            attestationObject: bytesToBase64url(credential.response.attestationObject)
        }
    };
}
