-- supabase/policies.sql: Isar's database privacy rules (Row Level Security), kept in the repo.
--
-- !! COMPARE THIS WITH THE LIVE SUPABASE DASHBOARD BEFORE RUNNING IT !!
-- This file was written from how the code uses the database. Nobody writing it could see
-- the live project, so the real tables and policies may differ (names, column types, extra
-- policies added by hand). Steps:
--   1. Supabase dashboard -> Authentication -> Policies: check that both tables below say
--      "RLS enabled" and compare their policies with the ones here.
--   2. Table editor: compare the columns with the CREATE TABLE notes below.
--   3. Only then run this in the SQL editor. It is safe to run more than once: it creates
--      nothing that already exists, and it replaces only the policies it names.
--   4. Look for OTHER policies on these tables that this file doesn't name (for example an
--      old "Enable read access for all users"). A single permissive policy lets everyone in,
--      whatever the others say, so remove any you don't recognise.
--
-- The rule for both tables: a signed-in person can only see and change rows where
-- user_id is their own id (auth.uid()). Nobody (not even Isar's server) has a master key:
-- the server talks to the database with the person's own sign-in pass (api/_server.js), so
-- these rules are what keep one person's bank connections and money data from another.
-- (Two server-only exceptions use the service-role key, kept in Vercel only: deleting a sign-in in
-- api/delete-account.js, and the once-a-day job api/cron-daily.js, which reads bank_connections
-- and writes the separate daily_snapshots table. That table's rules are in
-- supabase/migrations/20261213000000_daily_snapshots.sql: read own rows only, server-only writes.)
-- Limits on how many bank_connections rows one person can add, and how big each can be, are in
-- supabase/migrations/20261213000100_daily_job_limits.sql (added on top; the policies here are unchanged).
-- The app lock (PIN, Face ID) adds ONE more rule to each table, "app lock: unlocked sign-ins only", in
-- supabase/migrations/20270102000000_app_lock.sql. It's restrictive: it can only keep a locked
-- sign-in out, never let anyone in. Don't remove it; re-running this file leaves it alone.
--
-- Who uses what:
--   bank_connections  api/bank-complete.js  insert, read (id, provider, session_id, bank_name), update
--                     api/bank-sync.js      read (*), update (accounts)
--                     api/bank-transactions.js, api/bank-raw.js   read (*)
--                     api/cron-daily.js     read (id, user_id, provider, session_id, accounts, valid_until)
--                                           of EVERY row, with the service-role key, once a day
--   user_data         js/cloud.js           upsert (insert or update) and read of the person's one row
--                     js/connect.js         delete of the person's row ("delete my data")

-- ---------------------------------------------------------------------------------------
-- bank_connections: one row per connected bank (or broker), per person.
-- The shape the code expects (only created if the table doesn't exist yet):
create table if not exists public.bank_connections (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references auth.users (id) on delete cascade default auth.uid(),
    provider      text,                      -- 'enablebanking' | 'banksync' | 'snaptrade' (null = enablebanking, older rows)
    bank_name     text,
    bank_country  text,
    session_id    text,                      -- the provider's session / bank / connection id
    accounts      jsonb not null default '[]'::jsonb,
    valid_until   timestamptz,
    created_at    timestamptz not null default now()
);

alter table public.bank_connections enable row level security;

drop policy if exists "bank_connections: read own rows" on public.bank_connections;
create policy "bank_connections: read own rows" on public.bank_connections
    for select to authenticated using (auth.uid() = user_id);

drop policy if exists "bank_connections: add own rows" on public.bank_connections;
create policy "bank_connections: add own rows" on public.bank_connections
    for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "bank_connections: change own rows" on public.bank_connections;
create policy "bank_connections: change own rows" on public.bank_connections
    for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Not used by the code yet; lets a person remove their own connections (needed for
-- "delete my account / data").
drop policy if exists "bank_connections: delete own rows" on public.bank_connections;
create policy "bank_connections: delete own rows" on public.bank_connections
    for delete to authenticated using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------------------
-- user_data: the person's whole saved app data (one row each), synced by js/cloud.js.
-- upsert needs user_id to be unique, so it's the primary key.
create table if not exists public.user_data (
    user_id     uuid primary key references auth.users (id) on delete cascade default auth.uid(),
    data        jsonb not null,
    updated_at  timestamptz not null default now()
);

alter table public.user_data enable row level security;

drop policy if exists "user_data: read own row" on public.user_data;
create policy "user_data: read own row" on public.user_data
    for select to authenticated using (auth.uid() = user_id);

drop policy if exists "user_data: add own row" on public.user_data;
create policy "user_data: add own row" on public.user_data
    for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "user_data: change own row" on public.user_data;
create policy "user_data: change own row" on public.user_data
    for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "user_data: delete own row" on public.user_data;
create policy "user_data: delete own row" on public.user_data
    for delete to authenticated using (auth.uid() = user_id);

-- Signed-out visitors (the "anon" role) get nothing from either table: with RLS on and no
-- policy for anon, every read and write is refused.
