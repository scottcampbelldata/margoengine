// The contact terrain fails closed (KB review of 9e2da90c8f): checks meet the triangles the clipmap draws, not the
// bilinear heightmap; a tile that is not resident has no height; a hole is the mask cell and threshold the fragment test
// reads; holes between a segment's ends count; a surface without a hole test is refused unless it says it has none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainStream, clipmapHeightAt } from '../dist/stream.js';
import { HOLE_CUT } from '../dist/holes.js';
import { bindTerrainContacts } from '../dist/contact.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';

test('the drawn height is the clipmap triangle over the point, not the bilinear heightmap', () => {
  const clipmap = { plan: [0, 0], cell: 1, resolution: 8 };
  // Corners of cell (0, 0): only (1, 1) is raised. Bilinear reads 0.25 at the centre; the cubic ties both diagonals,
  // so the shader keeps b-c (height 0) and the fan's d-b-e triangle is the plane y = x + z - 1.
  const height = (x, z) => x * z,
    cubic = (x, z) => x * z;
  assert.equal(clipmapHeightAt(0.5, 0.5, clipmap, height, cubic), 0);
  assert.ok(Math.abs(clipmapHeightAt(0.75, 0.5, clipmap, height, cubic) - 0.25) < 1e-12);
  assert.equal(clipmapHeightAt(9, 0, clipmap, height, cubic), undefined, 'no ring draws ground there');
  assert.equal(
    clipmapHeightAt(0.5, 0.5, clipmap, (x, z) => (x === 1 && z === 1 ? undefined : x * z), cubic),
    undefined,
  );
  // Any triangulation of a plane is the plane: every ring, morph band and inner shift included.
  const plane = (x, z) => 0.3 * x - 0.2 * z + 4,
    two = { plan: [1, -1, 0, -2], cell: 1, resolution: 8 };
  for (const [x, z] of [
    [0.3, 0.1],
    [3.9, -4.6],
    [6.5, 2.2],
    [-6.9, 5.3],
    [4.4, -1],
  ])
    assert.ok(Math.abs(clipmapHeightAt(x, z, two, plane, plane) - plane(x, z)) < 1e-9, `${x}, ${z}`);
});

function rig() {
  const gpu = mockGPU(),
    engine = { camera: { position: [0, 0, 0] }, gpu: gpu.device },
    layers = Array.from({ length: 4 }, () => ({ height: [-1, 1], slope: [0, 1], scale: 1 })),
    stream = new TerrainStream(engine, {
      layers,
      tileSize: 64,
      tileTexels: 16,
      window: 4,
      holes: true,
      heightScale: 1,
      load: async () => ({ heights: new Float32Array(256).fill(7) }),
      colors: (device) => device.createTexture({ size: [4, 4, 4], format: 'rgba8unorm', usage: 6 }),
    });
  stream.setup(engine);
  stream.terrain.options.textures(gpu.device);
  return { engine, stream };
}

test('a stream has no height over a tile that is not resident, and none drawn before a frame', async () => {
  const { stream } = rig(),
    [ox, oz] = stream.origin;
  assert.equal(stream.heightAt(ox + 10, oz + 10), undefined, 'no tile has loaded yet');
  await stream.settle();
  stream.onPreUpdate(1 / 24);
  assert.equal(stream.heightAt(ox + 10, oz + 10), 7);
  // Bilinear between texels (4 m apart): texel (1, 1) raised to 11.
  const n = stream.columns;
  stream.heights[n + 1] = 11;
  assert.equal(stream.heightAt(ox + 4, oz + 4), 11);
  assert.equal(stream.heightAt(ox + 6, oz + 4), 9);
  assert.equal(stream.heightAt(ox + 6, oz + 6), 8);
  assert.equal(stream.heightAt(ox - 0.1, oz), undefined, 'nothing is drawn outside the window');
  assert.equal(stream.drawnHeightAt(ox + 10, oz + 10), undefined, 'no clipmap prepared yet');
  // As prepare leaves it: ring 0 around the camera.
  stream.terrain.plan = Float64Array.of(ox + 32, oz + 32);
  assert.equal(stream.drawnHeightAt(ox + 30.3, oz + 31.6), 7);
});

test('a stream hole is the fragment test cell and threshold', async () => {
  const { stream } = rig(),
    [ox, oz] = stream.origin,
    n = stream.columns;
  await stream.settle();
  stream.onPreUpdate(1 / 24);
  // 2.8 m in: the shader's cell is floor(2.8 / 252 * 64) = 0; the nearest texel would be 1.
  stream.holes[0] = 0;
  assert.equal(stream.drawnHoleAt(ox + 2.8, oz + 0.1), true);
  stream.holes[0] = 255;
  stream.holes[4] = 0;
  assert.equal(stream.drawnHoleAt(ox + 2.8, oz + 0.1), false);
  // A byte the shader cuts (100 / 255 < 0.5) is a hole; one it keeps is not.
  assert.equal(HOLE_CUT, 0.5);
  stream.holes[(5 * n + 5) * 4] = 100;
  assert.equal(stream.drawnHoleAt(ox + (5.5 * 252) / 64, oz + (5.5 * 252) / 64), true);
  stream.holes[(5 * n + 5) * 4] = 128;
  assert.equal(stream.drawnHoleAt(ox + (5.5 * 252) / 64, oz + (5.5 * 252) / 64), false);
});

test('the contact witness refuses holes at the crossing and probes, and surfaces without a hole test', () => {
  const flat = { drawnHeightAt: () => 0 };
  assert.throws(() => bindTerrainContacts({}, flat), /drawnHoleAt/);
  // A slanted segment from 2 mm above to 3 mm below: its ends are 3.75 mm apart in x, the crossing between them.
  const s = Math.SQRT1_2,
    origin = [-s * 0.002, s * 0.002, 0],
    dir = [s, -s, 0],
    distance = 0.005;
  const witness = (drawnHoleAt, options) => {
    using contacts = bindTerrainContacts(
      {},
      { drawnHeightAt: () => 0, ...(drawnHoleAt ? { drawnHoleAt } : {}) },
      options,
    );
    return contacts.witness(origin, dir, distance);
  };
  assert.equal(witness(undefined, { holes: false }), true);
  assert.equal(
    witness(() => false),
    true,
  );
  assert.equal(
    witness((x) => Math.abs(x) < 1e-4),
    false,
    'a hole at the crossing only',
  );
  assert.equal(
    witness((x) => x > 0.04),
    false,
    'a hole under a normal probe only',
  );
  assert.equal(
    witness(() => undefined),
    false,
    'an unknown answer is a hole',
  );
});

test('a far ring has no height where it would read a tile that is not resident', async () => {
  const { terrainFar } = await import('../dist/far.js');
  const gpu = mockGPU(),
    engine = { camera: { position: [0, 0, 0] }, gpu: gpu.device },
    layers = Array.from({ length: 4 }, () => ({ height: [-1, 1], slope: [0, 1], scale: 1 })),
    far = terrainFar({ scale: 4, load: async () => ({ heights: new Float32Array(256).fill(3) }) }),
    stream = new TerrainStream(engine, {
      layers,
      tileSize: 64,
      tileTexels: 16,
      window: 4,
      heightScale: 1,
      far,
      load: async () => ({ heights: new Float32Array(256).fill(7) }),
      colors: (device) => device.createTexture({ size: [4, 4, 4], format: 'rgba8unorm', usage: 6 }),
    });
  stream.setup(engine);
  stream.terrain.options.textures(gpu.device);
  stream.onPreUpdate(1 / 24);
  assert.equal(far.heightAt(1, 1), undefined, 'near tiles not loaded');
  assert.equal(far.heightAt(far.reach - 1, 0), undefined, 'far tiles not loaded');
  await stream.settle();
  stream.onPreUpdate(1 / 24);
  assert.equal(far.heightAt(1, 1), 7);
  assert.equal(far.heightAt(far.reach - 1, 0), 3);
});

test('a held heightmap draws the clipmap triangle over its bilinear vertices, shifted, off the map nothing', async () => {
  const { heightmapDrawnHeightAt } = await import('../dist/contact.js');
  // 5 by 3 heights over 8 by 4 m from (-4, -2): 2 m texels both ways. A plane through it is drawn exactly.
  const plane = (x, z) => 0.25 * x - 0.5 * z + 3,
    heights = new Float32Array(15);
  for (let j = 0; j < 3; j++) for (let i = 0; i < 5; i++) heights[j * 5 + i] = plane(-4 + 2 * i, -2 + 2 * j);
  const map = { heights, columns: 5, rows: 3, origin: [-4, -2], size: [8, 4] },
    terrain = { clipmap: { plan: [0, 0], cell: 1, resolution: 8 }, shift: [0, 0, 0] };
  for (const [x, z] of [
    [0.3, 0.1],
    [-3.5, 1.7],
    [2.2, -1.9],
  ])
    assert.ok(Math.abs(heightmapDrawnHeightAt(x, z, terrain, map) - plane(x, z)) < 1e-5, `${x}, ${z}`);
  assert.equal(heightmapDrawnHeightAt(4.5, 0, terrain, map), undefined, 'past the map nothing is drawn');
  assert.equal(heightmapDrawnHeightAt(0, 0, { shift: [0, 0, 0] }, map), undefined, 'no frame yet');
  // A floating origin: scene = world - shift, heights too.
  const shifted = { clipmap: { plan: [-1, -1], cell: 1, resolution: 8 }, shift: [1, 10, 1] };
  assert.ok(Math.abs(heightmapDrawnHeightAt(-0.7, -0.4, shifted, map) - (plane(0.3, 0.6) - 10)) < 1e-5);
  // Non-square: a bump at one vertex is met where the triangle stands, and the wider row stride is honoured.
  heights.fill(0);
  heights[1 * 5 + 2] = 2; // world (0, 0)
  assert.ok(Math.abs(heightmapDrawnHeightAt(0, 0, terrain, map) - 2) < 1e-6);
  assert.ok(Math.abs(heightmapDrawnHeightAt(0, 1, terrain, map) - 1) < 1e-6, 'halfway to the next row, 2 m on');
});
