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

function loadSavedData() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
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
// A full device: the saved exchange-rate history (forex.js, the biggest thing Isar keeps besides
// your data) is only a copy of public rates that's fetched again when needed, so it's removed
// to make room and saving is tried once more.
function saveData() {
    savedDataVersion++;
    const text = JSON.stringify(SAVED);
    try {
        localStorage.setItem(STORAGE_KEY, text);
    } catch (e) {
        try {
            localStorage.removeItem(FX_SERIES_KEY);
            localStorage.setItem(STORAGE_KEY, text);
        } catch (again) {
            console.warn('Could not save app data:', again);
            warnStorageFailed();
        }
    }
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
