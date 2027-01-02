// api/_provider-banksync.js — the BankSync adapter (Australia: CommBank, Revolut AU). OWNER ONLY.
//
// Same six functions as every adapter (see _provider-enablebanking.js), plus one rule that
// matters more than anything else in this file:
//
//   THE BANKSYNC KEY READS THE OWNER'S OWN BANKS. Nobody else may ever reach it.
//
// Enable Banking gives each person their own session, so person A's session can only read
// person A's bank. BankSync is different: one key (BANKSYNC_API_KEY, in Vercel only) reads every
// bank connected in the owner's BankSync workspace. If any signed-in Isar person could make this
// server use that key, they would see the owner's money. So this adapter says `ownerOnly`, and
// _providers.js checks the caller is the owner (ISAR_OWNER_USER_ID) before EVERY function here
// runs. Checking the PERSON, not the saved connection row, is deliberate: anyone can write rows
// into their own bank_connections, including fake ones pointing at the owner's account ids, and
// the check still refuses them. If ISAR_OWNER_USER_ID isn't set, nobody gets through.
//
// Connecting works differently from Enable Banking: the owner logs in to CommBank / Revolut
// inside BankSync's own app (Australia's CDR consent screen). Pressing Connect in Isar just
// links an already-connected BankSync bank to the owner's Isar account; no bank login happens here.

import { userError } from './_server.js';

const BS_BASE = 'https://api.banksync.io/v1';
const REQUEST_TIMEOUT_MS = 15000;
const MAX_PAGES = 5;                       // BankSync allows 10 requests a minute on Standard
const CACHE_MS = 5 * 60 * 1000;            // BankSync refreshes daily; no need to ask more often

export const name = 'banksync';
export const ownerOnly = true;             // _providers.js lets only the owner call anything here
export const ownerOnlyMessage = 'Australian bank connections aren\'t available on this Isar account.';

// --- Every BankSync request goes through here ---
// Returns BankSync's whole reply ({ success, data, ... }). Errors are readable and never
// include the key.
async function bsRequest(path) {
    const key = process.env.BANKSYNC_API_KEY;
    if (!key) throw userError('BANKSYNC_API_KEY is not set in Vercel.');

    let reply;
    try {
        reply = await fetch(BS_BASE + path, {
            headers: { 'X-API-Key': key, Accept: 'application/json' },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
    } catch (e) {
        throw userError('BankSync didn\'t answer (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ').', { cause: e });
    }
    const text = await reply.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (e) { /* not JSON: use the raw text below */ }

    if (!reply.ok || (body && body.success === false)) {
        const problem = body && (body.error || body.message);
        const detail = (typeof problem === 'string' ? problem : (problem && problem.message)) || text.slice(0, 200) || 'no detail';
        const code = body && body.code;
        // Only the owner ever gets this far, so the owner-facing hints are shown; BankSync's raw
        // detail goes to Vercel's logs instead of the screen (publicMessage in _server.js).
        let message = null;
        if (reply.status === 409 && code === 'reauth_required') message = 'consent_expired';   // reconnect it in the BankSync app
        else if (reply.status === 401) message = 'BankSync rejected Isar\'s key (401). Check BANKSYNC_API_KEY in Vercel.';
        else if (reply.status === 403) message = 'BankSync refused (403). The key may be missing the banks:read scope, or the plan may not include the API (Standard or above).';
        else if (reply.status === 429) message = 'BankSync is limiting requests (429). Isar will try again in ' + (reply.headers.get('retry-after') || '60') + ' seconds or later.';
        const error = message ? userError(message) : new Error('BankSync said ' + reply.status + ': ' + detail);
        error.status = reply.status;
        throw error;
    }
    return body;
}

function dataOf(body) {
    return body && Object.hasOwn(body, 'data') ? body.data : body;
}

// A short memory of recent answers, so the balance check every 5 minutes doesn't use up
// BankSync's 10-requests-a-minute limit. (The owner check, in _providers.js, runs before any
// function here, so before the memory is read.)
const recent = new Map();
async function cachedGet(path) {
    const hit = recent.get(path);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
    const promise = bsRequest(path).then(dataOf);
    recent.set(path, { at: Date.now(), promise });
    promise.catch(() => recent.delete(path));      // never remember a failure
    return promise;
}

function asList(value) {
    return Array.isArray(value) ? value : [];
}

// Only plain web addresses are kept as logos (they're saved with the account).
function safeLogo(icon) {
    return typeof icon === 'string' && /^https:\/\/[^\s"'<>]+$/.test(icon) && icon.length < 500 ? icon : null;
}

// A bank's connection status in BankSync, lower case, or null if BankSync didn't say.
// BankSync documents a bank `status` of "connected" or "error", and a `connectionStatus` object
// whose `connected` is true or false. Only those documented values are read, so a value Isar
// doesn't know never raises a false alarm by itself. (20 Dec: Revolut's feed froze for 9 days
// while Isar still said "Updated just now"; the status is one of the signs now shown.)
export function bankStatusOf(bank) {                // exported for tests/bank-freshness.test.mjs
    if (!bank || typeof bank !== 'object') return null;
    if (typeof bank.status === 'string' && bank.status.trim()) return bank.status.trim().toLowerCase().slice(0, 30);
    const connection = bank.connectionStatus;
    if (!connection || typeof connection !== 'object') return null;
    if (connection.connected === false || String(connection.status || '').toLowerCase() === 'error') return 'error';
    return connection.connected === true ? 'connected' : null;
}

function isConnected(bank) {
    const status = bankStatusOf(bank);
    return status === null || status === 'connected';
}

const BANK_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

// An account's real currency. Australia's open-banking standard says a missing currency means
// AUD, so Revolut's EUR and THB accounts arrive labelled "AUD" even though their amounts are in
// euros and baht. The name says the truth ("EUR Transaction Account"), so a currency code in
// the name wins over a reported AUD. A non-AUD reported currency is always trusted.
const ISO_CURRENCIES = new Set(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : []);

export function currencyOf(account) {
    const reported = account.currency ? String(account.currency).trim().toUpperCase() : null;
    if (reported && reported !== 'AUD') return reported;
    const words = String(account.accountName || '') + ' ' + String(account.accountType || '');
    const named = (words.match(/\b[A-Z]{3}\b/g) || []).find(code => ISO_CURRENCIES.has(code));
    return named || reported;
}

async function findBank(id) {
    if (!BANK_ID_PATTERN.test(String(id || ''))) return null;
    const banks = asList(await cachedGet('/banks'));
    return banks.find(bank => bank.id === id) || null;
}

// --- The bank list: the banks connected in the owner's BankSync workspace ---
export async function listBanks(country) {
    const banks = asList(await cachedGet('/banks'));
    return banks.map(bank => ({
        name: bank.name,
        country: 'AU',
        logo: safeLogo(bank.icon),
        maxConsentDays: null,
        bankId: bank.id,
        note: isConnected(bank) ? 'Connected in BankSync' : 'Reconnect it in the BankSync app first'
    }));
}

// --- Connecting: no bank login here (that happened in BankSync's app). Isar sends you straight
// back to itself with the BankSync bank id as the "code", so the normal finish step
// (bank-complete, which checks the signed ticket) saves it to your Isar account. ---
export async function startConnect({ bank, state, redirectUrl }) {
    const found = (await findBank(bank.id)) ||
        asList(await cachedGet('/banks')).find(b => b.name === bank.name);
    if (!found) throw userError('That bank isn\'t in your BankSync account. Connect it in the BankSync app first.');
    if (!isConnected(found)) throw userError(found.name + ' needs reconnecting in the BankSync app first.');
    return redirectUrl + '?code=' + encodeURIComponent(found.id) + '&state=' + encodeURIComponent(state);
}

// --- One card, several currencies (CommBank Travel Money, Revolut) ---
// Australia's open-banking standard sends a multi-currency card as ONE account with extra
// "purses" (one balance per currency). BankSync's documented account has only one amount and
// one currency, so purses may be missing, or passed along under a name it doesn't document.
// So this looks anywhere in the account (up to 3 levels deep) for a list of
// { currency, amount } items, whatever it's called, and makes each one its own Isar account
// ("Travel Money Card · EUR"). The bank screen shows them together under the card.

// Both are "number or null" in BankSync's spec. Number(null) is 0, so null is caught first,
// or a missing balance would show as $0 instead of as a problem.
function numberOrNaN(value) {
    if (value && typeof value === 'object') value = value.amount ?? value.value;
    return value === null || value === undefined || value === '' ? NaN : Number(value);
}

const PURSE_AMOUNT_KEYS = ['amount', 'balance', 'currentBalance', 'availableBalance', 'value'];

function purseAmount(item) {
    for (const key of PURSE_AMOUNT_KEYS) {
        const n = numberOrNaN(item[key]);
        if (Number.isFinite(n)) return n;
    }
    return NaN;
}

function isPurse(item) {
    return item && typeof item === 'object' && !Array.isArray(item) &&
        ISO_CURRENCIES.has(String(item.currency || '').toUpperCase()) && Number.isFinite(purseAmount(item));
}

function findPurses(value, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 3) return [];
    for (const [key, inner] of Object.entries(value)) {
        if (key === 'links') continue;
        if (Array.isArray(inner) && inner.length && inner.every(isPurse)) {
            return inner.map(p => ({ currency: String(p.currency).toUpperCase(), balance: purseAmount(p) }));
        }
        if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
            const found = findPurses(inner, depth + 1);
            if (found.length) return found;
        }
    }
    return [];
}

// --- Which of BankSync's two balances to show (18 Dec) ---
// BankSync sends two amounts per account:
//   balance           the booked ("current") balance. Card payments still pending are NOT taken off yet.
//   availableBalance  what you can spend now: pending payments already taken off. This is the
//                     number the bank's own app shows (Revolut EUR: balance 103.64, available
//                     70.65, the app says 70,65 €; the 32,99 € gap was card payments not yet settled).
// For a credit card, though, "available" means unused credit (limit minus what you owe). That is
// the bank's money, not yours, and must never be shown as money you have. The same goes for an
// everyday account with an arranged overdraft: its available can include the overdraft.
// So the available balance is used ONLY when all of these are true:
//   - the account is a deposit account (everyday/transaction or savings type);
//   - it has no credit limit (creditLimit is 0 or missing);
//   - the available amount is a real number;
//   - it isn't MORE than the booked balance (more would mean an overdraft or credit is in it).
// Otherwise the booked balance is kept, as before (or the available one if no booked balance came).
// `balanceType` says honestly which one it is: the app uses it to decide whether pending payments
// are already in the balance when it works out past balances (bankconnect.js).
const DEPOSIT_ACCOUNT_TYPES = new Set(['checking', 'savings', 'transaction', 'deposit', 'current', 'trans_and_savings_accounts']);

export function chooseBalance(account) {            // exported for tests/banksync-balance.test.mjs
    const booked = numberOrNaN(account.balance);
    const available = numberOrNaN(account.availableBalance);
    const type = String(account.accountType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const limit = numberOrNaN(account.creditLimit);
    const noCredit = !Number.isFinite(limit) || limit === 0;
    if (DEPOSIT_ACCOUNT_TYPES.has(type) && noCredit && Number.isFinite(available) &&
        (!Number.isFinite(booked) || available <= booked)) {
        return { balance: available, balanceType: 'available' };
    }
    const noBooked = account.balance === null || account.balance === undefined;
    return { balance: numberOrNaN(account.balance ?? account.availableBalance), balanceType: noBooked ? 'available' : 'current' };
}

// One BankSync account -> one or more Isar accounts, each with ONE currency and its balance.
function expandAccount(account) {
    const name = account.accountName || null;
    const currency = currencyOf(account);
    const purses = findPurses(account);
    if (!purses.length) {
        const chosen = chooseBalance(account);
        return [{ uid: account.id, accountId: account.id, name: name, currency: currency, balance: chosen.balance, balanceType: chosen.balanceType, product: account.accountType || null }];
    }
    // A card with purses keeps the booked main balance, as before: it is also used below to tell
    // whether a purse already covers it, and changing that could count money twice.
    const balance = numberOrNaN(account.balance ?? account.availableBalance);

    const label = name || 'Account';
    const list = purses.map(p => ({
        uid: account.id + ':' + p.currency, accountId: account.id, parentName: label, purseCurrency: p.currency,
        name: label + ' · ' + p.currency, currency: p.currency, balance: p.balance, product: account.accountType || null
    }));
    // The main balance is a currency of its own, unless a purse already covers it.
    if (Number.isFinite(balance) && balance !== 0 && !purses.some(p => p.currency === currency || p.balance === balance)) {
        // Its label may be the "missing means AUD" default, so its transactions are "everything
        // not in another purse" rather than "only AUD".
        list.unshift({ uid: account.id, accountId: account.id, parentName: label, otherCurrencies: purses.map(p => p.currency),
            name: label + ' · ' + currency, currency: currency, balance: balance, product: account.accountType || null });
    }
    return list;
}

// What's saved in bank_connections for each Isar account (no balances: those are read live).
function savedShape(expanded, bankId, logo) {
    return {
        uid: expanded.uid,
        accountId: expanded.accountId,
        bankId: bankId,
        name: expanded.name,
        parentName: expanded.parentName || null,
        purseCurrency: expanded.purseCurrency || null,
        otherCurrencies: expanded.otherCurrencies || null,
        currency: expanded.currency,
        product: expanded.product,
        logo: logo
    };
}

async function liveAccounts(bankId) {
    return asList(await cachedGet('/banks/' + encodeURIComponent(bankId) + '/accounts')).filter(a => a && a.id);
}

export async function completeConnect({ code }) {
    const bank = await findBank(code);
    if (!bank) throw userError('That bank isn\'t in your BankSync account any more.');
    const accounts = asList(dataOf(await bsRequest('/banks/' + encodeURIComponent(bank.id) + '/accounts')))
        .filter(account => account && account.id);
    const logo = safeLogo(bank.icon);
    return {
        bankName: bank.name || 'Bank',
        country: 'AU',
        sessionId: bank.id,              // not a secret: useless without the key, which only the owner's requests can use
        validUntil: null,                // consent is managed in BankSync's app
        accounts: accounts.flatMap(expandAccount).map(e => savedShape(e, bank.id, logo))
    };
}

// The bank's accounts as BankSync lists them right now, in the saved shape. bank-sync.js uses
// this to keep the saved list current (new accounts, a card that gained a currency).
export async function refreshAccounts({ connection }) {
    const bankId = connection.session_id;
    const logo = (asList(connection.accounts)[0] || {}).logo || null;
    return (await liveAccounts(bankId)).flatMap(expandAccount).map(e => savedShape(e, bankId, logo));
}

// Exactly what BankSync sends for this bank's accounts, for the "What BankSync sends" screen,
// so a reading problem can be seen instead of guessed. Account numbers are cut to the last 4.
// Each account also carries `isarRawTransactions` (25 Dec): its RAW_TX_SHOWN most recent
// transactions from the last RAW_TX_DAYS days, exactly as sent, so which date fields BankSync
// fills (date, authorizedDate) can be checked instead of guessed. One request per account, first
// page only, remembered for 5 minutes, and at most RAW_TX_ACCOUNTS accounts, so opening the
// screen stays inside BankSync's 10 requests a minute. Card holder names are hidden.
const RAW_TX_DAYS = 14;
const RAW_TX_SHOWN = 10;
const RAW_TX_ACCOUNTS = 6;

function maskRaw(item) {
    const copy = JSON.parse(JSON.stringify(item));
    if (typeof copy.accountNumber === 'string') copy.accountNumber = '…' + copy.accountNumber.slice(-4);
    if (typeof copy.cardholder === 'string' && copy.cardholder) copy.cardholder = '(hidden)';
    delete copy.links;
    return copy;
}

async function rawTransactions(bankId, accountId) {
    const to = tomorrowUTC();
    const start = new Date();
    start.setUTCDate(start.getUTCDate() - RAW_TX_DAYS);
    const from = start.toISOString().slice(0, 10);
    const data = await cachedGet('/banks/' + encodeURIComponent(bankId) + '/accounts/' + encodeURIComponent(accountId) +
        '/transactions?from=' + from + '&to=' + to);
    const list = Array.isArray(data) ? data : asList(data && (data.transactions || data.items));
    return list.filter(tx => tx && typeof tx === 'object')
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
        .slice(0, RAW_TX_SHOWN)
        .map(maskRaw);
}

export async function rawAccounts({ connection }) {
    const bankId = connection.session_id;
    const out = [];
    let stopped = null;
    for (const [i, a] of (await liveAccounts(bankId)).entries()) {
        const copy = maskRaw(a);
        if (stopped || i >= RAW_TX_ACCOUNTS) {
            copy.isarRawTransactions = { error: stopped || 'Not read: only the first ' + RAW_TX_ACCOUNTS + ' accounts are shown (BankSync\'s request limit).' };
        } else {
            try {
                copy.isarRawTransactions = await rawTransactions(bankId, a.id);
            } catch (e) {
                // A readable reason only, never BankSync's raw reply.
                copy.isarRawTransactions = { error: e.expose ? e.message : 'BankSync couldn\'t send them (' + (e.status || 'no answer') + ').' };
                if (e.status === 429) stopped = 'Not read: BankSync is limiting requests. Try again in a minute.';
            }
        }
        out.push(copy);
    }
    return out;
}

// --- Balances: one request per bank covers all its accounts ---
export async function getBalance({ account }) {
    const accountId = account.accountId || account.uid;
    const found = (await liveAccounts(account.bankId)).find(a => a.id === accountId);
    if (!found) throw userError('BankSync no longer lists this account. Connect the bank again in Isar.');
    const mine = expandAccount(found).find(e => e.uid === account.uid);
    if (!mine) throw userError('BankSync no longer lists this currency on the account.');
    if (!Number.isFinite(mine.balance)) throw userError('BankSync hasn\'t received a balance for this account yet. Open the BankSync app and let it sync.');
    return { balance: mine.balance, currency: mine.currency || account.currency, balanceType: mine.balanceType || 'current' };
}

// --- How fresh the bank's data is (20 Dec) ---
// BankSync serves the last data it got from the bank. When Revolut's feed froze (balances
// stopped on 15 Dec, transactions about 9 Dec), BankSync kept answering with the old numbers,
// so every read "worked" and Isar said "Updated just now" for 9 days. A read succeeding says
// nothing about how old the data is. BankSync documents two times for that, on an account's
// balance (GET /banks/{bank}/accounts/{account}/balances):
//   balanceAsOf  when the provider last refreshed the balance from the bank. null = UNKNOWN,
//                not fresh and not stale.
//   retrievedAt  when BankSync last read it from the provider.
// The account's `updatedAt` and the consent date are never used: `updatedAt` showed today's
// time all through the freeze.
// One balance per bank is asked for (a bank's accounts refresh together), and the answer is
// remembered for an hour: BankSync allows 10 requests a minute, and the warning works in days.
const FEED_CACHE_MS = 60 * 60 * 1000;
const feedCache = new Map();               // bank id -> { at, promise }

function isoTime(value) {
    if (typeof value !== 'string' || !value) return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function balanceTimes(bankId, accounts) {
    // In case BankSync also puts them on the account itself: then no extra request is needed.
    const own = accounts.find(a => isoTime(a.balanceAsOf) || isoTime(a.retrievedAt));
    if (own) return Promise.resolve({ asOf: isoTime(own.balanceAsOf), retrievedAt: isoTime(own.retrievedAt) });
    if (!accounts.length) return Promise.resolve({ asOf: null, retrievedAt: null });
    const hit = feedCache.get(bankId);
    if (hit && Date.now() - hit.at < FEED_CACHE_MS) return hit.promise;
    const path = '/banks/' + encodeURIComponent(bankId) + '/accounts/' + encodeURIComponent(accounts[0].id) + '/balances';
    const promise = bsRequest(path).then(dataOf).then(data => {
        const balance = Array.isArray(data) ? data[0] : data;
        return { asOf: isoTime(balance && balance.balanceAsOf), retrievedAt: isoTime(balance && balance.retrievedAt) };
    }).catch(error => {
        // Unknown is not stale: no warning, and no asking again for an hour (rate limit).
        console.error('[isar api] BankSync balance times failed:', error.status || error.name);   // the kind only, never the reply
        return { asOf: null, retrievedAt: null };
    });
    feedCache.set(bankId, { at: Date.now(), promise });
    return promise;
}

// { status, asOf, retrievedAt } for one bank connection; any of them may be null (unknown).
// bank-sync.js sends it with every account of the bank, and the app decides whether to warn.
export async function bankFeed({ connection }) {
    const bankId = connection.session_id;
    const bank = await findBank(bankId);
    const accounts = bank ? await liveAccounts(bankId) : [];
    const times = await balanceTimes(bankId, accounts);
    return { status: bankStatusOf(bank), asOf: times.asOf, retrievedAt: times.retrievedAt };
}

// --- Transactions ---
function isoDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

function textOf(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.filter(v => typeof v === 'string').join(', ');
    if (value && typeof value === 'object') return String(value.primary || value.name || value.detailed || '');
    return '';
}

// Which day a transaction happened (25 Dec). BankSync's spec lists two dates, with no description:
//   date            required. For a settled (booked) payment this is the day it SETTLED, which
//                   for Revolut is 1-2 days after you paid (a Bolt ride paid 15 Dec showed 17 Dec).
//   authorizedDate  optional. The day the payment was approved at the till: the day you paid.
// So authorizedDate is used when it comes, and `date` when it doesn't (exactly as before).
// An authorizedDate LATER than `date` can't be "when you paid" (a payment settles after it is
// approved, never before), so then `date` is kept. That also keeps a transaction's day inside the
// range Isar asked BankSync for, so the app's merge (mergeBankTransactions) still replaces it by id.
// Only the calendar day written in the text is used, never converted between time zones: the
// server runs in UTC and you may not, so converting would move a payment to the wrong day.
export function transactionDate(tx) {               // exported for tests/banksync-dates.test.mjs
    const settled = isoDate(tx.date);
    const paid = isoDate(tx.authorizedDate);
    if (paid && (!settled || paid <= settled)) return paid;
    return settled;
}

// The exact moment the bank posted a transaction, as an ISO time in UTC, or null (1 Jan 2027).
// BankSync's days (`date`, `authorizedDate`) are SYDNEY days: a top-up made at 15:29 on 23 Dec in
// Spain (2026-12-23T14:29:33Z) came with authorizedDate 24 Dec. Revolut's raw data also carries
// `providerPostingDateTime`, a real moment in UTC (not in BankSync's spec; other banks may not
// send it). The server runs in UTC and doesn't know your time zone, so it only passes the moment
// on; the app turns it into YOUR day (bankDayInYourZone in js/bankconnect.js).
// Only a full time with a zone (Z or +hh:mm) counts. A time of exactly midnight is ignored: that
// is how a day with no time gets written, and it isn't a real moment. That means midnight as
// written, and also exact midnight in SYDNEY: CommBank's Travel Money card sent
// 2026-12-20T13:00:00Z, which is 00:00:00 on 21 Dec in Sydney (AEDT, UTC+11): a Sydney day.
const POSTED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const SYDNEY_CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Australia/Sydney', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function isSydneyMidnight(time) {
    return time % 1000 === 0 && SYDNEY_CLOCK.format(new Date(time)) === '00:00:00';
}
export function postedMoment(tx) {                   // exported for tests/banksync-dates.test.mjs
    const value = tx.providerPostingDateTime;
    if (typeof value !== 'string' || !POSTED_AT_PATTERN.test(value)) return null;
    if (/T00:00(:00(\.0+)?)?(Z|[+-])/.test(value)) return null;
    const time = Date.parse(value);
    if (!Number.isFinite(time) || isSydneyMidnight(time)) return null;
    return new Date(time).toISOString();
}

function toIsarTransaction(tx, index) {
    const amount = Number(tx.amount);                  // BankSync signs it: positive = money in, like Isar
    const date = transactionDate(tx);
    if (!Number.isFinite(amount) || !date) return null;
    const description = String(tx.merchantName || tx.description || tx.originalDescription || (amount >= 0 ? 'Money in' : 'Money out'));
    return {
        id: 'bs-' + (tx.id || [date, amount, index].join('-')),
        date: date,
        description: description.trim().slice(0, 140),
        category: tx.pending ? 'Pending' : (textOf(tx.category) || textOf(tx.providerCategory)).slice(0, 60),
        amount: amount,
        // When the bank posted it (UTC), or null. Used once by the app to pick your own day, then dropped.
        postedAt: postedMoment(tx),
        // The currency of this amount, or null if the bank didn't say. The app only works out past
        // balances from transactions all in the account's own currency (bankconnect.js): a travel
        // card's list mixes currencies, and adding baht to dollars gave nonsense (13 Dec).
        currency: tx.currency ? String(tx.currency).trim().toUpperCase() : null
    };
}

// BankSync's spec: `meta.cursor` carries on to the next page while `meta.hasMore` is true.
function nextCursorOf(body) {
    const meta = body && body.meta;
    if (!meta || meta.hasMore === false) return null;
    return typeof meta.cursor === 'string' && meta.cursor ? meta.cursor : null;
}

// The day after today in UTC: when the app doesn't send its own date (`to`), this still covers
// "today" for people ahead of UTC (an Australian morning is still yesterday in UTC).
function tomorrowUTC() {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
}

// Returns { transactions, truncated, skipped }. `truncated` is true when the page limit was
// reached with more still to come, so the app can say the list is incomplete.
export async function getTransactions({ account, from, to }) {
    to = to || tomorrowUTC();
    const path = '/banks/' + encodeURIComponent(account.bankId) + '/accounts/' + encodeURIComponent(account.accountId || account.uid) + '/transactions';
    // One currency of a multi-currency card: keep only that currency's transactions (or, for
    // the card's main balance, everything not in one of its other currencies).
    const only = account.purseCurrency || null;
    const others = Array.isArray(account.otherCurrencies) ? account.otherCurrencies : [];
    const transactions = [];
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        const body = await bsRequest(path + '?from=' + from + '&to=' + to + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        const data = dataOf(body);
        const list = Array.isArray(data) ? data : asList(data && (data.transactions || data.items));
        list.forEach(tx => {
            const txCurrency = tx.currency ? String(tx.currency).toUpperCase() : null;
            if (txCurrency && only && txCurrency !== only) return;
            if (txCurrency && others.includes(txCurrency)) return;
            const converted = toIsarTransaction(tx, transactions.length);
            if (converted) transactions.push(converted);
        });
        cursor = nextCursorOf(body);
        if (!cursor) break;
    }
    return { transactions, truncated: !!cursor, skipped: [] };
}

export function logoFor(connection) {
    const first = asList(connection.accounts)[0];
    return (first && safeLogo(first.logo)) || null;
}
