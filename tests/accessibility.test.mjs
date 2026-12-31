// F3-F9 (UI review, 25 Dec 2026): accessibility. Keyboard and VoiceOver focus follows the
// slide-over screens, tap targets are at least 44px, Reduce Motion still shows "busy", buttons and
// tabs say what they are, text fields have a visible edge, and graph labels are real 12px text.
// The source checks below block each bug class from coming back, not just the one instance.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrowser, scriptOrder, read } from './helpers/load-browser.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'isar.v1');
const CSS = readFileSync(join(APP, 'css', 'styles.css'), 'utf8');
const HTML = readFileSync(join(APP, 'index.html'), 'utf8');
const JS_DIR = join(APP, 'js');
const jsFiles = readdirSync(JS_DIR).filter(f => f.endsWith('.js'));

// --- F3: slide-over screens take focus; everything behind is inert ---

// A tiny element: classes, a Back button, focus, closest('[inert]') up a parent chain.
function el(name, { parent = null, back = false } = {}) {
    const classes = new Set();
    const node = {
        name, parent, inert: false, isConnected: true, dataset: {}, className: '',
        classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
        focus() { page.focused = node; },
        closest(sel) {
            assert.equal(sel, '[inert]');
            for (let n = node; n; n = n.parent) if (n.inert) return n;
            return null;
        },
        querySelector: sel => (sel === '.back-btn' ? node.back : null)
    };
    if (back) node.back = el(name + ' back', { parent: node });
    return node;
}
const page = { focused: null };

function setup() {
    page.focused = null;
    const document = {
        get activeElement() { return page.focused; },
        querySelectorAll: () => [], getElementById: () => null, querySelector: () => null, addEventListener() {}
    };
    const app = loadBrowser(['util.js'], { globals: { document } });
    const content = el('content'), header = el('header'), nav = el('nav');
    const row = el('account row', { parent: content });
    const info = el('info', { back: true }), account = el('account', { back: true }), perf = el('perf', { back: true });
    const stack = [info, account, perf];             // top first, like SCREENS_TOP_FIRST
    const memory = {};
    const sync = () => app.updateScreenAccess([header, content, nav], stack, memory);
    sync();
    return { sync, content, header, nav, row, info, account, perf };
}

test('F3: closed screens are inert from the start, the main app is not', () => {
    const s = setup();
    assert.equal(s.content.inert, false);
    assert.equal(s.account.inert, true, 'a closed screen off to the side must not be tabbable');
});

test('F3: opening a screen moves focus to its Back button and makes the app behind inert', () => {
    const s = setup();
    s.row.focus();
    s.account.classList.add('open');
    s.sync();
    assert.equal(page.focused, s.account.back);
    assert.equal(s.account.inert, false);
    for (const behind of [s.header, s.content, s.nav]) assert.equal(behind.inert, true, behind.name + ' must be inert');
});

test('F3: a screen opened on top of another makes the lower one inert, and closing returns focus step by step', () => {
    const s = setup();
    s.row.focus();
    s.account.classList.add('open'); s.sync();
    const opener = el('account setting', { parent: s.account });
    opener.focus();
    s.info.classList.add('open'); s.sync();
    assert.equal(page.focused, s.info.back);
    assert.equal(s.account.inert, true, 'the lower screen is hidden behind');

    s.info.classList.remove('open'); s.sync();
    assert.equal(page.focused, opener, 'back to what opened the info screen');
    assert.equal(s.account.inert, false);

    s.account.classList.remove('open'); s.sync();
    assert.equal(page.focused, s.row, 'back to the account row');
    assert.equal(s.content.inert, false);
    assert.equal(s.account.inert, true);
});

test('F3: closing one screen while opening another (Performance -> account) focuses the new Back button', () => {
    const s = setup();
    s.perf.classList.add('open'); s.sync();
    s.perf.classList.remove('open');
    s.account.classList.add('open'); s.sync();
    assert.equal(page.focused, s.account.back);
    assert.equal(s.perf.inert, true);
});

test('F3: focus never goes back into something that is now inert or gone', () => {
    const s = setup();
    s.row.focus();
    s.account.classList.add('open'); s.sync();
    s.row.isConnected = false;                       // the list was rebuilt while the screen was open
    page.focused = s.account.back;
    s.account.classList.remove('open'); s.sync();
    assert.equal(page.focused, s.account.back, 'no crash, and no focus on a removed element');
});

test('F3: ui.js wires the helper into the screen watcher', () => {
    const ui = readFileSync(join(JS_DIR, 'ui.js'), 'utf8');
    assert.match(ui, /function initScreenTransitions\(\)[\s\S]*?updateScreenAccess\(/);
});

// --- F4: tap targets ---

test('F4: small round buttons get an invisible 44 x 44px touch area', () => {
    const rule = CSS.match(/([^{}]*)::after\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px/);
    assert.ok(rule, 'a 44px ::after hit-area rule exists');
    for (const sel of ['.eye-btn', '.rates-btn', '.back-btn', '#user-avatar', '.tap-target']) {
        assert.ok(rule[0].includes(sel + '::after'), sel + ' has the 44px touch area');
    }
    assert.match(CSS, /#refresh-btn\s*\{\s*margin-left:\s*12px/, 'eye and refresh touch areas must not overlap');
    const connect = readFileSync(join(JS_DIR, 'connect.js'), 'utf8');
    assert.equal((connect.match(/interactive-btn tap-target/g) || []).length >= 2, true, 'Remove and + Link buttons');
});

// --- F5: Reduce Motion ---

// The bodies of every @media (prefers-reduced-motion: reduce) block.
function reducedMotionBlocks(css) {
    const blocks = [];
    const re = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g;
    while (re.exec(css)) {
        let depth = 1, i = re.lastIndex;
        while (depth && i < css.length) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; i++; }
        blocks.push(css.slice(re.lastIndex, i - 1));
    }
    return blocks;
}

test('F5: no reduced-motion rule tries to slow an animation down (the catch-all !important rule beats it)', () => {
    const blocks = reducedMotionBlocks(CSS);
    assert.ok(blocks.length >= 2);
    for (const body of blocks) {
        for (const rule of body.split('}')) {
            if (/^\s*\*\s*,/.test(rule.split('{')[0].replace(/\/\*[\s\S]*?\*\//g, ''))) continue;   // the catch-all itself
            assert.doesNotMatch(rule, /animation-duration/, 'use a still cue (opacity, colour) instead: ' + rule.trim());
        }
    }
});

test('F5: with Reduce Motion the refresh button still shows it is busy, without moving', () => {
    assert.ok(reducedMotionBlocks(CSS).some(b => /#refresh-btn\.spinning\s*\{[^}]*opacity:\s*0\.4/.test(b)));
});

test('F5: no smooth scrolling in the scripts unless Reduce Motion is checked on the same line', () => {
    for (const file of jsFiles) {
        readFileSync(join(JS_DIR, file), 'utf8').split('\n').forEach((line, i) => {
            if (/behavior:\s*'smooth'/.test(line)) assert.match(line, /prefersReducedMotion\(\)/, file + ':' + (i + 1));
        });
    }
});

// --- F6: name, role, value ---

test('F6: the open tab is marked aria-current="page" in the page and in switchTab', () => {
    assert.match(HTML, /class="nav-btn active"[^>]*aria-current="page"/);
    const main = readFileSync(join(JS_DIR, 'main.js'), 'utf8');
    assert.match(main, /removeAttribute\('aria-current'\)/);
    assert.match(main, /setAttribute\('aria-current', 'page'\)/);
});

test('F6: each setup step tells a screen reader where it is', () => {
    for (const n of [1, 2, 3]) assert.match(HTML, new RegExp('<span class="visually-hidden">Step ' + n + ' of 3: </span>'));
    assert.match(CSS, /\.visually-hidden\s*\{[^}]*clip:/);
});

// --- F7: text field edges ---

const hex = name => CSS.match(new RegExp('--' + name + ':\\s*(#[0-9A-Fa-f]{6})'))[1];
function luminance(h) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
        .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('F7: text field edges are at least 3:1 against the field and the page (WCAG 1.4.11)', () => {
    const strong = hex('c-line-strong');
    assert.ok(contrast(strong, hex('c-surface')) >= 3, 'vs surface: ' + contrast(strong, hex('c-surface')).toFixed(2));
    assert.ok(contrast(strong, hex('c-bg')) >= 3, 'vs background: ' + contrast(strong, hex('c-bg')).toFixed(2));
    assert.match(CSS, /\.form-input\s*\{[^}]*border:\s*1px solid var\(--c-line-strong\)/);
    assert.match(CSS, /\.auth-input\s*\{[^}]*border:\s*1px solid var\(--c-line-strong\)/);
    assert.match(readFileSync(join(JS_DIR, 'accounts.js'), 'utf8'), /function formInputHTML[\s\S]*?class="form-input"/);
});

// --- F8: things a screen reader must be able to reach and name ---

test('F8: no role="img" wraps buttons; icon-only and avatar buttons have names', () => {
    for (const file of jsFiles) {
        const src = readFileSync(join(JS_DIR, file), 'utf8');
        for (const m of src.matchAll(/role="img"[^\n]*/g)) assert.doesNotMatch(m[0], /<button/, file + ': buttons inside an image are hidden from screen readers');
    }
    assert.match(readFileSync(join(JS_DIR, 'insights.js'), 'utf8'), /class="leak-chart" role="group"/);
    assert.match(HTML, /id="user-avatar"[^>]*aria-label="Account and settings"/);
    assert.match(HTML, /id="rates-refresh-btn"[^>]*aria-label="Refresh rates"/);
    assert.match(readFileSync(join(JS_DIR, 'bankconnect.js'), 'utf8'), /id="bank-filter"[^>]*aria-label="Search banks"/);
});

// --- F9: graph labels ---

test('F9: no SVG text smaller than 12px anywhere in the scripts or page', () => {
    for (const [name, src] of [['index.html', HTML], ...jsFiles.map(f => [f, readFileSync(join(JS_DIR, f), 'utf8')])]) {
        for (const m of src.matchAll(/font-size="(\d+(?:\.\d+)?)"/g)) assert.ok(Number(m[1]) >= 12, name + ': font-size="' + m[1] + '"');
    }
});

test('F9: "added" labels are HTML over the graph, escaped, and the dashed lines stay in the SVG', () => {
    const els = { 'graph-markers': { innerHTML: '' }, 'graph-markers-labels': { innerHTML: '' } };
    const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'), {
        globals: { document: { getElementById: id => els[id] || null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} } }
    });
    const layout = { points: [{}], t0: 0, t1: 100, W: 320, H: 70 };
    app.drawAddedMarkers('graph-markers', layout, [{ t: 10, label: '<b>Cash</b> added' }, { t: 90, label: 'Later added' }]);
    assert.match(els['graph-markers'].innerHTML, /<line /);
    assert.doesNotMatch(els['graph-markers'].innerHTML, /<text/);
    const labels = els['graph-markers-labels'].innerHTML;
    assert.match(labels, /left: calc\(10\.00% \+ 3px\);">&lt;b&gt;Cash&lt;\/b&gt; added<\/span>/);
    assert.match(labels, /right: calc\(10\.00% \+ 3px\);">Later added<\/span>/, 'near the right edge it hangs to the left');
    assert.match(CSS, /\.graph-marker-labels span\s*\{[^}]*font-size:\s*var\(--text-xs\)/);
    for (const id of ['perf-graph-markers', 'acct-graph-markers']) assert.ok(HTML.includes('id="' + id + '-labels"'), id);
    // The small Home card graph has no markers; they show once you tap into Performance (31 Dec 2026).
    assert.ok(!HTML.includes('id="graph-markers'), 'Home card has no "added" markers');
});

test('F8 + Hide balances: the leak chart\'s screen-reader labels never say an amount while amounts are hidden', () => {
    const labels = hidden => {
        const app = loadBrowser(scriptOrder().filter(f => f !== 'main.js'));
        read(app, 'USER_SETTINGS').hideBalances = hidden;
        const html = app.leakChartHTML([{ label: 'Mar', short: 'M', cost: 12.34 }, { label: 'Apr', short: 'A', cost: 0 }, { label: 'May', short: 'M', cost: 1500 }]);
        return [...html.matchAll(/aria-label="([^"]*)"/g)].map(m => m[1]);
    };
    const hidden = labels(true);
    assert.equal(hidden.length, 4, 'the group and its three bars');
    for (const label of hidden) assert.doesNotMatch(label, /\d|••••|nothing lost/, 'reads out: ' + label);
    assert.ok(labels(false).some(label => /12\.34/.test(label)), 'with it off the bars do say their amounts');
});

test('F7 (review): no text box or picker anywhere has the faint #27272A / --c-line edge', () => {
    // Catches the whole class: a field styled inline with the old faint edge, in the page or any script.
    for (const [name, src] of [['index.html', HTML], ...jsFiles.map(f => [f, readFileSync(join(JS_DIR, f), 'utf8')])]) {
        for (const m of src.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
            assert.doesNotMatch(m[0], /border:\s*1px solid (?:#27272A|var\(--c-line\))/i, name + ': ' + m[0].slice(0, 90));
        }
    }
    assert.match(CSS, /\.form-select\s*\{[^}]*border:\s*1px solid var\(--c-line-strong\)/, 'pickers (#bank-country, currency) get the 3:1 edge');
    assert.match(CSS, /\.form-select:focus\s*\{[^}]*border-color:\s*var\(--c-accent\)/);
    assert.match(readFileSync(join(JS_DIR, 'connect.js'), 'utf8'), /id="link-balance"[^>]*class="form-input"/);
    assert.match(readFileSync(join(JS_DIR, 'bankconnect.js'), 'utf8'), /id="bank-country" class="form-select"/);
});

test('F4 (review): the account screen\'s timeframe buttons get the 44px touch area', () => {
    assert.match(readFileSync(join(JS_DIR, 'accounts.js'), 'utf8'), /function renderAccountTimeframes[\s\S]*?class="interactive-btn tap-target"/);
});
