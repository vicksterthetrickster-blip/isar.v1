// U2: every amount is formatted by one helper (formatCurrency in js/util.js) on the browser's own
// Intl.NumberFormat: the reader's number style and each currency's own decimals.
// U1: "Updated 2h ago" (formatTimeAgo).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, scriptOrder } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1', 'js');

test('U2: each currency keeps its own decimals (JPY none, EUR two)', () => {
    const app = loadBrowser(['util.js']);
    assert.equal(app.formatCurrency(1234.5, 'AUD', { locale: 'en-US' }), '$1,234.50');
    assert.equal(app.formatCurrency(1234.5, 'JPY', { locale: 'en-US' }), '¥1,235');
    assert.equal(app.formatCurrency(1234.5, 'KRW', { locale: 'en-US' }), '₩1,235');
    assert.equal(app.formatCurrency(5, 'EUR', { locale: 'en-US' }), '€5.00');       // min decimals too, not "€5"
});

test('U2: the reader\'s own number style is used', () => {
    const app = loadBrowser(['util.js']);
    assert.equal(app.formatCurrency(1234.5, 'EUR', { locale: 'de-DE' }), '1.234,50 €');
    assert.equal(app.formatCurrency(1234.5, 'EUR', { locale: 'en-IE' }), '€1,234.50');
});

test('U2: navigator.language decides the style when no locale is given', () => {
    const app = loadBrowser(['util.js'], { globals: { navigator: { language: 'de-DE' } } });
    assert.equal(app.formatCurrency(1234.5, 'EUR'), '1.234,50 €');
    const noLanguage = loadBrowser(['util.js']);                    // the test sandbox has none
    assert.equal(noLanguage.formatCurrency(1234.5, 'USD'), '$1,234.50');
});

test('U2: minus, plus and zero signs', () => {
    const app = loadBrowser(['util.js']);
    assert.equal(app.formatCurrency(-5300, 'AUD', { locale: 'en-US' }), '−$5,300.00');
    assert.equal(app.formatCurrency(12, 'AUD', { locale: 'en-US', sign: 'always' }), '+$12.00');
    assert.equal(app.formatCurrency(-0.001, 'AUD', { locale: 'en-US' }), '$0.00');        // rounds to zero: no "−$0.00"
    assert.equal(app.formatCurrency(-0.4, 'AUD', { locale: 'en-US', whole: true }), '$0');
});

test('fix 4: an amount that is not a number shows a dash, never a made-up $0.00', () => {
    const app = loadBrowser(APP_FILES);
    for (const amount of [NaN, Infinity, -Infinity, undefined, 'abc', {}]) {
        assert.equal(app.formatCurrency(amount, 'AUD', { locale: 'en-US' }), '—', String(amount));
        assert.equal(app.formatCurrency(amount, 'AUD', { locale: 'en-US', sign: 'always' }), '—');
        assert.equal(app.formatAmount(amount, 'AUD'), '—', 'no code after the dash');
    }
    assert.equal(app.formatCurrency(0, 'AUD', { locale: 'en-US' }), '$0.00', 'a real zero is still a zero');
    assert.equal(app.formatCurrency('12.5', 'AUD', { locale: 'en-US' }), '$12.50', 'a number saved as text still works');
});

test('U2: whole numbers, and more decimals for small prices', () => {
    const app = loadBrowser(['util.js']);
    assert.equal(app.formatCurrency(1234.56, 'AUD', { locale: 'en-US', whole: true }), '$1,235');
    assert.equal(app.formatCurrency(0.1234, 'USD', { locale: 'en-US', maxDigits: 4 }), '$0.1234');
});

test('fix 6: signed changes: real minus, no sign on zero, the code once', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.formatCurrency(-0.001, 'AUD', { locale: 'en-US', sign: 'always' }), '$0.00', 'not "−$0.00"');
    assert.equal(app.formatCurrency(0, 'AUD', { locale: 'en-US', sign: 'always' }), '$0.00');
    assert.equal(app.formatCurrency(-12, 'AUD', { locale: 'en-US', sign: 'always' }), '−$12.00');
    assert.match(app.formatAmount(12, 'CHF', false, undefined, 'always'), /^\+CHF\s12\.00$/, 'not "+CHF 12.00 CHF"');
    assert.equal(app.formatAmount(-12, 'AUD', false, undefined, 'always'), '−$12.00 AUD');
    assert.equal(app.formatTransactionAmount(-0.004, 'EUR'), '€0.00');
    assert.equal(app.formatTransactionAmount(5, 'EUR'), '+€5.00');
});

test('fix 7: percentages and quantities follow the reader\'s number style', () => {
    const app = loadBrowser(['util.js']);
    assert.equal(app.formatPercent(3.25, { locale: 'en-US' }), '3.3%');
    assert.match(app.formatPercent(3.25, { locale: 'de-DE' }), /^3,3\s%$/);
    assert.equal(app.formatPercent(-12.04, { locale: 'en-US', sign: 'always' }), '−12.0%');
    assert.equal(app.formatPercent(4, { locale: 'en-US', sign: 'always' }), '+4.0%');
    assert.equal(app.formatPercent(-0.01, { locale: 'en-US', sign: 'always' }), '0.0%', 'no sign on a zero');
    assert.equal(app.formatPercent(5, { locale: 'en-US', sign: 'always', decimals: 0 }), '+5%');
    assert.equal(app.formatPercent(null), '—');
    assert.equal(app.formatQuantity(1234.12345678, { locale: 'en-US' }), '1,234.12345678');
    assert.equal(app.formatQuantity(1234.5, { locale: 'de-DE' }), '1.234,5');
    assert.equal(app.formatQuantity(undefined), '—');
});

test('U2: formatAmount adds the currency code, once', () => {
    const app = loadBrowser(APP_FILES);
    assert.equal(app.formatAmount(-5300, 'AUD'), '−$5,300.00 AUD');
    assert.equal(app.formatAmount(5300, 'JPY'), '¥5,300 JPY');
    assert.equal(app.formatAmount(120, 'CHF'), 'CHF 120.00');            // the symbol already is the code
    assert.equal(app.formatAmount(1234.5, 'USD', true), '$1,235 USD');
});

// The bug class, blocked: money built by hand from a symbol and toLocaleString / toFixed.
test('U2: no browser file builds an amount by hand from a currency symbol', () => {
    const offenders = [];
    for (const file of readdirSync(JS_DIR).filter(f => f.endsWith('.js'))) {
        readFileSync(join(JS_DIR, file), 'utf8').split('\n').forEach((line, i) => {
            if (/CURRENCY_META\[[^\]]*\]\.symbol|\bmeta\.symbol\b|\bformatMoney\s*\(/.test(line)) offenders.push(file + ':' + (i + 1) + '  ' + line.trim());
            // fix 6: a sign glued on by hand ("(up ? '+' : '−') + formatCurrency(Math.abs(x))") gave
            // "−$0.00" and "+CHF 12.00 CHF". Use formatCurrency / formatAmount with sign: 'always'.
            if (/['"][+−-]['"]\s*\)?\s*\+\s*format(?:Currency|Amount)\(/.test(line)) offenders.push(file + ':' + (i + 1) + '  ' + line.trim());
            // fix 7: percentages and quantities glued from toFixed / an 'en-US' toLocaleString ignore
            // the reader's number style. Use formatPercent / formatQuantity (util.js).
            if (/\+\s*['"]\s?%(?!;)|toLocaleString\(\s*['"]en/.test(line)) offenders.push(file + ':' + (i + 1) + '  ' + line.trim());
        });
    }
    assert.deepEqual(offenders, [], 'Format money with formatCurrency / formatAmount (util.js, accounts.js) instead:\n' + offenders.join('\n'));
});

test('U1: formatTimeAgo says how long ago, in short words', () => {
    const app = loadBrowser(['util.js']);
    const now = Date.parse('2026-12-05T12:00:00Z');
    assert.equal(app.formatTimeAgo(now - 20 * 1000, now), 'just now');
    assert.equal(app.formatTimeAgo(now - 5 * 60000, now), '5m ago');
    assert.equal(app.formatTimeAgo(now - 2 * 3600000, now), '2h ago');
    assert.equal(app.formatTimeAgo(now - 3 * 86400000, now), '3d ago');
    assert.equal(app.formatTimeAgo(now - 120 * 86400000, now), '4mo ago');
    assert.equal(app.formatTimeAgo(now + 60000, now), 'just now');             // a clock a little ahead never says "−1m"
});
