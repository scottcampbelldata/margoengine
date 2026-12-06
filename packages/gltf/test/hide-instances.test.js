// hideInstances: single instances of an instanced node hidden by a predicate or a world box, keeping their rows. Last
// Train's gallery explainers hid a line's masts node by node and failed ("No geometry"): the masts are 33 instanced
// groups of many masts each, and only those under the gallery's roof may go.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { parseGLTF } from '../dist/pbr.js';
import { hideInstances, instancing } from '../dist/pbr-instancing.js';
import { Raycaster } from '../../bvh/dist/index.js';
import { getSceneBounds, getSceneExtent, nodeOrigin } from '../dist/scene.js';
import { instancedGLTF } from '../../../tests/support/instanced-gltf.js';

const transforms = [{ t: [-2, 0, 0] }, { t: [0, 0, 0] }, { t: [3, 0, 0], s: [0.5, 0.5, 0.5] }];
async function scene() {
  const gpu = mockGPU(),
    store = await TransformStore.create(64),
    renderer = { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} };
  const engine = new Engine(
    { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
    store,
    renderer,
    { position: [0, 0, 6], target: [0, 0, 0] },
    null,
  );
  return { engine, store };
}
// Off the quad's diagonal, so a ray meets one triangle.
const hits = (engine, model, x) =>
  new Raycaster([x, 0.1, 5], [0, 0, -1]).intersectObjects(engine, [model]).map((h) => h.instanceId);

test('a predicate hides the instances it picks by world position, keeping their rows; restore shows them again', async () => {
  const { engine, store } = await scene();
  const { doc, buffers } = instancedGLTF(transforms);
  doc.nodes[0].name = 'line_00_masts';
  const model = parseGLTF(engine, doc, buffers, [], { instancing });
  model.root.setPosition([10, 0, 0]); // the predicate sees world positions: the node's instances 8, 10 and 13 m along x
  store.tick(false);
  const seen = [];
  const hidden = hideInstances(engine, model, (site) => {
    seen.push([site.node, site.index, site.position[0]]);
    return site.position[0] > 9 && site.position[0] < 11;
  });
  assert.deepEqual(seen, [
    ['line_00_masts', 0, 8],
    ['line_00_masts', 1, 10],
    ['line_00_masts', 2, 13],
  ]);
  assert.equal(hidden.count, 1);
  const inst = model.primitives[0].instances;
  assert.equal(inst.count, 3, 'no row moves and none is dropped: instance 2 is still instance 2');
  assert.deepEqual([...inst.getMatrixAt(1)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 'a point at its origin');
  store.tick(false);
  assert.deepEqual(hits(engine, model, 10), [], 'the hidden instance is gone');
  assert.deepEqual(hits(engine, model, 13), [2], 'its neighbour stands');
  hidden.restore();
  assert.deepEqual(hits(engine, model, 10), [1], 'restored');
  hidden.restore(); // repeatable
  model.dispose();
  engine.dispose();
});

test('a world box hides the instances whose origin lies in it; a bad hide is refused', async () => {
  const { engine, store } = await scene();
  const model = parseGLTF(engine, ...Object.values(instancedGLTF(transforms)), [], { instancing });
  store.tick(false);
  {
    using hidden = hideInstances(engine, model, { min: [-3, -1, -1], max: [0.5, 1, 1] });
    assert.equal(hidden.count, 2);
    assert.deepEqual(hits(engine, model, -2), []);
    assert.deepEqual(hits(engine, model, 3), [2]);
  }
  assert.deepEqual(hits(engine, model, -2), [0], 'disposed: shown again');
  assert.throws(() => hideInstances(engine, model, { min: [0, 0] }), TypeError);
  assert.throws(() => hideInstances(engine, model, null), TypeError);
  assert.equal(
    hideInstances(engine, { primitives: [] }, () => true).count,
    0,
    'a model with no instanced node hides none',
  );
  model.dispose();
  engine.dispose();
});

// nodeOrigin: a marker an exporter placed as an empty (Last Train C12's chute exit, C9's inrush source) has no geometry,
// so the explainers' getSceneBounds threw "No geometry"; its origin is the point wanted.
test('nodeOrigin gives an empty marker its world position after the model moved', async () => {
  const { engine } = await scene();
  const { doc, buffers } = instancedGLTF(transforms, { instanced: false });
  doc.nodes.push({ name: 'Chute_Exit', translation: [1, 2, 3] });
  doc.nodes[0].children = [doc.nodes.length - 1];
  doc.scenes = [{ nodes: [0, 1, 2] }];
  const model = parseGLTF(engine, doc, buffers);
  const marker = model.nodes.find((n) => n.name === 'Chute_Exit');
  model.root.setPosition([10, 0, 0]);
  assert.deepEqual(nodeOrigin(engine, marker), [10 - 2 + 1, 2, 3], 'root, parent and own translation, ticked now');
  assert.throws(() => getSceneBounds(engine, [marker]), /No geometry/, 'why bounds could not place it');
  assert.deepEqual(
    [...getSceneExtent(engine, [marker])],
    [9, 2, 3, 9, 2, 3],
    'getSceneExtent takes a marker as its origin',
  );
  const withMesh = getSceneBounds(engine, [model.root]);
  const both = getSceneExtent(engine, [model.root]);
  assert.ok(both[0] <= withMesh[0] && both[3] >= withMesh[3], 'geometry still counts, the marker only adds its point');
  model.dispose();
  engine.dispose();
});
