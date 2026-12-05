# Constible Code: second Isar review (5 Dec 2026)

Re-review after the fintech engineer's fixes (commit `87bdb56` **plus uncommitted work in the tree**, see N6).
Read-only. The evidence is `npm run check`, run by Constible, and spot-checks of the code and the tests that prove it.

## The proof: `npm run check` (all green)

| Step | Result | What it actually proves |
|---|---|---|
| `lint` | ESLint on api/tools/tests: 0 errors. `tools/lint-browser.mjs`: 29 files, 0 errors, 0 warnings | Real: browser files are linted **together** (cross-file `no-undef` and `no-redeclare` work), plus a dead-name check and the `isar/no-data-in-handler` rule |
| `check:api` | 7 endpoints, 0 problems | Real: every endpoint calls `requireUser` unless allow-listed, and none imports a `_provider-*.js` directly (`tools/check-api-auth.mjs:1-22`) |
| `typecheck` | exit 0 | **Almost nothing.** `jsconfig.json:4` has `"checkJs": false`. Only `js/accountstore.js` opts in with `// @ts-check`, and there are 3 JSDoc tags in the whole app |
| `test` | 109 pass, 0 fail | Real: money maths, merges, provider parsing, owner gate, S1, CSP/SRI, handler lint, load order. (The `QuotaExceededError` lines in the output are expected: a test simulates a full device) |

Nothing runs this automatically: there's no CI and no git hook (`.git/hooks` has only samples, and there's no `.github/`).

## Scorecard: before and after

| # | Metric | Before | After | Reason (evidence) |
|---|---|---|---|---|
| M1 | Clear boundaries | 2 | 3 | Helpers moved out of tab files (`js/util.js:6`, `js/accountstore.js:47,66`), and load order is tested (`tests/load.test.mjs`). Still one shared global scope: 577 top-level names, up from about 533 |
| M2 | Consistent patterns | 2 | 3 | One owner gate (`api/_providers.js:49-65`), one `makeAccount`, and the timer hacks in auth/setup/signin are gone. The Supabase URL is still in `api/_server.js:15` and `js/auth.js:14` |
| M3 | Dead and stale code | 2 | 3 | Dead-name check in `tools/lint-browser.mjs` (0 warnings). README still stale (A9) |
| M4 | Linting | 0 | 4 | Real and cross-file, with a custom rule. Not 5: nothing runs it automatically |
| M5 | Type safety | 0 | 1 | `tsc` is wired up, but `checkJs: false` (`jsconfig.json:4`) means 1 of 36 files is checked |
| M6 | Automated tests | 0 | 4 | 109 `node --test` tests over the money paths (history rebuild, merges, providers, totals, rates) |
| M7 | Evidence it works | 1 | 2 | Tests load the real browser code in Node (`tests/helpers/load-browser.mjs`). There's still no run of the real app and no screenshots (V3) |
| M8 | Error handling | 3 | 4 | V2/V4/V5 fixed; skipped and refused reads go on the bank problems list (`js/bankconnect.js:552-568`). One silent gap left (N3) |
| M9 | Security | 3 | 4 | Central owner gate, a session check, a Host allowlist (`api/_server.js:104-119`), its own state secret, SRI (`index.html:667`), CSP, and the handler lint. Caveats: S1 is only narrowed, the CSP allows `'unsafe-inline'`, and the RLS SQL hasn't been checked against the live database |
| M10 | Money correctness | 2 | 4 | F1, F3, F4, F5, F7, F8, F9 and F10 are fixed, each with a test. Still open: the F6 race between two open devices, and deleted accounts coming back (N2) |
| M11 | Accessibility | 1 | 3 | `role=button` + `tabindex` + an Enter/Space handler (`js/ui.js:232-243`), dialog roles, focus trap, `aria-live` toast (`index.html:658`), reduced motion. No automatic a11y check |
| M12 | Performance | 3 | 4 | The globe caches holdings instead of rebuilding them every frame, old rates are pruned, and the bank list is cached for 6h (`api/banks.js`). Saved transactions still grow without limit |
| M13 | Rules and correction loop | 1 | 3 | Fixes became checks (handler lint, API auth check, country and CSP tests). But the README is wrong and nothing forces the checks to run |

## First-review findings: 28 fixed, 8 partly, 2 not fixed (of 38)

(The first report has no F2. In the first report V7 to V10 are one group; here they're split as V7 keyboard/buttons, V8 toast and dialog roles, V9 contrast and reduced motion, V10 globe performance. The unnumbered "M-tests" item is **fixed**.)

**Security**
- S1 **PARTLY**: uids are now checked against the row's Enable Banking session (`api/_provider-enablebanking.js:170-179`), tested in `tests/api-enablebanking.test.mjs:29-70`. But `session_id` is in the same row the user can write (`supabase/policies.sql:53-55`), so pasting someone's `session_id` together with a uid still works. It now needs two secret values instead of one.
- S2 **PARTLY**: `supabase/policies.sql` is committed, but its own header says it was never compared with the live project (lines 3-14).
- S3 **PARTLY**: CSP and SRI are in place (`isar.v1/vercel.json:10`, `index.html:667`, `tests/csp.test.mjs`). But `script-src 'unsafe-inline'` means the CSP won't stop an injected inline script.
- S4 **FIXED**: `data-id` + `this.dataset.id` everywhere, enforced by `isar/no-data-in-handler` (`tools/lint-browser.mjs`), with tests in `tests/lint-handlers.test.mjs`.
- S5 **PARTLY**: a 6h cache per country (`api/banks.js`). The rate limit is left to a manual step in the Vercel firewall.
- S6 **FIXED**: the in-app text names all three providers (`js/support.js:41-42`). The `privacy.html` update is **uncommitted**.
- S7 **FIXED**: `publicMessage` only shows errors marked `expose` (`api/_server.js:77-80`).
- S8 **FIXED**: only the owner sees which keys are set (`api/status.js:10,47`).
- S9 **FIXED**: the return address is built from an allowlisted Host only (`api/_server.js:104-119`).
- S10 **FIXED**: there's now an `ISAR_STATE_SECRET`. Without it, the server falls back to a derived key and logs a warning (`api/_server.js:174-186`).

**Money**
- F1 **FIXED**: reads start from the last complete read minus 10 days (`js/bankconnect.js:341-347`). Residual risk: N3.
- F3 **FIXED**: cut-short lists are flagged and never delete saved transactions or rebuild history (tests "F3: ...").
- F4 **FIXED**: the `anchorDay` total is fixed when the balance is read (`js/bankconnect.js:449-456`), with 2 tests.
- F5 **FIXED**: snapshots record which ECB day their rates came from and are repriced (tests "F5: ...").
- F6 **PARTLY**: the start-up merge no longer throws changes away (`js/cloud.js:200-213,235-266`). But uploads after start-up are blind upserts (`js/cloud.js:80-82`), see top issue 2.
- F7 **FIXED**: a negative cash line lowers the account's value (`tests/holdings-owed.test.mjs`, staged). The "share of account" fix is uncommitted.
- F8 **FIXED**: old pending entries the bank doesn't send again are dropped (`js/bankconnect.js:357-366`), with 2 tests.
- F9 **FIXED**: the app sends its own local `to` date (`js/bankconnect.js:379`, `api/bank-transactions.js:33`).
- F10 **FIXED**: no direction marker means the entry is skipped and reported, never guessed (`api/_provider-enablebanking.js:206-226`).

**Architecture**
- A1 **FIXED**: one `guard()` wraps every function of an owner-only adapter (`api/_providers.js:49-65`), and `check:api` blocks direct imports, with tests in `tests/api-owner-gate.test.mjs`.
- A2 **FIXED**: `package.json`, ESLint, `jsconfig.json` and `npm run check` (but see M5).
- A3 **FIXED**: `ACCOUNT_FIELDS` and `makeAccount` live in `js/accountstore.js:47,66`, with tests "A3: ...".
- A4 **FIXED**: the fake "Setting up..." flow and its 2.2s delay are gone from `js/connect.js`.
- A5 **FIXED**: `escapeHTML` is in `js/util.js:6` and `saveData` in `js/storage.js:47`.
- A6 **PARTLY**: `initStorage()` and the load-order test are in. Globals grew (577).
- A7 **FIXED**: there's no `setTimeout` left in `auth.js`, `setup.js` or `signin.js`.
- A8 **PARTLY**: the two country lists are kept equal by `tests/country-lists.test.mjs`. The Supabase URL is still in 2 places with no test.
- A9 **NOT FIXED**: `isar.v1/README.md:19` still calls auth "MOCK", and the README still says "Connect tab" (lines 31, 53).

**Verification**
- V1 **PARTLY**: one warning per visit and old rates pruned (tests "V1: ..."). Saved transactions are never trimmed.
- V2 **FIXED**: being offline and being refused show different messages (`js/cloud.js:106-118`).
- V3 **NOT FIXED**: no Playwright script and no screenshots.
- V4 **FIXED**: a 503 no longer says "Sign in" (`js/bankconnect.js:102`). The wording change is uncommitted.
- V5 **FIXED**: a 15s `AbortSignal.timeout` (`api/_provider-enablebanking.js:74`), with a test.
- V6 **FIXED**: a queued notice waits for the open pop-up. Its test, `tests/ui-modal.test.mjs`, is **untracked**.
- V7 **FIXED**: there's no clickable `<div>` left without a role, and keyboard access is handled in `js/ui.js:232-243`.
- V8 **FIXED**: `aria-live` toast (`index.html:658`) and dialog/alertdialog roles (`index.html:507,533`).
- V9 **FIXED**: reduced motion in the CSS and globe. The contrast change from `#71717A` to `#8A8A93` in `js/rates.js` is uncommitted.
- V10 **FIXED**: the globe works out holdings once per draw of the tab, not every frame.

## Top 5 remaining issues (ranked by the Constible rule)

1. **(High, auth) S1 residual: the connection row is still user-writable, including `session_id`.** Scenario: someone who learns another person's `session_id` and an account uid writes both into their own row, and `bank-transactions` reads that account with Isar's app key. Fix: when `bank-complete` saves a connection, have the server sign `user_id + provider + session_id + uids` with `ISAR_STATE_SECRET`, and check that signature before every provider call (or let only the server write the row). Add a test with a pasted session.
2. **(High, money) F6 residual: two devices open at the same time overwrite each other.** `uploadToCloud` upserts with no version check (`js/cloud.js:80-82`), and the comparison only runs at start-up (`js/cloud.js:180-213`). Scenario: the laptop uploads a change. The phone, already open, then uploads its own copy without it. On the laptop's next start, nothing has changed locally, so it takes the online copy as it is (`js/cloud.js:208`) and its change is gone with no warning. Fix: upload only if `updated_at` still equals `cloudMeta.version`. Otherwise run the compare-and-merge again. Add a test.
3. **(Medium-High, auth) S2: check `supabase/policies.sql` against the live Supabase project.** S1's protection and every user's privacy depend on these rules, and nobody has compared the file with the real project. This is a manual step for the user.
4. **(Medium, money) N2: accounts deleted on one device come back after a merge.** The comment at `js/cloud.js:232-233` admits it. Scenario: you delete a duplicate or closed account on your phone. The laptop still has it, the merge puts it back, and net worth counts it again. Fix: keep a list of deleted ids with dates, and have the merge respect it. Add a test.
5. **(Medium, deterministic checks) Make the green check actually prove something, and make it run.** Turn on `checkJs` file by file (or `// @ts-check` on the money files: `bankconnect.js`, `history*.js`, `cloud.js`, `rates.js`), so `typecheck` isn't a no-op. Add a pre-commit hook or CI that runs `npm run check`.

After those: V3 (a Playwright screenshot script), N3, removing `'unsafe-inline'` (move the inline `onclick`s to one delegated listener), A9 README, trimming old saved transactions (V1).

## New problems the fixes introduced or exposed

- **N1, false confidence (M5).** `npm run check` says "typecheck" and passes, but with `checkJs: false` it checks 1 file. Rename the step or make it real (top issue 5).
- **N2 (Medium, money).** The F6 merge brings deleted accounts back (`js/cloud.js:232-233,265`). This is new behaviour from the fix (top issue 4).
- **N3 (Low-Medium, money).** After roughly 80+ days away, if the bank refuses the long range, the sync falls back to 89 days (`js/bankconnect.js:376-378`) and still sets `txCompleteAt` (`:392`). The days in between are never fetched and nobody is told. Fix: if the fallback range starts after the planned `start`, add a problem to the bank problems list.
- **N4 (Low, security).** `isar/no-data-in-handler` only catches *quoted* pasted values. Unquoted ones pass (`js/accounttypes.js:125`, `js/bankconnect.js:189`). Both are a boolean or a number today, so they're safe, but a string pasted the same way wouldn't be flagged. Removing `'unsafe-inline'` would close this whole class.
- **N5 (Low, regression from A1).** The owner gate finds the caller from whichever argument has a `user` key (`api/_providers.js:35-38`). `bank-sync.js:113` calls `provider.logoFor(connection)` with no user. BankSync and SnapTrade both export `logoFor` (`_provider-banksync.js:348`, `_provider-snaptrade.js:313`), so the gate throws **even for the owner**, and `bank-sync.js:113` swallows the error. Result: the owner's Australian bank and broker connections lose their server logo, with no message. Fix: pass `{ user }` there, or let the gate skip functions marked safe for anyone. Add a test.
- **N6 (Process).** Some fixes aren't in git yet: `privacy.html` (S6), the 503 wording (V4), the contrast change (V9), the share-of-account fix, the skipped-entries problem list, and `tests/ui-modal.test.mjs` (untracked, the V6 proof). `bankconnect.js` and `tests/bank-transactions-client.test.mjs` have both staged and unstaged changes. A clean checkout would lose this proof. These need committing (the user's decision).
