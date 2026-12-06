// verify:check:preview-contract: TexturedScatter's far imposters run only on WebGPU (its passes test the backend), and
// the PBRModel it instances refuses an engine without a GPU device. On the WebGL2 preview it refuses at construction,
// before it changes the model, so the preview escalates instead of silently drawing nothing far away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { TexturedScatter } from '../dist/textured.js';

test('the WebGL2 preview refuses TexturedScatter with unsupported before it touches the model', async () => {
  const engine = new Engine(
    { width: 64, height: 64 },
    await TransformStore.create(16),
    { backend: 'webgl2', add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 4], target: [0, 0, 0] },
  );
  try {
    const instances = Symbol('instances'),
      primitive = { instances, material: { settings: [1] } },
      model = { root: { engine, matrix: new Float32Array(16) }, primitives: [primitive], disposed: false };
    const placements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    for (const make of [
      () => new TexturedScatter(engine, model, placements),
      () => TexturedScatter.attach(engine, model, placements, { lod: false }),
    ])
      assert.throws(
        make,
        (e) => e.code === 'unsupported' && e.message.includes('https://margoengine.com/errors#webgpu'),
      );
    assert.equal(primitive.instances, instances, 'the model keeps its own instances');
    assert.equal(engine.hasPlugin?.('textured-scatter') ?? false, false);
  } finally {
    engine.dispose();
  }
});
