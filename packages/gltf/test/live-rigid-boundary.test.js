import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import {
  applyGLTFPhysics,
  bindGLTFCollisionSurfaces,
  clayContactSounds,
  verifyGLTFSceneContacts,
} from '../dist/physics.js';
import { Physics } from '@margoengine/physics';
import { composeMatrix } from '@margoengine/math/mat4';
import { checkPhysicalFrame } from '../../../tools/shot/physical-frame.mjs';
import { setMeshSource } from '../../shared/mesh-source.js';
import { verifyScatterContacts } from '@margoengine/scatter/contact-check';

// The frame check takes each package's own verifier, as the render realm passes them (tools/shot/physical-frame.mjs).
const own = { scene: verifyGLTFSceneContacts, scatter: verifyScatterContacts };

const faces = Uint32Array.of(
  0,
  4,
  6,
  0,
  6,
  2,
  1,
  3,
  7,
  1,
  7,
  5,
  0,
  1,
  5,
  0,
  5,
  4,
  2,
  6,
  7,
  2,
  7,
  3,
  0,
  2,
  3,
  0,
  3,
  1,
  4,
  5,
  7,
  4,
  7,
  6,
);
function fixture(toolHeight = 0.101) {
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map(), plugins: new Map() } };
  function box(name, min, max, y, rigid) {
    const id = engine.scene.meshes.size;
    const node = {
      name,
      id,
      check() {},
      position: { x: 0, y, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1),
    };
    engine.store.hidden.push(false);
    engine.store.parents.push(-1);
    engine.scene.meshes.set(id, node);
    const extensions = {
      KHR_physics_rigid_bodies: {
        collider: { geometry: { mesh: 0, ...(rigid ? { convexHull: true } : {}) } },
        ...(rigid ? { motion: { mass: 2, extras: { margo: { ccd: true } } } } : {}),
      },
    };
    const contact = rigid
      ? {
          mode: 'supported',
          samples: [{ primitive: 0, vertex: 0, target: { model: 'bed', node: 0 }, direction: [0, -1, 0] }],
        }
      : { mode: 'fixed' };
    const asset = new GLTFAsset(
      {
        asset: { version: '2.0' },
        nodes: [{ mesh: 0, name, extensions, extras: { margo: { contact } } }],
        meshes: [{ primitives: [{}] }],
        ...(rigid ? {} : { extras: { margo: { worldAnchor: 0 } } }),
      },
      [],
    );
    const vertices = new Float32Array(160);
    for (let i = 0; i < 8; i++)
      vertices.set([i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]], i * 20);
    const part = { node, nodeIndex: 0, vertices, indices: faces, definition: {} };
    const model = { asset, root: { name }, nodes: [node], primitives: [part], engine };
    setMeshSource(node, { model, primitives: [part] });
    return model;
  }
  return {
    engine,
    bed: box('bed', [-1, -0.25, -1], [1, 0, 1], 0, false),
    tool: box('tool', [-0.1, -0.1, -0.1], [0.1, 0.1, 0.1], toolHeight, true),
  };
}

test('frame verification uses the imported rigid hull without adding a second collider', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false });
  const { engine, bed, tool } = fixture();
  const support = bindGLTFCollisionSurfaces(bed, world);
  assert.throws(() => bindGLTFCollisionSurfaces(tool, world), /one live solver body from applyGLTFPhysics/);
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  try {
    const body = dynamics.bodies.get(0);
    const binding = bindGLTFCollisionSurfaces(tool, world);
    try {
      assert.equal(binding.bodies[0], body);
      assert.equal(body.colliders.length, 1);
      assert.equal(verifyGLTFSceneContacts(engine), 2);
      tool.nodes[0].matrix[13] += 0.01;
      assert.throws(() => verifyGLTFSceneContacts(engine), /visible rigid body differs/);
      tool.nodes[0].matrix[13] -= 0.01;
      body.colliders[0].setTranslationWrtParent([0, 0, 0.01]);
      assert.throws(() => verifyGLTFSceneContacts(engine), /Missing live authored rigid boundary/);
    } finally {
      binding.dispose();
    }
    assert.equal(body.valid, true);
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing solver boundary/);
  } finally {
    dynamics.dispose();
    support.dispose();
  }
});

test('a committed rigid pose with an unswept elapsed step cannot certify a picture', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false });
  const { engine, bed, tool } = fixture();
  const support = bindGLTFCollisionSurfaces(bed, world);
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const body = dynamics.bodies.get(0);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  try {
    world.step();
    assert.equal(body.ccdActive, false);
    assert.throws(
      () => verifyGLTFSceneContacts(engine),
      /Missing continuous collision evidence for rigid solver step 1/,
    );
  } finally {
    binding.dispose();
    dynamics.dispose();
    support.dispose();
  }
});

test('a swept step can certify a committed visible rigid pose', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, 0, 0], interpolate: false });
  const { engine, bed, tool } = fixture();
  tool.asset.doc.nodes[0].extensions.KHR_physics_rigid_bodies.motion.linearVelocity = [12, 0, 0];
  const support = bindGLTFCollisionSurfaces(bed, world);
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const body = dynamics.bodies.get(0);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  try {
    world.step();
    assert.equal(body.ccdActive, true);
    tool.nodes[0].matrix[12] = body.position[0];
    assert.equal(verifyGLTFSceneContacts(engine), 2);
    world.stepCount++;
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing live authored rigid boundary or committed pose/);
  } finally {
    binding.dispose();
    dynamics.dispose();
    support.dispose();
  }
});

test('an imported every-step CCD model owns a world with committed solver poses', async () => {
  const { engine, bed, tool } = fixture();
  engine.use = () => {};
  const motion = tool.asset.doc.nodes[0].extensions.KHR_physics_rigid_bodies.motion;
  motion.extras.margo.ccdEveryStep = true;
  const dynamics = await applyGLTFPhysics(tool);
  try {
    assert.equal(dynamics.physics.interpolate, false);
    const support = bindGLTFCollisionSurfaces(bed, dynamics.physics);
    try {
      const binding = bindGLTFCollisionSurfaces(tool, dynamics.physics);
      try {
        assert.equal(verifyGLTFSceneContacts(engine), 2);
      } finally {
        binding.dispose();
      }
    } finally {
      support.dispose();
    }
  } finally {
    dynamics.dispose();
  }

  delete motion.extras.margo.ccdEveryStep;
  const ordinary = await applyGLTFPhysics(tool);
  try {
    assert.equal(ordinary.physics.interpolate, true);
  } finally {
    ordinary.dispose();
  }
});

test('dynamic contact verification tracks an airborne hull and its solver landing', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false, fixedTimestep: 1 / 240 });
  const { engine, bed, tool } = fixture(0.35);
  const authored = tool.asset.doc.nodes[0];
  authored.extras.margo.contact = { mode: 'dynamic' };
  authored.extensions.KHR_physics_rigid_bodies.motion.extras.margo.ccdEveryStep = true;
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const support = bindGLTFCollisionSurfaces(bed, world);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  const body = dynamics.bodies.get(0);
  try {
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing committed sweep coverage/);
    assert.equal(await checkPhysicalFrame(engine, undefined, 0, false, own), 2);
    assert.throws(
      () => checkPhysicalFrame(engine, undefined, world.fixedTimestep, false, own),
      /got 0 steps, expected 1/,
    );
    assert.throws(() => verifyGLTFSceneContacts(engine, NaN), /Invalid physical frame time/);
    let landed = false;
    for (let i = 0; i < 360 && !body.sleeping; i++) {
      world.step();
      composeMatrix(body.position, body.rotation, [1, 1, 1], tool.nodes[0].matrix);
      assert.equal(verifyGLTFSceneContacts(engine, (i + 1) * world.fixedTimestep), 2);
      landed ||= world.contactPairsWith(body.colliders[0]).includes(support.bodies[0].colliders[0]);
    }
    assert.ok(landed, 'the observed drop must reach the actual solver floor');
    assert.ok(body.sleeping, 'the landed body must rest on solver-verified support');
    assert.throws(() => verifyGLTFSceneContacts(engine, 0), /Missing committed sweep coverage/);
    body.colliders[0].setContactSkin(0.03);
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing live authored rigid boundary/);
  } finally {
    binding.dispose();
    support.dispose();
    dynamics.dispose();
  }
});

test('a verified rigid strike may rebound before the next captured pose', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false, fixedTimestep: 1 / 60 });
  const { engine, bed, tool } = fixture(0.25);
  const toolsDoc = tool.asset.doc;
  const actor = toolsDoc.nodes[0];
  actor.extras.margo.contact = { mode: 'dynamic' };
  const rigid = actor.extensions.KHR_physics_rigid_bodies;
  rigid.motion.extras.margo.ccdEveryStep = true;
  rigid.motion.linearVelocity = [0, -12, 0];
  for (const model of [bed, tool]) {
    const doc = model.asset.doc;
    doc.extensions = { KHR_physics_rigid_bodies: { physicsMaterials: [{ restitution: 0.85 }] } };
    doc.nodes[0].extensions.KHR_physics_rigid_bodies.collider.physicsMaterial = 0;
  }
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const support = bindGLTFCollisionSurfaces(bed, world);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  const body = dynamics.bodies.get(0);
  try {
    world.step();
    composeMatrix(body.position, body.rotation, [1, 1, 1], tool.nodes[0].matrix);
    const [hammer, ground] = [body, support.bodies[0]].map((node) => node.colliders[0]);
    assert.ok(body.linearVelocity[1] > 0, 'the actual solver reverses the body after its strike');
    assert.ok(world.contactPairsWith(hammer).includes(ground), 'the committed step witnessed the strike');
    assert.equal(world.contactPair(hammer, ground, 0.005).length, 0, 'the body and ground are apart by capture time');
    assert.equal(verifyGLTFSceneContacts(engine, world.fixedTimestep), 2);
    engine.store.hidden[bed.nodes[0].id] = true;
    assert.throws(() => verifyGLTFSceneContacts(engine, world.fixedTimestep), /Unverified solver contact/);
  } finally {
    binding.dispose();
    support.dispose();
    dynamics.dispose();
  }
});

test('dynamic contact verification requires sweep evidence and rejects an unanchored idle body', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false, gravity: [0, 0, 0] });
  const { engine, bed, tool } = fixture(0.35);
  const authored = tool.asset.doc.nodes[0];
  authored.extras.margo.contact = { mode: 'dynamic' };
  authored.extensions.KHR_physics_rigid_bodies.motion.extras.margo.ccdEveryStep = true;
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const support = bindGLTFCollisionSurfaces(bed, world);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  const body = dynamics.bodies.get(0);
  try {
    world.step();
    assert.throws(() => verifyGLTFSceneContacts(engine), /neither active flight nor verified support/);
    body.ccdEveryStep = false;
    assert.throws(() => verifyGLTFSceneContacts(engine), /Expected a committed swept dynamic body/);
    authored.extras.margo.contact = { mode: 'supported', samples: [] };
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing supported model contact mode/);
    bed.asset.doc.nodes[0].extras.margo.contact = { mode: 'dynamic' };
    assert.throws(() => verifyGLTFSceneContacts(engine), /Expected a committed swept dynamic body for bed/);
  } finally {
    binding.dispose();
    support.dispose();
    dynamics.dispose();
  }
});

test('an imported concave bracket keeps its open slot and verifies at every landing step', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false, fixedTimestep: 1 / 240 });
  const { engine, bed, tool } = fixture(0.35);
  const ring = [
    [-0.1, -0.1],
    [0.1, -0.1],
    [0.1, 0],
    [0, 0],
    [0, 0.1],
    [-0.1, 0.1],
  ];
  const caps = [
    [0, 1, 3],
    [1, 2, 3],
    [0, 3, 5],
    [3, 4, 5],
  ];
  const out = [];
  for (const triangle of caps) out.push(...triangle, ...triangle.map((i) => i + 6).reverse());
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    out.push(i, i + 6, j + 6, i, j + 6, j);
  }
  const part = tool.primitives[0];
  part.vertices = new Float32Array(12 * 20);
  part.indices = Uint32Array.from(out);
  for (let i = 0; i < 12; i++) {
    const [x, z] = ring[i % 6];
    part.vertices.set([x, i < 6 ? -0.1 : 0.1, z], 20 * i);
  }
  const authored = tool.asset.doc.nodes[0];
  authored.extras.margo.contact = { mode: 'dynamic' };
  const rigid = authored.extensions.KHR_physics_rigid_bodies;
  delete rigid.collider.geometry.convexHull;
  rigid.collider.extras = { margo: { decomposition: true } };
  rigid.motion.extras.margo.ccdEveryStep = true;
  rigid.motion.angularVelocity = [0, 0.65, 0];
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const support = bindGLTFCollisionSurfaces(bed, world);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  try {
    const body = dynamics.bodies.get(0);
    const collider = body.colliders[0];
    assert.equal(body.colliders.length, 1);
    assert.equal(collider.shape, 'convexDecomposition');
    assert.equal(
      world.raycastCollider(collider, [0.075, 0.8, 0.075], [0, -1, 0], { maxDistance: 0.7, solid: false }),
      null,
      'the collider should not seal the empty slot',
    );
    assert.ok(world.raycastCollider(collider, [-0.075, 0.8, 0.075], [0, -1, 0], { maxDistance: 0.7, solid: false }));
    assert.equal(verifyGLTFSceneContacts(engine, 0), 2);
    let landed = false;
    for (let i = 0; i < 180; i++) {
      world.step();
      composeMatrix(body.position, body.rotation, [1, 1, 1], tool.nodes[0].matrix);
      assert.ok(Math.abs(body.rotation[1]) > 0, 'the rigid bracket rotates between verified frames');
      assert.equal(verifyGLTFSceneContacts(engine, (i + 1) * world.fixedTimestep), 2);
      landed ||= world.contactPairsWith(collider).includes(support.bodies[0].colliders[0]);
      if (landed) break;
    }
    assert.ok(landed, 'the partly hollow moving body must bear on the real floor');
  } finally {
    binding.dispose();
    support.dispose();
    dynamics.dispose();
  }
});

function authoredPartitionFixture() {
  const { engine, bed, tool } = fixture(0.35);
  const points = [
    [0, 0, 0],
    [0, 0.2, 0],
    [0, 0, 0.2],
    [0.12, 0.2, 0.2],
    [-0.12, 0.2, 0.2],
  ];
  const positive = [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [2, 0, 3],
  ];
  const negative = [
    [0, 1, 2],
    [1, 0, 4],
    [2, 1, 4],
    [0, 2, 4],
  ];
  const outside = [...positive.slice(1), ...negative.slice(1)];
  const doc = structuredClone(tool.asset.doc);
  const buffers = [];
  doc.accessors = [];
  doc.bufferViews = [];
  function accessor(values, type, componentType, count) {
    const buffer = buffers.push(values.buffer) - 1;
    const bufferView = doc.bufferViews.push({ buffer, byteLength: values.byteLength }) - 1;
    return doc.accessors.push({ bufferView, componentType, type, count }) - 1;
  }
  function mesh(vertices, triangles) {
    return {
      primitives: [
        {
          attributes: { POSITION: accessor(Float32Array.from(vertices.flat()), 'VEC3', 5126, vertices.length) },
          indices: accessor(Uint16Array.from(triangles.flat()), 'SCALAR', 5123, triangles.length * 3),
        },
      ],
    };
  }
  doc.meshes = [
    mesh(points, outside),
    mesh(points.slice(0, 4), positive),
    mesh(
      [...points.slice(0, 3), points[4]],
      negative.map((face) => face.map((index) => (index === 4 ? 3 : index))),
    ),
  ];
  doc.buffers = buffers.map((buffer) => ({ byteLength: buffer.byteLength }));
  const node = doc.nodes[0];
  node.extras.margo.contact = { mode: 'dynamic' };
  const rigid = node.extensions.KHR_physics_rigid_bodies;
  rigid.collider = { geometry: { mesh: 0 }, extras: { margo: { decomposition: true, convexParts: [1, 2] } } };
  rigid.motion.extras.margo.ccdEveryStep = true;
  rigid.motion.angularVelocity = [0, 0.25, 0];
  tool.asset = new GLTFAsset(doc, buffers);
  const part = tool.primitives[0];
  part.vertices = new Float32Array(points.length * 20);
  for (const [i, point] of points.entries()) part.vertices.set(point, i * 20);
  part.indices = Uint32Array.from(outside.flat());
  return { engine, bed, tool, metadata: rigid.collider.extras.margo, buffers };
}

test('authored convex parts keep an open concavity while running verified solver motion', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false, fixedTimestep: 1 / 240 });
  const { engine, bed, tool } = authoredPartitionFixture();
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const support = bindGLTFCollisionSurfaces(bed, world);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  try {
    const body = dynamics.bodies.get(0),
      collider = body.colliders[0];
    assert.equal(collider.shape, 'convexDecomposition');
    assert.equal(
      world.raycastCollider(collider, [0, 0.6, 0.17], [0, -1, 0], { maxDistance: 0.16, solid: false }),
      null,
    );
    assert.ok(world.raycastCollider(collider, [0.1, 0.6, 0.17], [0, -1, 0], { maxDistance: 0.16, solid: false }));
    assert.equal(verifyGLTFSceneContacts(engine, 0), 2);
    let priorDistances = [];
    const forget = world.on('beforestep', () => {
      priorDistances = [];
    });
    const stop = world.observeContactGeometry(collider, ({ points }) =>
      priorDistances.push(...points.map((point) => point.distance)),
    );
    let landed = false;
    for (let i = 0; i < 180 && !landed; i++) {
      world.step();
      composeMatrix(body.position, body.rotation, [1, 1, 1], tool.nodes[0].matrix);
      assert.equal(verifyGLTFSceneContacts(engine, (i + 1) * world.fixedTimestep), 2);
      landed = world.contactPairsWith(collider).includes(support.bodies[0].colliders[0]);
    }
    assert.ok(landed);
    assert.ok(
      priorDistances.length && priorDistances.every((distance) => distance > 0.005),
      'the first committed contact closes a gap that was open before integration',
    );
    assert.ok(Math.abs(body.rotation[1]) > 0);
    stop();
    forget();
  } finally {
    binding.dispose();
    support.dispose();
    dynamics.dispose();
  }
});

test('authored convex parts reject missing cells, altered positions and reversed winding', async () => {
  await Physics.load();
  using world = new Physics(null);
  const missing = authoredPartitionFixture();
  missing.metadata.convexParts.pop();
  await assert.rejects(applyGLTFPhysics(missing.tool, { physics: world }), /exactly the drawn exterior/);
  const shifted = authoredPartitionFixture();
  new Float32Array(shifted.buffers[2])[9] += 0.001;
  await assert.rejects(applyGLTFPhysics(shifted.tool, { physics: world }), /exactly the drawn exterior/);
  const reversed = authoredPartitionFixture();
  const winding = new Uint16Array(reversed.buffers[3]);
  for (let i = 0; i < winding.length; i += 3) [winding[i + 1], winding[i + 2]] = [winding[i + 2], winding[i + 1]];
  await assert.rejects(applyGLTFPhysics(reversed.tool, { physics: world }), /outward-wound convex solid/);
  const repeated = authoredPartitionFixture();
  repeated.metadata.convexParts[1] = 1;
  await assert.rejects(applyGLTFPhysics(repeated.tool, { physics: world }), /distinct cell meshes/);
});

test('dynamic contact verification rejects a solver collision with an undrawn collider', async () => {
  await Physics.load();
  using world = new Physics(null, { interpolate: false, fixedTimestep: 1 / 240 });
  const { engine, bed, tool } = fixture(0.35);
  const authored = tool.asset.doc.nodes[0];
  authored.extras.margo.contact = { mode: 'dynamic' };
  authored.extensions.KHR_physics_rigid_bodies.motion.extras.margo.ccdEveryStep = true;
  const dynamics = await applyGLTFPhysics(tool, { physics: world });
  const support = bindGLTFCollisionSurfaces(bed, world);
  const binding = bindGLTFCollisionSurfaces(tool, world);
  const body = dynamics.bodies.get(0);
  const platform = world.addBody(null, {
    type: 'fixed',
    position: [0, 0.14, 0],
    colliders: { shape: 'box', halfExtents: [1, 0.02, 1] },
  });
  try {
    for (let i = 0; i < 140; i++) {
      world.step();
      composeMatrix(body.position, body.rotation, [1, 1, 1], tool.nodes[0].matrix);
      if (world.contactPairsWith(body.colliders[0]).includes(platform.colliders[0])) {
        assert.throws(() => verifyGLTFSceneContacts(engine), /Unverified solver contact for tool/);
        return;
      }
    }
    assert.fail('the falling body never reached the undrawn platform');
  } finally {
    binding.dispose();
    support.dispose();
    dynamics.dispose();
  }
});

test('authored granular glTF drives the same swept body and takes its reaction from the material points', async () => {
  await Physics.load();
  const { engine, bed, tool } = fixture(0.27);
  bed.nodes[0].matrix[13] = -0.21;
  const plugins = new Map();
  engine.use = (plugin) => {
    plugins.set(plugin.name, plugin);
    plugin.setup(engine);
  };
  engine.removePlugin = (name) => {
    const plugin = plugins.get(name);
    plugins.delete(name);
    plugin.dispose();
  };
  const mesh = tool.nodes[0];
  mesh.setPosition = ([x, y, z]) => {
    mesh.position = { x, y, z };
    return mesh;
  };
  mesh.setQuaternion = (rotation) => {
    composeMatrix(Object.values(mesh.position), rotation, [1, 1, 1], mesh.matrix);
    return mesh;
  };
  const authored = tool.asset.doc.nodes[0];
  authored.extras.margo.contact = { mode: 'dynamic' };
  authored.extensions.KHR_physics_rigid_bodies.motion.extras.margo.ccdEveryStep = true;
  tool.asset.doc.extras = {
    margo: {
      granular: {
        position: 0,
        volume: 1,
        contacts: [0],
        spacing: 0.09,
        floor: -0.1,
        rate: 4,
        materials: [{ kind: 'clay', density: 1700, clay: { strength: 320 } }],
      },
    },
  };
  const positions = [],
    volumes = [];
  for (let x = -4; x <= 4; x++)
    for (let y = 0; y < 4; y++)
      for (let z = -4; z <= 4; z++) {
        positions.push(x * 0.045, y * 0.045 - 0.056, z * 0.045);
        volumes.push(0.045 ** 3);
      }
  tool.asset.accessor = (index) => Float32Array.from(index === 0 ? positions : volumes);
  using external = new Physics(null);
  await assert.rejects(applyGLTFPhysics(tool, { physics: external }), /caller-owned rigid world/);
  const dynamics = await applyGLTFPhysics(tool);
  const support = bindGLTFCollisionSurfaces(bed, dynamics.physics);
  const moving = bindGLTFCollisionSurfaces(tool, dynamics.physics);
  try {
    const actor = dynamics.bodies.get(0);
    const [plugin] = plugins.values();
    const start = actor.position[1];
    for (let i = 0; i < 16; i++) {
      plugin.onPreUpdate(1 / 60);
      assert.equal(await checkPhysicalFrame(engine, undefined, (i + 1) / 60, false, own), 2);
    }
    assert.equal(dynamics.physics.stepCount, 16 * 2 ** 4);
    assert.ok(actor.position[1] < start);
    assert.equal(tool.nodes[0].position.y, actor.position[1]);
    assert.ok(dynamics.granular.contactImpulse(0).total.linear[1] > 0);
    const count = dynamics.physics.stepCount;
    plugin.onPreUpdate(0);
    assert.equal(dynamics.physics.stepCount, count);
  } finally {
    moving.dispose();
    support.dispose();
    dynamics.dispose();
  }
  assert.equal(plugins.size, 0);
});

function clayTool() {
  const { engine, bed, tool } = fixture(0.24);
  const plugins = new Map();
  engine.use = (plugin) => {
    plugins.set(plugin.name, plugin);
    plugin.setup(engine);
  };
  engine.removePlugin = (name) => {
    const plugin = plugins.get(name);
    plugins.delete(name);
    plugin.dispose?.();
  };
  const mesh = tool.nodes[0];
  mesh.setPosition = ([x, y, z]) => {
    mesh.position = { x, y, z };
    return mesh;
  };
  mesh.setQuaternion = (rotation) => {
    composeMatrix(Object.values(mesh.position), rotation, [1, 1, 1], mesh.matrix);
    return mesh;
  };
  const authored = tool.asset.doc.nodes[0];
  authored.extras.margo.contact = { mode: 'dynamic' };
  const motion = authored.extensions.KHR_physics_rigid_bodies.motion;
  motion.linearVelocity = [0, -1, 0];
  motion.extras.margo.ccdEveryStep = true;
  const clay = {
    elevations: 0,
    contacts: [0],
    rate: 4,
    terrain: { columns: 25, rows: 25, width: 0.6, depth: 0.6 },
    material: { strength: 220, gradient: 800, density: 1700, waterDensity: 0 },
  };
  tool.asset.doc.extras = { margo: { clay } };
  tool.asset.accessor = () => new Float32Array(26 * 26);
  return { engine, bed, tool, plugins, clay };
}

test('authored clay glTF shares its yielded bed and contact force with the committed rigid pose', async () => {
  const { engine, bed, tool, plugins } = clayTool();
  bed.nodes[0].matrix[13] = -0.3;
  tool.asset.accessor = () => new Float32Array(1);
  await assert.rejects(applyGLTFPhysics(tool), /bed profile length/);
  tool.asset.accessor = () => new Float32Array(26 * 26);

  const dynamics = await applyGLTFPhysics(tool);
  const support = bindGLTFCollisionSurfaces(bed, dynamics.physics);
  const moving = bindGLTFCollisionSurfaces(tool, dynamics.physics);
  try {
    const actor = dynamics.bodies.get(0);
    const [driver] = plugins.values();
    let maximumReaction = 0;
    for (let frame = 1; frame <= 18; frame++) {
      driver.onPreUpdate(1 / 60);
      assert.equal(await checkPhysicalFrame(engine, undefined, frame / 60, false, own), 2);
      maximumReaction = Math.max(maximumReaction, dynamics.clay.soil.read(actor.row).force[1]);
    }
    assert.equal(dynamics.physics.stepCount, 18 * 2 ** 4);
    assert.equal(tool.nodes[0].position.y, actor.position[1]);
    assert.ok(actor.position[1] < 0.1 && maximumReaction > 20);
    assert.ok(dynamics.clay.soil.budget().removed > 0);
    assert.ok(dynamics.clay.bed.elevations().some((height) => height < 0));
  } finally {
    moving.dispose();
    support.dispose();
    dynamics.dispose();
  }
  assert.equal(plugins.size, 0);
});

test('authored clay rigid sound uses the very step that moves the visible model', async () => {
  const run = async (audible) => {
    const { engine, bed, tool, plugins, clay } = clayTool();
    bed.nodes[0].matrix[13] = 0.026;
    if (audible) clay.sound = { emitters: [{ node: 0, material: 'wood' }], historySeconds: 0.5 };
    const dynamics = await applyGLTFPhysics(tool);
    const support = bindGLTFCollisionSurfaces(bed, dynamics.physics);
    const moving = bindGLTFCollisionSurfaces(tool, dynamics.physics);
    const actor = dynamics.bodies.get(0),
      poses = [];
    let firstStrike;
    const stop = dynamics.physics.on('afterstep', () => poses.push([...actor.pose]));
    const stopContact = dynamics.physics.on('contactforce', ({ bodyA, bodyB, impulse }) => {
      if ((bodyA === actor || bodyB === actor) && impulse > 0.05) firstStrike ??= dynamics.physics.stepCount;
    });
    try {
      assert.deepEqual(clayContactSounds(engine), audible ? [dynamics.claySound] : []);
      const [driver] = plugins.values();
      for (let frame = 1; frame <= 15; frame++) {
        driver.onPreUpdate(1 / 60);
        assert.equal(await checkPhysicalFrame(engine, undefined, frame / 60, false, own), 2);
      }
      assert.ok(firstStrike > 1 && firstStrike < poses.length);
      return { poses, firstStrike, block: dynamics.claySound?.copySince(0) };
    } finally {
      stop();
      stopContact();
      moving.dispose();
      support.dispose();
      dynamics.dispose();
      assert.deepEqual(clayContactSounds(engine), []);
    }
  };
  const silent = await run(false);
  const audible = await run(true);
  assert.equal(silent.block, undefined);
  assert.deepEqual(audible.poses, silent.poses);
  assert.equal(audible.firstStrike, silent.firstStrike);
  assert.equal(audible.block?.sampleRate, 48000);
  assert.equal(audible.block.firstSample, 0);
  assert.equal(audible.block.samples.length, 12000);
  const soundAt = audible.block.samples.findIndex((sample) => Math.abs(sample) > 0.002);
  const impactAt = (audible.firstStrike - 1) * 50;
  assert.ok(soundAt >= impactAt && soundAt < impactAt + 100, `acoustic onset ${soundAt}, contact ${impactAt}`);
});
