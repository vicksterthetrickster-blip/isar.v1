// Proves tools/lint-browser.mjs's isar/no-data-in-handler check fires: a value pasted into an
// inline handler's code (S4) must fail the lint. Works on a temporary copy of isar.v1, so the
// planted bad line never touches the real app.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LINT = join(ROOT, 'tools', 'lint-browser.mjs');

function lintWith(plantedLine) {
    const dir = mkdtempSync(join(tmpdir(), 'isar-lint-'));
    try {
        const app = join(dir, 'isar.v1');
        cpSync(join(ROOT, 'isar.v1'), app, { recursive: true, filter: src => !src.includes('node_modules') });
        if (plantedLine) {
            const file = join(app, 'js', 'accounts.js');
            writeFileSync(file, readFileSync(file, 'utf8') + '\n' + plantedLine + '\n');
        }
        return spawnSync(process.execPath, [LINT], { env: { ...process.env, ISAR_APP_DIR: app }, encoding: 'utf8' });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const RULE = 'isar/no-data-in-handler';

test('the real browser code has no values pasted into inline handlers', () => {
    const run = lintWith(null);
    assert.ok(!run.stdout.includes(RULE), run.stdout);
});

test('a quoted id concatenated into onclick fails the lint', () => {
    const run = lintWith('function plantedRow(a) { return \'<div onclick="openAccount(\\\'\' + a.id + \'\\\')">\'; }');
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stdout, /accounts\.js:\d+:\d+\s+error .*isar\/no-data-in-handler/);
});

test('a template-literal value inside onclick fails the lint', () => {
    const run = lintWith('function plantedItem(code) { return `<button onclick="selectCurrency(\'${code}\')">`; }');
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stdout, /isar\/no-data-in-handler/);
});

test('the safe data-id pattern passes', () => {
    const run = lintWith('function plantedSafe(a) { return \'<div data-id="\' + escapeHTML(a.id) + \'" onclick="openAccount(this.dataset.id)">\'; }');
    assert.ok(!run.stdout.includes(RULE), run.stdout);
});

// isar/no-foreign-let-write: a file may only change another file's top-level `let` through a
// function in that file (data & privacy once set cloud.js's cloudReady directly; see cloud.js).
const FOREIGN = 'isar/no-foreign-let-write';

test('the real browser code never writes another file\'s variables', () => {
    const run = lintWith(null);
    assert.ok(!run.stdout.includes(FOREIGN), run.stdout);
});

test('setting cloud.js\'s cloudReady from another file fails the lint', () => {
    const run = lintWith('function plantedResume() { cloudReady = true; }');
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stdout, /accounts\.js:\d+:\d+\s+error .*cloudReady.*isar\/no-foreign-let-write/);
});

test('the shared screen variables in state.js may still be set anywhere', () => {
    const run = lintWith('function plantedPick(code) { activeCurrency = code; }');
    assert.ok(!run.stdout.includes(FOREIGN), run.stdout);
});
