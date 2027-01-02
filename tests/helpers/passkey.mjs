// A pretend phone for the passkey tests: makes a real key pair and signs like Face ID would.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

const sha = data => createHash('sha256').update(data).digest();
const b64 = data => Buffer.from(data).toString('base64url');

// Just enough CBOR writing to build what a phone sends.
function cbor(value) {
    const head = (major, n) => (n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]));
    if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
    if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
    if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
    if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
    throw new Error('not needed');
}

export function makePhone(rpId = 'isar.test', origin = 'https://isar.test') {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const id = sha('credential').subarray(0, 20);
    let count = 0;
    const authData = (site, flags, n) => {
        const counter = Buffer.alloc(4);
        counter.writeUInt32BE(n);
        return Buffer.concat([sha(site), Buffer.from([flags]), counter]);
    };
    const clientData = (type, o) => Buffer.from(JSON.stringify({ type: o.type || type, challenge: o.challenge, origin: o.origin || origin, crossOrigin: o.crossOrigin || false }));
    return {
        id: b64(id), jwk,
        // `o` can override anything, to play the attacker. flags: 1 = present, 4 = Face ID passed.
        unlock(o) {
            const data = clientData('webauthn.get', o);
            const auth = authData(o.rpId || rpId, o.flags ?? 5, o.count ?? ++count);
            const signature = sign('sha256', Buffer.concat([auth, sha(data)]), o.key || privateKey);
            return { id: b64(id), response: { clientDataJSON: b64(data), authenticatorData: b64(auth), signature: b64(signature), ...(o.user ? { userHandle: b64(o.user) } : {}) } };
        },
        register(o) {
            const key = cbor(new Map([[1, 2], [3, o.alg ?? -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
            const auth = Buffer.concat([authData(o.rpId || rpId, o.flags ?? 0x45, 0), Buffer.alloc(16), Buffer.from([0, id.length]), id, key]);
            const attestation = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', auth]]));
            return { id: b64(id), response: { clientDataJSON: b64(clientData('webauthn.create', o)), attestationObject: b64(attestation) } };
        }
    };
}
