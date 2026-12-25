// api/_provider-enablebanking.js — the Enable Banking adapter (Europe and the UK, PSD2).
//
// Every provider adapter offers the same functions and returns Isar's own shapes, so the
// endpoints never know which provider they're talking to (see _providers.js):
//   listBanks(country)                                   -> [{ name, country, logo, maxConsentDays }]
//   startConnect({ bank, state, redirectUrl, request })  -> the bank's URL to send the person to
//   completeConnect({ code, request })                   -> { bankName, country, sessionId, accounts, validUntil }
//   getBalance({ connection, account, request })         -> { balance, currency, balanceType }
//   getTransactions({ connection, account, from, to, request })
//                                                        -> { transactions (Isar's shape, see js/transactions.js),
//                                                             truncated, skipped }
//   logoFor(connection)                                  -> the bank's logo URL
//   endConnection({ connection })                        -> ends the session; the bank's consent closes
//                                                           too "if possible" (only this adapter has it)
//
// Every request to Enable Banking is signed with Isar's private RSA key (a "JWT"), proving it
// really comes from our registered application. The key lives ONLY in Vercel's environment
// variables, never in this code.

import { createSign } from 'crypto';
import { userError } from './_server.js';

const EB_BASE = 'https://api.enablebanking.com';
const JWT_LIFETIME_SECONDS = 3600;        // 1 hour (their maximum is 24)
const CONSENT_DAYS = 89;                  // how long the bank access lasts (banks may cap it lower)
const MAX_PAGES = 20;                     // a safety stop; a year of everyday spending is a few pages
const REQUEST_TIMEOUT_MS = 15000;

export const name = 'enablebanking';

// Vercel normally keeps the key's line breaks, but some ways of pasting turn them into the
// characters \ and n. This repairs that, so either form works.
function readPrivateKey() {
    const key = process.env.ENABLE_BANKING_PRIVATE_KEY;
    if (!key) throw new Error('ENABLE_BANKING_PRIVATE_KEY is not set in Vercel.');
    return key.includes('\\n') ? key.replace(/\\n/g, '\n') : key;
}

function makeJWT() {
    const appId = process.env.ENABLE_BANKING_APP_ID;
    if (!appId) throw new Error('ENABLE_BANKING_APP_ID is not set in Vercel.');
    const now = Math.floor(Date.now() / 1000);
    const header = { typ: 'JWT', alg: 'RS256', kid: appId };
    const payload = { iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: now, exp: now + JWT_LIFETIME_SECONDS };
    const unsigned = Buffer.from(JSON.stringify(header)).toString('base64url') + '.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    return unsigned + '.' + signer.sign(readPrivateKey(), 'base64url');
}

// "The person is here right now." Without these, banks treat a read as a background job and
// allow only about 4 a day (PSD2). Pass the incoming request as `psu` when the person opened the app.
function psuHeaders(request) {
    if (!request) return {};
    const headers = {};
    const ip = String(request.headers['x-forwarded-for'] || request.headers['x-real-ip'] || '').split(',')[0].trim();
    if (ip) headers['Psu-Ip-Address'] = ip;
    if (request.headers['user-agent']) headers['Psu-User-Agent'] = request.headers['user-agent'];
    if (request.headers['accept-language']) headers['Psu-Accept-Language'] = request.headers['accept-language'];
    return headers;
}

// Throws an error with Enable Banking's detail (logged on the server, not shown) if it refuses.
// Gives up after 15 seconds, like the other providers, so one slow bank can't stall a sync.
async function ebRequest(path, options = {}) {
    let reply;
    try {
        reply = await fetch(EB_BASE + path, {
            method: options.method || 'GET',
            headers: {
                Authorization: 'Bearer ' + makeJWT(),
                ...psuHeaders(options.psu),
                ...(options.body ? { 'Content-Type': 'application/json' } : {})
            },
            ...(options.body ? { body: JSON.stringify(options.body) } : {}),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
    } catch (e) {
        throw userError('The bank didn\'t answer (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ').', { cause: e });
    }
    const text = await reply.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* not JSON: keep the raw text below */ }
    if (!reply.ok) {
        const detail = (data && (data.message || data.error || data.detail)) || text.slice(0, 200) || 'no detail';
        const error = new Error('Enable Banking said ' + reply.status + ': ' + detail);
        error.status = reply.status;
        throw error;
    }
    return data;
}

// --- Ending a connection ("Delete my account") ---
// DELETE /sessions/{session_id}. Enable Banking's reference: "Delete session by session ID. PSU's
// bank consent will be closed automatically if possible". So the bank access ends now instead of
// when its 89 days run out. A session that's already gone (404) counts as ended.
export async function endConnection({ connection }) {
    if (!connection || !connection.session_id) return;
    try {
        await ebRequest('/sessions/' + encodeURIComponent(connection.session_id), { method: 'DELETE' });
    } catch (error) {
        if (error.status !== 404) throw error;
    }
}

// --- The bank list (personal accounts only; Isar isn't a business tool yet) ---
export async function listBanks(country) {
    const data = await ebRequest('/aspsps?country=' + country);
    return (data.aspsps || [])
        .filter(bank => !(bank.psu_types || []).length || bank.psu_types.includes('personal'))
        .map(bank => ({
            name: bank.name,
            country: bank.country,
            logo: bank.logo,
            // How long a consent can last before the bank makes you approve again (days).
            maxConsentDays: bank.maximum_consent_validity ? Math.round(bank.maximum_consent_validity / 86400) : null
        }));
}

// --- Connecting: an ACCOUNT INFORMATION consent (reading only; payments are a different
// permission Isar never requests and isn't registered for) ---
export async function startConnect({ bank, state, redirectUrl }) {
    const auth = await ebRequest('/auth', {
        method: 'POST',
        body: {
            access: { valid_until: new Date(Date.now() + CONSENT_DAYS * 24 * 60 * 60 * 1000).toISOString() },
            aspsp: { name: bank.name, country: bank.country },
            state: state,
            redirect_url: redirectUrl,
            psu_type: 'personal'
        }
    });
    return auth.url;
}

// Swaps the bank's one-time code for a session. Some account fields are shown only once, at
// this moment — so they're returned for saving now.
export async function completeConnect({ code }) {
    const session = await ebRequest('/sessions', { method: 'POST', body: { code: code } });
    return {
        bankName: (session.aspsp && session.aspsp.name) || 'Bank',
        country: (session.aspsp && session.aspsp.country) || '',
        sessionId: session.session_id,
        validUntil: (session.access && session.access.valid_until) || null,
        accounts: (session.accounts || []).map(account => ({
            uid: account.uid,
            name: account.name || null,
            currency: account.currency || null,
            iban: (account.account_id && account.account_id.iban) || null,
            product: account.product || null
        }))
    };
}

// --- What an account is called in Isar ---
// Enable Banking's `name` for an account is the account HOLDER's name ("Account holder(s) name"
// in its API reference), so for a personal account it is the person's own full name, not a label
// for the account. Isar showed an imagin account under its owner's full name (25 Dec). So an
// Enable Banking account is named after its bank ("imagin"), like BankSync's Revolut accounts,
// which come without names. The saved `name` is left as it is: bank-sync.js sends it as
// `replacesName`, so the app can swap the old name out unless you renamed the account yourself.
export function accountName({ connection }) {
    return (connection && connection.bank_name) || 'Bank';
}

// --- Balances ---
// Banks report several balance "types"; these mean the everyday balance, most useful first.
// CLAV = available, CLBD = booked, XPCD = expected.
const BALANCE_PREFERENCE = ['CLAV', 'CLBD', 'XPCD'];

// --- Is this account really part of this connection's approved session? ---
// The account uids come from the person's own bank_connections row, which they can write to
// themselves. Isar's app key can read ANY account approved through Isar, so trusting the row
// would let someone paste another person's account uid into their row and read that account.
// So before every balance or transactions read, Enable Banking itself is asked which accounts
// the row's session covers (GET /sessions/{id}); an account not in it is refused. The answer is
// remembered for the rest of this one request (a bank's accounts share one session).
const ENDED_SESSION = new Set(['EXPIRED', 'REVOKED', 'CLOSED', 'CANCELLED', 'INVALID']);
const sessionsByRequest = new WeakMap();

function sessionAccounts(sessionId, request) {
    let perRequest = request && typeof request === 'object' ? sessionsByRequest.get(request) : null;
    if (!perRequest) {
        perRequest = new Map();
        if (request && typeof request === 'object') sessionsByRequest.set(request, perRequest);
    }
    if (!perRequest.has(sessionId)) {
        perRequest.set(sessionId, ebRequest('/sessions/' + encodeURIComponent(sessionId)).then(session => ({
            status: session && session.status,
            uids: new Set(((session && session.accounts) || []).map(a => (typeof a === 'string' ? a : a && a.uid)).filter(Boolean))
        })));
    }
    return perRequest.get(sessionId);
}

async function requireSessionAccount(connection, account, request) {
    const sessionId = connection && connection.session_id;
    if (!sessionId || !account || !account.uid) throw userError('This bank connection is incomplete. Connect the bank again.', { status: 403 });
    const session = await sessionAccounts(String(sessionId), request);
    if (ENDED_SESSION.has(String(session.status || '').toUpperCase())) throw userError('consent_expired', { status: 403 });
    if (!session.uids.has(account.uid)) {
        // Logged without any id: the daily job reaches this too, and its logs hold no account ids.
        console.error('[isar api] refused an Enable Banking account that is not in its session (row edited by hand?)');
        throw userError('That account isn\'t part of this bank connection. Connect the bank again.', { status: 403, code: 'account_not_in_session' });
    }
}

export async function getBalance({ connection, account, request }) {
    await requireSessionAccount(connection, account, request);
    const data = await ebRequest('/accounts/' + encodeURIComponent(account.uid) + '/balances', { psu: request });
    const balances = data.balances || [];
    const best = BALANCE_PREFERENCE.map(type => balances.find(b => b.balance_type === type)).find(Boolean) || balances[0];
    if (!best || !best.balance_amount) throw userError('The bank didn\'t report a balance for this account.');
    return { balance: Number(best.balance_amount.amount), currency: best.balance_amount.currency || account.currency, balanceType: best.balance_type };
}

// --- Transactions ---
function isoDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

// Banks describe a payment in different fields; use the most readable one they filled in.
function describe(tx, moneyIn) {
    const party = moneyIn ? tx.debtor && tx.debtor.name : tx.creditor && tx.creditor.name;
    const remittance = Array.isArray(tx.remittance_information) ? tx.remittance_information.filter(Boolean).join(' ') : '';
    return (party || remittance || tx.note || (tx.bank_transaction_code && tx.bank_transaction_code.description) || (moneyIn ? 'Money in' : 'Money out')).trim().slice(0, 140);
}

// Which way the money went: +1 in, -1 out, 0 if the bank doesn't say.
// Enable Banking gives a positive amount and says separately whether it went in (CRDT) or out
// (DBIT). Without that marker, an amount the bank signed itself ("-12.50", "+3") still says it.
// An unsigned amount with no marker is NOT guessed (guessing "out" turned refunds into spending).
function directionOf(tx, amount) {
    if (tx.credit_debit_indicator === 'CRDT') return 1;
    if (tx.credit_debit_indicator === 'DBIT') return -1;
    const raw = String(tx.transaction_amount && tx.transaction_amount.amount).trim();
    if (amount < 0) return -1;
    if (raw.startsWith('+')) return 1;
    return 0;
}

// An Isar transaction, null if the bank's entry has no usable amount or date (ignored, as
// before), or { problem } if it can't be read safely (reported in `skipped`).
export function toIsarTransaction(tx, index) {      // exported for tests/api-enablebanking.test.mjs
    const amount = Number(tx.transaction_amount && tx.transaction_amount.amount);
    const date = isoDate(tx.booking_date) || isoDate(tx.transaction_date) || isoDate(tx.value_date);
    if (!Number.isFinite(amount) || !date) return null;

    const direction = amount === 0 ? 1 : directionOf(tx, amount);
    if (!direction) {
        const currency = (tx.transaction_amount && tx.transaction_amount.currency) || '';
        return { problem: date + ' · ' + Math.abs(amount) + (currency ? ' ' + currency : '') + ' (the bank didn\'t say whether money went in or out)' };
    }
    const moneyIn = direction > 0;
    const signed = Math.abs(amount) * direction;
    const result = {
        id: 'eb-' + (tx.entry_reference || tx.transaction_id || [date, signed, index].join('-')),
        date: date,
        description: describe(tx, moneyIn),
        category: tx.status === 'PDNG' ? 'Pending' : ((tx.bank_transaction_code && tx.bank_transaction_code.description) || ''),
        amount: signed,
        // The currency of this amount, or null if the bank didn't say. The app only works out past
        // balances from transactions all in the account's own currency (bankconnect.js, 13 Dec).
        currency: tx.transaction_amount.currency ? String(tx.transaction_amount.currency).trim().toUpperCase() : null
    };

    // A card payment abroad: what was actually spent, which the hidden exchange cost needs.
    const instructed = tx.exchange_rate && tx.exchange_rate.instructed_amount;
    if (instructed && instructed.currency && instructed.currency !== tx.transaction_amount.currency && Number.isFinite(Number(instructed.amount))) {
        result.original = { amount: Math.abs(Number(instructed.amount)) * (moneyIn ? 1 : -1), currency: instructed.currency };
    }
    return result;
}

// `to` (optional) is the app's own "today", so a morning ahead of UTC isn't cut short; without
// it no end date is sent and the bank gives everything up to now.
// `truncated` is true when the page limit was reached with more still to come.
export async function getTransactions({ connection, account, from, to, request }) {
    await requireSessionAccount(connection, account, request);
    const transactions = [];
    const skipped = [];
    let continuation = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        const query = '?date_from=' + from + (to ? '&date_to=' + to : '') + (continuation ? '&continuation_key=' + encodeURIComponent(continuation) : '');
        const data = await ebRequest('/accounts/' + encodeURIComponent(account.uid) + '/transactions' + query, { psu: request });
        (data.transactions || []).forEach(tx => {
            const converted = toIsarTransaction(tx, transactions.length);
            if (converted && converted.problem) skipped.push(converted.problem);
            else if (converted) transactions.push(converted);
        });
        continuation = data.continuation_key;
        if (!continuation) break;
    }
    return { transactions, truncated: !!continuation, skipped };
}

export function logoFor(connection) {
    return 'https://enablebanking.com/brands/' + encodeURIComponent(connection.bank_country) + '/' + encodeURIComponent(connection.bank_name) + '/';
}
