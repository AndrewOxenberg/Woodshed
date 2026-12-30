import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boosted, mixBoost } from './mix.ts';

const raise = (levels: number[]) => levels.map((v) => boosted(v, mixBoost(levels)));

test('a quiet mix is raised until its loudest track is at the usual level', () => {
  assert.deepEqual(raise([7, 4, 5, 7, 6]), [15, 8.625, 10.75, 15, 12.875]); // Santeria V2
});

test('raising keeps the balance between tracks', () => {
  const [a, b] = raise([7, 4]);
  assert.ok(Math.abs(b / a - 4 / 7) < 0.01);
});

test('a mix at the usual level or above is left as saved', () => {
  assert.deepEqual(raise([15, 15, 3]), [15, 15, 3]);
  assert.deepEqual(raise([16, 8]), [16, 8]);
});

test('a silent or empty mix is left alone', () => {
  assert.deepEqual(raise([0, 0]), [0, 0]);
  assert.equal(mixBoost([]), 1);
});

test('raising twice changes nothing more', () => {
  const once = raise([7, 4, 5, 7, 6]);
  assert.deepEqual(raise(once), once);
});
