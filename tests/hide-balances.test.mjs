// Fix round, item 5: with "Hide balances" on, no amount may reach the page at all: not the
// screens, not a form's note, not a chart's screen-reader label, not a toast. Amounts are written
// as •••• by formatCurrency itself (util.js), so this test draws the app's screens into a fake
// page that records every piece of text written to it, and looks for anything that reads as money.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, read, scriptOrder } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');

// A page where every element accepts anything and remembers every string written to it.
function recordingDocument(written) {
    const noteStrings = values => values.forEach(v => { if (typeof v === 'string') written.push(v); });
    const element = new Proxy(function () {}, {
        get: (target, key) => {
            if (key === Symbol.toPrimitive) return () => 0;
            if (key === Symbol.iterator) return function* () {};
            if (key === 'then') return undefined;
            if (key === 'length' || key === 'scrollTop' || key === 'clientWidth' || key === 'offsetWidth') return 0;
            if (key === 'isConnected') return false;
            return element;
        },
        set: (target, key, value) => { noteStrings([value]); return true; },
        apply: (target, self, args) => { noteStrings(args); return element; }
    });
    return element;
}

// Money as it would be shown: a currency sign or code next to a digit.
const MONEY = /[$€£¥₩₹]\s?\d|\d[\d,.\s]*\s?[$€£¥₩₹]|\b(?:AUD|EUR|USD|GBP|CHF|JPY|NZD|CAD|SGD)\s?\d|\d[\d,.]*\s(?:AUD|EUR|USD|GBP|CHF|JPY|NZD|CAD|SGD)\b/;

function drawEverything(hidden) {
    const written = [];
    const page = recordingDocument(written);
    const app = loadBrowser(APP_FILES, {
        storage: { 'isar.auth.v1': JSON.stringify({ session: { demo: true } }) },    // the demo has sample accounts
        globals: { document: page, Image: class { set src(value) {} } }
    });
    read(app, 'USER_SETTINGS').hideBalances = hidden;
    app.showToast = message => written.push(message);
    app.showAccountForm = (title, html) => written.push(html);
    const accounts = read(app, 'ACCOUNTS');
    assert.ok(accounts.length > 3, 'sample accounts loaded');
    const withHoldings = accounts.find(a => a.holdings && a.holdings.length) || accounts[0];
    const drawn = [];
    const steps = {
        renderPortfolioValue: () => app.renderPortfolioValue(),
        renderAccountRows: () => app.renderAccountRows(),
        renderGraph: () => app.renderGraph(),
        renderCurrencyMenu: () => app.renderCurrencyMenu(),
        renderInsightsTab: () => app.renderInsightsTab(),
        openLeakPage: () => app.openLeakPage(),
        renderGlobeTab: () => app.renderGlobeTab(),
        openPerformance: () => app.openPerformance(),
        openAccount: () => app.openAccount(accounts[0].id),
        openBank: () => app.openBank(accounts[0].id),
        holdings: () => { app.openAccount(withHoldings.id); app.renderAccountHoldings(withHoldings); },
        holdingFormNote: () => { read(app, 'holdingFormFirst = true'); withHoldings.balance = withHoldings.balance || 1234.56; app.openAddHolding(); },
        leakChart: () => written.push(app.leakChartHTML([{ label: 'Mar', cost: 12.34 }, { label: 'Apr', cost: 0 }])),
        amounts: () => written.push(app.formatAmount(5300, 'AUD'), app.formatCurrency(-12.5, 'EUR', { sign: 'always' }), app.formatAccountBalance(accounts[0]))
    };
    for (const [name, step] of Object.entries(steps)) {
        try { step(); drawn.push(name); } catch (e) { /* the fake page can't do everything; what ran is checked */ }
    }
    return { written, drawn };
}

test('fix 5: with Hide balances on, no screen, form note, chart label or toast shows an amount', () => {
    const { written, drawn } = drawEverything(true);
    assert.ok(drawn.length >= 10, 'most screens drew: ' + drawn.join(', '));
    for (const must of ['renderPortfolioValue', 'renderAccountRows', 'holdingFormNote', 'leakChart', 'amounts']) assert.ok(drawn.includes(must), must + ' drew');
    const leaks = written.filter(text => MONEY.test(text));
    assert.deepEqual(leaks.map(t => t.slice(0, 160)), [], 'amounts shown while hidden');
    assert.ok(written.some(text => text.includes('••••')));
    assert.ok(written.some(text => text.includes('Hidden exchange costs over time: amounts hidden')));
});

test('fix 5: the same screens do show amounts with it off (so the check above can see them)', () => {
    const { written } = drawEverything(false);
    assert.ok(written.some(text => MONEY.test(text)));
    assert.ok(!written.some(text => text.includes('••••')));
});
