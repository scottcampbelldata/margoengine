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
  const low = at(grid(n, () => 1200)),
    k = 8 * n + 8;
  assert.equal(sum(low, k), 255);
  assert.ok(layer(low, k, 0) > 200 && layer(low, k, 1) > 20, 'meadow with some scree');
  assert.ok(
    layer(at(grid(n, () => 3100)), k, 3) > 220,
    'snow above the snowline (with its share of scree showing through)',
  );
  assert.equal(layer(at(grid(n, (i) => 1200 + i * 3)), k, 2), 255, 'bare rock on a 72 degree face');
  const forest = at(
    grid(n, () => 1200),
    { forest: new Float32Array(n * n).fill(1) },
  );
  assert.ok(layer(forest, k, 4) > 220 && layer(forest, k, 0) === 0, 'needle litter under a closed canopy, no meadow');
  // The same 2,850 m on a 20 degree slope: a north face (falling toward -z) holds more snow than a south one.
  const slope = Math.tan((20 * Math.PI) / 180);
  const north = at(grid(n, (i, j) => 2850 + (j - 8) * slope)),
    south = at(grid(n, (i, j) => 2850 - (j - 8) * slope));
  assert.ok(layer(north, k, 3) > layer(south, k, 3) + 40, `${layer(north, k, 3)} vs ${layer(south, k, 3)}`);
  assert.throws(
    () =>
      at(
        grid(n, () => 0),
        { snowline: [3000, 2000] },
      ),
    RangeError,
  );
  assert.throws(() => at(new Float32Array(5)), RangeError);
});

test('footingClearance finds a pier standing clear of a gorge side (KB-VALLEY-PIERFOOT1)', () => {
  // A 4 m square pier whose flat base sits at the ground height of its uphill side, on a 30 degree slope along x.
  const slope = Math.tan(Math.PI / 6),
    ground = (x) => 100 - x * slope;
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

test('nestedHeightField reads the finest survey that covers a point, as the ground a structure was placed on', async () => {
  const { gridHeightField, nestedHeightField } = await import('../dist/height-grid.js');
  const fine = gridHeightField({
    width: 3,
    height: 3,
    heights: [5, 5, 5, 5, 6, 5, 5, 5, 5],
    size: [2, 2],
    origin: [0, 0],
  });
  const coarse = gridHeightField({ width: 2, height: 2, heights: [0, 0, 0, 0], size: [100, 100], origin: [-50, -50] });
  const ground = nestedHeightField([fine, coarse]);
  assert.equal(ground(1, 1), 6);
  assert.equal(ground(20, 20), 0);
  assert.equal(ground(500, 500), 0, 'outside every box: the last (coarsest) survey');
  assert.throws(() => nestedHeightField([]), RangeError);
  assert.throws(() => nestedHeightField([() => 0]), RangeError);
});

test('groundImage reads an image laid over the ground, bilinear, false outside', async () => {
  const { groundImage } = await import('../dist/height-grid.js');
  const read = groundImage({
    width: 2,
    height: 2,
    data: [0, 0, 0, 255, 200, 100, 0, 255, 0, 0, 0, 255, 200, 100, 0, 255],
    origin: [10, 20],
    spacing: 2,
  });
  const out = [0, 0, 0, 0];
  assert.equal(read(11, 21, out), true);
  assert.deepEqual(out, [100, 50, 0, 255]);
  assert.equal(read(9.9, 21, out), false);
  assert.equal(read(12.1, 21, out), false);
  assert.throws(() => groundImage({ width: 2, height: 2, data: [0], origin: [0, 0], spacing: 1 }), RangeError);
});

test('layerTextures draws every layer with a full mip chain', async () => {
  const { layerTextures } = await import('../dist/height-grid.js');
  const { mockGPU } = await import('../../../examples/package-benchmarks/proofs/gpu-recorder.js');
  const drawn = [];
  globalThis.OffscreenCanvas ??= class {
    constructor(w, h) {
      (this.width = w), (this.height = h);
    }
    getContext() {
      return { drawImage: (source, x, y, w, h) => drawn.push([source.id, w, h]) };
    }
  };
  const gpu = mockGPU(),
    copies = [];
  gpu.device.queue.copyExternalImageToTexture = (source, target, size) =>
    copies.push([target.mipLevel, target.origin[2], size[0]]);
  const texture = layerTextures(
    gpu.device,
    [
      { id: 'a', width: 64, height: 64 },
      { id: 'b', width: 64, height: 64 },
    ],
    { size: 16 },
  );
  assert.equal(texture.mipLevelCount, 5);
  assert.equal(texture.format, 'rgba8unorm-srgb');
  assert.deepEqual(
    copies.filter(([, layer]) => layer === 1).map(([level, , side]) => [level, side]),
    [
      [0, 16],
      [1, 8],
      [2, 4],
      [3, 2],
      [4, 1],
    ],
  );
  assert.throws(() => layerTextures(gpu.device, [], {}), RangeError);
  assert.throws(() => layerTextures(gpu.device, [{ width: 1, height: 1 }], { size: 12 }), RangeError);
});

test('TerrainHoles.rgba is a stream tile hole mask: R the mask, the rest 255', async () => {
  const { TerrainHoles } = await import('../dist/holes.js');
  const holes = new TerrainHoles({ origin: [0, 0], size: [4, 4] }, 4).polygon([
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ]);
  const rgba = holes.rgba();
  assert.equal(rgba.length, 64);
  assert.deepEqual([...rgba.subarray(0, 4)], [0, 255, 255, 255]);
  assert.deepEqual([...rgba.subarray(12, 16)], [255, 255, 255, 255]);
});

test('alpineGroundWeights never wraps a rounding overflow into a full snow weight (KB-TERRAIN-WEIGHTWRAP1)', async () => {
  const { alpineGroundWeights } = await import('../dist/height-grid.js');
  // Ground far below the snowline on every slope from flat to sheer: rounding meadow, scree and rock separately can
  // reach 256, and 255 less that written into the snow byte wrapped to 255, a white speck in the grass.
  const n = 256,
    heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) heights[j * n + i] = 500 + (i * i * 0.01 + j * 0.37) * (1 + (j % 7) * 0.31);
  const [a, b] = alpineGroundWeights({ width: n, height: n, heights, spacing: 1 });
  let snow = 0,
    bad = 0;
  for (let k = 0; k < n * n; k++) {
    snow = Math.max(snow, a[k * 4 + 3]);
    if (a[k * 4] + a[k * 4 + 1] + a[k * 4 + 2] + a[k * 4 + 3] + b[k * 4] !== 255) bad++;
  }
  assert.ok(snow <= 1, `no snow 2 km below the snowline beyond a rounding byte (${snow})`);
  assert.equal(bad, 0, 'every texel sums to 255');
});
