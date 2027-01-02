-- supabase/migrations/20270102000000_app_lock.sql
-- The app lock: PIN, Face ID (passkeys), auto-lock and timed log out, decided by the DATABASE.
--
-- HOW TO RUN (by hand, Supabase dashboard -> SQL editor), AFTER 20261213000000_daily_snapshots.sql and
-- 20261213000100_daily_job_limits.sql. Safe to run more than once. It is one transaction: if anything
-- fails, nothing is changed. Then run supabase/tests/app_lock_security.sql to prove the rules hold.
--
-- WHY HERE AND NOT IN THE APP: anyone can read and change the app's own code in their browser, and
-- the browser talks to this database directly. So a lock screen alone protects nothing. Here, every
-- table with money data gets one extra rule: "if this person turned the lock on, this sign-in must be
-- unlocked right now". Changing the app's code can't change that.
--
-- HOW IT WORKS
--   isar_private.app_lock            one row per person: on/off, the PIN's slow salted hash, wrong guesses,
--                                    times, and the key that encrypts the copy on their devices
--   isar_private.app_lock_sessions   which sign-ins are unlocked, and when each was last used
--   isar_private.app_lock_passkeys   the PUBLIC half of each Face ID / Touch ID / Windows Hello passkey
--   isar_private.app_lock_challenges one-time random numbers a passkey has to sign
-- No app role can read or write these. The app reaches them only through the small functions below:
--   app_lock_...          callable by a signed-in person, about themselves only (auth.uid())
--   app_lock_server_...   callable only with the service-role key, by api/lock.js
--
-- WHY PIN CHECKS ARE SERVER-ONLY: someone calling the database directly controls parts of the request,
-- and could make it fail AFTER the check, which undoes the "one more wrong guess" note with it. Through
-- api/lock.js they control nothing but the PIN itself.
--
-- A person who never turns the lock on notices nothing: app_lock_open() is then simply true.
--
-- LOCKED OUT FOR GOOD (forgot everything, lost the phone)? As the project owner, in the SQL editor:
--   update isar_private.app_lock set enabled = false where user_id = '<their user id>';

begin;

-- ---------------------------------------------------------------------------------------------
-- 0. What this needs.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
do $$
begin
    if to_regprocedure('extensions.crypt(text,text)') is null or to_regprocedure('extensions.gen_random_bytes(integer)') is null then
        raise exception 'pgcrypto is not in the "extensions" schema. Move it there first (Database -> Extensions), then run this again.';
    end if;
end $$;

-- A schema the API never shows (only "public" is exposed), with every door shut as well.
create schema if not exists isar_private;
revoke all on schema isar_private from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables. RLS is on with no policy, so no app role gets a row even if it were ever granted access.
--    It is NOT forced: the functions below run as the tables' owner and must be able to read them.
--    (Forced, they could see nothing, and "no lock found" would mean "open".)
create table if not exists isar_private.app_lock (
    user_id              uuid primary key references auth.users (id) on delete cascade,
    enabled              boolean not null default false,
    pin_hash             text,                          -- bcrypt: salted and slow on purpose. Never the PIN.
    failed_attempts      integer not null default 0,    -- wrong guesses in a row
    failed_total         integer not null default 0,    -- wrong guesses since the PIN was set
    pin_dead             boolean not null default false,-- too many: only a password sign-in and a new PIN help
    idle_seconds         integer not null default 300 check (idle_seconds in (0, 60, 300, 900)),
    max_session_seconds  integer not null default 604800 check (max_session_seconds in (43200, 86400, 604800, 2592000)),
    device_key           text not null default encode(extensions.gen_random_bytes(32), 'base64'),
    password_changed_at  timestamptz,
    updated_at           timestamptz not null default now()
);

create table if not exists isar_private.app_lock_sessions (
    session_id      uuid primary key,                   -- Supabase's id for one sign-in (in every pass it issues)
    user_id         uuid not null references auth.users (id) on delete cascade,
    unlocked_at     timestamptz not null,
    last_active_at  timestamptz not null,
    proof_at        timestamptz                         -- "proved it's you again", for changing lock settings. Used once.
);
create index if not exists app_lock_sessions_user on isar_private.app_lock_sessions (user_id);

create table if not exists isar_private.app_lock_passkeys (
    id             uuid primary key default gen_random_uuid(),
    user_id        uuid not null references auth.users (id) on delete cascade,
    credential_id  text not null unique check (length(credential_id) <= 1400),
    public_key     jsonb not null check (octet_length(public_key::text) <= 2000),
    sign_count     bigint not null default 0,
    name           text not null check (length(name) between 1 and 40),
    created_at     timestamptz not null default now(),
    last_used_at   timestamptz
);
create index if not exists app_lock_passkeys_user on isar_private.app_lock_passkeys (user_id);

create table if not exists isar_private.app_lock_challenges (
    session_id  uuid not null,
    purpose     text not null check (purpose in ('unlock', 'settings', 'register')),
    user_id     uuid not null references auth.users (id) on delete cascade,
    challenge   text not null,
    expires_at  timestamptz not null,
    primary key (session_id, purpose)
);

alter table isar_private.app_lock enable row level security;
alter table isar_private.app_lock_sessions enable row level security;
alter table isar_private.app_lock_passkeys enable row level security;
alter table isar_private.app_lock_challenges enable row level security;
revoke all on all tables in schema isar_private from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Small building blocks (private: nobody using the app can call these).

-- Which sign-in this request belongs to. Supabase signs the pass, so it can't be made up.
create or replace function isar_private.jwt_session() returns uuid
    language plpgsql stable set search_path = ''
as $$
begin
    return (auth.jwt() ->> 'session_id')::uuid;
exception when others then
    return null;
end;
$$;

-- When this sign-in began: the earliest sign-in step noted in the pass. Renewing a pass keeps it.
create or replace function isar_private.signed_in_at() returns timestamptz
    language sql stable set search_path = ''
as $$
    select to_timestamp(min((step ->> 'timestamp')::double precision))
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) as steps(step)
    where jsonb_typeof(step) = 'object' and jsonb_typeof(step -> 'timestamp') = 'number' and step ->> 'method' <> 'token_refresh';
$$;

-- True when this sign-in was made by typing the password in the last 10 minutes.
-- An emailed link or code doesn't count: whoever holds your phone often holds your email too.
create or replace function isar_private.fresh_password() returns boolean
    language sql stable set search_path = ''
as $$
    select exists (
        select 1
        from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) as steps(step)
        where jsonb_typeof(step) = 'object' and step ->> 'method' = 'password' and jsonb_typeof(step -> 'timestamp') = 'number'
          and to_timestamp(case when jsonb_typeof(step -> 'timestamp') = 'number' then (step ->> 'timestamp')::double precision end) > clock_timestamp() - interval '10 minutes'
    );
$$;

-- How long an unlocked sign-in may sit untouched. "Immediately" (0) is done by the app when you
-- leave it; this 60 seconds is the backstop if the app never got to say so.
create or replace function isar_private.idle_window(p_idle_seconds integer) returns interval
    language sql immutable set search_path = ''
as $$
    select make_interval(secs => greatest(p_idle_seconds, 60));
$$;

create or replace function isar_private.session_open(p_user uuid, p_session uuid, p_idle_seconds integer) returns boolean
    language sql stable set search_path = ''
as $$
    select exists (
        select 1 from isar_private.app_lock_sessions s
        where s.session_id = p_session and s.user_id = p_user
          and s.last_active_at > clock_timestamp() - isar_private.idle_window(p_idle_seconds)
    );
$$;

-- Unknown age counts as too old.
create or replace function isar_private.session_too_old(p_max_seconds integer) returns boolean
    language sql stable set search_path = ''
as $$
    select coalesce(isar_private.signed_in_at() < clock_timestamp() - make_interval(secs => p_max_seconds), true);
$$;

create or replace function isar_private.open_session(p_user uuid, p_session uuid) returns void
    language plpgsql volatile set search_path = ''
as $$
begin
    delete from isar_private.app_lock_sessions where user_id = p_user and last_active_at < clock_timestamp() - interval '1 day';
    insert into isar_private.app_lock_sessions as s (session_id, user_id, unlocked_at, last_active_at, proof_at)
        values (p_session, p_user, clock_timestamp(), clock_timestamp(), null)
        on conflict (session_id) do update
            set unlocked_at = excluded.unlocked_at, last_active_at = excluded.last_active_at, proof_at = null
            where s.user_id = excluded.user_id;
end;
$$;

-- What's wrong with a new PIN, or null if it's fine. The easy ones are what a thief tries first.
create or replace function isar_private.pin_problem(p_pin text) returns text
    language plpgsql immutable set search_path = ''
as $$
begin
    if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then return 'pin_shape'; end if;
    if (select count(distinct d) from regexp_split_to_table(p_pin, '') as digits(d)) < 3        -- 000000, 121212
       or position(p_pin in '012345678901234567890123') > 0                                     -- 123456
       or position(p_pin in '321098765432109876543210') > 0                                     -- 654321
       or p_pin ~ '^(...)\1+$' or p_pin ~ '^(..)\1+$'                                           -- 123123
       or p_pin ~ '^(.)\1(.)\2(.)\3$'                                                           -- 112233
       or p_pin = reverse(p_pin)                                                                -- 123321
       or p_pin in ('102030', '135790', '246810', '147258', '258147', '147852', '159357', '159753', '357159', '741852', '789456', '963852', '147369',
                    '2580', '0852', '1004', '2001', '13579', '97531', '24680', '08642') then    -- down the keypad, common 4 and 5 digit PINs
        return 'pin_easy';
    end if;
    return null;
end;
$$;

-- Checks a PIN and counts the answer. "for update" makes guesses for one person wait in line, so a
-- hundred sent at once are still counted one by one. A wrong PIN is an ANSWER, never an error: an
-- error would undo the count.
create or replace function isar_private.check_pin(p_user uuid, p_pin text) returns text
    language plpgsql volatile set search_path = ''
as $$
declare
    v_lock isar_private.app_lock%rowtype;
begin
    select * into v_lock from isar_private.app_lock where user_id = p_user for update;
    if not found or not v_lock.enabled then return 'not_on'; end if;
    if v_lock.pin_dead or v_lock.pin_hash is null then return 'pin_dead'; end if;
    if coalesce(p_pin, '') ~ '^[0-9]{4,6}$' then
        if extensions.crypt(p_pin, v_lock.pin_hash) = v_lock.pin_hash then
            update isar_private.app_lock set failed_attempts = 0 where user_id = p_user;
            return 'ok';
        end if;
    end if;
    -- 5 in a row, or 50 in all: without the second limit, someone could make 4 guesses each time
    -- you unlock (which sets the first count back to 0), forever.
    update isar_private.app_lock
        set failed_attempts = failed_attempts + 1,
            failed_total = failed_total + 1,
            pin_dead = (failed_attempts + 1 >= 5 or failed_total + 1 >= 50)
        where user_id = p_user;
    return 'wrong_pin';
end;
$$;

-- Uses up the "proved it's you again" note: one change per proof, within 3 minutes, unlocked only.
create or replace function isar_private.take_proof(p_user uuid, p_session uuid) returns boolean
    language plpgsql volatile set search_path = ''
as $$
begin
    update isar_private.app_lock_sessions set proof_at = null
        where session_id = p_session and user_id = p_user and proof_at > clock_timestamp() - interval '3 minutes';
    return found;
end;
$$;

revoke all on all functions in schema isar_private from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. The question every rule asks: may this request see money data?
create or replace function public.app_lock_open() returns boolean
    language plpgsql stable security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_lock isar_private.app_lock%rowtype;
begin
    if v_user is null then return false; end if;
    select * into v_lock from isar_private.app_lock where user_id = v_user;
    if not found or not v_lock.enabled then return true; end if;
    return coalesce(
        isar_private.session_open(v_user, isar_private.jwt_session(), v_lock.idle_seconds)
        and not isar_private.session_too_old(v_lock.max_session_seconds), false);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. What a signed-in person may call. Always about themselves: nobody can name someone else.

-- Everything the app shows about the lock. `device_key` (opens the encrypted copy on the device) is
-- only in the answer while unlocked, or when the lock is off.
create or replace function public.app_lock_state() returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
    v_lock isar_private.app_lock%rowtype;
    v_open boolean;
    v_active timestamptz;
begin
    if v_user is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    select * into v_lock from isar_private.app_lock where user_id = v_user;
    if not found then
        return jsonb_build_object('ok', true, 'enabled', false, 'open', true, 'fresh_password', isar_private.fresh_password());
    end if;
    if not v_lock.enabled then
        return jsonb_build_object('ok', true, 'enabled', false, 'open', true, 'fresh_password', isar_private.fresh_password(), 'device_key', v_lock.device_key);
    end if;
    v_open := public.app_lock_open();
    select last_active_at into v_active from isar_private.app_lock_sessions where session_id = v_session and user_id = v_user;
    return jsonb_build_object(
        'ok', true, 'enabled', true, 'open', v_open,
        'sign_out', isar_private.session_too_old(v_lock.max_session_seconds),
        'pin_dead', v_lock.pin_dead,
        'attempts_left', greatest(5 - v_lock.failed_attempts, 0),
        'fresh_password', isar_private.fresh_password(),
        'password_wait', coalesce(v_lock.password_changed_at > clock_timestamp() - interval '24 hours', false),
        'idle_seconds', v_lock.idle_seconds,
        'max_session_seconds', v_lock.max_session_seconds,
        'passkey_count', (select count(*) from isar_private.app_lock_passkeys where user_id = v_user)
    ) || case when v_open then jsonb_build_object(
        'expires_in_ms', greatest(0, floor(extract(epoch from (v_active + isar_private.idle_window(v_lock.idle_seconds) - clock_timestamp())) * 1000)),
        'sign_out_in_ms', greatest(0, floor(extract(epoch from (isar_private.signed_in_at() + make_interval(secs => v_lock.max_session_seconds) - clock_timestamp())) * 1000)),
        'device_key', v_lock.device_key,
        'passkeys', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'created_at', p.created_at) order by p.created_at)
                              from isar_private.app_lock_passkeys p where p.user_id = v_user), '[]'::jsonb)
    ) else '{}'::jsonb end;
end;
$$;

-- Turn on. Needs the password typed in the last 10 minutes, so a stolen pass can't do it.
create or replace function public.app_lock_setup(p_pin text, p_idle_seconds integer, p_max_session_seconds integer) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
    v_problem text := isar_private.pin_problem(p_pin);
    v_enabled boolean;
begin
    if v_user is null or v_session is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    if not isar_private.fresh_password() then return jsonb_build_object('ok', false, 'code', 'password_needed'); end if;
    if v_problem is not null then return jsonb_build_object('ok', false, 'code', v_problem); end if;
    if p_idle_seconds is null or p_idle_seconds not in (0, 60, 300, 900)
       or p_max_session_seconds is null or p_max_session_seconds not in (43200, 86400, 604800, 2592000) then
        return jsonb_build_object('ok', false, 'code', 'bad_choice');
    end if;
    insert into isar_private.app_lock (user_id) values (v_user) on conflict (user_id) do nothing;
    select enabled into v_enabled from isar_private.app_lock where user_id = v_user for update;
    if v_enabled then return jsonb_build_object('ok', false, 'code', 'already_on'); end if;
    delete from isar_private.app_lock_passkeys where user_id = v_user;
    delete from isar_private.app_lock_challenges where user_id = v_user;
    delete from isar_private.app_lock_sessions where user_id = v_user;          -- every other device is locked from now
    update isar_private.app_lock
        set enabled = true, pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 11)),
            failed_attempts = 0, failed_total = 0, pin_dead = false,
            idle_seconds = p_idle_seconds, max_session_seconds = p_max_session_seconds, updated_at = clock_timestamp()
        where user_id = v_user;
    perform isar_private.open_session(v_user, v_session);
    return public.app_lock_state();
end;
$$;

-- Forgot PIN: a new one, after typing the password in the last 10 minutes. Refused for 24 hours after
-- the password itself was changed: someone holding your phone could reset the password by email and
-- walk straight in. (Face ID and the old PIN keep working during that day.)
create or replace function public.app_lock_reset_pin(p_pin text) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
    v_problem text := isar_private.pin_problem(p_pin);
    v_lock isar_private.app_lock%rowtype;
begin
    if v_user is null or v_session is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    if not isar_private.fresh_password() then return jsonb_build_object('ok', false, 'code', 'password_needed'); end if;
    if v_problem is not null then return jsonb_build_object('ok', false, 'code', v_problem); end if;
    select * into v_lock from isar_private.app_lock where user_id = v_user for update;
    if not found or not v_lock.enabled then return jsonb_build_object('ok', false, 'code', 'not_on'); end if;
    if v_lock.password_changed_at > clock_timestamp() - interval '24 hours' then return jsonb_build_object('ok', false, 'code', 'password_wait'); end if;
    update isar_private.app_lock
        set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 11)),
            failed_attempts = 0, failed_total = 0, pin_dead = false, updated_at = clock_timestamp()
        where user_id = v_user;
    delete from isar_private.app_lock_sessions where user_id = v_user;
    perform isar_private.open_session(v_user, v_session);
    return public.app_lock_state();
end;
$$;

-- Change the PIN and/or the times (null = leave it as it is). Needs a fresh proof.
create or replace function public.app_lock_change(p_pin text default null, p_idle_seconds integer default null, p_max_session_seconds integer default null) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
    v_problem text;
    v_lock isar_private.app_lock%rowtype;
begin
    if v_user is null or v_session is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    if p_pin is not null then
        v_problem := isar_private.pin_problem(p_pin);
        if v_problem is not null then return jsonb_build_object('ok', false, 'code', v_problem); end if;
    end if;
    if (p_idle_seconds is not null and p_idle_seconds not in (0, 60, 300, 900))
       or (p_max_session_seconds is not null and p_max_session_seconds not in (43200, 86400, 604800, 2592000)) then
        return jsonb_build_object('ok', false, 'code', 'bad_choice');
    end if;
    select * into v_lock from isar_private.app_lock where user_id = v_user for update;
    if not found or not v_lock.enabled then return jsonb_build_object('ok', false, 'code', 'not_on'); end if;
    if not public.app_lock_open() then return jsonb_build_object('ok', false, 'code', 'locked'); end if;
    if p_pin is not null and v_lock.pin_dead then return jsonb_build_object('ok', false, 'code', 'pin_dead'); end if;
    if not isar_private.take_proof(v_user, v_session) then return jsonb_build_object('ok', false, 'code', 'proof_needed'); end if;
    update isar_private.app_lock
        set pin_hash = case when p_pin is null then pin_hash else extensions.crypt(p_pin, extensions.gen_salt('bf', 11)) end,
            failed_attempts = case when p_pin is null then failed_attempts else 0 end,
            failed_total = case when p_pin is null then failed_total else 0 end,
            idle_seconds = coalesce(p_idle_seconds, idle_seconds),
            max_session_seconds = coalesce(p_max_session_seconds, max_session_seconds),
            updated_at = clock_timestamp()
        where user_id = v_user;
    if p_pin is not null then
        delete from isar_private.app_lock_sessions where user_id = v_user and session_id <> v_session;
    end if;
    return public.app_lock_state();
end;
$$;

-- Turn off. Needs a fresh proof (PIN or Face ID), so an unlocked phone someone grabbed isn't enough.
-- The row and its device_key stay, so a device that still holds an encrypted copy can open it.
create or replace function public.app_lock_disable() returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
begin
    if v_user is null or v_session is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    perform 1 from isar_private.app_lock where user_id = v_user and enabled for update;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_on'); end if;
    if not public.app_lock_open() then return jsonb_build_object('ok', false, 'code', 'locked'); end if;
    if not isar_private.take_proof(v_user, v_session) then return jsonb_build_object('ok', false, 'code', 'proof_needed'); end if;
    update isar_private.app_lock
        set enabled = false, pin_hash = null, failed_attempts = 0, failed_total = 0, pin_dead = false, updated_at = clock_timestamp()
        where user_id = v_user;
    delete from isar_private.app_lock_passkeys where user_id = v_user;
    delete from isar_private.app_lock_challenges where user_id = v_user;
    delete from isar_private.app_lock_sessions where user_id = v_user;
    return public.app_lock_state();
end;
$$;

-- Lock now (this sign-in), and lock every other sign-in. Locking never needs proof.
create or replace function public.app_lock_lock() returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
begin
    delete from isar_private.app_lock_sessions where session_id = isar_private.jwt_session() and user_id = auth.uid();
    return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.app_lock_lock_others() returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
begin
    delete from isar_private.app_lock_sessions where user_id = auth.uid() and session_id is distinct from isar_private.jwt_session();
    return jsonb_build_object('ok', true);
end;
$$;

-- "Someone is using the app": called after real taps only. It can extend an unlocked sign-in, never
-- reopen a locked one.
create or replace function public.app_lock_touch() returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
begin
    if public.app_lock_open() then
        update isar_private.app_lock_sessions set last_active_at = clock_timestamp()
            where session_id = isar_private.jwt_session() and user_id = auth.uid();
    end if;
    return public.app_lock_state();
end;
$$;

-- A one-time random number for a passkey to sign, and which passkeys may sign it.
--   unlock    any sign-in of a person with the lock on
--   settings  an unlocked one (proves it's you before changing the lock)
--   register  an unlocked one that has just proved it's you (uses the proof up)
create or replace function public.app_lock_challenge(p_purpose text) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
    v_challenge text := translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
begin
    if v_user is null or v_session is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    if p_purpose is null or p_purpose not in ('unlock', 'settings', 'register') then return jsonb_build_object('ok', false, 'code', 'bad_choice'); end if;
    if not exists (select 1 from isar_private.app_lock where user_id = v_user and enabled) then return jsonb_build_object('ok', false, 'code', 'not_on'); end if;
    if p_purpose <> 'unlock' and not public.app_lock_open() then return jsonb_build_object('ok', false, 'code', 'locked'); end if;
    if p_purpose = 'register' then
        if (select count(*) from isar_private.app_lock_passkeys where user_id = v_user) >= 10 then return jsonb_build_object('ok', false, 'code', 'too_many'); end if;
        if not isar_private.take_proof(v_user, v_session) then return jsonb_build_object('ok', false, 'code', 'proof_needed'); end if;
    end if;
    delete from isar_private.app_lock_challenges where user_id = v_user and expires_at < clock_timestamp();
    insert into isar_private.app_lock_challenges as c (session_id, purpose, user_id, challenge, expires_at)
        values (v_session, p_purpose, v_user, v_challenge, clock_timestamp() + interval '5 minutes')
        on conflict (session_id, purpose) do update
            set challenge = excluded.challenge, expires_at = excluded.expires_at
            where c.user_id = excluded.user_id;
    return jsonb_build_object('ok', true, 'challenge', v_challenge, 'user', v_user,
        'credentials', coalesce((select jsonb_agg(p.credential_id) from isar_private.app_lock_passkeys p where p.user_id = v_user), '[]'::jsonb));
end;
$$;

create or replace function public.app_lock_remove_passkey(p_id uuid) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_session uuid := isar_private.jwt_session();
begin
    if v_user is null or v_session is null then return jsonb_build_object('ok', false, 'code', 'sign_in'); end if;
    if not public.app_lock_open() then return jsonb_build_object('ok', false, 'code', 'locked'); end if;
    if not isar_private.take_proof(v_user, v_session) then return jsonb_build_object('ok', false, 'code', 'proof_needed'); end if;
    delete from isar_private.app_lock_passkeys where id = p_id and user_id = v_user;
    return public.app_lock_state();
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. What ONLY Isar's server may call (api/lock.js, with the service-role key). The person and
--    sign-in come from a pass Supabase has just checked, never from what the browser typed.

create or replace function public.app_lock_server_pin(p_user uuid, p_session uuid, p_purpose text, p_pin text) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_result text;
    v_lock isar_private.app_lock%rowtype;
begin
    if p_user is null or p_session is null or p_purpose is null or p_purpose not in ('unlock', 'settings') then
        return jsonb_build_object('ok', false, 'code', 'bad_choice');
    end if;
    v_result := isar_private.check_pin(p_user, p_pin);
    select * into v_lock from isar_private.app_lock where user_id = p_user;
    if v_result = 'ok' then
        if p_purpose = 'unlock' then
            perform isar_private.open_session(p_user, p_session);
        elsif isar_private.session_open(p_user, p_session, v_lock.idle_seconds) then
            update isar_private.app_lock_sessions set proof_at = clock_timestamp(), last_active_at = clock_timestamp()
                where session_id = p_session and user_id = p_user;
        else
            return jsonb_build_object('ok', false, 'code', 'locked');
        end if;
        return jsonb_build_object('ok', true);
    end if;
    if v_lock.pin_dead then v_result := 'pin_dead'; end if;
    return jsonb_build_object('ok', false, 'code', v_result, 'attempts_left', greatest(5 - coalesce(v_lock.failed_attempts, 0), 0));
end;
$$;

-- Takes the one-time number (it's gone after this, whatever happens next) and the passkey's public key.
create or replace function public.app_lock_server_take(p_user uuid, p_session uuid, p_purpose text, p_credential_id text) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_challenge text;
    v_expires timestamptz;
    v_key jsonb;
begin
    delete from isar_private.app_lock_challenges
        where session_id = p_session and user_id = p_user and purpose = p_purpose
        returning challenge, expires_at into v_challenge, v_expires;
    if v_challenge is null or v_expires < clock_timestamp() then return jsonb_build_object('ok', false, 'code', 'challenge'); end if;
    if p_purpose <> 'register' then
        select public_key into v_key from isar_private.app_lock_passkeys where credential_id = p_credential_id and user_id = p_user;
        if v_key is null then return jsonb_build_object('ok', false, 'code', 'passkey'); end if;
    end if;
    return jsonb_build_object('ok', true, 'challenge', v_challenge, 'public_key', v_key);
end;
$$;

-- After api/lock.js has checked the passkey's signature. A passkey that counts its uses must count
-- up; a number that stands still or goes back means a copy.
create or replace function public.app_lock_server_passkey(p_user uuid, p_session uuid, p_purpose text, p_credential_id text, p_sign_count bigint) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_lock isar_private.app_lock%rowtype;
begin
    if p_user is null or p_session is null or p_purpose is null or p_purpose not in ('unlock', 'settings') then
        return jsonb_build_object('ok', false, 'code', 'bad_choice');
    end if;
    select * into v_lock from isar_private.app_lock where user_id = p_user for update;
    if not found or not v_lock.enabled then return jsonb_build_object('ok', false, 'code', 'not_on'); end if;
    update isar_private.app_lock_passkeys set sign_count = p_sign_count, last_used_at = clock_timestamp()
        where credential_id = p_credential_id and user_id = p_user
          and ((p_sign_count = 0 and sign_count = 0) or p_sign_count > sign_count);
    if not found then return jsonb_build_object('ok', false, 'code', 'passkey'); end if;
    if p_purpose = 'unlock' then
        perform isar_private.open_session(p_user, p_session);
    elsif isar_private.session_open(p_user, p_session, v_lock.idle_seconds) then
        update isar_private.app_lock_sessions set proof_at = clock_timestamp(), last_active_at = clock_timestamp()
            where session_id = p_session and user_id = p_user;
    else
        return jsonb_build_object('ok', false, 'code', 'locked');
    end if;
    return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.app_lock_server_add_passkey(p_user uuid, p_session uuid, p_credential_id text, p_public_key jsonb, p_sign_count bigint, p_name text) returns jsonb
    language plpgsql volatile security definer set search_path = ''
as $$
declare
    v_lock isar_private.app_lock%rowtype;
begin
    select * into v_lock from isar_private.app_lock where user_id = p_user for update;
    if not found or not v_lock.enabled then return jsonb_build_object('ok', false, 'code', 'not_on'); end if;
    if not isar_private.session_open(p_user, p_session, v_lock.idle_seconds) then return jsonb_build_object('ok', false, 'code', 'locked'); end if;
    if (select count(*) from isar_private.app_lock_passkeys where user_id = p_user) >= 10 then return jsonb_build_object('ok', false, 'code', 'too_many'); end if;
    insert into isar_private.app_lock_passkeys (user_id, credential_id, public_key, sign_count, name)
        values (p_user, p_credential_id, p_public_key, p_sign_count, p_name)
        on conflict (credential_id) do nothing;
    if not found then return jsonb_build_object('ok', false, 'code', 'passkey'); end if;
    return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Who may call what. Supabase lets everyone call new functions by default: taken away first,
--    then given back one by one.
do $$
declare
    f record;
begin
    for f in select p.oid::regprocedure as signature, p.proname
             from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'app\_lock\_%'
    loop
        execute format('revoke all on function %s from public, anon, authenticated, service_role', f.signature);
        if f.proname like 'app\_lock\_server\_%' then
            execute format('grant execute on function %s to service_role', f.signature);
        else
            execute format('grant execute on function %s to authenticated', f.signature);
        end if;
    end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 7. A password change is noted (for the 24-hour rule above) and locks every sign-in.
create or replace function isar_private.note_password_change() returns trigger
    language plpgsql security definer set search_path = ''
as $$
begin
    update isar_private.app_lock set password_changed_at = clock_timestamp() where user_id = new.id;
    delete from isar_private.app_lock_sessions where user_id = new.id;
    return null;
end;
$$;
revoke all on function isar_private.note_password_change() from public, anon, authenticated, service_role;

drop trigger if exists isar_note_password_change on auth.users;
create trigger isar_note_password_change
    after update on auth.users
    for each row when (old.encrypted_password is distinct from new.encrypted_password)
    execute function isar_private.note_password_change();

-- ---------------------------------------------------------------------------------------------
-- 8. The rule itself, on every table with money data. RESTRICTIVE = on top of the "own rows only"
--    rules (both must say yes), for reading, adding, changing and deleting.
--    A NEW TABLE WITH SOMEONE'S DATA BELONGS IN THIS LIST (supabase/tests/app_lock_security.sql checks).
do $$
declare
    t text;
begin
    foreach t in array array['user_data', 'bank_connections', 'daily_snapshots'] loop
        if to_regclass('public.' || t) is null then
            raise exception 'The table public.% is missing. Run supabase/policies.sql and the December migrations first.', t;
        end if;
        if not (select relrowsecurity from pg_class where oid = to_regclass('public.' || t)) then
            raise exception 'Row Level Security is off on public.%. Turn it on first (supabase/policies.sql).', t;
        end if;
        execute format('drop policy if exists "app lock: unlocked sign-ins only" on public.%I', t);
        execute format('create policy "app lock: unlocked sign-ins only" on public.%I as restrictive for all to authenticated using ((select public.app_lock_open())) with check ((select public.app_lock_open()))', t);
    end loop;
end $$;

commit;

-- Tells Supabase's API about the new functions straight away.
notify pgrst, 'reload schema';
