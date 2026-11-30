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
