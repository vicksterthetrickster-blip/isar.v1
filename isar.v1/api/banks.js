// api/banks.js — lists the real banks Isar can connect to in a country.
//
// Try it in a browser:  /api/banks?country=ES   (Spain)
//                       /api/banks?country=GB   (the UK)
//
// The country decides the provider (see _providers.js). The list of banks isn't private
// information, so this endpoint doesn't require signing in. Everything that touches YOUR money
// does — see requireUser in _server.js.
//
// The public lists (Enable Banking) are remembered for a few hours per country: they change
// rarely, and each fresh read uses up Isar's Enable Banking allowance. (Limiting how often one
// visitor can call this is done in Vercel's firewall, not here: see the report's user steps.)

import { providerForCountry, extraProvidersForCountry, canUse } from './_providers.js';
import { requireUser, findUser, isLocked, publicMessage } from './_server.js';

const BANK_LIST_CACHE_MS = 6 * 60 * 60 * 1000;
const bankListCache = new Map();          // 'provider:country' -> { at, promise }

function publicBankList(provider, country) {
    const key = provider.name + ':' + country;
    const hit = bankListCache.get(key);
    if (hit && Date.now() - hit.at < BANK_LIST_CACHE_MS) return hit.promise;
    const promise = provider.listBanks(country, {});
    bankListCache.set(key, { at: Date.now(), promise });
    promise.catch(() => bankListCache.delete(key));      // never remember a failure
    return promise;
}

export function clearBankListCache() {     // for tests
    bankListCache.clear();
}

export default async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    // Two letters only, e.g. ES, GB, AU. Guards against odd values being passed on.
    const country = String(request.query.country || 'ES').toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) {
        return response.status(400).json({ ok: false, error: 'country must be two letters, e.g. ES' });
    }
    const provider = providerForCountry(country);
    if (!provider) return response.status(404).json({ ok: false, error: 'Isar can\'t connect banks in this country yet.' });

    // An owner-only provider (BankSync) lists the owner's own banks, which IS private, so it
    // needs a signed-in person, and _providers.js then checks that person is the owner.
    let user = null;
    if (provider.ownerOnly) {
        user = await requireUser(request, response, 'Sign in to Isar to see banks in this country.');
        if (!user) return;
    }

    try {
        const listed = provider.ownerOnly ? await provider.listBanks(country, { user }) : await publicBankList(provider, country);
        const banks = listed.map(bank => ({ ...bank, provider: provider.name }));
        // Brokers and crypto exchanges (SnapTrade) are listed after the banks, in every country,
        // but only for someone allowed to use them (signed out or not the owner = just the banks).
        // A locked sign-in gets just the banks too (isLocked, _server.js).
        if (!user) {
            user = await findUser(request).catch(() => null);
            const getsMore = extraProvidersForCountry(country).some(extra => canUse(extra, user));
            if (getsMore && await isLocked(request).catch(() => true)) user = null;
        }
        for (const extra of extraProvidersForCountry(country)) {
            if (!canUse(extra, user)) continue;
            (await extra.listBanks(country, { user })).forEach(bank => banks.push({ ...bank, provider: extra.name }));
        }
        response.status(200).json({ ok: true, country, count: banks.length, banks });
    } catch (error) {
        if (error.code === 'owner_only') return response.status(403).json({ ok: false, error: error.message });
        response.status(502).json({ ok: false, error: publicMessage(error, 'Couldn\'t load the bank list. Try again shortly.', 'banks') });
    }
}
