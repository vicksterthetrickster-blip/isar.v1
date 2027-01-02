// The app-lock migration must keep its security rules. The real proof runs in Supabase
// (supabase/tests/app_lock_security.sql); this is the cheap check that runs on every `npm run check`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = name => readFileSync(new URL('../supabase/' + name, import.meta.url), 'utf8');
const sql = file('migrations/20270102000000_app_lock.sql').replace(/--.*$/gm, '').replace(/\s+/g, ' ');
const proof = file('tests/app_lock_security.sql');
const functions = [...sql.matchAll(/create or replace function (\S+?)\((.*?)\) returns (.*?) as \$\$(.*?)\$\$;/g)].map(m => ({ name: m[1], how: m[3], body: m[4] }));
const body = name => functions.find(f => f.name === name).body;

test('every function has a fixed search_path, and every public one runs as the owner', () => {
    assert.ok(functions.length >= 25, 'found them: ' + functions.length);
    for (const f of functions) {
        assert.match(f.how, /set search_path = ''/, f.name);
        if (f.name.startsWith('public.')) assert.match(f.how, /security definer/, f.name);
    }
});

test('the lock\'s tables: private schema, RLS on, every app role shut out', () => {
    for (const t of ['app_lock', 'app_lock_sessions', 'app_lock_passkeys', 'app_lock_challenges']) {
        assert.ok(sql.includes('alter table isar_private.' + t + ' enable row level security'), t);
    }
    assert.ok(sql.includes('revoke all on schema isar_private from public, anon, authenticated;'));
    assert.ok(sql.includes('revoke all on all tables in schema isar_private from public, anon, authenticated, service_role;'));
    assert.ok(sql.includes('revoke all on all functions in schema isar_private from public, anon, authenticated, service_role;'));
    assert.ok(!/create table if not exists public\./.test(sql), 'nothing of the lock is in the schema the API shows');
});

test('functions are taken from everyone first; the server ones go to service_role only', () => {
    assert.ok(sql.includes('revoke all on function %s from public, anon, authenticated, service_role'));
    assert.match(sql, /app\\_lock\\_server\\_%' then execute format\('grant execute on function %s to service_role'/);
    assert.ok(!/grant [^;]* to (public|anon)/.test(sql));
});

test('every table with money data gets the rule, restrictive, for reading and writing', () => {
    assert.ok(sql.includes('array[\'user_data\', \'bank_connections\', \'daily_snapshots\']'));
    assert.match(sql, /as restrictive for all to authenticated using \(\(select public\.app_lock_open\(\)\)\) with check \(\(select public\.app_lock_open\(\)\)\)/);
});

test('a PIN check waits its turn, counts every wrong guess, and never undoes the count with an error', () => {
    const check = body('isar_private.check_pin');
    assert.match(check, /from isar_private\.app_lock where user_id = p_user for update/);
    assert.match(check, /failed_attempts \+ 1 >= 5 or failed_total \+ 1 >= 50/);
    assert.ok(check.indexOf('pin_dead or') < check.indexOf('extensions.crypt'), 'a dead PIN is refused before it\'s compared');
    assert.ok(!/raise/.test(check + body('public.app_lock_server_pin')), 'a wrong PIN is an answer, not an error');
    assert.match(sql, /extensions\.gen_salt\('bf', 11\)/);
});

test('a PIN is 4 to 6 digits, the same in the database and in the app', () => {
    assert.match(body('isar_private.pin_problem'), /p_pin !~ '\^\[0-9\]\{4,6\}\$' then return 'pin_shape'/);
    assert.match(body('isar_private.check_pin'), /'\^\[0-9\]\{4,6\}\$'/);
    const app = ['isar.v1/js/lock.js', 'isar.v1/js/security.js', 'isar.v1/index.html'].map(f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')).join('\n');
    assert.ok(!/\{6,12\}|6 to 12|maxlength="12"|length < 12/.test(app), 'no old 6 to 12 digit rule is left');
    assert.ok(app.includes('A PIN is 4 to 6 digits.') && app.includes('input.value.length < 6'));
});

test('changing anything about the lock uses up a fresh proof; a new PIN after "forgot" needs the password', () => {
    for (const name of ['app_lock_change', 'app_lock_disable', 'app_lock_remove_passkey', 'app_lock_challenge']) assert.match(body('public.' + name), /take_proof/, name);
    for (const name of ['app_lock_setup', 'app_lock_reset_pin']) assert.match(body('public.' + name), /not isar_private\.fresh_password\(\)/, name);
    assert.match(body('public.app_lock_reset_pin'), /password_changed_at > clock_timestamp\(\) - interval '24 hours'/);
});

test('nobody can name another person: functions the app may call take no user id', () => {
    for (const m of sql.matchAll(/create or replace function public\.(app_lock_\w+)\((.*?)\) returns/g)) {
        if (!m[1].startsWith('app_lock_server_')) assert.ok(!/p_user|p_session /.test(m[2]), m[1]);
    }
});

test('the Supabase proof script covers the rules and leaves nothing behind', () => {
    for (const check of ['no app role can read or write', 'every table with someone', 'lock off, nothing changes', 'a locked sign-in sees nothing',
        'the direct way round is refused', 'nobody else is affected', 'its own fresh proof', 'auto-lock, timed log out', 'work once, and copies', 'wrong PINs run out',
        'a changed password does not open the lock', 'the daily job still works']) assert.ok(new RegExp('PASS: [^\']*(\'\'[^\']*)*' + check).test(proof) || proof.includes(check), check);
    assert.match(proof.trim(), /rollback;$/);
    assert.ok(!/^\s*commit;/m.test(proof));
});
