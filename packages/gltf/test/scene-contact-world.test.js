// bindSceneContacts: every model of an engine is bound in that engine's one contact world (it lived in Last Train's
// film code as bindContacts until 2026-12-06), so models a page adds later are met with the rest by the frame check,
// and a model of another engine is refused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { bindSceneContacts, tagMeshContact, verifyGLTFSceneContacts } from '../dist/physics.js';
import { setMeshSource } from '../../shared/mesh-source.js';

const QUADS = [
  [1, 3, 7, 5],
  [0, 4, 6, 2],
  [2, 6, 7, 3],
  [0, 1, 5, 4],
  [4, 5, 7, 6],
  [0, 2, 3, 1],
];
/** A closed box of `size` with its lowest corner at `at`, as a one-node model of the scene. */
function block(engine, size, at) {
  const id = engine.scene.meshes.size;
  const node = {
    name: 'mesh ' + id,
    id,
    check() {},
    matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1),
  };
  engine.store.hidden.push(false);
  engine.store.parents.push(-1);
  engine.scene.meshes.set(id, node);
  const asset = new GLTFAsset({ asset: { version: '2.0' }, nodes: [{ mesh: 0 }], meshes: [{ primitives: [{}] }] }, []);
  const vertices = new Float32Array(8 * 20);
  for (let c = 0; c < 8; c++)
    vertices.set([(c & 1) * size[0], ((c >> 1) & 1) * size[1], ((c >> 2) & 1) * size[2]], c * 20);
  const indices = Uint32Array.from(QUADS.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]));
  const part = { node, nodeIndex: 0, vertices, indices, definition: asset.doc.meshes[0].primitives[0] };
  const model = { asset, root: { name: '' }, nodes: [node], primitives: [part], engine };
  setMeshSource(node, { model, primitives: [part] });
  return model;
}
const scene = () => ({ store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } });

test('bindSceneContacts binds models added at different times in the one world of their engine', async () => {
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  const box = tagMeshContact(block(engine, [1, 1, 1], [0, 0, 0]), { name: 'block', mode: 'supported', on: slab });
  // Bound in two calls, as a scene binds its ground first and a vehicle later: one world, so the check passes.
  const [first] = await bindSceneContacts(engine, [slab]);
  const [second] = await bindSceneContacts(engine, [box]);
  try {
    assert.equal(first.bodies[0].colliders.length, 1);
    assert.equal(verifyGLTFSceneContacts(engine), 2);
  } finally {
    first.dispose();
    second.dispose();
  }
});

test('bindSceneContacts refuses a model of another engine and keeps nothing bound when one model fails', async () => {
  const engine = scene(),
    other = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  await assert.rejects(bindSceneContacts(other, [slab]), /engine that loaded it/);
  const bare = { engine, primitives: [], nodes: [], asset: { doc: {} } };
  await assert.rejects(bindSceneContacts(engine, [slab, bare]), /No collision surfaces in model/);
  // The slab's binding was undone with the failed call: binding it again works.
  const [again] = await bindSceneContacts(engine, [slab]);
  again.dispose();
});
