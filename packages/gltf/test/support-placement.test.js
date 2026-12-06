import assert from 'node:assert/strict';
import test from 'node:test';
import { axisAngleToQuaternion, rotateByQuaternion } from '@margoengine/math/quat';
import { Physics } from '@margoengine/physics';
import { bindGLTFCollisionSurfaces, placeGLTFOnSupport, verifyGLTFSupport } from '@margoengine/gltf/physics';
import { setMeshSource } from '../../shared/mesh-source.js';
import { setPoseSource } from '../../shared/pose-source.js';

const identity = () => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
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
function vertices(min, max) {
  const out = new Float32Array(160);
  for (let i = 0; i < 8; i++)
    out.set([i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]], i * 20);
  return out;
}

function room(physics) {
  const scene = { meshes: new Map() };
  const store = {
    hidden: [],
    parents: [],
    tick() {
      for (const [id, mesh] of scene.meshes) {
        const parent = scene.meshes.get(this.parents[id]);
        const { x, y, z } = mesh.position;
        mesh.matrix[0] = parent?.matrix[0] ?? mesh.scale;
        mesh.matrix[5] = parent?.matrix[5] ?? mesh.scale;
        mesh.matrix[10] = parent?.matrix[10] ?? mesh.scale;
        mesh.matrix[12] = (parent?.matrix[12] ?? 0) + x * mesh.matrix[0];
        mesh.matrix[13] = (parent?.matrix[13] ?? 0) + y * mesh.matrix[5];
        mesh.matrix[14] = (parent?.matrix[14] ?? 0) + z * mesh.matrix[10];
      }
    },
  };
  const engine = { store, scene };
  function node(name, parent = -1) {
    const id = scene.meshes.size;
    const mesh = {
      id,
      scene,
      name,
      matrix: identity(),
      scale: 1,
      position: { x: 0, y: 0, z: 0 },
      setPosition([x, y, z]) {
        this.position = { x, y, z };
      },
    };
    scene.meshes.set(id, mesh);
    store.parents.push(parent);
    store.hidden.push(false);
    return mesh;
  }
  function model(name, boxes, position = [0, 0, 0], parent = -1) {
    const root = node(name, parent);
    root.setPosition(position);
    const asset = {
      doc: {
        nodes: boxes.map((_, mesh) => ({
          mesh,
          extensions: { KHR_physics_rigid_bodies: { collider: { geometry: { mesh } } } },
        })),
      },
    };
    const primitives = boxes.map(([name, min, max], nodeIndex) => ({
      node: node(name, root.id),
      nodeIndex,
      vertices: vertices(min, max),
      indices: faces,
      definition: {},
    }));
    const result = { root, asset, engine, primitives };
    for (const part of primitives) setMeshSource(part.node, { model: result, primitives: [part] });
    const binding = bindGLTFCollisionSurfaces(result, physics);
    return { model: result, ...binding, colliders: binding.bodies.map((body) => body.colliders[0]) };
  }
  return { model, node, scene };
}

test('actual glTF surfaces seat and ground a posed model, and reject floating and underside poses', async () => {
  await Physics.load();
  using physics = new Physics(null);
  const { model, node } = room(physics);
  const floor = model('room', [['floor', [-3, -0.2, -3], [3, 0, 3]]]);
  const chair = model('chair', [['seat', [-0.49, 0.45, -0.51], [0.49, 0.55, 0.51]]]);
  const frame = node('scaled frame');
  frame.scale = 2;
  const person = model('person', [['pelvis', [-0.15, 0, -0.15], [0.15, 0.22, 0.15]]], [0, 0.4, 0], frame.id);
  const seat = chair.colliders[0],
    options = { loadBearing: person.colliders };
  assert.throws(() => verifyGLTFSupport(person.model, seat, options), /No load-bearing contact/);
  assert.throws(
    () => placeGLTFOnSupport(person.model, seat, { ...options, maxDistance: 0.1 }),
    /No load-bearing contact/,
  );
  const placed = placeGLTFOnSupport(person.model, seat, options);
  assert.ok(Math.abs(placed.distance - 0.25) < 0.00001, placed.distance.toString());
  assert.ok(Math.abs(person.model.root.position.y - 0.275) < 0.00001);
  assert.ok(verifyGLTFSupport(person.model, seat, options).distance <= 0.0005);
  person.model.root.setPosition([0, 0.005, 0]); // entirely below, touching the underside
  assert.throws(() => verifyGLTFSupport(person.model, seat, options), /No load-bearing contact/);
  person.model.root.setPosition([1, 0.14, 0]);
  assert.ok(Math.abs(placeGLTFOnSupport(person.model, floor.colliders[0], options).distance - 0.28) < 0.00001);
  assert.ok(Math.abs(person.model.root.position.y) < 0.00001);
});

test('support placement sweeps the whole person and rejects current posed arm intersections', async () => {
  await Physics.load();
  using physics = new Physics(null);
  const { model } = room(physics);
  const chair = model('chair', [['seat', [-0.3, 0.45, -0.3], [0.3, 0.55, 0.3]]]);
  const sill = model('opening', [['sill', [0.55, 0.76, -0.2], [0.75, 0.78, 0.2]]]);
  const person = model(
    'person',
    [
      ['pelvis', [-0.13, 0, -0.15], [0.13, 0.2, 0.15]],
      ['arm', [0.32, 0.14, -0.05], [0.66, 0.19, 0.05]],
    ],
    [0, 0.93, 0],
  );
  const seat = chair.colliders[0],
    options = { loadBearing: [person.colliders[0]] };
  assert.throws(() => placeGLTFOnSupport(person.model, seat, options), /blocked by sill/);
  assert.equal(person.model.root.position.y, 0.93);
  sill.model.root.setPosition([0, 0, 1]);
  placeGLTFOnSupport(person.model, seat, options);
  assert.doesNotThrow(() => verifyGLTFSupport(person.model, seat, options));
  model('compartment', [['wall', [0.83, 0, -0.4], [0.834, 2, 0.4]]]);
  const arm = person.model.primitives[1];
  arm.deformed = {};
  setPoseSource(arm, () => ({ revision: 1, vertices: vertices([0.32, 0.14, -0.05], [0.99, 0.19, 0.05]) }));
  assert.throws(
    () => verifyGLTFSupport(person.model, seat, options),
    /Posed surfaces interpenetrate.*arm|Posed surfaces interpenetrate.*wall/,
  );
  setPoseSource(arm, () => ({ revision: 2, vertices: vertices([0.831, 0.14, -0.05], [0.833, 0.19, 0.05]) }));
  assert.throws(() => verifyGLTFSupport(person.model, seat, options), /Posed surfaces interpenetrate/);
  setPoseSource(arm, () => ({ revision: 3, vertices: arm.vertices }));
  assert.doesNotThrow(() => verifyGLTFSupport(person.model, seat, options));
  sill.dispose();
  assert.throws(() => verifyGLTFSupport(person.model, seat, options), /Missing solver boundary for sill/);
});

test('a thin obstacle before support cannot be crossed within the resting contact tolerance', async () => {
  await Physics.load();
  using physics = new Physics(null);
  const { model } = room(physics);
  const chair = model('chair', [['seat', [-0.3, 0.45, -0.3], [0.3, 0.55, 0.3]]]);
  model('fixture', [['shim', [0.55, 0.69022, -0.2], [0.75, 0.69035, 0.2]]]);
  const subject = model(
    'assembly',
    [
      ['support', [-0.13, 0, -0.15], [0.13, 0.2, 0.15]],
      ['moving strip', [0.32, 0.14, -0.05], [0.66, 0.14012, 0.05]],
    ],
    [0, 0.93, 0],
  );
  assert.throws(
    () => placeGLTFOnSupport(subject.model, chair.colliders[0], { loadBearing: [subject.colliders[0]] }),
    /blocked by shim/,
  );
  assert.equal(subject.model.root.position.y, 0.93);
});

test('a turning physics cast finds the wall between two clear support poses', async (t) => {
  await Physics.load();
  using physics = new Physics(null);
  const { model } = room(physics);
  const chair = model('chair', [['seat', [-0.3, 0.45, -0.3], [0.3, 0.55, 0.3]]]);
  const wall = model('room', [['thin wall', [0.485, 0.75, -0.12], [0.49, 0.95, 0.12]]]);
  const person = model(
    'person',
    [
      ['pelvis', [-0.13, 0, -0.15], [0.13, 0.2, 0.15]],
      ['arm', [0.13, 0.28, -0.025], [0.5, 0.32, 0.025]],
    ],
    [0, 0.55, 0],
  );
  const options = { loadBearing: [person.colliders[0]] };
  const arm = person.model.primitives[1];
  arm.deformed = {};
  const up = [0, 1, 0];
  const setArm = (angle, revision) => {
    const rotation = axisAngleToQuaternion(up, angle);
    const posed = arm.vertices.slice();
    for (let i = 0; i < posed.length; i += 20)
      posed.set(rotateByQuaternion([posed[i], posed[i + 1], posed[i + 2]], rotation), i);
    setPoseSource(arm, () => ({ revision, vertices: posed }));
  };
  const angle = Math.PI / 3;
  const duration = 1 / 24;
  setArm(-angle, 1);
  assert.doesNotThrow(() => verifyGLTFSupport(person.model, chair.colliders[0], options));
  setArm(angle, 2);
  assert.doesNotThrow(() => verifyGLTFSupport(person.model, chair.colliders[0], options));
  setArm(0, 3);
  assert.throws(() => verifyGLTFSupport(person.model, chair.colliders[0], options), /Posed surfaces interpenetrate/);

  const rotation = axisAngleToQuaternion(up, -angle);
  const [x, y, z] = rotateByQuaternion([0.315, 0, 0], rotation);
  const hit = physics.shapeCastNonlinear(
    { shape: 'box', halfExtents: [0.185, 0.02, 0.025] },
    [x, y + 0.85, z],
    rotation,
    { centerOfMass: [-0.315, 0, 0], linearVelocity: [0, 0, 0], angularVelocity: [0, (2 * angle) / duration, 0] },
    duration,
    { excludeSensors: true, excludeCollider: person.colliders[1] },
  );
  assert.equal(hit?.collider, wall.colliders[0]);
  assert.ok(hit.distance > 0 && hit.distance < duration / 2);
  t.diagnostic('Wall contact ' + (hit.distance * 1000).toFixed(2) + ' ms into a 24 fps frame');
});
