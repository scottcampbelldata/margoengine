import test from 'node:test';
import assert from 'node:assert/strict';
import { GROUND_ALBEDO, alpineGroundWeights, footingClearance, matchAlbedo } from '../dist/height-grid.js';

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

test('matchAlbedo brings a photograph mean to a measured albedo and keeps its pattern and alpha', () => {
  // A bright grey scan (the exposure of a CC0 photo) with a light and a dark texel.
  const scan = new Uint8Array([230, 220, 210, 255, 150, 140, 130, 128]);
  const out = matchAlbedo(scan, GROUND_ALBEDO.granite);
  for (let c = 0; c < 3; c++) {
    const mean = (toLinear(out[c] / 255) + toLinear(out[4 + c] / 255)) / 2;
    assert.ok(Math.abs(mean - GROUND_ALBEDO.granite[c]) < 0.004, `channel ${c}: ${mean}`);
  }
  assert.ok(out[0] > out[4], 'the light texel stays lighter');
  assert.deepEqual([out[3], out[7]], [255, 128]);
  assert.throws(() => matchAlbedo(new Uint8Array(3), GROUND_ALBEDO.snow), RangeError);
  assert.throws(() => matchAlbedo(scan, [1.2, 0, 0]), RangeError);
});

const grid = (n, f) => Float32Array.from({ length: n * n }, (_, k) => f(k % n, Math.floor(k / n)));
const layer = (planes, k, l) => planes[l >> 2][k * 4 + (l & 3)];

test('alpineGroundWeights: meadow and scree low, rock on the steep, snow high, needles under the forest', () => {
  const n = 16;
  const at = (heights, opts = {}) => alpineGroundWeights({ width: n, height: n, heights, spacing: 1, ...opts });
  const sum = (planes, k) => [0, 1, 2, 3, 4].reduce((s, l) => s + layer(planes, k, l), 0);
  const low = at(grid(n, () => 1200)), k = 8 * n + 8;
  assert.equal(sum(low, k), 255);
  assert.ok(layer(low, k, 0) > 200 && layer(low, k, 1) > 20, 'meadow with some scree');
  assert.equal(layer(at(grid(n, () => 3100)), k, 3), 255, 'snow above the snowline');
  assert.equal(layer(at(grid(n, (i) => 1200 + i * 3)), k, 2), 255, 'bare rock on a 72 degree face');
  const forest = at(grid(n, () => 1200), { forest: new Float32Array(n * n).fill(1) });
  assert.equal(layer(forest, k, 4), 255, 'needle litter under a closed canopy');
  // The same 2,850 m on a 20 degree slope: a north face (falling toward -z) holds more snow than a south one.
  const slope = Math.tan((20 * Math.PI) / 180);
  const north = at(grid(n, (i, j) => 2850 + (j - 8) * slope)), south = at(grid(n, (i, j) => 2850 - (j - 8) * slope));
  assert.ok(layer(north, k, 3) > layer(south, k, 3) + 40, `${layer(north, k, 3)} vs ${layer(south, k, 3)}`);
  assert.throws(() => at(grid(n, () => 0), { snowline: [3000, 2000] }), RangeError);
  assert.throws(() => at(new Float32Array(5)), RangeError);
});

test('footingClearance finds a pier standing clear of a gorge side (KB-VALLEY-PIERFOOT1)', () => {
  // A 4 m square pier whose flat base sits at the ground height of its uphill side, on a 30 degree slope along x.
  const slope = Math.tan(Math.PI / 6), ground = (x) => 100 - x * slope;
  const pier = (base) => [0, base, 0, 4, base, 0, 4, base, 4, 0, base, 4, 0, base + 20, 0, 4, base + 20, 4];
  const faces = [0, 1, 2, 0, 2, 3, 0, 3, 4, 1, 2, 5];
  const [floating] = footingClearance(pier(100), faces, ground);
  assert.ok(Math.abs(floating.clearance - 4 * slope) < 1e-9, `${floating.clearance}`);
  assert.equal(floating.x, 4);
  // Carried below the lowest ground under it, it is sunk everywhere.
  assert.ok(footingClearance(pier(100 - 4 * slope - 0.3), faces, ground)[0].clearance < -0.29);
  // Read as a coarse clipmap ring draws convex ground (linear between heights 8 m apart), a footing set on the
  // true ground of a crest stands clear: what the stream's 1 m cells and 64-cell rings did to Last Train's piers.
  const crest = (x, z) => 100 - 0.05 * (x - 4) ** 2 - 0.05 * (z - 4) ** 2;
  const onCrest = [3, 100, 3, 5, 100, 3, 5, 100, 5, 3, 100, 5];
  const fine = footingClearance(onCrest, [0, 1, 2, 0, 2, 3], crest, { cell: 0.5 })[0].clearance;
  const coarse = footingClearance(onCrest, [0, 1, 2, 0, 2, 3], crest, { cell: 8 })[0].clearance;
  assert.ok(fine < 0.15 && coarse > 1, `fine ${fine}, coarse ${coarse}`);
  assert.throws(() => footingClearance([0, 1], undefined, ground), RangeError);
});
