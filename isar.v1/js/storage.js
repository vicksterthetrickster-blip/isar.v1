// storage.js — saving and loading (localStorage).
// Nothing here runs on load: main.js calls initStorage() first thing, which applies saved
// settings and restores your accounts.

// --- Saved data (remembered between sessions) ---
// Everything the user changes in the app is kept in the browser's localStorage
// under one key, as JSON. It survives closing and reopening the page in the same
// browser. To wipe it, use "Clear saved data" on the Connect tab.
// Bump the version in the key if the saved shape ever changes incompatibly.
// Each signed-in user (and the demo) has their own key; see savedDataKeyFor() in auth.js.
const STORAGE_KEY = savedDataKeyFor(AUTH_SESSION);

// A saved snapshot is only used if it has a date and both balances and rates.
function isValidSnapshot(s) {
    return !!s && typeof s.date === 'string' &&
        !!s.balances && typeof s.balances === 'object' &&
        !!s.rates && typeof s.rates === 'object';
}

// --- The copy on this device, encrypted while the app lock is on ---
// With the lock off, the copy is plain text in localStorage, as it always was. With the lock on
// (lock.js), it's encrypted with a key that only Isar's database has. The database hands the key over
// after you unlock, and it's kept in memory only, so after a reload the copy is unreadable again.
// That's also why Isar can't open offline while the lock is on.
let deviceKey = null;                   // the key, while unlocked (a browser CryptoKey that can't be read back out)
let deviceCopyLocked = false;           // true: the lock is on and not open yet, so nothing may be written
let deviceCopyClosed = false;           // true: the copy was replaced or removed and the page is about to reload
let openedCopy = null;                  // the decrypted copy, handed to loadSavedData() by lock.js
let sealWaiting = null;                 // the newest text still to be encrypted and saved
let sealRunning = Promise.resolve();

// The lock screen is showing: nothing may be written (lock.js).
function closeDeviceCopy() {
    deviceCopyLocked = true;
}

// Unlocked: `text` is the decrypted copy, `key` encrypts the next ones (null = the lock is off).
function openDeviceCopy(text, key) {
    deviceKey = key;
    openedCopy = text;
    deviceCopyLocked = false;
}

// The lock was just turned on (a key) or off (null): the copy here is written again to match.
// Removed first, so a readable and an encrypted copy never mix.
async function rewriteDeviceCopy(key) {
    await deviceCopySaved();
    deviceKey = key;
    localStorage.removeItem(STORAGE_KEY);
    writeDeviceCopy(JSON.stringify(SAVED));
    await deviceCopySaved();
}

function isSealed(raw) {
    return typeof raw === 'string' && raw.startsWith('{"isarSealed":');
}

function bytesToBase64(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(text);
}

function base64ToBytes(text) {
    return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

// AES-GCM: unreadable without the key, and any change to it is noticed when it's opened. Each save
// uses a new random number (iv). `label` ties the text to its place, so copies can't be swapped.
async function sealText(text, key, label) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: new TextEncoder().encode(label) }, key, new TextEncoder().encode(text));
    return JSON.stringify({ isarSealed: 1, iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(data)) });
}

// The text, or null if it can't be opened (another key, or damaged).
async function unsealText(raw, key, label) {
    try {
        const sealed = JSON.parse(raw);
        const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(sealed.iv), additionalData: new TextEncoder().encode(label) }, key, base64ToBytes(sealed.data));
        return new TextDecoder().decode(text);
    } catch (e) {
        return null;
    }
}

// A full device: the saved exchange-rate history (forex.js, the biggest thing Isar keeps besides
// your data) is only a copy of public rates that's fetched again when needed, so it's removed
// to make room and saving is tried once more.
function storeCopy(text) {
    try {
        localStorage.setItem(STORAGE_KEY, text);
    } catch (e) {
        localStorage.removeItem(FX_SERIES_KEY);
        localStorage.setItem(STORAGE_KEY, text);
    }
}

function copyNotSaved(error) {
    console.warn('Could not save app data:', error);
    warnStorageFailed();
}

// Encrypting takes a moment, so saves wait in line; only the newest one is written.
function writeDeviceCopy(text) {
    if (deviceCopyLocked || deviceCopyClosed) return;
    if (!deviceKey) {
        // The lock was turned on in another tab: never put a readable copy over the encrypted one.
        if (isSealed(localStorage.getItem(STORAGE_KEY))) return onServerLocked();     // lock.js
        try { storeCopy(text); } catch (e) { copyNotSaved(e); }
        return;
    }
    sealWaiting = text;
    sealRunning = sealRunning.then(async () => {
        if (sealWaiting === null || !deviceKey) return;
        const next = sealWaiting;
        sealWaiting = null;
        const sealed = await sealText(next, deviceKey, STORAGE_KEY);
        if (deviceCopyClosed || !deviceKey) return;       // replaced, removed or lock turned off meanwhile
        storeCopy(sealed);
    }).catch(copyNotSaved);
}

// Resolves once everything saved so far is really on the device (before locking or reloading).
function deviceCopySaved() {
    return sealRunning;
}

// Puts a different copy in its place, just before a reload: nothing is written after it.
// Throws if the device refuses.
async function replaceDeviceCopy(text) {
    const sealed = deviceKey ? await sealText(text, deviceKey, STORAGE_KEY) : text;
    localStorage.setItem(STORAGE_KEY, sealed);
    deviceCopyClosed = true;
}

function removeDeviceCopy() {
    deviceCopyClosed = true;
    sealWaiting = null;
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
}

function loadSavedData() {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        const raw = openedCopy !== null ? openedCopy : isSealed(stored) ? null : stored;
        const data = raw ? JSON.parse(raw) : {};
        return {
            linkedAccounts: Array.isArray(data.linkedAccounts) ? data.linkedAccounts : [],
            settings: data.settings && typeof data.settings === 'object' ? data.settings : {},
            displayCurrency: typeof data.displayCurrency === 'string' ? data.displayCurrency : null,
            // Daily net-worth records (see snapshots.js), same shape as HISTORY records.
            snapshots: Array.isArray(data.snapshots) ? data.snapshots.filter(isValidSnapshot) : [],
            setupDone: data.setupDone === true,     // finished the first-run setup (setup.js)
            lastSummaryDate: typeof data.lastSummaryDate === 'string' ? data.lastSummaryDate : null   // last daily summary shown
        };
    } catch (e) {
        return { linkedAccounts: [], settings: {}, displayCurrency: null, snapshots: [], setupDone: false, lastSummaryDate: null };
    }
}

// Filled in by initStorage() on start-up (main.js). Until then it's empty, never missing.
/** @type {{linkedAccounts: Array<Object>, settings: Object, displayCurrency: ?string, snapshots: Array<any>, setupDone: boolean, lastSummaryDate: ?string}} */
const SAVED = { linkedAccounts: [],settings: {}, displayCurrency: null, snapshots: [], setupDone: false, lastSummaryDate: null };

// Call after any change that should be remembered. Saves on this device straight away; for real
// accounts, cloud.js then uploads it to your account a moment later.
// If the device refuses (its storage is full, or private browsing), you're told once per visit:
// before, the change was quietly lost on the next reload.
let storageWarningShown = false;
let savedDataVersion = 0;               // goes up on every save; history.js uses it to know its memo is old
function saveData() {
    savedDataVersion++;
    writeDeviceCopy(JSON.stringify(SAVED));
    noteCloudChange();
}

function warnStorageFailed() {
    if (storageWarningShown) return;
    storageWarningShown = true;
    const online = !!getSession() && !getSession().demo;
    showNotice('This device couldn\'t save your changes',
        'Its storage is full or blocked (private browsing does this). ' +
        (online ? 'Your changes still upload to your Isar account while you\'re online, but ' : '') +
        'anything not saved will be lost when the app closes. Freeing up space on the device fixes it.');
}

// Start-up (main.js, before anything else): reads your saved data and applies it: your
// settings, your name, and your own accounts after the built-in ones.
function initStorage() {
    Object.assign(SAVED, loadSavedData());
    openedCopy = null;                  // used once
    Object.assign(USER_SETTINGS, SAVED.settings);

    // The signed-in person replaces the sample user. The demo keeps the sample user (unless its
    // name was edited in Personal details) and always shows sample data.
    if (AUTH_SESSION && AUTH_SESSION.name) {
        Object.assign(USER, { name: AUTH_SESSION.name, email: AUTH_SESSION.email, memberSince: AUTH_SESSION.memberSince || USER.memberSince });
    }
    if (AUTH_SESSION && AUTH_SESSION.demo) USER_SETTINGS.showSampleData = true;
    else if (SAVED.settings.showSampleData === undefined) USER_SETTINGS.showSampleData = false;   // real users start with only their own accounts

    // Banks the user linked in the Connect tab are added after the built-in accounts.
    // Only accounts with a valid balance and a currency the app knows are restored.
    SAVED.linkedAccounts.forEach(a => {
        if (!a || !a.id || !CURRENCY_META[a.currency] || typeof a.balance !== 'number') return;
        if (ACCOUNTS.some(x => x.id === a.id)) return;
        // Extra currencies of a Travel Money card, worked out by maths that was removed on 18 Nov
        // because it showed wrong balances. They aren't real bank accounts, so they're dropped.
        if (a.purseOf) return;
        const account = Object.assign({}, a, { userLinked: true });
        // Connected before providers were recorded: those were all Enable Banking.
        if (account.ebUid) { account.provider = 'enablebanking'; account.bankAccountId = account.ebUid; delete account.ebUid; }
        ACCOUNTS.push(account);
    });

    // "Start fresh": with sample data off, only the user's own accounts are kept.
    if (!USER_SETTINGS.showSampleData) {
        for (let i = ACCOUNTS.length - 1; i >= 0; i--) if (!ACCOUNTS[i].userLinked) ACCOUNTS.splice(i, 1);
    }
}
