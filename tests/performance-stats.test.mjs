// The Performance screen's window analytics (js/performance.js), in money, not % (13 Dec 2026).
// Net worth moves mostly because money is paid in and spent: a pay-in onto a near-empty account
// showed as "+2112 %", a fall as "−98.4 %" and a yearly rate as "−99.8 %".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser, scriptOrder, plain } from './helpers/load-browser.mjs';

const APP_FILES = scriptOrder().filter(f => f !== 'main.js');
const DAY = 864e5;
// The real shape seen on the phone: high in June, near zero, a big pay-in, spent again.
const POINTS = [9100, 4000, 189, 4184, 400].map((value, i) => ({ t: i * 30 * DAY, value }));

test('best and worst moves are amounts, with no %', () => {
    const app = loadBrowser(APP_FILES);
    const steps = plain(app.computeStepStats(POINTS));
    assert.deepEqual(steps.best, { t: 3 * 30 * DAY, amount: 3995 });
    assert.deepEqual(steps.worst, { t: 1 * 30 * DAY, amount: -5100 });
    assert.equal(steps.up, 1);
    assert.equal(steps.down, 3);
    assert.equal(steps.flat, 0);
});

test('the typical swing is the spread of the $ moves', () => {
    const app = loadBrowser(APP_FILES);
    const steps = app.computeStepStats([{ t: 0, value: 100 }, { t: DAY, value: 110 }, { t: 2 * DAY, value: 100 }]);
    assert.equal(steps.swing, 10);                     // moves +10 and −10: mean 0, spread 10
});

test('the drawdown is the largest $ fall from a high point, with its dates', () => {
    const app = loadBrowser(APP_FILES);
    const drawdown = plain(app.computeDrawdown(POINTS));
    assert.equal(drawdown.amount, 189 - 9100);
    assert.equal(drawdown.peak.t, 0);
    assert.equal(drawdown.trough.t, 2 * 30 * DAY);
    assert.equal(app.computeDrawdown([{ t: 0, value: 1 }, { t: DAY, value: 2 }]), null);   // never fell
});

test('the average per month uses the real time between the ends', () => {
    const app = loadBrowser(APP_FILES);
    const month = 365.25 / 12 * DAY;
    assert.equal(app.computeMonthlyChange([{ t: 0, value: 1000 }, { t: 2 * month, value: 400 }]), -300);
    assert.equal(app.computeMonthlyChange([{ t: 0, value: 1 }, { t: 1000, value: 2 }]), null);   // under a day
});
