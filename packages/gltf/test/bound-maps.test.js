// A draw records the texture each map slot binds (`resources[].maps`, beside `views`): the scene record reads a map's
// size and format there, since `textures` holds the uploads in creation order and not by glTF texture index
// (KB-SHOT-MAPFORMAT1: a base colour map was reported on rgba8unorm and a normal map on rgba8unorm-srgb).
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePNG } from '@margoengine/headless';
import { parseGLTFAsync } from '../dist/pbr.js';
import { headless } from '../../../tests/support/pbr-snapshot.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { materialQuad } from '../../../tests/support/materials-fixture.js';

const uri = (bytes, type) =>
  `data:${type};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;

test('each map slot of a draw names the texture it binds, colour maps sRGB and data maps linear', async () => {
  const normal = await encodePNG({
      width: 4,
      height: 4,
      data: new Uint8Array(64).fill(128),
    }),
    base = await encodePNG({
      width: 2,
      height: 2,
      data: new Uint8Array(16).fill(200),
    });
  const { doc, buffers } = materialQuad();
  doc.buffers.forEach((d, i) => {
    d.uri = uri(buffers[i], 'application/octet-stream');
  });
  // texture 0 is the normal map and texture 1 the base colour: the opposite of the slot order
  doc.images = [
    { uri: uri(normal, 'image/png') },
    { uri: uri(base, 'image/png') },
  ];
  doc.textures = [{ source: 0 }, { source: 1 }];
  doc.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 1 };
  doc.materials[0].normalTexture = { index: 0 };
  const gpu = mockGPU(),
    engine = await headless(gpu.device);
  let model;
  try {
    model = await parseGLTFAsync(engine, doc);
    const [r] = model['resources'];
    assert.equal(r.maps.length, r.views.length, 'one entry per view');
    assert.deepEqual(
      [r.maps[0].width, r.maps[0].format],
      [2, 'rgba8unorm-srgb'],
      'base colour: its own image, sRGB',
    );
    assert.deepEqual(
      [r.maps[2].width, r.maps[2].format],
      [4, 'rgba8unorm'],
      'normal: its own image, linear',
    );
    assert.deepEqual(
      [r.maps[1].width, r.maps[1].height],
      [1, 1],
      'metallic-roughness: the 1 x 1 stand-in',
    );
  } finally {
    model?.dispose();
    engine.dispose();
  }
});
