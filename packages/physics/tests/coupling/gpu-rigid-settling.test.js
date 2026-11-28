import assert from 'node:assert/strict';
import test from 'node:test';
import { RigidSphereSettlingSolver } from '@margoengine/physics/gpu-rigid';
import { PhysicsWorld } from '@margoengine/physics/world';
import { frameRateIndependent } from './harness.js';

const frameRate = { num: 60, den: 1 };
const dt = 1 / 60;
const gravity = [0, -7.5, 0];
const zeroGravity = [0, 0, 0];
const restSphere = () => Float32Array.of(0, 0.25, 0, 0.25);
const container = { lower: [-4, 0, -4], upper: [4, 8, 4], maxTravel: 0.125 };

function setup(solver, params, { rate = frameRate, acceleration = gravity, cell = [0, 0, 0] } = {}) {
  const world = new PhysicsWorld({ rate, gravity: acceleration });
  world.add(solver, { ...container, ...params }, cell);
  return world;
}

async function load() {
  return RigidSphereSettlingSolver.load({ id: 'settling', rate: 0 });
}

function near(actual, expected, roundoff, quantity) {
  assert.ok(Math.abs(actual - expected) <= roundoff, quantity + ' ' + actual + ' versus ' + expected);
}

test('settling follows the semi-implicit free-flight trajectory and applies no contact work in open space', async () => {
  const solver = await load();
  const origin = [0.5, 2, -0.5];
  const initialVelocity = [0.75, 0.25, -0.375];
  const world = setup(solver, {
    spheres: Float32Array.of(...origin, 0.125),
    velocities: Float64Array.of(...initialVelocity),
  });

  for (let steps = 1; steps <= 9; steps++) {
    world.advance(steps);
    const positions = solver.spheres();
    const velocities = solver.velocities();
    for (let axis = 0; axis < 3; axis++) {
      const speed = initialVelocity[axis] + gravity[axis] * dt * steps;
      // The k-th position increment uses v0 + k*g*dt.
      const position =
        origin[axis] + initialVelocity[axis] * dt * steps + (gravity[axis] * dt * dt * steps * (steps + 1)) / 2;
      near(velocities[axis], speed, 4 * Number.EPSILON, `free-flight velocity axis ${axis}`);
      near(positions[axis], Math.fround(position), 2 ** -22, `free-flight draw position axis ${axis}`);
    }
    assert.equal(positions[3], 0.125);
    assert.equal(solver.work().pairImpulses, 0);
    assert.equal(solver.work().planeImpulses, 0);
  }
  assert.ok(solver.work().maxTravelObserved > 0);
});

test('a fixed floor supports a sphere and leaves lateral motion unchanged', async () => {
  const solver = await load();
  const initialVelocity = Float64Array.of(0.75, 0, -0.375);
  const world = setup(solver, { spheres: restSphere(), velocities: initialVelocity });
  for (let frame = 1; frame <= 12; frame++) {
    world.advance(frame);
    const [vx, vy, vz] = solver.velocities();
    assert.equal(vx, initialVelocity[0]);
    assert.ok(vy === 0, 'floor support removes vertical speed');
    assert.equal(vz, initialVelocity[2]);
    assert.equal(solver.spheres()[1], 0.25);
    assert.equal(solver.work().pairImpulses, 0);
    assert.ok(solver.work().planeImpulses > 0);
  }
  const [x, , z] = solver.spheres();
  near(x, Math.fround(initialVelocity[0] * dt * 12), 2 ** -25, 'floor supported horizontal X');
  near(z, Math.fround(initialVelocity[2] * dt * 12), 2 ** -25, 'floor supported horizontal Z');
});

test('a high-side box wall limits the inward velocity before crossing and then supports rest', async () => {
  const solver = await load();
  const world = setup(
    solver,
    { spheres: Float32Array.of(3.71875, 2, 0, 0.25), velocities: Float64Array.of(4, 0.75, -0.375) },
    { acceleration: zeroGravity },
  );
  // The sphere starts 1/32 m short of the X-high contact. Filling that gap in dt gives 15/8 m/s.
  world.advance(1);
  assert.deepEqual(solver.velocities(), Float64Array.of(1.875, 0.75, -0.375));
  assert.equal(solver.spheres()[0], 3.75);
  assert.ok(solver.work().planeImpulses > 0);
  world.advance(2);
  assert.deepEqual(solver.velocities(), Float64Array.of(0, 0.75, -0.375));
  assert.equal(solver.spheres()[0], 3.75);
});

test('an unequal-mass column transmits its combined weight to the floor', async () => {
  const [solver, control] = await Promise.all([load(), load()]);
  const masses = Float64Array.of(1, 3);
  const passes = 32;
  const upperSphere = Float32Array.of(0, 0.75, 0, 0.25);
  const initialSpheres = Float32Array.of(...restSphere(), ...upperSphere);
  const world = setup(solver, { spheres: initialSpheres, masses, passes });
  const noSupport = setup(control, { spheres: upperSphere, masses: Float64Array.of(masses[1]), passes });
  world.advance(1);
  noSupport.advance(1);
  const freeSpeed = gravity[1] * dt;
  assert.equal(control.velocities()[1], freeSpeed);
  assert.equal(control.work().planeImpulses, 0);

  // One alternating floor/pair pass contracts the residual by mTop/(mBottom + mTop).
  // Subtract one pass for either order of the two constraints.
  const contraction = masses[1] / (masses[0] + masses[1]);
  const residual = -freeSpeed * contraction ** (passes - 1) + 32 * Number.EPSILON;
  const vertical = [solver.velocities()[1], solver.velocities()[4]];
  for (const speed of vertical) near(speed, 0, residual, 'supported speed');
  const normalReaction = masses[0] * (vertical[0] - freeSpeed) + masses[1] * (vertical[1] - freeSpeed);
  near(
    normalReaction,
    -(masses[0] + masses[1]) * freeSpeed,
    (masses[0] + masses[1]) * residual,
    'floor reaction impulse',
  );
  for (const row of [0, 1]) {
    // f32 rounding at these heights adds at most half of 2^-24 m.
    near(solver.spheres()[4 * row + 1], initialSpheres[4 * row + 1], dt * residual + 2 ** -25, 'supported draw height');
  }
  const work = solver.work();
  assert.ok(work.pairImpulses > 0 && work.pairImpulses <= work.pairVisits);
  assert.ok(work.planeImpulses > 0);

  // A previous residual adds at most q times itself on the following tick.
  // Sum that geometric bound on speed before bounding the accumulated position drift.
  const q = contraction ** (passes - 1);
  const speedBound = residual / (1 - q);
  const frames = 60;
  world.advance(frames);
  assert.equal(solver.spheres()[1], restSphere()[1]);
  near(solver.velocities()[4], 0, speedBound, 'loaded upper sphere speed after one second');
  near(solver.spheres()[5], upperSphere[1], frames * dt * speedBound + 2 ** -25, 'stack drift after one second');
});

test('isolated pair contact conserves momentum and dissipates the approaching normal energy', async () => {
  const solver = await load();
  const masses = Float64Array.of(1, 3);
  const energy = (v) => (masses[0] * v[0] * v[0] + masses[1] * v[3] * v[3]) / 2;
  const momentum = (v) => masses[0] * v[0] + masses[1] * v[3];
  const initial = Float64Array.of(1.5, 0.25, -0.125, -0.5, 0.25, -0.125);
  const world = setup(
    solver,
    { spheres: Float32Array.of(-0.25, 2, 0, 0.25, 0.25, 2, 0, 0.25), masses, velocities: initial },
    { acceleration: zeroGravity },
  );
  world.advance(1);
  const accepted = solver.velocities();
  assert.deepEqual(accepted, Float64Array.of(0, 0.25, -0.125, 0, 0.25, -0.125));
  assert.equal(momentum(accepted), momentum(initial));
  assert.equal(energy(initial) - energy(accepted), 1.5);
  assert.ok(solver.work().pairImpulses > 0);
  assert.equal(solver.work().planeImpulses, 0);
});

test('a separated closing pair is limited to its one-step gap without losing horizontal momentum', async () => {
  const [solver, control] = await Promise.all([load(), load()]);
  const masses = Float64Array.of(1, 3);
  const velocities = Float64Array.of(1.5, 0, 0, -0.5, 0, 0);
  const spheres = Float32Array.of(-0.25, 2, 0, 0.25, 0.265625, 2, 0, 0.25);
  const world = setup(solver, { spheres, masses, velocities }, { acceleration: zeroGravity });
  const withGap = spheres.slice();
  withGap[4] = 0.3125; // 1/16 m is farther than the 1/30 m free-flight closure.
  const noContact = setup(control, { spheres: withGap, masses, velocities }, { acceleration: zeroGravity });
  world.advance(1);
  noContact.advance(1);
  assert.deepEqual(control.velocities(), velocities);
  assert.equal(control.work().pairImpulses, 0);

  // The remaining approach speed is gap/dt = (1/64)/(1/60) = 15/16 m/s.
  // With zero momentum and 3:1 masses the admissible individual speeds are +45/64 and -15/64.
  const actual = solver.velocities();
  near(actual[0], 45 / 64, 8 * Number.EPSILON, 'first approaching sphere speed');
  near(actual[3], -15 / 64, 8 * Number.EPSILON, 'second approaching sphere speed');
  near(actual[0] + 3 * actual[3], 0, 8 * Number.EPSILON, 'horizontal momentum');
  assert.equal(solver.spheres()[4] - solver.spheres()[0], 0.5);
  assert.ok(solver.work().pairImpulses > 0);
  assert.equal(solver.work().planeImpulses, 0);
});

test('settling has identical shared-time hashes and exact snapshot replay through a signed origin shift', async () => {
  const contactScene = () => ({ spheres: Float32Array.of(0, 0.25, 0, 0.25, 0, 1, 0, 0.25), passes: 32 });
  const far = [480000, -630000, 910000];
  const [at24, at30, at60, solver, control] = await Promise.all([load(), load(), load(), load(), load()]);
  const instances = new Map([
    [24, at24],
    [30, at30],
    [60, at60],
  ]);
  frameRateIndependent((rate) => setup(instances.get(rate.num), contactScene(), { rate, cell: far }));

  const world = setup(solver, contactScene(), { cell: far });
  const unshifted = setup(control, contactScene(), { cell: far });
  world.advance(8);
  const checkpoint = world.takeSnapshot();
  const local = solver.spheres();
  const pose = () => world.fields.port(solver.poseField.name);
  assert.deepEqual(pose().cell, far);
  world.shiftOrigin(far);
  assert.deepEqual(world.cellOf('settling'), [0, 0, 0]);
  assert.deepEqual(pose().cell, [0, 0, 0]);
  assert.deepEqual(solver.spheres(), local);
  world.advance(32);
  unshifted.advance(32);
  assert.deepEqual(solver.velocities(), control.velocities());
  assert.deepEqual(solver.spheres(), control.spheres());
  const expected = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  assert.deepEqual(world.cellOf('settling'), far);
  assert.deepEqual(pose().cell, far);
  assert.equal(world.hash(), checkpoint.hash);
  world.shiftOrigin(far);
  world.advance(32, { maxTicks: 333 });
  world.settle();
  assert.deepEqual(world.takeSnapshot().bytes, expected.bytes);
});

function codedError(fix) {
  return (error) => {
    assert.equal(error.name, 'MargoError');
    assert.match(error.code, /^(?:state|failed)$/);
    assert.match(error.message, fix);
    assert.match(error.message, /errors#gpu-rigid/);
    return true;
  };
}

test('a trial exceeding the travel limit preserves accepted sphere state, tick and work', async () => {
  const solver = await load();
  const spheres = Float32Array.of(0, 2, 0, 0.125);
  const world = setup(solver, { spheres, maxTravel: 1 / 320 });
  // Gravity alone moves the sphere 1/480 m on tick one and 1/240 m on tick two.
  world.advance(1);
  // Record frame two as owed without running a 128-base-tick solver step.
  assert.equal(world.advance(2, { maxTicks: 1 }), 0);
  const before = world.takeSnapshot();
  const tick = world.tick;
  const positions = solver.spheres();
  const velocities = solver.velocities();
  const work = solver.work();
  assert.throws(() => world.settle(), codedError(/travel/i));
  assert.equal(world.tick, tick);
  assert.deepEqual(world.takeSnapshot().bytes, before.bytes);
  assert.deepEqual(solver.spheres(), positions);
  assert.deepEqual(solver.velocities(), velocities);
  assert.deepEqual(solver.work(), work);
});

test('settling rejects malformed mass and radius records with coded repairs', async () => {
  const [badMass, badRadius] = await Promise.all([load(), load()]);
  assert.throws(() => setup(badMass, { spheres: restSphere(), masses: Float64Array.of(0) }), codedError(/mass/i));
  assert.throws(() => setup(badRadius, { spheres: Float32Array.of(0, 2, 0, 0) }), codedError(/radius|radii/i));
});
