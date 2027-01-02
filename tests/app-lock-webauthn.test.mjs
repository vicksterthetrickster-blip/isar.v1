// The passkey (Face ID) check in api/_webauthn.js: a good answer passes, every kind of bad one doesn't.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { verifyAssertion, verifyRegistration, decodeCbor, PasskeyError } from '../isar.v1/api/_webauthn.js';
import { makePhone } from './helpers/passkey.mjs';

const CHALLENGE = 'mE0aV6dU7mGq1cZ1c3wq3n0m2b5v8x1z4k7j0h3g6f9';
const USER = '11111111-2222-3333-4444-555555555555';
const phone = makePhone();
const expected = { challenge: CHALLENGE, origin: 'https://isar.test', rpId: 'isar.test', publicKey: phone.jwk, userId: USER };
const refused = (action, reason) => assert.throws(action, e => e instanceof PasskeyError && e.reason === reason, reason);
const check = (o, change = {}) => verifyAssertion(phone.unlock({ challenge: CHALLENGE, ...o }).response, { ...expected, ...change });

test('a good Face ID answer passes, and gives its use count', () => {
    assert.deepEqual(check({ count: 7, user: USER }), { signCount: 7 });
});

test('refused: another number, another website, a frame, another person, the wrong kind of request', () => {
    refused(() => check({ challenge: CHALLENGE.replace('m', 'n') }), 'challenge');
    refused(() => check({}, { challenge: '' }), 'challenge');
    refused(() => check({ origin: 'https://isar.test.evil.example' }), 'origin');
    refused(() => check({ origin: 'http://isar.test' }), 'origin');
    refused(() => check({ rpId: 'evil.example' }), 'site');
    refused(() => check({ crossOrigin: true }), 'framed');
    refused(() => check({ user: 'someone-else' }), 'user');
    refused(() => check({ type: 'webauthn.create' }), 'type');
});

test('refused: the person wasn\'t verified (no Face ID, fingerprint or passcode), or wasn\'t there', () => {
    refused(() => check({ flags: 1 }), 'not verified');
    refused(() => check({ flags: 4 }), 'not present');
    refused(() => check({ flags: 0x15 }), 'backup flags');
});

test('refused: a signature from another key, or over something that was changed afterwards', () => {
    refused(() => check({ key: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey }), 'signature');
    const answer = phone.unlock({ challenge: CHALLENGE, count: 3 }).response;
    const auth = Buffer.from(answer.authenticatorData, 'base64url');
    auth[36] = 200;                      // a higher use count, without the phone
    refused(() => verifyAssertion({ ...answer, authenticatorData: auth.toString('base64url') }, expected), 'signature');
    for (const broken of [undefined, null, {}, { ...answer, signature: '' }, { ...answer, signature: '%%%' }, { ...answer, clientDataJSON: 5 }]) {
        assert.throws(() => verifyAssertion(broken, expected), PasskeyError);
    }
});

test('adding a passkey: the key that comes out is the phone\'s, and it then unlocks', () => {
    const added = verifyRegistration(phone.register({ challenge: CHALLENGE }).response, expected);
    assert.equal(added.credentialId, phone.id);
    assert.equal(added.publicKey.x, phone.jwk.x);
    assert.deepEqual(check({ count: 1 }, { publicKey: added.publicKey }), { signCount: 1 });
});

test('adding is refused for a wrong number, website, no Face ID, no key, or an unknown kind of key', () => {
    const add = o => () => verifyRegistration(phone.register({ challenge: CHALLENGE, ...o }).response, expected);
    refused(add({ challenge: 'other' }), 'challenge');
    refused(add({ origin: 'https://evil.example' }), 'origin');
    refused(add({ rpId: 'evil.example' }), 'site');
    refused(add({ flags: 0x41 }), 'not verified');
    refused(add({ flags: 0x05 }), 'no key');
    refused(add({ alg: -8 }), 'key type');
});

test('damaged or hostile CBOR is refused, never a crash or an endless loop', () => {
    for (const bytes of [[], [0x58], [0x5b], [0x9a, 0xff, 0xff, 0xff, 0xff], [0xba, 0xff, 0xff, 0xff, 0xff], [0xa2, 1, 1, 1, 1], [0xfb], new Array(50).fill(0x81)]) {
        assert.throws(() => decodeCbor(Buffer.from(bytes)), PasskeyError);
    }
});
