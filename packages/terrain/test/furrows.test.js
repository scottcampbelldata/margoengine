// `@margoengine/terrain/furrows`: each field's furrows rasterised into the texture its lighting effect reads (direction,
// contrast, spacing per texel), and refused when they cannot be.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FieldFurrows, rasterise } from '../dist/furrows.js';

const square = (x0, z0, s) => [
  [x0, z0],
  [x0 + s, z0],
  [x0 + s, z0 + s],
  [x0, z0 + s],
];
const terrain = { addLighting: () => () => {} };

test("a field's texels hold its furrows' direction, contrast and spacing; outside it, none", () => {
  const furrows = new FieldFurrows(terrain, {
    fields: [{ outline: square(0, 0, 40), furrow: Math.PI / 2, spacing: 0.35, depth: 0.2 }],
    origin: [-20, -20],
    size: [80, 80],
    texel: 4,
  });
  assert.deepEqual(furrows.texels, [20, 20]);
  const inside = furrows.at(10, 10);
  assert.ok(inside, 'a texel inside the field');
  assert.ok(Math.abs(inside.direction[0]) < 0.01 && Math.abs(inside.direction[1] - 1) < 0.01, `${inside.direction}`);
  assert.ok(Math.abs(inside.depth - 0.2) < 0.003 && Math.abs(inside.spacing - 0.35) < 0.01);
  assert.equal(furrows.at(-10, 10), null, 'outside the field');
  assert.equal(furrows.at(1000, 0), null, 'outside the texture');
});

test('the scanline fill takes texels whose centres lie inside, a concave outline included, and a later field wins', () => {
  // An L: the square 0..8 by 0..8 less its corner 4..8 by 4..8, on 1 m texels.
  const ell = [
      [0, 0],
      [8, 0],
      [8, 4],
      [4, 4],
      [4, 8],
      [0, 8],
    ],
    px = rasterise([{ outline: ell, furrow: 0, depth: 0.5 }], [0, 0], [8, 8], [8, 8]),
    on = (i, j) => px[(j * 8 + i) * 4 + 2] > 0;
  let count = 0;
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) if (on(i, j)) count++;
  assert.equal(count, 48, 'three quarters of 64');
  assert.ok(on(1, 1) && on(6, 1) && on(1, 6) && !on(6, 6));
  const both = rasterise(
      [
        { outline: square(0, 0, 8), furrow: 0, depth: 0.5 },
        { outline: square(0, 0, 4), furrow: Math.PI / 2, depth: 0.5 },
      ],
      [0, 0],
      [8, 8],
      [8, 8],
    ),
    sin = (i, j) => both[(j * 8 + i) * 4 + 1] / 255;
  assert.ok(sin(1, 1) > 0.99 && Math.abs(sin(6, 6) - 0.5) < 0.01, 'the later field over the first');
  // A field of no contrast lays nothing.
  assert.ok(
    rasterise([{ outline: square(0, 0, 8), furrow: 0, depth: 0 }], [0, 0], [8, 8], [8, 8]).every((v) => v === 0),
  );
});

test('furrows it cannot lay are refused', () => {
  for (const fields of [
    [{ outline: [[0, 0]], furrow: 0 }],
    [{ outline: square(0, 0, 4), furrow: Number.NaN }],
    [{ outline: square(0, 0, 4), furrow: 0, spacing: 9 }],
    [{ outline: square(0, 0, 4), furrow: 0, depth: 2 }],
  ])
    assert.throws(() => new FieldFurrows(terrain, { fields }), RangeError);
  assert.throws(() => new FieldFurrows({}, { fields: [] }), TypeError);
  assert.throws(() => new FieldFurrows(terrain, { fields: [], texel: 0.1 }), RangeError);
});

test("furrows yield to the ground laid over them: a crater's blanket hides them by its depth", async () => {
  // A crater 20 m across in a ploughed field: its fresh soil cover (GroundChange's `soil`, a share that rises with the
  // blanket's depth from 2 to 40 cm on rough ground) hides the furrows under the deep blanket, thins them under a thin
  // one and leaves the field beyond as it was. The 1944 blanket at Fauld showed the plough's stripes through it.
  const { GroundChange } = await import('../dist/ground-change.js'),
    change = new GroundChange({
      grid: { size: [200, 200], resolution: 200 },
      events: [{ kind: 'crater', center: [0, 0], radius: 10, depth: 4, rim: 2, start: 0, duration: 1, roughness: 1 }],
    }),
    cover = (x, z) => change.sample(x, z, 10).soil,
    furrows = new FieldFurrows(terrain, {
      fields: [{ outline: square(-100, -100, 200), furrow: 0, spacing: 0.35, depth: 0.25 }],
      origin: [-100, -100],
      size: [200, 200],
      texel: 2,
    });
  furrows.setCover(cover);
  // On the deep blanket by the rim (1.2 radii out) the cover is whole and so the furrows are gone; far out, untouched.
  assert.equal(cover(13, 1), 1);
  assert.equal(furrows.at(13, 1), null);
  assert.ok(Math.abs(furrows.at(90, 90).depth - 0.25) < 0.003);
  // Where the blanket thins the furrows come back as its cover falls: contrast times 1 - cover, to the byte.
  let partial = 0;
  for (let x = 14; x < 60; x += 2) {
    const c = cover(x + 1, 1),
      f = furrows.at(x + 1, 1);
    if (c > 0.05 && c < 0.95) {
      partial++;
      assert.ok(f && Math.abs(f.depth - 0.25 * (1 - c)) < 1.5 / 255, `${x}: ${f?.depth} against ${0.25 * (1 - c)}`);
    }
  }
  assert.ok(partial > 0, 'a thin blanket somewhere along the line');
  furrows.setCover(null);
  assert.ok(Math.abs(furrows.at(13, 1).depth - 0.25) < 0.003, 'all shown again');
  assert.throws(() => furrows.setCover(5), RangeError);
  assert.throws(() => furrows.setCover(() => Number.NaN), RangeError);
});

test("furrows fade by a pixel's footprint across them on the ground, so a low view does not draw them into moiré", async () => {
  // fr066 (a camera 2 m up, 32.5 degrees over 720 px): the 0.35 m furrows running across the view 30 m off drew as
  // moiré arcs, faded only by distance (0.35 m over 30 m of a 0.8 mrad pixel is 14 pixels). Met at 4 degrees, a pixel's
  // footprint along the view is 14 times longer, the stripes under 1.5 pixels: they fade to the field's mean.
  const { furrowFade } = await import('../dist/furrows.js'),
    pixel = (2 * Math.tan((32.5 * Math.PI) / 360)) / 720,
    low = (4 * Math.PI) / 180;
  assert.equal(furrowFade(0.35, 30, pixel, low, Math.PI / 2), 0, 'across a low view: faded');
  assert.equal(furrowFade(0.35, 30, pixel, low, 0), 1, 'along it: each stripe 14 pixels wide, drawn');
  assert.equal(furrowFade(0.35, 30, pixel, Math.PI / 2, Math.PI / 2), 1, 'from straight above: drawn');
  // Only falls as the view lowers, the stripes turn across it, or the distance grows.
  for (let e = 0.05; e < 1.5; e += 0.05)
    assert.ok(furrowFade(0.35, 30, pixel, e, 1) <= furrowFade(0.35, 30, pixel, e + 0.05, 1) + 1e-12);
  for (let a = 0; a < 1.5; a += 0.05)
    assert.ok(furrowFade(0.35, 30, pixel, 0.2, a + 0.05) <= furrowFade(0.35, 30, pixel, 0.2, a) + 1e-12);
  for (let d = 5; d < 300; d += 5)
    assert.ok(furrowFade(0.35, d + 5, pixel, 0.3, 0.7) <= furrowFade(0.35, d, pixel, 0.3, 0.7));
});
