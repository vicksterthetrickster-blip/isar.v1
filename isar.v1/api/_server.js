// api/_server.js — Isar's own server helpers, the same whichever bank provider is used.
// Files starting with "_" aren't web addresses; they're just code the other api/ files use.
//
//   requireUser() / findUser()          is this request from a signed-in Isar person?
//   isLocked() / sessionIdOf()          did they turn the app lock on, and is this sign-in locked?
//   publicMessage() / userError()       what the browser is told when something fails
//   isOwner()                           is this the owner (for owner-only providers)?
//   requireCron()                       is this Vercel's daily scheduler (api/cron-*.js)?
//   appUrl()                            the app's own address, for the bank to send people back to
//   saveRowAsUser() / readRowsAsUser()  the database, AS that person (no master key exists)
//   updateRowAsUser()                   changes one of that person's own rows
//   deleteRowsAsUser()                  deletes all of that person's own rows in a table
//   makeState() / checkState()          the signed ticket that travels to the bank and back

import { createHmac, createHash, randomBytes, timingSafeEqual } from 'crypto';

// The Supabase project. Both values are public by design (same ones as in js/auth.js).
export const SUPABASE_URL = 'https://ditlmphsrvglmetljxdl.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_JfRW2WmTKhkH9Mg0TCLWtg_QznUHiUr';
const STATE_LIFETIME_MS = 30 * 60 * 1000; // time allowed at the bank, plus signing in on return
const AUTH_TIMEOUT_MS = 10000;

const SIGN_IN_UNAVAILABLE = 'Couldn\'t check your sign-in. Try again shortly.';

// Who is calling: their Supabase user, or null if they aren't signed in (no pass, or a pass
// Supabase rejects). If Supabase can't be ASKED (network, timeout, Supabase down), that's not
// the same as "signed out", so it throws an error with code 'auth_unavailable' instead.
export async function findUser(request) {
    const auth = request.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return null;
    let check;
    try {
        check = await fetch(SUPABASE_URL + '/auth/v1/user', {
            headers: { apikey: SUPABASE_PUBLISHABLE_KEY, authorization: auth },
            signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
        });
    } catch (e) {
        throw authUnavailable(e);
    }
    if (check.status >= 500 || check.status === 429) throw authUnavailable(new Error('Supabase answered ' + check.status));
    if (!check.ok) return null;
    let user;
    try {
        user = await check.json();
    } catch (e) {
        throw authUnavailable(e);
    }
    return user && user.id ? user : null;
}

function authUnavailable(cause) {
    const error = new Error(SIGN_IN_UNAVAILABLE, { cause });
    error.code = 'auth_unavailable';
    return error;
}

// Checks the person is signed in to Isar, and returns their user.
// Every endpoint that touches someone's money data must call this first
// (tools/check-api-auth.mjs fails `npm run check` if one doesn't).
// If they aren't, it has already answered: 401 "sign in", or 503 when the sign-in couldn't be
// checked at all (so a Supabase outage doesn't tell a signed-in person to sign in again).
//   const user = await requireUser(request, response);
//   if (!user) return;
// It also refuses a LOCKED sign-in (423, code 'locked'), so every endpoint that asks who you are
// respects the app lock without having to remember to. `allowLocked` is for api/lock.js only, which
// does the unlocking (tools/check-api-auth.mjs checks nobody else uses it).
export async function requireUser(request, response, signInMessage = 'Sign in to Isar first.', { allowLocked = false } = {}) {
    try {
        const user = await findUser(request);
        if (!user) {
            response.status(401).json({ ok: false, error: signInMessage });
            return null;
        }
        if (!allowLocked && await isLocked(request)) {
            response.status(423).json({ ok: false, code: 'locked', error: 'Isar is locked. Unlock it first.' });
            return null;
        }
        return user;
    } catch (error) {
        console.error('[isar api] sign-in check failed:', error.cause || error);
        response.status(503).json({ ok: false, error: SIGN_IN_UNAVAILABLE });
        return null;
    }
}

// --- The app lock (supabase/migrations/20270102000000_app_lock.sql) ---
// The database decides, by its own clock: this asks it, as the person. Only a clear "true" counts
// as unlocked. No answer, or an odd one, throws like an unreachable sign-in check does (503), so an
// outage never lets a locked sign-in through. The one exception is a database that doesn't have the
// lock yet (the migration hasn't been run): then nobody can have turned it on.
export async function isLocked(request) {
    let reply, body;
    try {
        reply = await fetch(SUPABASE_URL + '/rest/v1/rpc/app_lock_open', {
            method: 'POST',
            headers: userHeaders(request),
            body: '{}',
            signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
        });
        body = await reply.json();
    } catch (e) {
        throw authUnavailable(e);
    }
    if (reply.status === 404 && body && body.code === 'PGRST202') return false;       // "no such function"
    if (!reply.ok) throw authUnavailable(new Error('The lock check answered ' + reply.status));
    return body !== true;
}

// Which sign-in this is (Supabase's session id, the same for every renewal of the pass). ONLY call it
// after requireUser: Supabase has then checked the pass is genuine, and this just reads it.
export function sessionIdOf(request) {
    try {
        const pass = String(request.headers.authorization || '').replace(/^Bearer /, '');
        const id = String(JSON.parse(Buffer.from(pass.split('.')[1], 'base64url').toString()).session_id);
        return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
    } catch (e) {
        return null;
    }
}

// --- Scheduled jobs (Vercel Cron) ---
// A scheduled endpoint (api/cron-*.js) has no signed-in person. Instead, Vercel sends
// "Authorization: Bearer <CRON_SECRET>" with every scheduled call, where CRON_SECRET is a long
// random value set in Vercel only. This lets the call through only when that matches:
//   - no CRON_SECRET set (or a short one) = nobody gets through ("fail closed"), and
//   - the comparison takes the same time whatever is sent (both sides are hashed to the same
//     length first, then timingSafeEqual), so the secret can't be guessed one letter at a time.
// Every api/cron-*.js file must call this first (tools/check-api-auth.mjs checks).
//   if (!requireCron(request, response)) return;
const CRON_SECRET_MIN_LENGTH = 32;

export function requireCron(request, response) {
    const secret = String(process.env.CRON_SECRET || '');
    if (secret.length < CRON_SECRET_MIN_LENGTH) {
        console.error('[isar cron] CRON_SECRET is missing or shorter than ' + CRON_SECRET_MIN_LENGTH + ' characters in Vercel, so the job refused to run.');
        response.status(503).json({ ok: false, error: 'Not configured.' });
        return false;
    }
    const given = createHash('sha256').update(String(request.headers.authorization || '')).digest();
    const expected = createHash('sha256').update('Bearer ' + secret).digest();
    if (!timingSafeEqual(given, expected)) {
        response.status(401).json({ ok: false, error: 'Unauthorized.' });
        return false;
    }
    return true;
}

// --- What the browser is told when something fails ---
// The full detail (provider replies, database errors) is logged here on the server, in
// Vercel's logs. The browser gets a plain, fixed message, unless the error was made for the
// person to read (userError below), such as "consent_expired" or the owner-only refusal.
export function publicMessage(error, fallback, context = 'request') {
    console.error('[isar api] ' + context + ' failed:', error);
    return error && error.expose ? error.message : fallback;
}

// What kind of failure, for logs that must not hold anyone's data (the daily job, and provider
// code it reaches): the error's type, HTTP status, short code and cause, e.g. "Error 429" or
// "Error TimeoutError". Never its message or a reply's text: those can name a bank, an account
// or a person. tests/cron-daily.test.mjs checks provider files log nothing else.
export function errorKind(error) {
    if (!error) return 'unknown';
    return [error.name || 'Error', error.status, error.code, error.cause && error.cause.name].filter(Boolean).join(' ');
}

// An error whose message is meant for the person (safe to show, no internals).
export function userError(message, fields = {}) {
    return Object.assign(new Error(message), fields, { expose: true });
}

// --- Owner only ---
// BankSync's and SnapTrade's keys read the OWNER's own money, so only one Isar person may
// reach them: ISAR_OWNER_USER_ID (their Supabase user id, set in Vercel). If it isn't set,
// nobody gets through ("fail closed"). _providers.js applies this to every method of every
// provider marked `ownerOnly`, in one place.
export function isOwner(user) {
    const owner = String(process.env.ISAR_OWNER_USER_ID || '').trim();
    if (!owner || !user || !user.id) return false;
    const given = Buffer.from(String(user.id));
    const expected = Buffer.from(owner);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

// --- Where the bank sends the person back to ---
// ISAR_APP_URL (e.g. https://isarv1-isarv1.vercel.app) when it's set in Vercel. Without it, the
// request's own address is used, but only if it's one of Isar's: the production address, a
// preview deployment of the same Vercel project, or this computer while developing. Anything
// else is refused (null), so a forged Host header can't send someone's bank approval elsewhere.
// (The provider's own list of allowed return addresses is a second lock on top of this.)
const ALLOWED_HOSTS = [
    /^isarv1-isarv1\.vercel\.app$/,
    /^isarv1-[a-z0-9-]+-isarv1\.vercel\.app$/,
    /^localhost(:\d{1,5})?$/,
    /^127\.0\.0\.1(:\d{1,5})?$/
];

export function appUrl(request) {
    const configured = String(process.env.ISAR_APP_URL || '').trim();
    if (configured) return configured.replace(/\/+$/, '') + '/';
    const host = String(request.headers.host || '').toLowerCase();
    if (!ALLOWED_HOSTS.some(pattern => pattern.test(host))) return null;
    const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
    return (local ? 'http://' : 'https://') + host + '/';
}

// --- Talking to the database AS THE PERSON, never as an admin ---
// This is the heart of keeping bank connections private. Endpoints a person calls never use a
// master key for the database (only the daily job, through _service-role.js, the sign-in delete in
// delete-account.js, and the PIN / Face ID check in lock.js do). When it saves or reads a row it forwards the person's own sign-in pass, so
// Supabase applies the same "you can only touch your own rows" rules it applies in the app.
// A bug here can't leak someone else's connections: the database itself refuses.
function userHeaders(request) {
    return {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        authorization: request.headers.authorization,
        'Content-Type': 'application/json'
    };
}

export async function saveRowAsUser(request, table, row) {
    const reply = await fetch(SUPABASE_URL + '/rest/v1/' + table, {
        method: 'POST',
        headers: { ...userHeaders(request), Prefer: 'return=representation' },
        body: JSON.stringify(row)
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error('Database refused the save: ' + text.slice(0, 200));
    return JSON.parse(text)[0];
}

// Changes one of the person's own rows (the database's "own rows only" rule still applies).
export async function updateRowAsUser(request, table, id, fields) {
    const reply = await fetch(SUPABASE_URL + '/rest/v1/' + table + '?id=eq.' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { ...userHeaders(request), Prefer: 'return=representation' },
        body: JSON.stringify(fields)
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error('Database refused the change: ' + text.slice(0, 200));
    const rows = JSON.parse(text);
    if (!rows.length) throw new Error('Database refused the change: that connection isn\'t yours.');
    return rows[0];
}

// Deletes ALL of the person's own rows in a table (for "Delete my account"). The database's
// "own rows only" rule decides what's deleted; the user_id filter only says the same thing again.
// A delete the rules don't allow isn't an error to the database: it just deletes nothing. So the
// table is read again, as the person, and must come back empty; otherwise this throws, and the
// caller must not go on to delete the sign-in (the rows would be left without an owner to ask).
// Returns how many rows were deleted.
export async function deleteRowsAsUser(request, table, userId) {
    const mine = SUPABASE_URL + '/rest/v1/' + table + '?user_id=eq.' + encodeURIComponent(userId) + '&select=user_id';
    const reply = await fetch(mine, {
        method: 'DELETE',
        headers: { ...userHeaders(request), Prefer: 'return=representation' }
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error('Database refused the delete: ' + text.slice(0, 200));
    const deleted = text ? JSON.parse(text).length : 0;

    const check = await fetch(mine, { headers: userHeaders(request) });
    const left = await check.text();
    if (!check.ok) throw new Error('Database refused the check after the delete: ' + left.slice(0, 200));
    const remaining = JSON.parse(left).length;
    if (remaining) throw new Error(table + ': ' + remaining + ' row(s) still there after the delete. Is the "delete own rows" policy missing?');
    return deleted;
}

export async function readRowsAsUser(request, table, columns) {
    const reply = await fetch(SUPABASE_URL + '/rest/v1/' + table + '?select=' + encodeURIComponent(columns), {
        headers: userHeaders(request)
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error('Database refused the read: ' + text.slice(0, 200));
    return JSON.parse(text);
}

// --- The `state` ticket that travels to the bank and back ---
// Signed by this server, naming the Isar person who started the connection and the provider
// it went through. Because the server can check it alone, the returned code can be saved even
// when the bank sends you back to a different browser than the one you left from (on iPhone:
// Safari, not the home-screen app). And it can only ever be saved to the person named in it.
// The signing key is ISAR_STATE_SECRET (a long random value set in Vercel, used for nothing
// else). Until it's set, the key is derived from the Enable Banking private key, with a warning
// in Vercel's logs: one secret doing two jobs means a leak of either exposes both.
let warnedStateFallback = false;

function stateKey() {
    let secret = process.env.ISAR_STATE_SECRET;
    if (!secret) {
        secret = process.env.ENABLE_BANKING_PRIVATE_KEY;
        if (!secret) throw new Error('No secret is set in Vercel to sign bank tickets with.');
        if (!warnedStateFallback) {
            warnedStateFallback = true;
            console.warn('[isar api] ISAR_STATE_SECRET is not set in Vercel; bank tickets are signed with a key derived from ENABLE_BANKING_PRIVATE_KEY. Set ISAR_STATE_SECRET.');
        }
        if (secret.includes('\\n')) secret = secret.replace(/\\n/g, '\n');
    }
    return createHash('sha256').update('isar-bank-state:' + secret).digest();
}

function base64url(input) {
    return Buffer.from(input).toString('base64url');
}

export function makeState(userId, provider) {
    const body = base64url(JSON.stringify({ u: userId, p: provider, n: randomBytes(12).toString('hex'), e: Date.now() + STATE_LIFETIME_MS }));
    return body + '.' + createHmac('sha256', stateKey()).update(body).digest('base64url');
}

// The ticket's contents if it's genuine, unexpired and names this person; otherwise null.
export function checkState(state, userId) {
    const [body, signature] = String(state || '').split('.');
    if (!body || !signature) return null;
    const expected = createHmac('sha256', stateKey()).update(body).digest('base64url');
    if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    try {
        const data = JSON.parse(Buffer.from(body, 'base64url').toString());
        return data.u === userId && data.e > Date.now() ? data : null;
    } catch (e) {
        return null;
    }
}
