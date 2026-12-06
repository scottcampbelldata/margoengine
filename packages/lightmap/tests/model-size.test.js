// lightmapSize and bakeOccluders (./mesh): the texel density of a model's bake and the scene round each target, on
// plain synthetic models (no film). Moved from Last Train's bake (2026-12-02, engine first): any scene sizes its
// lightmaps from the asset's margo:lightmapSize hint, else its area, and gathers near occluders the same way.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeOccluders, lightmapSize } from '../dist/mesh.js';

/** A record as modelLightmapMeshes gives one: a w x d floor quad at (x, z), optionally instanced. */
const quad = (node, x, z, w, d, instances) => ({
  node,
  name: `n${node}`,
  primitives: [node],
  mesh: {
    positions: new Float32Array([x, 0, z, x + w, 0, z, x + w, 0, z + d, x, 0, z + d]),
    uv1: new Float32Array(8),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
  ...(instances ? { instances } : {}),
});
const model = (extras = {}) => ({
  asset: { doc: { nodes: [{ name: 'n0', extras }, { name: 'n1' }, { name: 'n2' }] } },
  primitives: [],
});

test('lightmapSize takes the asset hint, else the area at the texel density, a power of two within its bounds', () => {
  // 100 m^2 at 2 texels a metre: 10 m x 2 = 20 -> 32, held to the 128 floor.
  assert.equal(lightmapSize(model(), quad(0, 0, 0, 10, 10)), 128);
  // 400 m x 400 m at 2 texels a metre, scale 2: 1600 -> 2048.
  assert.equal(lightmapSize(model(), quad(0, 0, 0, 400, 400), { scale: 2 }), 2048);
  // 60 m x 60 m at 4 texels a metre: 240 -> 256.
  assert.equal(lightmapSize(model(), quad(0, 0, 0, 60, 60), { texelsPerMetre: 4 }), 256);
  // The modeller's size wins, times the scale, capped.
  assert.equal(lightmapSize(model({ 'margo:lightmapSize': 512 }), quad(0, 0, 0, 10, 10), { scale: 2 }), 1024);
  assert.equal(lightmapSize(model({ 'margo:lightmapSize': 4096 }), quad(0, 0, 0, 10, 10)), 2048);
  assert.throws(() => lightmapSize(model(), quad(0, 0, 0, 1, 1), { scale: 0 }), /scale must be above 0/);
  assert.throws(() => lightmapSize(model(), quad(0, 0, 0, 1, 1), { min: 512, max: 256 }), /min \(512\)/);
});

test('bakeOccluders keeps near meshes, expands instanced copies where they stand, and leaves out far ones', () => {
  const target = quad(0, 0, 0, 10, 10);
  const near = quad(1, 20, 0, 5, 5);
  const far = quad(2, 5000, 5000, 5, 5);
  // Two copies of a 1 m quad: one 3 m east of the target, one 2 km off; a copy within reach brings the record in.
  const benches = quad(
    3,
    0,
    0,
    1,
    1,
    new Float32Array([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2000, 0, 0, 1,
    ]),
  );
  const { occluders, centre, half } = bakeOccluders([target, near, far, benches], target, { near: 300, margin: 60 });
  assert.deepEqual(centre, [5, 5]);
  assert.equal(half, 65);
  assert.equal(occluders.length, 2);
  assert.deepEqual(Array.from(occluders[0].positions), Array.from(near.mesh.positions));
  assert.deepEqual(occluders[0].albedo, [0.45, 0.42, 0.38]);
  const copies = occluders[1];
  assert.equal(copies.positions.length, 24);
  assert.deepEqual(Array.from(copies.positions.slice(0, 3)), [3, 0, 0]);
  assert.deepEqual(Array.from(copies.positions.slice(12, 15)), [2000, 0, 0]);
  assert.deepEqual(Array.from(copies.indices.slice(6)), [4, 5, 6, 4, 6, 7]);
  assert.deepEqual(copies.albedo, [0.4, 0.36, 0.32]);
  // Everything, however far.
  assert.equal(bakeOccluders([target, near, far], target, { near: Infinity }).occluders.length, 2);
});
