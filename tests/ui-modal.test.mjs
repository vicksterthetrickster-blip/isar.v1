// V6: a notice or confirmation that arrives while the shared pop-up is open waits its turn,
// instead of replacing what's on screen (e.g. a half-filled form).
// Also checks that bank-name highlighting escapes provider text (S4/XSS).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, scriptOrder, read } from './helpers/load-browser.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');

// Just enough of a page for ui.js's pop-up: the overlay and its box.
function fakePage() {
    const noop = () => {};
    const element = () => {
        const classes = new Set(), listeners = {};
        return {
            style: {}, innerHTML: '', attributes: {}, isConnected: true, listeners,
            setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; },
            getAttribute(k) { return this.attributes[k] ?? null; },
            addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
            removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
            querySelector: () => null, focus: noop,
            classList: { add: c => classes.add(c), remove: c => classes.delete(c), toggle: noop, contains: c => classes.has(c) }
        };
    };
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

// `animated`: the sheet's slide-down runs (it waits for animationend); otherwise it has none.
function load({ animated = false, reducedMotion = false } = {}) {
    const page = fakePage();
    const files = scriptOrder().filter(f => f !== 'main.js');
    const getComputedStyle = el => (animated && el === page.elements['modal-content-box'] && page.elements['secure-modal'].classList.contains('closing')
        ? { animationName: 'sheetDown', animationDuration: '0.25s', transitionDuration: '0s' }
        : { animationName: 'none', animationDuration: '0s', transitionDuration: '0s' });
    const app = loadBrowser(files, { globals: {
        document: page.document, getComputedStyle,
        matchMedia: () => ({ matches: reducedMotion, addEventListener() {} })
    } });
    return { app, box: page.elements['modal-content-box'], overlay: page.elements['secure-modal'], elements: page.elements };
}

// The browser saying the sheet's slide-down has finished
function endSlide(box) {
    (box.listeners.animationend || []).slice().forEach(fn => fn({ target: box }));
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

test('F13: closing slides the sheet down first; it stops counting as open at once, then hides', () => {
    const { app, box, overlay } = load({ animated: true });
    app.showNotice('Saved', 'done');
    app.closeModalAndReset();
    assert.ok(overlay.classList.contains('closing'), 'slide-down started');
    assert.equal(app.isModalOpen(), false, 'not open while it slides away');
    assert.equal(overlay.inert, true, 'its buttons can\'t be pressed on the way down');
    assert.equal(overlay.style.display, 'flex', 'still on screen while it slides');
    endSlide(box);
    assert.equal(overlay.style.display, 'none');
    assert.equal(box.innerHTML, '');
    assert.ok(!overlay.classList.contains('closing'));
});

test('F13: a pop-up opened while the last one slides away takes over, and the old slide can\'t hide it', () => {
    const { app, box, overlay } = load({ animated: true });
    app.showNotice('First', 'one');
    app.closeModalAndReset();
    app.showNotice('Second', 'two');            // not queued: the first is already on its way out
    assert.match(box.innerHTML, /Second/);
    assert.ok(!overlay.classList.contains('closing'));
    assert.equal(app.isModalOpen(), true);
    endSlide(box);                              // the first one's slide-down "finishes" late
    assert.equal(overlay.style.display, 'flex', 'the new pop-up stays');
    assert.match(box.innerHTML, /Second/);
});

test('F13: with reduced motion the sheet closes at once, no slide', () => {
    const { app, box, overlay } = load({ animated: true, reducedMotion: true });
    app.showNotice('Saved', 'done');
    app.closeModalAndReset();
    assert.equal(overlay.style.display, 'none');
    assert.equal(box.innerHTML, '');
});

test('F13: tapping the dark area closes a form or notice, never a confirmation', () => {
    const { app, overlay } = load();
    app.initSheetGestures();
    const tapOutside = () => overlay.listeners.click.forEach(fn => fn({ target: overlay }));
    let removed = 0;
    app.showConfirmDialog('Remove it?', 'sure?', 'Remove', () => { removed++; });
    tapOutside();
    assert.equal(app.isModalOpen(), true, 'a confirmation needs an answer');
    app.cancelConfirmDialog();
    assert.equal(removed, 0);

    app.showNotice('Saved', 'done');
    tapOutside();
    assert.equal(app.isModalOpen(), false);
});

// --- Constible review (25 Dec 2026): sheets that mustn't close by accident ---

const tapOutsideOf = overlay => () => overlay.listeners.click.forEach(fn => fn({ target: overlay }));
const typeInto = box => (box.listeners.input || []).forEach(fn => fn({ target: box }));

test('review: a form with something typed in it doesn\'t close on a tap outside; an untouched one does', () => {
    const { app, box, overlay } = load();
    app.initSheetGestures();
    const tapOutside = tapOutsideOf(overlay);
    app.openModal('<h3 id="modal-heading">Add an asset</h3>');
    typeInto(box);
    tapOutside();
    assert.equal(app.isModalOpen(), true, 'typed input must not be thrown away by a stray tap');
    assert.equal(app.sheetNeedsAnswer(), true, 'a drag rubber-bands back too (same rule)');
    app.closeModalAndReset();                       // Cancel (or Escape) still closes it

    app.openModal('<h3 id="modal-heading">Add an asset</h3>');
    tapOutside();
    assert.equal(app.isModalOpen(), false, 'nothing typed: a tap outside closes it');
});

// The add-a-holding form for a coin, with the live price request held open until resolve() is called.
function coinForm() {
    const { app, box, overlay, elements } = load();
    app.initSheetGestures();
    read(app, 'ACCOUNTS').push({ id: 'acct-1', name: 'Crypto', kind: 'broker', type: 'Crypto', currency: 'USD', balance: 0, userLinked: true, history: [] });
    read(app, 'openAccountId = "acct-1"');
    const coin = read(app, 'POPULAR_COINS[0][2]');
    Object.assign(elements, {
        'holding-kind': { value: 'crypto' }, 'holding-qty': { value: '0.5' }, 'holding-coin': { value: coin },
        'holding-cost': { value: '' }, 'acct-form-error': { style: {}, innerText: '' }
    });
    const pending = [];
    app.fetchCoinPricesUSD = () => new Promise(resolve => pending.push(() => resolve({ [coin]: 100 })));
    app.afterHoldingsChange = () => {};
    app.showToast = () => {};
    app.openModal('<h3 id="modal-heading">Add a holding</h3>');
    return { app, box, overlay, pending, holdings: () => read(app, 'ACCOUNTS[0].holdings') || [] };
}

test('review: while a coin\'s price is fetched, the pop-up can\'t be tapped away and a second Save adds nothing', async () => {
    const { app, overlay, pending, holdings } = coinForm();
    const saving = app.saveHolding();
    tapOutsideOf(overlay)();
    assert.equal(app.isModalOpen(), true, 'a save in flight keeps its pop-up');
    await app.saveHolding();                        // a second tap on Save
    assert.equal(pending.length, 1, 'one tap, one price request');
    pending[0]();
    await saving;
    assert.equal(holdings().length, 1);
    assert.equal(app.isModalOpen(), false, 'closed once saved');
    assert.equal(app.sheetNeedsAnswer(), false, 'the busy flag is cleared');
});

test('review: a price that arrives after the pop-up was closed adds nothing and leaves a newer pop-up alone', async () => {
    const { app, box, pending, holdings } = coinForm();
    const saving = app.saveHolding();
    app.closeModalAndReset();                       // Escape while waiting
    app.showNotice('Bank updated', 'something else');
    pending[0]();
    await saving;
    assert.equal(holdings().length, 0, 'the closed form saves nothing');
    assert.equal(app.isModalOpen(), true, 'the newer pop-up stays open');
    assert.match(box.innerHTML, /Bank updated/);
});

test('review: a sheet dragged and sprung back still slides down when it closes', () => {
    const { app, box, overlay } = load({ animated: true });
    app.showNotice('Saved', 'done');
    box.style.animation = 'none';                   // what a drag leaves behind (initSheetGestures)
    app.closeModalAndReset();
    assert.ok(overlay.classList.contains('closing'));
    assert.equal(box.style.animation, '', 'the slide-down animation is allowed to run');
});

test('F18: the sign-out question is the shared confirmation, Cancel first, and can\'t be tapped away', () => {
    const { app, box, overlay, elements } = load();
    app.initSheetGestures();
    elements['signout-btn'] = { focus() { this.focused = true; } };
    let signedOut = 0;
    app.confirmSignOut = () => { signedOut++; };
    app.openSignOutDialog();
    assert.equal(box.attributes.role, 'alertdialog');
    assert.match(box.innerHTML, /Sign out of Isar\?/);
    assert.match(box.innerHTML, /sign in again/);
    tapOutsideOf(overlay)();
    assert.equal(app.isModalOpen(), true, 'a confirmation needs an answer');
    app.cancelConfirmDialog();
    assert.equal(signedOut, 0);
    app.openSignOutDialog();
    app.acceptConfirmDialog();
    assert.equal(signedOut, 1);
});

test('F18: the old separate sign-out pop-up is gone from the page, the styles and the keyboard code', () => {
    const html = readFileSync(join(APP, 'index.html'), 'utf8');
    const css = readFileSync(join(APP, 'css', 'styles.css'), 'utf8');
    const ui = readFileSync(join(APP, 'js', 'ui.js'), 'utf8');
    for (const [name, text] of [['index.html', html], ['styles.css', css], ['ui.js', ui]]) {
        assert.doesNotMatch(text, /signout-dialog/, name);
    }
    assert.match(readFileSync(join(APP, 'js', 'profile.js'), 'utf8'), /function openSignOutDialog\(\)[\s\S]*?showConfirmDialog\(/);
});
