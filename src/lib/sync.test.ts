// npm test (offline). Tap sync, plan §20.3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { referenceTimes, syncPoints } from './sync.ts';

const close = (a: number[], b: number[]) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9) && a.length === b.length;

test('reference: Songsterr points first, then the tab carries on', () => {
  assert.deepEqual(referenceTimes([2, 2, 2, 2], [0.5, 2.6]), [0.5, 2.6, 4.6, 6.6]);
  assert.deepEqual(referenceTimes([1, 3, 2], null), [0, 1, 4]);
});

test('sync: one tap lines the whole reference up', () => {
  const ref = [0.14, 1.63, 4.63, 7.63];
  assert.ok(close(syncPoints(ref, [{ pass: 1, ms: 11630 }]), [10.14, 11.63, 14.63, 17.63]));
});

test('sync: two taps stretch between and carry the ratio on', () => {
  // The recording plays 10% slower than the reference.
  const ref = [0, 2, 4, 6, 8];
  const pts = syncPoints(ref, [{ pass: 1, ms: 5000 }, { pass: 3, ms: 9400 }]);
  assert.ok(close(pts, [2.8, 5, 7.2, 9.4, 11.6]), pts.join());
});

test('sync: taps in any order, duplicates keep the last, nudge shifts everything', () => {
  const ref = [0, 2, 4];
  const pts = syncPoints(ref, [{ pass: 2, ms: 9000 }, { pass: 0, ms: 1000 }, { pass: 0, ms: 5000 }], -100);
  assert.ok(close(pts, [4.9, 6.9, 8.9]), pts.join());
  assert.ok(close(syncPoints(ref, [], 250), [0.25, 2.25, 4.25]));
});
