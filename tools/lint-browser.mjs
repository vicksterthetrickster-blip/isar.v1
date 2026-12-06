// Lints Isar's browser code (isar.v1/js) the way the browser actually runs it.
//
// The js files are classic <script>s: they all share ONE global scope, in the order index.html
// loads them. So a name is only "undefined" if NO file defines it, and two files defining the
// same name is a real clash (the later one silently replaces the earlier one, or the page
// throws). To check that, this script:
//   1. reads the <script src="js/..."> order from index.html (the CDN Supabase script is skipped;
//      `supabase` is declared as a global instead),
//   2. joins those files into one text, plus every inline handler in index.html
//      (onclick="...", oninput="..."), so a button calling a function that no longer exists is caught,
//   3. lints the joined text with ESLint, and
//   4. reports each problem at its ORIGINAL file and line.
// It also warns about top-level functions/variables whose name appears nowhere else in the js
// files or index.html (likely dead code).
//
// Run: node tools/lint-browser.mjs   (exit code 1 if there are errors; warnings don't fail)
// ISAR_APP_DIR=<folder> lints a copy of isar.v1 instead (tests use it to prove a check fires).

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import js from '@eslint/js';
import globals from 'globals';
import { SHARED_RULES } from '../eslint.config.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = process.env.ISAR_APP_DIR || join(ROOT, 'isar.v1');
const INDEX = 'isar.v1/index.html';

// --- 1. Script order from index.html ---
const html = readFileSync(join(APP, 'index.html'), 'utf8').replace(/\r\n?/g, '\n');
const scriptFiles = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
    .map(m => m[1])
    .filter(src => !/^(https?:)?\/\//.test(src));   // CDN scripts (Supabase) aren't ours to lint

// --- 2. One text, remembering where each piece came from ---
const pieces = [];      // { file, firstLine (in the joined text, 1-based), lineCount, fixedLine?, columnShift? }
let joined = '';
let nextLine = 1;

function addPiece(file, text, fixedLine, columnShift) {
    if (!text.endsWith('\n')) text += '\n';
    const lineCount = text.split('\n').length - 1;
    pieces.push({ file, firstLine: nextLine, lineCount, fixedLine, columnShift });
    joined += text;
    nextLine += lineCount;
}

const sources = {};     // file -> its text (for the dead-code check)
for (const src of scriptFiles) {
    const file = 'isar.v1/' + src;
    const text = readFileSync(join(APP, src), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');   // browsers drop a leading BOM too
    sources[file] = text;
    addPiece(file, text);
}

// Inline handlers: each becomes a small function, reported at its line in index.html.
const decode = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
html.split('\n').forEach((line, index) => {
    for (const m of line.matchAll(/\son[a-z]+="([^"]*)"/g)) {
        const wrapper = '(function (event) { ';
        const valueColumn = m.index + m[0].indexOf('"') + 1;    // where the handler code starts on the html line (0-based)
        addPiece(INDEX, wrapper + decode(m[1]) + '\n});', index + 1, valueColumn - wrapper.length);
    }
});

function originalPlace(line, column) {
    const piece = pieces.find(p => line >= p.firstLine && line < p.firstLine + p.lineCount);
    if (!piece) return { file: '(joined text)', line, column };
    if (piece.fixedLine) return { file: piece.file, line: piece.fixedLine, column: Math.max(1, column + piece.columnShift) };
    return { file: piece.file, line: line - piece.firstLine + 1, column };
}

// --- 3. Lint ---
const config = [
    js.configs.recommended,
    {
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'script',
            globals: { ...globals.browser, supabase: 'readonly' }
        },
        rules: {
            ...SHARED_RULES,
            // Top-level names are globals other files and index.html use, so only check unused
            // names INSIDE functions here. The dead-code check below covers top-level names.
            'no-unused-vars': ['warn', { vars: 'local', args: 'none', caughtErrors: 'none' }]
        }
    }
];
const messages = new Linter().verify(joined, config, { filename: 'isar-browser.js' });

// --- Dead-code check: top-level names mentioned only once in all browser code ---
const everything = Object.values(sources).join('\n') + '\n' + html;
const deadWarnings = [];
for (const [file, text] of Object.entries(sources)) {
    text.split('\n').forEach((line, index) => {
        const m = line.match(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/);
        if (!m) return;
        const name = m[1] || m[2];
        const uses = everything.match(new RegExp('(?<![\\w$])' + name.replace(/\$/g, '\\$') + '(?![\\w$])', 'g'));
        if (uses && uses.length === 1) {
            deadWarnings.push({ file, line: index + 1, column: 1, severity: 1, message: '\'' + name + '\' is declared but never used in any js file or index.html.', ruleId: 'isar/unused-global' });
        }
    });
}

// --- Inline handlers built from data (isar/no-data-in-handler) ---
// HTML made in js must never paste a value into the JavaScript of an inline handler:
//     '<div onclick="openAccount(\'' + account.id + '\')">'      or      `onclick="pick('${code}')"`
// A value containing a quote (a provider's id, a bank name) breaks out of the string and runs as
// code. Put the value in a data- attribute instead, escaped, and read it back in the handler:
//     '<div data-id="' + escapeHTML(account.id) + '" onclick="openAccount(this.dataset.id)">'
// Files listed in HANDLER_FIX_PENDING are reported as warnings until their owner fixes them;
// remove a file from the list once it's clean.
const HANDLER_FIX_PENDING = [];
const HANDLER_ATTRIBUTE = /\bon[a-z]+=\\?"([^"]*)"/g;
const PASTED_INTO_STRING = /\\'\s*'\s*\+|\\"\s*"\s*\+|'\$\{|\\?"\$\{/;
function findDataInHandlers(text) {
    const found = [];
    text.split('\n').forEach((line, index) => {
        for (const m of line.matchAll(HANDLER_ATTRIBUTE)) {
            if (PASTED_INTO_STRING.test(m[1])) found.push({ line: index + 1, column: m.index + 1 });
        }
    });
    return found;
}
const handlerProblems = [];
for (const [file, text] of Object.entries(sources)) {
    const pending = HANDLER_FIX_PENDING.includes(file);
    for (const place of findDataInHandlers(text)) {
        handlerProblems.push({ file, ...place, severity: pending ? 1 : 2, ruleId: 'isar/no-data-in-handler',
            message: 'A value is pasted into an inline handler\'s code. Use data-id="\' + escapeHTML(value) + \'" and this.dataset.id instead.' + (pending ? ' (listed in HANDLER_FIX_PENDING)' : '') });
    }
}

// --- Writes to another file's variables (isar/no-foreign-let-write) ---
// A top-level `let` belongs to the file that declares it. Another file assigning it (e.g.
// dataprivacy.js setting cloud.js's `cloudReady = true`) skips that file's own rules about when
// the value may change, which is how a failed delete once switched uploads back on. Call a
// function in the owning file instead. state.js is the exception: it holds the screen's shared
// variables precisely so the other files can set them.
const SHARED_STATE_FILES = ['isar.v1/js/state.js'];
const letOwner = {};
for (const [file, text] of Object.entries(sources)) {
    for (const m of text.matchAll(/^let\s+([A-Za-z_$][\w$]*)/gm)) letOwner[m[1]] = file;
}
const foreignWrites = [];
for (const [file, text] of Object.entries(sources)) {
    text.split('\n').forEach((line, index) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        const code = line.replace(/\/\/.*$/, '');
        for (const [name, owner] of Object.entries(letOwner)) {
            if (owner === file || SHARED_STATE_FILES.includes(owner) || !code.includes(name)) continue;
            const write = new RegExp('(?<![\\w$.])(?:(?:\\+\\+|--)' + name + '(?![\\w$])|' + name + '(?![\\w$])\\s*(?:[-+*/%&|^]?=(?!=)|\\+\\+|--))');
            const declared = new RegExp('\\b(?:let|const|var)\\s+' + name + '(?![\\w$])');
            const m = code.match(write);
            if (m && !declared.test(code)) {
                foreignWrites.push({ file, line: index + 1, column: m.index + 1, severity: 2, ruleId: 'isar/no-foreign-let-write',
                    message: '\'' + name + '\' belongs to ' + owner + '. Change it through a function in that file, not directly.' });
            }
        }
    });
}

// --- 4. Report at the original file and line ---
const problems = messages.map(m => ({ ...originalPlace(m.line || 1, m.column || 1), severity: m.fatal ? 2 : m.severity, message: m.message, ruleId: m.ruleId || 'parse' }))
    .concat(deadWarnings, handlerProblems, foreignWrites)
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);

for (const p of problems) {
    console.log(p.file + ':' + p.line + ':' + p.column + '  ' + (p.severity === 2 ? 'error  ' : 'warning') + '  ' + p.message + '  (' + p.ruleId + ')');
}
const errors = problems.filter(p => p.severity === 2).length;
const warnings = problems.length - errors;
console.log('\nBrowser code (' + scriptFiles.length + ' files + inline handlers): ' + errors + ' error(s), ' + warnings + ' warning(s).');
process.exitCode = errors ? 1 : 0;
