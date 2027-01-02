// security.js — Account -> Security: turning the app lock on and off, the PIN, Face ID, auto-lock,
// timed log out, "Lock now" and signing out other devices.
//
// These pages only ask. Every change is made by the database (supabase/migrations/
// 20270102000000_app_lock.sql), which refuses it without a fresh proof that it's you: your password
// to turn the lock on, your PIN or Face ID for everything after that. So someone who grabs your phone
// while Isar is open still can't switch the lock off. How locking itself works is in lock.js.

const IDLE_CHOICES = [[0, 'Immediately'], [60, 'After 1 minute'], [300, 'After 5 minutes'], [900, 'After 15 minutes']];
const LOGOUT_CHOICES = [[43200, 'After 12 hours'], [86400, 'After 1 day'], [604800, 'After 7 days'], [2592000, 'After 30 days']];

const SECURITY_HONEST_NOTE = 'No lock stops everything. This one doesn\'t help against someone who knows your password, or your phone\'s passcode if you use Face ID, or against harmful software on your device.';

function choiceOptionsHTML(choices, selected) {
    return choices.map(c => '<option value="' + c[0] + '"' + (c[0] === selected ? ' selected' : '') + '>' + c[1] + '</option>').join('');
}

function securityRowHTML(icon, title, sub, onclick, extra) {
    return '<div class="settings-row" role="button" tabindex="0" onclick="' + onclick + '"' + (extra || '') + '>' +
        '<span class="row-label"><span class="row-icon">' + icon + '</span><span>' + escapeHTML(title) + (sub ? '<small class="row-sub">' + escapeHTML(sub) + '</small>' : '') + '</span></span>' +
        '<span class="row-value">›</span></div>';
}

function pinInputHTML(id, label, autocomplete) {
    return '<label class="form-label">' + escapeHTML(label) +
        '<input id="' + id + '" class="form-input" type="password" inputmode="numeric" autocomplete="' + (autocomplete || 'off') + '" maxlength="12"></label>';
}

async function openSecurity() {
    if (getSession().demo) {
        return openInfoScreen('Security', '<p class="info-text">The app lock isn\'t available in the demo: the demo only has made-up data, and nothing of yours to protect. Create an account to use a PIN and Face ID.</p>');
    }
    openInfoScreen('Security', '<div id="security-page"><p class="info-note">Loading…</p></div>');
    let state, ready;
    try {
        [state, ready] = await Promise.all([lockRpc('app_lock_state'), callServer('/api/lock').then(answer => answer.ready === true)]);
    } catch (e) {
        state = null;
        ready = false;
        if (!e.notInstalled && e.status !== 404) return fillSecurityPage('<p class="info-note">' + escapeHTML(e.message) + '</p>');
    }
    // Locked meanwhile, or turned on from another device or tab: to the lock screen.
    if (state && state.enabled && (!state.open || !lockWatching)) return onServerLocked();
    if (state && state.enabled) applyLockState(state);
    if (!state || (!state.enabled && !ready)) return fillSecurityPage(unavailableHTML() + otherDevicesHTML());
    fillSecurityPage(state.enabled ? lockOnHTML(state) : lockOffHTML() + otherDevicesHTML());
}

// The page may have been closed, or another opened, while the server answered.
function fillSecurityPage(html) {
    const page = document.getElementById('security-page');
    if (page) page.innerHTML = '<div class="security-list">' + html + '</div>';
}

function unavailableHTML() {
    return '<div class="card"><strong>App lock</strong><p class="info-text">Not available yet. Isar\'s server needs an update before a PIN and Face ID can be switched on.</p></div>';
}

function otherDevicesHTML() {
    return '<div class="settings-group">' + securityRowHTML('📱', 'Sign out other devices', 'Everywhere except here', 'askSignOutOthers()') + '</div>';
}

function lockOffHTML() {
    return '<div class="card"><strong>App lock is off</strong>' +
        '<p class="info-text">Ask for a PIN or Face ID each time Isar opens. Isar\'s server does the checking, so your balances stay locked even if someone changes the app on this device.</p>' +
        '<p class="info-text">With the lock on, Isar needs the internet to open: the copy on this device is encrypted, and only the server can unlock it.</p>' +
        '<button class="auth-btn primary" onclick="openTurnOnLock()">Turn on</button></div>' +
        '<p class="info-note">' + SECURITY_HONEST_NOTE + '</p>';
}

function lockOnHTML(state) {
    const passkeys = Array.isArray(state.passkeys) ? state.passkeys : [];
    return '<div class="settings-group">' +
            securityRowHTML('🔒', 'Lock now', 'Close Isar behind your PIN', 'lockNow()') +
            securityRowHTML('🔢', 'Change PIN', '', 'openChangePin()') +
        '</div>' +
        '<div><div class="section-label">Face ID and passkeys</div><div class="settings-group">' +
            passkeys.map(p => securityRowHTML('👤', p.name, 'Added ' + localDayLabel(Date.parse(p.created_at)) + ' · tap to remove', 'askRemovePasskey(this)', ' data-id="' + escapeHTML(p.id) + '"')).join('') +
            (canUsePasskeys() ? securityRowHTML('➕', 'Add ' + passkeyName(), 'On this device', 'startAddPasskey()')
                : '<div class="settings-row" style="cursor: default;"><span class="row-label">This browser can\'t use passkeys</span></div>') +
        '</div></div>' +
        '<div><div class="section-label">Locking by itself</div><div class="settings-group">' +
            '<label class="settings-row security-choice">Auto-lock<select class="form-select" onchange="changeLockTime(\'idle\', this.value)">' + choiceOptionsHTML(IDLE_CHOICES, state.idle_seconds) + '</select></label>' +
            '<label class="settings-row security-choice">Timed log out<select class="form-select" onchange="changeLockTime(\'logout\', this.value)">' + choiceOptionsHTML(LOGOUT_CHOICES, state.max_session_seconds) + '</select></label>' +
        '</div></div>' +
        '<p class="info-note">Auto-lock counts from your last tap. "Immediately" locks when you leave Isar, or after 1 minute without a tap. Timed log out counts from when you signed in, and asks for your password again.</p>' +
        otherDevicesHTML() +
        '<div class="settings-group">' + securityRowHTML('🔓', 'Turn off app lock', '', 'startTurnOffLock()') + '</div>' +
        '<p class="info-note">' + SECURITY_HONEST_NOTE + '</p>';
}

// --- Turning it on ---
function openTurnOnLock() {
    if (!window.crypto || !crypto.subtle) return showNotice('This browser can\'t use the app lock', 'It can\'t encrypt the copy of your data on this device. Open Isar at its normal https address in an up-to-date browser.');
    openInfoScreen('Turn on app lock',
        '<form class="info-form" onsubmit="submitTurnOnLock(event)" novalidate>' +
            '<label class="form-label">Your Isar password<input id="lock-on-password" class="form-input" type="password" autocomplete="current-password"></label>' +
            pinInputHTML('lock-on-pin-1', 'Choose a PIN (6 to 12 digits)') +
            pinInputHTML('lock-on-pin-2', 'Type the PIN again') +
            '<label class="form-label">Auto-lock<select id="lock-on-idle" class="form-select">' + choiceOptionsHTML(IDLE_CHOICES, 300) + '</select></label>' +
            '<label class="form-label">Timed log out<select id="lock-on-logout" class="form-select">' + choiceOptionsHTML(LOGOUT_CHOICES, 604800) + '</select></label>' +
            '<p class="auth-error" id="security-error" role="alert" hidden></p>' +
            '<button class="auth-btn primary" type="submit">Turn on</button>' +
            '<p class="info-note">Don\'t use your phone\'s passcode or a birthday. Your other devices lock straight away. Forgot the PIN later? Your password lets you choose a new one.</p>' +
        '</form>', openSecurity);
}

async function submitTurnOnLock(event) {
    event.preventDefault();
    const value = id => document.getElementById(id).value;
    await runLockStep(event.target, 'security-error', async () => {
        const pin = readNewPin('lock-on-pin-1', 'lock-on-pin-2');
        const idle = Number(value('lock-on-idle')), logout = Number(value('lock-on-logout'));
        await flushCloudUpload();
        await signInAgain(value('lock-on-password'));
        const state = await lockRpc('app_lock_setup', { p_pin: pin, p_idle_seconds: idle, p_max_session_seconds: logout });
        writeLockNote({ on: true });     // from here on this device opens at the lock screen, whatever happens next
        await encryptDeviceCopy(state);
        startLockWatch(state);
        showToast('App lock is on');
        openSecurity();
    });
}

// Replaces the readable copy on this device with an encrypted one.
async function encryptDeviceCopy(state) {
    const key = await importDeviceKey(state.device_key);
    await rewriteDeviceCopy(key);        // storage.js; saves from now on are encrypted too
    if (!isSealed(localStorage.getItem(STORAGE_KEY))) {
        // Couldn't be encrypted (the device is full): better no copy than a readable one. It's online.
        localStorage.removeItem(STORAGE_KEY);
        if (!cloudMeta.dirtyAt) localStorage.removeItem(CLOUD_META_KEY);
    }
    await moveOldCopies(key, true);
}

// --- "Confirm it's you": the PIN or Face ID again, before any change ---
let proofThen = null;

function askForProof(reason, then) {
    proofThen = then;
    const face = lockState && lockState.passkey_count > 0 && canUsePasskeys();
    openInfoScreen('Confirm it\'s you',
        '<form class="info-form" onsubmit="submitProofPin(event)" novalidate>' +
            '<p class="info-text">' + escapeHTML(reason) + '</p>' +
            pinInputHTML('proof-pin', 'Your PIN') +
            '<p class="auth-error" id="security-error" role="alert" hidden></p>' +
            '<button class="auth-btn primary" type="submit">Continue</button>' +
            (face ? '<button class="auth-btn secondary" type="button" onclick="proveWithPasskey(this)">Use ' + passkeyName() + '</button>' : '') +
        '</form>', openSecurity);
    document.getElementById('proof-pin').focus({ preventScroll: true });
    if (face) prepareChallenge('settings').catch(() => {});
}

async function submitProofPin(event) {
    event.preventDefault();
    const input = document.getElementById('proof-pin');
    const pin = input.value;
    await runLockStep(event.target, 'security-error', async () => {
        if (!/^\d{6,12}$/.test(pin)) throw new Error(LOCK_MESSAGES.pin_shape);
        input.value = '';
        await prove({ action: 'pin', pin: pin });
    });
}

async function proveWithPasskey(button) {
    await runLockStep(button.form, 'security-error', async () => prove({ action: 'passkey', credential: await askPasskey('settings') }));
}

async function prove(body) {
    try {
        await callServer('/api/lock', { method: 'POST', body: Object.assign({ purpose: 'settings' }, body) });
    } catch (e) {
        if (e.code === 'wrong_pin' && typeof e.attemptsLeft === 'number') throw new Error('Wrong PIN. ' + attemptsText(e.attemptsLeft), { cause: e });
        throw e;
    }
    const then = proofThen;
    proofThen = null;
    if (then) await then();
}

// --- Changing things ---
function changeLockTime(which, value) {
    const args = which === 'idle' ? { p_idle_seconds: Number(value) } : { p_max_session_seconds: Number(value) };
    askForProof(which === 'idle' ? 'To change when Isar locks by itself.' : 'To change when Isar signs you out.', async () => {
        applyLockState(await lockRpc('app_lock_change', args));
        showToast('Saved');
        openSecurity();
    });
}

function openChangePin() {
    askForProof('To choose a new PIN.', async () => {
        openInfoScreen('Change PIN',
            '<form class="info-form" onsubmit="submitChangePin(event)" novalidate>' +
                pinInputHTML('new-pin-1', 'New PIN (6 to 12 digits)') +
                pinInputHTML('new-pin-2', 'Type the new PIN again') +
                '<p class="auth-error" id="security-error" role="alert" hidden></p>' +
                '<button class="auth-btn primary" type="submit">Save new PIN</button>' +
            '</form>', openSecurity);
        document.getElementById('new-pin-1').focus({ preventScroll: true });
    });
}

async function submitChangePin(event) {
    event.preventDefault();
    await runLockStep(event.target, 'security-error', async () => {
        applyLockState(await lockRpc('app_lock_change', { p_pin: readNewPin('new-pin-1', 'new-pin-2') }));
        showToast('Your PIN has been changed');
        openSecurity();
    });
}

let newPasskeyRequest = null;
function startAddPasskey() {
    askForProof('To add ' + passkeyName() + ' on this device.', async () => {
        newPasskeyRequest = await lockRpc('app_lock_challenge', { p_purpose: 'register' });
        openInfoScreen('Add ' + passkeyName(),
            '<form class="info-form" onsubmit="submitAddPasskey(event)" novalidate>' +
                '<p class="info-text">Your face or fingerprint never leaves your device, and Isar never sees it. Your device only tells Isar\'s server, in a way that can\'t be faked, that it was you. Anyone who knows this device\'s passcode may be able to use it too.</p>' +
                '<p class="auth-error" id="security-error" role="alert" hidden></p>' +
                '<button class="auth-btn primary" type="submit">Continue</button>' +
            '</form>', openSecurity);
    });
}

async function submitAddPasskey(event) {
    event.preventDefault();
    await runLockStep(event.target, 'security-error', async () => {
        const request = newPasskeyRequest;
        newPasskeyRequest = null;        // works once
        if (!request) throw new Error(LOCK_MESSAGES.proof_needed);
        const credential = await createPasskey(request);
        await callServer('/api/lock', { method: 'POST', body: { action: 'add-passkey', name: thisDeviceName(), credential: credential } });
        showToast(passkeyName() + ' added');
        openSecurity();
    });
}

function thisDeviceName() {
    const match = /iPhone|iPad|Android|Macintosh|Windows/.exec(navigator.userAgent || '');
    return match ? { Macintosh: 'Mac', Windows: 'Windows computer', Android: 'Android phone' }[match[0]] || match[0] : 'This device';
}

function askRemovePasskey(row) {
    const id = row.dataset.id;
    askForProof('To remove this passkey from Isar. Your PIN keeps working.', async () => {
        applyLockState(await lockRpc('app_lock_remove_passkey', { p_id: id }));
        showToast('Passkey removed');
        openSecurity();
    });
}

function startTurnOffLock() {
    askForProof('To turn the app lock off. Isar will then open without a PIN, and keep a readable copy of your data on this device so it works offline.', async () => {
        const state = await lockRpc('app_lock_disable');
        const key = deviceKey;
        stopLockWatch();                 // lock.js
        await rewriteDeviceCopy(null);   // storage.js
        await moveOldCopies(key, state.enabled);
        showToast('App lock is off');
        openSecurity();
    });
}

// --- Other devices ---
function askSignOutOthers() {
    showConfirmDialog('Sign out other devices?', 'Every other phone, computer and browser signed in to your Isar account is signed out. This one stays signed in.' +
        (lockWatching ? '' : ' It can take up to an hour to reach them all.'), 'Sign out others', async () => {
        try {
            if (lockWatching) await lockRpc('app_lock_lock_others');      // works at once; the sign-out below follows
            requireSupabase();
            const { error } = await SUPABASE_CLIENT.auth.signOut({ scope: 'others' });
            if (error) throw friendlyAuthError(error);
            showToast('Your other devices are signed out');
        } catch (e) {
            showNotice('Couldn\'t sign out your other devices', e.message);
        }
    });
}
