// The endpoints that answer without signing in, and the bank-ticket secret.
//   S5   the public bank list is remembered per country instead of asking Enable Banking each time
//   S8   /api/status shows which keys are set only to the owner
//   S10  ISAR_STATE_SECRET is preferred; without it, a one-time warning

import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import status from '../isar.v1/api/status.js';
import banks, { clearBankListCache } from '../isar.v1/api/banks.js';
import { makeState, checkState } from '../isar.v1/api/_server.js';
import { mockFetch, json, supabaseUsers, fakeRequest, fakeResponse, setEnableBankingKeys, quietLogs } from './helpers/api.mjs';

const OWNER = { id: 'owner-id', email: 'owner@example.com' };
const OTHER = { id: 'other-id', email: 'other@example.com' };

let net = null;
let logs = null;
before(() => { process.env.ISAR_OWNER_USER_ID = OWNER.id; });
afterEach(() => { if (net) net.restore(); if (logs) logs.restore(); net = logs = null; });

test('S8: signed out, or signed in as someone else, status has no providers block', async () => {
    net = mockFetch([supabaseUsers({ other: OTHER })]);
    for (const token of [undefined, 'other']) {
        const res = fakeResponse();
        await status(fakeRequest({ token }), res);
        assert.equal(res.body.ok, true);
        assert.equal('providers' in res.body, false);
    }
});

test('S8: the owner sees which keys are set (true/false only)', async () => {
    net = mockFetch([supabaseUsers({ owner: OWNER })]);
    const res = fakeResponse();
    await status(fakeRequest({ token: 'owner' }), res);
    assert.equal(res.body.isOwner, true);
    assert.ok(Object.values(res.body.providers).every(v => typeof v === 'boolean'));
});

test('status still answers when Supabase is down', async () => {
    net = mockFetch([[/auth\/v1\/user/, () => { throw new TypeError('fetch failed'); }]]);
    const res = fakeResponse();
    await status(fakeRequest({ token: 'owner' }), res);
    assert.deepEqual([res.statusCode, res.body.ok, res.body.signedIn], [200, true, false]);
});

test('S5: the public bank list is asked for once per country, then remembered', async () => {
    setEnableBankingKeys();
    clearBankListCache();
    net = mockFetch([[/\/aspsps\?country=/, url => json(200, { aspsps: [{ name: 'Bank of ' + url.slice(-2), country: url.slice(-2) }] })]]);
    for (const country of ['ES', 'ES', 'ES', 'GB']) {
        const res = fakeResponse();
        await banks(fakeRequest({ query: { country } }), res);
        assert.equal(res.body.banks[0].name, 'Bank of ' + country);
    }
    assert.equal(net.count('country=ES'), 1);
    assert.equal(net.count('country=GB'), 1);
});

test('S5: a failed bank list isn\'t remembered, and the browser gets a plain message', async () => {
    setEnableBankingKeys();
    clearBankListCache();
    logs = quietLogs();
    let fail = true;
    net = mockFetch([[/\/aspsps/, () => (fail ? json(500, { message: 'secret internals' }) : json(200, { aspsps: [] }))]]);
    const first = fakeResponse();
    await banks(fakeRequest({ query: { country: 'FR' } }), first);
    assert.equal(first.statusCode, 502);
    assert.equal(first.body.error, 'Couldn\'t load the bank list. Try again shortly.');
    fail = false;
    const second = fakeResponse();
    await banks(fakeRequest({ query: { country: 'FR' } }), second);
    assert.equal(second.statusCode, 200);
});

test('S10: without ISAR_STATE_SECRET, tickets still work and a warning is logged once', () => {
    setEnableBankingKeys();
    delete process.env.ISAR_STATE_SECRET;
    logs = quietLogs();
    const ticket = makeState('u1', 'enablebanking');
    makeState('u1', 'enablebanking');
    assert.equal(checkState(ticket, 'u1').p, 'enablebanking');
    assert.equal(logs.logged.filter(args => String(args[0]).includes('ISAR_STATE_SECRET')).length, 1);
});

test('S10: with ISAR_STATE_SECRET, it signs the tickets (a ticket from the old key no longer passes)', () => {
    setEnableBankingKeys();
    delete process.env.ISAR_STATE_SECRET;
    logs = quietLogs();
    const oldTicket = makeState('u1', 'enablebanking');
    process.env.ISAR_STATE_SECRET = 'a-long-random-test-secret';
    const newTicket = makeState('u1', 'enablebanking');
    assert.equal(checkState(newTicket, 'u1').u, 'u1');
    assert.equal(checkState(oldTicket, 'u1'), null);
    assert.equal(checkState(newTicket, 'someone-else'), null);
    delete process.env.ISAR_STATE_SECRET;
});
