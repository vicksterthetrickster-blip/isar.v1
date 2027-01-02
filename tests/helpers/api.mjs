// Helpers for testing Isar's server code (isar.v1/api) without the network or Vercel.
//
//   const net = mockFetch([[/auth\/v1\/user/, (url, options) => json(200, { id: 'u1' })], ...]);
//   const res = fakeResponse();
//   await handler(fakeRequest({ token: 'good', query: { ... } }), res);
//   res.statusCode, res.body, net.calls (every URL asked for), net.restore()
//
// Each route is [pattern, reply]. The first route whose pattern matches the URL answers; a URL
// no route matches fails the test loudly, so nothing ever reaches a real service.

import { generateKeyPairSync } from 'node:crypto';

export function json(status, body) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function mockFetch(routes) {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
        url = String(url);
        // The app-lock question every endpoint asks (_server.js isLocked). Unless a test has a route
        // naming app_lock, it's the database from before the lock existed, and isn't counted in `calls`.
        const lockAsked = url.endsWith('/rpc/app_lock_open');
        const route = routes.find(([pattern]) => (pattern instanceof RegExp ? pattern.test(url) : url.includes(pattern)) && (!lockAsked || String(pattern).includes('app_lock')));
        if (!route && lockAsked) return json(404, { code: 'PGRST202' });
        calls.push({ url, options });
        if (!route) throw new Error('Unexpected fetch in test: ' + url);
        return route[1](url, options);
    };
    return {
        calls,
        urls: () => calls.map(c => c.url),
        count: pattern => calls.filter(c => (pattern instanceof RegExp ? pattern.test(c.url) : c.url.includes(pattern))).length,
        restore: () => { globalThis.fetch = original; }
    };
}

// Supabase's "who is this?" check: token -> user. Unknown tokens are rejected (401).
export function supabaseUsers(users) {
    return [/supabase\.co\/auth\/v1\/user/, (url, options) => {
        const token = String((options.headers && options.headers.authorization) || '').replace(/^Bearer /, '');
        return Object.hasOwn(users, token) ? json(200, users[token]) : json(401, { message: 'invalid JWT' });
    }];
}

// The person's own bank_connections rows, as Supabase would hand them over.
export function supabaseRows(rows) {
    return [/supabase\.co\/rest\/v1\/bank_connections/, () => json(200, rows)];
}

export function fakeRequest({ token, query = {}, body, method = 'GET', headers = {} } = {}) {
    return {
        method,
        query,
        body,
        headers: { host: 'isarv1-isarv1.vercel.app', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }
    };
}

export function fakeResponse() {
    const res = {
        statusCode: null,
        body: undefined,
        headers: {},
        setHeader(name, value) { res.headers[name.toLowerCase()] = value; return res; },
        status(code) { res.statusCode = code; return res; },
        json(body) { res.body = body; return res; }
    };
    return res;
}

// Enable Banking needs a real RSA key to sign its requests: a throwaway one for tests.
export function setEnableBankingKeys() {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    process.env.ENABLE_BANKING_APP_ID = 'test-app';
    process.env.ENABLE_BANKING_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
}

// Server code logs full error detail with console.error / console.warn. Tests keep the
// output readable by collecting it instead (and can check it was logged).
export function quietLogs() {
    const logged = [];
    const { error, warn } = console;
    console.error = (...args) => logged.push(args);
    console.warn = (...args) => logged.push(args);
    return { logged, restore: () => { console.error = error; console.warn = warn; } };
}
