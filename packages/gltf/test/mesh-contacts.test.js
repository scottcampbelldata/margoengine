// Contact tags for meshes built in code (tagMeshContact): a slab as the world anchor, a block supported on it from its
// ground line, a plaque attached to the block's side from the faces touching it, a post embedded in the terrain, and
// the same misses a tagged glTF asset gives when a mesh floats, sinks or names no drawn receiver.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { bindGLTFCollisionSurfaces, tagMeshContact, verifyGLTFSceneContacts } from '../dist/physics.js';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { Physics } from '@margoengine/physics';
import { setMeshSource } from '../../shared/mesh-source.js';

const QUADS = [[1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4], [4, 5, 7, 6], [0, 2, 3, 1]];
/** A closed box of `size` with its lowest corner at `at`, as a one-node model of the scene (a code-built mesh). */
function block(engine, size, at) {
  const id = engine.scene.meshes.size;
  const node = { name: 'mesh ' + id, id, check() {}, matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1) };
  engine.store.hidden.push(false);
  engine.store.parents.push(-1);
  engine.scene.meshes.set(id, node);
  const asset = new GLTFAsset({ asset: { version: '2.0' }, nodes: [{ mesh: 0 }], meshes: [{ primitives: [{}] }] }, []);
  const vertices = new Float32Array(8 * 20);
  for (let c = 0; c < 8; c++) vertices.set([(c & 1) * size[0], ((c >> 1) & 1) * size[1], ((c >> 2) & 1) * size[2]], c * 20);
  const indices = Uint32Array.from(QUADS.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]));
  const part = { node, nodeIndex: 0, vertices, indices, definition: asset.doc.meshes[0].primitives[0] };
  const model = { asset, root: { name: '' }, nodes: [node], primitives: [part], engine };
  setMeshSource(node, { model, primitives: [part] });
  return model;
}
const scene = () => ({ store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } });

test('code-built meshes tagged fixed, supported and attached pass the frame check; floating, sunk or unreceived ones fail', async () => {
  await Physics.load();
  const cases = [
    [0, 0, null],
    [0.01, 0, /Missing supported contact at mesh 1 vertex/],
    [-0.01, 0, /Missing supported contact at mesh 1 vertex/],
    [0, 0.01, /Missing attached contact at mesh 2 vertex/],
  ];
  for (const [lift, gap, error] of cases) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
    const box = tagMeshContact(block(engine, [1, 1, 1], [0, lift, 0]), { name: 'block', mode: 'supported', on: slab, count: 4 });
    // The plaque is tagged against the block where it stands, then moved off by `gap`.
    const plaque = block(engine, [0.05, 0.4, 0.4], [1, 0.3 + lift, 0.3]);
    tagMeshContact(plaque, { name: 'plaque', mode: 'attached', on: box });
    plaque.nodes[0].matrix[12] += gap;
    assert.equal(box.asset.doc.nodes[0].extras.margo.contact.samples.length, 4);
    assert.deepEqual(box.asset.doc.nodes[0].extras.margo.contact.samples[0].direction, [0, -1, 0]);
    assert.deepEqual(plaque.asset.doc.nodes[0].extras.margo.contact.samples[0].direction, [-1, 0, 0]);
    const bound = [slab, box, plaque].map((m) => bindGLTFCollisionSurfaces(m, world));
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error, JSON.stringify({ lift, gap }));
      else assert.equal(verifyGLTFSceneContacts(engine), 3);
    } finally {
      for (const b of bound) b.dispose();
    }
  }
});

test('explicit points, embedded ground lines and the refusals of a contact tag', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  // A post rooted 0.2 m into flat terrain at y = 0, and a block on it named by an explicit corner.
  const post = tagMeshContact(block(engine, [0.2, 1, 0.2], [0, -0.2, 0]), { name: 'post', mode: 'embedded' });
  assert.deepEqual(post.asset.doc.nodes[0].extras.margo.contact.samples[0].target, { model: 'terrain' });
  const cap = tagMeshContact(block(engine, [0.2, 0.1, 0.2], [0, 0.8, 0]), { name: 'cap', mode: 'supported', on: post, points: [0, 0, 0, 0, -1, 0] });
  assert.equal(cap.asset.doc.nodes[0].extras.margo.contact.samples.length, 1);
  using terrain = bindTerrainContacts(engine, { drawnHeightAt: () => 0 }, { holes: false });
  const bound = [post, cap].map((m) => bindGLTFCollisionSurfaces(m, world));
  try {
    assert.equal(verifyGLTFSceneContacts(engine), 2);
  } finally {
    for (const b of bound) b.dispose();
  }
  void terrain;
  const other = scene();
  const loose = block(other, [1, 1, 1], [0, 0, 0]);
  assert.throws(() => tagMeshContact(loose, { name: 'terrain', mode: 'fixed' }), /contact name/);
  assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'resting' }), /contact mode/);
  assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'supported', on: 'table' }), /contact receiver/);
  assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'supported', on: 'terrain', points: [0.5, 0.5, 0.5, 0, -1, 0] }), /not a vertex/);
  assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'attached', on: tagMeshContact(block(other, [1, 1, 1], [5, 0, 0]), { name: 'far', mode: 'fixed' }) }), /No face of a touches/);
  // A receiver that is never drawn leaves the sample unresolved, as for a glTF target.
  using world2 = new Physics(null, { gravity: [0, -9.81, 0] });
  const lone = tagMeshContact(block(other, [1, 1, 1], [0, 0, 0]), { name: 'lone', mode: 'supported', on: { model: 'table', name: 'top' } });
  const b = bindGLTFCollisionSurfaces(lone, world2);
  try {
    assert.throws(() => tagMeshContact(lone, { name: 'lone', mode: 'fixed' }), /before binding/);
  } finally {
    b.dispose();
  }
});
