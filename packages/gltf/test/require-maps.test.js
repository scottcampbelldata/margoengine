// requireMaps refuses a model whose primitives lack the maps a use needs (moved from the Fauld scene's guard on its
// thrown rock and clods: an untextured crater block drew as a flat-shaded tan slab at 6 m), on hand-built models and on
// a real load, where the slot order is the loader's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePNG } from '@margoengine/headless';
import { GLTF_MAP_SLOTS, requireMaps } from '../dist/require-maps.js';
import { parseGLTFAsync } from '../dist/pbr.js';
import { headless } from '../../../tests/support/pbr-snapshot.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { materialQuad } from '../../../tests/support/materials-fixture.js';

test('requireMaps passes a primitive with every named map and refuses one missing any, or a model with none', () => {
  const map = { index: 0 },
    textured = { primitives: [{ material: { maps: [map, undefined, map] } }] };
  assert.doesNotThrow(() => requireMaps(textured, ['baseColor', 'normal'], 'clod'));
  assert.doesNotThrow(() => requireMaps(textured), 'base colour and normal by default');
  for (const [bare, lacks] of [
    [{ primitives: [{ material: { maps: [] } }] }, /primitive 0 has no baseColor or normal map/],
    [{ primitives: [{ material: { maps: [map] } }] }, /primitive 0 has no normal map/],
    [{ primitives: [{ material: { maps: [undefined, undefined, map] } }] }, /primitive 0 has no baseColor map/],
    [{ primitives: [{}] }, /primitive 0 has no baseColor or normal map/],
    [{ primitives: [{ material: { maps: [map, undefined, map] } }, { material: { maps: [map] } }] }, /primitive 1/],
    [{ primitives: [] }, /slab has no primitives/],
  ])
    assert.throws(
      () => requireMaps(bare, ['baseColor', 'normal'], 'slab'),
      (error) => error instanceof TypeError && error.message.startsWith('slab') && lacks.test(error.message),
    );
  assert.throws(() => requireMaps(textured, ['albedo']), RangeError);
  assert.doesNotThrow(() => requireMaps(textured, []), 'no maps asked for');
});

test('the slots follow a loaded PBRMaterial: base colour in slot 0, normal in slot 2', async () => {
  assert.equal(GLTF_MAP_SLOTS.length, 22);
  assert.ok(Object.isFrozen(GLTF_MAP_SLOTS));
  const image = await encodePNG({ width: 2, height: 2, data: new Uint8Array(16).fill(200) }),
    uri = (bytes, type) =>
      `data:${type};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`,
    load = async (normal) => {
      const { doc, buffers } = materialQuad();
      doc.buffers.forEach((d, i) => (d.uri = uri(buffers[i], 'application/octet-stream')));
      doc.images = [{ uri: uri(image, 'image/png') }];
      doc.textures = [{ source: 0 }];
      doc.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
      if (normal) doc.materials[0].normalTexture = { index: 0 };
      const gpu = mockGPU(),
        engine = await headless(gpu.device);
      return { engine, model: await parseGLTFAsync(engine, doc) };
    };
  for (const normal of [true, false]) {
    const { engine, model } = await load(normal);
    try {
      assert.doesNotThrow(() => requireMaps(model, ['baseColor'], 'quad'));
      if (normal) assert.doesNotThrow(() => requireMaps(model, ['baseColor', 'normal'], 'quad'));
      else
        assert.throws(() => requireMaps(model, ['baseColor', 'normal'], 'quad'), /quad primitive 0 has no normal map/);
      assert.throws(() => requireMaps(model, ['emissive'], 'quad'), /no emissive map/);
    } finally {
      model.dispose();
      engine.dispose();
    }
  }
});
