// The ONE owner-only gate in api/_providers.js (finding A1): every function of an owner-only
// provider (BankSync, SnapTrade) refuses anyone but ISAR_OWNER_USER_ID, before any request
// leaves the server, including functions added later.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getProvider, providerOf, canUse } from '../isar.v1/api/_providers.js';
import * as banksyncAdapter from '../isar.v1/api/_provider-banksync.js';
import bankSync from '../isar.v1/api/bank-sync.js';
import banks from '../isar.v1/api/banks.js';
import { mockFetch, json, supabaseUsers, supabaseRows, fakeRequest, fakeResponse, quietLogs } from './helpers/api.mjs';

const OWNER = { id: '11111111-1111-1111-1111-111111111111' };
const STRANGER = { id: '22222222-2222-2222-2222-222222222222' };

let net = null;
let logs = null;
beforeEach(() => {
    process.env.ISAR_OWNER_USER_ID = OWNER.id;
    process.env.BANKSYNC_API_KEY = 'bs-test-key';
    logs = quietLogs();
});
afterEach(() => { if (net) net.restore(); logs.restore(); net = null; });

// The arguments each adapter function takes, with the caller as `user`.
function argsFor(fn, user) {
    return fn === 'listBanks' ? ['AU', { user }] : [{ user, connection: { session_id: 'b1', accounts: [] }, account: { uid: 'a1', bankId: 'b1' }, code: 'b1', bank: { id: 'b1', name: 'Bank' }, from: '2026-01-01', state: 's', redirectUrl: 'https://x/' }];
}

for (const name of ['banksync', 'snaptrade']) {
    test('A1: every ' + name + ' function refuses a non-owner, without any request', () => {
        net = mockFetch([]);
        const provider = getProvider(name);
        assert.equal(provider.ownerOnly, true);
        const functions = Object.keys(provider).filter(key => typeof provider[key] === 'function');
        assert.ok(functions.length >= 7, 'all adapter functions are covered');
        for (const fn of functions) {
            for (const user of [STRANGER, null, undefined]) {
                assert.throws(() => provider[fn](...argsFor(fn, user)), error => error.code === 'owner_only' && error.status === 403, name + '.' + fn);
            }
        }
        assert.equal(net.calls.length, 0);
    });
}

test('A1: with no owner set in Vercel, nobody gets through (fail closed)', () => {
    delete process.env.ISAR_OWNER_USER_ID;
    assert.throws(() => getProvider('banksync').listBanks('AU', { user: OWNER }), { code: 'owner_only' });
    assert.equal(canUse(getProvider('banksync'), OWNER), false);
});

test('A1: the gate covers a function an adapter adds later (no per-function check to forget)', () => {
    const before = Object.keys(banksyncAdapter).filter(k => typeof banksyncAdapter[k] === 'function');
    const guarded = getProvider('banksync');
    assert.deepEqual(Object.keys(guarded).filter(k => typeof guarded[k] === 'function').sort(), before.sort());
    assert.ok(Object.isFrozen(guarded), 'nobody can swap a guarded function for the raw one');
});

test('A1: the owner passes the gate and BankSync is asked', async () => {
    net = mockFetch([[/api\.banksync\.io\/v1\/banks$/, () => json(200, { success: true, data: [{ id: 'cba', name: 'CommBank' }] })]]);
    const list = await getProvider('banksync').listBanks('AU', { user: OWNER });
    assert.equal(list[0].name, 'CommBank');
    assert.equal(net.count('banksync.io'), 1);
});

test('A1: Enable Banking (not owner only) is not gated', () => {
    assert.equal(canUse(getProvider('enablebanking'), STRANGER), true);
    assert.equal(providerOf({}).name, 'enablebanking');
});

test('A1: a non-owner\'s fake BankSync row in bank-sync is refused, and BankSync is never asked', async () => {
    const fakeRow = { id: 'c1', provider: 'banksync', bank_name: 'CommBank', session_id: 'cba', accounts: [{ uid: 'owner-acct', bankId: 'cba' }] };
    net = mockFetch([supabaseUsers({ stranger: STRANGER }), supabaseRows([fakeRow])]);
    const res = fakeResponse();
    await bankSync(fakeRequest({ token: 'stranger' }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.accounts[0].error, 'Australian bank connections aren\'t available on this Isar account.');
    assert.equal(net.count('banksync.io'), 0);
});

test('A1: the bank list shows brokers only to the owner', async () => {
    process.env.ENABLE_BANKING_APP_ID = '';
    net = mockFetch([supabaseUsers({ owner: OWNER, stranger: STRANGER }), [/api\.banksync\.io\/v1\/banks$/, () => json(200, { success: true, data: [] })]]);
    const asOwner = fakeResponse();
    await banks(fakeRequest({ token: 'owner', query: { country: 'AU' } }), asOwner);
    assert.ok(asOwner.body.banks.some(b => b.provider === 'snaptrade'));

    const asStranger = fakeResponse();
    await banks(fakeRequest({ token: 'stranger', query: { country: 'AU' } }), asStranger);
    assert.equal(asStranger.statusCode, 403);
    assert.equal(asStranger.body.error, 'Australian bank connections aren\'t available on this Isar account.');
});
