// Flat and banding on the frame before its dither (KB-SHOT-DITHERMOD1). The shot tool's triangular dither two levels
// wide breaks every run of identical pixels on the delivered 8-bit frame, so a flat or banded area of the scene shows
// only in its pre-dither codes: `codes` runs each check on both, and the worse of the two is the value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { banding, checkProbe, flat, preDither } from '../dist/look.js';

const width = 128,
  height = 128;
// A precise frame (RGB floats, sRGB coded 0 to 1) from a colour per pixel in codes.
const precise = (code) => {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.fill(code(x, y) / 255, (y * width + x) * 3, (y * width + x) * 3 + 3);
  return { width, height, data };
};
// The delivered frame: the precise frame plus a fixed pattern of -1, 0 and +1 codes, so no two neighbours are equal.
const dithered = ({ data: p }) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 4; c++)
        data[(y * width + x) * 4 + c] =
          c === 3 ? 255 : Math.round(p[(y * width + x) * 3 + c] * 255) + (((x + 2 * y + c) % 3) - 1);
  return { width, height, data };
};

test('preDither rounds the precise frame to 8-bit codes with no dither, alpha 255', () => {
  const codes = preDither({ width: 2, height: 1, data: Float32Array.of(0, 0.5, 1, 120.4 / 255, 120.6 / 255, 2) });
  assert.deepEqual([...codes.data], [0, 128, 255, 255, 120, 121, 255, 255]);
  assert.throws(() => preDither({ width: 2, height: 1, data: new Float32Array(5) }), RangeError);
});

test('flat with codes finds a flat area the dither hid, at an exact code and half a level off alike', () => {
  for (const code of [120, 120.5]) {
    const scene = precise(() => code),
      frame = dithered(scene),
      alone = flat(frame),
      both = flat(frame, { codes: scene });
    assert.equal(alone.value, 0, `${code}: the delivered frame alone shows no flat area`);
    // Every pixel 32 or more from the border is the centre of a 65 x 65 window: 64 x 64 of 128 x 128.
    assert.equal(both.value, 25, `${code}: flat on the codes`);
    assert.equal(both.pass, false);
    assert.equal(both.detail.frame, 0);
    assert.equal(both.detail.codes, 25);
  }
});

test('banding with codes finds two-code steps the dither hid', () => {
  // Runs of 16 pixels, two codes apart: the bands of a gradient with too few levels.
  const scene = precise((x) => 100 + 2 * Math.floor(x / 16)),
    frame = dithered(scene),
    alone = banding(frame),
    both = banding(frame, { codes: scene });
  assert.equal(alone.value, 0, 'the delivered frame alone shows no band');
  assert.ok(both.value > 50, `banding on the codes: ${both.value}`);
  assert.equal(both.pass, false);
  assert.equal(both.detail.frame, 0);
  // A smooth gradient one code at a time passes on both.
  const smooth = precise((x) => 100 + Math.floor(x / 16));
  assert.equal(banding(dithered(smooth), { codes: smooth }).value, 0);
});

test('codes never make flat or banding looser: a frame flat or banded on its own keeps its value', () => {
  const noisy = precise((x, y) => 120 + ((x + y) % 2) * 3),
    frame = { width, height, data: new Uint8Array(width * height * 4).fill(120) };
  for (let i = 3; i < frame.data.length; i += 4) frame.data[i] = 255;
  assert.equal(flat(frame, { codes: noisy }).value, flat(frame).value);
  assert.equal(flat(frame).value, 25);
  const steps = { width, height, data: new Uint8Array(width * height * 4) };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      steps.data.set([1, 1, 1].map(() => 100 + 2 * Math.floor(x / 16)).concat(255), (y * width + x) * 4);
  assert.equal(banding(steps, { codes: noisy }).value, banding(steps).value);
  assert.throws(
    () => flat(frame, { codes: { width: 64, height: 128, data: new Float32Array(64 * 128 * 3) } }),
    RangeError,
  );
});

test('checkProbe runs flat and banding on the pre-dither codes when the probe has its precise frame', () => {
  const scene = precise(() => 120),
    frame = dithered(scene),
    row = (rows, name) => rows.find((r) => r.check === name);
  const without = checkProbe({ name: 'p', frame }),
    with_ = checkProbe({ name: 'p', frame, precise: scene });
  assert.equal(row(without, 'flat').value, 0);
  assert.equal(row(with_, 'flat').value, 25);
  assert.equal(row(with_, 'flat').detail.codes, 25);
  assert.equal(row(with_, 'banding').detail.frame, 0);
});
