// F10-F14 (UI review, 25 Dec 2026): the maths behind gestures that follow the finger, in js/util.js.
// rubberBand: iOS-style pull past an edge (no hard stop). releaseVelocity: the finger's speed when it
// lets go, from the last moves only. projectMomentum: where a flick would coast. springStep and
// runSpring: a spring that keeps the finger's speed and settles exactly on its target.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowser } from './helpers/load-browser.mjs';

const near = (actual, expected, tolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, (message || '') + ` expected ${expected} ± ${tolerance}, got ${actual}`);

test('rubberBand matches the worked example (42 px pull in an 844 px view moves about 22.49 px)', () => {
    const app = loadBrowser(['util.js']);
    near(app.rubberBand(42, 844), 22.49, 0.01);
});

test('rubberBand starts at about 55% of the finger, slows down, and never reaches the view size', () => {
    const app = loadBrowser(['util.js']);
    near(app.rubberBand(1, 700) / 1, 0.55, 0.001, 'small pulls');
    let previous = 0, previousStep = Infinity;
    for (let x = 20; x <= 5000; x += 20) {
        const y = app.rubberBand(x, 700);
        assert.ok(y > previous, 'keeps moving: no hard stop at ' + x);
        assert.ok(y - previous < previousStep + 1e-9, 'each step smaller than the last at ' + x);
        assert.ok(y < 700, 'never a whole view');
        previousStep = y - previous;
        previous = y;
    }
    assert.equal(app.rubberBand(0, 700), 0);
    assert.equal(app.rubberBand(-30, 700), 0);
    assert.equal(app.rubberBand(30, 0), 0);
});

test('rubberBandInverse undoes rubberBand, so a caught spring carries on from where it is', () => {
    const app = loadBrowser(['util.js']);
    for (const x of [1, 42, 128, 600, 3000]) near(app.rubberBandInverse(app.rubberBand(x, 700), 700), x, 1e-6);
    assert.equal(app.rubberBandInverse(0, 700), 0);
    assert.equal(app.rubberBandInverse(700, 700), Infinity);
});

test('releaseVelocity uses only the last 100 ms, not the whole drag', () => {
    const app = loadBrowser(['util.js']);
    // Slow for 500 ms (0.1 px/ms), then a flick at 2 px/ms for the last 100 ms
    const samples = [];
    for (let t = 0; t <= 500; t += 10) samples.push({ x: t * 0.1, t });
    for (let t = 510; t <= 600; t += 10) samples.push({ x: 50 + (t - 500) * 2, t });
    near(app.releaseVelocity(samples, 600), 2000, 1, 'flick at the end counts');
    // Fast first, then slowing to a crawl: not a flick
    const slowing = [];
    for (let t = 0; t <= 100; t += 10) slowing.push({ x: t * 3, t });
    for (let t = 110; t <= 300; t += 10) slowing.push({ x: 300 + (t - 100) * 0.05, t });
    near(app.releaseVelocity(slowing, 300), 50, 1, 'slowed down at the end');
});

test('releaseVelocity is 0 when the finger stood still before letting go, or there is no history', () => {
    const app = loadBrowser(['util.js']);
    const samples = [{ x: 0, t: 0 }, { x: 100, t: 50 }];
    assert.equal(app.releaseVelocity(samples, 400), 0);
    assert.equal(app.releaseVelocity([], 0), 0);
    assert.equal(app.releaseVelocity([{ x: 5, t: 1 }], 1), 0);
    near(app.releaseVelocity(samples, 60), 2000, 0.001, 'two moves are enough');
});

test('addMoveSample keeps only the latest 20 moves', () => {
    const app = loadBrowser(['util.js']);
    const samples = [];
    for (let i = 0; i < 30; i++) app.addMoveSample(samples, i, i * 8);
    assert.equal(samples.length, 20);
    assert.equal(samples[0].x, 10);
    assert.equal(samples[19].x, 29);
});

test('projectMomentum: standing still stays put; a flick coasts about 499 px per 1000 px/s', () => {
    const app = loadBrowser(['util.js']);
    assert.equal(app.projectMomentum(120, 0), 120);
    near(app.projectMomentum(0, 1000), 499, 0.01);
    near(app.projectMomentum(200, -500), 200 - 249.5, 0.01);
});

test('springStep settles on the target with no overshoot at bounce 0, and keeps its speed', () => {
    const app = loadBrowser(['util.js']);
    const s = { x: 0, v: 0 };
    let steps = 0, maxX = 0;
    while (!app.springStep(s, 300, 1 / 60, 0.4) && steps < 600) { steps++; maxX = Math.max(maxX, s.x); }
    assert.ok(steps < 120, 'settles in under 2 s, took ' + steps + ' frames');
    assert.ok(maxX <= 300 + 0.5, 'no overshoot at bounce 0, max ' + maxX);
    near(s.x, 300, 0.5);

    // A spring started with the finger's speed moves that way at first, even towards a target behind it
    const flicked = { x: 100, v: 2000 };
    app.springStep(flicked, 0, 1 / 60, 0.4);
    assert.ok(flicked.x > 100, 'carries the flick on before turning back');
});

test('springStep with bounce overshoots a little, and is stable at 30 fps', () => {
    const app = loadBrowser(['util.js']);
    const s = { x: 0, v: 0 };
    let maxX = 0, steps = 0;
    while (!app.springStep(s, 100, 1 / 30, 0.5, 0.3) && steps < 600) { steps++; maxX = Math.max(maxX, s.x); }
    assert.ok(maxX > 100 && maxX < 130, 'small overshoot, got ' + maxX);
    near(s.x, 100, 0.5);
});

test('runSpring jumps straight to the end when "reduce motion" is on', () => {
    const app = loadBrowser(['util.js'], {
        globals: { matchMedia: () => ({ matches: true, addEventListener() {} }), requestAnimationFrame: () => { throw new Error('no frames with reduced motion'); } }
    });
    const seen = [];
    let done = false;
    const stop = app.runSpring(50, 1200, 300, 0.4, x => seen.push(x), () => { done = true; });
    assert.deepEqual(seen, [300]);
    assert.ok(done);
    assert.equal(stop().x, 300);
});

test('runSpring runs frame by frame, ends exactly on the target, and can be stopped mid-flight', () => {
    let clock = 0;
    const frames = [];
    const app = loadBrowser(['util.js'], {
        globals: {
            performance: { now: () => clock },
            requestAnimationFrame: cb => { frames.push(cb); return frames.length; },
            cancelAnimationFrame: () => { frames.length = 0; }
        }
    });
    const seen = [];
    let done = false;
    app.runSpring(0, 0, 200, 0.4, x => seen.push(x), () => { done = true; });
    for (let i = 0; i < 300 && frames.length; i++) { clock += 16; frames.shift()(clock); }
    assert.ok(done);
    assert.equal(seen[seen.length - 1], 200, 'lands on the exact value');

    // Stop it mid-flight: it hands back where it was and how fast it was going
    clock = 0; frames.length = 0;
    const stop = app.runSpring(0, 0, 200, 0.4, () => {}, () => { throw new Error('must not finish'); });
    for (let i = 0; i < 5; i++) { clock += 16; frames.shift()(clock); }
    const state = stop();
    assert.ok(state.x > 0 && state.x < 200, 'part way, got ' + state.x);
    assert.ok(state.v > 0, 'still moving');
    assert.equal(frames.length, 0, 'no more frames');
});
