# Isar

A personal finance app: one global net worth across banks, investments and currencies.
Read-only: it never holds or moves money.

## Running it

Open this folder in VS Code and start **Live Server** on `index.html`
(or open `index.html` directly in a browser). Bank connections need the server (`api/`),
which runs on Vercel.

## Checking it

From the **repo root** (one folder up, outside this deployed folder):

```
npm install      # once
npm run check    # linter, server sign-in check, type check, tests
```

Run it before every commit. The tools live outside this folder so Vercel never deploys them.

## Where things live

| File | What it does |
|---|---|
| `index.html` | Page structure only: screens, tabs, buttons |
| `css/styles.css` | All styling |
| `js/historynetworth.js` | Made-up net-worth history for the demo |
| `js/data.js` | Fixed data: bank list, user, sample accounts, supported currencies (`CURRENCIES`) |
| `js/util.js` | Small shared helpers: `escapeHTML`, `prefersReducedMotion`, `whenAnimationEnds` |
| `js/auth.js` | Real sign up / sign in / sign out with Supabase. The only file that knows how accounts are checked |
| `js/storage.js` | Saving/loading on the device, per person (start-up work in `initStorage()`) |
| `js/accountstore.js` | One way to make and save an account: `makeAccount()`, `ACCOUNT_FIELDS`, `saveLinkedAccounts()` |
| `js/cloud.js` | Uploads saved data to your account; combines two devices' changes (`mergeSavedData()`) |
| `js/state.js` | What the app is currently showing (selected currency, timeframe, open screens) |
| `js/history.js` | Turns history records into graph data |
| `js/snapshots.js` | One net-worth snapshot per day; fixes offline snapshots' rates later |
| `js/graph.js` | Draws the line graphs |
| `js/rates.js` | Currency conversion, live and past exchange rates, net worth card |
| `js/accounts.js` | Home tab account list, bank screen and account screen |
| `js/accounttypes.js` | The four groups (Cash, Investments, Assets, Debts) and adding by hand |
| `js/holdings.js` | What's inside investment accounts, live crypto prices |
| `js/globedata.js` | Where the land is on the globe (made once from Natural Earth map data) |
| `js/globe.js` | Globe tab: spinning dotted Earth, money by currency, "what if a currency moves" |
| `js/connect.js` | Add tab: bank search, suggested banks, add by hand |
| `js/bankconnect.js` | Real read-only bank connections, sync, transactions, past balances from transactions |
| `js/profile.js` | Account screen, settings, sign out |
| `js/performance.js` | Performance screen |
| `js/transactions.js` | Money in and out of an account. `getAccountTransactions` decides where they come from |
| `js/insights.js` | Insights tab: the Leak Finder and regular payments |
| `js/support.js` | Help, Privacy & terms and About pages (must stay true to what the app does) |
| `js/logos.js` | Bank icons: real logo (logo.dev or the provider's) in off-white on the bank's colour |
| `js/ui.js` | Native feel: menus, slide-over screens, swipe-back, pop-ups (queued), keyboard access |
| `js/lock.js` | The app lock: lock screen, auto-lock, timed log out, Face ID prompts. Only asks; the database and `api/lock.js` decide |
| `js/security.js` | Account → Security: turn the lock on/off, PIN, passkeys, times, sign out other devices |
| `js/signin.js` | Sign-in screens: welcome, sign in, create account, demo |
| `js/setup.js` | First-run setup after creating an account |
| `js/main.js` | Tab switching and start-up (must load last) |
| `api/` | The server (Vercel): bank providers, sign-in checks. See the files' own comments |
| `vercel.json` | Server region (Frankfurt), security headers (CSP) and the once-a-day job (`crons`: `api/cron-daily.js`) |
| `package.json` | Only `"type": "module"`: tells Vercel the `api/` files are ES modules (`import`/`export`). Without it, Vercel converted them to CommonJS, but the repo-root `package.json` (the dev tools, also `"type": "module"`) got bundled with them, so Node loaded the converted code as ES modules and every endpoint crashed with `exports is not defined in ES module scope` (fixed 14 Dec). Keep it: no dependencies, no scripts. `tests/deploy-config.test.mjs` checks it |

## Rules to keep it working

- **Script order matters.** The `<script>` tags at the bottom of `index.html` load in order, and
  `main.js` must stay last. New files go before `main.js`, after anything they use at load time.
- **Code that runs on start-up goes in `main.js`** (or an `init…()` function it calls). Other files
  only *define* functions and variables.
- **Names are global** across all `js/` files, so never reuse one. The linter catches duplicates.
- **Never paste a value into `onclick` code.** Use `data-id="' + escapeHTML(id) + '"` and read
  `this.dataset.id`. The linter enforces this.
- **Make accounts with `makeAccount()`**, and add any new saved field to `ACCOUNT_FIELDS`
  (`accountstore.js`), or it's lost on reload.
- **To remember something between sessions:** add it to the object in `loadSavedData()`
  (`storage.js`), set `SAVED.yourThing = ...`, then call `saveData()`.
- **New outside address** (API, CDN)? Add it to the Content-Security-Policy in `vercel.json`.
- **Every server endpoint calls `requireUser`**, and owner-only providers are only used through
  `api/_providers.js`. Scheduled endpoints (`api/cron-*.js`) call `requireCron` instead, and only
  they may use `api/_service-role.js` (the database with the master key). `npm run check` fails otherwise.
  One exception: `api/lock.js` (the app lock), for four named database functions only.
- **The app lock lives in the database** (`supabase/migrations/20270102000000_app_lock.sql`), never in the
  browser code. A new table with someone's data must be added to its list of tables, or a locked
  sign-in can read it (`supabase/tests/app_lock_security.sql` checks). Save the device copy only
  through `storage.js` (`writeDeviceCopy`, `replaceDeviceCopy`), so it stays encrypted while the lock is on.
- **Clear saved data:** at the bottom of the Add tab (clears the signed-in person's data, on every device).
- **Sample data vs your own data:** Account → Preferences → "Show sample data". Off = only the
  accounts you added (sample accounts and made-up history are hidden, not deleted).
- **To add a currency:** add a line to `CURRENCIES` in `data.js`. It must be one the European Central
  Bank publishes (see https://api.frankfurter.dev/v1/currencies), or it will never get a live rate.
