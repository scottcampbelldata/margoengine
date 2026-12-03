import test from 'node:test';
import assert from 'node:assert/strict';
import { Physics } from '@margoengine/physics';
import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { setMeshSource, clearMeshSource } from '../packages/shared/mesh-source.js';
import { checkPhysicalFrame } from '../tools/shot/physical-frame.mjs';

test('engine checks actual posed support every frame and refuses hovering, penetration and absent boundaries', async () => {
  await Physics.load();
  using physics = new Physics(null);
  const engine = { store: { hidden: [false, false], parents: [-1, -1], tick() {} }, scene: { meshes: new Map() } };
  const model = { engine, root: { name: 'room' }, asset: { doc: { nodes: [] } }, primitives: [] };
  for (const [i, name] of ['floor', 'foot'].entries()) {
    const matrix = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const node = { name, id: i, matrix };
    const vertices = new Float32Array(60);
    [
      [-1, 0, -1],
      [-1, 0, 1],
      [1, 0, -1],
    ].forEach((v, j) => vertices.set(i ? v.map((x) => x * 0.4) : v, j * 20));
    const part = { node, nodeIndex: i, vertices, indices: Uint32Array.of(0, 1, 2), definition: {} };
    model.asset.doc.nodes.push({
      name,
      mesh: i,
      extensions: { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: i } } } },
      extras: {
        margo: {
          contact: i
            ? { mode: 'supported', samples: [{ primitive: 0, vertex: 0, target: { node: 0 }, direction: [0, -1, 0] }] }
            : { mode: 'fixed' },
        },
      },
    });
    model.primitives.push(part);
    engine.scene.meshes.set(i, node);
    setMeshSource(node, { model, primitives: [part] });
  }
  try {
    assert.throws(() => checkPhysicalFrame(engine), /Missing solver boundary/);
    const binding = bindGLTFCollisionSurfaces(model, physics);
    try {
      assert.equal(checkPhysicalFrame(engine), 2);
      const foot = model.primitives[1].node;
      for (const displacement of [0.012, -0.012]) {
        foot.matrix[13] = displacement;
        assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact/);
      }
      foot.matrix[13] = 0;
      assert.equal(checkPhysicalFrame(engine), 2);
      delete model.asset.doc.nodes[1].extras.margo.contact;
      assert.throws(() => checkPhysicalFrame(engine), /Missing supported model contact mode/);
    } finally {
      binding.dispose();
    }
  } finally {
    for (const n of engine.scene.meshes.values()) clearMeshSource(n);
  }
});
