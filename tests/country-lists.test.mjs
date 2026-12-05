// The countries offered in "Connect a bank" (browser: isar.v1/js/bankconnect.js, BANK_COUNTRIES)
// must be exactly the countries the server can connect (api/_providers.js). Finding A8: the two
// lists are kept by hand in two places, so this test catches them drifting apart.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_COUNTRIES } from '../isar.v1/api/_providers.js';

const BANKCONNECT = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1', 'js', 'bankconnect.js');

function browserCountries() {
    const text = readFileSync(BANKCONNECT, 'utf8');
    const list = text.match(/const BANK_COUNTRIES = \[([\s\S]*?)\n\];/);
    assert.ok(list, 'BANK_COUNTRIES not found in js/bankconnect.js');
    return [...list[1].matchAll(/\[\s*'([A-Z]{2})'\s*,/g)].map(m => m[1]);
}

test('A8: the app offers exactly the countries the server can connect', () => {
    const browser = browserCountries();
    assert.ok(browser.length > 0);
    assert.equal(new Set(browser).size, browser.length, 'no country listed twice in the app');
    assert.deepEqual([...browser].sort(), [...SUPPORTED_COUNTRIES].sort());
});
