// `margo:contact = embedded` (film contact coverage, section 5): a glTF object rooted in the drawn terrain at its
// ground-line vertices, met within the engine's one embed band (GROUND_EMBED_MAX), never a per-asset depth. Instanced
// rocks are checked one ring per instance; a floating, deeply buried or terrain-less one fails, naming the instance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { auditGLTFSceneContacts, bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '../dist/physics.js';
import { PBRInstances } from '../dist/pbr-instancing.js';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { Physics } from '@margoengine/physics';
import { composeMatrix } from '@margoengine/math/mat4';
import { setMeshSource, clearMeshSource } from '../../shared/mesh-source.js';

/** One rock mesh (a tetrahedron, its ground-line vertex at the origin) with the given tags, decoded. */
async function decoded(extras) {
  const positions = Float32Array.of(0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2);
  const bytes = new Uint8Array(positions.buffer);
  const asset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bytes.length }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bytes.length }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-0.2, -0.3, -0.2], max: [0.3, 0.2, 0.3] },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ name: 'Rock', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'embedded', ...extras } }],
    },
    [bytes],
  );
  await asset.decode();
  return asset;
}
const onGround = { 'margo:contactTargetModel': 'terrain', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] };

test('decode turns margo:contact = embedded into terrain samples and refuses any other receiver or depth', async () => {
  const { doc } = await decoded(onGround);
  assert.deepEqual(doc.nodes[0].extras.margo.contact, {
    mode: 'embedded',
    samples: [{ primitive: 0, vertex: 0, target: { model: 'terrain' }, direction: [0, -1, 0] }],
  });
  await assert.rejects(
    decoded({ ...onGround, 'margo:contactTargetModel': 'line', 'margo:contactTarget': 'Deck' }),
    /Rock.*margo:contactPoints.*embedded/,
  );
  await assert.rejects(
    decoded({ ...onGround, 'margo:contactPoints': [0, 0, 0, 1, 0, 0] }),
    /Rock.*direction \[0, -1, 0\]/,
  );
  await assert.rejects(decoded({ ...onGround, 'margo:embed': 0.3 }), /margo:embed/);
});

test('each instance of an embedded rock is rooted in the drawn ground; floating or too deep fails', async () => {
  await Physics.load();
  const { doc } = await decoded(onGround);
  const matrix = (x, y) => composeMatrix([x, y, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16));
  const ground = { drawnHeightAt: () => 0 };
  for (const [heights, error] of [
    [[-0.2, -0.45], null],
    [[-0.2, 0.05], /Missing embedded contact with the terrain at Rock instance 1 vertex 0/],
    [[-0.7, -0.2], /Missing embedded contact with the terrain at Rock instance 0 vertex 0/],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
    const node = { name: 'Rock', id: 0, check() {}, matrix: matrix(0, 0) };
    const instances = new PBRInstances(2);
    heights.forEach((y, i) => instances.setMatrixAt(i, matrix(2 * i + 1, y)));
    doc.nodes[0].extensions.EXT_mesh_gpu_instancing = { attributes: { TRANSLATION: 0 } };
    const vertices = new Float32Array(80);
    for (let i = 0; i < 4; i++)
      vertices.set([0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2].slice(3 * i, 3 * i + 3), 20 * i);
    const part = {
      node,
      nodeIndex: 0,
      vertices,
      indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
      instances,
      definition: doc.meshes[0].primitives[0],
    };
    const model = { asset: { doc }, root: { name: 'rocks' }, nodes: [node], primitives: [part], engine };
    engine.scene.meshes.set(0, node);
    setMeshSource(node, { model, primitives: [part] });
    const surfaces = bindGLTFCollisionSurfaces(model, world);
    try {
      assert.throws(
        () => verifyGLTFSceneContacts(engine),
        /Unresolved ground claim for Rock instance 0: the scene has no contact terrain/,
      );
      using terrain = bindTerrainContacts(engine, ground, { holes: false });
      void terrain;
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error, String(heights));
      else assert.equal(verifyGLTFSceneContacts(engine), 2);
    } finally {
      surfaces.dispose();
      clearMeshSource(node);
    }
  }
});

test('the frame verifier reads a kinematic surface at its current pose: a moved instance loses its ground contact', async () => {
  await Physics.load();
  const { doc } = await decoded(onGround);
  doc.nodes[0].extensions.KHR_physics_rigid_bodies.motion = { isKinematic: true };
  doc.nodes[0].extensions.EXT_mesh_gpu_instancing = { attributes: { TRANSLATION: 0 } };
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
  const node = {
    name: 'Rock',
    id: 0,
    check() {},
    matrix: composeMatrix([0, 0, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16)),
  };
  const instances = new PBRInstances(2);
  [0, 1].forEach((i) =>
    instances.setMatrixAt(i, composeMatrix([2 * i, -0.2, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16))),
  );
  const vertices = new Float32Array(80);
  for (let i = 0; i < 4; i++)
    vertices.set([0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2].slice(3 * i, 3 * i + 3), 20 * i);
  const part = {
    node,
    nodeIndex: 0,
    vertices,
    indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
    instances,
    definition: doc.meshes[0].primitives[0],
  };
  const model = { asset: { doc }, root: { name: 'rocks' }, nodes: [node], primitives: [part], engine };
  engine.scene.meshes.set(0, node);
  setMeshSource(node, { model, primitives: [part] });
  const surfaces = bindGLTFCollisionSurfaces(model, world);
  try {
    using terrain = bindTerrainContacts(engine, { drawnHeightAt: () => 0 }, { holes: false });
    void terrain;
    assert.equal(verifyGLTFSceneContacts(engine), 2);
    node.matrix[13] = 1; // the animation lifts the whole node after binding
    assert.throws(
      () => verifyGLTFSceneContacts(engine),
      /Missing embedded contact with the terrain at Rock instance 0 vertex 0/,
    );
  } finally {
    surfaces.dispose();
    clearMeshSource(node);
  }
});

test('per-instance contact rows: each instance is checked at its own point, and a floating row is named', async () => {
  await Physics.load();
  const positions = Float32Array.of(0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2);
  const bytes = new Uint8Array(positions.buffer);
  const row = (instance, x, y, z) => ({
    instance,
    properties: {
      'margo:contact': 'embedded',
      'margo:contactTargetModel': 'terrain',
      'margo:contactPoints': [x, y, z, 0, -1, 0],
    },
  });
  const asset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bytes.length }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bytes.length }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-0.2, -0.3, -0.2], max: [0.3, 0.2, 0.3] },
        { componentType: 5126, count: 2, type: 'VEC3' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [
        {
          name: 'Rock',
          mesh: 0,
          extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } },
          extras: {
            'margo:collider': 'mesh',
            'margo:contact': 'embedded',
            margo: { contact: { instances: [row(0, 0, 0, 0), row(1, -0.2, -0.3, -0.2)] } },
          },
        },
      ],
    },
    [bytes],
  );
  await asset.decode();
  const { doc } = asset;
  const matrix = (x, y) => composeMatrix([x, y, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16));
  // Row 0 is rooted at vertex 0, row 1 at vertex 3 (0.3 lower): one shared sample list would fail one of them.
  for (const [heights, error] of [
    [[-0.2, 0.1], null],
    [[-0.2, 0.5], /Missing embedded contact with the terrain at Rock instance 1 vertex 3/],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
    const node = { name: 'Rock', id: 0, check() {}, matrix: matrix(0, 0) };
    const instances = new PBRInstances(2);
    heights.forEach((y, i) => instances.setMatrixAt(i, matrix(2 * i + 1, y)));
    const vertices = new Float32Array(80);
    for (let i = 0; i < 4; i++) vertices.set(positions.slice(3 * i, 3 * i + 3), 20 * i);
    const part = {
      node,
      nodeIndex: 0,
      vertices,
      indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
      instances,
      definition: doc.meshes[0].primitives[0],
    };
    const model = { asset: { doc }, root: { name: 'rocks' }, nodes: [node], primitives: [part], engine };
    engine.scene.meshes.set(0, node);
    setMeshSource(node, { model, primitives: [part] });
    const surfaces = bindGLTFCollisionSurfaces(model, world);
    try {
      using terrain = bindTerrainContacts(engine, { drawnHeightAt: () => 0 }, { holes: false });
      void terrain;
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error);
      else assert.equal(verifyGLTFSceneContacts(engine), 2);
    } finally {
      surfaces.dispose();
      clearMeshSource(node);
    }
  }
});

test('one frame reports every missed contact with its gap, and the audit lists them without stopping', async () => {
  await Physics.load();
  const { doc } = await decoded(onGround);
  doc.nodes[0].extensions.EXT_mesh_gpu_instancing = { attributes: { TRANSLATION: 0 } };
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
  const matrix = (x, y) => composeMatrix([x, y, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16));
  const node = { name: 'Rock', id: 0, check() {}, matrix: matrix(0, 0) };
  const instances = new PBRInstances(2);
  [0.25, 0.5].forEach((y, i) => instances.setMatrixAt(i, matrix(2 * i + 1, y)));
  const vertices = new Float32Array(80);
  for (let i = 0; i < 4; i++)
    vertices.set([0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2].slice(3 * i, 3 * i + 3), 20 * i);
  const part = {
    node,
    nodeIndex: 0,
    vertices,
    indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
    instances,
    definition: doc.meshes[0].primitives[0],
  };
  const model = { asset: { doc }, root: { name: 'rocks' }, nodes: [node], primitives: [part], engine };
  engine.scene.meshes.set(0, node);
  setMeshSource(node, { model, primitives: [part] });
  const surfaces = bindGLTFCollisionSurfaces(model, world);
  try {
    using terrain = bindTerrainContacts(engine, { drawnHeightAt: () => 0 }, { holes: false });
    void terrain;
    assert.throws(
      () => verifyGLTFSceneContacts(engine),
      (error) =>
        /^2 contacts missed on this frame: Missing embedded contact with the terrain at Rock instance 0 vertex 0 \(gap 0\.25\d* m/.test(
          error.message,
        ) &&
        /Rock instance 1 vertex 0 \(gap 0\.5\d* m/.test(error.message) &&
        error.misses.length === 2,
    );
    const { misses } = auditGLTFSceneContacts(engine);
    assert.deepEqual(
      misses.map((m) => [m.name, m.vertex, +m.gap.toFixed(3)]),
      [
        ['Rock instance 0', 0, 0.25],
        ['Rock instance 1', 0, 0.5],
      ],
    );
  } finally {
    surfaces.dispose();
    clearMeshSource(node);
  }
});

test('a ground sample on ground too steep to prove contact on is reported with its slope, not as no ground', async () => {
  await Physics.load();
  const { doc } = await decoded(onGround);
  doc.nodes[0].extensions.EXT_mesh_gpu_instancing = { attributes: { TRANSLATION: 0 } };
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
  const matrix = (x, y) => composeMatrix([x, y, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16));
  const node = { name: 'Rock', id: 0, check() {}, matrix: matrix(0, 0) };
  const instances = new PBRInstances(2);
  // Each rock's vertex 0 exactly on a 3 in 1 face (71.6 degrees): on the ground, but past what a cast down can prove.
  [1, 3].forEach((x, i) => instances.setMatrixAt(i, matrix(x, 3 * x)));
  const vertices = new Float32Array(80);
  for (let i = 0; i < 4; i++)
    vertices.set([0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2].slice(3 * i, 3 * i + 3), 20 * i);
  const part = {
    node,
    nodeIndex: 0,
    vertices,
    indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
    instances,
    definition: doc.meshes[0].primitives[0],
  };
  const model = { asset: { doc }, root: { name: 'rocks' }, nodes: [node], primitives: [part], engine };
  engine.scene.meshes.set(0, node);
  setMeshSource(node, { model, primitives: [part] });
  const surfaces = bindGLTFCollisionSurfaces(model, world);
  try {
    using terrain = bindTerrainContacts(engine, { drawnHeightAt: (x) => 3 * x }, { holes: false });
    assert.ok(Math.abs(terrain.slopeAt(1, 0) - 71.565) < 0.01);
    const { misses } = auditGLTFSceneContacts(engine);
    assert.equal(misses.length, 2);
    for (const m of misses)
      assert.match(
        m.message,
        /the ground there is 71\.6 degrees steep, past the 60 degrees a contact can be proven on/,
      );
  } finally {
    surfaces.dispose();
    clearMeshSource(node);
  }
});
