-- supabase/tests/app_lock_security.sql
-- Proves the rules of the app lock (supabase/migrations/20270102000000_app_lock.sql).
--
-- HOW TO RUN: Supabase dashboard -> SQL editor, AFTER the migration. Paste all of it and run.
-- Everything happens inside one transaction that is ROLLED BACK at the end, so it leaves nothing
-- behind: the two test people and their rows disappear again. Nobody's real lock is touched.
--
-- Result: every check prints a "PASS: ..." notice. The first broken rule stops the script with an
-- error that starts with "FAIL:". If you see "ALL CHECKS PASSED" at the end, every rule holds.

begin;

-- 1. Who may touch what.
do $$
declare
    t text;
    f record;
    missing text;
begin
    if to_regclass('isar_private.app_lock') is null then
        raise exception 'FAIL: the app lock is missing. Run supabase/migrations/20270102000000_app_lock.sql first';
    end if;
    if has_schema_privilege('anon', 'isar_private', 'USAGE') or has_schema_privilege('authenticated', 'isar_private', 'USAGE') then
        raise exception 'FAIL: an app role can open the isar_private schema';
    end if;
    foreach t in array array['app_lock', 'app_lock_sessions', 'app_lock_passkeys', 'app_lock_challenges'] loop
        if not (select relrowsecurity from pg_class where oid = to_regclass('isar_private.' || t)) then
            raise exception 'FAIL: Row Level Security is off on isar_private.%', t;
        end if;
        if has_any_column_privilege('anon', 'isar_private.' || t, 'SELECT') or has_any_column_privilege('authenticated', 'isar_private.' || t, 'SELECT')
           or has_any_column_privilege('authenticated', 'isar_private.' || t, 'UPDATE') or has_any_column_privilege('authenticated', 'isar_private.' || t, 'INSERT')
           or has_table_privilege('authenticated', 'isar_private.' || t, 'DELETE') then
            raise exception 'FAIL: an app role has a privilege on isar_private.%', t;
        end if;
    end loop;
    raise notice 'PASS: no app role can read or write the lock''s own tables';

    for f in select p.oid, p.proname, p.pronamespace::regnamespace::text as place, p.prosecdef, p.proconfig from pg_proc p
             where (p.pronamespace = 'public'::regnamespace and p.proname like 'app\_lock\_%') or p.pronamespace = 'isar_private'::regnamespace
    loop
        if not coalesce(f.proconfig::text like '%search_path=%', false) then raise exception 'FAIL: % has no fixed search_path', f.proname; end if;
        if has_function_privilege('anon', f.oid, 'EXECUTE') then raise exception 'FAIL: anon may call %', f.proname; end if;
        if (f.place = 'isar_private' or f.proname like 'app\_lock\_server\_%') and has_function_privilege('authenticated', f.oid, 'EXECUTE') then
            raise exception 'FAIL: a signed-in person may call %', f.proname;
        end if;
    end loop;
    raise notice 'PASS: server-only and private functions can''t be called from the app';

    -- Every table in "public" with a user_id column that the app can read needs the lock's rule.
    select string_agg(c.relname, ', ') into missing
        from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
          and has_any_column_privilege('authenticated', c.oid, 'SELECT')
          and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                          and p.policyname = 'app lock: unlocked sign-ins only' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL');
    if missing is not null then raise exception 'FAIL: these tables don''t ask the app lock: %', missing; end if;
    raise notice 'PASS: every table with someone''s data asks the app lock';
end $$;

-- 2. Two made-up people with a row each. A has two sign-ins: ...a1 and ...a2.
insert into auth.users (id, email, aud, role, encrypted_password) values
    ('00000000-0000-4000-8000-00000000000a', 'lock-test-a@example.invalid', 'authenticated', 'authenticated', 'x'),
    ('00000000-0000-4000-8000-00000000000b', 'lock-test-b@example.invalid', 'authenticated', 'authenticated', 'x');
insert into public.user_data (user_id, data, updated_at) values
    ('00000000-0000-4000-8000-00000000000a', '{"a": 1}', now()), ('00000000-0000-4000-8000-00000000000b', '{"b": 1}', now());

do $$
declare
    a constant uuid := '00000000-0000-4000-8000-00000000000a';
    b constant uuid := '00000000-0000-4000-8000-00000000000b';
    s1 constant uuid := '00000000-0000-4000-8000-0000000000a1';
    s2 constant uuid := '00000000-0000-4000-8000-0000000000a2';
    sb constant uuid := '00000000-0000-4000-8000-0000000000b1';
    at_now constant bigint := extract(epoch from clock_timestamp())::bigint;
    -- The passes: a fresh password sign-in, one an hour old, one by emailed link, one 8 days old.
    fresh1 constant text := jsonb_build_object('sub', a, 'role', 'authenticated', 'session_id', s1, 'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', at_now)))::text;
    fresh2 constant text := jsonb_build_object('sub', a, 'role', 'authenticated', 'session_id', s2, 'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', at_now)))::text;
    hour1  constant text := jsonb_build_object('sub', a, 'role', 'authenticated', 'session_id', s1, 'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', at_now - 3600)))::text;
    link2  constant text := jsonb_build_object('sub', a, 'role', 'authenticated', 'session_id', s2, 'amr', jsonb_build_array(jsonb_build_object('method', 'otp', 'timestamp', at_now)))::text;
    old1   constant text := jsonb_build_object('sub', a, 'role', 'authenticated', 'session_id', s1, 'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', at_now - 8 * 86400)))::text;
    no_age constant text := jsonb_build_object('sub', a, 'role', 'authenticated', 'session_id', s1)::text;
    no_id  constant text := jsonb_build_object('sub', a, 'role', 'authenticated')::text;
    person_b constant text := jsonb_build_object('sub', b, 'role', 'authenticated', 'session_id', sb, 'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', at_now)))::text;
    r jsonb;
    n integer;
    pin text;
begin
    -- 3. Lock off: everything as before.
    perform set_config('request.jwt.claims', hour1, true);
    set local role authenticated;
    if (select count(*) from public.user_data) <> 1 then raise exception 'FAIL: with the lock off, A should see their row'; end if;
    update public.user_data set data = '{"a": 2}' where user_id = a;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'FAIL: with the lock off, A should be able to save'; end if;
    raise notice 'PASS: lock off, nothing changes';

    -- 4. Turning it on.
    if public.app_lock_setup('739146', 300, 604800) ->> 'code' is distinct from 'password_needed' then raise exception 'FAIL: turned on without a fresh password'; end if;
    perform set_config('request.jwt.claims', link2, true);
    if public.app_lock_setup('739146', 300, 604800) ->> 'code' is distinct from 'password_needed' then raise exception 'FAIL: an emailed sign-in counted as the password'; end if;
    perform set_config('request.jwt.claims', fresh1, true);
    foreach pin in array array['000000', '123456', '654321', '121212', '123123', '112233', '123321', '147258',
                                '0000', '1234', '4321', '1212', '1221', '2580', '12321'] loop
        if public.app_lock_setup(pin, 300, 604800) ->> 'code' is distinct from 'pin_easy' then raise exception 'FAIL: the easy PIN % was accepted', pin; end if;
    end loop;
    if public.app_lock_setup('739', 300, 604800) ->> 'code' is distinct from 'pin_shape' then raise exception 'FAIL: a 3-digit PIN was accepted'; end if;
    if public.app_lock_setup('7391462', 300, 604800) ->> 'code' is distinct from 'pin_shape' then raise exception 'FAIL: a 7-digit PIN was accepted'; end if;
    reset role;                          -- pin_problem is private: only the owner may call it
    if isar_private.pin_problem('7391') is not null or isar_private.pin_problem('73914') is not null then raise exception 'FAIL: a good 4 or 5 digit PIN was refused'; end if;
    set local role authenticated;
    r := public.app_lock_setup('739146', 300, 604800);
    if r ->> 'ok' is distinct from 'true' or r ->> 'open' is distinct from 'true' or coalesce(r ->> 'device_key', '') = '' then raise exception 'FAIL: could not turn the lock on: %', r - 'device_key'; end if;
    if (select count(*) from public.user_data) <> 1 then raise exception 'FAIL: the sign-in that turned it on should be open'; end if;
    raise notice 'PASS: turning on needs a fresh password and a good PIN';

    -- 5. Another sign-in of the same person is locked: no reading, adding, changing or deleting.
    perform set_config('request.jwt.claims', fresh2, true);
    if public.app_lock_open() then raise exception 'FAIL: a second sign-in is open'; end if;
    if (select count(*) from public.user_data) <> 0 or (select count(*) from public.bank_connections) <> 0 or (select count(*) from public.daily_snapshots) <> 0 then
        raise exception 'FAIL: a locked sign-in can read';
    end if;
    update public.user_data set data = '{}' where user_id = a;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: a locked sign-in can change a row'; end if;
    delete from public.user_data where user_id = a;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: a locked sign-in can delete a row'; end if;
    begin
        insert into public.user_data (user_id, data, updated_at) values (a, '{}', now()) on conflict (user_id) do update set data = excluded.data;
        raise exception 'FAIL: a locked sign-in can save';
    exception when insufficient_privilege then null;
    end;
    r := public.app_lock_state();
    if r ? 'device_key' or r ? 'passkeys' then raise exception 'FAIL: a locked sign-in was told the device key or passkeys'; end if;
    if public.app_lock_touch() ->> 'open' is distinct from 'false' then raise exception 'FAIL: "still in use" opened a locked sign-in'; end if;
    if public.app_lock_disable() ->> 'code' is distinct from 'locked' or public.app_lock_change(null, 900, null) ->> 'code' is distinct from 'locked' then
        raise exception 'FAIL: a locked sign-in can change the lock';
    end if;
    perform set_config('request.jwt.claims', no_id, true);
    if public.app_lock_open() then raise exception 'FAIL: a pass without a sign-in id is open'; end if;
    raise notice 'PASS: a locked sign-in sees nothing, saves nothing and changes nothing';

    -- 6. Calling what only the server may call, and reading the lock's tables directly.
    begin
        perform public.app_lock_server_pin(a, s2, 'unlock', '739146');
        raise exception 'FAIL: the app can call app_lock_server_pin';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.app_lock_server_passkey(a, s2, 'unlock', 'made-up', 1);
        raise exception 'FAIL: the app can call app_lock_server_passkey';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from isar_private.app_lock;
        raise exception 'FAIL: the app can read isar_private.app_lock';
    exception when insufficient_privilege then null;
    end;
    raise notice 'PASS: the direct way round is refused';

    -- 7. B notices nothing, and can't see or lock A.
    perform set_config('request.jwt.claims', person_b, true);
    if (select count(*) from public.user_data) <> 1 or exists (select 1 from public.user_data where user_id = a) then raise exception 'FAIL: B should see exactly their own row'; end if;
    perform public.app_lock_lock_others();
    perform set_config('request.jwt.claims', hour1, true);
    if not public.app_lock_open() then raise exception 'FAIL: B could lock A'; end if;
    raise notice 'PASS: nobody else is affected';

    -- 8. Changing the lock needs a fresh proof, which works once. A renewed pass is the same sign-in.
    if public.app_lock_disable() ->> 'code' is distinct from 'proof_needed' or public.app_lock_change('482915') ->> 'code' is distinct from 'proof_needed'
       or public.app_lock_challenge('register') ->> 'code' is distinct from 'proof_needed' or public.app_lock_remove_passkey(s1) ->> 'code' is distinct from 'proof_needed' then
        raise exception 'FAIL: an unlocked sign-in can change the lock without proving who it is';
    end if;
    set local role service_role;
    if public.app_lock_server_pin(a, s1, 'settings', '739146') ->> 'ok' is distinct from 'true' then raise exception 'FAIL: the right PIN was refused'; end if;
    if public.app_lock_server_pin(a, s2, 'settings', '739146') ->> 'code' is distinct from 'locked' then raise exception 'FAIL: a locked sign-in got a proof'; end if;
    set local role authenticated;
    if public.app_lock_change(null, 60, null) ->> 'ok' is distinct from 'true' then raise exception 'FAIL: a proof was not accepted'; end if;
    if public.app_lock_change(null, 300, null) ->> 'code' is distinct from 'proof_needed' then raise exception 'FAIL: one proof worked twice'; end if;
    raise notice 'PASS: every change needs its own fresh proof';

    -- 9. Time: too long untouched, and signed in too long ago.
    reset role;
    update isar_private.app_lock_sessions set last_active_at = clock_timestamp() - interval '61 seconds' where session_id = s1;
    set local role authenticated;
    if public.app_lock_open() or (select count(*) from public.user_data) <> 0 then raise exception 'FAIL: still open after the auto-lock time'; end if;
    if public.app_lock_touch() ->> 'open' is distinct from 'false' then raise exception 'FAIL: a touch reopened an expired sign-in'; end if;
    set local role service_role;
    perform public.app_lock_server_pin(a, s1, 'unlock', '739146');
    set local role authenticated;
    if not public.app_lock_open() then raise exception 'FAIL: the right PIN did not unlock'; end if;
    perform set_config('request.jwt.claims', old1, true);
    if public.app_lock_open() or public.app_lock_state() ->> 'sign_out' is distinct from 'true' then raise exception 'FAIL: open after the timed log out'; end if;
    perform set_config('request.jwt.claims', no_age, true);
    if public.app_lock_open() then raise exception 'FAIL: a sign-in of unknown age is open'; end if;
    perform set_config('request.jwt.claims', hour1, true);
    perform public.app_lock_lock();
    if public.app_lock_open() then raise exception 'FAIL: "Lock now" did not lock'; end if;
    raise notice 'PASS: auto-lock, timed log out and Lock now';

    -- 10. Passkey numbers: used once, for one purpose, by one sign-in. Use counts must go up.
    reset role;
    insert into isar_private.app_lock_passkeys (user_id, credential_id, public_key, sign_count, name) values (a, 'test-key', '{"kty":"EC"}', 5, 'Test');
    set local role authenticated;
    r := public.app_lock_challenge('unlock');
    if r ->> 'ok' is distinct from 'true' then raise exception 'FAIL: no number for a passkey'; end if;
    set local role service_role;
    if public.app_lock_server_take(a, s2, 'unlock', 'test-key') ->> 'code' is distinct from 'challenge' then raise exception 'FAIL: another sign-in could use the number'; end if;
    if public.app_lock_server_take(a, s1, 'settings', 'test-key') ->> 'code' is distinct from 'challenge' then raise exception 'FAIL: the number worked for another purpose'; end if;
    if public.app_lock_server_take(a, s1, 'unlock', 'test-key') ->> 'challenge' is distinct from r ->> 'challenge' then raise exception 'FAIL: the number was lost'; end if;
    if public.app_lock_server_take(a, s1, 'unlock', 'test-key') ->> 'code' is distinct from 'challenge' then raise exception 'FAIL: a number worked twice'; end if;
    if public.app_lock_server_passkey(a, s1, 'unlock', 'test-key', 5) ->> 'code' is distinct from 'passkey' then raise exception 'FAIL: a use count that stood still was accepted'; end if;
    if public.app_lock_server_passkey(b, sb, 'unlock', 'test-key', 9) ->> 'ok' is not distinct from 'true' then raise exception 'FAIL: A''s passkey worked for B'; end if;
    if public.app_lock_server_passkey(a, s1, 'unlock', 'test-key', 6) ->> 'ok' is distinct from 'true' then raise exception 'FAIL: a good passkey was refused'; end if;
    raise notice 'PASS: passkey numbers work once, and copies are noticed';

    -- 11. Guessing: 5 wrong in a row ends the PIN, even the right one.
    for n in 1..5 loop
        r := public.app_lock_server_pin(a, s2, 'unlock', '555123');
    end loop;
    if r ->> 'code' is distinct from 'pin_dead' then raise exception 'FAIL: 5 wrong PINs did not stop the PIN'; end if;
    if public.app_lock_server_pin(a, s2, 'unlock', '739146') ->> 'code' is distinct from 'pin_dead' then raise exception 'FAIL: the PIN still works after 5 wrong ones'; end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', link2, true);
    if public.app_lock_reset_pin('482915') ->> 'code' is distinct from 'password_needed' then raise exception 'FAIL: a new PIN without the password'; end if;
    perform set_config('request.jwt.claims', fresh2, true);
    if public.app_lock_reset_pin('482915') ->> 'open' is distinct from 'true' then raise exception 'FAIL: password + new PIN did not open'; end if;
    perform set_config('request.jwt.claims', hour1, true);
    if public.app_lock_open() then raise exception 'FAIL: a new PIN must lock the other sign-ins'; end if;
    reset role;
    update isar_private.app_lock set failed_total = 49 where user_id = a;
    set local role service_role;
    if public.app_lock_server_pin(a, s1, 'unlock', '555123') ->> 'code' is distinct from 'pin_dead' then raise exception 'FAIL: no limit on wrong PINs in total'; end if;
    raise notice 'PASS: wrong PINs run out, and only the password brings a new PIN';

    -- 12. After a password change: everything locks, and no new PIN for 24 hours.
    reset role;
    update auth.users set encrypted_password = 'y' where id = a;
    set local role authenticated;
    perform set_config('request.jwt.claims', fresh2, true);
    if public.app_lock_open() then raise exception 'FAIL: still open after a password change'; end if;
    if public.app_lock_reset_pin('619274') ->> 'code' is distinct from 'password_wait' then raise exception 'FAIL: a new PIN straight after a password change'; end if;
    raise notice 'PASS: a changed password does not open the lock';

    -- 13. Isar's server (the daily balances) is not held up by anyone's lock.
    set local role service_role;
    if (select count(*) from public.user_data where user_id = a) <> 1 then raise exception 'FAIL: the server can''t read A''s row'; end if;
    reset role;
    raise notice 'PASS: the daily job still works for someone with the lock on';
end $$;

select 'ALL CHECKS PASSED' as result;

rollback;
