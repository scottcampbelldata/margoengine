import assert from 'node:assert/strict';
import test from 'node:test';
import { RockfallSolver } from '../../dist/rockfall.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const level = 3;
const physicsRate = 60 * (1 << level);
const dt = 1 / physicsRate;
const oneTick = { num: physicsRate, den: 1 };
const free = [0, 0, 0];
const floor = { normal: [0, 1, 0], offset: 0 };

// The fixture distances and input velocities are binary fractions. The two arithmetic paths
// each have fewer than 48 dependent rounded operations in their impulse and momentum sums.
function near(actual, expected, scale = Math.max(1, Math.abs(expected))) {
  const bound = 96 * Number.EPSILON * scale;
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= bound,
    actual + ' vs ' + expected + ', bound ' + bound,
  );
}

function nearVector(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => near(value, expected[i]));
}

async function simulate(options, { rate = oneTick, gravity = free, cell = [0, 0, 0] } = {}) {
  const solver = await RockfallSolver.load({ rate: level });
  const world = new PhysicsWorld({ rate, gravity }).add(solver, options, cell);
  return { solver, world };
}

function sphereInertia(mass, radius) {
  return (2 * mass * radius * radius) / 5;
}

test('EARTH-04 free fall matches the semi-implicit closed form and retains a unit rotating pose', async () => {
  const position = [2, 8, -1];
  const velocity = [0.75, -0.375, 0.125];
  const spin = [0, 0, 2];
  const gravity = [0.125, -9.81, -0.25];
  const { solver, world } = await simulate(
    { grains: [{ position, radius: 0.5, mass: 2.5, velocity, angularVelocity: spin }], planes: [] },
    { gravity },
  );
  const ticks = 8;
  world.advance(ticks);
  const result = solver.sample(0);
  nearVector(
    result.velocity,
    velocity.map((value, i) => value + ticks * dt * gravity[i]),
  );
  nearVector(
    result.position,
    position.map((value, i) => value + ticks * dt * velocity[i] + (dt * dt * ticks * (ticks + 1) * gravity[i]) / 2),
  );
  nearVector(result.angularVelocity, spin);
  near(
    result.rotation.reduce((sum, value) => sum + value * value, 0),
    1,
  );
  // Normalized Euler turns the constant-spin quaternion by a fixed half-angle at each tick.
  const halfAngle = ticks * Math.atan((spin[2] * dt) / 2);
  nearVector(result.rotation, [0, 0, Math.sin(halfAngle), Math.cos(halfAngle)]);
  assert.equal(solver.work().pairContacts, 0);
  assert.equal(solver.work().planeContacts, 0);
  const rows = solver.grains();
  assert.ok(rows instanceof Float64Array);
  assert.equal(rows.length, 15);
  nearVector(Array.from(rows), [
    ...result.position,
    0.5,
    2.5,
    ...result.velocity,
    ...result.angularVelocity,
    ...result.rotation,
  ]);
  rows[0] = 12345;
  near(solver.sample(0).position[0], result.position[0]);
});

function angularMomentumZ(sample, mass, inertia) {
  const [x, y] = sample.position;
  const [vx, vy] = sample.velocity;
  return mass * (x * vy - y * vx) + inertia * sample.angularVelocity[2];
}

test('EARTH-04 unequal spheres exchange normal and tangential momentum through one reciprocal contact point', async () => {
  const massA = 2;
  const massB = 6;
  const radiusA = 0.5;
  const radiusB = 0.75;
  const overlap = 1 / 32;
  const distance = radiusA + radiusB - overlap;
  const normalStiffness = 480;
  const dampingRatio = 0.25;
  const slidingFriction = 0.35;
  const inertiaA = sphereInertia(massA, radiusA);
  const inertiaB = sphereInertia(massB, radiusB);
  const branchA = (distance * radiusA) / (radiusA + radiusB);
  const branchB = distance - branchA;
  const reducedMass = (massA * massB) / (massA + massB);
  const tangentialMobility = 1 / reducedMass + (branchA * branchA) / inertiaA + (branchB * branchB) / inertiaB;
  const approach = 1;
  // The damped linear oscillator's effective mass is mA*mB/(mA+mB).
  const normalImpulse =
    dt * (normalStiffness * overlap + 2 * dampingRatio * Math.sqrt(normalStiffness * reducedMass) * approach);
  const coulombLimit = slidingFriction * normalImpulse;

  for (const [slip, sticks] of [
    [0.5, false],
    [1 / 128, true],
  ]) {
    const stopImpulse = slip / tangentialMobility;
    assert.equal(stopImpulse < coulombLimit, sticks, 'the independent input selects the intended Coulomb branch');
    const tangentImpulse = sticks ? stopImpulse : coulombLimit;
    const { solver, world } = await simulate({
      grains: [
        { position: [0, 0, 0], radius: radiusA, mass: massA, velocity: [0.75, slip, 0] },
        { position: [distance, 0, 0], radius: radiusB, mass: massB, velocity: [-0.25, 0, 0] },
      ],
      planes: [],
      normalStiffness,
      dampingRatio,
      slidingFriction,
      rollingFriction: 0,
    });
    world.advance(1);
    const a = solver.sample(0);
    const b = solver.sample(1);
    nearVector(a.velocity, [0.75 - normalImpulse / massA, slip - tangentImpulse / massA, 0]);
    nearVector(b.velocity, [-0.25 + normalImpulse / massB, tangentImpulse / massB, 0]);
    nearVector(a.angularVelocity, [0, 0, (-branchA * tangentImpulse) / inertiaA]);
    nearVector(b.angularVelocity, [0, 0, (-branchB * tangentImpulse) / inertiaB]);
    nearVector(
      a.position,
      a.velocity.map((value) => dt * value),
    );
    nearVector(b.position, [distance + dt * b.velocity[0], dt * b.velocity[1], 0]);
    nearVector(
      a.velocity.map((value, i) => value * massA + b.velocity[i] * massB),
      [0.75 * massA - 0.25 * massB, slip * massA, 0],
    );
    near(angularMomentumZ(a, massA, inertiaA) + angularMomentumZ(b, massB, inertiaB), 0);
    const contactSlip =
      a.velocity[1] + branchA * a.angularVelocity[2] - (b.velocity[1] - branchB * b.angularVelocity[2]);
    near(contactSlip, slip - tangentImpulse * tangentialMobility);
    if (!sticks) assert.ok(contactSlip > 0 && contactSlip < slip);
    assert.deepEqual(solver.work(), { candidatePairs: 1, pairContacts: 1, planeContacts: 0, peakOverlap: overlap });
  }
});

test('EARTH-04 a separating compressive contact cannot pull either grain back', async () => {
  const overlap = 1 / 1024;
  const normalStiffness = 512;
  const dampingRatio = 0.5;
  const v = 2;
  assert.ok(normalStiffness * overlap < 2 * dampingRatio * Math.sqrt(normalStiffness * 0.5) * (2 * v));
  const { solver, world } = await simulate({
    grains: [
      { position: [0, 0, 0], radius: 0.5, mass: 1, velocity: [-v, 0, 0] },
      { position: [1 - overlap, 0, 0], radius: 0.5, mass: 1, velocity: [v, 0, 0] },
    ],
    planes: [],
    normalStiffness,
    dampingRatio,
    slidingFriction: 0.5,
    rollingFriction: 0,
  });
  world.advance(1);
  nearVector(solver.sample(0).velocity, [-v, 0, 0]);
  nearVector(solver.sample(1).velocity, [v, 0, 0]);
  assert.equal(solver.work().pairContacts, 1);
  assert.equal(solver.work().peakOverlap, overlap);
});

test('EARTH-04 an unequal pair obeys the same analytical impact across binary length and mass scales', async () => {
  const radii = [0.25, 0.5];
  const masses = [0.125, 32];
  const axial = [0.375, -0.25];
  const slip = 0.25;
  const separation = 0.71875;
  const overlap = radii[0] + radii[1] - separation;
  const normalStiffness = 480;
  const dampingRatio = 0.25;
  const slidingFriction = 0.125;
  const reducedMass = (masses[0] * masses[1]) / (masses[0] + masses[1]);
  const lever = radii.map((radius) => (separation * radius) / (radii[0] + radii[1]));
  const inertia = masses.map((mass, i) => sphereInertia(mass, radii[i]));
  const normalImpulse =
    dt *
    (normalStiffness * overlap + 2 * dampingRatio * Math.sqrt(normalStiffness * reducedMass) * (axial[0] - axial[1]));
  const frictionImpulse = slidingFriction * normalImpulse;
  const mobility = 1 / reducedMass + (lever[0] * lever[0]) / inertia[0] + (lever[1] * lever[1]) / inertia[1];
  assert.ok(frictionImpulse < slip / mobility, 'the analytical impact is in the sliding branch');
  for (const [length, massFactor] of [
    [2 ** -16, 2 ** -24],
    [1, 1],
    [2 ** 16, 2 ** 24],
  ]) {
    // Scale length and velocity together at fixed time. Stiffness scales with mass to hold
    // the same dimensionless step; angular velocity stays unchanged because I scales as m r².
    const { solver, world } = await simulate({
      grains: radii.map((radius, i) => ({
        position: [i * separation * length, 0, 0],
        radius: radius * length,
        mass: masses[i] * massFactor,
        velocity: [axial[i] * length, (i === 0 ? slip : 0) * length, 0],
      })),
      planes: [],
      normalStiffness: normalStiffness * massFactor,
      dampingRatio,
      slidingFriction,
      rollingFriction: 0,
    });
    world.advance(1);
    for (const [i, sign] of [
      [0, -1],
      [1, 1],
    ]) {
      const a = solver.sample(i);
      const expected = [
        axial[i] + (sign * normalImpulse) / masses[i],
        (i === 0 ? slip : 0) + (sign * frictionImpulse) / masses[i],
        0,
      ];
      nearVector(
        a.velocity.map((value) => value / length),
        expected,
      );
      nearVector(
        a.position.map((value) => value / length),
        [i * separation + dt * expected[0], dt * expected[1], 0],
      );
      nearVector(a.angularVelocity, [0, 0, (-lever[i] * frictionImpulse) / inertia[i]]);
    }
    assert.equal(solver.work().pairContacts, 1);
    near(solver.work().peakOverlap / length, overlap);
  }
});

test('EARTH-04 a sliding grain gives the floor the reciprocal contact impulse and receives spin', async () => {
  const mass = 2;
  const radius = 0.5;
  const overlap = 1 / 64;
  const offset = 1 / 16;
  const distance = radius - overlap;
  const y = offset + distance;
  const velocity = [1, -0.5, 0];
  const gravity = [0, -9.81, 0];
  const normalStiffness = 900;
  const dampingRatio = 0.2;
  const slidingFriction = 0.25;
  const inertia = sphereInertia(mass, radius);
  const downwardSpeed = -velocity[1];
  const normalImpulse =
    dt * (normalStiffness * overlap + 2 * dampingRatio * Math.sqrt(normalStiffness * mass) * downwardSpeed);
  const tangentImpulse = slidingFriction * normalImpulse;
  assert.ok(tangentImpulse < velocity[0] / (1 / mass + (distance * distance) / inertia));
  const { solver, world } = await simulate(
    {
      grains: [{ position: [0, y, 0], radius, mass, velocity }],
      planes: [{ normal: [0, 1, 0], offset }],
      normalStiffness,
      dampingRatio,
      slidingFriction,
      rollingFriction: 0,
    },
    { gravity },
  );
  world.advance(1);
  const sample = solver.sample(0);
  nearVector(sample.velocity, [1 - tangentImpulse / mass, -0.5 + dt * gravity[1] + normalImpulse / mass, 0]);
  nearVector(sample.angularVelocity, [0, 0, (-distance * tangentImpulse) / inertia]);
  nearVector(sample.position, [dt * sample.velocity[0], y + dt * sample.velocity[1], 0]);
  nearVector(solver.planeImpulse(0), [tangentImpulse, -normalImpulse, 0]);
  nearVector(
    sample.velocity.map((value, i) => mass * (value - velocity[i] - dt * gravity[i]) + solver.planeImpulse(0)[i]),
    free,
  );
  assert.deepEqual(solver.work(), { candidatePairs: 0, pairContacts: 0, planeContacts: 1, peakOverlap: overlap });
});

test('EARTH-04 the rolling couple damps only tangent spin with no extra linear reaction', async () => {
  const mass = 2;
  const radius = 0.5;
  const overlap = 1 / 64;
  const normalStiffness = 800;
  const rollingFriction = 0.4;
  const inertia = sphereInertia(mass, radius);
  const normalImpulse = normalStiffness * overlap * dt;
  const maxSpinChange = (rollingFriction * normalImpulse * radius) / inertia;
  for (const tangentSpin of [1, 0.01]) {
    const { solver, world } = await simulate({
      grains: [{ position: [0, radius - overlap, 0], radius, mass, angularVelocity: [0, 4, tangentSpin] }],
      planes: [floor],
      normalStiffness,
      dampingRatio: 0,
      slidingFriction: 0,
      rollingFriction,
    });
    world.advance(1);
    nearVector(solver.sample(0).angularVelocity, [0, 4, Math.max(0, tangentSpin - maxSpinChange)]);
    nearVector(solver.sample(0).velocity, [0, normalImpulse / mass, 0]);
    nearVector(solver.planeImpulse(0), [0, -normalImpulse, 0]);
  }
});

test('EARTH-04 spatial sweep keeps the contact per cluster and avoids all separated intervals', async () => {
  const clusters = 512;
  const grains = Array.from({ length: clusters }, (_, cluster) => [
    { position: [3 * cluster, 0, 0], radius: 0.25, mass: 1 },
    { position: [3 * cluster, 0.375, 0], radius: 0.25, mass: 1 },
    { position: [3 * cluster + 0.125, 1.5, 0], radius: 0.25, mass: 1 },
  ])
    .flat()
    .reverse();
  const { solver, world } = await simulate({
    grains,
    planes: [],
    normalStiffness: 480,
    dampingRatio: 0,
    slidingFriction: 0,
    rollingFriction: 0,
  });
  world.advance(1);
  // The X intervals of each triplet all intersect. Only the first two balls overlap in 3D,
  // and the gap between adjacent triplets is wider than any two radii.
  assert.deepEqual(solver.work(), {
    candidatePairs: 3 * clusters,
    pairContacts: clusters,
    planeContacts: 0,
    peakOverlap: 0.125,
  });
  const normalImpulse = 480 * 0.125 * dt;
  for (const index of [0, clusters - 1]) {
    nearVector(solver.sample(3 * index).velocity, free);
    nearVector(solver.sample(3 * index + 1).velocity, [0, normalImpulse, 0]);
    nearVector(solver.sample(3 * index + 2).velocity, [0, -normalImpulse, 0]);
  }
});

test('EARTH-04 excessive trial travel preserves accepted grain state, floor reaction and snapshot bytes', async () => {
  const cell = [-587, 39, -12037];
  const { solver, world } = await simulate(
    {
      grains: [
        { position: [0, 0.484375, 0], radius: 0.5, mass: 2 },
        { position: [4, 2, 0], radius: 0.125, mass: 2, velocity: [14.9625, 0, 0] },
      ],
      planes: [floor],
      normalStiffness: 480,
      dampingRatio: 0.25,
      slidingFriction: 0.35,
      rollingFriction: 0,
    },
    { cell, gravity: [12, -9.81, 0] },
  );
  // The second grain's quarter-radius travel allows 15 m/s. Each tick adds 0.025 m/s
  // in X, letting the first tick finish and forcing the second tick to reject.
  world.advance(1);
  const snapshot = world.takeSnapshot();
  const rows = solver.grains();
  const impulse = solver.planeImpulse(0);
  const work = solver.work();
  assert.ok(impulse[1] < 0 && work.planeContacts === 1, 'the previous floor reaction is nonzero');
  // Step the solver directly so the test isolates its accepted regions from the world's owed-frame clock.
  assert.throws(() => solver.step({ tick: 1, level, seed: world.seed, inputs: new Map(), cell }, dt), {
    name: 'MargoError',
    code: 'state',
    message: /travel bound.*Increase the rate.*#physics-rockfall/,
  });
  assert.deepEqual(solver.grains(), rows);
  assert.deepEqual(solver.planeImpulse(0), impulse);
  assert.deepEqual(solver.work(), work);
  assert.equal(world.hash(), snapshot.hash);
  assert.deepEqual(world.takeSnapshot().bytes, snapshot.bytes);
});

test('EARTH-04 an unresolved normal oscillator reports a rate repair without accepting a tick', async () => {
  const normalStiffness = 1e7;
  const mass = 1;
  // The undamped semi-implicit oscillator is stable only when k dt²/m < 4.
  assert.ok((normalStiffness * dt * dt) / mass > 4);
  const { solver, world } = await simulate({
    grains: [{ position: [0, 0.484375, 0], radius: 0.5, mass }],
    planes: [floor],
    normalStiffness,
    dampingRatio: 0,
  });
  const snapshot = world.takeSnapshot();
  assert.throws(() => solver.step({ tick: 0, level, seed: world.seed, inputs: new Map(), cell: [0, 0, 0] }, dt), {
    name: 'MargoError',
    code: 'state',
    message: /compliant-contact.*Increase the rate.*#physics-rockfall/,
  });
  assert.deepEqual(world.takeSnapshot().bytes, snapshot.bytes);
});

test('EARTH-04 an exactly supported grain remains at equilibrium through 28,800 ticks and replay', async () => {
  const gravity = [0, -8, 0];
  const radius = 0.5;
  const mass = 2;
  const normalStiffness = 8192;
  const overlap = (-mass * gravity[1]) / normalStiffness;
  const { solver, world } = await simulate(
    {
      grains: [{ position: [0, radius - overlap, 0], radius, mass }],
      planes: [floor],
      normalStiffness,
      dampingRatio: 0.25,
      slidingFriction: 0.4,
      rollingFriction: 0.05,
    },
    { gravity },
  );
  const initial = solver.grains();
  world.advance(1);
  const checkpoint = world.takeSnapshot();
  const frames = 28_800;
  const run = () => {
    world.advance(frames);
    assert.equal(world.time, frames / physicsRate);
    assert.deepEqual(solver.grains(), initial);
    assert.deepEqual(solver.work(), { candidatePairs: 0, pairContacts: 0, planeContacts: 1, peakOverlap: overlap });
    nearVector(solver.planeImpulse(0), [0, mass * gravity[1] * dt, 0]);
    return world.takeSnapshot();
  };
  const first = run();
  world.restoreSnapshot(checkpoint.bytes);
  const replay = run();
  assert.equal(replay.hash, first.hash);
  assert.deepEqual(replay.bytes, first.bytes);
});

const drop = {
  grains: [
    { position: [-0.375, 0.1171875, 0], radius: 0.125, mass: 1, velocity: [0.75, 0, 0] },
    { position: [0, 0.40625, 0], radius: 0.1875, mass: 2, velocity: [-0.25, 0, 0] },
    { position: [0.4375, 0.6875, 0.0625], radius: 0.25, mass: 3, velocity: [-0.875, -0.125, 0] },
  ],
  planes: [floor],
  normalStiffness: 8192,
  dampingRatio: 0.35,
  slidingFriction: 0.4,
  rollingFriction: 0.03,
};
const origin = [-580000, 620000, -940000];
const gravity = [0, -9.81, 0];

test('EARTH-04 loaded contact replay is cadence independent and capped seek matches a continuous run', async () => {
  const rates = await Promise.all(
    [24, 30, 60].map((num) => simulate(drop, { rate: { num, den: 1 }, gravity, cell: origin })),
  );
  frameRateIndependent((rate) => rates.find(({ world }) => world.clock.fps.num === rate.num).world);
  const runs = await Promise.all([
    simulate(drop, { rate: { num: 24, den: 1 }, gravity, cell: origin }),
    simulate(drop, { rate: { num: 24, den: 1 }, gravity, cell: origin }),
  ]);
  seekEqualsContinuous(() => runs.shift().world);
});

test('EARTH-04 restored and shifted cells retain physical grain rows and replay accepted contact work byte-for-byte', async () => {
  const { solver, world } = await simulate(drop, { rate: { num: 60, den: 1 }, gravity, cell: origin });
  const shift = [131, -70, 210];
  const ownPort = () => world.fields.port(solver.grainsField.name);
  world.advance(1);
  assert.ok(solver.work().planeContacts >= 1);
  const snapshot = world.takeSnapshot();
  const originalRows = solver.grains();
  assert.deepEqual(ownPort().cell, origin);
  const replay = () => {
    world.shiftOrigin(shift);
    assert.deepEqual(
      ownPort().cell,
      origin.map((value, i) => value - shift[i]),
    );
    assert.deepEqual(solver.grains(), originalRows, 'rebasing changes the origin, not local positions');
    world.advance(20);
    const port = ownPort();
    assert.equal(port.region.layout, 1);
    assert.equal(port.region.type, 'f64');
    assert.deepEqual(Array.from(regionWords(world.memory, port.region)), Array.from(solver.grains()));
    return world.takeSnapshot();
  };
  const accepted = replay();
  world.restoreSnapshot(snapshot.bytes);
  assert.deepEqual(ownPort().cell, origin);
  assert.deepEqual(solver.grains(), originalRows);
  const restored = replay();
  assert.equal(restored.hash, accepted.hash);
  assert.deepEqual(restored.bytes, accepted.bytes);
});
