// Every browser file loads, in index.html's order, without throwing. This catches a file that
// uses another file's name before that file has loaded (script order), or a load-time crash.
// main.js is left out: it's the start-up code, which needs a real page.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder } from './helpers/load-browser.mjs';

test('every browser script except main.js loads in index.html order', () => {
    const files = scriptOrder();
    assert.equal(files[files.length - 1], 'main.js', 'main.js must stay the last script');
    const app = loadBrowser(files.filter(f => f !== 'main.js'));
    assert.equal(typeof app.getRecordTotal, 'function');
    assert.equal(typeof app.rebuildHistoryFromTransactions, 'function');
});
