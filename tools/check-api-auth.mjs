// Checks every Isar server endpoint (isar.v1/api/*.js, not the "_" helper files) for two rules
// that keep people's money data private. `npm run check` fails if either is broken:
//
//   1. It calls requireUser(...) (the sign-in check in _server.js), unless it's on the PUBLIC
//      list below with the reason it may be called without signing in.
//   2. It reaches providers only through _providers.js, never by importing a
//      _provider-*.js file directly. _providers.js is where the owner-only gate is applied, so a
//      direct import would skip it.
//   3. The Supabase service-role key (a master key that ignores the "own rows only" rules) is
//      named only in SERVICE_KEY_FILES (two server files), and never in the browser code.
//   4. A scheduled endpoint (api/cron-*.js, run by Vercel Cron with nobody signed in) calls
//      requireCron(...) instead of requireUser, and _service-role.js (the database with the
//      master key) is imported by scheduled endpoints only. This one is checked in EVERY api file,
//      helpers ("_" files) included, so a helper can't import it and hand it on to an endpoint a
//      person can call. (delete-account.js doesn't import it: it reads the key itself, for one
//      admin call, and is allowed to by SERVICE_KEY_FILES.)
//   5. One exception to rule 4: lock.js (the app lock) may import it, but may only call the database
//      functions in LOCK_RPCS, each written out in full, and only after requireUser. And `allowLocked`
//      (answering a locked sign-in) may be used by lock.js alone.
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

// The only files allowed to read the service-role key:
//   delete-account.js   only for DELETE /auth/v1/admin/users/<the caller's own id>
//   _service-role.js    the daily job's database access (writes daily_snapshots only), and lock.js's (rule 5)
export const SERVICE_KEY_FILES = ['delete-account.js', '_service-role.js'];
// Names of server-only secrets. None may ever appear in the browser code; the service-role key
// may appear only in SERVICE_KEY_FILES. (sb_secret_ is how Supabase's newer secret keys start.)
const SERVICE_KEY = /SUPABASE_SERVICE_ROLE_KEY|service_role|sb_secret_/;
const BROWSER_SECRETS = /SUPABASE_SERVICE_ROLE_KEY|service_role|sb_secret_|CRON_SECRET/;

// `files`: { 'api/x.js': text, 'js/y.js': text, 'index.html': text }
export function serviceKeyProblems(files) {
    const allowed = new Set(SERVICE_KEY_FILES.map(f => 'api/' + f));
    return Object.keys(files)
        .filter(name => !allowed.has(name) && (name.startsWith('api/') ? SERVICE_KEY : BROWSER_SECRETS).test(files[name]))
        .map(name => name + ': names a server-only secret (the Supabase service-role key or CRON_SECRET). Only ' +
            SERVICE_KEY_FILES.map(f => 'api/' + f).join(' and ') + ' may use the service-role key, and the browser code may name neither.');
}

export const LOCK_FILE = 'lock.js';
// What lock.js may do with the master key: these four functions, which only touch the lock's own tables.
export const LOCK_RPCS = ['rpc/app_lock_server_pin', 'rpc/app_lock_server_take', 'rpc/app_lock_server_passkey', 'rpc/app_lock_server_add_passkey'];

export function lockProblems(file, text) {
    const code = withoutComments(text);
    const problems = [];
    if (file !== LOCK_FILE) {
        if (file !== '_server.js' && /\ballowLocked\b/.test(code)) problems.push(file + ': uses allowLocked. Only ' + LOCK_FILE + ' may answer a locked sign-in.');
        return problems;
    }
    const calls = [...code.matchAll(/\bserviceRest\s*\(\s*([^,)]*)/g)].map(m => m[1].trim());
    const allowed = new Set(LOCK_RPCS.map(rpc => '\'' + rpc + '\''));
    calls.filter(c => !allowed.has(c)).forEach(c => problems.push(file + ': calls the database with the master key for ' + (c || 'something') + '. Only ' + LOCK_RPCS.join(', ') + ' are allowed, written out in full.'));
    // Every mention must be the import or a direct call, so it can't be handed on under another name.
    const mentions = (code.match(/\bserviceRest\b/g) || []).length;
    if (mentions !== calls.length + 1) problems.push(file + ': uses serviceRest some other way than calling it directly.');
    const handler = code.slice(Math.max(0, code.indexOf('export default')));
    const signIn = handler.search(/await\s+requireUser\s*\(/);
    const firstUse = handler.search(/\b(serviceRest|checkPin|checkPasskey|addPasskey)\s*\(/);
    if (signIn < 0 || (firstUse >= 0 && firstUse < signIn)) problems.push(file + ': must call requireUser before anything else.');
    return problems;
}

const isCron = file => /^cron-[a-z0-9-]+\.js$/.test(file);
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

// Rule 4's import half, for any api file (endpoints and "_" helpers alike).
export function serviceRoleImportProblems(file, text) {
    const code = withoutComments(text);
    const imports = /from\s+['"]\.\/_service-role(\.js)?['"]/.test(code) || /import\s*\(\s*['"]\.\/_service-role/.test(code);
    return imports && !isCron(file) && file !== LOCK_FILE
        ? [file + ': imports _service-role.js (the database with the master key). Only scheduled endpoints (cron-*.js) and lock.js may; anything else must use the *AsUser helpers in _server.js.']
        : [];
}

export function problemsIn(file, text) {
    const problems = [];
    const code = withoutComments(text);
    if (isCron(file)) {
        if (!/\brequireCron\s*\(\s*request\s*,\s*response\s*\)/.test(code)) {
            problems.push(file + ': is a scheduled endpoint (cron-*.js) but never calls requireCron(request, response). It must check the CRON_SECRET before doing anything.');
        }
    } else if (!Object.hasOwn(PUBLIC_ENDPOINTS, file) && !/\brequireUser\s*\(/.test(code)) {
        problems.push(file + ': never calls requireUser(request, response). Every endpoint that touches someone\'s data must check the sign-in first (or be added to PUBLIC_ENDPOINTS in tools/check-api-auth.mjs with a reason).');
    }
    problems.push(...serviceRoleImportProblems(file, text), ...lockProblems(file, text));
    if (/from\s+['"]\.\/_provider-[^'"]+['"]/.test(code) || /import\s*\(\s*['"]\.\/_provider-/.test(code)) {
        problems.push(file + ': imports a _provider-*.js file directly. Use getProvider / providerOf from _providers.js, which applies the owner-only gate.');
    }
    return problems;
}

function main() {
    const endpoints = readdirSync(API).filter(f => f.endsWith('.js') && !f.startsWith('_'));
    const problems = endpoints.flatMap(file => problemsIn(file, readFileSync(join(API, file), 'utf8')));
    const APP = join(API, '..');
    const everyFile = {};
    readdirSync(API).filter(f => f.endsWith('.js')).forEach(f => { everyFile['api/' + f] = readFileSync(join(API, f), 'utf8'); });
    readdirSync(join(APP, 'js')).filter(f => f.endsWith('.js')).forEach(f => { everyFile['js/' + f] = readFileSync(join(APP, 'js', f), 'utf8'); });
    ['index.html', 'sw.js'].forEach(f => { try { everyFile[f] = readFileSync(join(APP, f), 'utf8'); } catch (e) { /* not there */ } });
    readdirSync(API).filter(f => f.startsWith('_') && f.endsWith('.js'))
        .forEach(f => problems.push(...serviceRoleImportProblems(f, everyFile['api/' + f]), ...lockProblems(f, everyFile['api/' + f])));
    problems.push(...serviceKeyProblems(everyFile));
    for (const listed of Object.keys(PUBLIC_ENDPOINTS)) {
        if (!endpoints.includes(listed)) problems.push(listed + ': is on the PUBLIC list but no longer exists. Remove it from the list.');
    }
    problems.forEach(p => console.log('error  ' + p));
    console.log('\nServer endpoints (' + endpoints.length + ' files): ' + problems.length + ' problem(s).');
    process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
