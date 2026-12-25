// Globe "Currency risk" card (UI Expert, 25 Dec 2026):
// 1. The slider runs −20% to +20% in 1% steps and starts at −5%, in the page and in globe.js.
// 2. The "Measured in" pill opens Home's own currency menu (moved next to the pill), not a second
//    setting, and Home's button moves it back. Tapping either button never counts as "outside".
// 3. Picking a currency from that menu updates the pill, the result and the currency picker, which
//    never offers the display currency itself.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, read, scriptOrder } from './helpers/load-browser.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');
const HTML = readFileSync(join(APP, 'index.html'), 'utf8');
const noop = () => {};

// A small element: text, attributes, classes, and a parent it can be moved between.
function element(id) {
    const classes = new Set(), attributes = {};
    const el = {
        id, innerText: '', innerHTML: '', value: '', hidden: false, style: {}, parentElement: null, nextSibling: null,
        children: [], scrolled: 0,
        setAttribute(k, v) { attributes[k] = String(v); }, getAttribute: k => attributes[k] ?? null,
        contains(other) { return other === el || el.children.some(c => c.contains(other)); },
        appendChild(child) { detach(child); child.parentElement = el; el.children.push(child); return child; },
        insertBefore(child, ref) {
            detach(child); child.parentElement = el;
            const i = ref ? el.children.indexOf(ref) : -1;
            if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
            return child;
        },
        scrollIntoView() { el.scrolled++; },
        classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
                     toggle: c => { if (classes.has(c)) classes.delete(c); else classes.add(c); } }
    };
    return el;
}
function detach(child) {
    const parent = child.parentElement;
    if (parent) parent.children.splice(parent.children.indexOf(child), 1);
}

const IDS = ['curr-menu', 'curr-btn', 'curr-items', 'exposure-curr-btn', 'exposure-curr-code', 'exposure-card',
    'exposure-controls', 'exposure-note', 'exposure-result', 'exposure-currency', 'exposure-move', 'exposure-move-label',
    'globe-summary', 'globe-note', 'globe-list', 'globe-canvas', 'panel-globe', 'panel-insights'];

function load() {
    const els = Object.fromEntries(IDS.map(id => [id, element(id)]));
    // Home: the menu sits on the net-worth card. Globe: the pill sits in its own wrapper.
    const homeCard = element('home-card'), pillWrap = element('pill-wrap');
    homeCard.appendChild(els['curr-btn']); homeCard.appendChild(els['curr-menu']);
    pillWrap.appendChild(els['exposure-curr-btn']);
    els['panel-globe'].classList.add('active');
    let pointerdown = null;
    const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'), {
        storage: { 'isar.auth.v1': JSON.stringify({ session: { demo: true } }) },     // sample accounts: AUD, EUR, GBP, USD
        globals: { document: {
            getElementById: id => els[id] || null, querySelector: () => null, querySelectorAll: () => [],
            addEventListener: (type, fn) => { if (type === 'pointerdown') pointerdown = fn; }, removeEventListener: noop,
            createElement: () => element(), documentElement: element(), body: element()
        } }
    });
    // Only the parts this card needs; the rest of Home isn't on this fake page.
    for (const name of ['renderPortfolioValue', 'renderGraph', 'renderAccountRows', 'renderConnectTab', 'renderInsightsTab', 'saveData',
        'initKeyboardAccess', 'initSheetGestures']) app[name] = noop;
    // main.js isn't loaded (it starts the app); its refreshActiveTab is checked by text below
    app.refreshActiveTab = () => { if (els['panel-globe'].classList.contains('active')) app.renderGlobeTab(); };
    return { app, els, homeCard, pillWrap, tap: target => pointerdown && pointerdown({ target }) };
}

test('slider: −20% to +20% in 1% steps, starting at −5% (page and globe.js agree)', () => {
    const slider = HTML.match(/<input id="exposure-move"[^>]*>/);
    assert.ok(slider, 'the slider is in index.html');
    assert.match(slider[0], /\bmin="-20"/);
    assert.match(slider[0], /\bmax="20"/);
    assert.match(slider[0], /\bstep="1"/);
    assert.match(slider[0], /\bvalue="-5"/);
    const { app } = load();
    assert.equal(read(app, 'exposureMove'), -5);
});

test('card: says "Currency risk", has the scale hint and keeps the "isn\'t a prediction" note', () => {
    assert.match(HTML, />Currency risk</);
    assert.doesNotMatch(HTML, /What if a currency moves\?/);
    assert.match(HTML, /A typical year: ±5–10%\. Rare shocks: 20%\+\./);
    assert.match(HTML, /Changes your display currency everywhere\./);
    assert.match(HTML, /It isn't a prediction of what rates will do\./);
    const pill = HTML.match(/<button id="exposure-curr-btn"[^>]*>/)[0];
    assert.match(pill, /\btap-target\b/, '44px touch area');
    assert.match(pill, /onclick="toggleCurrencyMenu\(this\)"/, 'opens the same menu as Home');
    assert.match(pill, /aria-label="Display currency: [A-Z]{3}\. Change"/);
});

test('pill: opens Home\'s own currency menu next to it; Home\'s button takes it back', () => {
    const { app, els, homeCard, pillWrap } = load();
    const menu = els['curr-menu'];
    app.toggleCurrencyMenu(els['exposure-curr-btn']);
    assert.equal(menu.parentElement, pillWrap, 'the one menu moved under the pill');
    assert.ok(menu.classList.contains('open'));
    assert.equal(menu.scrolled, 1, 'brought into view');
    app.toggleCurrencyMenu(els['exposure-curr-btn']);
    assert.ok(!menu.classList.contains('open'), 'a second tap on the pill closes it');
    app.toggleCurrencyMenu();                                    // Home's button
    assert.equal(menu.parentElement, homeCard, 'back on the net-worth card');
    assert.ok(menu.classList.contains('open'));
    assert.deepEqual(homeCard.children.map(c => c.id), ['curr-btn', 'curr-menu'], 'in its old place');
});

test('pill: tapping it (or Home\'s button) is never an "outside" tap that closes the menu first', () => {
    const { app, els, tap } = load();
    app.initDismissMenus();
    const menu = els['curr-menu'];
    app.toggleCurrencyMenu(els['exposure-curr-btn']);
    tap(els['exposure-curr-btn']);
    assert.ok(menu.classList.contains('open'), 'still open: the pill\'s own click toggles it');
    tap(els['curr-btn']);
    assert.ok(menu.classList.contains('open'));
    tap(element('somewhere-else'));
    assert.ok(!menu.classList.contains('open'), 'a tap anywhere else closes it');
});

test('a new display currency redraws the Globe tab when it is open (main.js, refreshActiveTab)', () => {
    const main = readFileSync(join(APP, 'js', 'main.js'), 'utf8');
    assert.match(main, /function refreshActiveTab\(\) \{\s*if \(isTabActive\('globe'\)\) renderGlobeTab\(\);/);
    const rates = readFileSync(join(APP, 'js', 'rates.js'), 'utf8');
    assert.match(rates.match(/function selectCurrency[\s\S]*?\n\}/)[0], /refreshAccountViews\(\)/, 'selectCurrency goes through refreshAccountViews -> refreshActiveTab');
});

test('picking a currency updates the pill, the result, and never offers the display currency', () => {
    const { app, els } = load();
    app.selectCurrency('AUD');
    assert.equal(els['exposure-curr-code'].innerText, 'AUD');
    assert.equal(els['exposure-curr-btn'].getAttribute('aria-label'), 'Display currency: AUD. Change');
    assert.doesNotMatch(els['exposure-currency'].innerHTML, /value="AUD"/);
    app.setExposureCurrency('EUR');
    assert.match(els['exposure-result'].innerText, /^If EUR fell 5%, your net worth would drop by \S/);
    const inAUD = els['exposure-result'].innerText;

    // Now measure in EUR (the exposure currency): the picker drops EUR and moves to another currency
    app.toggleCurrencyMenu(els['exposure-curr-btn']);
    app.selectCurrency('EUR');
    assert.ok(!els['curr-menu'].classList.contains('open'), 'menu closes after a pick');
    assert.equal(read(app, 'activeCurrency'), 'EUR');
    assert.equal(els['exposure-curr-code'].innerText, 'EUR');
    assert.equal(els['exposure-curr-btn'].getAttribute('aria-label'), 'Display currency: EUR. Change');
    assert.doesNotMatch(els['exposure-currency'].innerHTML, /value="EUR"/);
    assert.match(els['exposure-currency'].innerHTML, /value="AUD"/);
    const picked = read(app, 'exposureCurrency');
    assert.notEqual(picked, 'EUR');
    assert.match(els['exposure-result'].innerText, new RegExp('^If ' + picked + ' fell 5%'));
    assert.notEqual(els['exposure-result'].innerText, inAUD);
    assert.equal(els['exposure-move'].getAttribute('aria-valuetext'), '−5%');
    assert.equal(els['exposure-move-label'].innerText, '−5%');
});
