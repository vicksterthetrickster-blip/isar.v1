// api/bank-transactions.js — the transactions of ONE of your connected bank accounts.
//
// GET /api/bank-transactions?provider=enablebanking&uid=<account uid>&from=YYYY-MM-DD[&to=YYYY-MM-DD]
// The server first checks the account is in one of YOUR connections (read as you, so the
// database only hands over your own), then asks that connection's provider for its
// transactions since `from`, already in Isar's transaction shape (see js/transactions.js).
// `to` is optional: the app's own "today" (its local date), so a morning ahead of UTC still
// gets today's transactions.
//
// Answers { ok, from, to, transactions, truncated, skipped }:
//   truncated  true when the provider's page limit cut the list short (always a boolean)
//   skipped    plain descriptions of bank entries that couldn't be read safely (may be empty)

import { requireUser, readRowsAsUser, publicMessage } from './_server.js';
import { providerOf } from './_providers.js';

// A real calendar day written YYYY-MM-DD (not just the right shape: 2026-02-30 is refused).
export function isDay(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const day = new Date(value + 'T00:00:00Z');
    return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export default async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    const user = await requireUser(request, response);
    if (!user) return;

    const uid = String(request.query.uid || '');
    const providerName = String(request.query.provider || 'enablebanking');
    const from = String(request.query.from || '');
    const to = request.query.to ? String(request.query.to) : null;
    if (!uid || !isDay(from)) return response.status(400).json({ ok: false, error: 'Missing account or start date.' });
    if (to !== null && (!isDay(to) || to < from)) return response.status(400).json({ ok: false, error: 'The end date must be a day on or after the start date.' });

    let connections;
    try {
        connections = await readRowsAsUser(request, 'bank_connections', '*');
    } catch (error) {
        return response.status(502).json({ ok: false, error: publicMessage(error, 'Could not read your connections. Try again shortly.', 'bank-transactions read') });
    }
    const connection = connections.find(c => (c.provider || 'enablebanking') === providerName && (c.accounts || []).some(a => a.uid === uid));
    if (!connection) return response.status(404).json({ ok: false, error: 'That account isn\'t one of your connections.' });
    if (connection.valid_until && new Date(connection.valid_until) < new Date()) {
        return response.status(403).json({ ok: false, error: 'consent_expired' });
    }
    const provider = providerOf(connection);
    if (!provider) return response.status(400).json({ ok: false, error: 'Unknown bank provider.' });

    try {
        const account = connection.accounts.find(a => a.uid === uid);
        const result = await provider.getTransactions({ connection, account, from, to, request, user });
        response.status(200).json({
            ok: true,
            from: from,
            to: to,
            transactions: result.transactions,
            truncated: result.truncated === true,
            skipped: Array.isArray(result.skipped) ? result.skipped : []
        });
    } catch (error) {
        // 422: the bank refused this date range (the app then tries a shorter one).
        const rangeRefused = !error.expose && (error.status === 422 || error.status === 400);
        const refused = error.expose && error.status === 403;     // owner only, not in the session, consent ended
        const status = refused ? 403 : (rangeRefused ? 422 : 502);
        const fallback = rangeRefused ? 'The bank refused that date range.' : 'Couldn\'t read this account\'s transactions. Try again shortly.';
        response.status(status).json({ ok: false, error: publicMessage(error, fallback, 'bank-transactions') });
    }
}
