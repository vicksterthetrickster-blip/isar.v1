// api/bank-sync.js — step 3, repeated forever: fresh balances for YOUR connected banks.
//
// Called when the app opens, when it comes back on screen and every few minutes. The server
// reads this person's rows from bank_connections (as them, so the database only hands over
// their own), then asks each connection's provider for every account's current balance.
// One bank having a bad day doesn't break the rest: errors are reported per account.

import { requireUser, readRowsAsUser, updateRowAsUser, publicMessage } from './_server.js';
import { providerOf } from './_providers.js';

export default async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    const user = await requireUser(request, response);
    if (!user) return;

    let connections;
    try {
        connections = await readRowsAsUser(request, 'bank_connections', '*');
    } catch (error) {
        return response.status(502).json({ ok: false, error: publicMessage(error, 'Could not read your connections. Try again shortly.', 'bank-sync read') });
    }

    // Every bank at the same time, so one slow bank can't make the whole sync time out.
    // Within a bank, accounts are read one by one (gentler on the bank's limits).
    const perBank = await Promise.all(connections.map(connection => syncConnection(connection, request, user)));
    response.status(200).json({ ok: true, connections: connections.length, accounts: perBank.flat() });
}

// Always returns an entry for every account (or one for the bank, if it has none), each with
// either a balance or an `error`. Nothing is ever left out silently: the app shows the errors.
async function syncConnection(connection, request, user) {
    const provider = providerOf(connection);
    const expired = connection.valid_until && new Date(connection.valid_until) < new Date();
    const base = {
        provider: connection.provider || 'enablebanking',
        connectionId: connection.id,            // the app groups a bank's accounts by this (not a secret)
        bank: connection.bank_name || 'Bank',
        country: connection.bank_country,
        investments: !!(provider && provider.investments),   // a broker (SnapTrade): Investments, with holdings
        logo: null
    };
    try { base.logo = provider ? provider.logoFor(connection) : null; } catch (e) { /* no logo is fine */ }

    let accounts = Array.isArray(connection.accounts) ? connection.accounts : [];
    // Providers that can list accounts live (BankSync) keep the saved list current: a new
    // account, or a card that turned out to hold several currencies, shows without reconnecting.
    if (provider && provider.refreshAccounts && !expired) {
        try {
            const live = await provider.refreshAccounts({ connection, request, user });
            const merged = live.length ? mergeAccountLists(accounts, live) : accounts;
            if (JSON.stringify(merged) !== JSON.stringify(accounts)) {
                await updateRowAsUser(request, 'bank_connections', connection.id, { accounts: merged });
                accounts = merged;
            }
        } catch (e) {
            console.error('[isar api] refreshAccounts failed:', e);   // keep the saved list; the balance reads below report the problem
        }
    }
    if (!accounts.length) return [{ ...base, uid: null, error: 'no_accounts' }];

    const results = [];
    for (const account of accounts) {
        const entry = { ...base, uid: account.uid, name: account.name, parent: account.parentName || null, currency: upper(account.currency) };
        // A provider whose own account name isn't a label (Enable Banking: the holder's full
        // name) names the account itself. The old name goes along as `replacesName`, so the app
        // swaps it out only where you haven't renamed the account (bankconnect.js).
        if (provider && provider.accountName) {
            entry.name = provider.accountName({ connection, account, user });
            if (account.name && account.name !== entry.name) entry.replacesName = account.name;
        }
        if (account.missingSince) {
            // Left out of the bank's latest list: the app keeps it (and its history) with its last
            // balance and says so, until it's back or the grace period runs out.
            entry.missingSince = account.missingSince;
            entry.removeAfter = addDays(account.missingSince, MISSING_GRACE_DAYS);
        } else if (!provider) {
            entry.error = 'unknown_provider';
        } else if (expired) {
            entry.error = 'consent_expired';       // the person needs to approve the bank again
        } else {
            try {
                const balance = await provider.getBalance({ connection, account, request, user });
                Object.assign(entry, balance, { currency: upper(balance.currency) || entry.currency });
            } catch (error) {
                entry.error = publicMessage(error, 'The bank didn\'t answer. Isar will try again shortly.', 'balance read');
            }
        }
        results.push(entry);
    }
    await addBankFeed(results, provider, connection, request, user);
    return results;
}

// How fresh the bank's data is (providers that report it: BankSync). Asked once per bank, and
// only when a balance was read, then sent with each of its accounts as `feed`. The app warns
// when it's old (bankconnect.js). Failing to find out is not a problem to show: the balances stay.
async function addBankFeed(results, provider, connection, request, user) {
    const read = results.filter(entry => typeof entry.balance === 'number' && !entry.error);
    if (!read.length || !provider || !provider.bankFeed) return;
    try {
        const feed = await provider.bankFeed({ connection, request, user });
        if (feed && typeof feed === 'object') read.forEach(entry => { entry.feed = feed; });
    } catch (e) {
        console.error('[isar api] bankFeed failed:', (e && (e.status || e.name)) || 'error');   // the kind only, never the reply
    }
}

// An account the bank leaves out of ONE answer isn't gone: aggregators sometimes send a short
// list (a bank mid-refresh, a hiccup). Dropping it straight away deleted it in the app, with its
// history and anything you'd set on it, and it came back next time as a brand-new account.
// So the saved list is the live list PLUS any saved account it left out, marked `missingSince`.
// It's only dropped when:
//   - the same bank account is in the live list in a new shape (e.g. a card now split into one
//     account per currency, or back again). That's a replacement, not an absence, so it's
//     dropped at once, or its money would count twice; or
//   - it has been missing for MISSING_GRACE_DAYS days in a row (it really was closed).
// If it comes back in time, it's simply in the live list again, with nothing lost.
const MISSING_GRACE_DAYS = 7;

export function mergeAccountLists(saved, live) {      // exported for tests/bank-sync.test.mjs
    const today = new Date().toISOString().slice(0, 10);
    const liveUids = new Set(live.map(a => a.uid));
    const liveBankAccounts = new Set(live.map(bankAccountOf));
    const stillWaiting = saved
        .filter(a => a && a.uid && !liveUids.has(a.uid) && !liveBankAccounts.has(bankAccountOf(a)))
        .map(a => ({ ...a, missingSince: a.missingSince || today }))
        .filter(a => addDays(a.missingSince, MISSING_GRACE_DAYS) > today);
    return live.concat(stillWaiting);
}

// The bank's own account id: one currency of a card is saved as "<account id>:<CUR>".
function bankAccountOf(account) {
    return account.accountId || String(account.uid).split(':')[0];
}

function addDays(isoDate, days) {
    const day = new Date(isoDate + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + days);
    return day.toISOString().slice(0, 10);
}

function upper(currency) {
    return typeof currency === 'string' && currency ? currency.trim().toUpperCase() : null;
}
