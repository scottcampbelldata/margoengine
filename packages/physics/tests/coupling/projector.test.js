import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectorTransportSolver } from '@margoengine/physics/projector';
import { PhysicsWorld } from '@margoengine/physics/world';
import { frameRateIndependent } from './harness.js';

const dt = 1 / 60;
const filmRate = { num: 60, den: 1 };
const cell = [580000, -620000, 940000];

const model = () => ({
  feed: { hubRadius: 0.0625, dryInertia: 0.018, initialLength: 10, viscousDrag: 0.02 },
  takeUp: { hubRadius: 0.05, dryInertia: 0.02, initialLength: 1, viscousDrag: 0.035 },
  feedBrake: 0.1,
  takeUpTorque: 1.2,
  spanStiffness: 1200,
  feedSpanLength: 0.6,
  takeUpSpanLength: 0.6,
  filmThickness: 0.000125,
  filmLinearDensity: 0.005,
  lineSpeed: 0.25,
  startTime: 0,
  rampTime: 0,
});

const load = (rate = 0) => ProjectorTransportSolver.load({ id: 'projection', rate });

function worldFor(solver, setup, rate = filmRate, origin = [0, 0, 0]) {
  return new PhysicsWorld({ rate }).add(solver, setup, origin);
}

function near(actual, expected, bound = 64 * Number.EPSILON * Math.max(1, Math.abs(expected))) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= bound, actual + ' versus ' + expected);
}

// Area of the packed annulus and inertia of a uniform annular film roll.
function radiusFor(reel, length, thickness) {
  return Math.sqrt(reel.hubRadius * reel.hubRadius + (thickness * length) / Math.PI);
}

function inertiaFor(reel, setup, radius) {
  const woundMass = setup.filmLinearDensity * reel.initialLength;
  return reel.dryInertia + (woundMass * (reel.hubRadius * reel.hubRadius + radius * radius)) / 2;
}

function firstStep(reel, setup, sign, drive, regime) {
  const radius = radiusFor(reel, reel.initialLength, setup.filmThickness);
  const diagonal = inertiaFor(reel, setup, radius) + dt * reel.viscousDrag;
  const driveImpulse = dt * drive;
  const initialGateTravel = -dt * sign * setup.lineSpeed;
  let speed = 0;
  let tension = 0;
  if (regime === 'taut') {
    // Solve the independent 2 × 2 angular impulse and Hooke equations by Cramer's rule.
    const reaction = sign * dt * radius;
    const stretchCoupling = -setup.spanStiffness * reaction;
    const imposedTension = setup.spanStiffness * initialGateTravel;
    const determinant = diagonal - reaction * stretchCoupling;
    speed = (driveImpulse - reaction * imposedTension) / determinant;
    tension = (diagonal * imposedTension - stretchCoupling * driveImpulse) / determinant;
    assert.ok(speed > 0 && tension > 0, 'the chosen fixture engages a moving taut reel');
  } else if (regime === 'slack') {
    speed = driveImpulse / diagonal;
    assert.ok(initialGateTravel + sign * dt * radius * speed < 0, 'the chosen fixture creates slack');
  } else {
    tension = setup.spanStiffness * Math.max(0, initialGateTravel);
    assert.ok(driveImpulse - sign * dt * radius * tension < 0, 'the chosen fixture remains stopped');
  }
  const travel = sign * radius * speed * dt;
  const length = reel.initialLength + travel;
  return {
    length,
    radius: radiusFor(reel, length, setup.filmThickness),
    angularSpeed: speed,
    angle: dt * speed,
    tension,
    extension: initialGateTravel + travel,
  };
}

function compareReel(reel, expected) {
  for (const key of Object.keys(expected)) near(reel[key], expected[key]);
}

function checkFirstStepWork(reel, initial, params, sign, drive) {
  const radius = radiusFor(initial, initial.initialLength, params.filmThickness);
  const inertia = inertiaFor(initial, params, radius);
  const speed = reel.angularSpeed;
  const inputWork = dt * (drive * speed - sign * params.lineSpeed * reel.tension);
  const stored = (inertia * speed * speed + reel.tension * Math.max(0, reel.extension)) / 2;
  const viscousLoss = dt * initial.viscousDrag * speed * speed;
  // From zero initial speed and strain, the implicit step dissipates exactly another copy of the stored energy.
  near(inputWork, stored + stored + viscousLoss);
}

test('projector first-step angular impulse and stretch agree for a taut feed and slack take-up', async () => {
  const solver = await load();
  const params = model();
  const world = worldFor(solver, params);
  world.advance(1);
  const state = solver.state();
  compareReel(state.feed, firstStep(params.feed, params, -1, -params.feedBrake, 'taut'));
  compareReel(state.takeUp, firstStep(params.takeUp, params, 1, params.takeUpTorque, 'slack'));
  checkFirstStepWork(state.feed, params.feed, params, -1, -params.feedBrake);
  checkFirstStepWork(state.takeUp, params.takeUp, params, 1, params.takeUpTorque);
  near(state.filmAdvanced, dt * params.lineSpeed);
  near(state.lineSpeed, params.lineSpeed);
  near(state.motorTorque, params.takeUpTorque);
  assert.ok(state.feed.tension > 0 && state.takeUp.tension === 0);
});

test('projector film reaction slows a taut take-up and a stopped feed retains its zero-speed tension', async () => {
  const [solver, disconnected] = await Promise.all([load(), load()]);
  const params = { ...model(), lineSpeed: 0.02 };
  worldFor(solver, params).advance(1);
  worldFor(disconnected, { ...params, spanStiffness: 0 }).advance(1);
  const state = solver.state();
  compareReel(state.feed, firstStep(params.feed, params, -1, -params.feedBrake, 'stopped'));
  compareReel(state.takeUp, firstStep(params.takeUp, params, 1, params.takeUpTorque, 'taut'));
  checkFirstStepWork(state.feed, params.feed, params, -1, -params.feedBrake);
  checkFirstStepWork(state.takeUp, params.takeUp, params, 1, params.takeUpTorque);
  assert.ok(state.takeUp.angularSpeed < disconnected.state().takeUp.angularSpeed);
  assert.equal(disconnected.state().takeUp.tension, 0);
  assert.equal(state.feed.length, params.feed.initialLength);
  assert.ok(state.feed.tension > 0 && state.takeUp.tension > 0);
});

test('projector integrates a start and a ramp boundary that both fall inside world steps', async () => {
  const solver = await load();
  const params = { ...model(), lineSpeed: 0.24, startTime: dt / 2, rampTime: dt };
  const world = worldFor(solver, params);
  world.advance(1);
  // The first step contains only the first half of the ramp. Its area is one eighth of a full-rate tick.
  near(solver.state().lineSpeed, params.lineSpeed / 8);
  near(solver.state().motorTorque, params.takeUpTorque / 8);
  near(solver.state().filmAdvanced, (params.lineSpeed * dt) / 8);
  world.advance(2);
  near(solver.state().lineSpeed, (7 * params.lineSpeed) / 8);
  near(solver.state().motorTorque, (7 * params.takeUpTorque) / 8);
  near(solver.state().filmAdvanced, params.lineSpeed * dt);
  world.advance(8);
  assert.equal(solver.state().lineSpeed, params.lineSpeed);
  assert.equal(solver.state().motorTorque, params.takeUpTorque);
});

test('projector winding conserves the material ledger and updates radius from the actual stock', async () => {
  const solver = await load();
  const params = { ...model(), takeUpTorque: 0.22, rampTime: 0.25 };
  const world = worldFor(solver, params);
  const material = (state) => state.feed.length + state.takeUp.length - state.feed.extension - state.takeUp.extension;
  const initial = solver.state();
  const seconds = 4;
  const gateTravel = params.lineSpeed * (seconds - params.rampTime / 2);
  const frameCount = seconds / dt;

  // Bound the longest possible slack phase by delaying motor torque to the end
  // of the ramp and using a maximum possible inertia and the minimum radius.
  const speedLimit = params.takeUpTorque / params.takeUp.viscousDrag;
  const radiusLimit = initial.takeUp.radius + (params.filmThickness * speedLimit * seconds) / (2 * Math.PI);
  const lengthLimit = initial.takeUp.length + radiusLimit * speedLimit * seconds;
  const inertiaLimit = inertiaFor({ ...params.takeUp, initialLength: lengthLimit }, params, radiusLimit);
  const q = inertiaLimit / (inertiaLimit + dt * params.takeUp.viscousDrag);
  const availableSteps = (seconds - params.rampTime) / dt;
  const minimumSlackTravel =
    initial.takeUp.radius * speedLimit * dt * (availableSteps - (q * (1 - q ** availableSteps)) / (1 - q));
  assert.ok(minimumSlackTravel > gateTravel, 'the reel must use up the startup slack within the test interval');

  let previous = initial;
  let woundUnderTension = false;
  for (let frame = 1; frame <= frameCount; frame++) {
    world.advance(frame);
    const settled = solver.state();
    if (frame === 1) {
      assert.ok(settled.takeUp.extension < 0);
      assert.equal(settled.takeUp.tension, 0);
    }
    woundUnderTension ||= settled.takeUp.tension > 0 && settled.takeUp.angularSpeed > 0;
    for (const [name, sign] of [
      ['feed', -1],
      ['takeUp', 1],
    ]) {
      const before = previous[name];
      const next = settled[name];
      near(next.radius, radiusFor(params[name], next.length, params.filmThickness));
      near(next.length - before.length, sign * dt * before.radius * next.angularSpeed);
      near(next.angle - before.angle, dt * next.angularSpeed);
      near(next.tension, params.spanStiffness * Math.max(0, next.extension));
      assert.ok(next.angularSpeed >= 0 && next.tension >= 0);
    }
    // Two stock sums and two span subtractions can accumulate roundoff each step.
    near(material(settled), material(initial), 12 * frame * Number.EPSILON * material(initial));
    previous = settled;
  }
  assert.ok(previous.feed.radius < initial.feed.radius);
  assert.ok(previous.takeUp.radius > initial.takeUp.radius);
  assert.ok(previous.feed.tension > 0);
  assert.ok(woundUnderTension);
  assert.ok(previous.feed.angularSpeed > 0 && previous.takeUp.angularSpeed > 0);
  near(previous.filmAdvanced, gateTravel);
  assert.equal(previous.workSteps, frameCount);
});

test('projector winding is frame-rate independent and rewinds exactly through a signed origin shift', async () => {
  const makeParams = () => ({ ...model(), takeUpTorque: 0.22, startTime: 0.125, rampTime: 0.25 });
  const [at24, at30, at60, replay, unshifted] = await Promise.all(Array.from({ length: 5 }, () => load(2)));
  const instances = new Map([
    [24, at24],
    [30, at30],
    [60, at60],
  ]);
  frameRateIndependent((rate) => worldFor(instances.get(rate.num), makeParams(), rate, cell));

  const world = worldFor(replay, makeParams(), filmRate, cell);
  const control = worldFor(unshifted, makeParams(), filmRate, cell);
  world.advance(15);
  const checkpoint = world.takeSnapshot();
  const before = replay.state();
  const port = () => world.fields.port(replay.transportField.name);
  assert.deepEqual(port().cell, cell);
  world.shiftOrigin(cell);
  assert.deepEqual(world.cellOf('projection'), [0, 0, 0]);
  assert.deepEqual(port().cell, [0, 0, 0]);
  assert.deepEqual(replay.state(), before);
  world.advance(60);
  control.advance(60);
  assert.deepEqual(replay.state(), unshifted.state());
  const expected = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  assert.equal(world.hash(), checkpoint.hash);
  assert.deepEqual(world.cellOf('projection'), cell);
  assert.deepEqual(port().cell, cell);
  world.shiftOrigin(cell);
  world.advance(60, { maxTicks: 333 });
  world.settle();
  assert.deepEqual(world.takeSnapshot().bytes, expected.bytes);
});

function codedRepair(fix) {
  return (error) => {
    assert.equal(error.name, 'MargoError');
    assert.equal(error.code, 'state');
    assert.match(error.message, fix);
    assert.match(error.message, /errors#(?:physics-)?projector\b/);
    return true;
  };
}

function rejectSecondStep(world, solver, fix) {
  const accepted = solver.state();
  assert.ok(accepted.workSteps > 0);
  // Set the target frame without executing the solver, so owed-clock metadata already matches.
  assert.equal(world.advance(2, { maxTicks: 1 }), 0);
  const before = world.takeSnapshot();
  const tick = world.tick;
  assert.throws(() => world.settle(), codedRepair(fix));
  assert.equal(world.tick, tick);
  assert.deepEqual(world.takeSnapshot().bytes, before.bytes);
  assert.deepEqual(solver.state(), accepted);
}

test('projector rejects a tick that would exhaust the feed and leaves the prior physical bank and work intact', async () => {
  const solver = await load();
  const params = model();
  params.feed.initialLength = 0.0005;
  const world = worldFor(solver, params);
  world.advance(1);
  const { length } = solver.state().feed;
  assert.ok(length > 0 && length < params.feed.initialLength);
  rejectSecondStep(world, solver, /Add film or reduce the take duration/i);
});

test('projector rejects excessive film stretch before publishing a second step', async () => {
  const solver = await load();
  const params = { ...model(), feedBrake: 2, feedSpanLength: 0.00625 };
  const world = worldFor(solver, params);
  world.advance(1);
  const feed = solver.state().feed;
  near(feed.angularSpeed, 0);
  near(feed.extension, params.lineSpeed * dt);
  assert.ok(2 * feed.extension > params.feedSpanLength);
  rejectSecondStep(world, solver, /shorter step, gentler drive or longer film span/i);
});

test('projector rejects negative shaft inertia and nonfinite span parameters with coded repairs', async () => {
  const [shaft, span] = await Promise.all([load(), load()]);
  const params = model();
  params.feed.dryInertia = -1;
  assert.throws(() => worldFor(shaft, params), codedRepair(/inertia/i));
  assert.throws(() => worldFor(span, { ...model(), spanStiffness: Number.NaN }), codedRepair(/stiffness|span/i));
});
