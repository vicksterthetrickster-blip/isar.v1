// F2 (UI Expert review, 25 Dec 2026): money boxes read amounts the way people type or paste them.
// Before, the boxes were type="number" and the code used Number(raw), so "1,234.50" (copied from
// a bank app) was refused with "Enter an amount of 0 or more.", which wasn't the real problem.
// A wrong read here changes saved money, so every accepted shape is pinned below.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, scriptOrder, read } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const JS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1', 'js');

const english = () => loadBrowser(['util.js'], { globals: { navigator: { language: 'en-AU' } } });
const german = () => loadBrowser(['util.js'], { globals: { navigator: { language: 'de-DE' } } });

test('F2: plain amounts read exactly as Number() did', () => {
    const app = english();
    for (const [typed, amount] of [['1234', 1234], ['1234.5', 1234.5], ['1234.50', 1234.5], ['0', 0], ['0.01', 0.01], ['.5', 0.5], [' 12 ', 12], ['5.', 5]]) {
        assert.equal(app.parseMoneyInput(typed), amount, typed);
    }
});

test('F2: thousands separators are accepted in both number styles', () => {
    const app = english();
    assert.equal(app.parseMoneyInput('1,234.50'), 1234.5);
    assert.equal(app.parseMoneyInput('1.234,50'), 1234.5);          // German style
    assert.equal(app.parseMoneyInput('1 234,50'), 1234.5);          // French style (space)
    assert.equal(app.parseMoneyInput('1 234,50'), 1234.5);     // narrow no-break space, as Intl writes it
    assert.equal(app.parseMoneyInput("1'234.50"), 1234.5);          // Swiss style
    assert.equal(app.parseMoneyInput('1,234,567.89'), 1234567.89);
    assert.equal(app.parseMoneyInput('1.234.567,89'), 1234567.89);
    assert.equal(app.parseMoneyInput('1,234,567'), 1234567);
    assert.equal(app.parseMoneyInput('12,34,567.50'), 1234567.5);   // Indian lakh grouping
    assert.equal(app.parseMoneyInput('1,5'), 1.5);                  // a comma as the decimal mark
    assert.equal(app.parseMoneyInput('0,125'), 0.125);              // "0,125" can't be thousands
});

test('F2: currency signs and codes around the amount are ignored', () => {
    const app = english();
    assert.equal(app.parseMoneyInput('$1,234'), 1234);
    assert.equal(app.parseMoneyInput('A$1,234.50'), 1234.5);
    assert.equal(app.parseMoneyInput('€ 1.234,50'), 1234.5);
    assert.equal(app.parseMoneyInput('1.234,50 €'), 1234.5);
    assert.equal(app.parseMoneyInput('AUD 99.95'), 99.95);
    assert.equal(app.parseMoneyInput('99.95 USD'), 99.95);
});

test('F2: one separator then exactly three digits follows the reader\'s own number style', () => {
    // "1,234" and "1.234" can mean a thousand or one-point-something. Isar shows amounts in the
    // reader's style, so the same style decides here. (A money box then refuses 1.234 for a
    // 2-decimal currency, with "Did you mean 1,234?": see the review tests below.)
    assert.equal(english().parseMoneyInput('1,234'), 1234);
    assert.equal(english().parseMoneyInput('1.234'), 1.234);       // same as Number('1.234') before
    assert.equal(german().parseMoneyInput('1.234'), 1234);
    assert.equal(german().parseMoneyInput('1,234'), 1.234);
});

test('F2: anything that is not a plain amount is refused, never guessed', () => {
    const app = english();
    for (const typed of ['', '   ', 'abc', '12k', '1e5', 'Infinity', '0x10', '1,2,3', '1,23,4.00', '1.234.5', '1,234,5', '1.2.3,4', '1,234.5,6', '$', '.', ',', '12..5', '--5', '5-']) {
        assert.ok(Number.isNaN(app.parseMoneyInput(typed)), JSON.stringify(typed) + ' should be refused');
    }
});

test('F2: a minus sign is read, so the form can say "can\'t be negative" instead of guessing', () => {
    const app = english();
    assert.equal(app.parseMoneyInput('-5'), -5);
    assert.equal(app.parseMoneyInput('−12.50'), -12.5);       // the real minus sign Isar shows
    assert.equal(app.parseMoneyInput('-$1,234'), -1234);
});

test('F2: readMoneyInput gives a clear reason for each refusal', () => {
    const app = english();
    assert.equal(app.readMoneyInput('1,234.50').amount, 1234.5);
    assert.match(app.readMoneyInput('').error, /Enter an amount/);
    assert.match(app.readMoneyInput('-5').error, /can.t be negative/);
    const bad = app.readMoneyInput('12k').error;
    assert.match(bad, /12k/);                                       // says what it couldn't read
    assert.match(bad, /1,234\.50/);                                 // and shows an example in the reader's style
    assert.match(german().readMoneyInput('abc').error, /1\.234,50/);
});

// A tiny stand-in for the page: just the elements the save functions read and write.
function withForm(app, values) {
    const elements = {};
    for (const [id, value] of Object.entries(values)) elements[id] = { value, innerText: '', style: {} };
    app.document.getElementById = id => elements[id] || (elements[id] = { value: '', innerText: '', style: {} });
    return elements;
}

test('F2: "Update balance" saves a pasted "1,234.50" as 1234.50', () => {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    read(app, 'ACCOUNTS').push({ id: 'acct-1', name: 'Savings', kind: 'bank', type: 'Savings', currency: 'AUD', balance: 10, history: [] });
    read(app, 'openAccountId = "acct-1"');
    const saved = [];
    app.updateLinkedAccount = (id, changes) => saved.push([id, changes.balance]);
    app.closeModalAndReset = () => {};
    const form = withForm(app, { 'acct-form-balance': '1,234.50' });
    app.saveUpdatedBalance();
    assert.equal(form['acct-form-error'], undefined, 'no error shown');
    assert.deepEqual(saved.map(s => [s[0], s[1]]), [['acct-1', 1234.5]]);
});

test('F2: "Update balance" shows the real problem and saves nothing for "12k"', () => {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    read(app, 'ACCOUNTS').push({ id: 'acct-1', name: 'Savings', kind: 'bank', type: 'Savings', currency: 'AUD', balance: 10, history: [] });
    read(app, 'openAccountId = "acct-1"');
    let saves = 0;
    app.updateLinkedAccount = () => { saves++; };
    const form = withForm(app, { 'acct-form-balance': '12k' });
    app.saveUpdatedBalance();
    assert.equal(saves, 0);
    assert.match(form['acct-form-error'].innerText, /12k/);
});

test('F2: adding a bank by hand saves a pasted "1.234,50" as 1234.50', () => {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    const added = [];
    app.addLinkedAccount = (name, balance, currency) => added.push([balance, currency]);
    app.closeModalAndReset = () => {};
    app.showToast = () => {};
    withForm(app, { 'link-balance': '1.234,50', 'link-currency': 'EUR' });
    app.finishLinking();
    assert.deepEqual(added.map(a => [a[0], a[1]]), [[1234.5, 'EUR']]);
});

test('F2: adding a manual account saves a pasted "$1,234" as 1234', () => {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    const added = [];
    app.addManualAccount = (kind, name, amount) => added.push(amount);
    app.closeModalAndReset = () => {};
    app.showToast = () => {};
    withForm(app, { 'manual-name': 'House', 'manual-amount': '$1,234', 'manual-kind': 'property', 'manual-currency': 'AUD' });
    app.saveManualAccount();
    assert.deepEqual([...added], [1234]);
});

test('F2: money boxes are text boxes with a decimal keypad, read by the forgiving reader', () => {
    // A type="number" box hands the code an empty string for "1,234.50", so no reader can help.
    for (const file of ['accounts.js', 'accounttypes.js', 'connect.js', 'holdings.js']) {
        const source = readFileSync(join(JS_DIR, file), 'utf8');
        assert.doesNotMatch(source, /type="number"/, file + ' has a type="number" box');
        assert.doesNotMatch(source, /Number\(raw\)/, file + ' reads a typed amount with Number()');
        assert.doesNotMatch(source, /formInputHTML\([^\n]*'number'\)/, file + ' asks formInputHTML for a type="number" box');
    }
    const accounts = readFileSync(join(JS_DIR, 'accounts.js'), 'utf8');
    assert.match(accounts, /formInputHTML\('acct-form-balance'[^\n]*'money'\)/);
    assert.match(readFileSync(join(JS_DIR, 'accounttypes.js'), 'utf8'), /formInputHTML\('manual-amount'[^\n]*'money'\)/);
    assert.match(readFileSync(join(JS_DIR, 'connect.js'), 'utf8'), /id="link-balance" type="text" inputmode="decimal"/);
});

test('F2: saving the pre-filled balance unchanged never moves it, in any number style', () => {
    // In German style one dot then three digits means thousands, so the pre-fill is rounded to
    // cents (what's saved anyway) and written in the reader's own style ("1234,57", numberInputValue).
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'de-DE', onLine: false, userAgent: 'node-test' } } });
    read(app, 'ACCOUNTS').push({ id: 'acct-1', name: 'Savings', kind: 'bank', type: 'Savings', currency: 'EUR', balance: 1234.567, history: [] });
    read(app, 'openAccountId = "acct-1"');
    let fields = '';
    app.showAccountForm = (title, html) => { fields = html; };
    app.openUpdateBalance();
    const prefilled = fields.match(/id="acct-form-balance"[^>]*value="([^"]*)"/)[1];
    const saved = [];
    app.updateLinkedAccount = (id, changes) => saved.push(changes.balance);
    app.closeModalAndReset = () => {};
    withForm(app, { 'acct-form-balance': prefilled });
    app.saveUpdatedBalance();
    assert.deepEqual([...saved], [1234.57]);
});

// --- Constible review of F2 (25 Dec 2026): limits, other scripts, codes, decimals, holdings ---

const inLocale = language => loadBrowser(['util.js'], { globals: { navigator: { language } } });

test('review: an endless or huge amount is refused, never saved as Infinity or with lost cents', () => {
    const app = english();
    // 400 nines is Infinity to JavaScript; 9007199254740993 can't be held exactly (it becomes ...992).
    for (const typed of ['9'.repeat(400), '9007199254740993', '1000000000000.01', '-' + '9'.repeat(400)]) {
        assert.equal(app.readMoneyInput(typed).error, 'That amount is too large.', typed.slice(0, 24));
    }
    assert.equal(app.readMoneyInput('1000000000000').amount, 1e12, 'the cap itself is allowed');
    assert.equal(app.readMoneyInput('999,999,999,999.99').amount, 999999999999.99);
});

test('review: Arabic and Persian number styles: ٫ is the decimal mark, and their digits are read', () => {
    const kw = inLocale('ar-KW'), ir = inLocale('fa-IR');
    assert.equal(kw.parseMoneyInput('12.500'), 12.5, 'was 12500: the ٫ mark was not seen as a dot');
    assert.equal(ir.parseMoneyInput('12.500'), 12.5);
    assert.equal(kw.parseMoneyInput('12,500'), 12500);
    assert.equal(kw.parseMoneyInput('١٢٫٥٠٠'), 12.5);                  // Arabic-Indic digits
    assert.equal(kw.parseMoneyInput('١٬٢٣٤٫٥٠'), 1234.5);
    assert.equal(ir.parseMoneyInput('۱۲٬۳۴۵٫۵'), 12345.5);              // Persian digits
    assert.equal(kw.parseMoneyInput(kw.formatQuantity(1234.5)), 1234.5, 'what Isar shows reads back');
    assert.equal(kw.readMoneyInput('12.500', { currency: 'KWD' }).amount, 12.5);
});

test('review: the example in an error is in digits the reader itself accepts', () => {
    for (const language of ['ar-KW', 'fa-IR', 'en-AU', 'de-DE']) {
        const app = inLocale(language);
        const error = app.readMoneyInput('abc').error;
        assert.doesNotMatch(error, /[\u0660-\u0669\u06F0-\u06F9]/, language);
        const example = error.match(/like (.+)\.$/)[1];
        assert.equal(app.parseMoneyInput(example), 1234.5, language + ': ' + example);
    }
});

test('review: a typed currency code that isn\'t the box\'s currency is refused, not dropped', () => {
    const app = english();
    assert.equal(app.readMoneyInput('USD 99.95', { currency: 'USD' }).amount, 99.95);
    assert.equal(app.readMoneyInput('$99.95', { currency: 'AUD' }).amount, 99.95, 'a sign on its own stays ignored');
    assert.match(app.readMoneyInput('USD 99.95', { currency: 'AUD' }).error, /USD[\s\S]*AUD[\s\S]*currency box/);
    assert.match(app.readMoneyInput('99.95 EUR', { currency: 'AUD', currencyFixed: true }).error, /This amount is in AUD\. Type it without “EUR”/);
    assert.ok(Number.isNaN(app.parseMoneyInput('USD 5 EUR')), 'two different codes');
});

test('review: more decimals than the currency uses are refused (with the grouped reading), never rounded away', () => {
    const app = english();
    const error = app.readMoneyInput('12,3456', { currency: 'AUD' }).error;
    assert.match(error, /AUD amounts have at most 2 decimal places\./);
    assert.match(error, /Did you mean 123,456\?/);
    // "1.234" in English style: before this, read as 1.234 and saved as 1.23. Now it's refused.
    assert.match(app.readMoneyInput('1.234', { currency: 'AUD' }).error, /Did you mean 1,234\?/);
    assert.match(app.readMoneyInput('1.5', { currency: 'JPY' }).error, /JPY amounts have no decimal places\.$/);
    assert.equal(app.readMoneyInput('1.234', { currency: 'KWD' }).amount, 1.234, 'dinars have 3 decimals');
    assert.equal(app.readMoneyInput('12.50', { currency: 'AUD' }).amount, 12.5);
    assert.match(app.readMoneyInput('0.125').error, /at most 2 decimal places\.$/, 'no "did you mean 125" for 0.125');
});

test('review: "Add by hand" refuses "USD 50" when AUD is picked, and saves nothing', () => {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    const added = [];
    app.addLinkedAccount = (name, balance, currency) => added.push([balance, currency]);
    app.closeModalAndReset = () => {};
    app.showToast = () => {};
    const form = withForm(app, { 'link-balance': 'USD 50', 'link-currency': 'AUD' });
    app.finishLinking();
    assert.equal(added.length, 0);
    assert.match(form['link-error'].innerText, /Pick USD in the currency box/);
});

test('review: quantities (units, coins) read like amounts but keep up to 8 decimals and no cents rule', () => {
    const app = english();
    assert.equal(app.readQuantityInput('0.12345678').quantity, 0.12345678);
    assert.equal(app.readQuantityInput('1,234.5').quantity, 1234.5);
    assert.equal(app.readQuantityInput('1.234').quantity, 1.234);
    assert.match(app.readQuantityInput('0.123456789').error, /8 decimal places/);
    assert.match(app.readQuantityInput('9'.repeat(400)).error, /too large/);
    assert.match(app.readQuantityInput('-1').error, /negative/);
    assert.match(app.readQuantityInput('12k').error, /12k/);
    assert.equal(german().readQuantityInput('1234,567').quantity, 1234.567);
});

test('review: a box\'s starting value is never "1e+21" or "1e-7", and reads back unchanged', () => {
    const app = english(), de = german();
    assert.equal(app.numberInputValue(1e21, 2), '1000000000000000000000');
    assert.equal(app.numberInputValue(1e-7, 8), '0.0000001');
    assert.equal(app.readQuantityInput(app.numberInputValue(1e-7, 8)).quantity, 1e-7);
    assert.equal(de.numberInputValue(1234.567, 8), '1234,567');
    assert.equal(de.readQuantityInput(de.numberInputValue(1234.567, 8)).quantity, 1234.567, 'German style: not 1234567');
    assert.equal(app.numberInputValue(1234.567, 2), '1234.57');
});

test('review: "Update balance" never pre-fills an amount in exponent form', () => {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    read(app, 'ACCOUNTS').push({ id: 'acct-1', name: 'Savings', kind: 'bank', type: 'Savings', currency: 'AUD', balance: 1e21, history: [] });
    read(app, 'openAccountId = "acct-1"');
    let fields = '';
    app.showAccountForm = (title, html) => { fields = html; };
    app.openUpdateBalance();
    assert.equal(fields.match(/id="acct-form-balance"[^>]*value="([^"]*)"/)[1], '1000000000000000000000');
});

// The holding forms: an investment account with one typed-in holding, opened.
function holdingsApp() {
    const app = loadBrowser(APP_FILES, { globals: { navigator: { language: 'en-AU', onLine: false, userAgent: 'node-test' } } });
    read(app, 'ACCOUNTS').push({ id: 'acct-1', name: 'Shares', kind: 'broker', type: 'Brokerage', currency: 'AUD', balance: 100, userLinked: true, history: [],
        holdingsSource: 'manual', holdings: [{ id: 'h-1', kind: 'etf', symbol: 'VAS', name: 'VAS', quantity: 10, price: 10, currency: 'AUD', priceSource: 'you', costBasis: 90 }] });
    read(app, 'openAccountId = "acct-1"');
    app.closeModalAndReset = () => {};
    app.afterHoldingsChange = () => {};
    app.openHolding = () => {};
    app.showToast = () => {};
    return app;
}

test('review: editing a holding reads a pasted "1,234.50" paid, instead of deleting what you paid', () => {
    const app = holdingsApp();
    read(app, 'editingHoldingId = "h-1"');
    withForm(app, { 'holding-qty': '1,000', 'holding-price': '12.3456', 'holding-cost': '1,234.50' });
    app.saveEditedHolding();
    const h = read(app, 'ACCOUNTS[0].holdings[0]');
    assert.equal(h.costBasis, 1234.5, 'before, "1,234.50" read as nothing and the cost was deleted');
    assert.equal(h.quantity, 1000);
    assert.equal(h.price, 12.3456, 'a unit price can have more decimals than cents');
});

test('review: editing a holding with an unreadable paid amount shows why and changes nothing', () => {
    const app = holdingsApp();
    read(app, 'editingHoldingId = "h-1"');
    const form = withForm(app, { 'holding-qty': '10', 'holding-price': '10', 'holding-cost': '12k' });
    app.saveEditedHolding();
    assert.equal(read(app, 'ACCOUNTS[0].holdings[0].costBasis'), 90);
    assert.match(form['acct-form-error'].innerText, /12k/);
});

test('review: adding a share reads "1,234.50" in every box', async () => {
    const app = holdingsApp();
    withForm(app, { 'holding-kind': 'etf', 'holding-symbol': 'vgs', 'holding-name': '', 'holding-qty': '1,000',
        'holding-price': '1,234.50', 'holding-currency': 'AUD', 'holding-cost': '1,234.50' });
    await app.saveHolding();
    const added = read(app, 'ACCOUNTS[0].holdings[1]');
    assert.equal(added.symbol, 'VGS');
    assert.equal(added.quantity, 1000);
    assert.equal(added.price, 1234.5);
    assert.equal(added.costBasis, 1234.5);
});

test('review: holdings.js boxes are text boxes read by the forgiving readers, not Number()', () => {
    const source = readFileSync(join(JS_DIR, 'holdings.js'), 'utf8');
    assert.match(source, /readMoneyInput\(/);
    assert.match(source, /readQuantityInput\(/);
});
