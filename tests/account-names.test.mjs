// Connected account names (25 Dec 2026).
// Enable Banking's `name` for an account is the account HOLDER's full name, and Isar used it as
// the account's name: an imagin account showed on Home, and on the graph ("<name> added"), under
// its owner's full name. Now an Enable Banking account is named after its bank, an account saved
// under the old name is corrected on the next sync, a name you typed yourself stays, and
// BankSync (Revolut, CommBank) names are unchanged. Names here are made up.

import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getProvider } from '../isar.v1/api/_providers.js';
import bankSync from '../isar.v1/api/bank-sync.js';
import { mockFetch, json, supabaseUsers, supabaseRows, fakeRequest, fakeResponse, setEnableBankingKeys, quietLogs } from './helpers/api.mjs';
import { loadBrowser, scriptOrder, read } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const HOLDER = 'Jane Example Sample';
const OWNER = { id: 'owner-id' };

let net = null;
let logs = null;
before(setEnableBankingKeys);
beforeEach(() => {
    process.env.ISAR_OWNER_USER_ID = OWNER.id;
    process.env.BANKSYNC_API_KEY = 'bs-test-key';
    logs = quietLogs();
});
afterEach(() => { if (net) net.restore(); logs.restore(); net = null; });

// ---------------------------------------------------------------------------------------------
// Server: what bank-sync sends as the account's name
// ---------------------------------------------------------------------------------------------

const ebSession = [/\/sessions\/sess-1$/, () => json(200, { status: 'AUTHORIZED', accounts: ['acct-1'] })];
const ebBalances = [/\/accounts\/[^/]+\/balances$/, () => json(200, { balances: [{ balance_type: 'CLAV', balance_amount: { amount: '20.00', currency: 'EUR' } }] })];

async function syncEnableBanking(row) {
    net = mockFetch([supabaseUsers({ me: { id: 'u1' } }), supabaseRows([row]), ebSession, ebBalances]);
    const res = fakeResponse();
    await bankSync(fakeRequest({ token: 'me' }), res);
    assert.equal(res.statusCode, 200);
    return res.body.accounts[0];
}

test('Enable Banking: the holder\'s name is never sent as the account name; the bank\'s name is', async () => {
    const entry = await syncEnableBanking({ id: 'c1', provider: 'enablebanking', bank_name: 'imagin', bank_country: 'ES', session_id: 'sess-1',
        accounts: [{ uid: 'acct-1', name: HOLDER, currency: 'EUR' }] });
    assert.equal(entry.name, 'imagin');
    assert.equal(entry.balance, 20);
    // The saved (old) name goes along only so the app can recognise it and swap it out.
    assert.equal(entry.replacesName, HOLDER);
});

test('Enable Banking: with no bank name saved, the account is called "Bank"', async () => {
    const entry = await syncEnableBanking({ id: 'c1', provider: 'enablebanking', bank_name: null, bank_country: 'ES', session_id: 'sess-1',
        accounts: [{ uid: 'acct-1', name: HOLDER, currency: 'EUR' }] });
    assert.equal(entry.name, 'Bank');
    assert.equal(entry.bank, 'Bank');
});

test('Enable Banking: an account saved without a name sends no replacesName', async () => {
    const entry = await syncEnableBanking({ id: 'c1', provider: 'enablebanking', bank_name: 'imagin', bank_country: 'ES', session_id: 'sess-1',
        accounts: [{ uid: 'acct-1', currency: 'EUR' }] });
    assert.equal(entry.name, 'imagin');
    assert.equal(entry.replacesName, undefined);
});

test('BankSync: the account\'s own name is sent unchanged, with no replacesName', async () => {
    net = mockFetch([
        supabaseUsers({ owner: OWNER }),
        supabaseRows([{ id: 'c2', provider: 'banksync', bank_name: 'CommBank', bank_country: 'AU', session_id: 'cba',
            accounts: [{ uid: 'cba-1', accountId: 'cba-1', bankId: 'cba', name: 'Smart Access', currency: 'AUD' }] }]),
        [/banksync\.io\/v1\/banks$/, () => json(200, { success: true, data: [{ id: 'cba', name: 'CommBank', status: 'connected' }] })],
        [/banksync\.io\/v1\/banks\/cba\/accounts\/[\w-]+\/balances$/, () => json(200, { success: true, data: { balanceAsOf: null } })],
        [/banksync\.io\/v1\/banks\/cba\/accounts$/, () => json(200, { success: true, data: [
            { id: 'cba-1', bankId: 'cba', accountName: 'Smart Access', accountType: 'checking', balance: 10, availableBalance: 10, currency: 'AUD' }] })]
    ]);
    const res = fakeResponse();
    await bankSync(fakeRequest({ token: 'owner' }), res);
    const entry = res.body.accounts.find(a => a.uid === 'cba-1');
    assert.equal(entry.name, 'Smart Access');
    assert.equal(entry.replacesName, undefined);
});

test('only Enable Banking names its accounts itself (BankSync and SnapTrade keep the provider\'s name)', () => {
    assert.equal(typeof getProvider('enablebanking').accountName, 'function');
    assert.equal(getProvider('banksync').accountName, undefined);
    assert.equal(getProvider('snaptrade').accountName, undefined);
});

// ---------------------------------------------------------------------------------------------
// App: correcting an account saved under the old name
// ---------------------------------------------------------------------------------------------

function appWith(account) {
    const app = loadBrowser(APP_FILES);
    const accounts = read(app, 'ACCOUNTS');
    accounts.push({ id: 'enablebanking-acct-1', provider: 'enablebanking', bankAccountId: 'acct-1', bankName: 'imagin', type: 'Connected account',
        currency: 'EUR', balance: 20, history: [{ date: '2026-12-20', balance: 20 }], userLinked: true, addedDate: '2026-12-20', balanceAt: Date.now(), ...account });
    return { app, saved: accounts[accounts.length - 1] };
}
const incoming = { provider: 'enablebanking', uid: 'acct-1', bank: 'imagin', name: 'imagin', replacesName: HOLDER, balance: 20, currency: 'EUR' };

test('an account saved under the holder\'s name is renamed to the bank on the next sync, graph label too', () => {
    const { app, saved } = appWith({ name: HOLDER });
    assert.equal(app.applyIncomingAccount(incoming), 'changed');
    assert.equal(saved.name, 'imagin');
    // The graph's "added" marker reads the name live, so past markers follow.
    const markers = app.getAddedMarkers([saved]);
    assert.equal(markers[0].label, 'imagin added');
});

test('a name you typed yourself (Edit) is kept', () => {
    const { app, saved } = appWith({ name: 'Spanish spending' });
    app.applyIncomingAccount(incoming);
    assert.equal(saved.name, 'Spanish spending');
});

test('a new Enable Banking account is named after the bank', () => {
    const app = loadBrowser(APP_FILES);
    app.applyIncomingAccount({ ...incoming, replacesName: undefined });
    const accounts = read(app, 'ACCOUNTS');
    assert.equal(accounts[accounts.length - 1].name, 'imagin');
});

test('BankSync accounts: without replacesName, a saved name never changes', () => {
    const app = loadBrowser(APP_FILES);
    const accounts = read(app, 'ACCOUNTS');
    accounts.push({ id: 'banksync-cba-1', provider: 'banksync', bankAccountId: 'cba-1', bankName: 'CommBank', name: 'My bills', type: 'Connected account',
        currency: 'AUD', balance: 10, history: [{ date: '2026-12-20', balance: 10 }], userLinked: true, balanceAt: Date.now() });
    app.applyIncomingAccount({ provider: 'banksync', uid: 'cba-1', bank: 'CommBank', name: 'Smart Access', balance: 10, currency: 'AUD' });
    assert.equal(accounts[accounts.length - 1].name, 'My bills');
});
