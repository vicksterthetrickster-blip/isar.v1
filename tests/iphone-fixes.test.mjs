// iPhone fixes (UI Expert, 25 Dec 2026), from testing Isar as a home-screen app on an iPhone:
// 1. The globe with two fingers: only the first finger turns it; a second finger can't make it
//    jump or fling it, and a two-finger touch is never a tap or a flick.
// 2. The keyboard and the stuck screen: visibleArea works out which part of the screen can be
//    seen (above the keyboard), and fitToScreen puts the app there, and back when the keyboard closes.
// 4. The sheet's grab handle: a downward drag is claimed from its very first move (so iPhone
//    doesn't start its own scroll), and the handle drags even when the sheet is scrolled.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, read } from './helpers/load-browser.mjs';

const noop = () => {};

// A bare element: style, classes, listeners and a size.
function element(rect) {
    const classes = new Set(), listeners = {};
    return {
        style: { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] || ''; } },
        attributes: {}, innerHTML: '', isConnected: true, listeners, scrollTop: 0, offsetHeight: 400,
        setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; },
        getAttribute(k) { return this.attributes[k] ?? null; },
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener: noop, querySelector: () => null, focus: noop, contains: () => false,
        setPointerCapture: noop,
        getBoundingClientRect: () => rect || { top: 0, left: 0, width: 300, height: 400, bottom: 400, right: 300 },
        classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
                     toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); } }
    };
}

function fire(el, type, event) {
    (el.listeners[type] || []).forEach(fn => fn(event));
}

function load(extra = {}) {
    const elements = extra.elements || {};
    const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'), { globals: {
        document: {
            getElementById: id => elements[id] || null,
            querySelector: sel => elements[sel] || null, querySelectorAll: () => [],
            addEventListener: noop, createElement: () => element(), activeElement: null,
            documentElement: element(), body: element()
        },
        performance: { now: () => extra.now ? extra.now() : 0 },
        requestAnimationFrame: fn => { fn(0); return 1; },
        ...(extra.globals || {})
    } });
    return app;
}

// --- 1. Globe ---

test('globe: a second finger is ignored, so the globe never jumps between two fingers', () => {
    const canvas = element();
    const app = load({ elements: { 'globe-canvas': canvas } });
    app.initGlobe();
    fire(canvas, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    fire(canvas, 'pointermove', { pointerId: 1, clientX: 120, clientY: 100 });     // a real drag: 20 px
    const spinAfterFirst = read(app, 'globeSpin');
    fire(canvas, 'pointerdown', { pointerId: 2, clientX: 300, clientY: 300 });
    fire(canvas, 'pointermove', { pointerId: 2, clientX: 310, clientY: 310 });     // the second finger moves
    assert.equal(read(app, 'globeSpin'), spinAfterFirst, 'the second finger turns nothing');
    fire(canvas, 'pointermove', { pointerId: 1, clientX: 125, clientY: 100 });     // the first goes on from where it was
    const step = Math.abs(app.shortestTurn(read(app, 'globeSpin') - spinAfterFirst));
    assert.ok(Math.abs(step - 5 * 0.4) < 1e-9, 'only the first finger\'s own 5 px count, got ' + step);
});

test('globe: lifting after a two-finger touch neither flicks the globe nor counts as a tap', () => {
    let now = 0;
    const canvas = element();
    const app = load({ elements: { 'globe-canvas': canvas }, now: () => now });
    app.initGlobe();
    fire(canvas, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    for (let i = 1; i <= 10; i++) { now = i * 8; fire(canvas, 'pointermove', { pointerId: 1, clientX: 100 + i * 20, clientY: 100 }); }
    fire(canvas, 'pointerdown', { pointerId: 2, clientX: 300, clientY: 300 });
    fire(canvas, 'pointerup', { pointerId: 2, clientX: 300, clientY: 300 });       // second finger lifts first
    assert.ok(read(app, 'globeDrag'), 'the first finger still holds the globe');
    fire(canvas, 'pointerup', { pointerId: 1, clientX: 300, clientY: 100 });
    assert.equal(read(app, 'globeDrag'), null);
    assert.equal(read(app, 'globeFlick'), null, 'no flick after a two-finger touch');
    assert.equal(read(app, 'globeSelected'), null, 'no marker picked');
});

test('globe: a one-finger flick still coasts (F14 kept)', () => {
    let now = 0;
    const canvas = element();
    const app = load({ elements: { 'globe-canvas': canvas }, now: () => now });
    app.initGlobe();
    fire(canvas, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    for (let i = 1; i <= 10; i++) { now = i * 8; fire(canvas, 'pointermove', { pointerId: 1, clientX: 100 + i * 20, clientY: 100 }); }
    fire(canvas, 'pointerup', { pointerId: 1, clientX: 300, clientY: 100 });
    assert.ok(read(app, 'globeFlick'), 'a fast one-finger drag keeps turning');
});

test('globe: a cancelled second finger does not end the first finger\'s drag', () => {
    const canvas = element();
    const app = load({ elements: { 'globe-canvas': canvas } });
    app.initGlobe();
    fire(canvas, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
    fire(canvas, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 200 });
    fire(canvas, 'pointercancel', { pointerId: 2 });
    assert.ok(read(app, 'globeDrag'));
    fire(canvas, 'pointercancel', { pointerId: 1 });
    assert.equal(read(app, 'globeDrag'), null);
});

// --- 2 and 5. Keyboard and a screen left short ---

test('visibleArea: the keyboard is the hidden strip at the bottom; the app fits above it', () => {
    const app = load();
    // 844 px page, keyboard 336 px tall, iPhone hasn't shifted anything
    assert.deepEqual({ ...app.visibleArea({ offsetTop: 0, height: 508, scale: 1 }, 844) }, { top: 0, bottom: 336, keyboard: true });
    // iPhone shifted the view down 120 px to show a text box: the app follows it
    assert.deepEqual({ ...app.visibleArea({ offsetTop: 120, height: 508, scale: 1 }, 844) }, { top: 120, bottom: 216, keyboard: true });
});

test('visibleArea: a short strip left after the keyboard closes is fitted, but is not the keyboard', () => {
    const app = load();
    // The iOS bug: visible height stays 24 px short of the page after the keyboard closes
    assert.deepEqual({ ...app.visibleArea({ offsetTop: 0, height: 820, scale: 1 }, 844) }, { top: 0, bottom: 24, keyboard: false });
    assert.deepEqual({ ...app.visibleArea({ offsetTop: 0, height: 844, scale: 1 }, 844) }, { top: 0, bottom: 0, keyboard: false });
});

test('visibleArea: nothing is fitted while zoomed in, or without visualViewport', () => {
    const app = load();
    assert.deepEqual({ ...app.visibleArea({ offsetTop: 200, height: 300, scale: 2.5 }, 844) }, { top: 0, bottom: 0, keyboard: false });
    assert.deepEqual({ ...app.visibleArea(undefined, 844) }, { top: 0, bottom: 0, keyboard: false });
});

test('fitToScreen: keyboard up lifts the app; keyboard gone puts everything back, scroll included', () => {
    const frame = element();
    let scrolledTo = null;
    const viewport = { offsetTop: 0, height: 508, scale: 1, addEventListener: noop };
    const app = load({ elements: { '.phone-frame': frame }, globals: { innerHeight: 844, scrollY: 0, visualViewport: viewport } });
    app.fitToScreen();
    assert.equal(frame.style['--vv-bottom'], '336px');
    assert.ok(frame.classList.contains('keyboard-open'));
    // Keyboard closes; iPhone left the page scrolled and the frame shifted
    viewport.height = 844;
    app.window.scrollY = 87;
    app.window.scrollTo = (x, y) => { scrolledTo = [x, y]; app.window.scrollY = 0; };
    frame.scrollTop = 40;
    app.fitToScreen();
    assert.equal(frame.style['--vv-top'], '0px');
    assert.equal(frame.style['--vv-bottom'], '0px');
    assert.ok(!frame.classList.contains('keyboard-open'));
    assert.deepEqual(scrolledTo, [0, 0]);
    assert.equal(frame.scrollTop, 0);
});

test('fitToScreen: the text box being typed in is scrolled into view inside the sheet', () => {
    const frame = element();
    const box = element({ top: 200, bottom: 500 });
    const field = element({ top: 520, bottom: 560 });
    box.contains = el => el === field;
    const app = load({ elements: { '.phone-frame': frame, 'modal-content-box': box },
        globals: { innerHeight: 844, scrollY: 0, visualViewport: { offsetTop: 0, height: 508, scale: 1, addEventListener: noop } } });
    app.document.activeElement = field;
    app.fitToScreen();
    assert.equal(box.scrollTop, 76, 'scrolled by 560 - 500 + 16');
});

test('styles: the frame follows --vv-top/--vv-bottom; keyboard hides the tab bar', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../isar.v1/css/styles.css', import.meta.url), 'utf8');
    assert.match(css, /top: var\(--vv-top, 0px\);[^}]*bottom: var\(--vv-bottom, 0px\)/);
    assert.match(css, /\.phone-frame\.keyboard-open > \.nav-bar \{ visibility: hidden; \}/);
});

// --- 4. The sheet's grab handle ---

function sheetPage() {
    const overlay = element(), box = element({ top: 300, bottom: 844 });
    overlay.style.display = 'flex';
    const app = load({ elements: { 'secure-modal': overlay, 'modal-content-box': box } });
    app.initSheetGestures();
    return { app, box };
}
const touch = (x, y, prevented) => ({ touches: [{ clientX: x, clientY: y }], cancelable: true, preventDefault() { prevented.push(true); } });

test('sheet: a downward drag is claimed from its first move, before iPhone can start scrolling', () => {
    const { box } = sheetPage();
    const prevented = [];
    fire(box, 'touchstart', touch(150, 310, prevented));
    fire(box, 'touchmove', touch(150, 313, prevented));          // 3 px: under the 10 px start
    assert.equal(prevented.length, 1, 'first small move already claimed');
    fire(box, 'touchmove', touch(150, 340, prevented));
    assert.equal(box.style.transform, 'translateY(30px)', 'the sheet follows the finger');
});

test('sheet: an upward move is left to scroll the sheet', () => {
    const { box } = sheetPage();
    const prevented = [];
    fire(box, 'touchstart', touch(150, 500, prevented));
    fire(box, 'touchmove', touch(150, 497, prevented));
    assert.equal(prevented.length, 0);
});

test('sheet: the handle drags the sheet even when its content is scrolled; elsewhere it scrolls', () => {
    const { box } = sheetPage();
    box.scrollTop = 120;
    const prevented = [];
    fire(box, 'touchstart', touch(150, 500, prevented));          // middle of a scrolled sheet
    fire(box, 'touchmove', touch(150, 540, prevented));
    assert.equal(box.style.transform, undefined, 'content scrolls, the sheet stays');
    fire(box, 'touchend', {});
    fire(box, 'touchstart', touch(150, 310, prevented));          // on the handle (10 px from the top)
    fire(box, 'touchmove', touch(150, 350, prevented));
    assert.equal(box.style.transform, 'translateY(40px)');
});
