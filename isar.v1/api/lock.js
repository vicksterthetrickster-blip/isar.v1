// api/lock.js — the server side of the app lock: checks a PIN or a passkey (Face ID) and tells the
// database "this sign-in is unlocked".
//
// GET   is the lock switched on for this deployment? { ready: true | false }
// POST  { action: 'pin', purpose, pin }                 purpose: 'unlock' | 'settings'
//       { action: 'passkey', purpose, credential }      the phone's signed answer
//       { action: 'add-passkey', name, credential }     a new passkey (after proving it's you)
//
// This endpoint answers a LOCKED sign-in (that's its job), so it's the only one allowed to pass
// `allowLocked` to requireUser. It uses the service-role key, kept on a short lead: after requireUser,
// and only for the four database functions named below, which do nothing but the lock
// (tools/check-api-auth.mjs fails `npm run check` if either rule is broken). Who is asking, and
// which sign-in, come from the pass Supabase has just checked, never from the request's body.
//
// The PIN is never logged, never saved here and never put in an error. The database counts wrong
// guesses and keeps only a slow salted hash (supabase/migrations/20270102000000_app_lock.sql).

import { requireUser, sessionIdOf, appUrl, errorKind } from './_server.js';
import { serviceRoleKey, serviceRest } from './_service-role.js';
import { verifyAssertion, verifyRegistration, PasskeyError } from './_webauthn.js';

const PASSKEY_REFUSED = 'That didn\'t work. Try again, or use your PIN.';
const TRY_LATER = 'Isar can\'t check that right now. Try again shortly.';

// What each refusal code from the database means for the person.
const REFUSALS = {
    wrong_pin: [403, 'Wrong PIN.'],
    pin_dead: [403, 'Too many wrong PINs. Sign in with your password to choose a new one.'],
    locked: [423, 'Isar is locked.'],
    not_on: [409, 'The app lock is off.'],
    challenge: [400, 'That took too long. Try again.'],
    passkey: [403, PASSKEY_REFUSED],
    too_many: [409, 'You already have 10 passkeys. Remove one first.']
};

export default async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'POST' && request.method !== 'GET') return response.status(405).json({ ok: false, error: 'POST only' });

    const user = await requireUser(request, response, undefined, { allowLocked: true });
    if (!user) return;
    const site = appUrl(request);
    const ready = !!serviceRoleKey() && !!site;
    if (request.method === 'GET') return response.status(200).json({ ok: true, ready });
    if (!ready) {
        console.error('[isar api] lock: the service-role key or the app address is missing in Vercel.');
        return response.status(503).json({ ok: false, code: 'not_ready', error: TRY_LATER });
    }
    const session = sessionIdOf(request);
    if (!session) return response.status(401).json({ ok: false, error: 'Sign in to Isar first.' });

    const body = request.body || {};
    const who = { p_user: user.id, p_session: session };
    try {
        let result;
        if (body.action === 'pin') result = await checkPin(who, body);
        else if (body.action === 'passkey') result = await checkPasskey(who, body, new URL(site));
        else if (body.action === 'add-passkey') result = await addPasskey(who, body, new URL(site));
        else return response.status(400).json({ ok: false, error: 'Unknown action.' });

        if (result && result.ok === true) return response.status(200).json({ ok: true });
        const code = String((result && result.code) || 'unknown');
        const [status, error] = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : [400, 'That didn\'t work. Try again.'];
        const answer = { ok: false, code, error };
        if (result && Number.isInteger(result.attempts_left)) answer.attemptsLeft = result.attempts_left;
        response.status(status).json(answer);
    } catch (error) {
        if (error instanceof PasskeyError) {
            console.error('[isar api] lock: a passkey was refused:', error.reason);
            return response.status(403).json({ ok: false, code: 'passkey', error: PASSKEY_REFUSED });
        }
        console.error('[isar api] lock failed:', errorKind(error));       // the kind only: never the PIN or a reply
        response.status(503).json({ ok: false, code: 'unavailable', error: TRY_LATER });
    }
}

const purposeOf = body => (body.purpose === 'settings' ? 'settings' : 'unlock');

async function checkPin(who, body) {
    const pin = typeof body.pin === 'string' ? body.pin.slice(0, 20) : '';
    return serviceRest('rpc/app_lock_server_pin', { method: 'POST', body: { ...who, p_purpose: purposeOf(body), p_pin: pin } });
}

async function checkPasskey(who, body, site) {
    const credential = body.credential || {};
    const purpose = purposeOf(body);
    const id = credentialId(credential);
    // Taken first, so the one-time number is spent whether or not the signature turns out right.
    const taken = await serviceRest('rpc/app_lock_server_take', { method: 'POST', body: { ...who, p_purpose: purpose, p_credential_id: id } });
    if (!taken || taken.ok !== true) return taken;
    const { signCount } = verifyAssertion(credential.response, {
        challenge: taken.challenge, publicKey: taken.public_key, userId: who.p_user, origin: site.origin, rpId: site.hostname
    });
    return serviceRest('rpc/app_lock_server_passkey', { method: 'POST', body: { ...who, p_purpose: purpose, p_credential_id: id, p_sign_count: signCount } });
}

async function addPasskey(who, body, site) {
    const credential = body.credential || {};
    const taken = await serviceRest('rpc/app_lock_server_take', { method: 'POST', body: { ...who, p_purpose: 'register', p_credential_id: '' } });
    if (!taken || taken.ok !== true) return taken;
    const added = verifyRegistration(credential.response, { challenge: taken.challenge, origin: site.origin, rpId: site.hostname });
    const name = String(body.name || '').replace(/[^A-Za-z0-9 .-]/g, '').trim().slice(0, 40) || 'Passkey';
    return serviceRest('rpc/app_lock_server_add_passkey', {
        method: 'POST',
        body: { ...who, p_credential_id: added.credentialId, p_public_key: added.publicKey, p_sign_count: added.signCount, p_name: name }
    });
}

function credentialId(credential) {
    if (typeof credential.id !== 'string' || !/^[A-Za-z0-9_-]{1,1400}$/.test(credential.id)) throw new PasskeyError('credential id');
    return credential.id;
}
