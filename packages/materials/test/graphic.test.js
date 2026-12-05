// @margoengine/materials/graphic: an explainer graphic's mesh is visual-only, so the per-frame contact check skips it,
// while the same mesh made with plain createMesh is a physical surface with no solver boundary and fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { Material, createMesh } from '../dist/index.js';
import { createGraphicMesh } from '../dist/graphic.js';
import { verifyGLTFSceneContacts } from '../../gltf/dist/physics.js';

const quad = { positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 2, 1, 0, 3, 2] };

test('graphic meshes are skipped by the contact check; plain material meshes are not', async () => {
  const gpu = mockGPU(),
    store = await TransformStore.create(64),
    renderer = { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} };
  const engine = new Engine({ width: 64, height: 64, clientWidth: 64, clientHeight: 64 }, store, renderer, { position: [0, 2, 6], target: [0, 0, 0] }, null);
  const graphic = createGraphicMesh(engine, quad, new Material({ color: '#c33' }));
  assert.ok(graphic.nodes.length > 0);
  assert.equal(verifyGLTFSceneContacts(engine), graphic.nodes.length, "an all-graphic frame counts its graphics");
  createMesh(engine, quad, new Material({ color: '#3c3' }));
  assert.throws(() => verifyGLTFSceneContacts(engine), /Missing solver boundary|Missing model-owned collision/);
});
