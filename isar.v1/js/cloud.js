// cloud.js — keeps your saved data in your Isar account online (Supabase), so it's the same on
// every device and survives deleting the app.
//
// How it works:
//   - The app still saves on this device first (storage.js), so it opens instantly and works offline.
//   - About 2 seconds after a change, the whole saved bundle is uploaded to YOUR row in the
//     `user_data` table. The database rules only let you read and change your own row.
//   - On start-up, if your row was changed on another device since this one last synced, that
//     newer copy is used instead (the app reloads once to show it).
//   - If both changed (e.g. you edited offline here and online elsewhere), the two copies are
//     COMBINED (mergeSavedData): nothing either device added is thrown away. Where both changed
//     the same thing, the newer change wins.
// The demo and the sign-in screens never touch the cloud.

const CLOUD_TABLE = 'user_data';
const CLOUD_UPLOAD_DELAY_MS = 2000;

function cloudMetaKeyFor(session) {
    return 'isar.cloudSync.v1.user-' + session.userId;
}

// What this device knows about syncing:
//   version  the row's `updated_at` when this device last downloaded or uploaded it
//   dirtyAt  when the first change that hasn't been uploaded yet was made (null = all uploaded)
// All three are set by initCloud() on start-up (main.js). Null = no online copy (signed out or demo).
let CLOUD_META_KEY = null;
let cloudMeta = {};
let CLOUD_META_AT_START = {};     // as it was before this visit changed anything

function initCloud() {
    CLOUD_META_KEY = AUTH_SESSION && !AUTH_SESSION.demo ? cloudMetaKeyFor(AUTH_SESSION) : null;
    cloudMeta = CLOUD_META_KEY ? readCloudMeta(CLOUD_META_KEY) : {};
    CLOUD_META_AT_START = Object.assign({}, cloudMeta);
}

function readCloudMeta(key) {
    try {
        const meta = JSON.parse(localStorage.getItem(key));
        return meta && typeof meta === 'object' ? meta : {};
    } catch (e) {
        return {};
    }
}

let cloudReady = false;           // true once start-up has compared this device with the online copy
let cloudChanges = 0;             // counts changes, so one made during an upload isn't forgotten
let cloudUploadTimer = null;
let cloudUploading = null;        // the upload in progress, if any

function writeCloudMeta() {
    if (!CLOUD_META_KEY) return;
    try { localStorage.setItem(CLOUD_META_KEY, JSON.stringify(cloudMeta)); } catch (e) {}
}

function usesCloud() {
    return !!SUPABASE_CLIENT && !!CLOUD_META_KEY;
}

// Called by saveData() after every save. Even offline, the change is noted for later.
function noteCloudChange() {
    if (!CLOUD_META_KEY) return;
    cloudChanges++;
    if (!cloudMeta.dirtyAt) {
        cloudMeta.dirtyAt = new Date().toISOString();
        writeCloudMeta();
    }
    if (!cloudReady) return;                  // start-up compares with the online copy first
    clearTimeout(cloudUploadTimer);
    cloudUploadTimer = setTimeout(uploadToCloud, CLOUD_UPLOAD_DELAY_MS);
    setCloudStatus('saving');
}

async function uploadToCloud() {
    clearTimeout(cloudUploadTimer);
    if (!usesCloud() || !cloudReady || !cloudMeta.dirtyAt) return;
    if (cloudUploading) await cloudUploading;   // one at a time
    if (!cloudReady || !cloudMeta.dirtyAt) return;      // paused meanwhile (pauseCloudUploads), or nothing left
    const changesAtStart = cloudChanges;
    cloudUploading = (async () => {
        const { data, error } = await SUPABASE_CLIENT.from(CLOUD_TABLE)
            .upsert({ user_id: AUTH_SESSION.userId, data: SAVED, updated_at: new Date().toISOString() })
            .select('updated_at')
            .single();
        if (error) throw error;
        cloudMeta.version = data.updated_at;
        if (cloudChanges === changesAtStart) cloudMeta.dirtyAt = null;
        writeCloudMeta();
    })();
    try {
        await cloudUploading;
        setCloudStatus(cloudMeta.dirtyAt ? 'saving' : 'saved');
    } catch (e) {
        console.warn('Could not upload your data; it will try again later.', e);
        reportCloudFailure(e, 'Your changes couldn\'t be saved to your Isar account');
    } finally {
        cloudUploading = null;
    }
    if (cloudMeta.dirtyAt && cloudChanges !== changesAtStart) uploadToCloud();
}

// No internet is normal on a phone: the status line says so, and it retries later. Anything
// else means the server refused (e.g. a database rule or an outage), which used to show as
// "Offline" too, so nobody could tell. That's said once per visit in a pop-up, and stays on the
// status line. Changes are kept on this device and retried either way.
let cloudRefusalShown = false;
function isOfflineError(error) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const message = String((error && (error.message || error.details)) || error || '');
    return /failed to fetch|network|load failed|fetch failed|timed? ?out/i.test(message);
}

function reportCloudFailure(error, title) {
    if (isOfflineError(error)) return setCloudStatus('offline');
    // With the app lock on, "refused" usually just means it has locked: ask, and only complain if not.
    if (lockWatching) return recheckLock().then(open => { if (open) tellCloudRefused(title); });
    tellCloudRefused(title);
}

function tellCloudRefused(title) {
    setCloudStatus('refused');
    if (cloudRefusalShown) return;
    cloudRefusalShown = true;
    showNotice(title, 'Isar\'s server didn\'t accept them. They\'re kept on this device, and Isar keeps trying every few minutes.');
}

// Uploads anything waiting, straight away (before signing out, or when the app is closed).
async function flushCloudUpload() {
    if (cloudReady && cloudMeta.dirtyAt) await uploadToCloud();
}

async function fetchCloudRow(userId) {
    const { data, error } = await SUPABASE_CLIENT.from(CLOUD_TABLE).select('data, updated_at').eq('user_id', userId).maybeSingle();
    if (error) throw error;
    return data;              // null = nothing saved online yet
}

// Used when signing in: puts your online copy on this device before the app opens, unless this
// device has changes that never uploaded. Those are left for start-up (compareWithCloud) to
// combine with the online copy. (Before, older un-uploaded changes were overwritten here.)
async function downloadCloudDataFor(session) {
    if (!SUPABASE_CLIENT) return;
    try {
        const row = await fetchCloudRow(session.userId);
        if (!row) return;
        const meta = readCloudMeta(cloudMetaKeyFor(session));
        if (meta.dirtyAt) return;
        localStorage.setItem(savedDataKeyFor(session), JSON.stringify(row.data));
        localStorage.setItem(cloudMetaKeyFor(session), JSON.stringify({ version: row.updated_at, dirtyAt: null }));
    } catch (e) {
        console.warn('Could not download your data yet; it will be fetched when the app opens.', e);
    }
}

// On start-up (main.js): compare this device with the online copy, then keep uploading changes.
// Returns when the comparison is done (or couldn't happen, e.g. offline).
function startCloudSync() {
    if (!CLOUD_META_KEY) return Promise.resolve();
    window.addEventListener('online', keepCloudInSync);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushCloudUpload(); });
    const check = syncWithCloud();
    // After the comparison, so a newer online copy can't replace what this adds.
    check.then(() => loadServerSnapshots()).catch(e => console.warn('Could not add the server\'s daily balances:', e));
    return check;
}

// --- Daily balances recorded by Isar's server while the app was closed ---
// api/cron-daily.js saves one row a day per person in `daily_snapshots`. The database lets you
// read only your own rows, and nobody but Isar's server can write them. Once the comparison with
// the online copy is done, the days this device hasn't seen yet are loaded and merged by date
// with its own snapshots (mergeServerSnapshots, snapshots.js). They're then saved and uploaded
// like any other snapshot.
// `cloudMeta.serverSnapshotsDay` remembers the newest day loaded, so the next start only asks
// for newer ones; the first time, it asks for as far back as the graph keeps daily detail.
// Returns true when the graph got new days.
const SERVER_SNAPSHOT_TABLE = 'daily_snapshots';

async function loadServerSnapshots() {
    if (!usesCloud() || !cloudReady || cloudPaused) return false;
    const today = localISODate(new Date());
    const start = new Date();
    start.setDate(start.getDate() - SNAPSHOT_DAILY_DAYS);
    const since = cloudMeta.serverSnapshotsDay || localISODate(start);
    let rows;
    try {
        const { data, error } = await SUPABASE_CLIENT.from(SERVER_SNAPSHOT_TABLE).select('day, balances').gte('day', since).order('day');
        if (error) throw error;
        rows = Array.isArray(data) ? data : [];
    } catch (e) {
        // Not shown: the graph still works from this device's own snapshots. Tried again next start.
        console.warn('Could not load the daily balances saved by Isar\'s server; trying again next time.', e);
        return false;
    }
    if (!cloudReady || cloudPaused) return false;          // a clear or delete started meanwhile
    const merged = mergeServerSnapshots(SAVED.snapshots, rows, today);
    if (merged) {
        SAVED.snapshots = pruneSnapshots(merged);
        saveData();
        repairSnapshotRates();
        renderGraph();
        refreshActiveTab();
    }
    const newest = rows.reduce((day, row) => (row && typeof row.day === 'string' && row.day > day ? row.day : day), '');
    if (newest && newest > (cloudMeta.serverSnapshotsDay || '')) {
        cloudMeta.serverSnapshotsDay = newest;
        writeCloudMeta();
    }
    return !!merged;
}

// Anything that adds accounts by itself (bank sync) must wait for this first. Otherwise an
// online copy that wins the comparison replaces this device's data and reloads, and the
// accounts just added are lost. True when it's safe to add things.
let cloudChecking = null;
async function cloudSettled() {
    if (cloudPaused) return false;
    if (!CLOUD_META_KEY || cloudReady) return true;
    await syncWithCloud();
    return cloudReady;
}

// Every few minutes and when the internet comes back: finish whatever is waiting.
function keepCloudInSync() {
    if (!CLOUD_META_KEY || cloudPaused) return;
    if (!cloudReady) syncWithCloud();
    else uploadToCloud();
}

// One comparison at a time: callers arriving meanwhile wait for the same one.
function syncWithCloud() {
    if (!cloudChecking) cloudChecking = compareWithCloud().finally(() => { cloudChecking = null; });
    return cloudChecking;
}

async function compareWithCloud() {
    if (!usesCloud()) return setCloudStatus('offline');
    let row;
    try {
        row = await fetchCloudRow(AUTH_SESSION.userId);
    } catch (e) {
        console.warn('Could not reach your online data; using this device\'s copy for now.', e);
        return reportCloudFailure(e, 'Isar couldn\'t check your account\'s online copy');
    }
    if (cloudReady || cloudPaused) return;    // another check finished first, or uploads are paused

    // Nothing online yet: this is a new account, so upload what's here.
    if (!row) {
        // A locked sign-in sees nothing either, and that isn't a new account (lock.js).
        if (!(await checkLockOnOpen())) return;
        cloudReady = true;
        if (!cloudMeta.dirtyAt) { cloudMeta.dirtyAt = new Date().toISOString(); writeCloudMeta(); }
        await uploadToCloud();
        offerDataFromBefore();
        return;
    }

    const changedElsewhere = row.updated_at !== CLOUD_META_AT_START.version;
    const changedHere = !!CLOUD_META_AT_START.dirtyAt;
    if (changedElsewhere) {
        // Another device saved something. With nothing new here, its copy is used as it is. With
        // changes here too, the two are combined, so neither device's changes are lost (before,
        // whichever changed last replaced the other). Then the app reloads to show the result,
        // and the combined copy uploads.
        const newerHere = changedHere && new Date(CLOUD_META_AT_START.dirtyAt) > new Date(row.updated_at);
        const data = changedHere ? mergeSavedData(SAVED, row.data, newerHere) : row.data;
        try { await replaceDeviceCopy(JSON.stringify(data)); } catch (e) { warnStorageFailed(); return setCloudStatus('refused'); }
        cloudMeta = { version: row.updated_at, dirtyAt: changedHere ? new Date().toISOString() : null, importOffered: cloudMeta.importOffered, combined: changedHere || undefined };
        writeCloudMeta();
        location.reload();
        return;
    }
    cloudReady = true;
    if (cloudMeta.combined) {
        delete cloudMeta.combined;
        writeCloudMeta();
        showToast('Combined this device\'s changes with your other device\'s');
    }
    if (cloudMeta.dirtyAt) await uploadToCloud();
    else setCloudStatus('saved');
    offerDataFromBefore();
}

// --- Pausing uploads while your data is cleared or deleted (dataprivacy.js) ---
// An upload during a clear or delete would put the data straight back online. So before one,
// pauseCloudUploads() stops uploads and start-up checks and waits for any in progress. It gives
// back resume(), to call ONLY when nothing was deleted online: it restores exactly what was there
// before (uploads stay off if start-up hadn't compared with the online copy yet) and uploads any
// change made meanwhile. When something was deleted, never resume: the page reloads instead.
let cloudPaused = false;

async function pauseCloudUploads() {
    cloudPaused = true;
    if (cloudChecking) await cloudChecking.catch(() => {});
    const wasReady = cloudReady;
    cloudReady = false;
    clearTimeout(cloudUploadTimer);
    if (cloudUploading) await cloudUploading.catch(() => {});
    clearTimeout(cloudUploadTimer);
    return function resumeCloudUploads() {
        cloudPaused = false;
        cloudReady = wasReady;
        if (cloudReady && cloudMeta.dirtyAt) cloudUploadTimer = setTimeout(uploadToCloud, CLOUD_UPLOAD_DELAY_MS);
    };
}

// --- Combining two copies of your saved data ---
// `local` is this device's, `remote` the online one; `localNewer` says whose change was last.
// Nothing either copy has is dropped:
//   - accounts are matched by id; an account in both keeps the newer copy's details, with its
//     transactions combined by id and its balance history combined by date
//   - daily snapshots are combined by date
//   - for single settings (display currency, settings...), the newer copy wins
// One limit: an account removed on one device comes back if the other still has it, because a
// removal leaves no trace to compare. Showing it again is safer than losing one.
function mergeSavedData(local, remote, localNewer) {
    const newer = (localNewer ? local : remote) || {};
    const older = (localNewer ? remote : local) || {};
    const list = value => (Array.isArray(value) ? value.filter(Boolean) : []);

    const merged = Object.assign({}, older, newer);
    merged.settings = Object.assign({}, older.settings, newer.settings);
    merged.setupDone = older.setupDone === true || newer.setupDone === true;
    merged.snapshots = mergeByKey(list(older.snapshots), list(newer.snapshots), s => s.date)
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    const olderAccounts = new Map(list(older.linkedAccounts).map(a => [a.id, a]));
    const newerIds = new Set(list(newer.linkedAccounts).map(a => a.id));
    merged.linkedAccounts = list(newer.linkedAccounts).map(account => {
        const other = olderAccounts.get(account.id);
        if (!other) return account;
        const combined = Object.assign({}, other, account);
        if (Array.isArray(other.transactions) || Array.isArray(account.transactions)) {
            // Whichever copy read the bank last knows best what's still pending: the other
            // copy's pending ones are dropped, or one that has since gone through counts twice.
            const fresher = (other.txFetchedAt || 0) > (account.txFetchedAt || 0) ? other : account;
            const staler = fresher === account ? other : account;
            BANK_TX_FIELDS.forEach(field => { combined[field] = fresher[field]; });
            combined.transactions = mergeByKey(list(staler.transactions).filter(t => t.category !== 'Pending'), list(fresher.transactions), transactionKey);
        }
        if (Array.isArray(other.history) || Array.isArray(account.history)) {
            combined.history = mergeByKey(list(other.history), list(account.history), h => h.date)
                .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        }
        return combined;
    }).concat(list(older.linkedAccounts).filter(a => !newerIds.has(a.id)));
    return merged;
}

// What an account knows about its last bank read: these travel together with the list.
const BANK_TX_FIELDS = ['txFetchedAt', 'txCompleteAt', 'txTruncated', 'txError', 'txCoveredFrom', 'anchorDay',
    'txPartialFrom', 'txWholeFrom', 'txRecheckedAt'];

// Items from both lists, one per key; where both have one, `newer`'s wins (in its place).
function mergeByKey(older, newer, keyOf) {
    const newerKeys = new Set(newer.map(keyOf));
    return older.filter(item => !newerKeys.has(keyOf(item))).concat(newer);
}

// A transaction's id, or (for one without) what it is: its day, amount and description.
function transactionKey(t) {
    return t.id || [t.date, t.amount, t.description].join('|');
}

// --- Bringing over data from the old on-device accounts ---
// Before real accounts, sign-in was pretend and data was saved under a made-up id on this
// device. While your account has no accounts yet, each device that has old data offers it once
// (e.g. you created the account in Safari, then signed in on the home-screen app).
function isOldCopyKey(key) {
    return key === 'isar.savedData.v1' || /^isar\.savedData\.v1\.user-[a-z0-9]+$/.test(key);
}

function findDataFromBefore() {
    let best = null;
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            // Old ids were short letters and numbers; real accounts' ids contain dashes, and those are never offered.
            if (!isOldCopyKey(key)) continue;
            const data = JSON.parse(localStorage.getItem(key));
            const count = data && Array.isArray(data.linkedAccounts) ? data.linkedAccounts.length : 0;
            if (count && (!best || count > best.count)) best = { key: key, data: data, count: count };
        }
    } catch (e) {}
    return best;
}

// Used by "Clear all saved data": the old copies go too, so they aren't offered back afterwards.
// Other real accounts' data (ids with dashes) is never touched.
function removeDataFromBefore() {
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const key = localStorage.key(i);
            if (isOldCopyKey(key) || key.startsWith(OLD_COPY_PREFIX)) localStorage.removeItem(key);     // encrypted ones too (lock.js)
        }
    } catch (e) {}
}

function offerDataFromBefore() {
    if (cloudMeta.importOffered || SAVED.linkedAccounts.length) return;
    const found = findDataFromBefore();
    if (!found) return;
    cloudMeta.importOffered = true;           // asked once per device, whatever the answer
    writeCloudMeta();
    showConfirmDialog('Bring over your data from this phone?',
        'Isar found ' + found.count + (found.count === 1 ? ' account' : ' accounts') + ' you added before real sign-in existed. They\'ll be saved to your new account.',
        'Bring it over', async () => {
            try { await replaceDeviceCopy(JSON.stringify(Object.assign({}, found.data, { setupDone: true }))); } catch (e) { return; }
            cloudMeta.dirtyAt = new Date().toISOString();       // uploads after the reload
            writeCloudMeta();
            location.reload();
        });
}

// --- "Saved to your account" line on the Account screen ---
function setCloudStatus(status) {
    const el = document.getElementById('profile-sync');
    if (!el) return;
    el.hidden = !CLOUD_META_KEY;
    el.innerText = {
        saved: '✓ Saved to your account',
        saving: 'Saving to your account…',
        offline: 'Offline · changes upload when you\'re back online',
        refused: 'Couldn\'t save to your account · kept on this device, retrying'
    }[status] || '';
}
