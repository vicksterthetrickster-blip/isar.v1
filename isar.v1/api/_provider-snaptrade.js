// api/_provider-snaptrade.js — the SnapTrade adapter (brokers and crypto exchanges: CommSec,
// Moomoo, Coinbase…). OWNER ONLY.
//
// Same functions as the bank adapters (see _provider-banksync.js), so the same endpoints, the
// same "Connect a bank" list and the same sync handle it. What's different:
//   - It reads INVESTMENTS: each broker account's value, and what it holds (getBalance also
//     returns `holdings`, which the app shows on the account screen).
//   - No transactions (an investment account's value moves with prices, not only payments).
//
// SnapTrade Personal is one free key pair that reads the owner's own brokers, the same
// situation as BankSync's key. So this adapter says `ownerOnly`, and _providers.js checks the
// caller is the owner (ISAR_OWNER_USER_ID) before every function here runs, failing closed.
//
// Vercel settings it needs (never in code):
//   SNAPTRADE_CLIENT_ID, SNAPTRADE_CONSUMER_KEY    the Personal key pair (dashboard.snaptrade.com/api-key)
//   SNAPTRADE_USER_ID, SNAPTRADE_USER_SECRET       only if SnapTrade's dashboard gives you a user too
//                                                  (Personal keys normally don't need one)
//
// Connecting: Isar asks SnapTrade for a one-off link to its Connection Portal. You pick your
// broker there and log in through SnapTrade's screen (never Isar's). SnapTrade
// sends you back to Isar with ?status=SUCCESS&connection_id=… and the signed ticket.

import { createHmac } from 'crypto';
import { userError, errorKind } from './_server.js';

const ST_BASE = 'https://api.snaptrade.com';
const REQUEST_TIMEOUT_MS = 15000;
const CACHE_MS = 10 * 60 * 1000;     // SnapTrade Personal refreshes about daily; positions allow 10 reads a minute per account

export const name = 'snaptrade';
export const ownerOnly = true;       // _providers.js lets only the owner call anything here
export const ownerOnlyMessage = 'Broker connections aren\'t available on this Isar account.';
export const investments = true;     // the app treats its accounts as Investments, with holdings

function keys() {
    const clientId = String(process.env.SNAPTRADE_CLIENT_ID || '').trim();
    const consumerKey = String(process.env.SNAPTRADE_CONSUMER_KEY || '').trim();
    if (!clientId || !consumerKey) throw userError('SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY are not set in Vercel.');
    return { clientId, consumerKey };
}

// --- Request signing (SnapTrade's rule) ---
// Every request carries clientId + timestamp (seconds) in the address, and a `Signature` header:
// base64 HMAC-SHA256, keyed with the consumer key, of this JSON with keys sorted and no spaces:
//   { "content": <the JSON body, or null>, "path": "/accounts/all", "query": "<the query exactly as sent>" }
function sortedJSON(value) {
    if (Array.isArray(value)) return '[' + value.map(sortedJSON).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + sortedJSON(value[k])).join(',') + '}';
    }
    return JSON.stringify(value === undefined ? null : value);
}

function sign(consumerKey, content, path, query) {
    return createHmac('sha256', consumerKey).update(sortedJSON({ content: content, path: path, query: query })).digest('base64');
}

// Every SnapTrade request goes through here. Errors are readable and never include the keys.
async function stRequest(method, path, body) {
    const { clientId, consumerKey } = keys();
    const params = new URLSearchParams({ clientId: clientId, timestamp: String(Math.floor(Date.now() / 1000)) });
    if (process.env.SNAPTRADE_USER_ID && process.env.SNAPTRADE_USER_SECRET) {
        params.set('userId', process.env.SNAPTRADE_USER_ID.trim());
        params.set('userSecret', process.env.SNAPTRADE_USER_SECRET.trim());
    }
    const query = params.toString();
    const content = body && Object.keys(body).length ? body : null;

    let reply;
    try {
        reply = await fetch(ST_BASE + path + '?' + query, {
            method: method,
            headers: {
                Signature: sign(consumerKey, content, path, query),
                Accept: 'application/json',
                ...(content ? { 'Content-Type': 'application/json' } : {})
            },
            ...(content ? { body: JSON.stringify(content) } : {}),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
    } catch (e) {
        throw userError('SnapTrade didn\'t answer (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ').', { cause: e });
    }
    const text = await reply.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* not JSON: use the raw text below */ }
    if (!reply.ok) {
        const detail = (data && (data.detail || data.message || data.error)) || text.slice(0, 200) || 'no detail';
        // Only the owner gets this far: owner-facing hints are shown, SnapTrade's raw detail is logged.
        let error;
        if (reply.status === 401) error = userError('SnapTrade rejected Isar\'s keys (401). Check SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY in Vercel.');
        else if (reply.status === 429) error = userError('SnapTrade is limiting requests (429). Isar will try again later.');
        else error = new Error('SnapTrade said ' + reply.status + ': ' + (typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 200)));
        error.status = reply.status;
        throw error;
    }
    return data;
}

// A short memory of recent answers: the app syncs every 5 minutes, SnapTrade's data changes
// about once a day. (The owner check, in _providers.js, runs before any function here.)
const recent = new Map();
function cachedGet(path) {
    const hit = recent.get(path);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
    const promise = stRequest('GET', path);
    recent.set(path, { at: Date.now(), promise });
    promise.catch(() => recent.delete(path));      // never remember a failure
    return promise;
}

function asList(value) {
    if (Array.isArray(value)) return value;
    if (value && Array.isArray(value.results)) return value.results;
    return [];
}

function safeLogo(url) {
    return typeof url === 'string' && /^https:\/\/[^\s"'<>]+$/.test(url) && url.length < 500 ? url : null;
}

function numberOrNaN(value) {
    return value === null || value === undefined || value === '' ? NaN : Number(value);
}

function upper(value) {
    return typeof value === 'string' && value ? value.trim().toUpperCase() : null;
}

async function allAccounts() {
    return asList(await cachedGet('/accounts/all')).filter(a => a && a.id);
}

async function connections() {
    return asList(await cachedGet('/authorizations')).filter(c => c && c.id);
}

// --- The entries in "Connect a bank", after any country's banks. No SnapTrade request needed. ---
// Each opens the same SnapTrade screen, where you pick the broker; the names are there so
// searching "coinbase" or "moomoo" in the Add tab finds it. The saved connection is named after
// the broker you actually picked.
const BROKER_ENTRIES = ['CommSec', 'Moomoo', 'Coinbase', 'Other broker or crypto exchange'];

export async function listBanks(country) {
    let note = 'Investments, through SnapTrade · pick it on SnapTrade\'s screen';
    try { keys(); } catch (e) { note = 'SnapTrade keys aren\'t set in Vercel yet'; }
    return BROKER_ENTRIES.map(name => ({ name: name, country: country, kind: 'broker', logo: null, maxConsentDays: null, bankId: 'snaptrade', note: note }));
}

// --- Connecting: a one-off link (lasts 5 minutes) to SnapTrade's Connection Portal ---
export async function startConnect({ state, redirectUrl }) {
    const back = redirectUrl + '?provider=snaptrade&state=' + encodeURIComponent(state);
    const data = await stRequest('POST', '/snapTrade/login', {
        connectionType: 'read',          // read-only: Isar can never trade
        immediateRedirect: true,         // straight back to Isar when done
        customRedirect: back
    });
    if (!data || !safeLogo(data.redirectURI)) throw userError('SnapTrade didn\'t send a link to its connection screen.');
    return data.redirectURI;
}

// The broker's name and logo, from its connection.
function brokerOf(connection) {
    const broker = (connection && connection.brokerage) || {};
    return {
        name: String(broker.display_name || broker.name || (connection && connection.name) || 'Broker'),
        logo: safeLogo(broker.aws_s3_square_logo_url) || safeLogo(broker.aws_s3_logo_url)
    };
}

function accountLabel(account, brokerName) {
    if (account.display_name) return String(account.display_name);
    return brokerName + (account.masked_account_number ? ' ' + String(account.masked_account_number).replace(/\*+/g, '…') : '');
}

// What's saved in bank_connections for each account (no values: those are read live).
function savedShape(account, connectionId, broker) {
    return {
        uid: account.id,
        accountId: account.id,
        bankId: connectionId,
        name: accountLabel(account, broker.name),
        currency: upper(account.net_value && account.net_value.currency),
        product: 'investment',
        logo: broker.logo
    };
}

// `code` is the connection SnapTrade sent back, or "latest" if it didn't name one.
export async function completeConnect({ code }) {
    const list = await stRequest('GET', '/authorizations').then(asList);
    const connection = list.find(c => c.id === code) ||
        list.filter(c => !c.disabled).sort((a, b) => String(b.created_date).localeCompare(String(a.created_date)))[0];
    if (!connection) throw userError('SnapTrade has no broker connected yet. Try connecting again.');
    recent.clear();                                  // the account list just changed
    const broker = brokerOf(connection);
    const accounts = (await allAccounts()).filter(a => a.connection_id === connection.id);
    return {
        bankName: broker.name,
        country: 'AU',
        sessionId: connection.id,                    // not a secret: useless without the keys
        validUntil: null,                            // SnapTrade keeps the connection until you remove it
        accounts: accounts.map(a => savedShape(a, connection.id, broker)),
        // SnapTrade often needs a few minutes for a new broker's first read. The connection is
        // saved anyway, and its accounts appear on a later sync (refreshAccounts).
        accountsMayFollow: true
    };
}

// The connection's accounts as SnapTrade lists them now; bank-sync.js keeps the saved list current.
export async function refreshAccounts({ connection }) {
    const found = (await connections()).find(c => c.id === connection.session_id);
    const broker = found ? brokerOf(found) : { name: connection.bank_name || 'Broker', logo: null };
    return (await allAccounts()).filter(a => a.connection_id === connection.session_id)
        .map(a => savedShape(a, connection.session_id, broker));
}

// --- Value and holdings ---
// SnapTrade's instrument kinds -> Isar's holding kinds (holdings.js).
const KIND = {
    etf: 'etf', stock: 'stock', adr: 'stock', preferred_stock: 'stock', cfd: 'stock',
    mutualfund: 'fund', cef: 'fund', bond: 'fund', crypto: 'crypto', tokenized_asset: 'crypto', cash: 'cash'
};

// Each position as an Isar holding, plus cash. Anything that can't be read is reported in
// `skipped` (shown by the app), never dropped silently.
async function holdingsOf(accountId) {
    const id = encodeURIComponent(accountId);
    const [positions, balances] = await Promise.all([
        cachedGet('/accounts/' + id + '/positions/all').then(asList),
        cachedGet('/accounts/' + id + '/balances').then(asList)
    ]);
    const holdings = [];
    const skipped = [];
    positions.forEach(p => {
        const instrument = (p && p.instrument) || {};
        const symbol = String(instrument.symbol || instrument.raw_symbol || '').trim();
        const quantity = numberOrNaN(p.units);
        const price = numberOrNaN(p.price);
        const currency = upper(p.currency) || upper(instrument.currency);
        if (!symbol || !Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(price) || price < 0 || !currency) {
            skipped.push((symbol || 'A position') + ' (' + [p.units, p.price, currency].map(String).join(' / ') + ')');
            return;
        }
        if (quantity === 0) return;
        // Cost isn't passed on yet: SnapTrade's `cost_basis` may be per share or in total, and a
        // wrong "gain" is worse than none. Check it in "What SnapTrade sends" before adding it.
        holdings.push({
            symbol: symbol.slice(0, 20),
            name: String(instrument.description || symbol).slice(0, 80),
            kind: KIND[String(instrument.kind || '').toLowerCase()] || 'stock',
            quantity: quantity,
            price: price,
            currency: currency
        });
    });
    balances.forEach(b => {
        const code = upper(b && b.currency && (b.currency.code || b.currency));
        const cash = numberOrNaN(b && b.cash);
        if (!code || !Number.isFinite(cash) || cash === 0) return;
        // Negative cash is money owed to the broker (a margin loan): it's a debt, so it's a
        // holding with a NEGATIVE quantity, which lowers the account's total and net worth.
        holdings.push({ symbol: code, name: cash < 0 ? 'Owed to broker (margin)' : 'Cash', kind: 'cash', quantity: Math.round(cash * 100) / 100, price: 1, currency: code });
    });
    return { holdings, skipped };
}

export async function getBalance({ account }) {
    const found = (await allAccounts()).find(a => a.id === (account.accountId || account.uid));
    if (!found) throw userError('SnapTrade no longer lists this account. Connect the broker again in Isar.');
    const value = numberOrNaN(found.net_value && found.net_value.amount);
    const currency = upper(found.net_value && found.net_value.currency) || account.currency;
    let held = { holdings: null, skipped: [] };
    try {
        held = await holdingsOf(found.id);
    } catch (e) {
        if (!Number.isFinite(value)) throw e;        // no holdings and no value: nothing to show
        console.error('[isar api] SnapTrade holdings failed:', errorKind(e));     // the kind only: SnapTrade's reply can name accounts
        held.skipped = ['Holdings couldn\'t be read (' + (e.expose ? e.message : 'SnapTrade didn\'t answer') + ')'];
    }
    if (!Number.isFinite(value) && !(held.holdings && held.holdings.length)) {
        throw userError('SnapTrade hasn\'t read this account yet. It can take a few minutes after connecting.');
    }
    return {
        balance: Number.isFinite(value) ? value : null,
        currency: currency,
        balanceType: 'current',
        holdings: held.holdings,
        holdingsSkipped: held.skipped
    };
}

// Investment accounts don't use transactions in Isar yet.
export async function getTransactions() {
    return { transactions: [], truncated: false, skipped: [] };
}

// Exactly what SnapTrade sends for this connection, for the "What SnapTrade sends" screen.
// Account numbers are already masked by SnapTrade.
export async function rawAccounts({ connection }) {
    const accounts = (await allAccounts()).filter(a => a.connection_id === connection.session_id);
    const out = [];
    for (const a of accounts) {
        const copy = JSON.parse(JSON.stringify(a));
        const id = encodeURIComponent(a.id);
        try { copy.isarRawPositions = await cachedGet('/accounts/' + id + '/positions/all'); } catch (e) { copy.isarRawPositions = { error: e.message }; }
        try { copy.isarRawBalances = await cachedGet('/accounts/' + id + '/balances'); } catch (e) { copy.isarRawBalances = { error: e.message }; }
        out.push(copy);
    }
    return out;
}

export function logoFor(connection) {
    const first = asList(connection.accounts)[0];
    return (first && safeLogo(first.logo)) || null;
}
