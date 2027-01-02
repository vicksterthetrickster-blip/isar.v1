// api/delete-account.js — "Delete my account" (Account -> Data & privacy).
//
// POST with the person's own sign-in pass and { confirm: 'DELETE' }.
//   1. requireUser: Supabase says who is calling. The id used below comes ONLY from that answer,
//      never from the request, so nobody can name someone else's account.
//   2. Their bank connections are ended at the provider (best effort: Enable Banking closes the
//      bank's consent "if possible"). A failure is logged and never stops the delete; the access
//      then just runs out by itself.
//      Then their rows are deleted AS THEM (bank_connections, then user_data), so the database's
//      own "own rows only" rules apply, exactly as for every other endpoint.
//   3. Their sign-in itself is deleted with Supabase's admin API. That one step needs the project's
//      service-role key (SUPABASE_SERVICE_ROLE_KEY, set in Vercel only). It's read in this file and
//      nowhere else (tools/check-api-auth.mjs checks), it's never sent to the browser, and it's only
//      ever used for DELETE /auth/v1/admin/users/<the caller's own id>.
// Without the key nothing is deleted at all (503), so an account is never left half-deleted by a
// missing setting. A retry after a failure is safe: deleting what's already gone changes nothing.
//
// Every failure says how far it got, in `code`, so the app knows whether to keep saving:
//   nothing_deleted   refused before anything was deleted
//   rows_not_deleted  deleting the data failed part-way: some of it may be gone
//   rows_deleted      all the data is gone; only the sign-in is left

import { requireUser, deleteRowsAsUser, readRowsAsUser, publicMessage, SUPABASE_URL } from './_server.js';
import { providerOf } from './_providers.js';

// Every table holding the person's data. A new table with a user_id column belongs here too,
// unless people can't delete their own rows in it: daily_snapshots (written only by
// api/cron-daily.js) goes when the sign-in is deleted below, through "on delete cascade"
// (tests/daily-snapshots-sql.test.mjs checks the migration says so). The app lock's own tables
// (isar_private.app_lock...) go the same way.
export const USER_TABLES = ['bank_connections', 'user_data'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_TIMEOUT_MS = 10000;

export default async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'POST') return response.status(405).json({ ok: false, code: 'nothing_deleted', error: 'POST only' });

    const user = await requireUser(request, response);
    if (!user) return;

    if (!request.body || request.body.confirm !== 'DELETE') {
        return response.status(400).json({ ok: false, code: 'nothing_deleted', error: 'Type DELETE to confirm.' });
    }
    const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!serviceKey) {
        console.error('[isar api] delete-account: SUPABASE_SERVICE_ROLE_KEY is not set in Vercel, so nothing was deleted.');
        return response.status(503).json({ ok: false, code: 'nothing_deleted', error: 'Deleting accounts isn\'t switched on yet. Nothing was deleted.' });
    }
    if (!UUID.test(String(user.id))) {
        console.error('[isar api] delete-account: Supabase gave an unexpected user id.');
        return response.status(502).json({ ok: false, code: 'nothing_deleted', error: 'Couldn\'t delete your account. Nothing was deleted.' });
    }

    await endBankConnections(request, user);
    try {
        for (const table of USER_TABLES) await deleteRowsAsUser(request, table, user.id);
    } catch (error) {
        return response.status(502).json({ ok: false, code: 'rows_not_deleted', error: publicMessage(error, 'Couldn\'t delete all of your data. Try again shortly.', 'delete-account rows') });
    }

    try {
        await deleteSignIn(user.id, serviceKey);
    } catch (error) {
        return response.status(502).json({ ok: false, code: 'rows_deleted', error: publicMessage(error, 'Your data was deleted, but your sign-in couldn\'t be.', 'delete-account user') });
    }
    response.status(200).json({ ok: true });
}

// Best effort, all at once: each connection whose provider can end it (endConnection) is ended,
// so the bank's consent closes now. Nothing here can stop the delete: the rows (and the session
// ids in them) are deleted next either way, and an unended consent expires by itself.
async function endBankConnections(request, user) {
    let connections;
    try {
        connections = await readRowsAsUser(request, 'bank_connections', 'provider,session_id');
    } catch (error) {
        console.error('[isar api] delete-account: couldn\'t read the bank connections to end them:', error.message);
        return;
    }
    await Promise.all(connections.map(async connection => {
        const provider = providerOf(connection);
        if (!provider || typeof provider.endConnection !== 'function' || !connection.session_id) return;
        try {
            await provider.endConnection({ connection, user, request });
        } catch (error) {
            console.error('[isar api] delete-account: couldn\'t end a ' + (connection.provider || 'enablebanking') + ' connection:', error.message);
        }
    }));
}

// 404 means it's already gone (e.g. a retry), which is what was asked for.
async function deleteSignIn(userId, serviceKey) {
    const reply = await fetch(SUPABASE_URL + '/auth/v1/admin/users/' + encodeURIComponent(userId), {
        method: 'DELETE',
        headers: { apikey: serviceKey, authorization: 'Bearer ' + serviceKey },
        signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS)
    });
    if (!reply.ok && reply.status !== 404) {
        throw new Error('Supabase refused to delete the user: ' + reply.status + ' ' + (await reply.text()).slice(0, 200));
    }
}
