// api/_webauthn.js — checks a passkey (Face ID, Touch ID, Windows Hello) ON THE SERVER.
//
// How a passkey works: when you add one, the phone makes a key pair. The PRIVATE half never leaves
// the phone (or its maker's keychain) and only signs after Face ID says yes. Isar keeps the PUBLIC
// half, which can check a signature but not make one. To unlock, the database makes up a one-time
// random number, the phone signs it, and this file checks the signature. The browser saying "Face ID
// was fine" counts for nothing: without a valid signature over the right number, nothing unlocks.
//
// The checks are the ones the WebAuthn standard asks for (w3.org/TR/webauthn-3, "Registering a New
// Credential" and "Verifying an Authentication Assertion"). All the cryptography is Node's own. What's
// written here only takes the message apart (CBOR, the passkey's binary format) and compares.
//
// Every problem throws a PasskeyError with a short `reason` for tests and logs; the person only ever
// sees one plain sentence.

import { createHash, createPublicKey, timingSafeEqual, verify } from 'crypto';

export class PasskeyError extends Error {
    constructor(reason) {
        super('Passkey refused: ' + reason);
        this.reason = reason;
    }
}

const MAX_BYTES = 8192;
const FLAG_PRESENT = 0x01, FLAG_VERIFIED = 0x04, FLAG_BACKUP_ELIGIBLE = 0x08, FLAG_BACKED_UP = 0x10, FLAG_HAS_KEY = 0x40;

function fromBase64url(text, what) {
    if (typeof text !== 'string' || !text || text.length > MAX_BYTES * 2 || !/^[A-Za-z0-9_-]+$/.test(text)) throw new PasskeyError('bad ' + what);
    return Buffer.from(text, 'base64url');
}

// What the browser says was signed: must be this kind of request, OUR one-time number, OUR address.
// The address check is what stops a look-alike website passing a signature along.
function checkClientData(bytes, { type, challenge, origin }) {
    let data;
    try { data = JSON.parse(bytes.toString('utf8')); } catch (e) { throw new PasskeyError('client data'); }
    if (!data || data.type !== type) throw new PasskeyError('type');
    if (typeof data.challenge !== 'string' || !challenge || !sameText(data.challenge, challenge)) throw new PasskeyError('challenge');
    if (data.origin !== origin) throw new PasskeyError('origin');
    if (data.crossOrigin === true || data.topOrigin !== undefined) throw new PasskeyError('framed');
}

function sameText(a, b) {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

// The phone's own part: which site it was for, whether the person was there AND verified (Face ID,
// fingerprint or the phone's passcode), and how often the key was used.
function readAuthData(bytes, rpId) {
    if (bytes.length < 37) throw new PasskeyError('auth data');
    if (!timingSafeEqual(bytes.subarray(0, 32), createHash('sha256').update(rpId).digest())) throw new PasskeyError('site');
    const flags = bytes[32];
    if (!(flags & FLAG_PRESENT)) throw new PasskeyError('not present');
    if (!(flags & FLAG_VERIFIED)) throw new PasskeyError('not verified');
    if ((flags & FLAG_BACKED_UP) && !(flags & FLAG_BACKUP_ELIGIBLE)) throw new PasskeyError('backup flags');
    return { flags, signCount: bytes.readUInt32BE(33) };
}

// --- Unlocking: checks one signature. Returns the key's new use count. ---
//   response   { clientDataJSON, authenticatorData, signature, userHandle? } (base64url, from the browser)
//   expected   { challenge, origin, rpId, publicKey (as saved), userId }
export function verifyAssertion(response, expected) {
    const r = response || {};
    const clientData = fromBase64url(r.clientDataJSON, 'client data');
    const authData = fromBase64url(r.authenticatorData, 'auth data');
    const signature = fromBase64url(r.signature, 'signature');
    checkClientData(clientData, { type: 'webauthn.get', challenge: expected.challenge, origin: expected.origin });
    const { signCount } = readAuthData(authData, expected.rpId);
    if (r.userHandle && fromBase64url(r.userHandle, 'user').toString('utf8') !== expected.userId) throw new PasskeyError('user');
    const signed = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
    let good;
    try { good = verify('sha256', signed, toKey(expected.publicKey), signature); } catch (e) { good = false; }
    if (good !== true) throw new PasskeyError('signature');
    return { signCount };
}

// --- Adding a passkey: reads the new public key out of the phone's answer. ---
// Attestation ("which make of phone is this?") isn't asked for, so nothing proves the make or model.
// What makes adding safe is that the person had to prove it's them first (app_lock_challenge).
export function verifyRegistration(response, expected) {
    const r = response || {};
    checkClientData(fromBase64url(r.clientDataJSON, 'client data'), { type: 'webauthn.create', challenge: expected.challenge, origin: expected.origin });
    const attestation = decodeCbor(fromBase64url(r.attestationObject, 'attestation')).value;
    const authData = attestation instanceof Map ? attestation.get('authData') : null;
    if (!Buffer.isBuffer(authData)) throw new PasskeyError('auth data');
    const { flags, signCount } = readAuthData(authData, expected.rpId);
    if (!(flags & FLAG_HAS_KEY) || authData.length < 55) throw new PasskeyError('no key');
    const idLength = authData.readUInt16BE(53);
    if (!idLength || idLength > 1023 || authData.length < 55 + idLength) throw new PasskeyError('credential id');
    const credentialId = authData.subarray(55, 55 + idLength).toString('base64url');
    const publicKey = coseToJwk(decodeCbor(authData.subarray(55 + idLength)).value);
    try { toKey(publicKey); } catch (e) { throw new PasskeyError('public key'); }
    return { credentialId, publicKey, signCount };
}

// The two kinds of key Isar accepts: ES256 (phones, Macs, most of Windows) and RS256 (older Windows Hello).
function coseToJwk(cose) {
    if (!(cose instanceof Map)) throw new PasskeyError('public key');
    const type = cose.get(1), algorithm = cose.get(3);
    const bytes = (key, min, max) => {
        const value = cose.get(key);
        if (!Buffer.isBuffer(value) || value.length < min || value.length > max) throw new PasskeyError('public key');
        return value.toString('base64url');
    };
    if (type === 2 && algorithm === -7 && cose.get(-1) === 1) return { kty: 'EC', crv: 'P-256', x: bytes(-2, 32, 32), y: bytes(-3, 32, 32) };
    if (type === 3 && algorithm === -257) return { kty: 'RSA', n: bytes(-1, 256, 512), e: bytes(-2, 1, 4) };
    throw new PasskeyError('key type');
}

function toKey(jwk) {
    if (!jwk || !((jwk.kty === 'EC' && jwk.crv === 'P-256') || jwk.kty === 'RSA')) throw new PasskeyError('key type');
    return createPublicKey({ key: jwk, format: 'jwk' });
}

// --- CBOR, the small binary format passkeys use (like JSON, in bytes) ---
// Only what a passkey needs: whole numbers, bytes, text, lists, maps and true/false/null. Anything
// else, or anything cut short, is refused. Returns { value, end }.
const SIMPLE_VALUES = new Map([[20, false], [21, true], [22, null]]);

export function decodeCbor(bytes, start = 0, depth = 0) {
    if (depth > 8) throw new PasskeyError('cbor depth');
    let at = start;
    const take = count => {
        if (at + count > bytes.length) throw new PasskeyError('cbor cut short');
        const part = bytes.subarray(at, at + count);
        at += count;
        return part;
    };
    const head = take(1)[0];
    const major = head >> 5, info = head & 31;
    let size = info;
    if (info === 24) size = take(1)[0];
    else if (info === 25) size = take(2).readUInt16BE(0);
    else if (info === 26) size = take(4).readUInt32BE(0);
    else if (info > 26) throw new PasskeyError('cbor size');

    if (major === 0) return { value: size, end: at };
    if (major === 1) return { value: -1 - size, end: at };
    if (major === 2) return { value: Buffer.from(take(size)), end: at };
    if (major === 3) return { value: take(size).toString('utf8'), end: at };
    if (major === 4) {
        const list = [];
        for (let i = 0; i < size; i++) {
            const item = decodeCbor(bytes, at, depth + 1);
            list.push(item.value);
            at = item.end;
        }
        return { value: list, end: at };
    }
    if (major === 5) {
        const map = new Map();
        for (let i = 0; i < size; i++) {
            const key = decodeCbor(bytes, at, depth + 1);
            const value = decodeCbor(bytes, key.end, depth + 1);
            if (map.has(key.value)) throw new PasskeyError('cbor repeat');
            map.set(key.value, value.value);
            at = value.end;
        }
        return { value: map, end: at };
    }
    if (major === 7 && SIMPLE_VALUES.has(info)) return { value: SIMPLE_VALUES.get(info), end: at };
    throw new PasskeyError('cbor type');
}
