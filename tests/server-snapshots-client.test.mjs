// The app's side of the daily server job: loading your daily_snapshots rows (cloud.js
// loadServerSnapshots) and merging them by date with this device's own snapshots
// (snapshots.js mergeServerSnapshots), so the graph gets a point for days the app was closed.
// Also: the browser code never names a server-only secret.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, read, plain, scriptOrder } from './helpers/load-browser.mjs';
import { problemsIn, serviceKeyProblems, serviceRoleImportProblems } from '../tools/check-api-auth.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const SESSION = { userId: '11111111-2222-3333-4444-555555555555', name: 'Test', email: 't@example.com' };
const local = (date, balances) => ({ date, balances, rates: { AUD: 1, EUR: 0.6 }, ratesDate: date });

test('server days fill the gaps; a day this device has keeps its own snapshot', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [local('2026-12-01', { bank: 1, cash: 5 }), local('2026-12-04', { bank: 4, cash: 5 })];
    const rows = [
        { day: '2026-12-01', balances: { bank: 999 } },          // this device has the day: ignored
        { day: '2026-12-02', balances: { bank: 2 } },
        { day: '2026-12-03', balances: { bank: 3 } }
    ];
    const merged = plain(app.mergeServerSnapshots(saved, rows, '2026-12-04'));
    assert.deepEqual(merged.map(s => s.date), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    assert.equal(merged[0].balances.bank, 1, 'the device\'s own snapshot wins');
    assert.deepEqual(merged[1], { date: '2026-12-02', balances: { bank: 2 }, rates: {}, ratesDate: null });
});

test('unusable rows, future days and non-number balances are left out; nothing new = null', () => {
    const app = loadBrowser(APP_FILES);
    const saved = [local('2026-12-04', { bank: 4 })];
    const rows = [
        { day: '2026-12-05', balances: { bank: 5 } },                       // after today
        { day: 'not a day', balances: { bank: 1 } },
        { day: '2026-12-02', balances: null },
        { day: '2026-12-03', balances: { bank: 'NaN', other: Infinity } },  // nothing usable
        null
    ];
    assert.equal(app.mergeServerSnapshots(saved, rows, '2026-12-04'), null);
    const kept = plain(app.mergeServerSnapshots(saved, [{ day: '2026-12-02', balances: { bank: 2, bad: '3' } }], '2026-12-04'));
    assert.deepEqual(kept[0].balances, { bank: 2 });
});

// A signed-in app whose Supabase answers `rows` for daily_snapshots, recording what was asked.
function signedInApp(rows, { error = null } = {}) {
    const asked = [];
    const client = {
        from: table => ({
            select: columns => ({
                gte: (column, value) => ({
                    order: async () => { asked.push({ table, columns, column, value }); return { data: rows, error }; }
                })
            }),
            // The upload a save triggers (cloud.js uploadToCloud).
            upsert: () => ({ select: () => ({ single: async () => ({ data: { updated_at: 'x' }, error: null }) }) })
        }),
        auth: { signOut: async () => {} }
    };
    const app = loadBrowser(APP_FILES, {
        storage: { 'isar.auth.v1': JSON.stringify({ session: SESSION }) },
        globals: { supabase: { createClient: () => client }, navigator: { onLine: true, userAgent: 'node-test' } }
    });
    app.renderGraph = () => {};
    app.refreshActiveTab = () => {};
    return { app, asked };
}

test('loads only after the online comparison, merges, saves, and next time asks only for newer days', async () => {
    const today = read(signedInApp([]).app, 'localISODate(new Date())');
    const yesterday = read(signedInApp([]).app, 'shiftISODate(localISODate(new Date()), -1)');
    const { app, asked } = signedInApp([{ day: yesterday, balances: { 'enablebanking-x': 12.5 } }]);

    assert.equal(await app.loadServerSnapshots(), false, 'not before the comparison with the online copy');
    assert.equal(asked.length, 0);

    read(app, 'cloudReady = true');
    assert.equal(await app.loadServerSnapshots(), true);
    assert.equal(asked[0].table, 'daily_snapshots');
    assert.equal(asked[0].columns, 'day, balances');
    assert.ok(asked[0].value < today, 'the first time it asks for the past two years');
    assert.deepEqual(plain(read(app, 'SAVED').snapshots.map(s => s.date)), [yesterday]);
    assert.ok(JSON.parse(app.localStorage.getItem(read(app, 'STORAGE_KEY'))).snapshots.length === 1, 'saved on the device');
    assert.equal(read(app, 'cloudMeta').serverSnapshotsDay, yesterday);

    // The graph now has a point for that day, with the bank's balance.
    read(app, 'ACCOUNTS').push(app.makeAccount({ id: 'enablebanking-x', name: 'Bank', balance: 20, currency: 'EUR' }));
    const record = plain(app.getHistoryRecords()).find(r => r.date === yesterday);
    assert.equal(record.balances['enablebanking-x'], 12.5);

    assert.equal(await app.loadServerSnapshots(), false, 'nothing new the second time');
    assert.equal(asked[1].value, yesterday, 'asks only from the newest day it has seen');
});

test('a failed read changes nothing and is tried again next start', async () => {
    const { app } = signedInApp(null, { error: { message: 'relation "daily_snapshots" does not exist' } });
    read(app, 'cloudReady = true');
    const warn = console.warn;
    console.warn = () => {};
    try {
        assert.equal(await app.loadServerSnapshots(), false);
    } finally {
        console.warn = warn;
    }
    assert.equal(read(app, 'SAVED').snapshots.length, 0);
    assert.equal(read(app, 'cloudMeta').serverSnapshotsDay, undefined);
});

test('the demo never asks the server', async () => {
    const app = loadBrowser(APP_FILES, { storage: { 'isar.auth.v1': JSON.stringify({ session: { demo: true, userId: 'demo' } }) } });
    assert.equal(await app.loadServerSnapshots(), false);
});

// --- Secrets stay on the server ---

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');

test('the browser bundle names no server-only secret (service-role key, sb_secret_, CRON_SECRET)', () => {
    const files = {};
    readdirSync(join(APP, 'js')).filter(f => f.endsWith('.js')).forEach(f => { files['js/' + f] = readFileSync(join(APP, 'js', f), 'utf8'); });
    ['index.html', 'sw.js', 'privacy.html', 'terms.html', 'manifest.webmanifest'].forEach(f => { files[f] = readFileSync(join(APP, f), 'utf8'); });
    assert.deepEqual(serviceKeyProblems(files), []);
    const everything = Object.values(files).join('\n');
    assert.ok(!/SUPABASE_SERVICE_ROLE_KEY|service_role|sb_secret_|CRON_SECRET/.test(everything));
    // No JSON Web Token (the old service_role key's format) anywhere in what the browser loads.
    assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(everything));
    assert.equal(serviceKeyProblems({ 'js/x.js': 'CRON_SECRET' }).length, 1);
});

test('scheduled endpoints must check the CRON_SECRET; only they may use the master-key database helper', () => {
    assert.match(problemsIn('cron-daily.js', 'export default async function handler(request, response) {}').join(), /requireCron/);
    assert.deepEqual(problemsIn('cron-daily.js', 'if (!requireCron(request, response)) return; import { serviceRest } from \'./_service-role.js\';'), []);
    assert.match(problemsIn('bank-sync.js', 'requireUser(request, response); import { serviceRest } from \'./_service-role.js\';').join(), /_service-role\.js/);
    assert.match(problemsIn('cron-daily.js', '// requireCron(request, response)').join(), /requireCron/, 'a comment doesn\'t count');
});

test('review finding 5: a helper ("_" file) may not import _service-role.js either', () => {
    const imports = 'import { serviceRest } from \'./_service-role.js\';';
    assert.equal(serviceRoleImportProblems('_helpers.js', imports).length, 1);
    assert.equal(serviceRoleImportProblems('_server.js', 'const x = await import(\'./_service-role.js\');').length, 1);
    assert.equal(serviceRoleImportProblems('delete-account.js', imports).length, 1, 'delete-account.js reads the key itself; it never needs this helper');
    assert.deepEqual(serviceRoleImportProblems('cron-daily.js', imports), []);
    assert.deepEqual(serviceRoleImportProblems('_helpers.js', '// see _service-role.js'), []);
});
