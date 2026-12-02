// The repeat detector (tools/shot/repeats.mjs) on synthetic frames: a moving run shown twice is found, a still hold is
// not a repeat of itself, a marked callback is excused (Scott on whole-film draft 01, 2026-12-02).
import assert from 'node:assert/strict';
import test from 'node:test';
import { dhash, findRepeats, hamming } from '../tools/shot/repeats.mjs';

// A 9 x 8 grey frame from a seed: each a different picture.
const frame = (seed) => {
  const g = new Uint8Array(72);
  let s = seed * 2654435761;
  for (let i = 0; i < 72; i++) {
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    g[i] = s & 255;
  }
  return g;
};
const shot = (from, count) => Array.from({ length: count }, (_, k) => dhash(frame(from + k)));

test('dhash: equal frames hash alike, different frames far apart', () => {
  assert.equal(hamming(dhash(frame(3)), dhash(frame(3))), 0);
  assert.ok(hamming(dhash(frame(3)), dhash(frame(4))) > 12);
  const brighter = frame(3).map((v) => Math.min(255, v + 2));
  assert.ok(hamming(dhash(frame(3)), dhash(brighter)) <= 6, 'a small exposure change is the same picture');
});

test('findRepeats: two seconds shown, something else, then the same two seconds again', () => {
  const fps = 5,
    cut = [...shot(100, 10), ...shot(200, 15), ...shot(100, 10), ...shot(300, 10)];
  assert.deepEqual(findRepeats(cut, { fps }), [{ first: 0, again: 5, seconds: 2 }]);
});

test('findRepeats: a still hold is not a repeat, nor a run under a second', () => {
  const fps = 5,
    still = Array.from({ length: 20 }, () => dhash(frame(7)));
  assert.deepEqual(findRepeats([...shot(10, 8), ...still, ...shot(40, 8)], { fps }), []);
  assert.deepEqual(findRepeats([...shot(100, 4), ...shot(200, 10), ...shot(100, 4)], { fps }), []);
});

test('findRepeats: a marked callback is excused', () => {
  const fps = 5,
    cut = [...shot(100, 10), ...shot(200, 15), ...shot(100, 10)];
  assert.deepEqual(findRepeats(cut, { fps, allow: [[5, 2]] }), []);
  assert.equal(findRepeats(cut, { fps, allow: [[30, 2]] }).length, 1);
});

test('findRepeats: two static shots of the same empty platform at different places are not flagged', () => {
  const fps = 5,
    platform = Array.from({ length: 10 }, () => dhash(frame(9))),
    nudged = Array.from({ length: 10 }, (_, k) => dhash(frame(9).map((v) => Math.min(255, v + (k % 2)))));
  assert.deepEqual(findRepeats([...platform, ...shot(500, 15), ...nudged], { fps }), []);
});
