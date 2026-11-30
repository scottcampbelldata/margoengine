import test from 'node:test';
import assert from 'node:assert/strict';
import { gridLayerWeights } from '@margoengine/terrain/height-grid';

// KB-FILMS-SOLARSTILLS1: the Solar Field gave its terrain one weight texel (one layer everywhere) because painted
// weights, which tint and patches need, had no source but painting. gridLayerWeights bakes them from the survey grid
// by the layers' own height and slope rules.
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const flatAndRock = [
  { height: [-1e6, 1e6], slope: [0, 0.2] },
  { height: [-1e6, 1e6], slope: [0.2, 1] },
];

test('flat ground takes the flat layer, a steep ramp the rock layer, and every texel sums to 255', () => {
  const width = 32,
    height = 32,
    heights = new Float32Array(width * height).map((_, k) => (k % width > 15 ? ((k % width) - 15) * 2 : 0)),
    [w] = gridLayerWeights({ width, height, heights, size: [31, 31], layers: flatAndRock });
  assert.equal(w.length, width * height * 4);
  const at = (i, j, c) => w[(j * width + i) * 4 + c];
  assert.equal(at(4, 10, 0), 255);
  assert.equal(at(4, 10, 1), 0);
  assert.equal(at(25, 10, 1), 255);
  for (let k = 0; k < width * height; k++) assert.equal(w[k * 4] + w[k * 4 + 1] + w[k * 4 + 2] + w[k * 4 + 3], 255);
});

test("weights follow the terrain shader's height and slope rule", () => {
  // A 3 x 3 grid at 1 m spacing rising 0.6 m per metre along x: slope 1 - 1 / sqrt(1.36) at every texel.
  const heights = [0, 0.6, 1.2, 0, 0.6, 1.2, 0, 0.6, 1.2],
    layers = [
      { height: [-10, 0.7], slope: [0, 0.18] },
      { height: [0.5, 10], slope: [0.1, 1] },
    ],
    [w] = gridLayerWeights({ width: 3, height: 3, heights, size: [2, 2], layers }),
    s = 1 - 1 / Math.sqrt(1.36);
  let blended = 0;
  for (let k = 0; k < 9; k++) {
    const y = heights[k],
      raw = layers.map((r) => {
        const b = Math.max(0.01, (r.height[1] - r.height[0]) * 0.05);
        return (
          smooth(r.height[0] - b, r.height[0] + b, y) *
          (1 - smooth(r.height[1] - b, r.height[1] + b, y)) *
          smooth(r.slope[0] - 0.05, r.slope[0] + 0.05, s) *
          (1 - smooth(r.slope[1] - 0.05, r.slope[1] + 0.05, s))
        );
      }),
      total = raw[0] + raw[1];
    if (total <= 1e-5) assert.deepEqual([...w.subarray(k * 4, k * 4 + 4)], [255, 0, 0, 0], `texel ${k} falls back`);
    else
      for (let l = 0; l < 2; l++)
        assert.ok(Math.abs(w[k * 4 + l] - (raw[l] * 255) / total) <= 1, `texel ${k} layer ${l}: ${w[k * 4 + l]}`);
    if (w[k * 4] > 0 && w[k * 4 + 1] > 0) blended++;
  }
  assert.ok(blended > 0, 'the rules overlap somewhere on this grid');
});

test('more than 8 layers fill more arrays, and bad input throws', () => {
  const heights = new Float32Array(4),
    nine = Array.from({ length: 9 }, () => ({ height: [-1, 1], slope: [0, 1] })),
    out = gridLayerWeights({ width: 2, height: 2, heights, size: [1, 1], layers: nine });
  assert.equal(out.length, 3);
  assert.equal(out[2][0], 28); // 255 / 9 = 28.3: the 3 left over go to layers 0 to 2
  assert.equal(out[0][0], 29);
  const base = { width: 2, height: 2, heights, size: [1, 1], layers: flatAndRock };
  assert.equal(gridLayerWeights(base).length, 2);
  assert.throws(() => gridLayerWeights({ ...base, heights: new Float32Array(3) }), RangeError);
  assert.throws(() => gridLayerWeights({ ...base, heights: [0, 0, NaN, 0] }), RangeError);
  assert.throws(() => gridLayerWeights({ ...base, size: [0, 1] }), RangeError);
  assert.throws(() => gridLayerWeights({ ...base, layers: [] }), RangeError);
  assert.throws(() => gridLayerWeights({ ...base, layers: [{ height: [1, 0], slope: [0, 1] }] }), RangeError);
});
