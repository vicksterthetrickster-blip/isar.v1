// BASELINE tests for mergeAccountLists in api/bank-sync.js: keeping the saved account list in
// step with the bank's live list, without losing an account the bank briefly left out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeAccountLists } from '../isar.v1/api/bank-sync.js';

function daysAgo(n) {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() - n);
    return day.toISOString().slice(0, 10);
}
const today = daysAgo(0);

test('the live list wins for accounts it contains', () => {
    const merged = mergeAccountLists([{ uid: 'a', name: 'Old name' }], [{ uid: 'a', name: 'New name' }]);
    assert.deepEqual(merged, [{ uid: 'a', name: 'New name' }]);
});

test('an account left out of the live list is kept, marked missing since today', () => {
    const merged = mergeAccountLists([{ uid: 'a' }, { uid: 'b' }], [{ uid: 'a' }]);
    assert.deepEqual(merged, [{ uid: 'a' }, { uid: 'b', missingSince: today }]);
});

test('an account already missing keeps its first missing date, and is dropped after 7 days', () => {
    const saved = [{ uid: 'six', missingSince: daysAgo(6) }, { uid: 'seven', missingSince: daysAgo(7) }];
    assert.deepEqual(mergeAccountLists(saved, [{ uid: 'a' }]), [{ uid: 'a' }, { uid: 'six', missingSince: daysAgo(6) }]);
});

test('an account back in the live list loses its missing mark', () => {
    const merged = mergeAccountLists([{ uid: 'b', missingSince: daysAgo(2) }], [{ uid: 'b' }]);
    assert.deepEqual(merged, [{ uid: 'b' }]);
});

test('the same bank account in a new shape replaces the old one at once (no double counting)', () => {
    // A card split into one account per currency ("<account id>:<CUR>"), and back again.
    assert.deepEqual(mergeAccountLists([{ uid: 'card' }], [{ uid: 'card:USD' }, { uid: 'card:EUR' }]),
        [{ uid: 'card:USD' }, { uid: 'card:EUR' }]);
    assert.deepEqual(mergeAccountLists([{ uid: 'card:USD' }], [{ uid: 'card' }]), [{ uid: 'card' }]);
    // An explicit accountId is used instead of the uid when present.
    assert.deepEqual(mergeAccountLists([{ uid: 'x1', accountId: 'acc' }], [{ uid: 'x2', accountId: 'acc' }]),
        [{ uid: 'x2', accountId: 'acc' }]);
});

test('broken saved entries (null, no uid) are dropped', () => {
    assert.deepEqual(mergeAccountLists([null, {}, { name: 'no uid' }], [{ uid: 'a' }]), [{ uid: 'a' }]);
});
