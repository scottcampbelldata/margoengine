import assert from 'node:assert/strict';
import test from 'node:test';
import { exportGLB, readAccessor, splitGLB } from '@margoengine/exporters';
import { Physics } from '../../dist/index.js';
import { LoadSolver } from '../../dist/loads.js';
import { WakeBodySource, WakeSolver } from '../../dist/sea.js';
import {
  BODIES_FIELD,
  BODY_WORDS,
  FORCE_WORDS,
  PhysicsWorld,
  RigidSolver,
  regionWords,
  worldMemory,
} from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();

const gravity = 9.81;
const density = 1025;
const radius = 0.25;
const fixedTimestep = 1 / 60;
const grid = { cells: [24, 24], cellSize: 0.25 };
const area = grid.cellSize * grid.cellSize;
const cell = [-43210, 6, 76543];
const station = 0.125;

function sphereCap(height) {
  const h = Math.max(0, Math.min(2 * radius, radius + height));
  // Integral of circular cross-sections from the bottom of the sphere to the waterline.
  return Math.PI * (radius * h * h - (h * h * h) / 3);
}

function make({ feedback = true, rate = { num: 60, den: 1 }, shape = { sphere: radius }, elevation, positions } = {}) {
  const world = new PhysicsWorld({ rate, memory: worldMemory(false), gravity: [0, -gravity, 0] });
  const physics = new Physics(null, { arena: world.arena, fixedTimestep, substeps: 1 });
  const point = shape.mesh
    ? { shape: 'box', halfExtents: [0.25, 0.125, 0.375], mass: density * (0.5 * 0.125 * 0.75) }
    : { shape: 'sphere', radius, mass: density * sphereCap(0) };
  const bodies = (positions ?? [[station, 0.125, station]]).map((position) =>
    physics.addBody(null, { position, linearVelocity: [0, -0.4, 0], colliders: { ...point, sensor: true } }),
  );
  const source = new WakeBodySource();
  const wake = new WakeSolver('wake', source.sourceField);
  const load = new LoadSolver();
  const sea = {
    density,
    elevation: (x, z) => (feedback ? wake.sample(x, z).height : 0),
    water: {
      medium: 'water',
      get cell() {
        return world.fields.port(BODIES_FIELD.name).cell;
      },
      // Hold flow acceleration at zero so the accepted height-to-buoyancy path can be measured independently.
      sample: () => ({ velocity: [0, 0, 0], density, temperature: 288 }),
    },
  };
  try {
    world
      .add(new RigidSolver(), { physics }, cell)
      .add(source, { bodies: bodies.map(({ row }) => ({ row, shape })), grid, elevation }, cell)
      .add(wake, { ...grid, density, depth: 3, sponge: 0 }, cell)
      .add(
        load,
        {
          sea,
          bodies: bodies.map(({ row }) => ({
            row,
            shape: shape.mesh ? { box: [0.25, 0.125, 0.375] } : shape,
            drag: 0,
            addedMass: [0, 0, 0],
          })),
        },
        cell,
      )
      .couple([source.id, wake.id, load.id, 'rigid'], 'staggered');
  } catch (error) {
    physics[Symbol.dispose]();
    throw error;
  }
  return {
    world,
    bodies,
    wake,
    source,
    get body() {
      return bodies[0];
    },
    get force() {
      const { region } = load.exportPorts(0)[0];
      return regionWords(world.memory, region)[bodies[0].row * FORCE_WORDS + 1];
    },
    get row() {
      const { region } = world.fields.port(source.sourceField.name);
      return regionWords(world.memory, region).slice(0, 5);
    },
    [Symbol.dispose]() {
      physics[Symbol.dispose]();
    },
  };
}

const sumVolume = (wake) => wake.heights().reduce((sum, h) => sum + h, 0) * area;

test('real rigid immersion displaces one analytic cap and accepted wake elevation returns a load', (t) => {
  using active = make();
  using control = make({ feedback: false });
  const initial = active.world.takeSnapshot();
  assert.deepEqual(Array.from(active.row), [0, 0, 0, 0, 0], 'initial immersion establishes the reference');
  const original = sphereCap(-active.body.position[1]);
  let accumulated = 0;
  let maxVolumeError = 0;
  let maxLoadError = 0;
  let maxForceDifference = 0;
  let outgoing = 0;
  let incoming = 0;
  let checkpoint;
  for (let frame = 1; frame <= 65; frame++) {
    const y = active.body.position[1];
    active.world.advance(frame);
    control.world.advance(frame);
    const change = active.row[4];
    accumulated += change;
    incoming = Math.max(incoming, change);
    outgoing = Math.min(outgoing, change);
    const height = active.wake.sample(station, station).height;
    maxVolumeError = Math.max(
      maxVolumeError,
      Math.abs(sphereCap(-y) - original - accumulated),
      Math.abs(sumVolume(active.wake) - accumulated),
    );
    // A one-substep rigid integrator uses exactly the accepted pose at the start of this coupled tick.
    maxLoadError = Math.max(maxLoadError, Math.abs(active.force - density * gravity * sphereCap(height - y)));
    maxForceDifference = Math.max(maxForceDifference, Math.abs(active.force - control.force));
    if (frame === 22) {
      checkpoint = active.world.takeSnapshot();
      active.world.shiftOrigin([7, -1, -12]);
      const expected = cell.map((coordinate, i) => coordinate - [7, -1, -12][i]);
      assert.deepEqual(active.world.fields.port(active.source.sourceField.name).cell, expected);
    }
  }
  const bound = 128 * 65 * grid.cells[0] * grid.cells[1] * Number.EPSILON * sphereCap(radius);
  assert.ok(maxVolumeError <= bound, `displaced volume residual ${maxVolumeError} m³, bound ${bound} m³`);
  assert.ok(maxLoadError <= density * gravity * 32 * Number.EPSILON, `returning load residual ${maxLoadError} N`);
  assert.ok(incoming > 0 && outgoing < 0 && maxForceDifference > maxLoadError * 100);
  const accepted = active.world.takeSnapshot();
  active.world.restoreSnapshot(checkpoint.bytes);
  active.world.shiftOrigin([7, -1, -12]);
  active.world.advance(65);
  assert.deepEqual(active.world.takeSnapshot().bytes, accepted.bytes);
  active.world.restoreSnapshot(initial.bytes);
  active.world.advance(22);
  assert.deepEqual(active.world.takeSnapshot().bytes, checkpoint.bytes);
  t.diagnostic(
    `Volume residual ${maxVolumeError} m³, return residual ${maxLoadError} N, force control difference ${maxForceDifference} N.`,
  );
});

test('closed code and imported displacement meshes yield the same analytic box volume and accepted wake', () => {
  const mesh = {
    vertices: Float32Array.of(
      -0.25,
      -0.125,
      -0.375,
      0.25,
      -0.125,
      -0.375,
      0.25,
      0.125,
      -0.375,
      -0.25,
      0.125,
      -0.375,
      -0.25,
      -0.125,
      0.375,
      0.25,
      -0.125,
      0.375,
      0.25,
      0.125,
      0.375,
      -0.25,
      0.125,
      0.375,
    ),
    indices: Uint32Array.of(
      0,
      2,
      1,
      0,
      3,
      2,
      4,
      5,
      6,
      4,
      6,
      7,
      0,
      4,
      7,
      0,
      7,
      3,
      1,
      2,
      6,
      1,
      6,
      5,
      0,
      1,
      5,
      0,
      5,
      4,
      3,
      7,
      6,
      3,
      6,
      2,
    ),
  };
  const glb = splitGLB(exportGLB({ nodes: [{ geometry: { positions: mesh.vertices, indices: mesh.indices } }] }));
  const primitive = glb.json.meshes[0].primitives[0];
  const imported = {
    vertices: readAccessor(glb, primitive.attributes.POSITION).values,
    indices: readAccessor(glb, primitive.indices).values,
  };
  using code = make({ shape: { mesh }, feedback: false });
  using asset = make({ shape: { mesh: imported }, feedback: false });
  for (let frame = 1; frame <= 16; frame++) {
    const depth = Math.min(0.25, Math.max(0, 0.125 - code.body.position[1]));
    code.world.advance(frame);
    asset.world.advance(frame);
    assert.ok(Math.abs(sumVolume(code.wake) - 0.5 * 0.75 * depth) < 32 * Number.EPSILON);
    assert.deepEqual(code.row, asset.row);
    assert.deepEqual(code.world.takeSnapshot().bytes, asset.world.takeSnapshot().bytes);
  }
});

test('a bad second body sample leaves the previous wake source and displacement history accepted', () => {
  let bad = false;
  const elevation = (x) => (bad && x > 0 ? Infinity : 0);
  using simulation = make({
    positions: [
      [-1, 0.125, station],
      [1, 0.125, station],
    ],
    elevation,
  });
  const { world, source } = simulation;
  world.advance(1);
  const before = world.takeSnapshot();
  const port = world.fields.port(BODIES_FIELD.name);
  assert.equal(port.region.byteLength % (Float32Array.BYTES_PER_ELEMENT * BODY_WORDS), 0);
  const context = { tick: 1, level: 0, cell, inputs: new Map([[BODIES_FIELD.name, port]]) };
  bad = true;
  assert.throws(() => source.step(context, fixedTimestep), {
    code: 'state',
    message: /Return finite local water elevation.*errors#physics-wake/,
  });
  assert.deepEqual(world.takeSnapshot().bytes, before.bytes);
  bad = false;
  using control = make({
    positions: [
      [-1, 0.125, station],
      [1, 0.125, station],
    ],
  });
  world.advance(2);
  control.world.advance(2);
  assert.deepEqual(world.takeSnapshot().bytes, control.world.takeSnapshot().bytes);
});

test('a live elevation query can grow the owning and borrowed pose memories without changing accepted sources', () => {
  const positions = [
    [-1, 0.125, station],
    [1, 0.125, station],
  ];
  let grow;
  using simulation = make({
    positions,
    elevation: () => {
      grow?.();
      return 0;
    },
  });
  using control = make({ positions });
  simulation.world.advance(1);
  control.world.advance(1);
  const step = (world, source, port) =>
    source.step(
      {
        tick: 1,
        level: 0,
        cell,
        inputs: new Map([[BODIES_FIELD.name, port ?? world.fields.port(BODIES_FIELD.name)]]),
      },
      fixedTimestep,
    );
  const { world, source } = simulation;
  const port = world.fields.port(BODIES_FIELD.name);
  const livePoses = regionWords(world.memory, port.region);
  const memory = new WebAssembly.Memory({ initial: Math.ceil(livePoses.byteLength / 65536) });
  new Float32Array(memory.buffer, 0, livePoses.length).set(livePoses);
  const borrowed = { ...port, region: { ...port.region, byteOffset: 0, memory } };
  grow = () => {
    grow = undefined;
    world.memory.grow(1);
    memory.grow(1);
  };
  step(world, source, borrowed);
  step(control.world, control.source);
  assert.deepEqual(world.takeSnapshot().bytes, control.world.takeSnapshot().bytes);
  const published = source.exportPorts(1)[0].region;
  const sources = regionWords(world.memory, published);
  assert.ok(sources[4] > 0 && sources[9] > 0);
});

test('a nonzero displacement outside the full supported source footprint is rejected before publication', () => {
  using active = make({ positions: [[2.875, 0.125, station]] });
  active.world.advance(1);
  const before = active.world.takeSnapshot();
  const port = active.world.fields.port(BODIES_FIELD.name);
  const context = { tick: 1, level: 0, cell, inputs: new Map([[BODIES_FIELD.name, port]]) };
  assert.throws(() => active.source.step(context, fixedTimestep), {
    code: 'state',
    message: /Include the full changing body source disc.*errors#physics-wake/,
  });
  assert.deepEqual(active.world.takeSnapshot().bytes, before.bytes);
});

test('compact body displacement is frame-rate-independent and seeks with the staggered wake', () => {
  const lifetimes = [];
  const makeWorld = (rate = { num: 24, den: 1 }) => {
    const active = make({ rate });
    lifetimes.push(active);
    return active.world;
  };
  try {
    frameRateIndependent(makeWorld);
    seekEqualsContinuous(makeWorld);
  } finally {
    for (const active of lifetimes) active[Symbol.dispose]();
  }
});
