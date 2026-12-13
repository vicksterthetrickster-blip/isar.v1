// snapshots.js — records one net-worth snapshot per day, so history builds up over time.
//
// A snapshot has exactly the same shape as a HISTORY record:
//   { date: 'YYYY-MM-DD', balances: { accountId: native balance }, rates: { AUD: 1, USD: ... } }
// Saved in SAVED.snapshots (localStorage). Opening the app several times in one
// day overwrites that day's snapshot, so each day keeps its latest numbers.
//
// Isar's server also records one a day for connected banks, even when the app is closed
// (api/cron-daily.js, table daily_snapshots). cloud.js loads those rows and
// mergeServerSnapshots below adds them as snapshots of this same shape, for days this device
// has none of its own.

// Today's (or any date's) record, built from live ACCOUNTS balances and current rates.
// `ratesDate` says which ECB day those rates are from (null = the built-in backup rates), so a
// snapshot taken offline, on old rates, can be corrected later (repairSnapshotRates).
function buildSnapshot(date) {
    const balances = {};
    ACCOUNTS.forEach(a => { balances[a.id] = a.balance; });
    return { date: date, balances: balances, rates: Object.assign({}, EXCHANGE_RATES), ratesDate: ratesAsOf || null };
}

// A snapshot taken offline kept whatever rates the device had: the built-in backup ones, or the
// last ones downloaded, maybe weeks old. Once the ECB's rates for its day are downloaded
// (rates.js), they replace those. Currencies the ECB doesn't have keep the snapshot's own rate.
// Snapshots saved before `ratesDate` existed are only corrected when their rates are exactly
// the built-in backup ones; otherwise there's no telling, so they're left alone.
function repairSnapshotRates() {
    let changed = false;
    SAVED.snapshots.forEach(s => {
        let had = s.ratesDate;
        if (had === undefined) {
            if (!usesBuiltInRates(s.rates)) return;
            had = null;
        }
        const fixing = rateDateOnOrBefore(s.date);
        if (!fixing || (had && fixing <= had)) return;
        s.rates = Object.assign({}, s.rates, getRatesOnDate(s.date));
        s.ratesDate = fixing;
        changed = true;
    });
    if (changed) saveData();
    return changed;
}

function usesBuiltInRates(rates) {
    const codes = CURRENCIES.filter(c => c.code !== BASE_CURRENCY && rates[c.code] !== undefined);
    return codes.length > 0 && codes.every(c => rates[c.code] === c.fallback);
}

// Saves today's snapshot. Called on start-up, after rates refresh, and after a bank is linked or removed.
function recordDailySnapshot() {
    const snapshot = buildSnapshot(localISODate(new Date()));
    const list = SAVED.snapshots;
    const last = list[list.length - 1];
    if (last && last.date === snapshot.date) list[list.length - 1] = snapshot;
    else list.push(snapshot);
    SAVED.snapshots = pruneSnapshots(SAVED.snapshots);
    saveData();
}

// --- Daily snapshots recorded by Isar's server (api/cron-daily.js) ---
// A server row only has the connected banks' balances: { day, balances: { accountId: balance } },
// with the same account ids the app uses. It has no exchange rates (the server has none), so
// `ratesDate: null` lets repairSnapshotRates fill in that day's ECB rates; until then the graph
// uses the saved rate history (history.js). Accounts it doesn't list (ones you added yourself, or
// a bank that couldn't be read that day) take their balance from their own history, as usual.
// Returns null for a row that can't be used safely.
function snapshotFromServerRow(row) {
    if (!row || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)) return null;
    if (!row.balances || typeof row.balances !== 'object' || Array.isArray(row.balances)) return null;
    const balances = {};
    Object.keys(row.balances).forEach(id => {
        const balance = row.balances[id];
        if (typeof balance === 'number' && Number.isFinite(balance)) balances[id] = balance;
    });
    if (!Object.keys(balances).length) return null;
    return { date: row.day, balances: balances, rates: {}, ratesDate: null };
}

// Adds the server's days to the saved snapshots, combined by date (mergeByKey, cloud.js). A day
// this device already has a snapshot for keeps its own: it has every account and that day's
// rates. Days after `today` are left out, so today's snapshot stays the last one
// (recordDailySnapshot relies on that). Returns the new list, or null if nothing was added.
function mergeServerSnapshots(saved, rows, today) {
    const fromServer = rows.map(snapshotFromServerRow).filter(s => s && s.date <= today);
    const merged = mergeByKey(fromServer, saved, s => s.date)
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return merged.length > saved.length ? merged : null;
}

// Without this, one snapshot a day grows forever: thousands of records saved on the phone
// (which caps this storage at about 5MB) and uploaded on every change. The graph doesn't
// need that much detail far back, so beyond SNAPSHOT_DAILY_DAYS only the newest snapshot
// of each 7-day stretch is kept. Recent records aren't touched.
const SNAPSHOT_DAILY_DAYS = 730;

function pruneSnapshots(list) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - SNAPSHOT_DAILY_DAYS);
    const cutoffDate = localISODate(cutoff);
    const weekOf = s => Math.floor(Date.parse(s.date + 'T00:00:00Z') / (7 * 24 * 60 * 60 * 1000));
    const kept = [];
    list.forEach(s => {
        const previous = kept[kept.length - 1];
        // An old record replaces the one before it when they fall in the same week.
        if (s.date < cutoffDate && previous && previous.date < cutoffDate && weekOf(previous) === weekOf(s)) kept[kept.length - 1] = s;
        else kept.push(s);
    });
    return kept;
}

// The daily summary: once a day, when the app opens, a short message with how your net worth
// changed since the last record. Compares like-for-like, so a new bank doesn't count as a gain.
// (Setting: "Daily summary" on the Account screen. Real push notifications need a server.)
function showDailySummary() {
    const today = localISODate(new Date());
    if (!USER_SETTINGS.notifications || SAVED.lastSummaryDate === today || !ACCOUNTS.length) return;
    const { records } = getRecordsInWindow('All Time');
    if (records.length < 2) return;
    const latest = records[records.length - 1], previous = records[records.length - 2];
    const kept = accountsInBoth(previous, latest);
    const from = getRecordTotal(previous, activeCurrency, kept), to = getRecordTotal(latest, activeCurrency, kept);
    if (from === null || to === null || to === from) return;
    SAVED.lastSummaryDate = today;
    saveData();
    // With balances hidden (in public), the toast says which way, not how much.
    const amount = amountsHidden() ? '' : formatCurrency(Math.abs(to - from), activeCurrency) + ' ';
    showToast('Net worth ' + (to > from ? 'up ' : 'down ') + amount + 'since ' + formatGraphDate(previous.t, true));
}
