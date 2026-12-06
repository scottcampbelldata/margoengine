import assert from 'node:assert/strict';
import test from 'node:test';
import { srgbByte, srgbHex } from '../packages/shared/srgb-hex.js';

test('a channel rounds to a byte and clamps to 0..255; NaN is 0', () => {
  assert.deepEqual([0, 1, 0.5, 0.2, 1.7, -3, NaN, Infinity, -Infinity].map(srgbByte), [0, 255, 128, 51, 255, 0, 0, 255, 0]);
});
test('a triple is #rrggbb with each channel clamped and NaN as 00', () => {
  assert.equal(srgbHex(1, 0, 0), '#ff0000');
  assert.equal(srgbHex(0, 0.5, 1), '#0080ff');
  assert.equal(srgbHex(2, -1, NaN), '#ff0000');
  assert.equal(srgbHex(0.0196, 0.0196, 0.0196), '#050505');
});
