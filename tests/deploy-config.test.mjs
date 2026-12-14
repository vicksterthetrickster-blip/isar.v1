// The deployed folder (isar.v1/) must declare its server code as ES modules.
//
// Without isar.v1/package.json, Vercel compiled api/*.js from ES modules to CommonJS. But the
// repo-root package.json (dev tools, "type": "module") was bundled next to them, so Node loaded
// the CommonJS output as an ES module and every endpoint failed with
// "ReferenceError: exports is not defined in ES module scope" (found 14 Dec).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');

test('isar.v1/package.json exists and says "type": "module", with nothing Vercel would install or run', () => {
    let pkg;
    try {
        pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8'));
    } catch (e) {
        assert.fail('isar.v1/package.json is missing or not valid JSON: every API endpoint crashes on Vercel without it (' + e.message + ')');
    }
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.private, true);
    for (const key of ['dependencies', 'devDependencies', 'scripts', 'main', 'exports']) {
        assert.equal(pkg[key], undefined, 'isar.v1/package.json must not have "' + key + '"');
    }
});

test('the server code is ES modules only (no require, module.exports or __dirname)', () => {
    const API = join(APP, 'api');
    for (const file of readdirSync(API).filter(f => f.endsWith('.js'))) {
        const code = readFileSync(join(API, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
        assert.ok(!/\brequire\s*\(|\bmodule\.exports\b|\bexports\.\w+\s*=|__dirname|__filename/.test(code), file);
    }
});
