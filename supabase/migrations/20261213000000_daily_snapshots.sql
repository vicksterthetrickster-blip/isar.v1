-- supabase/migrations/20261213000000_daily_snapshots.sql
-- The daily_snapshots table: one row per person per day, written once a day by Isar's server
-- (api/cron-daily.js) so the net-worth graph gets a point for every day, even when the app
-- stays closed. The app reads its own rows and merges them by date with the snapshots it takes
-- itself (js/cloud.js loadServerSnapshots, js/snapshots.js mergeServerSnapshots).
--
-- HOW TO RUN (by hand, in the Supabase dashboard -> SQL editor). Safe to run more than once.
-- Then run supabase/tests/daily_snapshots_security.sql to prove the rules below hold.
--
-- What is stored (the minimum the graph needs):
--   balances          { "<app account id>": balance in the account's own currency }, where the
--                     app account id is "<provider>-<the provider's id for the account>", the same
--                     id the app already uses (js/bankconnect.js). No account names, no account
--                     numbers, no IBANs, no bank tokens or session ids.
--   totals            { "EUR": 123.45, "AUD": 678.9 }: that day's balances added up per currency
--                     (no exchange rates are applied on the server, so currencies are never mixed)
--   accounts_read     how many account balances were read that day
--   accounts_failed   how many couldn't be read (the bank didn't answer, etc.)
--   needs_reapproval  how many bank connections need approving again (consent ended)
--
-- WHO CAN DO WHAT (the security rules):
--   - Row Level Security is ENABLED and FORCED (forced = it applies to the table's owner too).
--   - A signed-in person (role "authenticated") can only READ, and only their own rows.
--   - Nobody using the app can add, change or delete rows: there is no insert, update or delete
--     policy, and those privileges are revoked. Only Isar's server writes, with the
--     service-role key (role "service_role", which Supabase lets past RLS). That key lives only
--     in Vercel's environment variables, never in the app.
--   - Signed-out visitors (role "anon") get nothing at all: every privilege is revoked.
--   - Deleting a person's sign-in (auth.users) deletes all their rows (on delete cascade).

create table if not exists public.daily_snapshots (
    user_id           uuid not null references auth.users (id) on delete cascade,
    day               date not null,
    balances          jsonb not null default '{}'::jsonb,
    totals            jsonb not null default '{}'::jsonb,
    accounts_read     integer not null default 0,
    accounts_failed   integer not null default 0,
    needs_reapproval  integer not null default 0,
    created_at        timestamptz not null default now(),
    -- One row per person per day: the server's upsert (insert, or update that day's row) uses it.
    primary key (user_id, day),
    constraint daily_snapshots_balances_object check (jsonb_typeof(balances) = 'object'),
    constraint daily_snapshots_totals_object check (jsonb_typeof(totals) = 'object'),
    -- A guard against a runaway row: a person with hundreds of accounts is still far below this.
    constraint daily_snapshots_balances_size check (octet_length(balances::text) < 100000),
    constraint daily_snapshots_counts check (accounts_read >= 0 and accounts_failed >= 0 and needs_reapproval >= 0)
);

-- Row Level Security: on, and forced.
alter table public.daily_snapshots enable row level security;
alter table public.daily_snapshots force row level security;

-- Privileges: start from nothing, then give back only what's needed.
-- (Supabase grants new tables to anon and authenticated by default; this takes that away.)
revoke all on table public.daily_snapshots from public;
revoke all on table public.daily_snapshots from anon;
revoke all on table public.daily_snapshots from authenticated;
grant select on table public.daily_snapshots to authenticated;
grant select, insert, update, delete on table public.daily_snapshots to service_role;

-- The ONLY policy: a signed-in person reads their own rows.
-- Remove any other policy on this table you didn't add on purpose: one permissive policy lets
-- everyone in, whatever the others say.
drop policy if exists "daily_snapshots: read own rows" on public.daily_snapshots;
create policy "daily_snapshots: read own rows" on public.daily_snapshots
    for select to authenticated using ((select auth.uid()) = user_id);
