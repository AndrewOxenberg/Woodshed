// npm test (offline). A YouTube video for an uploaded tab, plan §25.2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBarTimes, validVideos, youtubeId } from './video.ts';

test('youtubeId: the usual link shapes and a bare id', () => {
  const id = 'hlhgOwe0X8o';
  for (const link of [
    id,
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&t=42s&list=PL123`,
    `youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`,
    `  https://www.youtube.com/live/${id}  `,
  ]) assert.equal(youtubeId(link), id, link);
});

test('youtubeId: not a video', () => {
  for (const bad of ['', 'hello', 'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short',
    'https://vimeo.com/123456789', 'https://example.com/watch?v=hlhgOwe0X8o', 'https://youtu.be/'])
    assert.equal(youtubeId(bad), null, bad);
});

test('parseBarTimes: any separator, empty is empty', () => {
  assert.deepEqual(parseBarTimes('0.236 2.808\n5.286, 7.606;9.994'), [0.236, 2.808, 5.286, 7.606, 9.994]);
  assert.deepEqual(parseBarTimes('  \n '), []);
  assert.deepEqual(parseBarTimes('0'), [0]);
});

test('parseBarTimes: says which bar is wrong', () => {
  assert.throws(() => parseBarTimes('0 2 abc'), /Bar 3: "abc" is not a number/);
  assert.throws(() => parseBarTimes('-1 2'), /Bar 1: a time can't be negative/);
  assert.throws(() => parseBarTimes('0 2 2'), /Bar 3 \(2 s\) must start after bar 2 \(2 s\)/);
  assert.throws(() => parseBarTimes('0 3 1'), /Bar 3 \(1 s\) must start after bar 2/);
});

test('validVideos: the saved shape only', () => {
  const ok = { videoId: 'hlhgOwe0X8o', feature: null, tracks: null, points: [0.2, 2.8] };
  assert.equal(validVideos([]), true);
  assert.equal(validVideos([ok]), true);
  assert.equal(validVideos({}), false);
  assert.equal(validVideos([{ ...ok, videoId: 'nope' }]), false);
  assert.equal(validVideos([{ ...ok, feature: 'backing' }]), false);
  assert.equal(validVideos([{ ...ok, points: [1, 'x'] }]), false);
  assert.equal(validVideos([{ ...ok, points: [-1] }]), false);
});
