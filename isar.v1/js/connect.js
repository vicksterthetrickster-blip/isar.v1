// connect.js — Connect tab: bank search, linking banks, linked/suggested lists.

// Live Bank Search
// Bank search: only matches from the START of the name, the start of a word in
// the name, never from the middle of a word.
// Results are ranked by how well they match, best first, and re-sorted on every keystroke.
function bankMatchRank(bank, query) {
    const name = bank.name.toLowerCase();
    const words = name.split(/[\s\-.]+/).filter(Boolean);
    if (name === query) return 0;                                   // exact name
    if (name.startsWith(query)) return 1;                           // name starts with it
    if (words.some(w => w === query)) return 2;                     // a whole word matches
    if (words.some(w => w.startsWith(query))) return 3;             // a word starts with it
    const kindWords = KIND_SEARCH_WORDS[bank.kind] || [];
    if (query.length >= 3 && kindWords.some(w => w.startsWith(query))) return 4;   // its category, e.g. "crypto"
    return -1;                                                      // no match
}

// Wraps the typed letters in the bank name in green so it's clear why each result matched.
// `name` is the plain name: each piece is escaped here, so the match positions stay right.
function highlightBankName(name, query) {
    const lower = name.toLowerCase();
    let idx = lower.startsWith(query) ? 0 : -1;
    if (idx === -1) {
        const re = /[\s\-.]+/g;
        let m;
        while ((m = re.exec(lower)) !== null) {
            const start = m.index + m[0].length;
            if (lower.startsWith(query, start)) { idx = start; break; }
        }
    }
    if (idx === -1) return escapeHTML(name);
    return escapeHTML(name.slice(0, idx)) +
        '<span style="color: #00FF85;">' + escapeHTML(name.slice(idx, idx + query.length)) + '</span>' +
        escapeHTML(name.slice(idx + query.length));
}

function filterBanks() {
    const query = document.getElementById('bank-search').value.trim().toLowerCase();
    const resultsBox = document.getElementById('bank-results');

    if (!query) {
        resultsBox.style.display = 'none';
        return;
    }

    // Real banks you can connect come first; the rest are added by typing the balance.
    const connectable = connectableBankMatches(query, filterBanks);
    const filtered = searchBanks(query);

    if (!connectable.length && !filtered.length) {
        resultsBox.innerHTML = '<div style="padding: 12px 14px; font-size: 13px; color: #8A8A93;">Nothing matches your search</div>';
        resultsBox.style.display = 'block';
        return;
    }

    resultsBox.innerHTML = connectable.map(x => `
        <div class="bank-result" role="button" tabindex="0" data-index="${x.index}" onclick="startSearchedBankConnect(Number(this.dataset.index))">
            <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                ${connectableBankIcon(x.bank, 28)}
                <span style="font-size: 14px; font-weight: 600; color: #fff;">${highlightBankName(x.bank.name, query)}<span style="display: block; font-size: 11px; font-weight: 500; color: #8A8A93;">Updates by itself · read-only</span></span>
            </div>
            <span style="font-size: 12px; color: #00FF85; font-weight: 600;">Connect</span>
        </div>
    `).join('') + filtered.map(b => `
        <div class="bank-result" role="button" tabindex="0" data-index="${topBanks.indexOf(b)}" onclick="promptConnect(Number(this.dataset.index))">
            <div style="display: flex; align-items: center; gap: 10px;">
                ${bankIconHTML(b, 28)}
                <span style="font-size: 14px; font-weight: 600; color: #fff;">${highlightBankName(b.name, query)}<span style="display: block; font-size: 11px; font-weight: 500; color: #8A8A93;">Enter the balance yourself</span></span>
            </div>
            <span style="font-size: 12px; color: ${isBankLinked(b.name) ? '#8A8A93' : '#00FF85'}; font-weight: 600;">${isBankLinked(b.name) ? 'Added ✓' : 'Add'}</span>
        </div>
    `).join('');
    resultsBox.scrollTop = 0;
    resultsBox.style.display = 'block';
}

// Banks, brokers and exchanges matching a (lower-case) search, best match first.
function searchBanks(query) {
    return topBanks
        .map(b => ({ bank: b, rank: bankMatchRank(b, query) }))
        .filter(x => x.rank >= 0)
        .sort((a, b) => a.rank - b.rank || a.bank.name.length - b.bank.name.length || a.bank.name.localeCompare(b.bank.name))
        .map(x => x.bank);
}

// --- Connect tab: suggested banks, banks added by hand, and remembering them ---
// Suggested banks depend on the home (display) currency: banks people with that currency
// most likely use. Names must match topBanks in data.js.
const BANKS_BY_CURRENCY = {
    AUD: ['Commonwealth Bank', 'Westpac', 'ANZ Bank', 'National Australia Bank'],
    USD: ['JPMorgan Chase', 'Bank of America', 'Wells Fargo', 'Citigroup'],
    GBP: ['Monzo', 'Barclays', 'HSBC Holdings', 'Lloyds Banking Group', 'NatWest Group'],
    EUR: ['BNP Paribas', 'Banco Santander', 'Deutsche Bank', 'BBVA', 'Rabobank'],
    CAD: ['Toronto-Dominion Bank', 'Scotiabank', 'Quebec National Bank'],
    JPY: ['Mitsubishi UFJ Financial Group', 'Nomura Holdings'],
    CNY: ['Industrial and Commercial Bank of China', 'China Construction Bank', 'Bank of China', 'Agricultural Bank of China'],
    HKD: ['HSBC Holdings', 'Standard Chartered', 'Bank of China'],
    SGD: ['Standard Chartered', 'HSBC Holdings', 'Citigroup'],
    CHF: ['UBS Group'],
    SEK: ['Nordea'], NOK: ['Nordea'], DKK: ['Nordea']
};
const DEFAULT_SUGGESTED_BANKS = ['HSBC Holdings', 'JPMorgan Chase', 'Citigroup', 'Standard Chartered'];
const INVESTMENTS_BY_CURRENCY = {
    AUD: ['CommSec', 'Stake', 'Swyftx', 'Interactive Brokers'],
    USD: ['Fidelity', 'Charles Schwab', 'Robinhood', 'Coinbase'],
    GBP: ['Hargreaves Lansdown', 'Trading 212', 'eToro', 'Coinbase']
};
const DEFAULT_SUGGESTED_INVESTMENTS = ['Interactive Brokers', 'eToro', 'Coinbase', 'Binance'];

function suggestedInvestmentsFor(code) {
    return (INVESTMENTS_BY_CURRENCY[code] || DEFAULT_SUGGESTED_INVESTMENTS).filter(n => !isBankLinked(n)).map(findBank);
}

// Up to `limit` suggested banks for a currency that the user hasn't linked yet.
function suggestedBanksFor(code, limit) {
    return (BANKS_BY_CURRENCY[code] || DEFAULT_SUGGESTED_BANKS)
        .filter(n => !isBankLinked(n))
        .map(findBank)
        .slice(0, limit || 4);
}

function findBank(name) {
    return topBanks.find(b => b.name === name) || { name: name, code: name[0], color: '#1E1E24' };
}

function isBankLinked(name) {
    return ACCOUNTS.some(a => a.userLinked && a.bankName === name);
}

function renderConnectTab() {
    renderManualLists();
    const linked = ACCOUNTS.filter(a => a.userLinked);
    document.getElementById('linked-section').style.display = linked.length ? 'flex' : 'none';
    document.getElementById('linked-list').innerHTML = linked.map(a =>
        '<div class="account-row" style="margin-bottom: 0;">' +
            '<div style="display: flex; align-items: center; gap: 10px; min-width: 0;">' +
                bankIconHTML(a, 32) +
                '<div style="min-width: 0;"><div style="font-size: 14px; font-weight: 600;">' + escapeHTML(a.name) + '</div>' +
                '<div style="font-size: 12px; color: #8A8A93;">' + formatAccountBalance(a) + '</div></div>' +
            '</div>' +
            '<button class="interactive-btn" data-id="' + escapeHTML(a.id) + '" aria-label="Remove ' + escapeHTML(a.name) + '" onclick="removeLinkedAccount(this.dataset.id)" style="background: #1E1E24; color: #FF4D6D; border: 1px solid #27272A; padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 600;">Remove</button>' +
        '</div>'
    ).join('');

    const suggestions = suggestedBanksFor(activeCurrency, 3).concat(suggestedInvestmentsFor(activeCurrency).slice(0, 2));
    document.getElementById('suggested-section').style.display = suggestions.length ? 'flex' : 'none';
    document.getElementById('connect-container').innerHTML = suggestions.map(b =>
        '<div class="account-row" style="margin-bottom: 0;">' +
            '<div style="display: flex; align-items: center; gap: 10px;">' + bankIconHTML(b, 32) +
            '<span style="font-size: 14px; font-weight: 600;">' + escapeHTML(b.name) + '</span></div>' +
            '<button class="interactive-btn" data-index="' + topBanks.indexOf(b) + '" aria-label="Link ' + escapeHTML(b.name) + '" onclick="linkSuggestedBank(Number(this.dataset.index))" style="background: #1E1E24; color: #fff; border: 1px solid #27272A; padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 600;">+ Link</button>' +
        '</div>'
    ).join('');
}

// The real bank (from the provider's list for your country, bankconnect.js) that a suggested
// bank from topBanks matches by name: the same name, or a name that starts with it. Null if
// it can't be connected: the demo, signed out, offline, or not on the list.
async function connectableBankFor(bank) {
    if (!getSession() || getSession().demo) return null;
    try {
        const banks = await fetchBankList(bankConnectCountry);
        const name = bank.name.toLowerCase();
        return banks.find(b => b.name.toLowerCase() === name) || banks.find(b => b.name.toLowerCase().startsWith(name)) || null;
    } catch (e) {
        return null;
    }
}

// "+ Link" on a suggested bank (Add tab and setup): the real read-only connection when the bank
// can be connected, otherwise the "add by hand" form for its balance.
async function linkSuggestedBank(bankIndex) {
    const bank = topBanks[bankIndex];
    if (!bank) return;
    const real = await connectableBankFor(bank);
    if (real) connectToBank(real);
    else promptConnect(bankIndex);
}

// Where a new account's past comes from. With sample data on, it gets made-up history
// ('mock'); with your own data, history starts on the day you add it ('manual').
// A real bank provider would supply real history here instead.
function startingHistory(balance, addedDate) {
    return USER_SETTINGS.showSampleData
        ? { history: generateMockAccountHistory(balance, addedDate), historySource: 'mock' }
        : { history: [{ date: addedDate, time: currentTimeHHMM(), balance: balance }], historySource: 'manual' };
}

// Applies changes to one of the user's accounts. `changes` can hold any of:
// balance (a new balance, recorded in the account's history for today), name, type.
// Sample accounts are read-only, so they're ignored.
function updateLinkedAccount(id, changes) {
    const account = ACCOUNTS.find(a => a.id === id && a.userLinked);
    if (!account) return;
    if (typeof changes.name === 'string' && changes.name.trim()) {
        account.name = changes.name.trim();
        account.letter = Array.from(account.name)[0].toUpperCase();
    }
    if (typeof changes.type === 'string' && changes.type.trim()) account.type = changes.type.trim();
    if (typeof changes.linkedTo === 'string') account.linkedTo = changes.linkedTo || undefined;
    // Connected accounts only: correct a currency the bank labels wrongly. Only the label changes
    // (the bank's numbers were always in the real currency), and syncs keep it (bankconnect.js).
    if (typeof changes.currencyFixed === 'string' && account.bankAccountId && CURRENCY_META[changes.currencyFixed]) {
        account.currencyFixed = changes.currencyFixed;
        account.currency = changes.currencyFixed;
    }
    if (typeof changes.balance === 'number' && isFinite(changes.balance)) {
        account.balance = changes.balance;
        const today = localISODate(new Date());
        const history = account.history;
        const last = history[history.length - 1];
        if (last && last.date === today) Object.assign(last, { balance: changes.balance, time: currentTimeHHMM() });
        else history.push({ date: today, time: currentTimeHHMM(), balance: changes.balance });
    }
    saveLinkedAccounts();
    refreshAfterAccountChange();
    if (openAccountId === id) renderAccountDetail();
}

// ===== MOCK DATA: replaced by the bank provider later =====
// A real provider (TrueLayer, GoCardless, Plaid) returns an account's past balances
// or transactions. Until then this invents a believable weekly history, back to the
// start of the sample HISTORY, that ends exactly at the balance the user typed in.
// Returns [{ date: 'YYYY-MM-DD', balance }] oldest first, in the account's own currency.
function generateMockAccountHistory(balance, addedDate) {
    const start = Date.parse(((typeof HISTORY !== 'undefined' && HISTORY.length) ? HISTORY[0].date : addedDate) + 'T00:00:00Z');
    const day = new Date(addedDate + 'T00:00:00Z');
    const history = [];
    let value = balance;
    do {
        history.unshift({ date: day.toISOString().slice(0, 10), balance: Math.round(value * 100) / 100 });
        value = Math.max(0, value * (1 - (Math.random() * 0.04 - 0.012)));   // a week earlier: usually a little lower
        day.setUTCDate(day.getUTCDate() - 7);
    } while (Date.parse(history[0].date + 'T00:00:00Z') > start);    // reach back to (or just before) the start
    return history;
}

// Banks linked before addedDate/history existed get them once, then they're saved.
// The link time is read back from the id ('linked-' + time in base 36).
function upgradeLinkedAccounts() {
    let changed = false;
    ACCOUNTS.filter(a => a.userLinked).forEach(a => {
        if (!a.addedDate) {
            const created = parseInt(String(a.id).replace('linked-', ''), 36);
            a.addedDate = localISODate(isNaN(created) ? new Date() : new Date(created));
            changed = true;
        }
        if (!Array.isArray(a.history)) {
            Object.assign(a, startingHistory(a.balance, a.addedDate));
            changed = true;
        }
        if (!a.historySource) { a.historySource = 'mock'; changed = true; }   // banks linked before this existed got mock history
    });
    if (changed) saveLinkedAccounts();
}

function addLinkedAccount(bankName, balance, currency) {
    const bank = findBank(bankName);
    const addedDate = localISODate(new Date());
    ACCOUNTS.push(makeAccount(Object.assign({
        id: 'linked-' + Date.now().toString(36),
        bankName: bank.name,
        name: bank.name,
        type: 'Linked Account',
        letter: bank.name[0],
        color: bank.color,
        balance: balance,
        currency: currency,
        addedDate: addedDate
    }, startingHistory(balance, addedDate))));
    saveLinkedAccounts();
    refreshAfterAccountChange();
}

function removeLinkedAccount(id) {
    const account = ACCOUNTS.find(a => a.id === id && a.userLinked);
    if (!account) return;
    showConfirmDialog('Remove ' + account.name + '?', 'Its balance and history will be removed from Isar.', 'Remove', () => {
        const idx = ACCOUNTS.indexOf(account);
        if (idx === -1) return;
        ACCOUNTS.splice(idx, 1);
        if (openAccountId === id) closeAccount();
        saveLinkedAccounts();
        refreshAfterAccountChange();
    });
}

// For a real account this clears the ONLINE copy too — otherwise the online copy would quietly
// come back (or worse, the next change would upload an empty bundle over it on every device).
// The demo only ever lives on this device, so it just clears that.
function resetSavedData() {
    const real = getSession() && !getSession().demo;
    showConfirmDialog('Clear all saved data?',
        real ? 'Accounts, history and settings are deleted from your Isar account — on every device. This can\'t be undone.'
             : 'Linked banks, history and settings go back to the defaults.',
        'Clear', async () => {
        if (real) {
            if (!SUPABASE_CLIENT) return showToast('You\'re offline — try again when you\'re connected');
            // Stop any upload that's waiting, then delete your row online.
            if (cloudUploading) await cloudUploading;
            clearTimeout(cloudUploadTimer);
            try {
                const { error } = await SUPABASE_CLIENT.from(CLOUD_TABLE).delete().eq('user_id', getSession().userId);
                if (error) throw error;
            } catch (e) {
                console.warn('Could not clear the online copy:', e);
                return showToast('Couldn\'t clear your account data — check your connection');
            }
            try { localStorage.removeItem(CLOUD_META_KEY); } catch (e) {}
            removeDataFromBefore();     // old pretend-sign-in copies on this device go too (cloud.js)
        }
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
        location.reload();
    });
}

// --- Add by hand: a bank's balance typed in yourself ---
// For banks Isar can't connect (yet): you type the balance and currency, and update it whenever
// you like. Nothing is fetched from the bank, and the wording says so.
let selectedBankName = '';
const MODAL_BUTTON_STYLE = 'flex: 1; border: none; border-radius: 12px; padding: 12px; font-size: 14px; cursor: pointer; ';

// `bankIndex` is the bank's position in topBanks (avoids putting names inside onclick strings).
function promptConnect(bankIndex) {
    const bank = topBanks[bankIndex];
    if (!bank) return;
    selectedBankName = bank.name;
    document.getElementById('bank-results').style.display = 'none';
    document.getElementById('bank-search').value = '';
    const name = escapeHTML(bank.name);
    const icon = '<div style="margin: 0 auto;">' + bankIconHTML(bank, 48) + '</div>';

    if (isBankLinked(bank.name)) {
        openModal(icon +
            '<div>' +
                '<h3 id="modal-heading" style="font-size: 16px; font-weight: 700; color: #fff; margin-bottom: 4px;">' + name + ' is already added</h3>' +
                '<p style="font-size: 13px; color: #A1A1AA; line-height: 1.4;">You can remove it from "Your accounts" on the Add tab.</p>' +
            '</div>' +
            '<button onclick="closeModalAndReset()" style="' + MODAL_BUTTON_STYLE + 'background: #27272A; color: #fff; font-weight: 600;">OK</button>');
        return;
    }
    openModal(icon +
        '<div>' +
            '<h3 id="modal-heading" style="font-size: 16px; font-weight: 700; color: #fff; margin-bottom: 4px;">Add ' + name + ' by hand</h3>' +
            '<p style="font-size: 13px; color: #A1A1AA; line-height: 1.4;">Enter its current balance. Isar doesn\'t connect to ' + name + ', so you update the balance yourself whenever you like.</p>' +
        '</div>' +
        // Balance and currency on separate full-width rows: side by side, the long currency
        // names made the picker so wide that the balance box got squashed.
        '<div style="display: flex; flex-direction: column; gap: 8px;">' +
            '<input id="link-balance" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" aria-label="Current balance" style="width: 100%; background: #121216; border: 1px solid #27272A; border-radius: 12px; padding: 14px; color: #fff; font-size: 18px; font-weight: 700; outline: none;">' +
            '<select id="link-currency" aria-label="Currency" style="width: 100%; background: #121216; border: 1px solid #27272A; border-radius: 12px; padding: 12px; color: #fff; font-size: 14px;">' + currencyOptionsHTML(activeCurrency) + '</select>' +
        '</div>' +
        '<p id="link-error" role="alert" style="display: none; font-size: 12px; color: #FF4D6D; margin-top: -6px;">Enter a balance of 0 or more.</p>' +
        '<div style="display: flex; gap: 10px;">' +
            '<button onclick="closeModalAndReset()" style="' + MODAL_BUTTON_STYLE + 'background: #27272A; color: #fff; font-weight: 600;">Cancel</button>' +
            '<button onclick="finishLinking()" style="' + MODAL_BUTTON_STYLE + 'background: #00FF85; color: #000; font-weight: 700;">Add</button>' +
        '</div>');
}

function finishLinking() {
    const raw = document.getElementById('link-balance').value.trim();
    const balance = Number(raw);
    if (raw === '' || !isFinite(balance) || balance < 0) {
        document.getElementById('link-error').style.display = 'block';
        return;
    }
    const currency = document.getElementById('link-currency').value;
    addLinkedAccount(selectedBankName, Math.round(balance * 100) / 100, currency);
    closeModalAndReset();
    showToast(selectedBankName + ' added');
}
