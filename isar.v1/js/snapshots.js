// snapshots.js — records one net-worth snapshot per day, so history builds up over time.
//
// A snapshot has exactly the same shape as a HISTORY record:
//   { date: 'YYYY-MM-DD', balances: { accountId: native balance }, rates: { AUD: 1, USD: ... } }
// Saved in SAVED.snapshots (localStorage). Opening the app several times in one
// day overwrites that day's snapshot, so each day keeps its latest numbers.
//
// With real bank connections, the backend would record these instead (once a day
// after syncing with the bank, even when the app is closed) and the app would load
// them from the server in this same shape.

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
