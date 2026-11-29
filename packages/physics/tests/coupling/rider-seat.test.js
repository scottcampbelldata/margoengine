import assert from 'node:assert/strict';
import test from 'node:test';
import { RiderSeatSolver } from '../../dist/rider-seat.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const g = -9.81;
const level = 1;
const frequency = 120;
const dt = 1 / frequency;
const oneStepPerFrame = { num: frequency, den: 1 };
const zero = [0, 0, 0];
const first = [-211, 19, -48];
const delta = [37, -11, 52];
const shifted = [-248, 30, -100];
const contact = {
  horseMass: 520,
  riderMass: 80,
  supportStiffness: 60_000,
  supportDamping: 4_200,
  seatStiffness: 38_000,
  seatDamping: 1_100,
  seatGap: 0.28,
};
const restHeight = 1.625;
const rest = { ...contact, support: { height: restHeight } };
const driven = {
  ...contact,
  support: { height: restHeight, amplitude: 0.018, frequency: 1.4, phase: 0.15 },
};
const roundoff = 64 * Number.EPSILON;
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} versus ${expected} ± ${tolerance}`);

function scene(solver, seats, { presentation = oneStepPerFrame, shared = false, cell = zero } = {}) {
  const world = new PhysicsWorld({ rate: presentation, gravity: [0, g, 0], memory: worldMemory(shared) });
  world.add(solver, { seats }, cell);
  return { solver, world };
}

async function make(seats, options) {
  return scene(await RiderSeatSolver.load({ rate: level }), seats, options);
}

function staticHeights(params, supportHeight) {
  const horseHeight = supportHeight + ((params.horseMass + params.riderMass) * g) / params.supportStiffness;
  const riderHeight = horseHeight + params.seatGap + (params.riderMass * g) / params.seatStiffness;
  return { horseHeight, riderHeight };
}

function supportAt(drive, time) {
  const angular = 2 * Math.PI * drive.frequency;
  const phase = angular * time + drive.phase;
  return [drive.height + drive.amplitude * Math.sin(phase), drive.amplitude * angular * Math.cos(phase)];
}

function impulseSolution(params, initial, time) {
  const [height, velocity] = supportAt(params.support, time);
  const { horseMass, riderMass, supportStiffness, supportDamping, seatStiffness, seatDamping, seatGap } = params;
  const fallHorseVelocity = initial.horseVelocity + g * dt;
  const fallRiderVelocity = initial.riderVelocity + g * dt;
  const fallHorseHeight = initial.horseHeight + dt * fallHorseVelocity;
  const fallRiderHeight = initial.riderHeight + dt * fallRiderVelocity;
  const groundOpen =
    dt * (supportStiffness * (height - fallHorseHeight) + supportDamping * (velocity - fallHorseVelocity));
  const groundFeedback = dt * (supportDamping + supportStiffness * dt);
  // Rewrite backward Euler in support and saddle impulses after a gravity-only step.
  // The support impulse accelerates only the horse. The saddle impulse adds to the rider and subtracts from the horse.
  const groundSelf = 1 + groundFeedback / horseMass;
  let supportImpulse = groundOpen / groundSelf;
  let saddleImpulse = 0;
  if (riderMass > 0) {
    const saddleOpen =
      dt *
      (seatStiffness * (fallHorseHeight + seatGap - fallRiderHeight) +
        seatDamping * (fallHorseVelocity - fallRiderVelocity));
    const saddleFeedback = dt * (seatDamping + seatStiffness * dt);
    const groundBySaddle = -groundFeedback / horseMass;
    const saddleByGround = -saddleFeedback / horseMass;
    const saddleSelf = 1 + saddleFeedback * (1 / horseMass + 1 / riderMass);
    const determinant = groundSelf * saddleSelf - groundBySaddle * saddleByGround;
    supportImpulse = (groundOpen * saddleSelf - groundBySaddle * saddleOpen) / determinant;
    saddleImpulse = (groundSelf * saddleOpen - saddleByGround * groundOpen) / determinant;
  }
  const horseVelocity = fallHorseVelocity + (supportImpulse - saddleImpulse) / horseMass;
  const horseHeight = initial.horseHeight + dt * horseVelocity;
  const riderVelocity = riderMass > 0 ? fallRiderVelocity + saddleImpulse / riderMass : horseVelocity;
  const riderHeight = riderMass > 0 ? initial.riderHeight + dt * riderVelocity : horseHeight + seatGap;
  return { horseHeight, horseVelocity, riderHeight, riderVelocity, supportImpulse, saddleImpulse };
}

function checkImpulseBalance(params, before, after) {
  const totalMass = params.horseMass + params.riderMass;
  const horseChange = params.horseMass * (after.horseVelocity - before.horseVelocity);
  const riderChange = params.riderMass * (after.riderVelocity - before.riderVelocity);
  const scale = Math.abs(totalMass * g * dt) + Math.abs(after.supportImpulse) + Math.abs(after.saddleImpulse);
  near(horseChange + riderChange, totalMass * g * dt + after.supportImpulse, roundoff * scale);
  near(riderChange, params.riderMass * g * dt + after.saddleImpulse, roundoff * scale);
  near(horseChange, params.horseMass * g * dt + after.supportImpulse - after.saddleImpulse, roundoff * scale);
  assert.ok(after.supportImpulse > 0);
  assert.ok(after.saddleImpulse >= 0);
}

function assertSnapshot(world, expected) {
  const actual = world.takeSnapshot();
  assert.equal(actual.hash, expected.hash);
  assert.deepEqual(actual.bytes, expected.bytes);
}

function assertPublications(solver, world, cell) {
  const ports = solver.exportPorts(world.tick);
  assert.ok(ports.length > 0);
  for (const direct of ports) {
    assert.deepEqual(direct.cell, cell);
    const port = world.fields.port(direct.field);
    assert.deepEqual(port.cell, cell);
    assert.equal(port.region.type, 'f64');
    assert.deepEqual(regionWords(world.memory, port.region), regionWords(world.memory, direct.region));
  }
}

test('static horse and rider compress both springs by the weight each supports', async () => {
  const seats = [{ ...rest, horseMass: 350, riderMass: 55 }, rest, { ...rest, horseMass: 750, riderMass: 115 }];
  const { solver, world } = await make(seats);
  const initial = seats.map((seat, index) => {
    const actual = solver.sample(index);
    const equilibrium = staticHeights(seat, restHeight);
    near(actual.horseHeight, equilibrium.horseHeight, roundoff);
    near(actual.riderHeight, equilibrium.riderHeight, roundoff);
    assert.equal(actual.horseVelocity, 0);
    assert.equal(actual.riderVelocity, 0);
    assert.equal(actual.supportImpulse, 0);
    assert.equal(actual.saddleImpulse, 0);
    return actual;
  });
  world.advance(480);
  for (const [index, seat] of seats.entries()) {
    const after = solver.sample(index);
    checkImpulseBalance(seat, initial[index], after);
    near(after.horseHeight, initial[index].horseHeight, roundoff);
    near(after.riderHeight, initial[index].riderHeight, roundoff);
    near(after.horseVelocity, 0, roundoff);
    near(after.riderVelocity, 0, roundoff);
    const groundLoad = -(seat.horseMass + seat.riderMass) * g;
    const saddleLoad = -seat.riderMass * g;
    near(after.supportImpulse, groundLoad * dt, roundoff * groundLoad * dt);
    near(after.saddleImpulse, saddleLoad * dt, roundoff * saddleLoad * dt);
  }
});

test('a driven seated spring matches independent backward-Euler impulses and reciprocal momentum', async () => {
  const initial = { horseHeight: 1.518, horseVelocity: 0.075, riderHeight: 1.774, riderVelocity: -0.025 };
  const { solver, world } = await make([{ ...driven, initial }]);
  const before = solver.sample(0);
  for (const [name, value] of Object.entries(initial)) assert.equal(before[name], value);
  world.advance(1);
  const after = solver.sample(0);
  const expected = impulseSolution(driven, before, dt);
  for (const [name, value] of Object.entries(expected))
    near(after[name], value, roundoff * Math.max(1, Math.abs(value)));
  checkImpulseBalance(driven, before, after);
  const [height, velocity] = supportAt(driven.support, dt);
  near(after.horseHeight, before.horseHeight + dt * after.horseVelocity, roundoff);
  near(after.riderHeight, before.riderHeight + dt * after.riderVelocity, roundoff);
  const groundForce =
    contact.supportStiffness * (height - after.horseHeight) + contact.supportDamping * (velocity - after.horseVelocity);
  const saddleForce =
    contact.seatStiffness * (after.horseHeight + contact.seatGap - after.riderHeight) +
    contact.seatDamping * (after.horseVelocity - after.riderVelocity);
  near(after.supportImpulse, dt * groundForce, roundoff * dt * Math.abs(groundForce));
  near(after.saddleImpulse, dt * saddleForce, roundoff * dt * Math.abs(saddleForce));
});

test('rider mass changes the horse response beyond the static height drop', async () => {
  const seats = [0, 45, 85, 125].map((riderMass) => ({ ...driven, riderMass }));
  const { solver, world } = await make(seats);
  const initial = seats.map((_seat, index) => solver.sample(index));
  world.advance(1);
  const unloaded = solver.sample(0);
  assert.equal(unloaded.saddleImpulse, 0);
  assert.ok(unloaded.horseVelocity > 0);
  for (const [index, seat] of seats.entries()) {
    const after = solver.sample(index);
    const expected = impulseSolution(seat, initial[index], dt);
    near(after.horseVelocity, expected.horseVelocity, roundoff);
    near(after.supportImpulse, expected.supportImpulse, roundoff * expected.supportImpulse);
    assert.ok(initial[index].horseHeight <= initial[0].horseHeight);
    checkImpulseBalance(seat, initial[index], after);
    if (index > 0) {
      assert.ok(after.horseVelocity < unloaded.horseVelocity);
      assert.ok(after.saddleImpulse > 0);
    }
  }
});

test('the damped seated pair dissipates the energy of a small perturbation', async () => {
  const equilibrium = staticHeights(rest, restHeight);
  const initial = {
    horseHeight: equilibrium.horseHeight - 0.004,
    horseVelocity: 0.022,
    riderHeight: equilibrium.riderHeight + 0.005,
    riderVelocity: -0.037,
  };
  const { solver, world } = await make([{ ...rest, initial }]);
  const energy = (state) => {
    const horseOffset = state.horseHeight - equilibrium.horseHeight;
    const saddleOffset = state.riderHeight - equilibrium.riderHeight - horseOffset;
    return (
      (contact.horseMass * state.horseVelocity ** 2 +
        contact.riderMass * state.riderVelocity ** 2 +
        contact.supportStiffness * horseOffset ** 2 +
        contact.seatStiffness * saddleOffset ** 2) /
      2
    );
  };
  let previous = solver.sample(0);
  const start = energy(previous);
  for (let frame = 1; frame <= frequency; frame++) {
    world.advance(frame);
    const next = solver.sample(0);
    checkImpulseBalance(rest, previous, next);
    const horseTravel = next.horseHeight - previous.horseHeight;
    const saddleTravel = next.riderHeight - previous.riderHeight - horseTravel;
    const relativeSpeed = next.riderVelocity - next.horseVelocity;
    const viscousLoss =
      dt * (contact.supportDamping * next.horseVelocity ** 2 + contact.seatDamping * relativeSpeed ** 2);
    const implicitLoss =
      (contact.horseMass * (next.horseVelocity - previous.horseVelocity) ** 2 +
        contact.riderMass * (next.riderVelocity - previous.riderVelocity) ** 2 +
        contact.supportStiffness * horseTravel ** 2 +
        contact.seatStiffness * saddleTravel ** 2) /
      2;
    // Absolute heights are stored, so the spring energy has round-off on the height times the current spring load.
    const horseForce = contact.supportStiffness * Math.abs(next.horseHeight - equilibrium.horseHeight);
    const seatForce =
      contact.seatStiffness *
      Math.abs(next.riderHeight - equilibrium.riderHeight - (next.horseHeight - equilibrium.horseHeight));
    const previousEnergy = energy(previous);
    const allowance =
      roundoff * (previousEnergy + Math.max(next.horseHeight, next.riderHeight) * (horseForce + seatForce));
    near(energy(next) + viscousLoss + implicitLoss, previousEnergy, allowance);
    previous = next;
  }
  assert.ok(energy(previous) < start);
});

test('a declined later contact row preserves earlier accepted seats, impulses and port bytes', async () => {
  const pulsed = {
    ...rest,
    support: { height: restHeight, amplitude: 0.12, frequency: 30, phase: 0 },
  };
  for (const shared of [false, true]) {
    const { solver, world } = await make([driven, pulsed], { shared, cell: first });
    world.advance(1);
    const accepted = world.takeSnapshot();
    const seats = [solver.sample(0), solver.sample(1)];
    for (const seat of seats) assert.ok(seat.supportImpulse > 0 && seat.saddleImpulse > 0);
    const attempted = impulseSolution(pulsed, seats[1], 2 * dt);
    assert.ok(attempted.supportImpulse < 0, 'the declining support would require a tensile contact force');
    assert.throws(() => solver.step({ tick: 1, level, seed: 1, inputs: new Map(), cell: first }, dt), {
      name: 'MargoError',
      code: 'state',
      message: /Keep the horse and pelvis supported.*stay seated.*#physics-rider-seat/,
    });
    assertSnapshot(world, accepted);
    assert.deepEqual([solver.sample(0), solver.sample(1)], seats);
    assertPublications(solver, world, first);
  }
});

test('signed seat publications replay at 24, 30 and 60 fps and agree between memory modes', async () => {
  const seats = [driven, { ...driven, riderMass: 115, support: { ...driven.support, amplitude: 0.01, phase: 0.375 } }];
  const solvers = await Promise.all(Array.from({ length: 5 }, () => RiderSeatSolver.load({ rate: level })));
  const attach = (presentation) => scene(solvers.pop(), seats, { cell: first, presentation }).world;
  frameRateIndependent(attach);
  seekEqualsContinuous(() => attach({ num: 24, den: 1 }), { frames: 24, at: 8 });

  const plain = await make(seats, { cell: first });
  const shared = await make(seats, { cell: first, shared: true });
  assertPublications(plain.solver, plain.world, first);
  plain.world.advance(25);
  const checkpoint = plain.world.takeSnapshot();
  plain.world.advance(120);
  shared.world.advance(120);
  assertSnapshot(shared.world, plain.world.takeSnapshot());
  plain.world.restoreSnapshot(checkpoint.bytes);
  assertPublications(plain.solver, plain.world, first);
  const previous = [plain.solver.sample(0), plain.solver.sample(1)];
  plain.world.shiftOrigin(delta);
  assertPublications(plain.solver, plain.world, shifted);
  assert.deepEqual([plain.solver.sample(0), plain.solver.sample(1)], previous);
  const shiftedCheckpoint = plain.world.takeSnapshot();
  plain.world.advance(120);
  const accepted = plain.world.takeSnapshot();
  for (const index of [0, 1]) assert.deepEqual(plain.solver.sample(index), shared.solver.sample(index));
  plain.world.restoreSnapshot(shiftedCheckpoint.bytes);
  assertPublications(plain.solver, plain.world, shifted);
  plain.world.advance(120);
  assertSnapshot(plain.world, accepted);
});

test('2,048 heterogeneous seated pairs retain per-pair momentum and replay the full batch', async () => {
  const count = 2048;
  const seats = Array.from({ length: count }, (_, index) => ({
    horseMass: 365 + 3.25 * (index % 97),
    riderMass: index % 7 === 0 ? 0 : 40 + 1.25 * (index % 61),
    supportStiffness: 42_000 + 1250 * (index % 29),
    supportDamping: 3_000 + 125 * (index % 21),
    seatStiffness: 31_000 + 500 * (index % 31),
    seatDamping: 800 + 25 * (index % 17),
    seatGap: 0.25,
    support: {
      height: 1.45 + 0.003125 * (index % 31),
      amplitude: 0.005 + 0.000125 * (index % 37),
      frequency: 0.875 + 0.03125 * (index % 19),
      phase: -0.4 + 0.025 * (index % 43),
    },
  }));
  const { solver, world } = await make(seats, { shared: true });
  world.advance(37);
  const checkpoint = world.takeSnapshot();
  world.advance(89);
  const previous = seats.map((_seat, index) => solver.sample(index));
  world.advance(90);
  const current = solver.seats();
  assert.equal(current.length, count * 6);
  assert.ok(current.every(Number.isFinite));
  for (const [index, seat] of seats.entries()) {
    const after = solver.sample(index);
    checkImpulseBalance(seat, previous[index], after);
    if (seat.riderMass === 0) assert.equal(after.saddleImpulse, 0);
    else assert.ok(after.saddleImpulse > 0);
  }
  const accepted = world.takeSnapshot();
  assertPublications(solver, world, zero);
  world.restoreSnapshot(checkpoint.bytes);
  world.advance(90, { maxTicks: 333 });
  world.settle();
  assertSnapshot(world, accepted);
});

test('equivalent support phases give the same reactions at ordinary and large exact end ticks', async () => {
  const seat = { ...driven, support: { ...driven.support, frequency: 1.25, phase: 0.375 } };
  const short = await make([seat]);
  const far = await make([seat]);
  const prior = short.solver.sample(0);
  assert.deepEqual(far.solver.sample(0), prior);
  const largeSeconds = 2 ** 40;
  const smallTick = 29;
  const farTick = frequency * largeSeconds + smallTick;
  // 1.25 Hz times the inserted 2^40 seconds is exactly an integer number of cycles.
  assert.equal((farTick + 1) * dt - largeSeconds, 0.25);
  for (const [subject, tick] of [
    [short, smallTick],
    [far, farTick],
  ]) {
    subject.solver.step({ tick, level, seed: 1, inputs: new Map(), cell: zero }, dt);
    const actual = subject.solver.sample(0);
    const expected = impulseSolution(seat, prior, 0.25);
    for (const [name, value] of Object.entries(expected))
      near(actual[name], value, roundoff * Math.max(1, Math.abs(value)));
    checkImpulseBalance(seat, prior, actual);
  }
});
