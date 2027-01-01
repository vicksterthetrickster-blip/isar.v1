// accounts.js — Accounts tab list and the account detail screen.

// --- Render everything that shows an account balance from ACCOUNTS ---
// Native-currency display of an account balance (symbol + amount + currency code).
function formatAccountBalance(account) {
    return formatAmount(account.balance, account.currency);
}

// "$5,300.00 AUD", with the minus sign before the symbol for debts: "−$5,300.00 AUD". The code is
// added because many currencies share a symbol ($); a few show it already ("CHF 120.00").
// The number itself comes from formatCurrency (util.js): local style, the currency's own decimals.
// `sign`: 'always' for a change ("+$12.00 AUD"), as for formatCurrency.
function formatAmount(amount, code, wholeNumber, maxDigits, sign) {
    const text = formatCurrency(amount, code, { whole: wholeNumber, maxDigits: maxDigits, sign: sign });
    return text === NO_AMOUNT || text === HIDDEN_AMOUNT || text.includes(code) ? text : text + ' ' + code;
}

// "≈ $58,366 AUD": the balance in the currency chosen on the net worth card.
// Empty when the account is already in that currency.
function formatConvertedBalance(account) {
    if (account.currency === activeCurrency) return '';
    const value = convertFromBase(convertToBase(account.balance, account.currency), activeCurrency);
    return '≈ ' + formatAmount(value, activeCurrency, true);
}

// --- How fresh each balance is ---
// Connected accounts update by themselves, so one whose balance is more than a day old gets an
// amber dot: the bank may need approving again, or its last reads failed. Accounts you update by
// hand say when you last did, without the dot: weeks between updates is normal for a house.
const STALE_BALANCE_MS = 24 * 60 * 60 * 1000;

// When an account's balance was last read from the bank or typed in (ms), or null if unknown.
// Accounts saved before balanceAt existed use their newest history point until the next read.
function balanceTime(account) {
    if (typeof account.balanceAt === 'number' && isFinite(account.balanceAt)) return account.balanceAt;
    const seen = (Array.isArray(account.history) ? account.history : []).filter(h => h && !h.fromTransactions && typeof h.date === 'string');
    const last = seen[seen.length - 1];
    if (!last) return null;
    const time = Date.parse(last.date + 'T' + (/^\d\d:\d\d$/.test(last.time || '') ? last.time : '00:00') + ':00');
    return isNaN(time) ? null : time;
}

function isBalanceStale(account, now) {
    const time = balanceTime(account);
    return !!account.bankAccountId && time !== null && now - time > STALE_BALANCE_MS;
}

// The oldest balance among `accounts` (a total is only as fresh as its oldest part), or null.
function oldestBalance(accounts, now) {
    const times = accounts.map(balanceTime).filter(t => t !== null);
    if (!times.length) return null;
    return { time: Math.min(...times), stale: accounts.some(a => isBalanceStale(a, now)) };
}

function staleDotHTML() {
    return '<span class="stale-dot" role="img" aria-label="More than a day old" title="More than a day old"></span>';
}

// What the freshness line says for the oldest of `accounts` (20 Dec), as { row, total }, or null:
//   "Bank data from 15 Dec"   the provider says when the bank last refreshed the balance
//                             (BankSync's balanceAsOf). This is the age of the DATA.
//   "Checked 5m ago · transactions to 24 Dec"
//                             BankSync without that date: Isar asked 5 minutes ago, but BankSync
//                             may have answered with old data, so it doesn't claim "updated".
//                             The newest transaction's day shows how far its data really goes.
//   "Updated 5m ago"          everything else: Enable Banking reads the bank live; typed-in
//                             accounts were updated by you.
// It used to say "Updated just now" whenever a read worked, even with 9-day-old BankSync data.
function freshnessWords(accounts, now) {
    let oldest = null;
    accounts.forEach(a => {
        const asOf = bankDataAsOf(a);
        const time = asOf !== null ? asOf : balanceTime(a);
        if (time !== null && (!oldest || time < oldest.time)) oldest = { time: time, dated: asOf !== null, banksync: a.provider === 'banksync' };
    });
    if (!oldest) return null;
    if (oldest.dated) {
        const when = now - oldest.time < 24 * 60 * 60 * 1000 ? formatTimeAgo(oldest.time, now) : localDayLabel(oldest.time);
        return { row: 'Bank data from ' + when, total: 'Bank data from ' + when };
    }
    const ago = formatTimeAgo(oldest.time, now);
    // BankSync without a date (31 Dec): "Checked" is only when Isar asked, so the row also says how
    // far its transactions go, which shows a stuck transaction sync at a glance.
    const newest = accounts.map(newestTransactionDay).filter(Boolean).sort().pop();
    const upTo = newest ? ' · transactions to ' + formatGraphDate(Date.parse(newest + 'T00:00:00Z'), true) : '';
    return oldest.banksync
        ? { row: 'Checked ' + ago + upTo, total: 'Bank balances checked ' + ago }
        : { row: 'Updated ' + ago, total: 'Bank balances updated ' + ago };
}

// The first red warning among `accounts` (bankDataWarnings, bankconnect.js), or null.
function firstBankDataWarning(accounts, now) {
    for (const a of accounts) {
        const warning = bankDataWarnings(a, now)[0];
        if (warning) return warning;
    }
    return null;
}

// The small line under an account row: "Updated 2h ago", or a "Sample" chip for sample accounts.
// When the bank's data looks old it's a red warning instead ("Not updating since 15 Dec").
function rowFreshnessHTML(accounts) {
    if (!accounts[0].userLinked) return '<span class="sample-chip">Sample</span>';
    const now = Date.now();
    const warning = firstBankDataWarning(accounts, now);
    if (warning) return '<div class="row-fresh row-stale">' + escapeHTML(warning.short) + '</div>';
    const oldest = oldestBalance(accounts, now);
    const words = freshnessWords(accounts, now);
    if (!oldest || !words) return '';
    return '<div class="row-fresh">' + (oldest.stale ? staleDotHTML() : '') + words.row + '</div>';
}

// `insideBank`: listed on its bank's screen, where several accounts may share the bank's name
// (Revolut sends no names), so those show their currency instead: "EUR account".
function accountRowHTML(account, insideBank) {
    const converted = formatConvertedBalance(account);
    const name = !insideBank ? account.name
        : account.parentName ? account.currency                                  // one currency of a card
        : account.name === account.bankName ? account.currency + ' account' : account.name;
    return '<div class="account-row" role="button" tabindex="0" data-id="' + escapeHTML(account.id) + '" onclick="openAccount(this.dataset.id)">' +
        '<div style="display: flex; align-items: center; gap: 12px; min-width: 0;">' +
            bankIconHTML(account, 36) +
            '<div><div style="font-size: 0.875rem; font-weight: 600;">' + escapeHTML(name) + '</div>' +
            '<div style="font-size: 0.75rem; color: #8A8A93;">' + escapeHTML(account.type) + '</div>' + rowFreshnessHTML([account]) + '</div>' +
        '</div>' +
        '<div style="display: flex; align-items: center; gap: 8px;">' +
            '<div style="text-align: right;">' +
                '<div class="amount" style="font-size: 0.875rem; font-weight: 700;">' + formatAccountBalance(account) + '</div>' +
                (converted ? '<div class="amount" style="font-size: 0.75rem; color: #8A8A93; margin-top: 2px;">' + converted + '</div>' : '') +
            '</div>' +
            '<span style="font-size: 1rem; color: #8A8A93;">›</span>' +
        '</div>' +
    '</div>';
}

// Your own accounts are listed first in each group (newest on top), before any sample ones.
function getAccountsInDisplayOrder() {
    const linked = ACCOUNTS.filter(a => a.userLinked).reverse();
    return linked.concat(ACCOUNTS.filter(a => !a.userLinked));
}

// --- Banks with several accounts (e.g. Revolut: one account per currency) ---
// Each account stays its own entry in ACCOUNTS, so net worth, graphs, the Globe and snapshots
// are unchanged. Only the home list folds a bank's accounts into ONE row; tapping it opens the
// bank screen with every account. A bank with one account shows that account as before.

// Which bank an account belongs to: its connection (one bank login), or for accounts saved
// before connections were recorded, its provider + bank name. Typed-in accounts have none.
function bankGroupKey(account) {
    if (!account.provider || !account.bankAccountId) return null;
    return account.connectionId || (account.provider + ':' + account.bankName);
}

function bankAccounts(key) {
    return ACCOUNTS.filter(a => bankGroupKey(a) === key);
}

// The bank's "main" currency: its country's currency (Revolut AU -> AUD) if one of its accounts
// uses it, otherwise the currency holding the most money.
const BANK_COUNTRY_CURRENCY = { AU: 'AUD', GB: 'GBP', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN' };
const EURO_COUNTRIES = ['ES', 'IE', 'LT', 'FR', 'DE', 'IT', 'PT', 'NL', 'FI', 'BE', 'AT'];

function bankMainCurrency(accounts) {
    const country = (accounts.find(a => a.bankCountry) || {}).bankCountry;
    const home = BANK_COUNTRY_CURRENCY[country] || (EURO_COUNTRIES.includes(country) ? 'EUR' : null);
    if (home && accounts.some(a => a.currency === home)) return home;
    const biggest = accounts.slice().sort((a, b) => Math.abs(convertToBase(b.balance, b.currency)) - Math.abs(convertToBase(a.balance, a.currency)))[0];
    return biggest.currency;
}

function bankTotalIn(accounts, code) {
    return accounts.reduce((sum, a) => sum + convertFromBase(convertToBase(a.balance, a.currency), code), 0);
}

// One row for the whole bank: total in its main currency, plus "≈" in the display currency.
function bankRowHTML(accounts) {
    const first = accounts[0];
    const main = bankMainCurrency(accounts);
    const converted = main === activeCurrency ? '' : '≈ ' + formatAmount(bankTotalIn(accounts, activeCurrency), activeCurrency, true);
    return '<div class="account-row" role="button" tabindex="0" data-id="' + escapeHTML(first.id) + '" onclick="openBank(this.dataset.id)">' +
        '<div style="display: flex; align-items: center; gap: 12px; min-width: 0;">' +
            bankIconHTML(first, 36) +
            '<div><div style="font-size: 0.875rem; font-weight: 600;">' + escapeHTML(first.bankName || first.name) + '</div>' +
            '<div style="font-size: 0.75rem; color: #8A8A93;">' + accounts.length + ' accounts</div>' + rowFreshnessHTML(accounts) + '</div>' +
        '</div>' +
        '<div style="display: flex; align-items: center; gap: 8px;">' +
            '<div style="text-align: right;">' +
                '<div class="amount" style="font-size: 0.875rem; font-weight: 700;">' + formatAmount(bankTotalIn(accounts, main), main) + '</div>' +
                (converted ? '<div class="amount" style="font-size: 0.75rem; color: #8A8A93; margin-top: 2px;">' + converted + '</div>' : '') +
            '</div>' +
            '<span style="font-size: 1rem; color: #8A8A93;">›</span>' +
        '</div>' +
    '</div>';
}

// A group's rows: accounts from the same bank folded together, in the place of the bank's first account.
function groupRowsHTML(list) {
    const done = new Set();
    return list.map(a => {
        const key = bankGroupKey(a);
        if (!key) return accountRowHTML(a);
        if (done.has(key)) return '';
        done.add(key);
        const same = list.filter(x => bankGroupKey(x) === key);
        return same.length > 1 ? bankRowHTML(same) : accountRowHTML(a);
    }).join('');
}

function openBank(accountId) {
    const account = ACCOUNTS.find(a => a.id === accountId);
    if (!account || !bankGroupKey(account)) return;
    openBankKey = bankGroupKey(account);
    renderBankDetail();
    document.getElementById('bank-screen').classList.add('open');
    document.getElementById('bank-content').scrollTop = 0;
}

function closeBank() {
    openBankKey = null;
    document.getElementById('bank-screen').classList.remove('open');
}

// The bank screen: its total, then every account (tap one for its own screen, graph and transactions).
function renderBankDetail() {
    if (!openBankKey) return;
    const accounts = bankAccounts(openBankKey);
    if (!accounts.length) return closeBank();          // all its accounts were removed
    const first = accounts[0];
    const main = bankMainCurrency(accounts);
    const converted = main === activeCurrency ? '' : '≈ ' + formatAmount(bankTotalIn(accounts, activeCurrency), activeCurrency, true);
    const ordered = accounts.slice().sort((a, b) => convertToBase(b.balance, b.currency) - convertToBase(a.balance, a.currency));
    document.getElementById('bank-title').innerText = first.bankName || first.name;
    document.getElementById('bank-content').innerHTML =
        '<div class="card" style="align-items: center; text-align: center; gap: 6px;">' +
            bankIconHTML(first, 56) +
            '<div style="font-size: 1rem; font-weight: 700; margin-top: 4px;">' + escapeHTML(first.bankName || first.name) + '</div>' +
            '<div style="font-size: 0.8125rem; color: #8A8A93;">' + accounts.length + (accounts.length === 1 ? ' account' : ' accounts') + ' · total in ' + main + '</div>' +
            '<div class="amount" style="font-size: 1.75rem; font-weight: 800; margin-top: 4px;">' + formatAmount(bankTotalIn(accounts, main), main) + '</div>' +
            (converted ? '<div class="amount" style="font-size: 0.8125rem; color: #8A8A93;">' + converted + '</div>' : '') +
        '</div>' +
        '<div class="group-head"><span>Accounts</span><span></span></div>' +
        bankAccountListHTML(ordered) +
        ((first.provider === 'banksync' || first.provider === 'snaptrade') && first.connectionId ? bankRawButtonHTML(first.connectionId, first.provider) : '');
}

// A card holding several currencies (CommBank Travel Money) shows as its own heading with its
// total, and each currency beneath it ("EUR", "CNY"). Other accounts are listed as usual.
function bankAccountListHTML(ordered) {
    const done = new Set();
    return ordered.map(a => {
        if (!a.parentName) return accountRowHTML(a, true);
        if (done.has(a.parentName)) return '';
        done.add(a.parentName);
        const purses = ordered.filter(x => x.parentName === a.parentName);
        const main = bankMainCurrency(purses);
        return '<div class="group-head" style="margin-top: 6px;"><span>' + escapeHTML(a.parentName) + ' · ' + purses.length + ' currencies</span>' +
                '<span class="amount">' + formatAmount(bankTotalIn(purses, main), main, true) + '</span></div>' +
            purses.map(p => accountRowHTML(p, true)).join('');
    }).join('');
}

function bankRawButtonHTML(connectionId, provider) {
    return '<button class="interactive-btn" data-id="' + escapeHTML(connectionId) + '" onclick="showBankRawData(this.dataset.id)" style="' + ACCT_BTN_STYLE +
        'flex: none; width: 100%; margin-top: 12px; background: #18181B; color: #A1A1AA; border: 1px solid #27272A;">What ' +
        (provider === 'snaptrade' ? 'SnapTrade' : 'BankSync') + ' sends</button>';
}

// Rows are redrawn on their own so changing
// currency updates just the converted amounts.
// One section per group (Cash, Investments, Assets, Debts) with a subtotal in the display currency.
function renderAccountRows() {
    const ordered = getAccountsInDisplayOrder();
    document.getElementById('account-groups').innerHTML = ACCOUNT_GROUPS.map(group => {
        const list = ordered.filter(a => accountGroup(a) === group.id);
        if (!list.length) return '';
        const total = list.reduce((sum, a) => sum + convertFromBase(convertToBase(a.balance, a.currency), activeCurrency), 0);
        return '<div class="group-head"><span>' + group.label + '</span><span class="amount">' + formatAmount(total, activeCurrency, true) + '</span></div>' +
            groupRowsHTML(list);
    }).join('');
    renderBankDetail();          // an open bank screen follows new balances and currency changes
}

function renderAccounts() {
    // No accounts yet: an "Add your first account" card instead of an empty graph and list.
    const empty = !ACCOUNTS.length;
    document.getElementById('home-empty').hidden = !empty;
    document.getElementById('perf-card').hidden = empty;
    document.getElementById('accounts-section').hidden = empty;

    renderAccountRows();
}


// --- Account detail screen (opened by tapping an account row) ---
function refreshAccountViews() {
    renderAccountRows();
    if (openAccountId) renderAccountDetail();
    if (performanceOpen) renderPerformanceScreen();
    refreshActiveTab();
}

function openAccount(id) {
    const account = ACCOUNTS.find(a => a.id === id);
    if (!account) return;
    openAccountId = id;
    acctViewCurrency = account.currency;             // always starts on the account's own currency
    acctTxFilter = 'all';
    acctTxLimit = TX_PAGE_SIZE;
    document.getElementById('curr-menu').classList.remove('open');
    renderAccountDetail();
    document.getElementById('account-screen').classList.add('open');
    document.getElementById('account-content').scrollTop = 0;
}

function closeAccount() {
    openAccountId = null;
    acctViewCurrency = null;
    document.getElementById('acct-curr-menu').classList.remove('open');
    document.getElementById('account-screen').classList.remove('open');
}

function setAccountTimeframe(label) {
    accountTimeframe = label;
    renderAccountDetail();
}

function renderAccountTimeframes() {
    document.getElementById('acct-timeframes').innerHTML = ACCOUNT_TIMEFRAMES.map(pair => {
        const active = pair[1] === accountTimeframe;
        // tap-target: the buttons are about 28px tall, so they get the invisible 44px touch area (F4)
        return '<button class="interactive-btn tap-target" data-id="' + escapeHTML(pair[1]) + '" onclick="setAccountTimeframe(this.dataset.id)" style="flex: 1; padding: 6px 0; border-radius: 8px; font-size: 0.75rem; ' +
            'border: 1px solid ' + (active ? '#00FF85' : '#27272A') + '; background: ' + (active ? '#27272A' : '#18181B') + '; ' +
            'color: ' + (active ? '#00FF85' : '#fff') + '; font-weight: ' + (active ? '700' : '600') + ';">' + pair[0] + '</button>';
    }).join('');
}

// "$5,300.00 EUR": an account's balance converted into any currency, using live rates.
function formatAccountBalanceIn(account, code) {
    return formatAmount(convertFromBase(convertToBase(account.balance, account.currency), code), code);
}

function toggleAcctCurrencyMenu() {
    document.getElementById('acct-curr-menu').classList.toggle('open');
}

// Same list, same live rates, same style as the net worth card's currency menu —
// just valued against this one account's balance instead of the whole portfolio.
function renderAcctCurrencyMenu(account) {
    document.getElementById('acct-curr-label').innerText = acctViewCurrency + ' ' + CURRENCY_META[acctViewCurrency].flag;
    document.getElementById('acct-curr-items').innerHTML = Object.keys(EXCHANGE_RATES).map(code => {
        const meta = CURRENCY_META[code];
        const value = convertFromBase(convertToBase(account.balance, account.currency), code);
        const activeClass = code === acctViewCurrency ? ' active' : '';
        return `<button class="dropdown-item${activeClass}" data-id="${escapeHTML(code)}" onclick="setAcctViewCurrency(this.dataset.id)">` +
               `<span>${meta.flag} ${code}</span>` +
               `<span class="amount" style="color:#8A8A93">${formatCurrency(value, code, { whole: true })}</span>` +
               `</button>`;
    }).join('');
}

// Changes how THIS account is displayed only. It doesn't touch activeCurrency (the
// net worth card, the account rows, and every other screen are unaffected), and it
// isn't saved: reopening the account, or any account, resets to that account's own currency.
function setAcctViewCurrency(code) {
    acctViewCurrency = code;
    document.getElementById('acct-curr-menu').classList.remove('open');
    renderAccountDetail();
}

function renderAccountDetail() {
    const account = ACCOUNTS.find(a => a.id === openAccountId);
    if (!account) return;
    const code = acctViewCurrency;

    // Top card: the balance in the currency chosen for THIS account (its own by default),
    // with the native amount shown underneath whenever a different one is picked.
    const badge = document.getElementById('acct-badge');
    badge.innerHTML = bankIconHTML(account, 56);
    badge.style.background = 'transparent';
    document.getElementById('acct-title').innerText = account.name;
    document.getElementById('acct-name').innerText = account.name;
    document.getElementById('acct-type').innerText = account.type + ' · ' + account.currency;
    document.getElementById('acct-balance').innerText = formatAccountBalanceIn(account, code);
    document.getElementById('acct-converted').innerText = code === account.currency ? '' : ('Native: ' + formatAccountBalance(account));
    renderAcctCurrencyMenu(account);
    renderAcctActions(account);

    // Balance history for this account only, valued in the chosen currency
    const { points, clipped } = getAccountSeries(account, code, accountTimeframe);
    document.getElementById('acct-graph-title').innerText = graphTitle(isDebt(account) ? 'Amount owed' : isValuedByHand(account) ? 'Value' : 'Balance', accountTimeframe, clipped, points);
    document.getElementById('acct-graph-note').innerText = account.currency === code
        ? 'Shown in ' + code
        : 'Shown in ' + code + ', using each date\'s exchange rate';
    renderAccountTimeframes();
    const layout = drawGraph(points, { line: 'acct-graph-line', area: 'acct-graph-area', svg: 'acct-graph-svg', labels: 'acct-graph-labels', empty: 'acct-graph-empty', pct: 'acct-graph-pct' });
    drawAddedMarkers('acct-graph-markers', layout, getAddedMarkers([account]));
    renderAccountHoldings(account);
    renderAccountTransactions(account);

    // Details
    const debt = isDebt(account);
    const assetsAUD = getAssetsTotalAUD();
    const share = assetsAUD > 0 ? convertToBase(account.balance, account.currency) / assetsAUD * 100 : null;
    document.getElementById('acct-detail-type').innerText = account.type;
    document.getElementById('acct-detail-currency').innerText = account.currency + ' ' + CURRENCY_META[account.currency].flag;
    document.getElementById('acct-detail-share').innerText = formatPercent(share);
    document.getElementById('acct-share-row').hidden = debt;

    // A property shows its equity (value minus linked debts); a linked debt shows its property.
    const equity = getEquity(account);
    const linkedAsset = ACCOUNTS.find(a => a.id === account.linkedTo);
    document.getElementById('acct-link-row').hidden = equity === null && !linkedAsset;
    if (equity !== null) {
        document.getElementById('acct-link-label').innerText = 'Your equity';
        document.getElementById('acct-link-value').innerText = formatAmount(equity, account.currency, true);
    } else if (linkedAsset) {
        document.getElementById('acct-link-label').innerText = 'Linked to';
        document.getElementById('acct-link-value').innerText = linkedAsset.name;
    }
}

// --- Your own accounts: update balance, edit, remove ---
// Only accounts the user added can be changed; the sample accounts are read-only.
const ACCT_BTN_STYLE = 'flex: 1; border-radius: 12px; padding: 10px 0; font-size: 0.8125rem; font-weight: 700; ';

function renderAcctActions(account) {
    const el = document.getElementById('acct-actions');
    if (!account.userLinked) {
        el.innerHTML = '<div style="font-size: 0.75rem; color: #8A8A93; text-align: center;">Sample account (read-only). Turn off "Show sample data" in Account settings to use only your own accounts.</div>';
        return;
    }
    const updateLabel = isDebt(account) ? 'Update amount' : isValuedByHand(account) ? 'Update value' : 'Update balance';
    // With holdings, the balance is worked out from them (holdings.js), so it isn't typed in.
    const mainButton = hasHoldings(account)
        ? (canEditHoldings(account) ? '<button class="interactive-btn" onclick="openAddHolding()" style="' + ACCT_BTN_STYLE + 'background: #00FF85; color: #000; border: none;">Add holding</button>' : '')
        : '<button class="interactive-btn" onclick="openUpdateBalance()" style="' + ACCT_BTN_STYLE + 'background: #00FF85; color: #000; border: none;">' + updateLabel + '</button>';
    el.innerHTML = mainButton +
        '<button class="interactive-btn" onclick="openEditAccount()" style="' + ACCT_BTN_STYLE + 'background: #18181B; color: #fff; border: 1px solid #27272A;">Edit</button>' +
        '<button class="interactive-btn" onclick="removeLinkedAccount(openAccountId)" style="' + ACCT_BTN_STYLE + 'background: #18181B; color: #FF4D6D; border: 1px solid #27272A;">Remove</button>';
}

// Shows a small form in the shared pop-up (the same box the Connect flow uses).
// `title` is plain text (it's escaped here). `saveCall` is fixed code such as 'saveHolding()',
// never built from data.
function showAccountForm(title, fieldsHTML, saveCall) {
    openModal(
        '<h3 id="modal-heading" style="font-size: 1rem; font-weight: 700; color: #fff;">' + escapeHTML(title) + '</h3>' +
        fieldsHTML +
        '<p id="acct-form-error" role="alert" style="display: none; font-size: 0.75rem; color: #FF4D6D; margin-top: -6px;"></p>' +
        '<div style="display: flex; gap: 10px;">' +
            '<button onclick="closeModalAndReset()" style="flex: 1; background: #27272A; border: none; border-radius: 12px; padding: 12px; color: #fff; font-size: 0.875rem; font-weight: 600; cursor: pointer;">Cancel</button>' +
            '<button onclick="' + saveCall + '" style="flex: 1; background: #00FF85; border: none; border-radius: 12px; padding: 12px; color: #000; font-size: 0.875rem; font-weight: 700; cursor: pointer;">Save</button>' +
        '</div>');
}

// `label` is plain text (it's escaped here).
function formInputHTML(id, label, value, type) {
    return '<label style="display: flex; flex-direction: column; gap: 4px; text-align: left; font-size: 0.75rem; color: #A1A1AA;">' + escapeHTML(label) +
        '<input id="' + id + '" type="' + (type === 'money' ? 'text' : type || 'text') + '"' + (type === 'number' ? ' inputmode="decimal" min="0" step="0.01"' : type === 'money' ? ' inputmode="decimal" autocomplete="off"' : '') +
        ' value="' + escapeHTML(value) + '" class="form-input"></label>';      // same look, plus a 3:1 edge and a green focus edge (F7)
}

function showAccountFormError(message) {
    const el = document.getElementById('acct-form-error');
    el.innerText = message;
    el.style.display = 'block';
}

function openUpdateBalance() {
    const account = ACCOUNTS.find(a => a.id === openAccountId);
    if (!account) return;
    // Debts are stored as negatives, but you always type the positive amount you owe.
    const word = isDebt(account) ? 'Amount owed' : isValuedByHand(account) ? 'Value' : 'Balance';
    showAccountForm('Update ' + word.toLowerCase(),
        '<p style="font-size: 0.8125rem; color: #A1A1AA; margin-top: -8px;">Today\'s ' + word.toLowerCase() + ' of ' + escapeHTML(account.name) + ' in ' + account.currency + '. It\'s saved in its history.</p>' +
        // Rounded to what's saved (cents, or whole yen) and written so the reader reads it back unchanged
        formInputHTML('acct-form-balance', word + ' (' + account.currency + ')', numberInputValue(Math.abs(account.balance), Math.min(currencyDecimals(account.currency), 2)), 'money'),
        'saveUpdatedBalance()');
}

function saveUpdatedBalance() {
    const account = ACCOUNTS.find(a => a.id === openAccountId);
    if (!account) return closeModalAndReset();
    const typed = readMoneyInput(document.getElementById('acct-form-balance').value, { currency: account.currency, currencyFixed: true });
    if (typed.error) return showAccountFormError(typed.error);
    const rounded = Math.round(typed.amount * 100) / 100;
    updateLinkedAccount(openAccountId, { balance: isDebt(account) ? -rounded : rounded });
    closeModalAndReset();
}

function openEditAccount() {
    const account = ACCOUNTS.find(a => a.id === openAccountId);
    if (!account) return;
    const linkable = MANUAL_KINDS[account.kind] && MANUAL_KINDS[account.kind].linkable;
    const properties = ACCOUNTS.filter(a => a.kind === 'property');
    // A connected account's currency can be corrected: the bank's numbers are already in the
    // real currency, only its label can be wrong (Australian banks leave it out, which means "AUD").
    const currencyField = account.bankAccountId
        ? '<label style="display: flex; flex-direction: column; gap: 4px; text-align: left; font-size: 0.75rem; color: #A1A1AA;">Currency (if the bank labels it wrongly)' +
            '<select id="acct-form-currency" class="form-select">' +
                Object.keys(CURRENCY_META).map(code => '<option value="' + code + '"' + (code === account.currency ? ' selected' : '') + '>' + CURRENCY_META[code].flag + ' ' + code + '</option>').join('') +
            '</select></label>'
        : '<p style="font-size: 0.75rem; color: #8A8A93; margin-top: -6px;">Currency can\'t be changed, because the history is stored in ' + account.currency + '. To change it, remove the account and add it again.</p>';
    showAccountForm('Edit account',
        formInputHTML('acct-form-name', 'Name', account.name) +
        formInputHTML('acct-form-type', 'Type (e.g. Savings, Checking)', account.type) +
        (linkable && properties.length ? linkSelectHTML(properties, account.linkedTo || '') : '') +
        currencyField,
        'saveEditedAccount()');
}

function saveEditedAccount() {
    const name = document.getElementById('acct-form-name').value.trim();
    const type = document.getElementById('acct-form-type').value.trim();
    if (!name) return showAccountFormError('Enter a name.');
    const link = document.getElementById('manual-link');
    const changes = link ? { name: name, type: type, linkedTo: link.value } : { name: name, type: type };
    const currency = document.getElementById('acct-form-currency');
    const account = ACCOUNTS.find(a => a.id === openAccountId);
    if (currency && account && currency.value !== account.currency) changes.currencyFixed = currency.value;
    updateLinkedAccount(openAccountId, changes);
    closeModalAndReset();
}
