// api/_service-role.js — the database with the SERVICE-ROLE key, for scheduled jobs and the app lock.
//
// Everywhere else the server talks to the database AS THE PERSON (their own sign-in pass, see
// _server.js), so the "own rows only" rules apply. A scheduled job (api/cron-daily.js) runs with
// nobody signed in, so it needs the project's service-role key, which Supabase lets past those
// rules. That makes it a master key, so it is kept on a short lead:
//   - It's read from SUPABASE_SERVICE_ROLE_KEY (Vercel's environment variables) and nowhere else.
//     It is never in this repo, never sent to the browser, never logged and never put in an error.
//   - Only api/cron-*.js files and api/lock.js may import this file (lock.js only for the
//     app_lock_server_* database functions, after requireUser), and only this file and delete-account.js may
//     name the key at all (tools/check-api-auth.mjs fails `npm run check` otherwise).
//   - Errors carry only the HTTP status and Supabase's short error code, never the reply text
//     (which can quote row values).

import { SUPABASE_URL } from './_server.js';

const SERVICE_TIMEOUT_MS = 10000;

// The key, or null if it isn't set (the caller refuses to run).
export function serviceRoleKey() {
    const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    return key || null;
}

// Supabase's newer secret keys (sb_secret_...) go in the apikey header only. The older
// service_role key is a JWT, sent as both apikey and the Bearer token.
function serviceHeaders(key) {
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (!key.startsWith('sb_secret_')) headers.authorization = 'Bearer ' + key;
    return headers;
}

// One request to Supabase's REST API (PostgREST) as the service role.
//   path: e.g. 'daily_snapshots?day=eq.2026-12-13&select=user_id'
//   options: { method, body, prefer }
// Returns the parsed JSON reply (or null for an empty one).
export async function serviceRest(path, options = {}) {
    const key = serviceRoleKey();
    if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set in Vercel.');
    let reply;
    try {
        reply = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
            method: options.method || 'GET',
            headers: { ...serviceHeaders(key), ...(options.prefer ? { Prefer: options.prefer } : {}) },
            ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
            signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS)
        });
    } catch (e) {
        const timedOut = e.name === 'TimeoutError';
        throw Object.assign(new Error('The database didn\'t answer (' + (timedOut ? 'timed out' : 'network error') + ').'), { code: timedOut ? 'timeout' : 'network' });
    }
    const text = await reply.text();
    if (!reply.ok) {
        let code = '';
        try { code = String((JSON.parse(text) || {}).code || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 20); } catch (e) { /* not JSON */ }
        throw Object.assign(new Error('The database refused (' + reply.status + (code ? ' ' + code : '') + ').'), { status: reply.status, code: code || undefined });
    }
    return text ? JSON.parse(text) : null;
}
