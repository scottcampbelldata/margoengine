import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '@margoengine/physics';
import { bindGLTFCollisionSurfaces } from '../dist/physics.js';
import { setPoseSource, clearPoseSource } from '../../shared/pose-source.js';
import { hitsDrawnSolverContact } from '../../shared/posed-overlap.js';

test('an exact solver point can bear at the seam between two material primitives', () => {
  const surface = (positions, order = [0, 1, 2]) => ({
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(order),
    version: () => 0,
  });
  const side = surface([0, 0, 0, 0, -1, 0, 0, 0, 1]);
  const cap = surface([0, 0, 0, 0, 0, 1, 1, 0, 0]);
  const liftedCap = surface([0, 0.0004, 0, 0, 0.0004, 1, 1, 0.0004, 0]);
  const flippedCap = surface(cap.positions, [0, 2, 1]);
  const point = [0, 0, 0.35];
  const down = [0, -1, 0];
  assert.equal(hitsDrawnSolverContact(side, [side, cap], point, down, 0.005), true);
  assert.equal(hitsDrawnSolverContact(side, [side], point, down, 0.005), false);
  assert.equal(hitsDrawnSolverContact(side, [side, liftedCap], point, down, 0.005), false);
  assert.equal(hitsDrawnSolverContact(side, [side, flippedCap], point, down, 0.005), false);
  assert.equal(hitsDrawnSolverContact(side, [side, cap], [0.001, 0, 0.35], down, 0.005), false);
});

test('a facing closed edge certifies the solver point when its ray rounds past the corner', () => {
  const make = (points, order = [0, 1, 2]) => ({
    positions: Float32Array.from(points.flatMap((point) => Array.from(point))),
    indices: Uint32Array.from(order),
    version: () => 0,
  });
  const corner = [1.229522705078125, 3.061000108718872, -0.00210851919837296];
  const side = make([corner, [1.2235185, 2.8651478, 0.002338025], [1.2492193, 3.0600586, 0.01023669]]);
  const top = make([[1.2262777, corner[1], -0.007830942], corner, [1.2379439, corner[1], -0.003556793]]);
  const direction = [-0.00019331602, -0.99997520447, 0.00703698723];
  assert.equal(hitsDrawnSolverContact(side, [side, top], corner, direction, 0.005), true);
  const upturned = make(
    Array.from({ length: 3 }, (_, i) => top.positions.slice(3 * i, 3 * i + 3)),
    [0, 2, 1],
  );
  assert.equal(hitsDrawnSolverContact(side, [side, upturned], corner, direction, 0.005), false);
  const raised = make(
    Array.from({ length: 3 }, (_, i) => [top.positions[3 * i], corner[1] + 0.0004, top.positions[3 * i + 2]]),
  );
  assert.equal(hitsDrawnSolverContact(side, [side, raised], corner, direction, 0.005), false);
});

test('a contact can face either incident triangle at a shared vertex on one primitive', () => {
  const surface = {
    positions: Float32Array.of(0, 0, 0, 0, -1, 0, 0, 0, 1, 1, 0, 0),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    version: () => 0,
  };
  assert.equal(hitsDrawnSolverContact(surface, [surface], [-1e-7, 0, 0], [0, -1, 0], 0.005), true);
  assert.equal(hitsDrawnSolverContact(surface, [surface], [-2e-4, 0, 0], [0, -1, 0], 0.005), false);
  assert.equal(hitsDrawnSolverContact(surface, [surface], [-1e-7, 0, 0], [0, 1, 0], 0.005), false);
});

test('model-authored surface collisions follow the rendered pose, ancestors and openings and reject missing evidence', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const matrix = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const positions = [
    [-1, 0, -1],
    [-1, 0, 1],
    [1, 0, -1],
  ];
  const vertices = new Float32Array(60);
  positions.forEach((p, i) => vertices.set(p, i * 20));
  const part = {
    node: { id: 1, matrix, name: 'support' },
    nodeIndex: 0,
    vertices,
    indices: Uint32Array.of(0, 1, 2),
    definition: {},
  };
  const store = { tick() {}, hidden: [false, false], parents: [-1, 0] };
  const node = { mesh: 0, extensions: { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: 0 } } } } };
  const model = { engine: { store }, asset: { doc: { nodes: [node] } }, primitives: [part] };
  const ray = (x, z) => world.raycast([x, 5, z], [0, -1, 0], { maxDistance: 10 })?.point[1];
  const binding = bindGLTFCollisionSurfaces(model, world);
  try {
    assert.equal(binding.sync(), 1);
    assert.equal(ray(-0.5, -0.5), 0);
    assert.equal(ray(0.75, 0.75), undefined);
    matrix[13] = 1;
    binding.sync();
    assert.equal(ray(-0.5, -0.5), 1);
    store.hidden[0] = true;
    assert.equal(binding.sync(), 0);
    assert.equal(ray(-0.5, -0.5), undefined);
    store.hidden[0] = false;
    part.deformed = {};
    assert.throws(() => binding.sync(), /live skin or morph pose/);
    const posed = vertices.slice();
    for (let i = 1; i < posed.length; i += 20) posed[i] = 2;
    const source = () => ({ vertices: posed, revision: 1 });
    setPoseSource(part, source);
    binding.sync();
    assert.equal(ray(-0.5, -0.5), 3);
    clearPoseSource(part, source);
  } finally {
    binding.dispose();
  }
  delete part.deformed;
  const bad = { ...part, nodeIndex: 1 };
  model.asset.doc.nodes.push({ mesh: 1 });
  model.primitives.push(bad);
  assert.throws(() => bindGLTFCollisionSurfaces(model, world), /authored own-mesh/);
  assert.equal(world.getBodies().length, 0);
});

// KHR_physics_rigid_bodies: a kinematic body has infinite mass and follows its animated node, so a triangle mesh is a
// valid collider for it (a train car's own mesh). Only a dynamic body with a triangle mesh is refused, and one error
// names every refused node so an asset is fixed in one pass.
test('a kinematic own-mesh collider binds and follows its node; dynamic trimesh and filtered colliders are all named', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const vertices = new Float32Array(60);
  [
    [-1, 0, -1],
    [-1, 0, 1],
    [1, 0, -1],
  ].forEach((p, i) => vertices.set(p, i * 20));
  const made = (motion, extra = {}) => ({
    mesh: 0,
    extensions: { KHR_physics_rigid_bodies: { motion, collider: { geometry: { mesh: 0 }, ...extra } } },
  });
  const model = (nodes) => ({
    engine: { store: { tick() {}, hidden: nodes.map(() => false), parents: nodes.map(() => -1) } },
    asset: { doc: { nodes } },
    primitives: nodes.map((_, i) => ({
      node: { id: i, matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1), name: 'car' + i },
      nodeIndex: i,
      vertices,
      indices: Uint32Array.of(0, 1, 2),
      definition: {},
    })),
  });
  const train = model([made({ isKinematic: true })]);
  const binding = bindGLTFCollisionSurfaces(train, world);
  try {
    assert.equal(world.raycast([-0.5, 5, -0.5], [0, -1, 0], { maxDistance: 10 })?.point[1], 0);
    train.primitives[0].node.matrix[13] = 2;
    binding.sync();
    assert.equal(world.raycast([-0.5, 5, -0.5], [0, -1, 0], { maxDistance: 10 })?.point[1], 2);
  } finally {
    binding.dispose();
  }
  const bad = model([
    made({}),
    made({ isKinematic: false }),
    made({ isKinematic: true, linearVelocity: [1, 0, 0] }),
    made({ isKinematic: true }, { collisionFilter: 0 }),
    made({ isKinematic: true }),
  ]);
  assert.throws(
    () => bindGLTFCollisionSurfaces(bad, world),
    (error) =>
      error.code === 'unsupported' &&
      error.message.endsWith(
        'on 4 nodes: car0 (a dynamic motion with a triangle-mesh collider), ' +
          'car1 (a dynamic motion with a triangle-mesh collider), car2 (a kinematic motion with an authored velocity), ' +
          'car3 (a collision filter)',
      ),
  );
  const many = model(Array.from({ length: 23 }, () => made({})));
  assert.throws(
    () => bindGLTFCollisionSurfaces(many, world),
    /on 23 nodes: car0 \(a dynamic motion.* car19 \([^)]*\), and 3 more$/,
  );
  // A node whose collider names another mesh says so, with both indices.
  const other = model([{ mesh: 0, extensions: { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: 4 } } } } }]);
  assert.throws(() => bindGLTFCollisionSurfaces(other, world), /car0 \(collider mesh 4 is not the node's mesh 0\)$/);
  assert.equal(world.getBodies().length, 0);
});
