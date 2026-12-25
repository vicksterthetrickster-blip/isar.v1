// Fix 3 (25 Dec): lists the server cut short (`truncated`) in js/bankconnect.js.
// The server stops after a few pages (BankSync: 5). A two-year read of a busy card is cut short,
// a cut-short read never counts as complete, and transactions saved before 13 Dec (no currency)
// made every read a two-year one: the same cut-short read, every 6 hours, forever. If the
// provider sends its oldest page first, the newest days never arrived.
// These tests fake the server's replies; nothing is sent anywhere.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, read, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const DAY = 24 * 60 * 60 * 1000;
const SIX_HOURS_AGO_PLUS = () => Date.now() - 7 * 60 * 60 * 1000;    // due for the next read
const fromOf = path => new URL(path, 'http://x').searchParams.get('from');

// An app whose server answers with `answer(from)` (a reply, or an Error to throw), recording each `from` asked.
function appAnswering(answer) {
    const app = loadBrowser(APP_FILES);
    const asked = [];
    app.callServer = async path => {
        const from = fromOf(path);
        asked.push(from);
        const reply = answer(from, app);
        if (reply instanceof Error) throw reply;
        return reply;
    };
    return { app, asked };
}

// A made-up busy account at an Australian bank.
function busyAccount(fields) {
    return Object.assign({ provider: 'banksync', bankAccountId: 'acc-1', bankName: 'Example Bank', name: 'Everyday', currency: 'AUD' }, fields);
}

const ids = account => plain(account.transactions).map(t => t.id).sort();

// --- The loop, as it happened ---

test('fix 3: a cut-short 2-year re-read falls back to 89 days, keeps the newest days, and isn\'t repeated', async () => {
    const { app, asked } = appAnswering((from, a) => {
        // Two years: cut short after the OLDEST pages, so the newest days aren't in it.
        if (from === a.isoDaysAgo(730)) return { ok: true, truncated: true, transactions: [{ id: 'ancient', date: a.isoDaysAgo(700), amount: -1, currency: 'AUD' }] };
        if (from === a.isoDaysAgo(89)) {
            return { ok: true, truncated: false, transactions: [
                { id: 'unchecked', date: a.isoDaysAgo(20), amount: -3, currency: 'AUD' },
                { id: 'newest', date: a.isoDaysAgo(0), amount: -7, currency: 'AUD' }
            ] };
        }
        return { ok: true, truncated: false, transactions: [{ id: 'newest', date: a.isoDaysAgo(0), amount: -7, currency: 'AUD' }] };
    });
    // Saved before 13 Dec (no currency), and marked cut short by the loop before this fix.
    const account = busyAccount({ txFetchedAt: SIX_HOURS_AGO_PLUS(), txTruncated: true,
        transactions: [{ id: 'unchecked', date: app.isoDaysAgo(20), amount: -3 }] });
    assert.equal(app.hasUncheckedCurrencies(account), true);

    assert.equal(await app.syncBankTransactions(account), true);
    assert.deepEqual(asked, [app.isoDaysAgo(730), app.isoDaysAgo(89)], 'the cut-short answer makes it ask for 89 days');
    assert.deepEqual(ids(account), ['newest', 'unchecked'], 'the newest day arrived; the cut-short pages weren\'t used');
    assert.equal(account.txTruncated, undefined, 'a complete read');
    assert.ok(account.txCompleteAt > Date.now() - DAY);
    assert.equal(app.hasUncheckedCurrencies(account), false, 'checked now');

    // The next reads are the usual short ones: two years isn't asked for again.
    for (let i = 0; i < 3; i++) {
        account.txFetchedAt = SIX_HOURS_AGO_PLUS();
        await app.syncBankTransactions(account);
    }
    assert.deepEqual(asked.slice(2), [app.isoDaysAgo(10), app.isoDaysAgo(10), app.isoDaysAgo(10)]);
    assert.equal(asked.filter(from => from === app.isoDaysAgo(730)).length, 1);
});

test('fix 3: a first read cut short at 2 years uses 89 days instead, as a complete read', async () => {
    const { app, asked } = appAnswering((from, a) => from === a.isoDaysAgo(730)
        ? { ok: true, truncated: true, transactions: [{ id: 'ancient', date: a.isoDaysAgo(700), amount: -1, currency: 'AUD' }] }
        : { ok: true, truncated: false, transactions: [{ id: 'newest', date: a.isoDaysAgo(0), amount: -7, currency: 'AUD' }] });
    const account = busyAccount({});
    await app.syncBankTransactions(account);
    assert.deepEqual(asked, [app.isoDaysAgo(730), app.isoDaysAgo(89)]);
    assert.deepEqual(ids(account), ['newest']);
    assert.equal(account.txTruncated, undefined);
    assert.equal(account.txCoveredFrom, app.isoDaysAgo(89));
    assert.equal(account.txWholeFrom, undefined, 'nothing cut short was saved, so no gaps');
});

test('fix 3: the re-read for transactions without a currency is tried once, even when 89 days is cut short too', async () => {
    const { app, asked } = appAnswering((from, a) => ({ ok: true, truncated: true,
        transactions: [{ id: 'p-' + from, date: from, amount: -1, currency: 'AUD' }] }));
    const account = busyAccount({ txFetchedAt: SIX_HOURS_AGO_PLUS(), txCompleteAt: Date.now() - 2 * DAY,
        transactions: [{ id: 'unchecked', date: app.isoDaysAgo(20), amount: -3 }] });

    await app.syncBankTransactions(account);
    assert.deepEqual(asked, [app.isoDaysAgo(730), app.isoDaysAgo(89)]);
    assert.equal(account.txTruncated, true, 'the last range was cut short too: used as before, and marked');
    assert.ok(ids(account).includes('unchecked'), 'a cut-short list deletes nothing');
    assert.ok(!ids(account).includes('p-' + app.isoDaysAgo(730)), 'the 2-year pages weren\'t used');
    assert.ok(account.txRecheckedAt > 0);
    assert.equal(app.hasUncheckedCurrencies(account), true, 'still unchecked...');

    account.txFetchedAt = SIX_HOURS_AGO_PLUS();
    await app.syncBankTransactions(account);
    assert.deepEqual(asked.slice(2), [app.isoDaysAgo(12)], '...but the next read is the usual one, not 2 years again');
});

test('fix 3 with fix 2: an empty re-read held back by the guard isn\'t repeated either', async () => {
    const { app, asked } = appAnswering(() => ({ ok: true, truncated: false, transactions: [] }));
    const account = busyAccount({ txFetchedAt: SIX_HOURS_AGO_PLUS(), txCompleteAt: Date.now() - 2 * DAY,
        transactions: [{ id: 'unchecked', date: app.isoDaysAgo(20), amount: -3 }] });
    await app.syncBankTransactions(account);
    assert.deepEqual(asked, [app.isoDaysAgo(730), app.isoDaysAgo(89)]);
    assert.deepEqual(ids(account), ['unchecked'], 'the guard kept the saved one');
    account.txFetchedAt = SIX_HOURS_AGO_PLUS();
    await app.syncBankTransactions(account);
    assert.deepEqual(asked.slice(2), [app.isoDaysAgo(12)]);
});

test('fix 3: if the shorter read fails, the cut-short list is used after all (nothing lost)', async () => {
    const { app, asked } = appAnswering((from, a) => from === a.isoDaysAgo(730)
        ? { ok: true, truncated: true, transactions: [{ id: 'partial', date: a.isoDaysAgo(5), amount: -2, currency: 'AUD' }] }
        : new Error('BankSync is limiting requests (429). Isar will try again in 60 seconds or later.'));
    const account = busyAccount({});
    assert.equal(await app.syncBankTransactions(account), true);
    assert.deepEqual(asked, [app.isoDaysAgo(730), app.isoDaysAgo(89)]);
    assert.deepEqual(ids(account), ['partial']);
    assert.equal(account.txTruncated, true);
    assert.equal(account.txPartialFrom, app.isoDaysAgo(730), 'remembers how far back it may have gaps');
    assert.equal(account.txError, undefined);
});

test('fix 3: an expired approval on the shorter read is reported, not hidden by the cut-short list', async () => {
    const { app } = appAnswering((from, a) => from === a.isoDaysAgo(730)
        ? { ok: true, truncated: true, transactions: [{ id: 'partial', date: a.isoDaysAgo(5), amount: -2, currency: 'AUD' }] }
        : new Error('consent_expired'));
    const account = busyAccount({});
    await app.syncBankTransactions(account);
    assert.equal(account.txError, 'consent_expired');
    assert.equal(account.transactions, undefined);
});

// --- Past balances after a cut-short list (txWholeFrom) ---

test('fix 3: clearing an old cut-short mark doesn\'t let past balances cross its gaps', async () => {
    // Saved before this fix: a cut-short 2-year list added a payment 400 days ago, with nothing
    // known between it and the last 89 days. Where that list started wasn't saved.
    const { app, asked } = appAnswering((from, a) => ({ ok: true, truncated: false, transactions: [
        { id: 't1', date: a.isoDaysAgo(50), amount: -100, currency: 'AUD' },
        { id: 't2', date: a.isoDaysAgo(5), amount: -10, currency: 'AUD' }
    ] }));
    const anchorDate = app.isoDaysAgo(30);
    const account = busyAccount({ txFetchedAt: SIX_HOURS_AGO_PLUS(), txTruncated: true, txCoveredFrom: app.isoDaysAgo(89),
        history: [{ date: anchorDate, balance: 1000 }],
        transactions: [
            { id: 'gap-side', date: app.isoDaysAgo(400), amount: -500, currency: 'AUD' },
            { id: 't1', date: app.isoDaysAgo(50), amount: -100, currency: 'AUD' }
        ] });

    await app.syncBankTransactions(account);
    assert.deepEqual(asked, [app.isoDaysAgo(89)]);
    assert.equal(account.txTruncated, undefined);
    assert.equal(account.txWholeFrom, app.isoDaysAgo(89), 'whole only from the start of this complete read');
    assert.ok(ids(account).includes('gap-side'), 'nothing deleted');

    app.rebuildHistoryFromTransactions(account, true);
    assert.deepEqual(plain(account.history), [
        { date: app.isoDaysAgo(89), balance: 1100, fromTransactions: true },
        { date: app.isoDaysAgo(50), balance: 1000, fromTransactions: true },
        { date: anchorDate, balance: 1000 }
    ], 'nothing before 89 days ago (before the fix: 1,600 and 1,100 a year ago, across the gap)');
});

test('fix 3: a cut-short list inside a later complete read leaves no gaps (no txWholeFrom)', async () => {
    const replies = [true, false];                     // cut short, then complete
    const { app, asked } = appAnswering((from, a) => ({ ok: true, truncated: replies.shift(),
        transactions: [{ id: 'n', date: a.isoDaysAgo(1), amount: -1, currency: 'AUD' }] }));
    const account = busyAccount({ txFetchedAt: SIX_HOURS_AGO_PLUS(), txCompleteAt: Date.now() - 2 * DAY, transactions: [] });
    await app.syncBankTransactions(account);
    assert.equal(account.txPartialFrom, app.isoDaysAgo(12));
    account.txFetchedAt = SIX_HOURS_AGO_PLUS();
    await app.syncBankTransactions(account);
    assert.equal(asked[1], asked[0], 'the next read covers the cut-short one again');
    assert.equal(account.txTruncated, undefined);
    assert.equal(account.txPartialFrom, undefined);
    assert.equal(account.txWholeFrom, undefined);
});

test('fix 3: the walk ignores days before txWholeFrom, and starts there', () => {
    const app = loadBrowser(APP_FILES);
    const account = {
        currency: 'EUR', txCoveredFrom: '2026-09-01', txWholeFrom: '2026-10-15',
        history: [{ date: '2026-11-10', balance: 1000 }],
        transactions: [
            { id: 'before', date: '2026-10-01', amount: -300, currency: 'EUR' },     // may have gaps around it
            { id: 'on', date: '2026-10-15', amount: -50, currency: 'EUR' },
            { id: 'after', date: '2026-11-01', amount: -20, currency: 'EUR' }
        ]
    };
    app.rebuildHistoryFromTransactions(account, true);
    assert.deepEqual(plain(account.history), [
        { date: '2026-10-14', balance: 1070, fromTransactions: true },
        { date: '2026-10-15', balance: 1020, fromTransactions: true },
        { date: '2026-11-01', balance: 1000, fromTransactions: true },
        { date: '2026-11-10', balance: 1000 }
    ]);

    // The first balance itself before txWholeFrom: nothing is worked out, and its day isn't recorded.
    const early = { currency: 'EUR', txCoveredFrom: '2026-09-01', txWholeFrom: '2026-12-01',
        history: [{ date: '2026-11-10', balance: 1000 }], transactions: account.transactions };
    app.rebuildHistoryFromTransactions(early, true);
    assert.deepEqual(plain(early.history), [{ date: '2026-11-10', balance: 1000 }]);
    assert.equal(early.anchorDay, undefined);
});

test('fix 3: the new fields are saved with the account and travel with its transactions between devices', () => {
    const app = loadBrowser(APP_FILES);
    const saved = plain(read(app, 'ACCOUNT_FIELDS'));
    const travel = plain(read(app, 'BANK_TX_FIELDS'));
    ['txPartialFrom', 'txWholeFrom', 'txRecheckedAt'].forEach(f => {
        assert.ok(saved.includes(f), 'saved: ' + f);
        assert.ok(travel.includes(f), 'travels with the list: ' + f);
    });
});
