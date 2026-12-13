// api/cron-daily.js — once a day, every connected account's balance, even when the app is closed.
//
// Vercel Cron calls this once a day (isar.v1/vercel.json, "crons"). For each person with a bank
// connection it reads every connected account's current balance and saves ONE row for that day
// in daily_snapshots (supabase/migrations/20261213000000_daily_snapshots.sql). The app merges those
// rows by date with the snapshots it takes itself when opened (js/cloud.js loadServerSnapshots),
// so the net-worth graph gets a point for every day. Reading on app open carries on unchanged.
//
// Safety rules this file follows:
//   - Only Vercel's scheduler gets in: requireCron (_server.js) checks the CRON_SECRET, and
//     refuses to run at all if it isn't set.
//   - The database is used with the service-role key (_service-role.js), because nobody is signed
//     in. It reads bank_connections (where the bank sessions already live) and writes only
//     daily_snapshots. It never writes user_data or bank_connections.
//   - The answer holds counts only, never anyone's data. Logs hold counts and error kinds only:
//     no balances, names, account ids, user ids or tokens.
//   - One person failing never stops the others. Nothing is retried in a loop: a bank whose
//     consent has ended is skipped and counted as needing approval again.
//   - Banks allow only about 4 background reads a day per account (PSD2), so each person is read
//     at most once a day. The run first CLAIMS the day (a cron_runs row; the database refuses a
//     second one for the same day), so a duplicate delivery of the same cron does nothing. Anyone
//     who already has today's row is skipped too (for a re-run after the claim is removed by hand).
//   - People can write their own bank_connections rows, so the job never trusts their number or
//     size: it reads one person at a time, at most ROWS_PER_PERSON rows, CONNECTIONS_PER_PERSON
//     connections and ACCOUNTS_PER_PERSON accounts each, one connection after another. The rest is
//     skipped and counted (overCap). The database caps rows and sizes too
//     (supabase/migrations/20261213000100_daily_job_limits.sql).
//   - It stays inside the function's time limit: no new bank read starts after READ_WINDOW_MS,
//     and the order people are read in changes every day, so nobody is always left until last.

import { createHash } from 'crypto';
import { requireCron, errorKind } from './_server.js';
import { serviceRoleKey, serviceRest } from './_service-role.js';
import { providerOf } from './_providers.js';

const JOB = 'daily';
const READ_WINDOW_MS = 25000;      // vercel.json gives this function 60 seconds; a read can take 2 x 15
const PEOPLE_AT_ONCE = 5;
const PAGE_SIZE = 1000;
const MAX_PAGES = 100;
const KEEP_DAYS = 730;             // the app keeps daily detail this long (js/snapshots.js SNAPSHOT_DAILY_DAYS)
// Per person: rows read from bank_connections, connections actually asked, accounts actually asked.
// A real person has a handful; these only stop someone who wrote thousands of rows by hand.
export const ROWS_PER_PERSON = 50;
export const CONNECTIONS_PER_PERSON = 20;
export const ACCOUNTS_PER_PERSON = 50;
// BankSync allows 10 requests a minute; each of its connections costs one (its answers are cached).
const CONNECTIONS_PER_RUN = { banksync: 9 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const CONNECTION_COLUMNS = 'id,user_id,provider,session_id,accounts,valid_until';

// What kind of failure, for the logs (errorKind, _server.js): never a message or reply text.
const reasonOf = errorKind;

export default async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    if (!requireCron(request, response)) return;
    if (!serviceRoleKey()) {
        console.error('[isar cron] the Supabase service-role key is not set in Vercel, so the daily run did nothing.');
        return response.status(503).json({ ok: false, error: 'Not configured.' });
    }
    const day = new Date().toISOString().slice(0, 10);
    let summary;
    try {
        summary = await runDaily({ day, deadline: Date.now() + READ_WINDOW_MS });
    } catch (error) {
        console.error('[isar cron] the daily run failed before reading anyone:', reasonOf(error));
        return response.status(502).json({ ok: false, error: 'The daily run failed.' });
    }
    console.log('[isar cron] daily run ' + day + ': ' + JSON.stringify(summary));
    response.status(200).json({ ok: true, day, ...summary });
}

// The whole run. Returns counts only. Exported for tests/cron-daily.test.mjs.
export async function runDaily({ day, deadline, now = Date.now }) {
    if (!(await claimDay(day))) return { alreadyRan: true };

    const people = [...new Set(await readAllPages('bank_connections?select=user_id&order=user_id', row => row.user_id))]
        .filter(id => UUID.test(String(id)));
    const done = new Set(await readAllPages('daily_snapshots?day=eq.' + day + '&select=user_id&order=user_id', row => row.user_id));
    const waiting = dailyOrder(people.filter(id => !done.has(id)), day);

    const summary = {
        people: people.length, alreadyDone: people.length - waiting.length, saved: 0, nothingRead: 0, failed: 0,
        skippedForTime: 0, accountsRead: 0, accountsFailed: 0, needsReapproval: 0, connectionsOverLimit: 0, overCap: 0
    };
    const limits = { ...CONNECTIONS_PER_RUN };
    let next = 0;
    async function worker() {
        while (next < waiting.length) {
            const userId = waiting[next++];
            if (now() >= deadline) { summary.skippedForTime++; continue; }
            try {
                const read = await readPerson(userId, { deadline, now, limits });
                for (const key of ['accountsRead', 'accountsFailed', 'needsReapproval', 'connectionsOverLimit', 'overCap']) summary[key] += read[key];
                if (!read.accountsRead) { summary.nothingRead++; continue; }
                await serviceRest('daily_snapshots?on_conflict=user_id,day', {
                    method: 'POST',
                    prefer: 'resolution=merge-duplicates,return=minimal',
                    body: snapshotRow(userId, day, read)
                });
                summary.saved++;
            } catch (error) {
                summary.failed++;
                console.error('[isar cron] one person\'s daily snapshot failed:', reasonOf(error));
            }
        }
    }
    await Promise.all(Array.from({ length: PEOPLE_AT_ONCE }, worker));

    try {
        await serviceRest('daily_snapshots?day=lt.' + shiftDay(day, -KEEP_DAYS), { method: 'DELETE', prefer: 'return=minimal' });
    } catch (error) {
        console.error('[isar cron] removing rows older than ' + KEEP_DAYS + ' days failed:', reasonOf(error));
    }
    try {
        await serviceRest('cron_runs?job=eq.' + JOB + '&day=eq.' + day, { method: 'PATCH', prefer: 'return=minimal', body: { finished_at: new Date().toISOString(), summary } });
    } catch (error) {
        console.error('[isar cron] noting the run as finished failed:', reasonOf(error));
    }
    return summary;
}

// Claims the day for this job: true if this run is the first, false if one already claimed it
// (the table's primary key refuses a second row, so two runs at the same moment can't both win).
// To run a day again by hand, delete its cron_runs row in Supabase first.
async function claimDay(day) {
    try {
        await serviceRest('cron_runs', { method: 'POST', prefer: 'return=minimal', body: { job: JOB, day } });
        return true;
    } catch (error) {
        if (error && error.status === 409) return false;
        throw error;
    }
}

// Every row of a query, page by page until an empty page (so a server-side row cap can't
// quietly cut the list short). Keeps only `pick(row)` of each, so memory stays small.
async function readAllPages(query, pick) {
    const values = [];
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await serviceRest(query + '&limit=' + PAGE_SIZE + '&offset=' + offset);
        if (!Array.isArray(batch) || !batch.length) return values;
        offset += batch.length;
        batch.forEach(row => values.push(pick(row)));
    }
    throw new Error('More than ' + (PAGE_SIZE * MAX_PAGES) + ' rows: raise MAX_PAGES.');
}

// A different order every day (sorted by a hash of the day and the person), so when the time
// runs out it isn't always the same people who miss out. Exported for tests.
export function dailyOrder(userIds, day) {
    const key = id => createHash('sha256').update(day + ':' + id).digest('hex');
    return userIds.map(id => [key(id), id]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(pair => pair[1]);
}

// One person's balances: at most ROWS_PER_PERSON of their rows are read, and their connections
// are asked one after another (accounts one by one), within the per-person caps.
async function readPerson(userId, { deadline, now, limits }) {
    const read = { balances: {}, entries: [], accountsRead: 0, accountsFailed: 0, needsReapproval: 0, connectionsOverLimit: 0, overCap: 0 };
    const user = { id: userId };                 // owner-only providers check this (_providers.js)
    const request = { headers: {} };             // no Psu-* headers: banks treat this as a background read
    const rows = await serviceRest('bank_connections?user_id=eq.' + userId + '&select=' + CONNECTION_COLUMNS +
        '&order=created_at.desc,id&limit=' + (ROWS_PER_PERSON + 1));
    if (rows.length > ROWS_PER_PERSON) read.overCap += rows.length - ROWS_PER_PERSON;
    const budget = { connections: CONNECTIONS_PER_PERSON, accounts: ACCOUNTS_PER_PERSON };
    for (const connection of rows.slice(0, ROWS_PER_PERSON)) {
        if (now() >= deadline) break;
        await readConnection(connection, { user, request, read, deadline, now, limits, budget });
    }
    return read;
}

async function readConnection(connection, { user, request, read, deadline, now, limits, budget }) {
    const providerName = connection.provider || 'enablebanking';
    const provider = providerOf(connection);
    let accounts = (Array.isArray(connection.accounts) ? connection.accounts : [])
        .filter(account => account && typeof account.uid === 'string' && account.uid && account.uid.length <= 200 && !account.missingSince);
    if (!provider || !accounts.length) return;
    if (connection.valid_until && new Date(connection.valid_until) < new Date()) {
        read.needsReapproval++;                  // consent ran out: skipped, no call to the bank
        return;
    }
    if (budget.connections <= 0 || budget.accounts <= 0) { read.overCap++; return; }
    if (Object.hasOwn(limits, providerName)) {
        if (limits[providerName] <= 0) { read.connectionsOverLimit++; return; }
        limits[providerName]--;
    }
    budget.connections--;
    if (accounts.length > budget.accounts) {
        read.overCap += accounts.length - budget.accounts;
        accounts = accounts.slice(0, budget.accounts);
    }
    budget.accounts -= accounts.length;
    for (const account of accounts) {
        if (now() >= deadline) return;
        let balance;
        try {
            balance = await provider.getBalance({ connection, account, request, user });
        } catch (error) {
            if (error && (error.message === 'consent_expired' || error.code === 'owner_only')) {
                // The whole connection is affected: stop here instead of asking again per account.
                if (error.message === 'consent_expired') read.needsReapproval++;
                else read.accountsFailed++;
                return;
            }
            read.accountsFailed++;
            console.error('[isar cron] a ' + providerName + ' balance read failed:', reasonOf(error));
            continue;
        }
        const currency = upper((balance && balance.currency) || account.currency);
        if (!balance || typeof balance.balance !== 'number' || !Number.isFinite(balance.balance) || !ISO_CURRENCIES.has(currency)) {
            read.accountsFailed++;
            continue;
        }
        read.balances[providerName + '-' + account.uid] = balance.balance;     // the app's own account id
        read.entries.push({ currency, balance: balance.balance });
        read.accountsRead++;
    }
}

// The row saved for one person and day. Exported for tests.
export function snapshotRow(userId, day, read) {
    return {
        user_id: userId,
        day: day,
        balances: read.balances,
        totals: totalsByCurrency(read.entries),
        accounts_read: read.accountsRead,
        accounts_failed: read.accountsFailed,
        needs_reapproval: read.needsReapproval
    };
}

// Each currency added up on its own, in whole minor units (cents; none for yen; thousandths for
// dinars), so floating-point dust like 0.1 + 0.2 = 0.30000000000000004 never gets in. Currencies
// are never mixed: the server has no exchange rates. Exported for tests.
export function totalsByCurrency(entries) {
    const minor = {};
    for (const { currency, balance } of entries) {
        minor[currency] = (minor[currency] || 0) + Math.round(balance * 10 ** minorDigits(currency));
    }
    const totals = {};
    for (const currency of Object.keys(minor).sort()) totals[currency] = minor[currency] / 10 ** minorDigits(currency);
    return totals;
}

function minorDigits(currency) {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
}

function shiftDay(isoDay, days) {
    const date = new Date(isoDay + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

function upper(currency) {
    return typeof currency === 'string' ? currency.trim().toUpperCase() : '';
}

