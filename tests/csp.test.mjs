// S3: the Content-Security-Policy in isar.v1/vercel.json must allow every outside address the
// browser code talks to, and every script loaded from another site must carry an integrity hash.
// Adding a new API or CDN without updating the policy fails here, instead of breaking silently
// in the browser after deploying.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');
const html = readFileSync(join(APP, 'index.html'), 'utf8');
const js = readdirSync(join(APP, 'js')).filter(f => f.endsWith('.js')).map(f => readFileSync(join(APP, 'js', f), 'utf8')).join('\n');

const vercel = JSON.parse(readFileSync(join(APP, 'vercel.json'), 'utf8'));
const headers = vercel.headers.find(h => h.source === '/(.*)').headers;
const csp = headers.find(h => h.key === 'Content-Security-Policy').value;
const directive = name => (csp.split(';').map(d => d.trim().split(/\s+/)).find(d => d[0] === name) || []).slice(1);

// Addresses in the code that the browser never fetches with fetch()/<script>, and why.
const NOT_FETCHED = {
    'https://logo.dev': 'a link in About (navigation is not limited by this policy)',
    'https://img.logo.dev': 'logo images: img-src allows any https image',
    'https://isar.vercel.app': 'an example address in a comment (holdings.js)'
};

test('every outside address in the browser code is allowed by the CSP', () => {
    const origins = new Set([...(js + html).matchAll(/\b(https?|wss?):\/\/[A-Za-z0-9.-]+/g)].map(m => m[0]));
    const allowed = [...directive('connect-src'), ...directive('script-src')];
    for (const origin of origins) {
        if (NOT_FETCHED[origin]) continue;
        assert.ok(allowed.includes(origin), origin + ' is used in isar.v1 but missing from the Content-Security-Policy (vercel.json)');
    }
});

test('the CSP blocks framing and plugins, and the other security headers are set', () => {
    assert.deepEqual(directive('frame-ancestors'), ["'none'"]);
    assert.deepEqual(directive('object-src'), ["'none'"]);
    assert.deepEqual(directive('base-uri'), ["'self'"]);
    assert.ok(!directive('script-src').includes("'unsafe-eval'"));
    const value = key => (headers.find(h => h.key === key) || {}).value;
    assert.equal(value('X-Content-Type-Options'), 'nosniff');
    assert.equal(value('Referrer-Policy'), 'strict-origin-when-cross-origin');
});

test('every script from another site has a sha384 integrity hash and crossorigin', () => {
    const external = [...html.matchAll(/<script\b[^>]*\bsrc="(https?:)?\/\/[^"]+"[^>]*>/g)].map(m => m[0]);
    assert.ok(external.length > 0);
    for (const tag of external) {
        assert.match(tag, /\bintegrity="sha384-[A-Za-z0-9+/]{64}"/, tag);
        assert.match(tag, /\bcrossorigin="anonymous"/, tag);
        assert.match(tag, /@\d+\.\d+\.\d+\//, 'CDN scripts must be pinned to an exact version: ' + tag);
    }
});
