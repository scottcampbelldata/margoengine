// The engine's 4:2:0 conversion (KB-LOOK-RAIL-CHROMA1): the plain filter, the sharp search, the player's read back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromYuv420, i420Bytes, toYuv420 } from '../dist/yuv420.js';
import { readFileSync } from 'node:fs';
import { chromaSmear } from '../dist/look.js';
import { decodePNG } from '../dist/compare.js';

const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
function lab(r, g, b) {
  const R = lin(r),
    G = lin(g),
    B = lin(b),
    X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047,
    Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B,
    Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
/** Per pixel CIE76 difference between `a` and `b` (RGBA). */
function differences(a, b) {
  const out = new Float64Array(a.length / 4);
  for (let i = 0; i < out.length; i++) {
    const p = lab(a[i * 4], a[i * 4 + 1], a[i * 4 + 2]),
      q = lab(b[i * 4], b[i * 4 + 1], b[i * 4 + 2]);
    out[i] = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  }
  return out;
}
function frame(width, height, colour) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...colour(x, y), 255], (y * width + x) * 4);
  return { width, height, data };
}
// Dark one-pixel needles over a saturated fire glow, as at the rail-line's tree line: sparse, so most 2 x 2 blocks
// are all glow and a needle shares its block with three glow pixels.
const needles = frame(96, 64, (x, y) =>
  (x + 3 * (y >> 3)) % 9 === 4 ? [14, 18, 10] : [250, 120 + ((x * 3 + y) % 20), 24],
);

test('smooth ramps come back within 8-bit 4:2:0 rounding by either conversion', () => {
  const ramp = frame(32, 16, (x, y) => [40 + 2 * x, 200 - 2 * x, 30 + 3 * y]);
  for (const chroma of ['average', 'sharp']) {
    // One 8-bit Cr step at limited range is 1.8 red codes, so a saturated pixel may move about 2 (CIE76).
    const d = differences(ramp.data, fromYuv420(toYuv420(ramp.data, 32, 16, { chroma })));
    assert.ok(Math.max(...d) < 3 && d.reduce((a, b) => a + b) / d.length < 1, chroma);
  }
});

test('the plain filter is the transpose of the left-sited bilinear read: 1, 2, 1 across and 1, 1 down', () => {
  // Cr steps at x = 2: sample 0 (at x = 0) reads x = 0 and 1 only (x = -1 is past the edge), sample 1 (at x = 2)
  // gets 1/4 of x = 1 and 3/4 of the new colour, sample 2 (at x = 4) all new.
  const step = frame(8, 2, (x) => (x < 2 ? [128, 128, 128] : [228, 128, 128])),
    picture = toYuv420(step.data, 8, 2, { chroma: 'average' }),
    crOf = (rgb) => 128 + (224 * (rgb[0] / 255 - (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255)) / 1.5748;
  assert.equal(picture.cr[0], Math.round(crOf([128, 128, 128])));
  assert.equal(picture.cr[1], Math.round(crOf([128, 128, 128]) * 0.25 + crOf([228, 128, 128]) * 0.75));
  assert.equal(picture.cr[2], Math.round(crOf([228, 128, 128])));
  assert.equal(picture.siting, 'left');
});

test('sharp chroma brings dark needles over fire glow back; the plain filter leaves them visibly wrong', () => {
  const { width, height, data } = needles,
    plain = differences(data, fromYuv420(toYuv420(data, width, height, { chroma: 'average' }))),
    sharp = differences(data, fromYuv420(toYuv420(data, width, height))),
    over = (d) => d.filter((e) => e > 6).length / d.length;
  assert.ok(over(plain) > 0.05, `plain ${over(plain)}`);
  // Dense needles (one every 9 columns) share most blocks with the glow; the search more than halves them (46 to 20
  // percent when written), not to zero: one chroma sample cannot be both colours.
  assert.ok(over(sharp) < over(plain) / 2, `sharp ${over(sharp)} against plain ${over(plain)}`);
  assert.ok(sharp.reduce((a, b) => a + b) < plain.reduce((a, b) => a + b), 'the sum of differences falls too');
});

test('chromaSmear judges the sharp encode that ships, and the plain filter on the same frame still fails', async () => {
  // The guard: the check models exactly toYuv420 + fromYuv420 (the encode's own functions), so a frame passes only
  // because of the sharp conversion, never because the model stopped seeing the loss. The fixture is a 480 x 270 crop
  // (x 0, y 90) of the timber-valley rail-line early probe (RTX A6000, WebGPU, supersample 2, 8 sub-frames): conifers
  // against the fire wall, where KB-LOOK-RAIL-CHROMA1's smear was found. Written: plain 3.49, sharp 1.49 percent.
  const frame = await decodePNG(
      new Uint8Array(readFileSync(new URL('./fixtures/look-real/rail-line-fire-trees.png', import.meta.url))),
    ),
    shipped = chromaSmear(frame, { bound: [0, 2] }),
    plain = chromaSmear(frame, { bound: [0, 2], chroma: 'average' });
  assert.equal(plain.pass, false, `plain ${plain.value}`);
  assert.equal(shipped.pass, true, `sharp ${shipped.value}`);
});

test('the conversion is deterministic, and its bytes are I420 (Y, then Cb, then Cr)', () => {
  const a = toYuv420(needles.data, 96, 64),
    b = toYuv420(needles.data, 96, 64),
    bytes = i420Bytes(a);
  assert.deepEqual(a, b);
  assert.equal(bytes.length, 96 * 64 * 1.5);
  assert.deepEqual(bytes.subarray(96 * 64, 96 * 64 + 48 * 32), a.cb);
  assert.deepEqual(bytes.subarray(96 * 64 + 48 * 32), a.cr);
  assert.ok(a.y.every((v) => v >= 16 && v <= 235) && a.cb.every((v) => v >= 16 && v <= 240));
});

test('three channel input, centre siting and bad input', () => {
  const rgb = new Uint8Array(4 * 2 * 3).fill(90),
    centre = toYuv420(rgb, 4, 2, { siting: 'center' }, 3);
  assert.equal(centre.siting, 'center');
  assert.ok(
    differences(
      new Uint8Array(4 * 2 * 4).fill(90).map((v, i) => (i % 4 === 3 ? 255 : v)),
      fromYuv420(centre),
    ).every((d) => d < 1),
  );
  for (const bad of [
    () => toYuv420(new Uint8Array(3 * 2 * 4), 3, 2),
    () => toYuv420(new Uint8Array(4), 2, 2),
    () => toYuv420(new Uint8Array(16), 2, 2, { chroma: 'best' }),
    () => toYuv420(new Uint8Array(16), 2, 2, { siting: 'top' }),
    () => toYuv420(new Uint8Array(16), 2, 2, { rounds: 1.5 }),
  ])
    assert.throws(bad, RangeError);
});

test('Yuv420Pool gives the same bytes as the conversion on this thread, in order, and refuses work once closed', async () => {
  const { Yuv420Pool, yuv420Frames } = await import('../dist/yuv420-pool.js');
  const pool = new Yuv420Pool(2),
    frames = [0, 1, 2, 3, 4].map((k) => ({
      width: 32,
      height: 16,
      data: frame(32, 16, (x, y) => ((x + k) % 5 === 0 ? [10, 12, 8] : [240, 110 + y, 20 + k])).data,
    }));
  try {
    const got = [];
    for await (const bytes of yuv420Frames(frames, pool)) got.push(bytes);
    assert.deepEqual(
      got,
      frames.map((f) => i420Bytes(toYuv420(f.data, 32, 16))),
    );
    await assert.rejects(pool.convert(new Uint8Array(12), 3, 1), RangeError, 'an odd size fails in the worker');
  } finally {
    await pool.close();
  }
  await assert.rejects(pool.convert(frames[0].data, 32, 16), RangeError);
  assert.throws(() => new Yuv420Pool(0), RangeError);
});
