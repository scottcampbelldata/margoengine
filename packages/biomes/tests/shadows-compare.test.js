// The biomes shadows check without a GPU. On an Apple M6 (2026-11-05) it failed with "shadows brighten nothing" on 52
// to 60 pixels, yet two views without shadows already differed in 428 pixels there: a 4x MSAA frame's edge pixels
// followed the order scatter's GPU cull appended instances in (fixed 2026-11-05: the cull keeps candidate order; see
// "Apple GPUs: 4x MSAA edges of scatter instances" in the fixed tables of docs/known-bugs.md). The check compares two
// views without shadows first and fails there, and draws single-sampled frames unless asked for 4x MSAA.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareShadows, luma } from './shadows-compare.mjs';
import { assertShadowFrame } from './shadows-bars.mjs';

const frame = (pixels) => new Float32Array(pixels.flatMap((v) => [v, v, v, 1]));
// Scene depth of a frame that is ground everywhere (core clears depth to 0, so ground is above it).
const solid = (count) => new Float32Array(count).fill(0.5);

test('luma weighs red, green and blue by Rec. 709', () => {
  const [l] = luma(new Float32Array([1, 0, 0, 1]));
  assert.ok(Math.abs(l - 0.2126) < 1e-7);
  assert.ok(Math.abs(luma(new Float32Array([0, 1, 0, 1]))[0] - 0.7152) < 1e-7);
  assert.ok(Math.abs(luma(new Float32Array([0, 0, 1, 1]))[0] - 0.0722) < 1e-7);
});

test('a baseline that changes between two views shows as the control, not as shadows', () => {
  // The Mac's case: the second view draws one edge pixel brighter, and the shadowed frame catches that brighter state.
  const first = frame([0.1, 0.2, 0.3, 0.4]),
    again = frame([0.1, 0.2, 0.3, 0.44]),
    shadowed = frame([0.05, 0.2, 0.3, 0.44]);
  const r = compareShadows(first, again, shadowed, 2, solid(4));
  assert.equal(r.control, 3, 'three channels of one pixel differ between the views');
  assert.equal(r.brighter, 1, 'the brighter pixel is still counted, but the control fails before it is read');
});

test('with an exact control, darker and brighter pixels are counted as before', () => {
  const first = frame([0.1, 0.2, 0.3, 0.4]),
    shadowed = frame([0.07, 0.2, 0.3030001, 0.405]);
  const r = compareShadows(first, first.slice(), shadowed, 2, solid(4));
  assert.equal(r.control, 0);
  assert.equal(r.pixels, 4);
  assert.equal(r.darker, 0.25, '0.1 to 0.07 is 30 percent darker');
  assert.equal(r.brighter, 1, '0.4 to 0.405 is past 1 percent; 0.3 to 0.303 is within it');
  assert.deepEqual(
    r.bright.map(([x, y]) => [x, y]),
    [[1, 1]],
  );
  assert.equal(r.lit, 1);
});

test('the control compares bits: one value off by a float step fails it', () => {
  const first = frame([0.25, 0.5]),
    again = first.slice();
  again[4] = Math.fround(0.5 + 2 ** -24);
  assert.equal(compareShadows(first, again, first, 2, solid(2)).control, 1);
});

test('frames of another size or partial rows are refused', () => {
  assert.throws(() => compareShadows(frame([1, 2]), frame([1]), frame([1, 2]), 2, solid(2)), RangeError);
  const three = frame([1, 2, 3]);
  assert.throws(() => compareShadows(three, three, three, 2, solid(3)), RangeError);
  const two = frame([1, 2]);
  assert.throws(() => compareShadows(two, two, two, 2), RangeError, 'no depth');
  assert.throws(() => compareShadows(two, two, two, 2, solid(1)), RangeError, 'depth of another size');
});

// KB-BIOMES-SHADOWSLIT1: lit counted over the whole frame read 0.82 for a fully lit ground under 18 percent of sky.
// One sky here is core's decoded clear colour, under the 0.002 that counts as lit; the other is over it.
for (const clear of [0.0018, 0.023])
  test(`lit and darker read the ground alone, whatever sky of luminance ${clear} is in frame`, () => {
    for (const sky of [0, 18, 90]) {
      const half = (100 - sky) / 2,
        depth = Float32Array.from({ length: 100 }, (_, k) => (k < sky ? 0 : 0.01)),
        pixels = (of) => frame(Array.from({ length: 100 }, (_, k) => (k < sky ? clear : of(k - sky)))),
        lit = pixels(() => 0.2),
        shadowed = pixels((g) => (g < half ? 0.05 : 0.2)),
        unlit = pixels((g) => (g < half ? 0.001 : 0.2));
      const full = compareShadows(lit, lit.slice(), lit, 10, depth);
      assert.equal(full.lit, 1, `fully lit ground, ${sky} percent sky`);
      assert.equal(full.darker, 0);
      assert.equal(full.ground, (100 - sky) / 100);
      const shaded = compareShadows(lit, lit.slice(), shadowed, 10, depth);
      assert.equal(shaded.darker, 0.5, `half the ground shadowed, ${sky} percent sky`);
      assert.equal(shaded.lit, 1, 'lit is read without shadows');
      const dim = compareShadows(unlit, unlit.slice(), unlit, 10, depth);
      assert.equal(dim.lit, 0.5, `half the ground unlit, ${sky} percent sky`);
    }
  });

test('a frame with no ground reads neither lit nor darker, and a sky pixel that brightens is still counted', () => {
  const first = frame([0.023, 0.023]),
    r = compareShadows(first, first.slice(), frame([0.001, 0.05]), 2, new Float32Array(2));
  assert.deepEqual([r.ground, r.lit, r.darker, r.brighter], [0, 0, 0, 1]);
});

test('the check page draws single-sampled frames unless asked for 4x MSAA', () => {
  const page = readFileSync(join(import.meta.dirname, 'shadows-check.html'), 'utf8');
  assert.match(page, /has\('msaa'\)\?\{\}:\{exactSize:\[320,240\]\}/);
  assert.match(page, /compareShadows\(first,again,shadowed,post\.sceneTexture\.width,depth\)/);
  assert.match(page, /depth\?\?=await read\(post\.depthTexture,/, 'the mask is the first view\'s scene depth');
  const runner = readFileSync(join(import.meta.dirname, 'shadows-check.mjs'), 'utf8');
  assert.match(runner, /assert\.equal\(r\.control, 0,/);
  assert.ok(runner.indexOf('r.control, 0') < runner.indexOf('r.brighter, 0'), 'the control is asserted first');
});

// Reading ground pixels only takes the sky out of the shares; these are the defects the bars must go on catching. The
// frame is 1,000 pixels, framed as the check's view is: 180 of sky above ground that is lit and part shadowed.
test('the shadows check still fails unlit ground, a hole in the ground, and shadows that are weak or missing', () => {
  const measure = ({ sky = 180, unlit = 0, shadowed = 170 } = {}) => {
    const ground = 1000 - sky,
      depth = Float32Array.from({ length: 1000 }, (_, k) => (k < sky ? 0 : 0.01)),
      pixels = (of) => frame(Array.from({ length: 1000 }, (_, k) => (k < sky ? 0.0018 : of(k - sky)))),
      first = pixels((g) => (g >= ground - unlit ? 0.001 : 0.2)),
      after = pixels((g) => (g >= ground - unlit ? 0.001 : g < shadowed ? 0.05 : 0.2));
    return compareShadows(first, first.slice(), after, 100, depth);
  };
  assertShadowFrame(measure());
  assert.throws(() => assertShadowFrame(measure({ unlit: 90 })), /lit share/, '11 percent of the ground black');
  assert.throws(() => assertShadowFrame(measure({ sky: 200 })), /fill the frame/, 'a hole of 2 percent of the frame');
  assert.throws(() => assertShadowFrame(measure({ sky: 900, shadowed: 60 })), /fill the frame/, 'a view of the sky');
  assert.throws(() => assertShadowFrame(measure({ shadowed: 0 })), /ground pixels at least/, 'no shadows');
  // 45 pixels pass the share of the ground (5.5 percent) and miss the share of the frame (4.5 percent).
  assert.throws(() => assertShadowFrame(measure({ shadowed: 45 })), /share of the frame/, 'weak shadows');
  assert.match(readFileSync(join(import.meta.dirname, 'shadows-check.mjs'), 'utf8'), /^ {4}assertShadowFrame\(r\);/m);
});
