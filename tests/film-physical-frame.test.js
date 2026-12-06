import test from 'node:test';
import assert from 'node:assert/strict';
import { Physics } from '@margoengine/physics';
import { bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '@margoengine/gltf/physics';
import { PBRInstances } from '@margoengine/gltf/pbr-instancing';
import { composeMatrix } from '@margoengine/math/mat4';
import { setMeshSource, clearMeshSource } from '../packages/shared/mesh-source.js';
import { verifyScatterContacts } from '@margoengine/scatter/contact-check';
import { checkPhysicalFrame as checkFrame } from '../tools/shot/physical-frame.mjs';
// The tool's own references to the package verifiers, as the render realm imports them.
const checkPhysicalFrame = (engine) =>
  checkFrame(engine, undefined, undefined, false, { scene: verifyGLTFSceneContacts, scatter: verifyScatterContacts });

test('engine checks actual posed support every frame and refuses hovering, penetration and absent boundaries', async () => {
  await Physics.load();
  using physics = new Physics(null);
  const engine = {
    store: { hidden: [false, false], parents: [-1, -1], tick() {} },
    scene: { meshes: new Map(), plugins: new Map() },
  };
  const model = {
    engine,
    root: { name: 'room' },
    asset: { doc: { nodes: [], extras: { margo: { worldAnchor: 0 } } } },
    primitives: [],
  };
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
    model.asset.doc.extensions = {
      KHR_physics_rigid_bodies: {
        physicsMaterials: [{ staticFriction: 0.35, dynamicFriction: 0.35, restitution: 0.4 }],
      },
    };
    const collider = model.asset.doc.nodes[0].extensions.KHR_physics_rigid_bodies.collider;
    collider.physicsMaterial = 1;
    assert.throws(() => bindGLTFCollisionSurfaces(model, physics), /physicsMaterial/);
    collider.physicsMaterial = 0;
    const binding = bindGLTFCollisionSurfaces(model, physics);
    try {
      assert.ok(Math.abs(binding.bodies[0].colliders[0].friction() - 0.35) < 1e-6);
      assert.ok(Math.abs(binding.bodies[0].colliders[0].restitution() - 0.4) < 1e-6);
      assert.equal(await checkPhysicalFrame(engine), 2);
      const foot = model.primitives[1].node;
      // Vertex zero stays on its named support while the other two rotate through the sheet.
      foot.matrix[1] = 0.2;
      foot.matrix[5] = 1;
      foot.matrix[9] = -0.2;
      assert.throws(() => checkPhysicalFrame(engine), /Posed surfaces interpenetrate/);
      foot.matrix[1] = 0;
      foot.matrix[9] = 0;
      assert.equal(await checkPhysicalFrame(engine), 2);
      for (const displacement of [0.012, -0.012]) {
        foot.matrix[13] = displacement;
        assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact/);
      }
      foot.matrix[13] = 0;
      assert.equal(await checkPhysicalFrame(engine), 2);
      model.asset.doc.nodes[1].extras.margo.contact = { mode: 'fixed' };
      assert.throws(() => checkPhysicalFrame(engine), /fixed object must be/);
      delete model.asset.doc.nodes[1].extras.margo.contact;
      assert.throws(() => checkPhysicalFrame(engine), /Missing supported model contact mode/);
    } finally {
      binding.dispose();
    }
  } finally {
    for (const n of engine.scene.meshes.values()) clearMeshSource(n);
  }
});
test('solver detects a component entirely enclosed by a closed shell', async () => {
  const { verifyPosedOverlap } = await import('../packages/shared/posed-overlap.js');
  await Physics.load();
  using physics = new Physics(null);
  const indices = Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);
  const bodies = new Map();
  for (const [name, length, offset] of [
    ['housing', 1, 0],
    ['finger', 0.08, 0.1],
  ]) {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], (x) => x * length + offset);
    const body = physics.addBody(null, {
      type: 'fixed',
      colliders: { shape: 'trimesh', vertices: positions, indices, oriented: true },
    });
    bodies.set(body, { name, record: { body, physics, positions, indices, closed: true, version: () => 0 } });
  }
  assert.throws(() => verifyPosedOverlap(bodies), /Posed surfaces interpenetrate/);
});

test('a thin distant wall is checked with complete signed BVH crossings instead of a scene-wide solid angle', async (t) => {
  const { verifyPosedOverlap } = await import('../packages/shared/posed-overlap.js');
  const { MeshBVH } = await import('@margoengine/bvh');
  const rays = t.mock.method(MeshBVH.prototype, 'raycast');
  await Physics.load();
  using physics = new Physics(null);
  const boxTriangles = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ];
  function closedBoxes(name, boxes) {
    const xyz = [],
      triangles = [];
    for (const [centre, half] of boxes) {
      const base = xyz.length / 3;
      for (const corner of [
        [-1, -1, -1],
        [1, -1, -1],
        [1, 1, -1],
        [-1, 1, -1],
        [-1, -1, 1],
        [1, -1, 1],
        [1, 1, 1],
        [-1, 1, 1],
      ])
        xyz.push(...corner.map((sign, axis) => centre[axis] + sign * half[axis]));
      triangles.push(...boxTriangles.map((index) => index + base));
    }
    const positions = Float32Array.from(xyz),
      indices = Uint32Array.from(triangles);
    const body = physics.addBody(null, {
      type: 'fixed',
      colliders: { shape: 'trimesh', vertices: positions, indices, oriented: true },
    });
    return [body, { name, record: { body, physics, positions, indices, closed: true, version: () => 0 } }];
  }
  const shell = closedBoxes('separated walls', [
    [
      [0, -0.31, 0],
      [0.8, 0.05, 0.8],
    ],
    [
      [0, 0.3, 0],
      [0.8, 0.00002, 0.8],
    ],
  ]);
  const gap = closedBoxes('part in gap', [
    [
      [0, 0, 0],
      [0.02, 0.02, 0.02],
    ],
  ]);
  assert.doesNotThrow(() => verifyPosedOverlap(new Map([shell, gap])));
  assert.ok(
    rays.mock.calls.some(
      ({ result }) =>
        result.length === 2 &&
        result[0].frontFace &&
        !result[1].frontFace &&
        result[1].distance - result[0].distance < 0.001,
    ),
    'the ray sees both faces of the thin wall without merging them or advancing past the exit',
  );
  const buried = closedBoxes('part inside lower wall', [
    [
      [0, -0.31, 0],
      [0.02, 0.02, 0.02],
    ],
  ]);
  assert.throws(() => verifyPosedOverlap(new Map([shell, buried])), /surfaces interpenetrate/);
});
test('each authored glTF instance has its own posed support witness and solver boundary', async () => {
  await Physics.load();
  using physics = new Physics(null);
  const engine = {
    store: { hidden: [false, false], parents: [-1, -1], tick() {} },
    scene: { meshes: new Map(), plugins: new Map() },
  };
  const model = {
    engine,
    root: { name: 'room' },
    asset: { doc: { nodes: [], extras: { margo: { worldAnchor: 0 } } } },
    primitives: [],
  };
  const matrix = (x, y = 0) => composeMatrix([x, y, 0], [0, 0, 0, 1], [1, 1, 1], new Float32Array(16));
  const instances = new PBRInstances(2);
  instances.setMatrixAt(1, matrix(1, 0.012));
  for (const [i, name] of ['floor', 'foot'].entries()) {
    const node = { name, id: i, matrix: matrix(i ? 0.5 : 0) };
    const vertices = new Float32Array(80);
    for (const [j, [x, z]] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ].entries())
      vertices.set([x * (i ? 0.25 : 4), 0, z * (i ? 0.25 : 4)], j * 20);
    const part = { node, nodeIndex: i, vertices, indices: Uint32Array.of(0, 1, 2, 1, 3, 2), definition: {} };
    const extensions = { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: i } } } };
    if (i) {
      part.instances = instances;
      extensions.EXT_mesh_gpu_instancing = { attributes: { TRANSLATION: 0 } };
    }
    model.asset.doc.nodes.push({
      name,
      mesh: i,
      extensions,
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
    const raised = bindGLTFCollisionSurfaces(model, physics);
    try {
      assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact.*foot.*instance 1/);
    } finally {
      raised.dispose();
    }
    instances.setMatrixAt(1, matrix(1));
    const binding = bindGLTFCollisionSurfaces(model, physics);
    try {
      assert.equal(binding.bodies.length, 3);
      assert.equal(await checkPhysicalFrame(engine), 3);
      assert.ok(Math.abs(binding.bodies[2].colliders[0].aabb().min[0] - 1.25) < 1e-5);
      model.primitives[1].node.matrix[13] = 0.02;
      assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact.*foot.*instance 0/);
      model.primitives[1].node.matrix[13] = 0;
      instances.count = 1;
      assert.throws(() => checkPhysicalFrame(engine), /authored instances changed/);
    } finally {
      binding.dispose();
    }
  } finally {
    for (const node of engine.scene.meshes.values()) clearMeshSource(node);
  }
});
test('a floor tessellation edge grazing a resting closed component is valid contact', async () => {
  const { verifyPosedOverlap } = await import('../packages/shared/posed-overlap.js');
  await Physics.load();
  using physics = new Physics(null);
  const bodies = new Map();
  for (const [name, xyz, faces, closed] of [
    ['floor', [-3, 0, -3, -3, 0, 3, 3, 0, -3, 3, 0, 3], [0, 1, 2, 1, 3, 2], false],
    ['component', [-0.5, 0, -0.4, -0.5, 0, 0.5, 0.5, 0, -0.4, 0, 1, 0], [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3], true],
  ]) {
    const indices = Uint32Array.from(faces),
      positions = Float32Array.from(xyz);
    const body = physics.addBody(null, {
      type: 'fixed',
      colliders: { shape: 'trimesh', vertices: positions, indices, oriented: closed, fixInternalEdges: true },
    });
    bodies.set(body, { name, record: { body, physics, positions, indices, closed, version: () => 0 } });
  }
  assert.doesNotThrow(() => verifyPosedOverlap(bodies));
});

test('a ray meeting a numbered mesh vertex checks its incident faces and accepts point contact', async () => {
  const { verifyPosedOverlap } = await import('../packages/shared/posed-overlap.js');
  await Physics.load();
  using physics = new Physics(null);
  const bodies = new Map();
  for (const [name, points, faces] of [
    ['deck', [-2, 0, 0, 2, 0, 0, 0, 0, 2], [0, 1, 2]],
    ['upright', [0, 1, -1, 0, 1, 1, 0, 0, 0], [2, 0, 1]],
  ]) {
    const positions = Float32Array.from(points),
      indices = Uint32Array.from(faces);
    const body = physics.addBody(null, {
      type: 'fixed',
      colliders: { shape: 'trimesh', vertices: positions, indices },
    });
    bodies.set(body, { name, record: { body, physics, positions, indices, closed: false, version: () => 0 } });
  }
  const upright = [...bodies.keys()][1];
  const hit = physics.raycastCollider(upright.colliders[0], [-1, 0, 0], [1, 0, 0], { solid: false });
  assert.equal(hit.featureType, 'vertex');
  assert.equal(hit.featureId, 2);
  assert.doesNotThrow(() => verifyPosedOverlap(bodies));
});

test('a detailed sheet meets a support at its edge and detects a crossing after a pose change', async () => {
  const { verifyPosedOverlap } = await import('../packages/shared/posed-overlap.js');
  await Physics.load();
  using physics = new Physics(null);
  const points = [],
    triangles = [],
    n = 48;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) points.push(i / n, 0, j / n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const k = i * (n + 1) + j;
      triangles.push(k, k + 1, k + n + 1, k + 1, k + n + 2, k + n + 1);
    }
  const bodies = new Map();
  let version = 0;
  function add(name, vertices, faces) {
    const positions = Float32Array.from(vertices),
      indices = Uint32Array.from(faces);
    const body = physics.addBody(null, {
      type: 'fixed',
      colliders: { shape: 'trimesh', vertices: positions, indices, deformable: true },
    });
    bodies.set(body, { name, record: { physics, positions, indices, body, closed: false, version: () => version } });
    return { body, positions };
  }
  add('sheet', points, triangles);
  const tab = add('tab', [0.211, 0, 0.253, 0.474, 0, 0.458, 0.342, 0.5, 0.301], [0, 1, 2]);
  assert.doesNotThrow(() => verifyPosedOverlap(bodies));
  tab.positions[1] = -0.25;
  tab.body.colliders[0].setVertices(tab.positions, { now: true });
  version++;
  assert.throws(() => verifyPosedOverlap(bodies), /interpenetrate/);
});
