// ESLint settings for the code that runs on Node: the server (isar.v1/api, Vercel functions
// written as ES modules), plus this repo's own tools and tests.
//
// The browser code (isar.v1/js) is NOT linted from here. Those files are plain scripts that
// share one scope in the order index.html loads them, so linting them one by one would call
// every name from another file "undefined". tools/lint-browser.mjs lints them together instead,
// with the same base rules (SHARED_RULES below).

import js from '@eslint/js';
import globals from 'globals';

// Rules for every file, on top of eslint:recommended.
export const SHARED_RULES = {
    // Unused things are tidy-up work, not bugs: a warning, so they don't block `npm run check`.
    // Unused function arguments and `catch (e)` are normal in this code, so they aren't flagged.
    'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
    // Empty `catch {}` is used on purpose (e.g. "no logo is fine"); empty blocks elsewhere aren't.
    'no-empty': ['error', { allowEmptyCatch: true }],
    // Re-throwing a friendlier error without `{ cause }` loses the original detail. Worth
    // tidying, but not a bug, so a warning.
    'preserve-caught-error': 'warn'
};

export default [
    { ignores: ['node_modules/**', 'isar.v1/js/**'] },
    js.configs.recommended,
    {
        files: ['isar.v1/api/**/*.js', 'tools/**/*.{js,mjs}', 'tests/**/*.{js,mjs}', 'eslint.config.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: { ...globals.node }
        },
        rules: SHARED_RULES
    },
    {
        // The service worker: a classic worker script. APP_VERSION comes from js/version.js (importScripts).
        files: ['isar.v1/sw.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'script',
            globals: { ...globals.serviceworker, APP_VERSION: 'readonly' }
        },
        rules: SHARED_RULES
    }
];
