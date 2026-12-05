// V6: a notice or confirmation that arrives while the shared pop-up is open waits its turn,
// instead of replacing what's on screen (e.g. a half-filled form).
// Also checks that bank-name highlighting escapes provider text (S4/XSS).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder } from './helpers/load-browser.mjs';

// Just enough of a page for ui.js's pop-up: the overlay and its box.
function fakePage() {
    const noop = () => {};
    const element = () => ({
        style: {}, innerHTML: '', attributes: {}, isConnected: true,
        setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; },
        querySelector: () => null, focus: noop, classList: { add: noop, remove: noop, toggle: noop, contains: () => false }
    });
    const elements = { 'secure-modal': element(), 'modal-content-box': element() };
    return {
        elements,
        document: {
            getElementById: id => elements[id] || null,
            querySelector: () => null, querySelectorAll: () => [], addEventListener: noop,
            createElement: () => element(), activeElement: null, documentElement: element(), body: element()
        }
    };
}

function load() {
    const page = fakePage();
    const files = scriptOrder().filter(f => f !== 'main.js');
    const app = loadBrowser(files, { globals: { document: page.document } });
    return { app, box: page.elements['modal-content-box'], overlay: page.elements['secure-modal'] };
}

test('a notice that arrives while the pop-up is open waits, then shows when it closes', () => {
    const { app, box, overlay } = load();
    app.showNotice('First', 'one');
    assert.equal(overlay.style.display, 'flex');
    assert.match(box.innerHTML, /First/);
    assert.equal(box.attributes.role, 'dialog');
    assert.equal(box.attributes['aria-modal'], 'true');

    app.showNotice('Second', 'two');
    assert.match(box.innerHTML, /First/, 'the open notice must not be replaced');

    app.closeModalAndReset();
    assert.equal(overlay.style.display, 'flex');
    assert.match(box.innerHTML, /Second/);

    app.closeModalAndReset();
    assert.equal(overlay.style.display, 'none');
});

test('a confirmation queued behind a notice keeps its own action', () => {
    const { app, box } = load();
    let removed = 0;
    app.showNotice('Busy', 'a form or notice is open');
    app.showConfirmDialog('Remove it?', 'sure?', 'Remove', () => { removed++; });
    app.closeModalAndReset();
    assert.match(box.innerHTML, /Remove it\?/);
    assert.equal(box.attributes.role, 'alertdialog');
    app.acceptConfirmDialog();
    assert.equal(removed, 1);
});

test('notice text from a provider is escaped', () => {
    const { app, box } = load();
    app.showNotice('<img src=x onerror=alert(1)>', 'x');
    assert.ok(!box.innerHTML.includes('<img'), box.innerHTML);
});

test('bank names are escaped when the search match is highlighted', () => {
    const { app } = load();
    assert.equal(app.highlightBankName('A&B <Bank>', 'a'), '<span style="color: #00FF85;">A</span>&amp;B &lt;Bank&gt;');
    assert.equal(app.highlightBankName('"><script>', 'zz'), '&quot;&gt;&lt;script&gt;');
});
