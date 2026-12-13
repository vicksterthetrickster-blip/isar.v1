-- supabase/migrations/20261213000100_daily_job_limits.sql
-- Two safety additions for the once-a-day job (api/cron-daily.js), from the security review of
-- 13 Dec (.claude/constible/reports/2026-12-13-daily-snapshots-security.md, findings 1 and 2).
--
-- HOW TO RUN (by hand, Supabase dashboard -> SQL editor), AFTER 20261213000000_daily_snapshots.sql.
-- Safe to run more than once. Then run supabase/tests/daily_snapshots_security.sql again.
--
-- Why a NEW file instead of editing supabase/policies.sql: policies.sql may already have been run
-- on the live project and is the record of the rules people use every day. These are new rules on
-- top, and keeping them separate means they can be read, run and (if needed) undone on their own.
-- The existing "add own rows" policy on bank_connections stays: the app needs it to save a new
-- bank connection (api/bank-complete.js). What's added only limits HOW MUCH one person can add.

-- ---------------------------------------------------------------------------------------------
-- 1. cron_runs: one row per job per day. The job inserts its row BEFORE reading any bank; the
--    primary key refuses a second row for the same day, so a duplicate delivery of the same cron
--    stops at once and banks are never read twice (PSD2 allows only ~4 background reads a day).
--    Server only: RLS enabled and forced, NO policy at all, every privilege revoked from the app's
--    roles. Holds counts only (`summary`), never anyone's data.
--    To let the job run a day again by hand: delete that day's row here first.
create table if not exists public.cron_runs (
    job          text not null,
    day          date not null,
    claimed_at   timestamptz not null default now(),
    finished_at  timestamptz,
    summary      jsonb,
    primary key (job, day)
);

alter table public.cron_runs enable row level security;
alter table public.cron_runs force row level security;
revoke all on table public.cron_runs from public;
revoke all on table public.cron_runs from anon;
revoke all on table public.cron_runs from authenticated;
grant select, insert, update, delete on table public.cron_runs to service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Limits on bank_connections, which people write themselves. Without them one person could
--    add thousands of rows, each with thousands of made-up accounts, and the daily job (which
--    reads every connection with Isar's bank keys) would stall for everyone. The job has its own
--    per-person caps too; these stop the rows being written at all.

-- 2a. Size of one row. NOT VALID: applies to every new or changed row from now on, without
--     rejecting rows already saved. Once you've checked nothing old breaks it, you can run
--     "alter table public.bank_connections validate constraint ...;" for each.
--     100 accounts and 256 KB per connection are far above any real bank.
do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'bank_connections_accounts_limit') then
        alter table public.bank_connections add constraint bank_connections_accounts_limit check (
            case when jsonb_typeof(accounts) = 'array'
                 then jsonb_array_length(accounts) <= 100 and octet_length(accounts::text) <= 262144
                 else false end
        ) not valid;
    end if;
    if not exists (select 1 from pg_constraint where conname = 'bank_connections_text_limits') then
        alter table public.bank_connections add constraint bank_connections_text_limits check (
            coalesce(length(session_id), 0) <= 500 and coalesce(length(bank_name), 0) <= 200
            and coalesce(length(bank_country), 0) <= 10 and coalesce(length(provider), 0) <= 40
        ) not valid;
    end if;
end $$;

-- 2b. At most 50 connections per person (the job reads at most 50 per person too: ROWS_PER_PERSON).
--     Reconnecting a bank updates its row instead of adding one (api/bank-complete.js), so a real
--     person stays far below this. The lock makes two inserts at the same moment wait for each
--     other, so they can't both slip under the limit.
create or replace function public.bank_connections_row_limit() returns trigger
    language plpgsql
    security invoker
    set search_path = ''
as $$
begin
    perform pg_advisory_xact_lock(hashtextextended('bank_connections:' || new.user_id::text, 0));
    if (select count(*) from public.bank_connections where user_id = new.user_id) >= 50 then
        raise exception 'Too many bank connections for one person (the limit is 50).' using errcode = 'check_violation';
    end if;
    return new;
end;
$$;
revoke all on function public.bank_connections_row_limit() from public, anon, authenticated;

drop trigger if exists bank_connections_row_limit on public.bank_connections;
create trigger bank_connections_row_limit
    before insert on public.bank_connections
    for each row execute function public.bank_connections_row_limit();
