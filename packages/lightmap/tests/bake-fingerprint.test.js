// A kept bake (.mglm) records a fingerprint of the geometry it was baked on, and applyLightmap refuses it on a glTF
// model whose primitives changed since. Before this a film's train was rebuilt (KB-TRAIN-DOORHEIGHT1: taller doors,
// a higher cant) while its cached carriage bakes, laid on the old triangles and UVs, still loaded and lit the new
// carriages wrongly with no error.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MargoError } from '@margoengine/math/errors';
import { applyLightmap, decodeLightmap, encodeLightmap, lightmapFingerprint } from '../dist/apply.js';

globalThis.GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
};
const fakeDevice = () => {
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    features: new Set(),
    lost: new Promise(() => {}),
    createTexture: (d) => ({
      device,
      format: d.format,
      dimension: '2d',
      width: d.size[0],
      height: d.size[1],
      depthOrArrayLayers: 1,
      mipLevelCount: d.mipLevelCount ?? 1,
      usage: d.usage,
      createView: () => ({ device }),
      destroy() {},
    }),
    createSampler: (d) => ({ device, ...d }),
    queue: { writeTexture() {}, copyExternalImageToTexture() {} },
  };
  return device;
};

/** 80-byte vertices as gltf/pbr lays them out: position, normal, tangent, uv0, uv1 (floats 14 and 15), colour. */
const vertices = (points, uv1s) => {
  const out = new Float32Array(points.length * 20);
  points.forEach((p, i) => out.set([...p, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, ...uv1s[i], 1, 1, 1, 1], i * 20));
  return out;
};
/** A carriage body as a loaded model: one primitive of node `CarA_Body`, a floor quad at `floor` over the rail. */
const carriage = ({ floor = 1.05, uv = 1, indices = [0, 1, 2, 0, 2, 3] } = {}) => {
  const primitive = {
    nodeIndex: 0,
    material: { name: 'teak' },
    vertices: vertices(
      [
        [-1.25, floor, -8.43],
        [1.25, floor, -8.43],
        [1.25, floor, 8.43],
        [-1.25, floor, 8.43],
      ],
      [
        [0, 0],
        [uv, 0],
        [uv, 1],
        [0, 1],
      ],
    ),
    indices: new Uint32Array(indices),
  };
  return {
    disposed: false,
    asset: { doc: { nodes: [{ name: 'CarA_Body' }] } },
    root: { engine: { gpu: fakeDevice() } },
    primitives: [primitive],
    onDispose: () => () => {},
  };
};
const bake = {
  width: 2,
  height: 2,
  lightmap: new Uint8Array(16).fill(200),
  lightmapScale: 1.5,
  radiometry: 'physical',
};

test('a kept bake draws on the geometry it was baked on', () => {
  const model = carriage();
  const file = encodeLightmap({ ...bake, fingerprint: lightmapFingerprint(model, [0]) });
  const back = decodeLightmap(file);
  assert.match(back.fingerprint, /^[0-9a-f]{16}$/);
  const app = applyLightmap(model, back, { primitives: [0] });
  assert.ok(model.primitives[0].material.extension, 'the lightmap is drawn');
  app.dispose();
});

test('a kept bake is refused, naming the mesh, once its positions, UVs or triangles changed', () => {
  const file = encodeLightmap({ ...bake, fingerprint: lightmapFingerprint(carriage(), [0]) });
  for (const changed of [carriage({ floor: 1.06 }), carriage({ uv: 0.5 }), carriage({ indices: [0, 2, 1, 0, 3, 2] })]) {
    const own = changed.primitives[0].material;
    assert.throws(
      () => applyLightmap(changed, decodeLightmap(file), { primitives: [0] }),
      (e) =>
        e instanceof MargoError && e.code === 'state' && /CarA_Body/.test(e.message) && /bake it again/.test(e.message),
    );
    assert.equal(changed.primitives[0].material, own, 'nothing was drawn with the stale bake');
  }
});

test('a fingerprint hashes the primitives in their own space and order, and a plain mesh too', () => {
  const model = carriage();
  assert.equal(lightmapFingerprint(model, [0]), lightmapFingerprint(carriage(), [0]));
  assert.equal(lightmapFingerprint(model), lightmapFingerprint(model, [0]), 'default: every primitive');
  assert.throws(() => lightmapFingerprint(model, [1]), RangeError);
  const mesh = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1]), uv1: new Float32Array([0, 0, 1, 0, 1, 1]) };
  const moved = { ...mesh, positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 2]) };
  assert.notEqual(lightmapFingerprint(mesh), lightmapFingerprint(moved));
  assert.throws(() => lightmapFingerprint({}), TypeError);
});

test('a bake is kept only with its fingerprint, and a file made before fingerprints is refused: bake it again', () => {
  assert.throws(() => encodeLightmap(bake), /lightmapFingerprint/);
  const file = encodeLightmap({ ...bake, fingerprint: lightmapFingerprint(carriage(), [0]) });
  // Version 1: the same bake as written before the fingerprint (a 32-byte header, version 1).
  const old = new Uint8Array(32 + 16);
  old.set(file.subarray(0, 32));
  new DataView(old.buffer).setUint32(4, 1, true);
  old.set(file.subarray(40), 32);
  assert.throws(
    () => decodeLightmap(old),
    (e) =>
      e instanceof MargoError && e.code === 'state' && /version 1/.test(e.message) && /bake it again/.test(e.message),
  );
});
