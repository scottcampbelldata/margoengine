import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { applyGLTFPhysics, bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '../dist/physics.js';
import { Physics } from '@margoengine/physics';
import { setMeshSource } from '../../shared/mesh-source.js';

const faces = Uint32Array.of(0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4,
  2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6);
function fixture() {
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  function box(name, min, max, y, rigid) {
    const id = engine.scene.meshes.size;
    const node = {
      name, id, check() {},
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
      ? { mode: 'supported', samples: [{ primitive: 0, vertex: 0, target: { model: 'bed', node: 0 }, direction: [0, -1, 0] }] }
      : { mode: 'fixed' };
    const asset = new GLTFAsset({
      asset: { version: '2.0' },
      nodes: [{ mesh: 0, name, extensions, extras: { margo: { contact } } }],
      meshes: [{ primitives: [{}] }],
      ...(rigid ? {} : { extras: { margo: { worldAnchor: 0 } } }),
    }, []);
    const vertices = new Float32Array(160);
    for (let i = 0; i < 8; i++) vertices.set([i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]], i * 20);
    const part = { node, nodeIndex: 0, vertices, indices: faces, definition: {} };
    const model = { asset, root: { name }, nodes: [node], primitives: [part], engine };
    setMeshSource(node, { model, primitives: [part] });
    return model;
  }
  return {
    engine,
    bed: box('bed', [-1, -.25, -1], [1, 0, 1], 0, false),
    tool: box('tool', [-.1, -.1, -.1], [.1, .1, .1], .101, true),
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
      tool.nodes[0].matrix[13] += .01;
      assert.throws(() => verifyGLTFSceneContacts(engine), /visible rigid body differs/);
      tool.nodes[0].matrix[13] -= .01;
      body.colliders[0].setTranslationWrtParent([0, 0, .01]);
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
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing continuous collision evidence for rigid solver step 1/);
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
