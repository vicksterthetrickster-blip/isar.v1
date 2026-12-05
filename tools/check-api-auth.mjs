// Checks every Isar server endpoint (isar.v1/api/*.js, not the "_" helper files) for two rules
// that keep people's money data private. `npm run check` fails if either is broken:
//
//   1. It calls requireUser(...) (the sign-in check in _server.js), unless it's on the PUBLIC
//      list below with the reason it may be called without signing in.
//   2. It reaches providers only through _providers.js, never by importing a
//      _provider-*.js file directly. _providers.js is where the owner-only gate is applied, so a
//      direct import would skip it.
//
// Run: node tools/check-api-auth.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1', 'api');

// Endpoints that may answer without a sign-in, and why. Adding one here is a decision to review.
export const PUBLIC_ENDPOINTS = {
    'banks.js': 'The public bank list for a country. Owner-only providers inside it still call requireUser.',
    'status.js': 'The health check. It only reads who is calling (findUser) to decide what to show.'
};

export function problemsIn(file, text) {
    const problems = [];
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');   // ignore comments
    if (!Object.hasOwn(PUBLIC_ENDPOINTS, file) && !/\brequireUser\s*\(/.test(code)) {
        problems.push(file + ': never calls requireUser(request, response). Every endpoint that touches someone\'s data must check the sign-in first (or be added to PUBLIC_ENDPOINTS in tools/check-api-auth.mjs with a reason).');
    }
    if (/from\s+['"]\.\/_provider-[^'"]+['"]/.test(code) || /import\s*\(\s*['"]\.\/_provider-/.test(code)) {
        problems.push(file + ': imports a _provider-*.js file directly. Use getProvider / providerOf from _providers.js, which applies the owner-only gate.');
    }
    return problems;
}

function main() {
    const endpoints = readdirSync(API).filter(f => f.endsWith('.js') && !f.startsWith('_'));
    const problems = endpoints.flatMap(file => problemsIn(file, readFileSync(join(API, file), 'utf8')));
    for (const listed of Object.keys(PUBLIC_ENDPOINTS)) {
        if (!endpoints.includes(listed)) problems.push(listed + ': is on the PUBLIC list but no longer exists. Remove it from the list.');
    }
    problems.forEach(p => console.log('error  ' + p));
    console.log('\nServer endpoints (' + endpoints.length + ' files): ' + problems.length + ' problem(s).');
    process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
