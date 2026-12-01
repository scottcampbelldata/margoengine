// Per-instance lightmaps (instanceAtlas in ./mesh): one atlas tile per instance, each copy baked where it stands.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeMeshLightmap, instanceAtlas } from '../dist/mesh.js';

// A 1 x 1 seat pan at y = 0.5, facing up, UV1 over the whole tile.
const seat = {
    positions: new Float32Array([-0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5]),
    uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
  translate = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1],
  // A shelf above the second seat (at x = 3) shades it from the overhead light.
  shelf = {
    positions: new Float32Array([2, 1.5, 1, 4, 1.5, 1, 4, 1.5, -1, 2, 1.5, -1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
  light = [{ type: 'directional', direction: [0, 1, 0], intensity: 2 }],
  /** Mean red irradiance of instance k's tile. */
  tileMean = (baked, atlas, k, tile) => {
    const [, , ou, ov] = atlas.rects.subarray(k * 4, k * 4 + 4),
      x0 = Math.round(ou * atlas.width),
      y0 = Math.round(ov * atlas.height);
    let sum = 0;
    for (let y = 0; y < tile; y++)
      for (let x = 0; x < tile; x++) sum += baked.irradiance[((y0 + y) * atlas.width + x0 + x) * 3];
    return sum / (tile * tile);
  };

test('two instances of one mesh, one under a shelf, bake different light in their own tiles', async () => {
  const atlas = instanceAtlas(seat, [...translate(0, 0, 0), ...translate(3, 0, 0)], { tileWidth: 8 }),
    baked = await bakeMeshLightmap(atlas.mesh, {
      width: atlas.width,
      height: atlas.height,
      radiometry: 'physical',
      lights: light,
      occluders: [shelf],
    });
  assert.equal(atlas.count, 2);
  assert.deepEqual([atlas.width, atlas.height], [24, 12]);
  assert.deepEqual(atlas.rects, Float32Array.from([8 / 24, 8 / 12, 2 / 24, 2 / 12, 8 / 24, 8 / 12, 14 / 24, 2 / 12]));
  assert.equal(baked.samples, 128);
  const lit = tileMean(baked, atlas, 0, 8),
    shaded = tileMean(baked, atlas, 1, 8);
  assert.ok(Math.abs(lit - 2) < 1e-5, `lit ${lit}`);
  assert.equal(shaded, 0);
});

test('each tile holds the light of that instance baked alone, under its own transform', async () => {
  // Rotated a quarter turn about y and lifted: the same light as the mesh moved by hand and baked on its own.
  const c = Math.cos(Math.PI / 2),
    s = Math.sin(Math.PI / 2),
    turn = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 1, 0.25, -1, 1],
    lights = [{ type: 'point', position: [1.2, 2, -0.6], intensity: 5 }],
    atlas = instanceAtlas(seat, [...translate(-6, 0, 0), ...turn], { tileWidth: 16, padding: 2 }),
    together = await bakeMeshLightmap(atlas.mesh, {
      width: atlas.width,
      height: atlas.height,
      radiometry: 'physical',
      lights,
      dilate: 0,
    }),
    moved = new Float32Array(12);
  for (let v = 0; v < 4; v++)
    for (let r = 0; r < 3; r++)
      moved[v * 3 + r] =
        turn[r] * seat.positions[v * 3] +
        turn[4 + r] * seat.positions[v * 3 + 1] +
        turn[8 + r] * seat.positions[v * 3 + 2] +
        turn[12 + r];
  const alone = await bakeMeshLightmap(
      { ...seat, positions: moved },
      { width: 16, radiometry: 'physical', lights, dilate: 0 },
    ),
    [, , ou, ov] = atlas.rects.subarray(4, 8),
    x0 = Math.round(ou * atlas.width),
    y0 = Math.round(ov * atlas.height);
  let worst = 0;
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++)
      worst = Math.max(
        worst,
        Math.abs(together.irradiance[((y0 + y) * atlas.width + x0 + x) * 3] - alone.irradiance[(y * 16 + x) * 3]),
      );
  assert.ok(worst < 1e-5, `worst ${worst}`);
});

test('a mirroring matrix keeps the lit side lit; normals follow the cofactor matrix', async () => {
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1],
    normals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    atlas = instanceAtlas({ ...seat, normals }, [...translate(0, 0, 0), ...mirror], { tileWidth: 4 }),
    baked = await bakeMeshLightmap(atlas.mesh, {
      width: atlas.width,
      height: atlas.height,
      radiometry: 'physical',
      lights: light,
    });
  assert.deepEqual(
    [...atlas.mesh.normals.subarray(12, 15)].map((v) => v + 0),
    [0, 1, 0],
  );
  assert.ok(Math.abs(tileMean(baked, atlas, 1, 4) - 2) < 1e-5);
});

test('instanceAtlas checks its input', () => {
  assert.throws(() => instanceAtlas(seat, []), /16 floats per instance/);
  assert.throws(() => instanceAtlas(seat, new Float32Array(15)), /16 floats per instance/);
  assert.throws(() => instanceAtlas(seat, new Float32Array(16)), /singular/);
  assert.throws(() => instanceAtlas(seat, translate(0, NaN, 0)), /finite/);
  assert.throws(() => instanceAtlas(seat, translate(0, 0, 0), { tileWidth: 0 }), RangeError);
  assert.throws(
    () =>
      instanceAtlas(
        seat,
        new Float32Array(16 * 400).map((_, i) => (i % 5 === 0 ? 1 : 0)),
        { tileWidth: 128 },
      ),
    /over 2,048/,
  );
  assert.throws(() => instanceAtlas({ ...seat, uv1: new Float32Array(6) }, translate(0, 0, 0)), /uv1/);
});
