// The daily_snapshots migration must keep its security rules. The real proof runs in Supabase
// (supabase/tests/daily_snapshots_security.sql); this is the cheap check that runs on every
// `npm run check`, so an edit that loosens a rule in the repo fails straight away.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = readFileSync(join(ROOT, 'supabase', 'migrations', '20261213000000_daily_snapshots.sql'), 'utf8');
const sql = raw.replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();       // without comments
const proof = readFileSync(join(ROOT, 'supabase', 'tests', 'daily_snapshots_security.sql'), 'utf8');

test('RLS is enabled AND forced', () => {
    assert.ok(sql.includes('alter table public.daily_snapshots enable row level security'));
    assert.ok(sql.includes('alter table public.daily_snapshots force row level security'));
});

test('the only policy: authenticated people SELECT their own rows', () => {
    const policies = [...sql.matchAll(/create policy [^;]+;/g)].map(m => m[0]);
    assert.equal(policies.length, 1);
    assert.match(policies[0], / on public\.daily_snapshots for select to authenticated using \(\(select auth\.uid\(\)\) = user_id\);$/);
    assert.ok(!/for (insert|update|delete|all)/.test(sql));
});

test('anon gets nothing; authenticated gets SELECT only; only service_role writes', () => {
    for (const role of ['public', 'anon', 'authenticated']) assert.ok(sql.includes('revoke all on table public.daily_snapshots from ' + role + ';'), role);
    const grants = [...sql.matchAll(/grant ([a-z, ]+) on table public\.daily_snapshots to ([a-z_]+);/g)].map(m => [m[2], m[1]]);
    assert.deepEqual(grants, [['authenticated', 'select'], ['service_role', 'select, insert, update, delete']]);
});

test('one row per person per day; deleting the sign-in deletes the rows', () => {
    assert.ok(sql.includes('user_id uuid not null references auth.users (id) on delete cascade'));
    assert.ok(sql.includes('primary key (user_id, day)'));
});

test('no column can hold names, account numbers, IBANs or tokens', () => {
    const table = sql.match(/create table if not exists public\.daily_snapshots \(([^;]+)\);/)[1];
    const columns = table.split(',').map(c => c.trim().split(' ')[0]).filter(c => /^[a-z_]+$/.test(c) && !['primary', 'constraint'].includes(c));
    assert.deepEqual(columns, ['user_id', 'day', 'balances', 'totals', 'accounts_read', 'accounts_failed', 'needs_reapproval', 'created_at']);
});

test('the Supabase proof script checks other people and signed-out visitors, and leaves nothing behind', () => {
    for (const check of ['A reads only their own row', 'A cannot add rows for B', 'A cannot change B', 'A cannot delete B', 'anon cannot read', 'anon cannot add rows', 'deleting a sign-in deletes its rows']) {
        assert.ok(proof.includes('PASS: ' + check), check);
    }
    assert.match(proof.trim(), /rollback;$/);
});

// --- Security review fixes (13 Dec): the second migration and the extra proof checks ---

const limitsRaw = readFileSync(join(ROOT, 'supabase', 'migrations', '20261213000100_daily_job_limits.sql'), 'utf8');
const limits = limitsRaw.replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();

test('finding 2: cron_runs claims a day once (primary key), server only: RLS forced, no policy, no app access', () => {
    assert.ok(limits.includes('primary key (job, day)'));
    assert.ok(limits.includes('alter table public.cron_runs enable row level security'));
    assert.ok(limits.includes('alter table public.cron_runs force row level security'));
    assert.ok(!/create policy [^;]* on public\.cron_runs/.test(limits), 'no policy at all');
    for (const role of ['public', 'anon', 'authenticated']) assert.ok(limits.includes('revoke all on table public.cron_runs from ' + role + ';'), role);
    const grants = [...limits.matchAll(/grant ([a-z, ]+) on table public\.cron_runs to ([a-z_]+);/g)].map(m => m[2]);
    assert.deepEqual(grants, ['service_role']);
});

test('finding 1: bank_connections gets size limits and a per-person row limit matching the job', async () => {
    const { ROWS_PER_PERSON } = await import('../isar.v1/api/cron-daily.js');
    assert.match(limits, /jsonb_array_length\(accounts\) <= 100 and octet_length\(accounts::text\) <= 262144/);
    assert.match(limits, /check \(.*\) not valid;/, 'NOT VALID: existing rows are not rejected');
    assert.ok(limits.includes('before insert on public.bank_connections for each row execute function public.bank_connections_row_limit()'));
    assert.ok(limits.includes('>= ' + ROWS_PER_PERSON + ' then'), 'the database limit equals the job\'s ROWS_PER_PERSON');
    assert.ok(limits.includes('security invoker'), 'the limit function runs as the person, not as an admin');
    assert.ok(limits.includes('pg_advisory_xact_lock'), 'two inserts at once can\'t both slip under the limit');
    assert.ok(!/drop policy|create policy/.test(limits), 'the existing bank_connections policies are not touched');
});

test('finding 4: the proof also checks column grants, views, security definer functions, realtime and the limits', () => {
    for (const check of ['no column-level grants', 'no view reads', 'no security definer function', 'neither table is published',
        'cron_runs is server only', 'A cannot read cron_runs', 'a day can only be claimed once', 'at most 100 accounts per connection',
        'at most 50 connections per person']) {
        assert.ok(proof.includes('PASS: ' + check), check);
    }
    assert.ok(proof.includes('has_any_column_privilege') && proof.includes('pg_publication_tables') && proof.includes('prosecdef'));
});

// --- Every SQL file's dollar-quotes pair up (13 Dec) ---
// The proof script once had "do $" / "end $;" instead of "do $$" / "end $$;" (a JavaScript
// String.replace in an edit script turns "$$" into "$"), so Supabase refused it with
// "syntax error at or near begin". This walks every supabase/**/*.sql file and fails on a
// dollar-quote that doesn't close, or a lone "$" outside one.

// Problems in one SQL text: [] when every $tag$ opened is closed by the same tag.
function dollarQuoteProblems(text) {
    const code = text.replace(/--.*$/gm, '');
    const problems = [];
    let open = null;
    let rest;
    const tag = /\$[A-Za-z_]*\$/g;
    let last = 0;
    let match;
    while ((match = tag.exec(code))) {
        const between = code.slice(last, match.index);
        if (!open && /\$(?!\d)/.test(between)) problems.push('a lone "$" near: ' + between.slice(between.search(/\$(?!\d)/), between.search(/\$(?!\d)/) + 30).trim());
        if (!open) open = match[0];
        else if (match[0] === open) open = null;
        last = match.index + match[0].length;
    }
    rest = code.slice(last);
    if (open) problems.push('the dollar-quote ' + open + ' is never closed');
    else if (/\$(?!\d)/.test(rest)) problems.push('a lone "$" near: ' + rest.slice(rest.search(/\$(?!\d)/), rest.search(/\$(?!\d)/) + 30).trim());
    return problems;
}

test('every supabase/**/*.sql file has its dollar-quotes paired', () => {
    const files = readdirSync(join(ROOT, 'supabase'), { recursive: true }).filter(f => String(f).endsWith('.sql'));
    assert.ok(files.length >= 4, 'found the SQL files');
    for (const file of files) {
        assert.deepEqual(dollarQuoteProblems(readFileSync(join(ROOT, 'supabase', String(file)), 'utf8')), [], String(file));
    }
});

test('the dollar-quote check catches the broken shape it was written for', () => {
    assert.ok(dollarQuoteProblems('do $$\nbegin\n  raise notice \'x\';\nend $;\n').length > 0);
    assert.ok(dollarQuoteProblems('do $\nbegin\nend $;\n').length > 0);
    assert.ok(dollarQuoteProblems('do $$\nbegin\nend $$;\ndo $\nbegin\nend $$;\n').length > 0);
    assert.deepEqual(dollarQuoteProblems('create function f() returns int as $body$ select $1 $body$ language sql;\ndo $$ begin end $$;'), []);
});
