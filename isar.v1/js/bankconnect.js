// bankconnect.js — connecting a real bank from inside Isar, read-only.
//
// The three steps, from the app's side:
//   1. You pick your bank         -> openBankConnect(), startBankConnect()
//   2. You approve at the bank    -> you leave Isar, then come back with a code
//   3. Isar saves it and syncs    -> finishBankConnect(), syncConnectedBanks()
//
// Isar never sees your bank password: you type it on the bank's own website. What comes
// back is a limited pass that can only READ the accounts you approved, and the server
// files it under YOUR Isar account only (see api/bank-complete.js).

// The bank's one-time code waits here until you're signed in. The bank may send you back to a
// different browser than the one you left from (on iPhone: Safari instead of the home-screen
// app), where you may need to sign in first. The server-signed `state` travels with it and
// proves which Isar account started the connection (api/bank-complete.js checks it).
const BANK_RETURN_KEY = 'isar.pendingBankReturn';
const BANK_RETURN_MAX_AGE_MS = 25 * 60 * 1000;    // the server's ticket lasts 30 minutes
const BANK_COUNTRY_KEY = 'isar.bankCountry';      // the country last picked in "Connect a bank"

// Countries Isar can connect today (Enable Banking covers Europe; BankSync covers Australia,
// for the owner only: anyone else picking Australia is told it isn't available).
const BANK_COUNTRIES = [
    ['AU', '🇦🇺 Australia'], ['ES', '🇪🇸 Spain'], ['GB', '🇬🇧 United Kingdom'], ['IE', '🇮🇪 Ireland'], ['LT', '🇱🇹 Lithuania'],
    ['FR', '🇫🇷 France'], ['DE', '🇩🇪 Germany'], ['IT', '🇮🇹 Italy'], ['PT', '🇵🇹 Portugal'],
    ['NL', '🇳🇱 Netherlands'], ['FI', '🇫🇮 Finland'], ['SE', '🇸🇪 Sweden'], ['NO', '🇳🇴 Norway'],
    ['DK', '🇩🇰 Denmark'], ['PL', '🇵🇱 Poland'], ['BE', '🇧🇪 Belgium'], ['AT', '🇦🇹 Austria']
];

// The phone's time zone says which country you're in right now, which is what matters for
// local banks (an Australian phone in Madrid should see Spanish banks).
const TIMEZONE_COUNTRY = {
    'Europe/Madrid': 'ES', 'Atlantic/Canary': 'ES', 'Africa/Ceuta': 'ES', 'Europe/London': 'GB',
    'Europe/Dublin': 'IE', 'Europe/Vilnius': 'LT', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE',
    'Europe/Rome': 'IT', 'Europe/Lisbon': 'PT', 'Atlantic/Madeira': 'PT', 'Atlantic/Azores': 'PT',
    'Europe/Amsterdam': 'NL', 'Europe/Helsinki': 'FI', 'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO',
    'Europe/Copenhagen': 'DK', 'Europe/Warsaw': 'PL', 'Europe/Brussels': 'BE', 'Europe/Vienna': 'AT',
    'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Australia/Brisbane': 'AU', 'Australia/Perth': 'AU',
    'Australia/Adelaide': 'AU', 'Australia/Hobart': 'AU', 'Australia/Darwin': 'AU'
};

function guessBankCountry() {
    try {
        const saved = localStorage.getItem(BANK_COUNTRY_KEY);
        if (BANK_COUNTRIES.some(c => c[0] === saved)) return saved;
    } catch (e) {}
    try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (TIMEZONE_COUNTRY[zone]) return TIMEZONE_COUNTRY[zone];
    } catch (e) {}
    return 'ES';
}

let bankConnectCountry = guessBankCountry();
let bankSyncRunning = null;      // the read in progress, if any; a second caller waits for the same one
// Coming back to the app re-reads your banks, but not if that happened in the last 5 minutes:
// every read is a request to Isar's server and the bank. The 5-minute timer (main.js) and
// pull-to-refresh on Home still read them whenever they run. Starting a bank connection always
// allows the next read, so a bank you just approved shows up straight away.
const BANK_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
let lastBankSyncAt = 0;             // when the server last answered a bank read (ms)
let bankConnectStartedAt = 0;       // when this visit last sent you off to approve a bank (ms)

function bankSyncDue(lastSyncAt, connectStartedAt, now) {
    return connectStartedAt > lastSyncAt || now - lastSyncAt >= BANK_SYNC_COOLDOWN_MS;
}

function syncConnectedBanksIfDue() {
    if (bankSyncDue(lastBankSyncAt, bankConnectStartedAt, Date.now())) syncConnectedBanks();
}

// Back in the app (main.js): "Updated 2h ago" is drawn again straight away, so it's right even
// when no read is due yet or you're offline; then the banks are read if one is due.
function appReturned() {
    renderAccountRows();
    renderBalanceFreshness();
    syncConnectedBanksIfDue();
}

// A balance's read time (balanceAt) changes on every read. It's kept in memory each time, but
// only counts as a change worth saving (and uploading) when the saved one is this old, so an
// unchanged balance doesn't re-upload your data every 5 minutes.
const BALANCE_AT_SAVE_MS = 6 * 60 * 60 * 1000;

function noteBalanceRead(account, now) {
    const due = !(typeof account.balanceAt === 'number' && now - account.balanceAt < BALANCE_AT_SAVE_MS);
    account.balanceAt = now;
    return due;
}
const bankListCache = {};          // country -> the request for its bank list (fetched once per visit)
let searchBankList = null;         // the real banks the Add tab and setup searches look through

// The provider supplies a logo for every bank; logos.js styles it like every other logo.
function connectableBankIcon(bank, size) {
    return bankIconHTML({ name: bank.name, color: '#1E1E24', logoUrl: bank.logo }, size);
}

// The pass proving who you are, which the server checks with Supabase before doing anything.
async function getAccessToken() {
    if (!SUPABASE_CLIENT) return null;
    try {
        const { data } = await SUPABASE_CLIENT.auth.getSession();
        return data.session ? data.session.access_token : null;
    } catch (e) {
        return null;
    }
}

// A bank can be slow, but one slow answer mustn't hold up every other sync forever.
const SERVER_TIMEOUT_MS = 25000;

function serverTimeoutSignal() {
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(SERVER_TIMEOUT_MS);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), SERVER_TIMEOUT_MS);
    return controller.signal;
}

// fetch() with the time limit. A network failure stays a TypeError (callers treat that as
// "offline, try later"); running out of time becomes a plain message.
async function fetchWithTimeout(path, options) {
    try {
        return await fetch(path, Object.assign({ signal: serverTimeoutSignal() }, options));
    } catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error('Isar\'s server took too long to answer. Try again in a minute.', { cause: e });
        throw e;
    }
}

// The server's answer, or an error in plain words. Checks the status BEFORE reading the body,
// and copes with a reply that isn't JSON (e.g. a hosting error page).
async function readServerReply(reply) {
    const data = await reply.json().catch(() => null);
    if (reply.ok && data && data.ok) return data;
    const error = new Error(serverReplyMessage(reply, data));
    error.status = reply.status;                       // lets a caller tell "nothing happened" from a part-done job
    if (data && typeof data.code === 'string') error.code = data.code;
    if (data && typeof data.attemptsLeft === 'number') error.attemptsLeft = data.attemptsLeft;      // a wrong PIN (api/lock.js)
    if (error.code === 'locked') onServerLocked();     // the app lock closed meanwhile: back to the lock screen (lock.js)
    throw error;
}

function serverReplyMessage(reply, data) {
    if (data && typeof data.error === 'string' && data.error) return data.error;
    if (reply.status === 401) return 'Sign in to Isar first.';
    if (reply.status === 503) return 'Couldn\'t check your sign-in. Try again shortly.';     // not "signed out": that's 401
    if (reply.ok) return 'Isar\'s server sent an answer it couldn\'t read. Try again later.';
    return 'Isar\'s server had a problem (' + reply.status + '). Try again later.';
}

async function callServer(path, options = {}) {
    const token = await getAccessToken();
    if (!token) throw new Error('Sign in to Isar first.');
    const reply = await fetchWithTimeout(path, {
        method: options.method || 'GET',
        headers: {
            authorization: 'Bearer ' + token,
            ...(options.body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        cache: 'no-store'
    });
    return readServerReply(reply);
}


// --- Step 1: pick a bank ---
function openBankConnect() {
    if (getSession() && getSession().demo) return showToast('Connecting banks needs a real account');
    openInfoScreen('Connect a bank',
        '<p class="info-note" style="text-align: left;">Pick your bank. You\'ll approve <strong>read-only</strong> access on the bank\'s own website — Isar never sees your password and can never move money.</p>' +
        '<div id="bank-problems"></div>' +      // problems from the last sync (renderBankProblems)
        '<label class="form-label">Country<select id="bank-country" class="form-select" onchange="pickBankCountry(this.value)">' +
            BANK_COUNTRIES.map(c => '<option value="' + c[0] + '"' + (c[0] === bankConnectCountry ? ' selected' : '') + '>' + c[1] + '</option>').join('') +
        '</select></label>' +
        '<input class="auth-input" id="bank-filter" type="search" placeholder="Search banks" aria-label="Search banks" oninput="renderBankChoices()" autocomplete="off">' +
        '<div id="bank-choices" class="setup-list"><p class="info-note">Loading banks…</p></div>');
    renderBankProblems();
    loadBanksForCountry(bankConnectCountry);
}

let bankChoices = [];

// Each bank comes with the provider that connects it; the server picks it by country.
// The sign-in pass goes along because some lists are private (Australia lists the owner's own
// BankSync banks, so the server checks who's asking).
function fetchBankList(country) {
    if (!bankListCache[country]) {
        bankListCache[country] = getAccessToken()
            .then(token => fetchWithTimeout('/api/banks?country=' + country, {
                cache: 'no-store',
                headers: token ? { authorization: 'Bearer ' + token } : {}
            }))
            .then(readServerReply)
            .then(data => data.banks || [])
            .catch(error => { throw error instanceof TypeError ? new Error('Couldn\'t load banks. Check your internet connection.') : error; })
            .catch(error => { delete bankListCache[country]; throw error; });
    }
    return bankListCache[country];
}

// Sign-out, "Clear saved data" and "Delete my account" (auth.js, dataprivacy.js) forget the
// country too: it says where you bank.
function forgetBankCountry() {
    try { localStorage.removeItem(BANK_COUNTRY_KEY); } catch (e) {}
}

// Picking a country also points the Add tab search at it, and is remembered.
function pickBankCountry(country) {
    try { localStorage.setItem(BANK_COUNTRY_KEY, country); } catch (e) {}
    searchBankList = null;
    loadBanksForCountry(country);
}

async function loadBanksForCountry(country) {
    bankConnectCountry = country;
    bankChoices = [];
    const list = document.getElementById('bank-choices');
    if (list) list.innerHTML = '<p class="info-note">Loading banks…</p>';
    try {
        const banks = await fetchBankList(country);
        if (country !== bankConnectCountry) return;      // another country was picked meanwhile
        bankChoices = banks;
        renderBankChoices();
    } catch (error) {
        if (document.getElementById('bank-choices')) {
            document.getElementById('bank-choices').innerHTML = '<p class="info-note">' + escapeHTML(error.message) + '</p>';
        }
    }
}

function renderBankChoices() {
    const list = document.getElementById('bank-choices');
    if (!list) return;
    const search = (document.getElementById('bank-filter').value || '').toLowerCase();
    const shown = bankChoices.filter(b => b.name.toLowerCase().includes(search)).slice(0, 60);
    if (!shown.length) return list.innerHTML = '<p class="info-note">No banks found. Try another country or spelling.</p>';
    list.innerHTML = shown.map((bank, i) =>
        '<button class="setup-item" onclick="startBankConnect(' + bankChoices.indexOf(bank) + ')">' +
            connectableBankIcon(bank, 32) +
            '<span class="setup-item-name">' + escapeHTML(bank.name) + '<small>Read-only' +
                (bank.maxConsentDays ? ' · renew every ' + bank.maxConsentDays + ' days' : '') +
                (bank.note ? ' · ' + escapeHTML(bank.note) : '') + '</small></span>' +
            '<span class="setup-add">Connect</span>' +
        '</button>').join('');
}


// --- Searching real banks from the Add tab and setup ---
// Real banks in your country that match a search, best first, as { bank, index } (index into
// searchBankList). The list is fetched the first time you search; `redraw` runs when it arrives.
function connectableBankMatches(query, redraw) {
    if (!getSession() || getSession().demo) return [];
    if (!searchBankList) {
        fetchBankList(bankConnectCountry).then(banks => { searchBankList = banks; redraw(); }).catch(() => {});
        return [];
    }
    return searchBankList
        .map((bank, index) => ({ bank: bank, index: index, rank: bankMatchRank(bank, query) }))
        .filter(x => x.rank >= 0)
        .sort((a, b) => a.rank - b.rank || a.bank.name.length - b.bank.name.length)
        .slice(0, 8);
}

function startSearchedBankConnect(index) {
    document.getElementById('bank-results').style.display = 'none';
    connectToBank(searchBankList && searchBankList[index]);
}


// --- Step 2: off to the bank ---
function startBankConnect(index) {
    connectToBank(bankChoices[index]);
}

async function connectToBank(bank) {
    if (!bank) return;
    showToast('Opening ' + bank.name + '…');
    bankConnectStartedAt = Date.now();
    try {
        const data = await callServer('/api/bank-connect', { method: 'POST', body: { provider: bank.provider, name: bank.name, country: bank.country, bankId: bank.bankId } });
        // Leaving for a bank counts as finishing setup, so it doesn't start over on your return.
        if (isSetupOpen()) { SAVED.setupDone = true; saveData(); }
        // You may come back in another browser, which loads your data from your account.
        await flushCloudUpload();
        location.href = data.url;
    } catch (error) {
        showToast(error.message);
    }
}

// Back from the bank: the address carries ?code=…&state=… (or ?error=…).
// Runs first thing on start-up (main.js), signed in or not. Cleans the address and keeps the
// code until someone is signed in to finish with it.
function takeBankReturn() {
    if (takeSnapTradeReturn()) return;
    const params = new URLSearchParams(location.search);
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');
    if (!(code && state) && !error) return;
    history.replaceState(null, '', location.pathname);
    if (error) return showToast('The bank didn\'t connect: ' + (params.get('error_description') || error));
    try { localStorage.setItem(BANK_RETURN_KEY, JSON.stringify({ code: code, state: state, at: Date.now() })); } catch (e) {}
}

// Back from SnapTrade's connection screen (a broker or crypto exchange): ?provider=snaptrade&state=… plus SnapTrade's
// own status=SUCCESS&connection_id=… (or status=ERROR / ABANDONED). Each value is picked out on
// its own, so it works however SnapTrade adds its part to the address. The connection id is
// the "code" the server finishes with (api/_provider-snaptrade.js).
function takeSnapTradeReturn() {
    const address = location.search;
    if (!/[?&]provider=snaptrade\b/.test(address)) return false;
    const value = key => {
        const match = address.match(new RegExp('[?&]' + key + '=([^&#?]*)'));
        return match ? decodeURIComponent(match[1]) : '';
    };
    history.replaceState(null, '', location.pathname);
    const status = value('status').toUpperCase();
    const state = value('state');
    if (status === 'ABANDONED') { showToast('The broker wasn\'t connected'); return true; }
    if (status !== 'SUCCESS' || !state) {
        showToast('SnapTrade didn\'t connect' + (value('error_code') ? ' (' + value('error_code') + ')' : '') + '. Try again.');
        return true;
    }
    try { localStorage.setItem(BANK_RETURN_KEY, JSON.stringify({ code: value('connection_id') || 'latest', state: state, at: Date.now() })); } catch (e) {}
    return true;
}

function pendingBankReturn() {
    try {
        const pending = JSON.parse(localStorage.getItem(BANK_RETURN_KEY));
        if (pending && pending.code && Date.now() - pending.at < BANK_RETURN_MAX_AGE_MS) return pending;
        localStorage.removeItem(BANK_RETURN_KEY);
    } catch (e) {}
    return null;
}

// Signed in: saves the waiting connection to your account.
async function finishBankConnect() {
    const pending = pendingBankReturn();
    if (!pending) return false;
    if (getSession().demo) {
        try { localStorage.removeItem(BANK_RETURN_KEY); } catch (e) {}
        showToast('Connecting banks needs a real account');
        return false;
    }

    showToast('Saving your connection…');
    let codeUsed = true;
    try {
        const data = await callServer('/api/bank-complete', { method: 'POST', body: { code: pending.code, state: pending.state } });
        const message = data.bank + ' connected · ' + data.accounts.length + (data.accounts.length === 1 ? ' account' : ' accounts');
        // On iPhone the bank returns you to Safari, not the home-screen app. The connection is
        // saved to your account, so the app shows it too once you go back to it.
        if (/iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone) {
            showNotice(message, 'It\'s saved to your Isar account. If you use Isar from your home screen, you can go back to it now — the bank will be there.');
        } else {
            showToast(message);
        }
        return true;
    } catch (e) {
        codeUsed = e.code !== 'locked';      // refused before the bank was asked: still good after unlocking
        showToast(e.message);
        return false;
    } finally {
        try { if (codeUsed) localStorage.removeItem(BANK_RETURN_KEY); } catch (e) {}   // a code only works once
    }
}


// --- Transactions for a connected account ---
// Banks allow only about four background reads a day (PSD2), so each account is read at most
// every 6 hours. The first read asks for 2 years; many banks only give 90 days outside the
// minutes after you approve them, so it falls back to that (as it does when a 2-year list comes
// back cut short: see the cut-short rule below). Later reads go back a few days,
// so pending payments that have since gone through are replaced, not doubled.
const BANK_TX_REFRESH_MS = 6 * 60 * 60 * 1000;
const BANK_TX_FIRST_DAYS = [730, 89];
const BANK_TX_OVERLAP_DAYS = 10;
const BANK_TX_RETRY_MS = 30 * 60 * 1000;     // after a refusal, wait before asking the bank again
const bankTxFailedAt = {};                     // account uid -> when its last read failed (this visit)
const bankTxSkipped = {};                      // account uid -> entries the last read couldn't use (this visit)
const bankTxEmptyReply = {};                   // account uid -> true when the last read was a suspicious empty list (this visit)

function isoDaysAgo(days) {
    const day = new Date();
    day.setDate(day.getDate() - days);
    return localISODate(day);
}

// Where a later read starts. It goes back BANK_TX_OVERLAP_DAYS before the last COMPLETE read
// (so nothing is missed after weeks away from the app), and at least that far before today
// (so pending payments that have since gone through are replaced). It used to always start
// 10 days ago, so after more than 10 days away the days in between were never fetched.
function bankTxStartDate(account) {
    const lastComplete = account.txCompleteAt || (account.txTruncated ? null : account.txFetchedAt);
    const recent = isoDaysAgo(BANK_TX_OVERLAP_DAYS);
    if (!lastComplete) return isoDaysAgo(BANK_TX_SURE_DAYS);    // never had a whole list: ask for what every bank gives
    const fromLast = shiftISODate(localISODate(new Date(lastComplete)), -BANK_TX_OVERLAP_DAYS);
    return fromLast < recent ? fromLast : recent;
}

// Puts a newly read list (everything from `from` on) together with the transactions already
// saved, matched by id: the bank's copy of a transaction replaces the saved one.
//   - Saved transactions before `from` are kept, except PENDING ones the bank didn't send again:
//     a pending payment that has since gone through comes back as a new booked transaction
//     (often with a new id and date), so keeping the old pending one counted it twice.
//   - Saved transactions from `from` on are dropped when the list is complete (the bank's list
//     is the truth for those days), but kept when it was cut short (`truncated`), so a partial
//     list never deletes anything.
//   - An EMPTY list that would wipe saved booked transactions is treated like a cut-short one:
//     nothing is deleted (see emptyReplyWouldWipe).
function mergeBankTransactions(saved, incoming, from, truncated) {
    if (emptyReplyWouldWipe(saved, incoming, from, truncated)) truncated = true;
    const incomingIds = new Set(incoming.map(t => t && t.id).filter(Boolean));
    const kept = (saved || []).filter(t => {
        if (!t) return false;
        if (t.id && incomingIds.has(t.id)) return false;
        if (truncated) return true;
        return t.date < from && t.category !== 'Pending';
    });
    return kept.concat(incoming);
}

// YOUR day for a BankSync transaction (1 Jan 2027). BankSync's days are Sydney days, so in Spain
// a payment made after about 14:00 showed the next day. When the server also sends `postedAt`
// (the moment the bank posted it, UTC), that moment is put in this device's time zone:
//   - A payment can't come after it was posted, and it can't come before the start of BankSync's
//     (Sydney) day. So if the posting moment is on the DAY BEFORE in your zone, the payment was
//     on that day too: it's moved there.
//   - Any other answer proves nothing (a card payment often posts a day or two after you paid),
//     so the day stays as BankSync sent it. A day is never moved later, nor by more than one.
// The id stays the same, so a saved copy with the old day is replaced, never doubled.
// `postedAt` is dropped after this, so saved transactions keep their usual shape. Transactions
// without it (Enable Banking, or a bank that doesn't send the moment) are left exactly as they came.
function bankDayInYourZone(t) {
    if (!t || typeof t !== 'object' || !('postedAt' in t)) return t;
    const rest = Object.assign({}, t);
    delete rest.postedAt;
    const posted = typeof t.postedAt === 'string' ? new Date(t.postedAt) : null;
    if (!posted || isNaN(posted.getTime()) || typeof rest.date !== 'string' || !isRealISODate(rest.date)) return rest;
    const [year, month, day] = rest.date.split('-').map(Number);
    const dayBefore = localISODate(new Date(year, month - 1, day - 1));
    if (localISODate(posted) === dayBefore) rest.date = dayBefore;
    return rest;
}

// The empty-answer guard (25 Dec). True when the bank called its list complete but sent NOTHING,
// while Isar already has BOOKED transactions saved from `from` on. Booked payments never vanish
// from a bank's records, so an empty list for those days is a glitch (a frozen feed, a provider
// outage, a mixed-up account), not the truth. Trusting it deleted real history without a word.
// Then nothing saved is deleted, the read doesn't count as complete (txCompleteAt stays, so the
// next read covers these days again), and the bank problems list says so.
// Only saved PENDING transactions in the window: not a glitch (a pending payment can be
// cancelled), so they go as before. An account with nothing saved there: an empty list is fine.
// A list with SOME transactions is trusted as before, even if saved ones are missing from it:
// a pending payment comes back booked under a new id, so keeping "missing" ones would count
// it twice.
function emptyReplyWouldWipe(saved, incoming, from, truncated) {
    if (truncated || incoming.length) return false;
    return (saved || []).some(t => t && typeof t.date === 'string' && t.date >= from && t.category !== 'Pending');
}

// THE CUT-SHORT RULE (fix 3, 25 Dec). The server stops after a few pages (BankSync: 5) and then
// says `truncated`. Two years of a busy card is more than that, and a cut-short list used to
// start a loop: it never counts as complete, so the next read asked for the same long range
// again, was cut short again, and so on. Transactions saved before 13 Dec (no currency) made
// every read a two-year one, forever. Which days a cut-short list leaves out depends on the
// order the provider sends its pages in, which Isar doesn't know, so it can be the NEWEST days.
// Now:
//   - A cut-short list while a shorter range is still to try isn't used: the shorter range
//     (BANK_TX_SURE_DAYS) is asked for instead, so the newest days arrive whole.
//   - Only if that shorter read fails is the cut-short list used after all, as before
//     (nothing is deleted, it's marked as cut short), so a failure never loses what came.
//   - The two-year re-read for transactions without a currency is tried once (txRecheckedAt).
async function syncBankTransactions(account) {
    const first = !Array.isArray(account.transactions);
    if (!first && account.txFetchedAt && Date.now() - account.txFetchedAt < BANK_TX_REFRESH_MS) return false;
    const key = account.provider + ':' + account.bankAccountId;
    if (bankTxFailedAt[key] && Date.now() - bankTxFailedAt[key] < BANK_TX_RETRY_MS) return false;

    // Many banks refuse more than 90 days back outside the minutes after you approve them,
    // so a long gap falls back to that.
    // Transactions saved before they had a currency are fetched again like a first read, once, so
    // the past balances worked out from them can be checked (rebuildHistoryFromTransactions).
    const recheck = !first && !account.txRecheckedAt && hasUncheckedCurrencies(account);
    const whole = first || recheck;
    const start = whole ? null : bankTxStartDate(account);
    const tries = whole ? BANK_TX_FIRST_DAYS.map(isoDaysAgo)
        : (start < isoDaysAgo(BANK_TX_SURE_DAYS) ? [start, isoDaysAgo(BANK_TX_SURE_DAYS)] : [start]);
    const to = localISODate(new Date());      // YOUR today, not the server's (UTC is still yesterday in an Australian morning)
    let lastError = '';
    let cutShort = null;                      // a cut-short list kept back while a shorter range is tried
    for (const [i, from] of tries.entries()) {
        try {
            const data = await callServer('/api/bank-transactions?provider=' + encodeURIComponent(account.provider) +
                '&uid=' + encodeURIComponent(account.bankAccountId) + '&from=' + from + '&to=' + to);
            const incoming = Array.isArray(data.transactions) ? data.transactions : [];
            const shorterLeft = i < tries.length - 1;
            if (!incoming.length && shorterLeft) continue;   // some banks answer a too-long range with nothing
            if (data.truncated === true && shorterLeft) { cutShort = { data, from }; continue; }   // the cut-short rule
            useBankTransactions(account, data, from, first, recheck);
            return true;
        } catch (e) {
            lastError = e.message;
            if (lastError === 'consent_expired') break;
        }
    }
    if (cutShort && lastError !== 'consent_expired') {
        try {
            useBankTransactions(account, cutShort.data, cutShort.from, first, recheck);
            return true;
        } catch (e) {
            lastError = e.message;
        }
    }
    // Kept on the account and shown under its transactions, so a refusal is never silent.
    bankTxFailedAt[key] = Date.now();
    const changed = account.txError !== lastError;
    account.txError = lastError;
    return changed;
}

// Saves one read's list (everything from `from` on) to the account and notes what kind of read it was.
//   - A cut-short list isn't a complete read, so the next read starts from the last complete one.
//     `txPartialFrom` keeps the earliest day a cut-short list may have added to.
//   - A suspicious empty list isn't complete either, but it doesn't mark the saved list as cut
//     short: nothing new is missing from it, and its past balances can still be worked out.
//   - A complete list clears the cut-short mark. If a cut-short list had added to days BEFORE this
//     one's start (or nobody knows where it started: saved before 25 Dec), those days may still have
//     gaps, so `txWholeFrom` says from which day the list is known to be whole, and past balances
//     aren't worked out before it (rebuildHistoryFromTransactions). Missing beats wrong.
function useBankTransactions(account, data, from, first, recheck) {
    const key = account.provider + ':' + account.bankAccountId;
    const incoming = (Array.isArray(data.transactions) ? data.transactions : []).map(bankDayInYourZone);
    const truncated = data.truncated === true;
    // Bank entries the server couldn't read safely (e.g. no in/out marker): told, never hidden.
    bankTxSkipped[key] = Array.isArray(data.skipped) ? data.skipped.filter(s => typeof s === 'string' && s) : [];
    const suspectEmpty = emptyReplyWouldWipe(account.transactions, incoming, from, truncated);
    bankTxEmptyReply[key] = suspectEmpty;
    const wasTruncated = account.txTruncated === true;
    account.transactions = mergeBankTransactions(account.transactions, incoming, from, truncated);
    // Still counts as a read (so the bank isn't asked again before BANK_TX_REFRESH_MS).
    account.txFetchedAt = Date.now();
    if (truncated) {
        // Where a list cut short before 25 Dec started isn't known (no txPartialFrom): it stays unknown.
        if (!wasTruncated) account.txPartialFrom = from;
        else if (account.txPartialFrom && from < account.txPartialFrom) account.txPartialFrom = from;
        account.txTruncated = true;
    } else if (!suspectEmpty) {
        const gapsBefore = wasTruncated && !(account.txPartialFrom && account.txPartialFrom >= from);
        if (gapsBefore || (account.txWholeFrom && from < account.txWholeFrom)) account.txWholeFrom = from;
        account.txCompleteAt = account.txFetchedAt;
        delete account.txTruncated;
        delete account.txPartialFrom;
    }
    if (first) account.txCoveredFrom = isoDaysAgo(BANK_TX_SURE_DAYS);
    if (recheck) account.txRecheckedAt = account.txFetchedAt;
    delete account.txError;
    delete bankTxFailedAt[key];
}

// --- Past balances, worked out from transactions ---
// A connected account's history starts the day you connect it, so its graph had one point and
// said "Not enough history". Its transactions go back further, and they pin down every earlier
// balance exactly, walking backwards from the first balance Isar saw:
//   balance at the end of a day = first balance seen − every transaction after that day
// That gives one point per day with transactions, plus one where the bank's data starts. The
// points are marked `fromTransactions` and rebuilt from scratch after each sync, so they never
// pile up or go stale. Balances Isar actually saw are never changed.
const BANK_TX_SURE_DAYS = BANK_TX_FIRST_DAYS[BANK_TX_FIRST_DAYS.length - 1];   // every bank gives at least this much
// Balance types that already include payments still pending. With any other (a "current" or
// booked balance), pending payments aren't in the balance yet, so they're left out of the walk.
const BALANCE_TYPES_WITH_PENDING = ['CLAV', 'ITAV', 'XPCD', 'AVAILABLE'];

//
// The day of the first balance needs care: that balance was read at some time DURING the day,
// so it includes that day's payments made before the reading, but not ones booked later the
// same day. So the total of that day's payments is worked out once, from the transactions
// read right after the balance (`fresh`, the same sync), and kept in `anchorDay`. A payment
// that books later that day no longer shifts every past balance. (It's worked out again if that
// day's balance is read again, on the next sync that also reads the transactions.)
// Accounts from before this have no `anchorDay`; theirs is kept the first time it's worked out.
//
// A list the server cut short (`txTruncated`) is never used: it would make every past balance wrong.
// Nor are days before `txWholeFrom` (fix 3, 25 Dec): a cut-short list may have added some of their
// transactions and not others, so the walk stops there (see useBankTransactions).
//
// CURRENCIES (13 Dec): the walk only adds up amounts in the account's own currency. A travel card's
// list mixes currencies, and 3,000 baht counted as $3,000 drew thousands that were never there.
// Each transaction's `currency` (from the server) is either:
//   - the account's currency, or null (the bank didn't say; banks only leave it out for the
//     account's own currency): counted;
//   - another currency (anywhere in the list): the account's past balances are NOT worked out at
//     all, only the balances Isar saw are kept. Missing beats wrong.
//     The bank problems list says why (bankTransactionProblems).
//   - missing (undefined): saved before 13 Dec, so unchecked. The walk stops at the newest
//     unchecked day, and the next read fetches the list again to check it (syncBankTransactions).
function rebuildHistoryFromTransactions(account, fresh) {
    if (!Array.isArray(account.transactions) || !Array.isArray(account.history)) return false;
    if (account.txTruncated) return false;
    const seen = account.history.filter(h => h && !h.fromTransactions && typeof h.balance === 'number');
    if (!seen.length) return false;
    const anchor = seen[0];
    if (!account.txCoveredFrom) account.txCoveredFrom = isoDaysAgo(BANK_TX_SURE_DAYS);   // read before this was saved

    const pendingInBalance = BALANCE_TYPES_WITH_PENDING.includes(String(account.balanceType || '').toUpperCase());
    const wholeFrom = typeof account.txWholeFrom === 'string' ? account.txWholeFrom : null;   // the list may have gaps before this day
    const counted = account.transactions.filter(t =>
        t && typeof t.amount === 'number' && isFinite(t.amount) && typeof t.date === 'string' && t.date <= anchor.date &&
        !(wholeFrom && t.date < wholeFrom) && !(t.category === 'Pending' && !pendingInBalance));

    if (otherCurrenciesIn(account, account.transactions).length) {
        if (JSON.stringify(seen) === JSON.stringify(account.history)) return false;
        account.history = seen;                          // only the balances Isar actually saw
        return true;
    }
    let unchecked = null;                                // the newest day with an unchecked transaction
    counted.forEach(t => { if (t.currency === undefined && (!unchecked || t.date > unchecked)) unchecked = t.date; });

    const movedOn = {};                                  // date -> that day's total in and out
    let oldest = null;
    let anchorDayTotal = 0;                              // the first balance's own day, as the list has it now
    counted.forEach(t => {
        if (!oldest || t.date < oldest) oldest = t.date;
        if (t.date === anchor.date) anchorDayTotal += t.amount;
        else movedOn[t.date] = (movedOn[t.date] || 0) + t.amount;
    });
    // With an unchecked day, the walk stops at the END of that day: that balance only needs the
    // transactions after it, which are all checked. Earlier days are left out. If the unchecked
    // day is the first balance's own day, no past balance is worked out.
    const days = Object.keys(movedOn).sort().filter(d => !unchecked || d >= unchecked);

    let recorded = false;
    const kept = account.anchorDay;
    if (kept && kept.date === anchor.date && kept.balance === anchor.balance && typeof kept.total === 'number') {
        anchorDayTotal = kept.total;
    } else if (fresh && !(wholeFrom && anchor.date < wholeFrom)) {      // that day itself may have gaps
        account.anchorDay = { date: anchor.date, balance: anchor.balance, total: Math.round(anchorDayTotal * 100) / 100 };
        recorded = true;
    }

    // The bank's data surely reaches back to the day before its oldest transaction, or to the
    // stretch every bank gives, whichever is earlier. Before that, Isar doesn't know.
    // With `txWholeFrom` later than that stretch, the list is only known whole from that day.
    const covered = wholeFrom && wholeFrom > account.txCoveredFrom ? wholeFrom : account.txCoveredFrom;
    const dayBeforeOldest = oldest ? shiftISODate(oldest, -1) : null;
    const start = dayBeforeOldest && dayBeforeOldest < covered ? dayBeforeOldest : covered;

    const worked = [];
    let balance = anchor.balance - anchorDayTotal;       // the closing balance of the day before the first one seen
    for (let i = days.length - 1; i >= 0; i--) {         // newest day first, stepping back in time
        worked.push({ date: days[i], balance: Math.round(balance * 100) / 100, fromTransactions: true });
        balance -= movedOn[days[i]];                      // undo that day: now it's the day before's closing balance
    }
    if (start < anchor.date && !unchecked) worked.push({ date: start, balance: Math.round(balance * 100) / 100, fromTransactions: true });

    const history = worked.reverse().concat(seen);
    if (JSON.stringify(history) === JSON.stringify(account.history)) return recorded;
    account.history = history;
    return true;
}

// The currencies in `transactions` other than the account's own, sorted ([] when none). A null or
// missing currency isn't counted here: the bank didn't say, or it was saved before 13 Dec.
function otherCurrenciesIn(account, transactions) {
    const own = String(account.currency || '').toUpperCase();
    const others = new Set();
    (transactions || []).forEach(t => {
        if (t && typeof t.currency === 'string' && t.currency && t.currency.toUpperCase() !== own) others.add(t.currency.toUpperCase());
    });
    return Array.from(others).sort();
}

// True when a transaction from the last BANK_TX_SURE_DAYS was saved before transactions had a
// currency (13 Dec). The next read then fetches the whole list again, as on the first read, so
// they are checked; older ones the bank won't send again stay unchecked (see the walk above).
// Only once (`txRecheckedAt`, 25 Dec): if that read can't replace them (cut short, or an empty
// answer held back), asking for two years every 6 hours wouldn't either. Later reads still
// replace them day by day, and the walk stops at the newest one until then.
function hasUncheckedCurrencies(account) {
    const since = isoDaysAgo(BANK_TX_SURE_DAYS);
    return Array.isArray(account.transactions) && account.transactions.some(t => t && t.currency === undefined && typeof t.date === 'string' && t.date >= since);
}

function shiftISODate(iso, days) {
    const day = new Date(iso + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + days);
    return day.toISOString().slice(0, 10);
}

// --- Step 3: keep balances fresh ---
// Turns each synced bank account into an Isar account, matched by its provider and
// `bankAccountId` so the same account is updated rather than duplicated. From here on it behaves like any other account:
// net worth, graphs, the Globe and snapshots all include it automatically.
//
// THE RULE THIS FUNCTION KEEPS: every account the server knows about either shows in Isar or
// shows up as a problem you can read. Nothing is ever dropped silently. (It used to be: an
// account with an error, no balance or an unknown currency was skipped without a word, which
// looked exactly like "connected but missing", first with Enable Banking, then BankSync.)
let bankSyncProblems = [];              // the latest sync's problems, also listed in "Connect a bank"
const bankProblemsShown = new Set();    // shown in a pop-up once per visit, not every 5 minutes

// One read at a time. Asking while one runs gives back that same read, so whoever asked (pull to
// refresh, the refresh button) can wait for it to finish, instead of being told "done" at once.
function syncConnectedBanks() {
    if (bankSyncRunning) return bankSyncRunning;
    if (!getSession() || getSession().demo) return Promise.resolve();
    bankSyncRunning = readConnectedBanks().finally(() => { bankSyncRunning = null; });
    return bankSyncRunning;
}

async function readConnectedBanks() {
    // Wait for the online comparison (cloud.js), or the accounts added here could be replaced.
    if (!(await cloudSettled())) return;

    let data;
    try {
        data = await callServer('/api/bank-sync');
    } catch (e) {
        // No internet: try again later, quietly. Anything else is a real problem: show it.
        if (e instanceof TypeError || !navigator.onLine) return;
        reportBankProblems(['Couldn\'t update your banks: ' + e.message]);
        return;
    }

    lastBankSyncAt = Date.now();
    let changed = false;
    let needsReconnect = false;
    const problems = [];

    data.accounts.forEach(incoming => {
        // Each account on its own: one bad account can't stop the others from showing.
        try {
            const problem = applyIncomingAccount(incoming);
            if (problem === 'consent_expired') needsReconnect = true;
            else if (problem === 'changed') changed = true;
            else if (problem) problems.push(problem);
        } catch (e) {
            problems.push(bankAccountLabel(incoming) + ': ' + e.message);
        }
    });
    if (removeAccountsNoLongerListed(data.accounts)) changed = true;

    // Brokers (SnapTrade) have holdings instead: an investment's value moves with prices,
    // so its past can't be worked out from payments.
    for (const account of ACCOUNTS.filter(a => a.bankAccountId && a.group !== 'investments')) {
        const fetchedBefore = account.txFetchedAt;
        if (await syncBankTransactions(account)) changed = true;
        if (rebuildHistoryFromTransactions(account, account.txFetchedAt !== fetchedBefore)) changed = true;
        problems.push(...bankTransactionProblems(account));
    }

    if (changed) { saveLinkedAccounts(); refreshAfterAccountChange(); refreshAccountTransactions(); }
    else { renderAccountRows(); renderBalanceFreshness(); }     // "Updated just now" even when nothing changed
    if (needsReconnect) showToast('A bank needs approving again. Reconnect it in the Add tab (Australian banks: in the BankSync app).');
    reportBankProblems(Array.from(new Set(problems)));      // a whole-bank warning comes once per bank
}

// What went wrong reading one account's transactions, in words, for the bank problems list.
// A refused read (e.g. "That account isn't part of this bank connection") is listed too, not only
// shown under its transactions. Skipped: no internet (it retries quietly) and an expired
// approval (that has its own message).
function bankTransactionProblems(account, now = Date.now()) {
    const label = (account.bankName || 'A bank') + ' · ' + account.name + ': ';
    const problems = [];
    if (account.txTruncated) {
        problems.push(label + 'the bank sent too many transactions at once, so some are missing. Past balances aren\'t worked out until a full list arrives.');
    }
    const others = otherCurrenciesIn(account, account.transactions);
    if (others.length) {
        problems.push(label + 'its transactions are in more than one currency (' + [String(account.currency || '').toUpperCase()].concat(others).join(', ') +
            '), so Isar doesn\'t work out its past balances. Its graph starts from the first balance it read.');
    }
    const skipped = bankTxSkipped[account.provider + ':' + account.bankAccountId] || [];
    if (skipped.length) problems.push(label + 'some transactions couldn\'t be read and aren\'t counted: ' + skipped.join('; '));
    if (bankTxEmptyReply[account.provider + ':' + account.bankAccountId]) {
        problems.push(label + 'the bank sent no transactions for days where Isar already has some, so the saved ones were kept. Isar asks again at the next update.');
    }
    if (account.txError && account.txError !== 'consent_expired' && navigator.onLine !== false) {
        problems.push(label + 'couldn\'t read its transactions: ' + account.txError);
    }
    // Old bank data (20 Dec). A whole-bank warning is labelled with the bank only, so a bank with
    // several accounts gives one line, not one per account (readConnectedBanks drops repeats).
    bankDataWarnings(account, now).forEach(w => {
        problems.push((w.wholeBank ? (account.bankName || 'A bank') + ': ' : label) + w.detail);
    });
    return problems;
}

// --- Is the bank's data old? (20 Dec) ---
// In Dec 2026 BankSync's Revolut feed froze: transactions stopped about 9 Dec, balances on 15 Dec.
// BankSync kept answering with the old numbers, every read "worked", and Isar said "Updated just
// now" for 9 days. A read working says nothing about how old the data is, so an account now gets
// a red warning when any of these is true:
//   1. The provider reports the bank's connection as anything but "connected" (BankSync: "error").
//   2. The bank last refreshed its balance more than BANK_DATA_STALE_MS ago (`asOf`, BankSync's
//      balanceAsOf). BankSync refreshes Australian banks about once a day, so one missed refresh
//      happens; two missed in a row (over 2 days) means it has stopped. A null balanceAsOf means
//      unknown, so it never warns by itself. If balanceAsOf is unknown but BankSync itself last
//      read the bank (retrievedAt) over 2 days ago, the data is at least that old: warn.
//   3. The balance moves but no new transactions arrive (see transactionGap). Money only moves
//      through transactions, so moves without them mean transactions have stopped (Revolut:
//      9-15 Dec, and again from 24 Dec while the balance kept updating).
// Accounts from other providers (Enable Banking) send no `feed`, so only rule 3 applies to them.
const BANK_DATA_STALE_MS = 2 * 24 * 60 * 60 * 1000;
const TX_GAP_GRACE_DAYS = 3;
const TX_GAP_WINDOW_DAYS = 14;
const TX_GAP_MIN_MOVES = 2;
const BANK_FEED_SAVE_MS = 6 * 60 * 60 * 1000;      // like balanceAt: retrievedAt alone is saved at most every 6 hours

// The server's `feed` ({ status, asOf, retrievedAt }, times as ISO text) in the shape saved on an
// account (times in ms), or null when there's none or nothing in it can be read.
function readBankFeed(feed) {
    if (!feed || typeof feed !== 'object') return null;
    const time = value => {
        const ms = typeof value === 'string' ? Date.parse(value) : NaN;
        return isFinite(ms) ? ms : null;
    };
    const status = typeof feed.status === 'string' && feed.status.trim() ? feed.status.trim().toLowerCase().slice(0, 30) : null;
    const read = { status: status, asOf: time(feed.asOf), retrievedAt: time(feed.retrievedAt) };
    return read.status === null && read.asOf === null && read.retrievedAt === null ? null : read;
}

// Keeps the latest feed on the account (in memory every time). Returns true when it changed enough
// to be worth saving: a new status or balance date, or BankSync's read time moving by 6 hours+.
function noteBankFeed(account, feed) {
    const before = account.bankFeed && typeof account.bankFeed === 'object' ? account.bankFeed : null;
    if (!feed) {
        if (!before) return false;
        delete account.bankFeed;
        return true;
    }
    account.bankFeed = feed;
    if (!before) return true;
    return before.status !== feed.status || before.asOf !== feed.asOf ||
        Math.abs((feed.retrievedAt || 0) - (before.retrievedAt || 0)) >= BANK_FEED_SAVE_MS;
}

// When the bank last refreshed this account's balance (ms), or null if unknown.
function bankDataAsOf(account) {
    const feed = account && account.bankFeed;
    return feed && typeof feed === 'object' && typeof feed.asOf === 'number' && isFinite(feed.asOf) ? feed.asOf : null;
}

// "15 Dec", in your time zone.
function localDayLabel(time) {
    const day = new Date(time);
    return day.getDate() + ' ' + MONTH_NAMES[day.getMonth()];
}

// The day of an account's newest saved transaction (YYYY-MM-DD), or null if it has none.
function newestTransactionDay(account) {
    let newest = null;
    (Array.isArray(account && account.transactions) ? account.transactions : []).forEach(t => {
        if (t && typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t.date) && (!newest || t.date > newest)) newest = t.date.slice(0, 10);
    });
    return newest;
}

// Rule 3 (tightened 31 Dec): { newest } when the balance moved with no transactions to
// explain it, else null.
// A balance point Isar saw (history, one per day the balance changed) is compared with the one
// before it. The move between them is UNEXPLAINED when the earlier point is from a day AFTER the
// newest saved transaction: then no listed transaction can be the reason the balance changed.
// (A point on the newest transaction's own day doesn't count: that day's payments may have come
// after Isar read the balance.) It warns when either:
//   a. one unexplained move was seen more than TX_GAP_GRACE_DAYS days ago: by then even a payment
//      still pending when Isar saw the move has settled and should be listed (Revolut lists a
//      payment a day or two later). This is the one that fires for a feed that stops while the
//      balance keeps updating (24 Dec), even if the balance only moved once or twice since; or
//   b. unexplained moves on TX_GAP_MIN_MOVES+ different days, all more than TX_GAP_GRACE_DAYS
//      after the newest transaction: the balance keeps moving and nothing arrives (9-15 Dec).
// Only moves in the last TX_GAP_WINDOW_DAYS days count. A quiet account never warns: no spending
// means no moves (Revolut's THB and AUD pockets). Neither does one whose transactions keep coming:
// each new transaction moves `newest` past the earlier balance points.
function transactionGap(account, now) {
    if (!Array.isArray(account.transactions) || !Array.isArray(account.history)) return null;
    const newest = newestTransactionDay(account);
    if (!newest) return null;                            // no transactions at all yet: nothing to compare
    const after = shiftISODate(newest, TX_GAP_GRACE_DAYS);
    const settledBy = localISODate(new Date(now - TX_GAP_GRACE_DAYS * 24 * 60 * 60 * 1000));
    const windowStart = localISODate(new Date(now - TX_GAP_WINDOW_DAYS * 24 * 60 * 60 * 1000));
    const seen = account.history.filter(h => h && !h.fromTransactions && typeof h.balance === 'number' && typeof h.date === 'string')
        .slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const moveDays = new Set();
    let settledMove = false;
    for (let i = 1; i < seen.length; i++) {
        const moved = Math.abs(seen[i].balance - seen[i - 1].balance) >= 0.005;
        if (!moved || seen[i - 1].date <= newest || seen[i].date < windowStart) continue;
        if (seen[i].date <= settledBy) settledMove = true;
        if (seen[i].date > after) moveDays.add(seen[i].date);
    }
    if (!settledMove && moveDays.size < TX_GAP_MIN_MOVES) return null;
    return { newest: newest };
}

// The warnings for one connected account, most important first: [{ short, detail, wholeBank }].
// `short` is the red line on its row; `detail` goes in the bank problems list. [] when all is well.
function bankDataWarnings(account, now) {
    if (!account || !account.bankAccountId) return [];
    const banksync = account.provider === 'banksync';
    const fix = banksync
        ? 'Check the bank in the BankSync app, and reconnect it there if it says it isn\'t updating.'
        : 'If this lasts, reconnect the bank in the Add tab.';
    const warnings = [];
    const feed = account.bankFeed && typeof account.bankFeed === 'object' ? account.bankFeed : {};
    if (typeof feed.status === 'string' && feed.status && feed.status !== 'connected') {
        warnings.push({ wholeBank: true, short: 'Bank connection problem',
            detail: (banksync ? 'BankSync' : 'The provider') + ' reports this bank\'s connection as "' + feed.status + '", so its balances and transactions may be out of date. ' + fix });
    }
    const asOf = bankDataAsOf(account);
    const read = typeof feed.retrievedAt === 'number' && isFinite(feed.retrievedAt) ? feed.retrievedAt : null;
    if (asOf !== null && now - asOf > BANK_DATA_STALE_MS) {
        warnings.push({ wholeBank: true, short: 'Not updating since ' + localDayLabel(asOf),
            detail: 'the bank hasn\'t refreshed its data since ' + localDayLabel(asOf) + ' (' + Math.floor((now - asOf) / 86400000) + ' days ago), so the balance shown may be out of date. ' + fix });
    } else if (asOf === null && read !== null && now - read > BANK_DATA_STALE_MS) {
        warnings.push({ wholeBank: true, short: 'Not updating since ' + localDayLabel(read),
            detail: (banksync ? 'BankSync' : 'The provider') + ' last read this bank on ' + localDayLabel(read) + ', so the balance shown may be out of date. ' + fix });
    }
    const gap = transactionGap(account, now);
    if (gap) {
        const day = formatGraphDate(Date.parse(gap.newest + 'T00:00:00Z'), true);
        // BankSync: its transactions sync has stuck twice while the balance kept updating (Dec 2026),
        // and reconnecting the bank in BankSync's app restarted it both times.
        warnings.push({ wholeBank: false, short: 'No new transactions since ' + day,
            detail: 'no new transactions since ' + day + ', but the balance has changed since then, so recent spending is missing. ' +
                (banksync
                    ? 'BankSync\'s transaction sync may be stuck. Reconnect the bank in the BankSync app (open the bank there and reconnect it) to restart it.'
                    : 'The bank may have stopped sending transactions. ' + fix) });
    }
    return warnings;
}

// Puts one account from the server into Isar. Returns 'changed', nothing (no change), or a
// readable problem.
function applyIncomingAccount(incoming) {
    // The bank left this account out of its latest list. It stays, with its history and its last
    // balance, and you're told; the server only stops listing it after a week (api/bank-sync.js).
    if (incoming.missingSince) {
        const day = iso => formatGraphDate(Date.parse(iso + 'T00:00:00Z'), true);
        return bankAccountLabel(incoming) + ': the bank has left this account out of its updates since ' + day(incoming.missingSince) +
            '. Isar is keeping it, with its last balance and history. If it isn\'t back by ' + day(incoming.removeAfter) + ', it will be removed.';
    }
    if (incoming.error === 'consent_expired') return 'consent_expired';
    if (incoming.error) return bankAccountLabel(incoming) + ': ' + bankErrorText(incoming.error);
    if (incoming.investments) return applyIncomingInvestment(incoming);
    if (typeof incoming.balance !== 'number' || !Number.isFinite(incoming.balance)) {
        return bankAccountLabel(incoming) + ': the bank didn\'t send a balance.';
    }
    const existing = ACCOUNTS.find(a => a.provider === incoming.provider && a.bankAccountId === incoming.uid);
    // A currency you set yourself (Edit on the account screen) always wins over the bank's label.
    const currency = (existing && existing.currencyFixed) || String(incoming.currency || '').toUpperCase();
    if (!CURRENCY_META[currency]) {
        return bankAccountLabel(incoming) + ': Isar doesn\'t support the currency "' + (incoming.currency || 'none') + '" yet.';
    }

    if (existing) {
        let changed = false;
        // The server renamed the account (Enable Banking's own name for it is the holder's full
        // name, so it's now named after the bank: api/_provider-enablebanking.js). The old name is
        // swapped only while it is still the one the bank gave: a name you typed (Edit) stays.
        if (incoming.replacesName && incoming.name && existing.name === incoming.replacesName) { existing.name = String(incoming.name); changed = true; }
        if ((incoming.parent || undefined) !== existing.parentName) { existing.parentName = incoming.parent || undefined; changed = true; }
        if (existing.logoUrl !== incoming.logo) { existing.logoUrl = incoming.logo; changed = true; }
        // Which bank login it belongs to, so the home list shows one row per bank (accounts.js).
        if (incoming.connectionId && existing.connectionId !== incoming.connectionId) { existing.connectionId = incoming.connectionId; changed = true; }
        if (incoming.country && existing.bankCountry !== incoming.country) { existing.bankCountry = incoming.country; changed = true; }
        // The bank corrected the account's currency (e.g. Revolut's THB account first arrived
        // labelled AUD). Its amounts were always in the real currency, so only the label changes;
        // its history and transactions stay as they are.
        if (existing.currency !== currency) { existing.currency = currency; changed = true; }
        // Which kind of balance the bank gives decides whether pending payments are in it (see
        // rebuildHistoryFromTransactions).
        if (incoming.balanceType && existing.balanceType !== incoming.balanceType) { existing.balanceType = incoming.balanceType; changed = true; }
        if (existing.balance !== incoming.balance) {
            existing.balance = incoming.balance;
            recordBalanceToday(existing);       // keeps its history, same as a typed update
            changed = true;
        }
        if (noteBalanceRead(existing, Date.now())) changed = true;
        if (noteBankFeed(existing, readBankFeed(incoming.feed))) changed = true;
        return changed ? 'changed' : null;
    }

    const bankName = String(incoming.bank || 'Bank');
    ACCOUNTS.push(makeAccount({
        id: incoming.provider + '-' + incoming.uid,
        provider: incoming.provider,
        bankAccountId: incoming.uid,
        connectionId: incoming.connectionId,
        bankCountry: incoming.country,
        parentName: incoming.parent || undefined,      // the card it's one currency of (accounts.js)
        bankName: bankName,
        name: incoming.name || bankName,
        type: 'Connected account',
        letter: (Array.from(bankName)[0] || 'B').toUpperCase(),
        logoUrl: incoming.logo,
        balance: incoming.balance,
        currency: currency,
        balanceType: incoming.balanceType,
        historySource: 'bank',
        ...(readBankFeed(incoming.feed) ? { bankFeed: readBankFeed(incoming.feed) } : {})
    }));
    return 'changed';
}

// A broker or crypto exchange account (SnapTrade: CommSec, Moomoo, Coinbase…). Same as a bank account, plus its holdings: they're
// replaced with the broker's on every sync, and the balance is worked out from them
// (holdings.js), so the account screen and net worth always agree. With no holdings, the
// broker's own total is used. A holding that couldn't be read is reported, never hidden.
function applyIncomingInvestment(incoming) {
    const label = bankAccountLabel(incoming);
    const holdings = Array.isArray(incoming.holdings)
        ? incoming.holdings.map((h, i) => Object.assign({}, h, { id: 'p-' + incoming.uid + '-' + i, priceSource: 'provider', priceAsOf: new Date().toISOString() }))
        : [];
    const valid = holdings.filter(isValidHolding);
    const skipped = (incoming.holdingsSkipped || []).concat(holdings.filter(h => !isValidHolding(h)).map(h => h.symbol + ' (' + h.currency + ')'));
    const problem = skipped.length ? label + ': some holdings couldn\'t be read and aren\'t counted: ' + skipped.join(', ') + '.' : null;

    const currency = String(incoming.currency || '').toUpperCase();
    if (!CURRENCY_META[currency]) return label + ': Isar doesn\'t support the currency "' + (incoming.currency || 'none') + '" yet.';
    const total = valid.length ? holdingsTotal(valid, currency) : incoming.balance;
    if (typeof total !== 'number' || !Number.isFinite(total)) return label + ': SnapTrade didn\'t send a value.';

    let account = ACCOUNTS.find(a => a.provider === incoming.provider && a.bankAccountId === incoming.uid);
    let changed = false;
    if (!account) {
        const bankName = String(incoming.bank || 'Broker');
        account = makeAccount({
            id: incoming.provider + '-' + incoming.uid,
            provider: incoming.provider,
            bankAccountId: incoming.uid,
            connectionId: incoming.connectionId,
            bankCountry: incoming.country,
            bankName: bankName,
            name: incoming.name || bankName,
            type: 'Connected broker',
            group: 'investments',
            letter: (Array.from(bankName)[0] || 'B').toUpperCase(),
            logoUrl: incoming.logo,
            balance: total,
            currency: currency,
            historySource: 'bank'
        });
        ACCOUNTS.push(account);
        changed = true;
    }
    if (account.logoUrl !== incoming.logo) { account.logoUrl = incoming.logo; changed = true; }
    if (account.currency !== currency) { account.currency = currency; changed = true; }
    if (JSON.stringify((account.holdings || []).map(holdingKey)) !== JSON.stringify(valid.map(holdingKey))) {
        account.holdings = valid;
        account.holdingsSource = 'provider';
        changed = true;
    }
    if (account.balance !== total) {
        account.balance = total;
        recordBalanceToday(account);
        changed = true;
    }
    if (noteBalanceRead(account, Date.now())) changed = true;
    // A problem is shown, but the account is still updated with what could be read, so save it.
    if (problem) { if (changed) { saveLinkedAccounts(); refreshAfterAccountChange(); } return problem; }
    return changed ? 'changed' : null;
}

// What makes one holding different from another (not its id or time stamp).
function holdingKey(h) {
    return [h.symbol, h.kind, h.quantity, h.price, h.currency].join('|');
}

// "What BankSync sends": the provider's own data for this bank, exactly as it arrives, so a
// reading problem (a wrong currency, a missing balance) can be seen instead of guessed.
// Account numbers are cut to the last 4 by the server.
async function showBankRawData(connectionId) {
    const account = ACCOUNTS.find(a => a.connectionId === connectionId);
    const broker = !!account && account.provider === 'snaptrade';
    const source = broker ? 'SnapTrade' : 'BankSync';
    openInfoScreen('What ' + source + ' sends', '<p class="info-note">Loading…</p>');
    try {
        const data = await callServer('/api/bank-raw?connection=' + encodeURIComponent(connectionId));
        document.getElementById('info-content').innerHTML =
            '<p class="info-note" style="text-align: left;">Exactly what ' + source + ' sends Isar for ' + escapeHTML(data.bank) + ', one block per account. ' +
            (broker
                ? 'Isar reads each position\'s <strong>symbol</strong>, <strong>units</strong>, <strong>price</strong> and <strong>currency</strong> (isarRawPositions), cash (isarRawBalances), and <strong>net_value</strong> when there are no positions.</p>'
                : 'Isar reads <strong>balance</strong> and <strong>currency</strong>, and a list of currencies if a card has one. ' +
                  'isarRawTransactions shows each account\'s 10 most recent transactions from the last 14 days: Isar dates each one by <strong>authorizedDate</strong> (the day you paid) when it is there, otherwise by <strong>date</strong>.</p>') +
            '<pre style="white-space: pre-wrap; word-break: break-all; font-size: 0.75rem; color: #D4D4D8; background: #121216; border: 1px solid #27272A; border-radius: 12px; padding: 12px; user-select: text; -webkit-user-select: text;">' +
                escapeHTML(JSON.stringify(data.accounts, null, 2)) + '</pre>';
    } catch (e) {
        document.getElementById('info-content').innerHTML = '<p class="info-note">' + escapeHTML(e.message) + '</p>';
    }
}

// An account the server no longer lists is removed, but only when its bank answered this time,
// so a bank that's down never makes accounts disappear. The server keeps listing an account the
// bank briefly leaves out for a week (`missingSince`, api/bank-sync.js), so by the time it
// reaches here it's really gone, or replaced by a new shape of the same account.
function removeAccountsNoLongerListed(incomingList) {
    const listed = new Set(incomingList.filter(i => i.uid).map(i => i.provider + ':' + i.uid));
    const answered = new Set(incomingList.filter(i => i.uid && i.connectionId).map(i => i.connectionId));
    let removed = false;
    for (let i = ACCOUNTS.length - 1; i >= 0; i--) {
        const a = ACCOUNTS[i];
        if (!a.bankAccountId || !a.connectionId || !answered.has(a.connectionId)) continue;
        if (listed.has(a.provider + ':' + a.bankAccountId)) continue;
        ACCOUNTS.splice(i, 1);
        if (openAccountId === a.id) closeAccount();
        removed = true;
    }
    return removed;
}

function bankAccountLabel(incoming) {
    return (incoming.bank || 'A bank') + (incoming.name ? ' · ' + incoming.name : '');
}

function bankErrorText(error) {
    return {
        no_accounts: 'connected, but no accounts were saved. Connect it again in the Add tab.',
        unknown_provider: 'Isar doesn\'t recognise how this bank is connected.'
    }[error] || error;
}

// Problems show in a pop-up the first time they appear in a visit, and stay listed in
// "Connect a bank" for as long as they last.
function reportBankProblems(problems) {
    bankSyncProblems = problems;
    renderBankProblems();
    const fresh = problems.filter(p => !bankProblemsShown.has(p));
    if (!fresh.length) return;
    fresh.forEach(p => bankProblemsShown.add(p));
    showNotice(fresh.length === 1 ? 'A bank account couldn\'t update' : fresh.length + ' bank accounts couldn\'t update', fresh.map(p => '• ' + p).join(' '));
}

function renderBankProblems() {
    const box = document.getElementById('bank-problems');
    if (!box) return;
    box.innerHTML = bankSyncProblems.length
        ? '<p class="info-note" style="text-align: left; color: #FF6B6B;">' + bankSyncProblems.map(escapeHTML).join('<br>') + '</p>'
        : '';
}
