// KB-FF-PREMULTRUNC1: what features-browser.mjs holds the premultiplied bitmap copies to where native truncates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bitmapExpected, checkRounded } from './bitmap-check.mjs';
import { HEIGHT, WIDTH, bitmapSource } from './bitmap-source.mjs';

/** An 8 x 8 copy of the source at 1, 2 with colour x alpha stored by `store`. */
function copy(store) {
  const source = bitmapSource(),
    out = new Array(8 * 8 * 4).fill(0);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const from = (y * WIDTH + x) * 4,
        alpha = source[from + 3];
      for (let c = 0; c < 4; c++)
        out[((y + 2) * 8 + x + 1) * 4 + c] = c < 3 ? store((source[from + c] * alpha) / 255) : alpha;
    }
  return out;
}

test('a rounded reference passes, and a truncating one fails', () => {
  // 4 x 35 bytes; the values within 0.1 of a half are all at alpha 1 or 128.
  const held = checkRounded(copy(Math.round));
  assert.ok(held > 100 && held < 140, `${held} bytes held to one value`);
  // Direct3D may store the lower neighbour of a value just over a half (an NVIDIA GPU does at 0.502).
  assert.ok(
    checkRounded(copy((v) => (Math.abs(v - Math.floor(v) - 0.5) < 0.1 ? Math.floor(v) : Math.round(v)))) === held,
  );
  assert.throws(() => checkRounded(copy(Math.floor)), /premultiplied reference at/);
  assert.throws(() => checkRounded(copy(Math.ceil)), /premultiplied reference at/);
});

test('premultiplied cases are held to the reference, the rest to native, and native is counted', () => {
  const native = { 'a/straight': [1, 2], 'a/premultiplied': [42, 0, 9] },
    reference = { 'a/premultiplied': [43, 1, 9] };
  assert.deepEqual(bitmapExpected(native, reference), {
    want: { 'a/straight': [1, 2], 'a/premultiplied': [43, 1, 9] },
    differ: 2,
    lower: 2,
  });
  assert.throws(() => bitmapExpected(native, {}), /each premultiplied case/);
  assert.throws(() => bitmapExpected(native, { 'a/premultiplied': [43] }), /reference length/);
});
