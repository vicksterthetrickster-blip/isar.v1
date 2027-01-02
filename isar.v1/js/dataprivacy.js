// dataprivacy.js — Account -> Data & privacy: download a copy of your data, clear it, or delete
// your whole account. Anything that wipes data asks you to type DELETE first, so it can't happen
// from one stray tap.

// --- Confirm by typing DELETE ---
// Same pop-up as showConfirmDialog (ui.js), plus a box: the red button only works once the box
// says exactly DELETE.
const DELETE_WORD = 'DELETE';

function isDeleteTyped(text) {
    return String(text || '').trim() === DELETE_WORD;
}

function showTypedConfirm(title, message, confirmLabel, onConfirm) {
    if (isModalOpen()) return modalQueue.push(() => showTypedConfirm(title, message, confirmLabel, onConfirm));
    openModal(
        '<div>' +
            '<h3 id="modal-heading" class="sheet-title">' + escapeHTML(title) + '</h3>' +
            '<p class="sheet-text">' + escapeHTML(message) + '</p>' +
        '</div>' +
        '<label class="form-label">Type ' + DELETE_WORD + ' to confirm' +
            '<input id="typed-confirm" class="form-input" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" oninput="updateTypedConfirm()">' +
        '</label>' +
        '<div class="sheet-actions">' +
            '<button onclick="cancelConfirmDialog()" class="interactive-btn sheet-btn">Cancel</button>' +
            '<button id="typed-confirm-btn" onclick="acceptTypedConfirm()" class="interactive-btn sheet-btn danger" disabled>' + escapeHTML(confirmLabel) + '</button>' +
        '</div>', true);
    setPendingConfirm(onConfirm);
}

function updateTypedConfirm() {
    document.getElementById('typed-confirm-btn').disabled = !isDeleteTyped(document.getElementById('typed-confirm').value);
}

function acceptTypedConfirm() {
    if (!isDeleteTyped(document.getElementById('typed-confirm').value)) return;
    acceptConfirmDialog();
}

// --- Download my data ---
// One JSON file with everything Isar keeps for you: your details, settings, accounts (with their
// history and transactions), daily snapshots and, for a real account, the bank connections and
// the daily balances (daily_snapshots, api/cron-daily.js) Isar's server keeps. The provider's own
// session reference is left out: it's a key to the bank connection, not information about you.
const EXPORT_CONNECTION_COLUMNS = 'provider, bank_name, bank_country, accounts, valid_until, created_at';
const EXPORT_DAILY_COLUMNS = 'day, balances, totals, accounts_read, accounts_failed, needs_reapproval, created_at';

function buildDataExport(now, bankConnections, serverDailyBalances) {
    return {
        exportedAt: new Date(now).toISOString(),
        app: 'Isar',
        version: APP_VERSION,
        user: { name: USER.name, email: USER.email, memberSince: USER.memberSince },
        settings: Object.assign({}, USER_SETTINGS),
        displayCurrency: SAVED.displayCurrency,
        accounts: accountsForSaving(),
        snapshots: SAVED.snapshots,
        bankConnections: bankConnections,
        serverDailyBalances: serverDailyBalances
    };
}

// One of your own tables, for the export (the database only hands over your own rows).
async function readMyRows(table, columns, what) {
    const session = getSession();
    if (!session || session.demo) return [];
    if (!SUPABASE_CLIENT) return 'Couldn\'t be read: offline';
    try {
        const { data, error } = await SUPABASE_CLIENT.from(table).select(columns);
        if (error) throw error;
        return data || [];
    } catch (e) {
        console.warn('Could not read ' + what + ' for the export:', e);
        return 'Couldn\'t be read: check your connection and download again';
    }
}

async function downloadMyData() {
    const [connections, daily] = await Promise.all([
        readMyRows('bank_connections', EXPORT_CONNECTION_COLUMNS, 'bank connections'),
        readMyRows(SERVER_SNAPSHOT_TABLE, EXPORT_DAILY_COLUMNS, 'daily balances')
    ]);
    const data = buildDataExport(Date.now(), connections, daily);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'isar-data-' + localISODate(new Date()) + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(typeof data.bankConnections === 'string' || typeof data.serverDailyBalances === 'string'
        ? 'Downloaded, without what\'s saved online (offline)' : 'Your data is downloading');
}

// --- Clear saved data ---
// For a real account this clears the ONLINE copy too: otherwise the online copy would quietly
// come back (or worse, the next change would upload an empty bundle over it on every device).
// The demo only ever lives on this device, so it just clears that.
function resetSavedData() {
    const real = getSession() && !getSession().demo;
    showTypedConfirm('Clear all saved data?',
        real ? 'Accounts, history and settings are deleted from your Isar account, on every device. Your sign-in, your bank connections and the daily balances Isar\'s server records for them stay (Delete my account removes those). This can\'t be undone.'
             : 'Linked banks, history and settings go back to the defaults.',
        'Clear', async () => {
        if (real) {
            if (isOffline()) return showToast('You\'re offline. Try again when you\'re connected');
            // A locked sign-in's delete isn't refused out loud: it just deletes nothing (lock.js).
            if (!(await stillUnlocked())) return;
            const resumeUploads = await pauseCloudUploads();
            try {
                const { error } = await SUPABASE_CLIENT.from(CLOUD_TABLE).delete().eq('user_id', getSession().userId);
                if (error) throw error;
            } catch (e) {
                // One row in one table: the delete either happened or it didn't, and an error
                // means it didn't. So saving carries on exactly as before.
                console.warn('Could not clear the online copy:', e);
                resumeUploads();
                return showToast('Couldn\'t clear your account data. Check your connection');
            }
            try { localStorage.removeItem(CLOUD_META_KEY); } catch (e) {}
            removeDataFromBefore();     // old pretend-sign-in copies on this device go too (cloud.js)
        }
        removeDeviceCopy();         // storage.js
        clearLogoStore();
        forgetFxSeries();           // forex.js: the saved rate history lists your currencies
        forgetBankCountry();        // bankconnect.js
        location.reload();
    });
}

function isOffline() {
    return !SUPABASE_CLIENT || (typeof navigator !== 'undefined' && navigator.onLine === false);
}

// --- Delete my account ---
// Isar's server (api/delete-account.js) deletes your rows and your sign-in. Then everything on
// this device goes too, and the app goes back to the welcome screen.
function openDeleteAccount() {
    const session = getSession();
    if (!session || session.demo) {
        return showNotice('Not in the demo', 'The demo keeps nothing online. "Clear saved data" resets it on this device.');
    }
    showTypedConfirm('Delete your Isar account?',
        'Your sign-in, accounts, history, settings and bank connections are deleted from Isar, on every device. ' +
        'European banks are asked to close Isar\'s read-only access too; you can check it in your bank\'s app. ' +
        'This can\'t be undone. Download your data first if you want a copy.',
        'Delete account', deleteMyAccount);
}

// What a failed delete means for this device (the server's answer says which):
//   'nothing-deleted'  it refused before deleting anything (a 4xx, a 503, or code nothing_deleted):
//                      saving carries on exactly as before
//   'data-deleted'     your data is gone and only your sign-in is left (code rows_deleted): this
//                      device is cleared and signed out, as when it all works
//   'unknown'          anything else (the connection dropped mid-way, or only some data went):
//                      uploads stay paused until the app is next opened, so nothing deleted online
//                      is put back, and your data stays on this device
function deleteOutcome(error) {
    if (error && error.code === 'rows_deleted') return 'data-deleted';
    const status = error && error.status;
    if (error && (error.code === 'nothing_deleted' || status === 503 || (status >= 400 && status < 500))) return 'nothing-deleted';
    return 'unknown';
}

async function deleteMyAccount() {
    if (isOffline()) return showToast('You\'re offline. Try again when you\'re connected');
    showToast('Deleting your account…');
    const resumeUploads = await pauseCloudUploads();
    try {
        await callServer('/api/delete-account', { method: 'POST', body: { confirm: DELETE_WORD } });
    } catch (e) {
        const outcome = deleteOutcome(e);
        if (outcome === 'data-deleted') {
            await forgetThisDevice();
            showNotice('Your data was deleted', e.message + ' Email the address in Privacy & terms and it will be removed by hand.');
            modalQueue.push(() => location.reload());       // after the notice is closed
            return;
        }
        if (outcome === 'nothing-deleted') resumeUploads();
        return showNotice('Couldn\'t delete your account', e.message +
            (outcome === 'unknown' ? ' Isar has stopped saving to your account until you open the app again, so nothing deleted comes back.' : ''));
    }
    await forgetThisDevice();
    location.reload();
}

// Everything about you on this device goes, and you're signed out here.
async function forgetThisDevice() {
    removeDeviceCopy();             // storage.js
    try { if (CLOUD_META_KEY) localStorage.removeItem(CLOUD_META_KEY); } catch (e) {}
    writeLockNote(null);            // lock.js
    removeDataFromBefore();
    clearLogoStore();
    forgetFxSeries();               // forex.js: the saved rate history lists your currencies
    forgetBankCountry();            // bankconnect.js
    if (SUPABASE_CLIENT) {
        try { await SUPABASE_CLIENT.auth.signOut({ scope: 'local' }); } catch (e) {}
    }
    writeSession(null);
}
