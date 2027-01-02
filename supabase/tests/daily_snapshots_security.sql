-- supabase/tests/daily_snapshots_security.sql
-- Proves the security rules of the daily job's tables:
--   daily_snapshots   (supabase/migrations/20261213000000_daily_snapshots.sql)
--   cron_runs and the bank_connections limits   (supabase/migrations/20261213000100_daily_job_limits.sql)
--
-- HOW TO RUN: Supabase dashboard -> SQL editor, AFTER BOTH migrations. Paste all of it and run.
-- When it passes, write the date in the vault (Security lockdown -> Daily server update), so
-- there's a record that the LIVE project was checked, not only the files in the repo.
-- Everything happens inside one transaction that is ROLLED BACK at the end, so it leaves nothing
-- behind: the two test people and their rows disappear again.
--
-- Result: every check prints a "PASS: ..." notice. The first broken rule stops the script with
-- an error that starts with "FAIL:". If you see "ALL CHECKS PASSED" at the end, every rule holds.

begin;

-- 0. Is everything this script needs there? A clear message instead of a confusing error later.
do $$
declare
    extra text;
begin
    if to_regclass('public.daily_snapshots') is null then
        raise exception 'FAIL: daily_snapshots is missing. Run supabase/migrations/20261213000000_daily_snapshots.sql first';
    end if;
    if to_regclass('public.cron_runs') is null
       or not exists (select 1 from pg_trigger where tgname = 'bank_connections_row_limit') then
        raise exception 'FAIL: cron_runs or the bank_connections limits are missing. Run supabase/migrations/20261213000100_daily_job_limits.sql first';
    end if;
    -- Section 4d adds test rows the way the app does (api/bank-complete.js). A required column
    -- the app doesn't fill would make those inserts fail for a reason that has nothing to do
    -- with security, so say so here.
    select string_agg(column_name, ', ') into extra
        from information_schema.columns
        where table_schema = 'public' and table_name = 'bank_connections'
          and is_nullable = 'NO' and column_default is null
          and column_name not in ('user_id', 'accounts', 'provider', 'bank_name', 'bank_country', 'session_id', 'valid_until');
    if extra is not null then
        raise exception 'FAIL (setup, not security): bank_connections has required columns this script does not fill: %. Compare the table with supabase/policies.sql', extra;
    end if;
    raise notice 'PASS: both migrations are in place';
end $$;

-- 1. The table's settings (checked as the dashboard's own admin role).
do $$
declare
    rls boolean;
    forced boolean;
    policies integer;
begin
    select relrowsecurity, relforcerowsecurity into rls, forced
        from pg_class where oid = 'public.daily_snapshots'::regclass;
    if not rls then raise exception 'FAIL: Row Level Security is not enabled'; end if;
    if not forced then raise exception 'FAIL: Row Level Security is not forced'; end if;
    raise notice 'PASS: RLS enabled and forced';

    -- PERMISSIVE policies let people in: exactly one. The app lock (20270102000000_app_lock.sql) adds a
    -- RESTRICTIVE one, which can only keep people out, so it isn't counted.
    select count(*) into policies from pg_policies where schemaname = 'public' and tablename = 'daily_snapshots' and permissive = 'PERMISSIVE';
    if policies <> 1 then raise exception 'FAIL: expected exactly 1 policy, found %', policies; end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'daily_snapshots'
                   and permissive = 'PERMISSIVE' and cmd = 'SELECT' and roles = '{authenticated}') then
        raise exception 'FAIL: the only policy must be SELECT for authenticated';
    end if;
    raise notice 'PASS: exactly one policy, SELECT for authenticated';

    if has_table_privilege('anon', 'public.daily_snapshots', 'SELECT')
       or has_table_privilege('anon', 'public.daily_snapshots', 'INSERT')
       or has_table_privilege('anon', 'public.daily_snapshots', 'UPDATE')
       or has_table_privilege('anon', 'public.daily_snapshots', 'DELETE') then
        raise exception 'FAIL: anon still has a privilege on daily_snapshots';
    end if;
    if not has_table_privilege('authenticated', 'public.daily_snapshots', 'SELECT')
       or has_table_privilege('authenticated', 'public.daily_snapshots', 'INSERT')
       or has_table_privilege('authenticated', 'public.daily_snapshots', 'UPDATE')
       or has_table_privilege('authenticated', 'public.daily_snapshots', 'DELETE')
       or has_table_privilege('authenticated', 'public.daily_snapshots', 'TRUNCATE') then
        raise exception 'FAIL: authenticated must have SELECT only';
    end if;
    raise notice 'PASS: anon has nothing, authenticated has SELECT only';

    -- Column-level grants (e.g. "grant update (totals) ... to authenticated") don't show up in
    -- has_table_privilege, but would let someone in all the same.
    if has_any_column_privilege('anon', 'public.daily_snapshots', 'SELECT')
       or has_any_column_privilege('anon', 'public.daily_snapshots', 'INSERT')
       or has_any_column_privilege('anon', 'public.daily_snapshots', 'UPDATE')
       or has_any_column_privilege('authenticated', 'public.daily_snapshots', 'INSERT')
       or has_any_column_privilege('authenticated', 'public.daily_snapshots', 'UPDATE') then
        raise exception 'FAIL: a column-level grant lets anon or authenticated in';
    end if;
    raise notice 'PASS: no column-level grants to anon or authenticated';
end $$;

-- 1b. Ways round RLS: a view on the table (a view runs as its owner, who isn't held by RLS), a
--     "security definer" function that names it, or the realtime publication (which streams rows).
do $$
begin
    if exists (select 1 from pg_depend d join pg_rewrite r on r.oid = d.objid and d.classid = 'pg_rewrite'::regclass
               where d.refobjid in ('public.daily_snapshots'::regclass, 'public.cron_runs'::regclass)
                 and r.ev_class not in ('public.daily_snapshots'::regclass, 'public.cron_runs'::regclass)) then
        raise exception 'FAIL: a view reads daily_snapshots or cron_runs';
    end if;
    raise notice 'PASS: no view reads daily_snapshots or cron_runs';
    if exists (select 1 from pg_proc where prosecdef and (prosrc ilike '%daily_snapshots%' or prosrc ilike '%cron_runs%')) then
        raise exception 'FAIL: a security definer function names daily_snapshots or cron_runs';
    end if;
    raise notice 'PASS: no security definer function names them';
    if exists (select 1 from pg_publication_tables where schemaname = 'public' and tablename in ('daily_snapshots', 'cron_runs')) then
        raise exception 'FAIL: daily_snapshots or cron_runs is in a publication (e.g. supabase_realtime)';
    end if;
    raise notice 'PASS: neither table is published (realtime)';
end $$;

-- 1c. cron_runs: server only. RLS on and forced, no policy, no privilege for the app's roles.
do $$
declare
    rls boolean;
    forced boolean;
begin
    select relrowsecurity, relforcerowsecurity into rls, forced from pg_class where oid = 'public.cron_runs'::regclass;
    if not rls or not forced then raise exception 'FAIL: cron_runs RLS must be enabled and forced'; end if;
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cron_runs') then
        raise exception 'FAIL: cron_runs must have no policy';
    end if;
    if has_table_privilege('anon', 'public.cron_runs', 'SELECT') or has_table_privilege('anon', 'public.cron_runs', 'INSERT')
       or has_table_privilege('authenticated', 'public.cron_runs', 'SELECT') or has_table_privilege('authenticated', 'public.cron_runs', 'INSERT')
       or has_table_privilege('authenticated', 'public.cron_runs', 'UPDATE') or has_table_privilege('authenticated', 'public.cron_runs', 'DELETE')
       or has_any_column_privilege('anon', 'public.cron_runs', 'SELECT') or has_any_column_privilege('authenticated', 'public.cron_runs', 'SELECT')
       or has_any_column_privilege('authenticated', 'public.cron_runs', 'UPDATE') then
        raise exception 'FAIL: anon or authenticated has a privilege on cron_runs';
    end if;
    raise notice 'PASS: cron_runs is server only';
end $$;

-- 2. Two made-up people, A and B, each with one row, written as the server would (service_role).
-- (Same columns as Supabase's own testing guide. Rolled back at the end, so no email is sent
-- and the two never exist outside this script.)
insert into auth.users (id, email, aud, role) values
    ('00000000-0000-4000-8000-00000000000a', 'rls-test-a@example.invalid', 'authenticated', 'authenticated'),
    ('00000000-0000-4000-8000-00000000000b', 'rls-test-b@example.invalid', 'authenticated', 'authenticated');
set local role service_role;
insert into public.daily_snapshots (user_id, day, balances, totals, accounts_read) values
    ('00000000-0000-4000-8000-00000000000a', '2026-01-01', '{"enablebanking-a1": 100}', '{"EUR": 100}', 1),
    ('00000000-0000-4000-8000-00000000000b', '2026-01-01', '{"enablebanking-b1": 200}', '{"EUR": 200}', 1);
reset role;

-- 3. Signed in as A.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$
begin
    if (select count(*) from public.daily_snapshots) <> 1 then
        raise exception 'FAIL: A should see exactly 1 row (their own)';
    end if;
    if exists (select 1 from public.daily_snapshots where user_id <> '00000000-0000-4000-8000-00000000000a') then
        raise exception 'FAIL: A can read another person''s row';
    end if;
    raise notice 'PASS: A reads only their own row';

    begin
        insert into public.daily_snapshots (user_id, day) values ('00000000-0000-4000-8000-00000000000a', '2026-01-02');
        raise exception 'FAIL: A could add a row for themselves';
    exception when insufficient_privilege then raise notice 'PASS: A cannot add own rows';
    end;
    begin
        insert into public.daily_snapshots (user_id, day) values ('00000000-0000-4000-8000-00000000000b', '2026-01-02');
        raise exception 'FAIL: A could add a row for B';
    exception when insufficient_privilege then raise notice 'PASS: A cannot add rows for B';
    end;
    begin
        update public.daily_snapshots set balances = '{}' where user_id = '00000000-0000-4000-8000-00000000000b';
        raise exception 'FAIL: A could change B''s row';
    exception when insufficient_privilege then raise notice 'PASS: A cannot change B''s row';
    end;
    begin
        update public.daily_snapshots set balances = '{}' where user_id = '00000000-0000-4000-8000-00000000000a';
        raise exception 'FAIL: A could change their own row';
    exception when insufficient_privilege then raise notice 'PASS: A cannot change own row';
    end;
    begin
        delete from public.daily_snapshots where user_id = '00000000-0000-4000-8000-00000000000b';
        raise exception 'FAIL: A could delete B''s row';
    exception when insufficient_privilege then raise notice 'PASS: A cannot delete B''s row';
    end;
end $$;
reset role;

-- 4. Signed out (anon): no reading, no writing.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
    begin
        perform 1 from public.daily_snapshots;
        raise exception 'FAIL: anon could read daily_snapshots';
    exception when insufficient_privilege then raise notice 'PASS: anon cannot read';
    end;
    begin
        insert into public.daily_snapshots (user_id, day) values ('00000000-0000-4000-8000-00000000000a', '2026-01-03');
        raise exception 'FAIL: anon could add a row';
    exception when insufficient_privilege then raise notice 'PASS: anon cannot add rows';
    end;
    begin
        delete from public.daily_snapshots;
        raise exception 'FAIL: anon could delete rows';
    exception when insufficient_privilege then raise notice 'PASS: anon cannot delete rows';
    end;
end $$;
reset role;

-- 4b. cron_runs as a signed-in person: no reading, no claiming a day.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$
begin
    begin
        perform 1 from public.cron_runs;
        raise exception 'FAIL: a signed-in person could read cron_runs';
    exception when insufficient_privilege then raise notice 'PASS: A cannot read cron_runs';
    end;
    begin
        insert into public.cron_runs (job, day) values ('daily', '2026-01-01');
        raise exception 'FAIL: a signed-in person could claim a day in cron_runs';
    exception when insufficient_privilege then raise notice 'PASS: A cannot claim a day';
    end;
end $$;
reset role;

-- 4c. The day claim: a second claim for the same day is refused (what stops a duplicate run).
set local role service_role;
insert into public.cron_runs (job, day) values ('daily', '2000-01-01');
do $$
begin
    begin
        insert into public.cron_runs (job, day) values ('daily', '2000-01-01');
        raise exception 'FAIL: the same day could be claimed twice';
    exception when unique_violation then raise notice 'PASS: a day can only be claimed once';
    end;
end $$;
reset role;

-- 4d. bank_connections limits, as person A writing their own rows.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$
begin
    -- The same columns the app fills when it saves a connection (api/bank-complete.js).
    begin
        insert into public.bank_connections (user_id, provider, bank_name, bank_country, session_id, accounts, valid_until)
            select '00000000-0000-4000-8000-00000000000a'::uuid, 'enablebanking', 'Test bank', 'ES', 's',
                   jsonb_agg(jsonb_build_object('uid', 'u' || i)), now() + interval '1 day'
            from generate_series(1, 101) as i;
        raise exception 'FAIL: a connection with 101 accounts was accepted';
    exception when check_violation then raise notice 'PASS: at most 100 accounts per connection';
    end;
    insert into public.bank_connections (user_id, provider, bank_name, bank_country, session_id, accounts, valid_until)
        select '00000000-0000-4000-8000-00000000000a'::uuid, 'enablebanking', 'Test bank', 'ES', 's' || i, '[]'::jsonb, now() + interval '1 day'
        from generate_series(1, 50) as i;
    begin
        insert into public.bank_connections (user_id, provider, bank_name, bank_country, session_id, accounts, valid_until)
            values ('00000000-0000-4000-8000-00000000000a', 'enablebanking', 'Test bank', 'ES', 's51', '[]'::jsonb, now() + interval '1 day');
        raise exception 'FAIL: a 51st connection was accepted';
    exception when check_violation then raise notice 'PASS: at most 50 connections per person';
    end;
end $$;
reset role;

-- 5. Deleting B's sign-in deletes B's rows (on delete cascade).
delete from auth.users where id = '00000000-0000-4000-8000-00000000000b';
set local role service_role;
do $$
begin
    if exists (select 1 from public.daily_snapshots where user_id = '00000000-0000-4000-8000-00000000000b') then
        raise exception 'FAIL: B''s rows were left behind after B was deleted';
    end if;
    raise notice 'PASS: deleting a sign-in deletes its rows';
end $$;
reset role;

select 'ALL CHECKS PASSED' as result;

rollback;
