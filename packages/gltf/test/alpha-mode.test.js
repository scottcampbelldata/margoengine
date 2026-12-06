// model.setAlphaMode: a material's alpha mode changed after load binds the mip chain of the new mode. Before it, a
// MASK hair layer switched to BLEND by writing settings[0] (as @margoengine/humans needs for Character Creator's
// stubble and scalp layers) kept the MASK chain, whose alpha is scaled up to keep cut-out coverage, so the blended
// layer drew denser than its map at a distance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { parseGLTF } from '../dist/pbr.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

async function cutOut(t) {
  const gpu = optionalGPU(),
    device = gpu.engine.gpu,
    store = await TransformStore.create(64),
    engine = new Engine(
      { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
      store,
      { backend: 'webgpu', gpu: device, add() {}, remove() {}, render() {}, dispose() {} },
      { position: [0, 0, 4], target: [0, 0, 0] },
      null,
    );
  t.after(() => {
    engine.dispose();
    gpu.cleanup();
  });
  device.queue.copyExternalImageToTexture ??= () => {};
  const encoder = device.createCommandEncoder;
  device.createCommandEncoder = (d) => {
    const e = encoder.call(device, d);
    e.beginRenderPass ??= () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} });
    e.beginComputePass ??= () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} });
    e.copyBufferToTexture ??= () => {};
    e.copyTextureToBuffer ??= () => {};
    e.copyBufferToBuffer ??= () => {};
    return e;
  };
  const buffers = [
      new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      new Uint32Array([0, 1, 2, 0, 2, 3]),
      new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    ],
    doc = {
      asset: { version: '2.0' },
      buffers: buffers.map((data) => ({ byteLength: data.byteLength })),
      bufferViews: buffers.map((data, buffer) => ({ buffer, byteLength: data.byteLength })),
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 2, componentType: 5125, count: 6, type: 'SCALAR' },
        { bufferView: 3, componentType: 5126, count: 4, type: 'VEC2' },
      ],
      images: [{ uri: 'stubble.png' }],
      textures: [{ source: 0 }],
      materials: [{ alphaMode: 'MASK', alphaCutoff: 0.35, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 3 }, indices: 2, material: 0 }] }],
      nodes: [{ mesh: 0 }],
    },
    model = parseGLTF(engine, doc, buffers, [{ width: 4, height: 4, close() {} }]);
  if (engine.plugins.get(model.name) !== model) engine.use(model);
  return model;
}
const chains = (model) => [...model['gpuCache'].keys()].filter((k) => /^0:/.test(k) || /:(mask\d+|blend)$/.test(k));
const baseView = (model) => model['resources'][0].views[0];

test("setAlphaMode binds the new mode's mip chain: MASK keeps coverage, BLEND averages by alpha", async (t) => {
  const model = await cutOut(t),
    material = model.primitives[0].material,
    masked = baseView(model);
  assert.ok(masked, 'the base colour map is bound');
  assert.ok(
    chains(model).some((k) => /:mask\d+$/.test(k)),
    'loaded as a cut-out: the coverage-keeping chain',
  );
  model.setAlphaMode(material, 'BLEND');
  assert.equal(material.settings[0], 2);
  assert.notEqual(baseView(model), masked, 'a BLEND draw samples its own chain, not the scaled MASK one');
  assert.ok(
    chains(model).some((k) => k.endsWith(':blend')),
    'the alpha-weighted chain was built',
  );
  const blended = baseView(model);
  model.setAlphaMode(material, 'MASK', 0.5);
  assert.deepEqual(material.settings.slice(0, 2), [1, 0.5]);
  assert.notEqual(baseView(model), blended, 'back to a cut-out chain, kept at the new cutoff');
  assert.throws(() => model.setAlphaMode(material, 'CUT'), RangeError);
  assert.throws(() => model.setAlphaMode(material, 'MASK', 2), RangeError);
  assert.throws(() => model.setAlphaMode({ settings: [0, 0.5] }, 'BLEND'), RangeError);
});
