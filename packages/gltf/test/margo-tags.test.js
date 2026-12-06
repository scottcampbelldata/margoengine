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
    return {
      view,
      accessor: { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max },
    };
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
  const asset = tagged(
    [triangle(), triangle(), triangle(), triangle()],
    [
      {
        name: 'Body',
        mesh: 0,
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'supported',
          'margo:contactTarget': ['Bogie_F', 'Bogie_R'],
          'margo:contactPoints': [0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 0],
        },
      },
      {
        name: 'Bogie_F',
        mesh: 1,
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'supported',
          'margo:contactTargetModel': 'line',
          'margo:contactTarget': 'Rails',
          'margo:contactTargetInstance': 2,
          'margo:contactPoints': [0, 0, 0, 0, -1, 0],
        },
      },
      {
        name: 'Bogie_R',
        mesh: 2,
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'supported',
          'margo:contactTargetModel': 'terrain',
          'margo:contactPoints': [0, 0, 1, 0, -1, 0],
        },
      },
      {
        name: 'Lamp_lod0',
        mesh: 3,
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'attached',
          'margo:contactTarget': 'Bogie_F',
          'margo:contactPoints': [1, 0, 0, 0, -1, 0],
          'margo:surface': 'rail',
        },
      },
    ],
    { scene: 0, scenes: [{ nodes: [0, 1, 2, 3], extras: { 'margo:contactModel': 'train' } }] },
  );
  await asset.decode();
  const { doc } = asset;
  assert.equal(doc.extras.margo.contactModel, 'train');
  assert.equal(doc.scenes[0].extras['margo:contactModel'], undefined);
  assert.deepEqual(
    doc.nodes[0].extras.margo.contact.samples.map((s) => [s.vertex, s.target]),
    [
      [0, { node: 1 }],
      [1, { node: 2 }],
    ],
  );
  assert.deepEqual(doc.nodes[1].extras.margo.contact.samples[0].target, { model: 'line', name: 'Rails', instance: 2 });
  assert.deepEqual(doc.nodes[2].extras.margo.contact.samples[0], {
    primitive: 0,
    vertex: 2,
    target: { model: 'terrain' },
    direction: [0, -1, 0],
  });
  assert.equal(doc.nodes[3].extras.margo.surface, 'rail');
  assert.equal(doc.nodes[0].extensions.KHR_physics_rigid_bodies.collider.geometry.mesh, 0);
});

test('decode rejects unresolvable contact tags with the object name', async () => {
  const one = (extras, extra) =>
    tagged(
      [triangle(), triangle()],
      [
        { name: 'Post', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', ...extras } },
        { name: 'Deck_lod1', mesh: 1 },
      ],
      extra,
    );
  const cases = [
    [
      { 'margo:contactTarget': 'Deck_lod1', 'margo:contactPoints': [0.5, 0, 0, 0, -1, 0] },
      /Post.*margo:contactPoints.*exported mesh vertices/,
    ],
    [
      {
        'margo:contactTarget': 'Deck',
        'margo:contactTargetModel': 'terrain',
        'margo:contactPoints': [0, 0, 0, 0, -1, 0],
      },
      /Post.*unset on a contact with the terrain/,
    ],
    [
      { 'margo:contactTarget': ['Deck', 'Deck'], 'margo:contactPoints': [0, 0, 0, 0, -1, 0] },
      /Post.*one per contact point/,
    ],
    [
      { 'margo:contactTarget': 'Nowhere', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] },
      /Post.*another mesh in the model/,
    ],
    [
      { 'margo:contactTarget': 'Deck', 'margo:contactTargetInstance': -1, 'margo:contactPoints': [0, 0, 0, 0, -1, 0] },
      /Post.*instance index/,
    ],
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
  const square = (y, size) => [
    [-size, y, -size],
    [size, y, -size],
    [-size, y, size],
    [size, y, size],
  ];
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
  const deckAsset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      extras: { margo: { worldAnchor: 0, contactModel: 'yard' } },
      nodes: [
        { name: 'Deck_lod0', mesh: 0, extensions: physics(0), extras: { margo: { contact: { mode: 'fixed' } } } },
        {
          name: 'Deck_lod1',
          mesh: 1,
          extensions: physics(1),
          extras: {
            margo: {
              contact: {
                mode: 'supported',
                samples: [{ primitive: 0, vertex: 0, target: { node: 0 }, direction: [0, -1, 0] }],
              },
            },
          },
        },
      ],
      meshes: [{ primitives: [{}] }, { primitives: [{}] }],
    },
    [],
  );
  const deckNodes = [node('Deck_lod0'), node('Deck_lod1')];
  const deckParts = deckNodes.map((n, i) => ({
    node: n,
    nodeIndex: i,
    vertices: pack(square(0, 2)),
    indices: Uint32Array.of(0, 2, 1, 1, 2, 3),
    definition: deckAsset.doc.meshes[i].primitives[0],
  }));
  const deck = { asset: deckAsset, root: { name: 'yard' }, nodes: deckNodes, primitives: deckParts, engine };
  // The post: vertex 5 of its glTF primitive is its foot, held by the second part under local index 1.
  const postAsset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      nodes: [
        {
          name: 'Post',
          mesh: 0,
          extensions: physics(0),
          extras: {
            margo: {
              contact: {
                mode: 'supported',
                samples: [{ primitive: 0, vertex: 5, target: { model: 'yard', name: 'Deck' }, direction: [0, -1, 0] }],
              },
            },
          },
        },
      ],
      meshes: [{ primitives: [{}] }],
    },
    [],
  );
  const postNode = node('Post');
  const definition = postAsset.doc.meshes[0].primitives[0];
  const y = postLift;
  const postParts = [
    {
      points: [
        [0, y + 1, 0],
        [0.1, y + 1, 0],
        [0, y + 1, 0.1],
      ],
      map: [0, 1, 2],
    },
    {
      points: [
        [0.05, y + 0.5, 0.05],
        [0, y, 0],
        [0.1, y, 0],
        [0, y, 0.1],
      ],
      map: [3, 5, 6, 7],
    },
  ].map(({ points, map }, index) => ({
    node: postNode,
    nodeIndex: 0,
    vertices: pack(points),
    indices: index ? Uint32Array.of(0, 2, 1, 0, 3, 2, 1, 2, 3) : Uint32Array.of(0, 1, 2),
    definition,
    part: { index, count: 2, vertexMap: Uint32Array.from(map) },
  }));
  const post = { asset: postAsset, root: { name: 'post' }, nodes: [postNode], primitives: postParts, engine };
  deckNodes.forEach((n, i) => setMeshSource(n, { model: deck, primitives: [deckParts[i]] }));
  setMeshSource(postNode, { model: post, primitives: postParts });
  return { engine, deck, post, deckNodes };
}

test('the verifier resolves split primitives, named cross-model targets and the drawn LOD member', async () => {
  await Physics.load();
  for (const [lift, error] of [
    [0, null],
    [0.02, /Missing supported contact at Post vertex 5/],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const { engine, deck, post, deckNodes } = scene(lift);
    // Deck_lod1 is hidden: the post's target "Deck" is the drawn Deck_lod0.
    engine.store.hidden[deckNodes[1].id] = true;
    const a = bindGLTFCollisionSurfaces(deck, world),
      b = bindGLTFCollisionSurfaces(post, world);
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error);
      else assert.equal(verifyGLTFSceneContacts(engine), 3);
      // Both members drawn: the name is ambiguous, so the contact is unresolved rather than guessed.
      if (!error) {
        engine.store.hidden[deckNodes[1].id] = false;
        assert.throws(
          () => verifyGLTFSceneContacts(engine),
          /Unresolved supported contact at Post vertex \d+: target .* is not a drawn receiver/,
        );
      }
    } finally {
      b.dispose();
      a.dispose();
    }
  }
});

test('resolving tags fails closed on a collider with no geometry or non-finite positions', async () => {
  const { resolveMargoTags } = await import('../dist/model-entry.js');
  const node = (extras) => ({ asset: { version: '2.0' }, nodes: [{ name: 'Crate', mesh: 0, extras }] });
  for (const shape of ['box', 'mesh']) {
    assert.throws(
      () => resolveMargoTags(node({ 'margo:collider': shape }), () => undefined),
      (error) => error.code === 'margo-tag' && /Crate.*mesh geometry/.test(error.message),
    );
    assert.throws(
      () => resolveMargoTags(node({ 'margo:collider': shape }), () => [{ vertices: [], stride: 3 }]),
      /Crate.*mesh geometry/,
    );
    assert.throws(
      () =>
        resolveMargoTags(node({ 'margo:collider': shape }), () => [
          { vertices: [0, 0, 0, NaN, 1, 0, 0, 1, 1], stride: 3 },
        ]),
      (error) => error.code === 'margo-tag' && /Crate.*finite vertex positions/.test(error.message),
    );
  }
  // The loader route: a node naming a mesh the file does not have.
  await assert.rejects(
    tagged(
      [triangle()],
      [
        { name: 'Crate', mesh: 0, extras: { 'margo:collider': 'box' } },
        { name: 'Ghost', mesh: 5, extras: { 'margo:collider': 'box' } },
      ],
    ).decode(),
  );
});

test('contact points resolve in linear work over a large mesh, and an object past the point cap is refused', async () => {
  const { resolveMargoTags, MAX_CONTACT_POINTS } = await import('../dist/model-entry.js');
  const count = 200_000,
    points = 2000,
    floats = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) floats.set([v % 1000, Math.floor(v / 1000), 0], v * 3);
  let reads = 0;
  const vertices = new Proxy(floats, {
    get: (target, key) => (typeof key === 'string' && /^\d+$/.test(key) && reads++, Reflect.get(target, key)),
  });
  const doc = (n) => ({
    asset: { version: '2.0' },
    nodes: [
      { name: 'Deck', mesh: 1, extras: { 'margo:collider': 'mesh' } },
      {
        name: 'Post',
        mesh: 0,
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'supported',
          'margo:contactTarget': 'Deck',
          'margo:contactPoints': Array.from({ length: n }, (_, p) => [
            (count - 1 - p) % 1000,
            Math.floor((count - 1 - p) / 1000),
            0,
            0,
            -1,
            0,
          ]).flat(),
        },
      },
    ],
  });
  const geometry = (mesh) => [{ vertices: mesh ? [0, 0, 0, 1, 0, 0, 0, 1, 0] : vertices, stride: 3 }];
  const resolved = doc(points);
  resolveMargoTags(resolved, geometry);
  assert.equal(resolved.nodes[1].extras.margo.contact.samples[points - 1].vertex, count - points);
  // Bounds once and the index once: a few reads a vertex, not one scan a point (which would be about 6e8 reads).
  assert.ok(reads <= 3 * count * 3, `${reads} vertex reads`);
  assert.throws(
    () => resolveMargoTags(doc(MAX_CONTACT_POINTS + 1), geometry),
    (error) => error instanceof RangeError && error.code === 'margo-tag-limit' && /Post/.test(error.message),
  );
  const stop = new AbortController();
  stop.abort(new Error('stopped'));
  assert.throws(() => resolveMargoTags(doc(1), geometry, stop.signal), /stopped/);
});

// An instanced fitting merged from several Blender objects (the Last Train exporter's bins and benches) keeps each
// object's own contact tags per instance row in extras.margo.contact.instances; the flat tags hold no points.
test('decode reads per-instance contact rows in instance order and refuses a wrong count', async () => {
  const bin = (extras, rows = 2) => {
    const asset = tagged(
      [triangle(), triangle(1)],
      [
        { name: 'Body', mesh: 0, extras: { 'margo:collider': 'mesh' } },
        { name: 'Bin', mesh: 1, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } }, extras },
      ],
    );
    asset.doc.accessors.push({ componentType: 5126, count: rows, type: 'VEC3' });
    return asset;
  };
  const row = (instance, point) => ({
    instance,
    source: `Bin_00${instance}`,
    properties: {
      'margo:contact': 'attached',
      'margo:contactPoints': [...point, 0, -1, 0],
      'margo:contactTarget': 'Body',
    },
  });
  const flat = {
    'margo:collider': 'mesh',
    'margo:body': 'kinematic',
    'margo:contact': 'attached',
    'margo:contactTarget': 'Body',
  };
  const rows = [row(0, [0, 1, 0]), row(1, [1, 1, 0])];
  const asset = bin({ ...flat, margo: { contact: { mode: 'attached', instances: rows } } });
  await asset.decode();
  assert.deepEqual(asset.doc.nodes[1].extras.margo.contact, {
    mode: 'attached',
    instances: [
      [{ primitive: 0, vertex: 0, target: { node: 0 }, direction: [0, -1, 0] }],
      [{ primitive: 0, vertex: 1, target: { node: 0 }, direction: [0, -1, 0] }],
    ],
  });
  // Flat points kept from the first merged object agree with row 0; any other value is refused.
  await bin({ ...flat, 'margo:contactPoints': [0, 1, 0, 0, -1, 0], margo: { contact: { instances: rows } } }).decode();
  await assert.rejects(
    bin({ ...flat, 'margo:contactPoints': [1, 1, 0, 0, -1, 0], margo: { contact: { instances: rows } } }).decode(),
    /Object 'Bin': 'margo:contactPoints' must be unset, or in agreement with instance 0/,
  );
  await assert.rejects(
    bin({ ...flat, margo: { contact: { instances: rows } } }, 3).decode(),
    /Object 'Bin': 'extras.margo.contact.instances' must be one entry per EXT_mesh_gpu_instancing row \(3\)/,
  );
  await assert.rejects(
    bin({ ...flat, margo: { contact: { instances: [rows[1], rows[0]] } } }).decode(),
    /rows in instance order.*\(row 0\)/,
  );
  await assert.rejects(
    bin({ ...flat, margo: { contact: { instances: [rows[0], row(1, [5, 5, 5])] } } }).decode(),
    /Object 'Bin': 'margo:contactPoints' must be positions of exported mesh vertices on instance 1/,
  );
  // With no points at all the tags are intent (FORMAT.md, Contact intent): every row inherits mode and receiver.
  const intent = bin({ ...flat });
  await intent.decode();
  assert.deepEqual(intent.doc.nodes[1].extras.margo.contact, { mode: 'attached', target: { node: 0 } });
  // Rows without points: each row's own receiver, its points derived at its own pose.
  const bare = (instance) => ({ instance, properties: { 'margo:contact': 'attached', 'margo:contactTarget': 'Body' } });
  const rowIntent = bin({ ...flat, margo: { contact: { instances: [bare(0), bare(1)] } } });
  await rowIntent.decode();
  assert.deepEqual(rowIntent.doc.nodes[1].extras.margo.contact, {
    mode: 'attached',
    rowTargets: [{ node: 0 }, { node: 0 }],
  });
});

test('decode reads contact intent without points: a named receiver, a surface class, the terrain and a point count', async () => {
  const one = (extras) =>
    tagged(
      [triangle(), triangle()],
      [
        { name: 'Post', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', ...extras } },
        { name: 'Deck', mesh: 1, extras: { 'margo:collider': 'mesh', 'margo:surface': 'deck' } },
      ],
    );
  const read = async (extras) => {
    const asset = one(extras);
    await asset.decode();
    return asset.doc.nodes[0].extras.margo.contact;
  };
  assert.deepEqual(await read({ 'margo:contactTarget': 'Deck' }), { mode: 'supported', target: { node: 1 } });
  assert.deepEqual(await read({ 'margo:contactTargetSurface': 'deck', 'margo:contactCount': 3 }), {
    mode: 'supported',
    target: { surface: 'deck' },
    count: 3,
  });
  assert.deepEqual(await read({ 'margo:contactTargetModel': 'terrain' }), {
    mode: 'supported',
    target: { model: 'terrain' },
  });
  assert.deepEqual(await read({ 'margo:contactTarget': 'Rails', 'margo:contactTargetModel': 'line' }), {
    mode: 'supported',
    target: { model: 'line', name: 'Rails' },
  });
  assert.deepEqual(await read({ 'margo:contact': 'embedded' }), { mode: 'embedded', target: { model: 'terrain' } });
  // A list of receivers (a body on two bogies) folds to its distinct targets.
  assert.deepEqual(await read({ 'margo:contactTarget': ['Deck', 'Deck'] }), {
    mode: 'supported',
    target: [{ node: 1 }],
  });
  // Travel for a moving part, in the joint-limit vocabulary.
  assert.deepEqual(
    (
      await read({
        'margo:contactTarget': 'Deck',
        'margo:joint': 'slide',
        'margo:jointAxis': 1,
        'margo:jointRange': [-0.4, 0],
      })
    ).travel,
    { type: 'slide', axis: 1, min: -0.4, max: 0 },
  );
  const cases = [
    [
      { 'margo:contactTarget': 'Deck', 'margo:joint': 'twist', 'margo:jointRange': [0, 1] },
      /Post.*margo:joint.*slide or hinge/,
    ],
    [{ 'margo:contactTarget': 'Deck', 'margo:joint': 'hinge', 'margo:jointRange': [1, 0] }, /Post.*margo:jointRange/],
    [{ 'margo:contactTarget': ['Deck'], 'margo:contactTargetModel': ['a', 'b'] }, /Post.*lists of one length/],
    [{}, /Post.*margo:contactTarget.*must be the unique name of the receiving mesh object/],
    [{ 'margo:contactTarget': 'Nowhere' }, /Post.*another mesh in the model/],
    [{ 'margo:contactTarget': 'Deck', 'margo:contactTargetSurface': 'deck' }, /Post.*without margo:contactTarget/],
    [{ 'margo:contactTargetSurface': 'deck', 'margo:contactCount': 0 }, /Post.*margo:contactCount/],
    [
      { 'margo:contactTargetModel': 'terrain', 'margo:contactTarget': 'Deck' },
      /Post.*unset on a contact with the terrain/,
    ],
    [
      { 'margo:contact': 'embedded', 'margo:contactTargetModel': 'line' },
      /Post.*terrain, or unset, on an embedded object/,
    ],
  ];
  for (const [extras, error] of cases) await assert.rejects(one(extras).decode(), error);
});

test('level-of-detail members without their own contact tags take their group intent (KB-CONTACT-INTENT-REST1)', async () => {
  // From _lod0: points authored on _lod0 become intent on _lod1 (its receivers and their number), travel included.
  const fromFirst = tagged(
    [triangle(), triangle(1), triangle(2)],
    [
      { name: 'Deck', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:surface': 'deck' } },
      {
        name: 'Door_lod0',
        mesh: 1,
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'supported',
          'margo:contactTarget': ['Deck', 'Deck'],
          'margo:contactPoints': [0, 1, 0, 0, -1, 0, 1, 1, 0, 0, -1, 0],
          'margo:joint': 'slide',
          'margo:jointRange': [0, 0.6],
        },
      },
      { name: 'Door_lod1', mesh: 2 },
    ],
  );
  await fromFirst.decode();
  assert.deepEqual(fromFirst.doc.nodes[2].extras.margo.contact, {
    mode: 'supported',
    target: [{ node: 0 }],
    count: 2,
    travel: { type: 'slide', axis: 0, min: 0, max: 0.6 },
  });
  // A member with its own tags keeps them.
  const own = tagged(
    [triangle(), triangle(1), triangle(2)],
    [
      { name: 'Deck', mesh: 0, extras: { 'margo:collider': 'mesh' } },
      {
        name: 'Post_lod0',
        mesh: 1,
        extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': 'Deck' },
      },
      { name: 'Post_lod1', mesh: 2, extras: { 'margo:collider': 'mesh', 'margo:contact': 'embedded' } },
    ],
  );
  await own.decode();
  assert.equal(own.doc.nodes[2].extras.margo.contact.mode, 'embedded');
  // From a mesh-less parent holding the group: every member takes it, and the parent keeps none.
  const fromParent = tagged(
    [triangle(), triangle(1), triangle(2)],
    [
      { name: 'Deck', mesh: 0, extras: { 'margo:collider': 'mesh' } },
      {
        name: 'Crate',
        children: [2, 3],
        extras: {
          'margo:collider': 'mesh',
          'margo:contact': 'supported',
          'margo:contactTarget': 'Deck',
          'margo:contactCount': 3,
        },
      },
      { name: 'Crate_lod0', mesh: 1 },
      { name: 'Crate_lod1', mesh: 2 },
    ],
  );
  await fromParent.decode();
  for (const k of [2, 3])
    assert.deepEqual(fromParent.doc.nodes[k].extras.margo.contact, {
      mode: 'supported',
      target: { node: 0 },
      count: 3,
    });
  assert.equal(fromParent.doc.nodes[1].extras.margo.contact, undefined);
  // The surface class travels too: a rail's lower level offers the rail surface wheels roll on (KB-TRACK-CONTACTMODEL1).
  const rail = tagged(
    [triangle(), triangle(1), triangle(2)],
    [
      { name: 'Sleeper', mesh: 0, extras: { 'margo:collider': 'mesh' } },
      {
        name: 'Rail_lod0',
        mesh: 1,
        extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': 'Sleeper', 'margo:surface': 'rail' },
      },
      { name: 'Rail_lod1', mesh: 2 },
    ],
  );
  await rail.decode();
  assert.equal(rail.doc.nodes[2].extras.margo.surface, 'rail');
});
