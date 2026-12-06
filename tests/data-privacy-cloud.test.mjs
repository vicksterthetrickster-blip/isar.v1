// Fix round, M1 / HIGH 1: clearing or deleting your data pauses uploads to your Isar account
// (cloud.js pauseCloudUploads), and only switches them back on when NOTHING was deleted online.
// Before, a failed delete set cloudReady = true by hand: an offline or part-done delete could then
// upload this device's copy straight back, and a failed clear could switch on uploads that
// start-up hadn't allowed yet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, read, scriptOrder } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const SESSION = { userId: '11111111-2222-3333-4444-555555555555', name: 'Test', email: 't@example.com' };

// A signed-in app with a fake Supabase. `deleteError` is what clearing the online copy answers.
function signedInApp({ online = true, deleteError = null, ready = true } = {}) {
    const calls = { upserts: 0, deletes: 0, signOuts: 0 };
    const client = {
        from: () => ({
            delete: () => ({ eq: async () => { calls.deletes++; return { error: deleteError }; } }),
            upsert: () => { calls.upserts++; return { select: () => ({ single: async () => ({ data: { updated_at: 'x' }, error: null }) }) }; }
        }),
        auth: { signOut: async () => { calls.signOuts++; } }
    };
    const app = loadBrowser(APP_FILES, {
        storage: { 'isar.auth.v1': JSON.stringify({ session: SESSION }) },
        globals: { supabase: { createClient: () => client }, navigator: { onLine: online, userAgent: 'node-test' } }
    });
    const seen = { toasts: [], notices: [], reloads: 0, pending: null };
    app.showToast = message => seen.toasts.push(message);
    app.showNotice = (title, message) => seen.notices.push(title + ': ' + message);
    app.showTypedConfirm = (title, message, label, onConfirm) => { seen.pending = onConfirm(); };
    app.location.reload = () => { seen.reloads++; };
    read(app, 'cloudReady = ' + ready);
    app.localStorage.setItem(read(app, 'STORAGE_KEY'), JSON.stringify({ mine: true }));
    read(app, 'cloudMeta').dirtyAt = new Date().toISOString();         // a change waiting to upload
    return { app, calls, seen };
}

function serverError(message, status, code) {
    const error = new Error(message);
    if (status) error.status = status;
    if (code) error.code = code;
    return error;
}

const uploadsOn = app => read(app, 'cloudReady') && !read(app, 'cloudPaused');

test('M1: a failed clear puts uploads back exactly as they were, and keeps your data', async () => {
    const { app, calls, seen } = signedInApp({ deleteError: { message: 'refused' } });
    app.resetSavedData();
    await seen.pending;
    assert.equal(calls.deletes, 1);
    assert.equal(uploadsOn(app), true, 'uploads were on before, so they are on again');
    assert.equal(seen.reloads, 0);
    assert.ok(app.localStorage.getItem(read(app, 'STORAGE_KEY')));

    // Start-up hadn't compared with the online copy yet: a failed clear must not switch uploads on.
    const early = signedInApp({ deleteError: { message: 'refused' }, ready: false });
    early.app.resetSavedData();
    await early.seen.pending;
    assert.equal(read(early.app, 'cloudReady'), false);
    assert.equal(read(early.app, 'cloudPaused'), false);
    await early.app.uploadToCloud();
    assert.equal(early.calls.upserts, 0);
});

test('M1: a delete cut off mid-way (offline) keeps uploads paused and your data on this device', async () => {
    const { app, calls, seen } = signedInApp();
    app.callServer = async () => { throw new TypeError('Failed to fetch'); };
    await app.deleteMyAccount();
    assert.equal(read(app, 'cloudReady'), false);
    assert.equal(read(app, 'cloudPaused'), true);
    app.keepCloudInSync();
    await app.uploadToCloud();
    assert.equal(await app.cloudSettled(), false, 'a bank sync may not add accounts meanwhile');
    assert.equal(calls.upserts, 0, 'nothing is uploaded back');
    assert.ok(app.localStorage.getItem(read(app, 'STORAGE_KEY')), 'your data stays here');
    assert.equal(seen.reloads, 0);
    assert.match(seen.notices[0], /stopped saving/);

    // Known to be offline before starting: nothing is even tried.
    const offline = signedInApp({ online: false });
    let called = false;
    offline.app.callServer = async () => { called = true; };
    await offline.app.deleteMyAccount();
    assert.equal(called, false);
    assert.equal(uploadsOn(offline.app), true);
});

test('M1: data deleted but the sign-in left (rows_deleted) clears this device and signs out, like success', async () => {
    const { app, calls, seen } = signedInApp();
    app.callServer = async () => { throw serverError('Your data was deleted, but your sign-in couldn\'t be.', 502, 'rows_deleted'); };
    await app.deleteMyAccount();
    assert.equal(app.localStorage.getItem(read(app, 'STORAGE_KEY')), null);
    assert.equal(JSON.parse(app.localStorage.getItem('isar.auth.v1')).session, null, 'signed out here');
    assert.equal(calls.signOuts, 1);
    assert.equal(calls.upserts, 0);
    assert.equal(read(app, 'cloudPaused'), true, 'never resumed');
    assert.match(seen.notices[0], /^Your data was deleted/);
    assert.equal(seen.reloads, 0, 'waits for the notice to be closed');
    read(app, 'modalQueue').shift()();
    assert.equal(seen.reloads, 1);
});

test('M1: only an answer that says nothing was deleted switches uploads back on', async () => {
    for (const [error, resumes] of [
        [serverError('Deleting accounts isn\'t switched on yet. Nothing was deleted.', 503, 'nothing_deleted'), true],
        [serverError('Type DELETE to confirm.', 400), true],
        [serverError('Couldn\'t delete all of your data.', 502, 'rows_not_deleted'), false],
        [serverError('Isar\'s server had a problem (500).', 500), false]
    ]) {
        const { app, calls } = signedInApp();
        app.callServer = async () => { throw error; };
        await app.deleteMyAccount();
        assert.equal(uploadsOn(app), resumes, error.message);
        assert.ok(app.localStorage.getItem(read(app, 'STORAGE_KEY')), 'your data stays here');
        assert.equal(calls.signOuts, 0);
    }
});

test('M1: the server reply error carries the status and code', async () => {
    const { app } = signedInApp();
    const reply = { ok: false, status: 502, json: async () => ({ ok: false, code: 'rows_deleted', error: 'gone' }) };
    await assert.rejects(app.readServerReply(reply), e => e.status === 502 && e.code === 'rows_deleted' && e.message === 'gone');
});
