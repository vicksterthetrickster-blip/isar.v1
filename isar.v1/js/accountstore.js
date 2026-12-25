// @ts-check
// accountstore.js — what an account is, how a new one is made, and how your accounts are saved.
//
// Every place that creates an account (adding one by hand, a connected bank or broker) uses
// makeAccount(), and saving copies exactly the fields in ACCOUNT_FIELDS. So a new field only has
// to be added here once: before, the list of fields to save was typed out by hand in connect.js,
// and a field missing from it was silently lost on the next reload.

/**
 * One account in ACCOUNTS. Balances are in the account's own currency; debts are negative.
 * @typedef {Object} Account
 * @property {string} id
 * @property {string} name
 * @property {number} balance
 * @property {number} [balanceAt]           when the balance was last read from the bank or typed in (ms)
 * @property {string} currency
 * @property {string} [bankName]
 * @property {string} [type]
 * @property {string} [letter]
 * @property {string} [color]
 * @property {string} [addedDate]           YYYY-MM-DD
 * @property {Array<{date: string, balance: number, time?: string, fromTransactions?: boolean}>} [history]
 * @property {string} [historySource]       'bank' | 'manual' | 'mock'
 * @property {string} [group]               'cash' | 'investments' | 'assets' | 'debts'
 * @property {string} [kind]
 * @property {string} [linkedTo]
 * @property {Array<Object>} [holdings]
 * @property {string} [holdingsSource]
 * @property {string} [provider]
 * @property {string} [bankAccountId]
 * @property {string} [logoUrl]
 * @property {string} [connectionId]
 * @property {string} [bankCountry]
 * @property {string} [parentName]
 * @property {string} [currencyFixed]
 * @property {Array<{id?: string, date: string, amount: number, category?: string}>} [transactions]
 * @property {number} [txFetchedAt]          when transactions were last read (ms)
 * @property {number} [txCompleteAt]         when the bank last sent a COMPLETE list (ms)
 * @property {boolean} [txTruncated]         the last list was cut short by the server
 * @property {string} [txPartialFrom]        YYYY-MM-DD: earliest day a cut-short list may have added to
 * @property {string} [txWholeFrom]          YYYY-MM-DD: the list may have gaps before this day (past balances stop there)
 * @property {number} [txRecheckedAt]        when the 2-year re-read for transactions without a currency was tried (ms)
 * @property {string} [txError]
 * @property {string} [txCoveredFrom]        YYYY-MM-DD
 * @property {string} [balanceType]
 * @property {{date: string, balance: number, total: number}} [anchorDay]
 * @property {{status: string|null, asOf: number|null, retrievedAt: number|null}} [bankFeed]  how fresh the bank's data is (bankconnect.js)
 * @property {boolean} [userLinked]
 */

// The fields saved on this device and online. Anything else on an account isn't kept.
const ACCOUNT_FIELDS = [
    'id', 'bankName', 'name', 'type', 'letter', 'color', 'balance', 'balanceAt', 'currency',
    'addedDate', 'history', 'historySource',
    'group', 'kind', 'linkedTo',
    'holdings', 'holdingsSource',                       // investments only (holdings.js)
    'provider', 'bankAccountId', 'logoUrl',             // connected banks only (bankconnect.js)
    'connectionId', 'bankCountry',                      // which bank login; groups a bank's accounts (accounts.js)
    'parentName', 'currencyFixed',                      // card it belongs to; a currency you set yourself
    'transactions', 'txFetchedAt', 'txCompleteAt', 'txTruncated', 'txError',
    'txCoveredFrom', 'balanceType', 'anchorDay',        // past balances from transactions (bankconnect.js)
    'txPartialFrom', 'txWholeFrom', 'txRecheckedAt',    // cut-short lists (bankconnect.js, fix 3)
    'bankFeed'                                          // how fresh the bank's data is (bankconnect.js)
];

/**
 * A new account of yours. `fields` needs at least id, name, balance and currency; the rest
 * gets the usual starting values: a letter from the name, today as the day it was added, a
 * history that starts today at its balance, and now as the time that balance was read.
 * @param {Partial<Account> & {id: string, name: string, balance: number, currency: string}} fields
 * @returns {Account}
 */
function makeAccount(fields) {
    const addedDate = fields.addedDate || localISODate(new Date());
    return Object.assign({
        letter: (Array.from(fields.name)[0] || '?').toUpperCase(),
        color: '#1E1E24',
        addedDate: addedDate,
        history: [{ date: addedDate, time: currentTimeHHMM(), balance: fields.balance }],
        balanceAt: Date.now(),
        userLinked: true
    }, fields);
}

// Your own accounts as they're saved: exactly the ACCOUNT_FIELDS (sample accounts never are).
// Also what "Download my data" exports (dataprivacy.js).
function accountsForSaving() {
    const accounts = /** @type {Account[]} */ (/** @type {unknown} */ (ACCOUNTS));
    return accounts.filter(a => a.userLinked).map(a => {
        /** @type {Record<string, unknown>} */
        const copy = {};
        ACCOUNT_FIELDS.forEach(field => { copy[field] = a[/** @type {keyof Account} */ (field)]; });
        return copy;
    });
}

// Saves your own accounts (sample accounts are never saved).
function saveLinkedAccounts() {
    SAVED.linkedAccounts = accountsForSaving();
    saveData();
}

// Everything that shows accounts, redrawn after one is added or removed.
function refreshAfterAccountChange() {
    recordDailySnapshot();
    refreshSetup();
    renderAccounts();
    renderConnectTab();
    renderPortfolioValue();
    renderGraph();
    renderCurrencyMenu();
    refreshActiveTab();
    const count = document.getElementById('profile-linked-count');
    if (count) count.innerText = ACCOUNTS.length + ' accounts';
}
