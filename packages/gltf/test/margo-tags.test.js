// Blender's glTF exporter writes `margo:` custom properties as flat extras; GLTFAsset.decode resolves them into
// colliders and contact declarations (docs/architecture/film-contact-coverage.md, section 2), and the frame verifier
// resolves named, cross-model, level-of-detail and split-primitive targets.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '../dist/physics.js';
import { Physics } from '@margoengine/physics';
import { setMeshSource } from '../../shared/mesh-source.js';

/** A document with one triangle mesh per entry of `meshes` (flat positions) and the given nodes. */
function tagged(meshes, nodes, extra = {}) {
  const floats = meshes.flat();
  const bytes = new Uint8Array(Float32Array.from(floats).buffer);
  let offset = 0;
  const accessors = meshes.map((positions) => {
    const view = { buffer: 0, byteOffset: offset * 4, byteLength: positions.length * 4 };
    offset += positions.length;
    const min = [0, 1, 2].map((a) => Math.min(...positions.filter((_, i) => i % 3 === a)));
    const max = [0, 1, 2].map((a) => Math.max(...positions.filter((_, i) => i % 3 === a)));
    return { view, accessor: { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max } };
  });
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bytes.length }],
    bufferViews: accessors.map((a) => a.view),
    accessors: accessors.map((a, i) => ({ ...a.accessor, bufferView: i })),
    meshes: meshes.map((_, i) => ({ primitives: [{ attributes: { POSITION: i } }] })),
    nodes,
    ...extra,
  };
  return new GLTFAsset(doc, [bytes]);
}
const triangle = (y = 0) => [0, y, 0, 1, y, 0, 0, y, 1];

test('decode resolves flat Blender contact tags: scene name, cross-model, per-point, LOD and instance targets', async () => {
  const asset = tagged([triangle(), triangle(), triangle(), triangle()], [
    { name: 'Body', mesh: 0, extras: {
      'margo:collider': 'mesh', 'margo:contact': 'supported',
      'margo:contactTarget': ['Bogie_F', 'Bogie_R'], 'margo:contactPoints': [0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 0],
    } },
    { name: 'Bogie_F', mesh: 1, extras: {
      'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTargetModel': 'line',
      'margo:contactTarget': 'Rails', 'margo:contactTargetInstance': 2, 'margo:contactPoints': [0, 0, 0, 0, -1, 0],
    } },
    { name: 'Bogie_R', mesh: 2, extras: {
      'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTargetModel': 'terrain',
      'margo:contactPoints': [0, 0, 1, 0, -1, 0],
    } },
    { name: 'Lamp_lod0', mesh: 3, extras: {
      'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'Bogie_F',
      'margo:contactPoints': [1, 0, 0, 0, -1, 0], 'margo:surface': 'rail',
    } },
  ], { scene: 0, scenes: [{ nodes: [0, 1, 2, 3], extras: { 'margo:contactModel': 'train' } }] });
  await asset.decode();
  const { doc } = asset;
  assert.equal(doc.extras.margo.contactModel, 'train');
  assert.equal(doc.scenes[0].extras['margo:contactModel'], undefined);
  assert.deepEqual(doc.nodes[0].extras.margo.contact.samples.map((s) => [s.vertex, s.target]), [[0, { node: 1 }], [1, { node: 2 }]]);
  assert.deepEqual(doc.nodes[1].extras.margo.contact.samples[0].target, { model: 'line', name: 'Rails', instance: 2 });
  assert.deepEqual(doc.nodes[2].extras.margo.contact.samples[0], { primitive: 0, vertex: 2, target: { model: 'terrain' }, direction: [0, -1, 0] });
  assert.equal(doc.nodes[3].extras.margo.surface, 'rail');
  assert.equal(doc.nodes[0].extensions.KHR_physics_rigid_bodies.collider.geometry.mesh, 0);
});

test('decode rejects unresolvable contact tags with the object name', async () => {
  const one = (extras, extra) => tagged([triangle(), triangle()], [
    { name: 'Post', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', ...extras } },
    { name: 'Deck_lod1', mesh: 1 },
  ], extra);
  const cases = [
    [{ 'margo:contactTarget': 'Deck_lod1', 'margo:contactPoints': [.5, 0, 0, 0, -1, 0] }, /Post.*margo:contactPoints.*exported mesh vertices/],
    [{ 'margo:contactTarget': 'Deck', 'margo:contactTargetModel': 'terrain', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] }, /Post.*unset on a contact with the terrain/],
    [{ 'margo:contactTarget': ['Deck', 'Deck'], 'margo:contactPoints': [0, 0, 0, 0, -1, 0] }, /Post.*one per contact point/],
    [{ 'margo:contactTarget': 'Nowhere', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] }, /Post.*another mesh in the model/],
    [{ 'margo:contactTarget': 'Deck', 'margo:contactTargetInstance': -1, 'margo:contactPoints': [0, 0, 0, 0, -1, 0] }, /Post.*instance index/],
  ];
  for (const [extras, error] of cases) await assert.rejects(one(extras).decode(), error);
  await assert.rejects(one({}, { scenes: [{ extras: { 'margo:contactModel': 'terrain' } }] }).decode(), /reserved/);
  // The LOD base name resolves (the group exists), to its drawn member at verification time.
  const lod = one({ 'margo:contactTarget': 'Deck', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] });
  await lod.decode();
  assert.deepEqual(lod.doc.nodes[0].extras.margo.contact.samples[0].target, { name: 'Deck' });
});

/** Two models: a fixed deck as a level-of-detail pair, and a post standing on it whose primitive is split in two parts. */
function scene(postLift = 0) {
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  const square = (y, size) => [[-size, y, -size], [size, y, -size], [-size, y, size], [size, y, size]];
  function node(name) {
    const id = engine.scene.meshes.size;
    const n = { name, id, check() {}, matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) };
    engine.store.hidden.push(false);
    engine.store.parents.push(-1);
    engine.scene.meshes.set(id, n);
    return n;
  }
  const physics = (mesh) => ({ KHR_physics_rigid_bodies: { collider: { geometry: { mesh } } } });
  const pack = (points) => {
    const vertices = new Float32Array(points.length * 20);
    points.forEach((p, i) => vertices.set(p, i * 20));
    return vertices;
  };
  const deckAsset = new GLTFAsset({
    asset: { version: '2.0' },
    extras: { margo: { worldAnchor: 0, contactModel: 'yard' } },
    nodes: [
      { name: 'Deck_lod0', mesh: 0, extensions: physics(0), extras: { margo: { contact: { mode: 'fixed' } } } },
      { name: 'Deck_lod1', mesh: 1, extensions: physics(1), extras: { margo: { contact: { mode: 'supported',
        samples: [{ primitive: 0, vertex: 0, target: { node: 0 }, direction: [0, -1, 0] }] } } } },
    ],
    meshes: [{ primitives: [{}] }, { primitives: [{}] }],
  }, []);
  const deckNodes = [node('Deck_lod0'), node('Deck_lod1')];
  const deckParts = deckNodes.map((n, i) => ({
    node: n, nodeIndex: i, vertices: pack(square(0, 2)), indices: Uint32Array.of(0, 2, 1, 1, 2, 3), definition: deckAsset.doc.meshes[i].primitives[0],
  }));
  const deck = { asset: deckAsset, root: { name: 'yard' }, nodes: deckNodes, primitives: deckParts, engine };
  // The post: vertex 5 of its glTF primitive is its foot, held by the second part under local index 1.
  const postAsset = new GLTFAsset({
    asset: { version: '2.0' },
    nodes: [{ name: 'Post', mesh: 0, extensions: physics(0), extras: { margo: { contact: { mode: 'supported',
      samples: [{ primitive: 0, vertex: 5, target: { model: 'yard', name: 'Deck' }, direction: [0, -1, 0] }] } } } }],
    meshes: [{ primitives: [{}] }],
  }, []);
  const postNode = node('Post');
  const definition = postAsset.doc.meshes[0].primitives[0];
  const y = postLift;
  const postParts = [
    { points: [[0, y + 1, 0], [.1, y + 1, 0], [0, y + 1, .1]], map: [0, 1, 2] },
    { points: [[.05, y + .5, .05], [0, y, 0], [.1, y, 0], [0, y, .1]], map: [3, 5, 6, 7] },
  ].map(({ points, map }, index) => ({
    node: postNode, nodeIndex: 0, vertices: pack(points), indices: index ? Uint32Array.of(0, 2, 1, 0, 3, 2, 1, 2, 3) : Uint32Array.of(0, 1, 2),
    definition, part: { index, count: 2, vertexMap: Uint32Array.from(map) },
  }));
  const post = { asset: postAsset, root: { name: 'post' }, nodes: [postNode], primitives: postParts, engine };
  deckNodes.forEach((n, i) => setMeshSource(n, { model: deck, primitives: [deckParts[i]] }));
  setMeshSource(postNode, { model: post, primitives: postParts });
  return { engine, deck, post, deckNodes };
}

test('the verifier resolves split primitives, named cross-model targets and the drawn LOD member', async () => {
  await Physics.load();
  for (const [lift, error] of [[0, null], [.02, /Missing supported contact at Post vertex 5/]]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const { engine, deck, post, deckNodes } = scene(lift);
    // Deck_lod1 is hidden: the post's target "Deck" is the drawn Deck_lod0.
    engine.store.hidden[deckNodes[1].id] = true;
    const a = bindGLTFCollisionSurfaces(deck, world), b = bindGLTFCollisionSurfaces(post, world);
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error);
      else assert.equal(verifyGLTFSceneContacts(engine), 3);
      // Both members drawn: the name is ambiguous, so the contact is unresolved rather than guessed.
      if (!error) {
        engine.store.hidden[deckNodes[1].id] = false;
        assert.throws(() => verifyGLTFSceneContacts(engine), /Unresolved physical contact for Post/);
      }
    } finally {
      b.dispose();
      a.dispose();
    }
  }
});
