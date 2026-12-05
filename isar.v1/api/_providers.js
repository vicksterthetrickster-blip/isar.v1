// api/_providers.js — which provider handles which country, and the ONE owner-only gate.
//
// Open banking is regulated by region, and one provider covers a whole region, so adding a
// region is one adapter file (_provider-<name>.js) plus one line here. Nothing else on the server or in the app
// knows provider details. See the Provider strategy note.
//
// Endpoints only ever reach a provider through getProvider / providerForCountry /
// extraProvidersForCountry / providerOf below (tools/check-api-auth.mjs refuses an endpoint
// that imports a _provider-*.js file directly). Each of those hands out the provider GUARDED:
// if the adapter says `ownerOnly`, every one of its functions first checks the caller is the
// owner (isOwner in _server.js). So a new function added to an owner-only adapter is covered
// automatically; nobody has to remember to add the check.

import * as enablebanking from './_provider-enablebanking.js';
import * as banksync from './_provider-banksync.js';
import * as snaptrade from './_provider-snaptrade.js';
import { isOwner, userError } from './_server.js';

// Europe and the UK (PSD2) go through Enable Banking.
const PROVIDER_BY_COUNTRY = {};
['ES', 'GB', 'IE', 'LT', 'FR', 'DE', 'IT', 'PT', 'NL', 'FI', 'SE', 'NO', 'DK', 'PL', 'BE', 'AT']
    .forEach(country => { PROVIDER_BY_COUNTRY[country] = 'enablebanking'; });
// Australia (CDR) goes through BankSync, which only ever answers for the owner.
PROVIDER_BY_COUNTRY.AU = 'banksync';
// Extra providers listed after every country's banks: brokers and crypto exchanges, which open
// banking doesn't cover. SnapTrade (CommSec, Moomoo, Coinbase…) works in any country; owner only.
const EXTRA_PROVIDERS = ['snaptrade'];

// Every country Isar can connect banks in (tests/country-lists.test.mjs checks the app's list matches).
export const SUPPORTED_COUNTRIES = Object.freeze(Object.keys(PROVIDER_BY_COUNTRY));

// --- The owner-only gate ---
// The caller is found in the arguments: every adapter function takes `{ user, ... }`, except
// listBanks(country, { user }). No user found = not the owner = refused.
function callerOf(args) {
    const withUser = args.find(arg => arg && typeof arg === 'object' && Object.hasOwn(arg, 'user'));
    return withUser ? withUser.user : null;
}

export function ownerOnlyError(provider) {
    return userError(provider.ownerOnlyMessage || 'This connection isn\'t available on this Isar account.', { status: 403, code: 'owner_only' });
}

// Can this person use this provider at all? (Lets banks.js leave owner-only entries out quietly.)
export function canUse(provider, user) {
    return !!provider && (!provider.ownerOnly || isOwner(user));
}

function guard(adapter) {
    if (!adapter.ownerOnly) return Object.freeze({ ...adapter });
    const guarded = {};
    for (const [key, value] of Object.entries(adapter)) {
        guarded[key] = typeof value !== 'function' ? value : function ownerOnlyGate(...args) {
            if (!isOwner(callerOf(args))) throw ownerOnlyError(adapter);
            return value(...args);
        };
    }
    return Object.freeze(guarded);
}

const PROVIDERS = Object.freeze({
    enablebanking: guard(enablebanking),
    banksync: guard(banksync),
    snaptrade: guard(snaptrade)
});

export function getProvider(name) {
    return Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : null;
}

export function providerForCountry(country) {
    return getProvider(PROVIDER_BY_COUNTRY[country]);
}

export function extraProvidersForCountry() {
    return EXTRA_PROVIDERS.map(getProvider).filter(Boolean);
}

// Connections saved before providers were recorded are all Enable Banking.
export function providerOf(connection) {
    return getProvider(connection.provider || 'enablebanking');
}
