# Security review: daily server job and `daily_snapshots` (13 Dec 2026)

Reviewer: constible-security (read-only). Scope: the uncommitted change that adds the once-a-day server job
(`isar.v1/api/cron-daily.js`, `isar.v1/api/_service-role.js`, `requireCron` in `isar.v1/api/_server.js`,
the `daily_snapshots` migration and its SQL proof script, the browser loading and export code, privacy
texts, `tools/check-api-auth.mjs` and the new tests).

The requirement was: "make sure daily_snapshot is cyber secure so no one can access."

## Verdict

**Yes for who can read and write the data, as written. Not yet proved on the live database, and there is one
availability gap.**

- Nobody signed out can read or write `daily_snapshots`. A signed-in person can read only their own rows and
  cannot add, change or delete any row. Only the server writes, with the service-role key, which never
  reaches the browser.
- This is proved only on paper. The SQL proof script has to be run by hand in the Supabase dashboard, and
  nothing records that it was run against the live project.
- Any person who signs up can write unlimited rows into their own `bank_connections`, and the job reads all
  of them with no limit. One person can therefore stall or crash the daily run for everyone. Nobody's data
  leaks, but the job stops working.

`npm run check` passes: 198 of 198 tests.

## Scorecard

| Metric | Area | Score (0-5) | Reason |
|---|---|---|---|
| M9 | Security | 4 | RLS is enabled and forced, the only policy is "read own rows", the cron secret check is constant-time and fails closed, the service-role key stays on the server, and the job logs counts only. Caveats: the job has no limits on rows that people write themselves, duplicate runs are not locked out, two provider log lines are still noisy, and the SQL proof has small gaps and was run by hand |

## What was checked and holds

- **RLS (Row Level Security, the database rule that limits each person to their own rows).**
  `supabase/migrations/20261213000000_daily_snapshots.sql:50-51` turns it on and forces it. Lines 55-58
  revoke every privilege from `public`, `anon` and `authenticated`, then grant back only `select` to
  `authenticated`. Lines 65-66 hold the one policy: `for select to authenticated using ((select auth.uid()) = user_id)`.
  No insert, update or delete policy exists.
- **Supabase's default grants** to new tables are revoked explicitly after the table is created. The repo has
  no views, no `security definer` functions and no realtime publication for this table.
- **SQL proof script** (`supabase/tests/daily_snapshots_security.sql`). It switches role with
  `set local role` and sets `request.jwt.claims`, so `auth.uid()` returns the test person's id. Each "FAIL"
  is raised with the default error code, which the `insufficient_privilege` handlers do not catch, so a
  broken rule stops the script. Person A must see exactly 1 row (line 65), so a policy like `using (true)`
  fails the check. The anon read (line 107) must raise an error, so "allowed but returns 0 rows" also fails.
  Everything is rolled back at the end.
- **Service-role key.** Only `_service-role.js:20` and `delete-account.js:44` read it. Errors carry only the
  HTTP status and a cleaned short code (`_service-role.js:54-55`). It is never logged. The browser files
  name no secret, and `tools/check-api-auth.mjs:36` plus a test enforce this. Files starting with `_` are not
  deployed as endpoints by Vercel.
- **Cron gate** (`_server.js:84-100`, function at 86). The secret must be at least 32 characters or nothing runs (it fails
  closed with 503). Both sides are SHA-256 hashed, then compared with `timingSafeEqual`, so the comparison
  takes the same time whatever is sent. A wrong or missing header gets 401 with a fixed body. Any HTTP method
  is accepted, but only with the secret, so this does not matter.
- **No cross-user mixing.** Each person gets fresh `read`, `user` and `request` objects
  (`cron-daily.js:133-135`). The Enable Banking session cache is keyed by that request object
  (`_provider-enablebanking.js:168-174`), so it is never shared between people. Rows are grouped by the
  `user_id` stored in the database, which RLS forces to equal the writer's own id
  (`supabase/policies.sql:56-61`). The owner-only gate checks that same database id, so nobody can pretend
  to be the owner. A test checks the row written for A holds only A's data.
- **Response and logs** hold counts only (`cron-daily.js:55-56`, `reasonOf` at 224-227), and a test checks
  that no ids, balances or secrets appear.
- **Data minimisation.** The stored row holds balances keyed by `<provider>-<provider account id>`, totals per
  currency and three counts: no names, IBANs or tokens.
- **Delete account.** `on delete cascade` from `auth.users` removes the rows. If the job writes during a
  deletion, the foreign key refuses the write, so no orphaned row can be left behind.
- **Export.** `dataprivacy.js` reads through the person's own sign-in, so RLS returns only their rows.
- **Committed secrets.** None were found in tracked or new files (no `sb_secret_...` and no JWT-looking
  strings).

## Findings, worst first

### 1. Medium: one person can stall or crash the daily job for everyone

- **Where:** `supabase/policies.sql:56-61` lets any signed-in person insert and update their own
  `bank_connections`, with no limit on how many rows or how big `accounts` can be. `isar.v1/api/cron-daily.js:113-121`
  reads every row of every person into memory. Line 136 starts all of one person's connections at the same
  time (`Promise.all`). Lines 143-144 have no cap on connections or accounts. Sign-up is open
  (`js/auth.js:110`).
- **Failure scenario:** someone signs up and uses the public Supabase key plus their own sign-in to insert
  5,000 `bank_connections` rows. Each row has a made-up `session_id` and thousands of fake accounts. At
  12:00 the job loads all of that and fires 5,000 Enable Banking session lookups at once with Isar's app key.
  This uses up Isar's Enable Banking rate limit and the 25-second window, and can exceed the function's
  memory. On days this person is sorted early, real users get no daily point. Each fake account also writes
  log lines at `_provider-enablebanking.js:191`, so the logs flood with text the attacker chose.
- **Fix:**
  1. In the job, cap the work per person, for example at most 20 connections and 50 accounts each, and skip
     the rest with a count.
  2. Read connections one person at a time, or select only the columns needed, so memory use is bounded.
  3. Add database CHECK constraints on `bank_connections.accounts` (size), and consider limiting how many
     rows a person can have.

### 2. Low-medium: duplicate runs can double-read banks (PSD2 limit of about 4 background reads a day)

- **Where:** `cron-daily.js:62` reads the "already done today" list once, at the start, with no lock. That
  query is also not paged. Supabase's API returns at most 1,000 rows by default, so with more than 1,000
  people done, the list is cut short.
- **Failure scenario:** Vercel says a cron event can occasionally be delivered more than once. Two runs
  start together, both see an empty "done" list, and both read every bank, which uses 2 of the 4 background
  reads. People whose reads failed or ran out of time are read again on every extra trigger.
- **Fix:** claim the day before reading. For example, insert a `cron_runs(day)` row and stop if it already
  exists, or take a Postgres advisory lock. Also page the "done" query.

### 3. Low: two provider log lines are now reached by the job

- **Where:** `_provider-enablebanking.js:191` logs `{ connection: connection.id, uid: account.uid }`.
  `_provider-snaptrade.js:278` logs the whole error object `e`, which can include SnapTrade's reply text and
  account details (owner only).
- **Failure scenario:** anyone who can read the Vercel logs sees bank account ids, and possibly broker
  reply text, every day without anyone opening the app. The job's own rule says "no account ids" in the logs.
- **Fix:** log only the kind of failure, the way `reasonOf` does in `cron-daily.js:224-227`.

### 4. Low: the SQL proof has gaps and nothing records that it was run

- **Where:** `supabase/tests/daily_snapshots_security.sql:34-46`.
- **Problems:**
  - `has_table_privilege` misses column-level grants (for example `grant update (totals) ... to authenticated`).
  - The script does not check for views or `security definer` functions that read the table. A view owned
    by `postgres` would get round RLS.
  - It does not check the `supabase_realtime` publication.
  - It is run by hand, and nothing shows it passed on the live project.
- **Fix:**
  1. Add `has_any_column_privilege` checks.
  2. Fail if `pg_depend` or `pg_views` shows a view on `daily_snapshots`.
  3. Check `pg_publication_tables`.
  4. Record the date it passed, for example in the vault note.

### 5. Low: the guard tool does not scan helper files for the master-key import

- **Where:** `tools/check-api-auth.mjs:69` checks only files that do not start with `_`.
- **Failure scenario:** a future `_helpers.js` imports `_service-role.js`, and a normal endpoint imports
  `_helpers.js`. The master key is now reachable from a request any person can make, and `npm run check`
  still passes.
- **Fix:** run the `_service-role` import check over `_*.js` files too, and allow only `cron-*.js`.

### Notes (no action needed now)

- People cannot delete their own `daily_snapshots` rows. Disconnecting a bank keeps its history for up to
  730 days, and only "Delete my account" removes it. The privacy text says so (`js/support.js`).
- An older, unchanged risk remains: someone who somehow knew another person's Enable Banking `session_id`
  could copy it into their own row. The job would then save that person's balances under the copier's id.
  The live endpoints have the same exposure, so it is not new here.
