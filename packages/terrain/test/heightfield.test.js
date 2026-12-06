import test from 'node:test';
import assert from 'node:assert/strict';
import { heightfield, heightfieldDrawnHeight, heightfieldGeometry, TerrainHeightmap } from '../dist/index.js';

test('heightfield normals and world coordinates follow the supplied height sampler', () => {
  const data = heightfieldGeometry((x, z) => x + 2 * z, { size: [4, 6], origin: [10, 20], resolution: 2 });
  for (let i = 0; i < data.positions.length; i += 3) {
    const [x, y, z] = data.positions.subarray(i, i + 3);
    assert.equal(y, x + 2 * z);
    assert.ok(x >= 10 && x <= 14 && z >= 20 && z <= 26);
    const normal = data.normals.subarray(i, i + 3),
      length = Math.sqrt(6);
    assert.ok(Math.abs(normal[0] + 1 / length) < 1e-6);
    assert.ok(Math.abs(normal[1] - 1 / length) < 1e-6);
    assert.ok(Math.abs(normal[2] + 2 / length) < 1e-6);
  }
  assert.throws(() => heightfieldGeometry(() => NaN, { size: [4, 6] }), /finite/);
  assert.throws(() => new TerrainHeightmap(() => 0, { size: [0, 6] }), /heightfield/);
});

test('height texture samples cell centers, restores and releases owned resources', () => {
  globalThis.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };
  const textures = [],
    writes = [],
    engine = {
      gpu: {
        limits: { maxTextureDimension2D: 256 },
        createTexture(descriptor) {
          const t = {
            ...descriptor,
            destroyed: false,
            destroy() {
              this.destroyed = true;
            },
          };
          textures.push(t);
          return t;
        },
        queue: {
          writeTexture(_target, data) {
            writes.push(new Float32Array(data));
          },
        },
      },
      sceneOf: () => undefined,
    };
  const options = { size: [4, 4], origin: [10, 20], resolution: 2 },
    map = new TerrainHeightmap((x, z) => x + z, options);
  options.origin[0] = 100;
  map.setup(engine);
  assert.deepEqual(Array.from(writes[0]), [32, 34, 34, 36]);
  const original = map.texture;
  map.onDeviceRestored(engine);
  assert.ok(original.destroyed);
  assert.notEqual(map.texture, original);
  assert.deepEqual(writes[0], writes[1]);
  map.dispose();
  map.dispose();
  assert.ok(textures.every((t) => t.destroyed));
  assert.equal(map.texture, undefined);
  assert.throws(() => map.setup(engine), /WebGPU/);
  const huge = new TerrainHeightmap(() => 0, { size: [4, 4], resolution: 512 });
  assert.throws(() => huge.setup(engine), /GPU/);
  assert.equal(textures.length, 2);
  const bad = new TerrainHeightmap(() => NaN, { size: [4, 4], resolution: 2 });
  assert.throws(() => bad.setup(engine), /finite/);
  assert.equal(textures.length, 2);
});

test('heightfield gives the same grid as a core Geometry for setGeometry (GAP-FILM-LOOK)', () => {
  const height = (x, z) => x + 2 * z,
    options = { size: [4, 6], origin: [10, 20], resolution: 2 },
    data = heightfieldGeometry(height, options),
    geometry = heightfield(height, options);
  assert.equal(geometry.vertices.length, (data.positions.length / 3) * 6);
  for (let i = 0; i < data.positions.length / 3; i++)
    for (let a = 0; a < 3; a++) {
      assert.equal(geometry.vertices[i * 6 + a], Math.fround(data.positions[i * 3 + a]));
      assert.equal(geometry.vertices[i * 6 + 3 + a], Math.fround(data.normals[i * 3 + a]));
    }
  assert.deepEqual(Array.from(geometry.indices), Array.from(data.indices));
});

test('heightfieldDrawnHeight is the height of the triangle heightfieldGeometry draws, not the sampler between points', () => {
  const height = (x, z) => 0.6 * Math.sin(x / 3) * Math.cos(z / 4) + 0.01 * x * z;
  const options = { size: [20, 16], origin: [-7, -5], resolution: 9 };
  const { positions: P, indices: I } = heightfieldGeometry(height, options);
  const at = heightfieldDrawnHeight(height, options);
  // Brute force: the drawn triangle under (x, z), by barycentric coordinates in xz.
  const drawn = (x, z) => {
    for (let f = 0; f < I.length; f += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [P[3 * I[f + k]], P[3 * I[f + k] + 1], P[3 * I[f + k] + 2]]);
      const det = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
      const s = ((x - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (z - a[2])) / det,
        t = ((b[0] - a[0]) * (z - a[2]) - (x - a[0]) * (b[2] - a[2])) / det;
      if (s >= -1e-9 && t >= -1e-9 && s + t <= 1 + 1e-9) return a[1] + s * (b[1] - a[1]) + t * (c[1] - a[1]);
    }
    return NaN;
  };
  let worst = 0,
    apart = 0;
  for (let i = 0; i < 400; i++) {
    const x = -7 + 20 * ((i * 0.6180339887) % 1),
      z = -5 + 16 * ((i * 0.7548776662) % 1);
    worst = Math.max(worst, Math.abs(at(x, z) - drawn(x, z)));
    apart = Math.max(apart, Math.abs(height(x, z) - drawn(x, z)));
  }
  assert.ok(worst < 1e-5, `drawn height off the mesh by ${worst}`);
  assert.ok(apart > 0.01, 'the sampler itself differs from the mesh between grid points');
  assert.ok(Number.isNaN(at(-8, 0)) && Number.isNaN(at(0, 12)));
  assert.equal(at(13, 11), Math.fround(height(13, 11)));
});
