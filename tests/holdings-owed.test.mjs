// Broker margin: SnapTrade can send a cash holding with a NEGATIVE amount ("Owed to broker
// (margin)"). It must survive the start-up clean-up and count against the account's total.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder } from './helpers/load-browser.mjs';

const files = scriptOrder();
const app = loadBrowser(files.slice(0, files.indexOf('holdings.js') + 1));

const holding = (kind, quantity, price) => ({ id: 'h-' + kind + quantity, symbol: kind.toUpperCase(), kind, currency: 'AUD', quantity, price });

test('a negative cash line (money owed to the broker) is kept; negative shares are not', () => {
    assert.equal(app.isValidHolding(holding('cash', -2500, 1)), true);
    assert.equal(app.isValidHolding(holding('stock', -3, 10)), false);
    assert.equal(app.isValidHolding(holding('cash', 100, -1)), false);
});

test('money owed is taken off the account total and marked as owed', () => {
    const owed = holding('cash', -2500, 1);
    const shares = holding('stock', 100, 40);
    assert.equal(app.holdingsTotal([shares, owed], 'AUD'), 1500);
    assert.equal(app.isOwedHolding(owed), true);
    assert.equal(app.isOwedHolding(shares), false);
});
