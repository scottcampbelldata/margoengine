import assert from 'node:assert/strict';
import test from 'node:test';
import { AcousticTube } from '../../dist/acoustic-tube.js';
import { PhysicsWorld, rateOf, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const baseRate = { num: 60, den: 1 };
const baseDt = 1 / baseRate.num;
const zero = [0, 0, 0];
const first = [-211, 19, -48];
const delta = [37, -11, 52];
const shifted = [-248, 30, -100];
const cflLimit = 1 / Math.sqrt(2);
const roundoff = 32 * Number.EPSILON;
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} versus ${expected} ± ${tolerance}`);

function scene(tube, params, { presentation = baseRate, shared = false, cell = zero } = {}) {
  const world = new PhysicsWorld({ rate: presentation, gravity: zero, memory: worldMemory(shared) });
  world.add(tube, params, cell);
  return { tube, world };
}

async function make(params, options) {
  return scene(await AcousticTube.load(), params, options);
}

function assertSnapshot(world, expected) {
  const actual = world.takeSnapshot();
  assert.equal(actual.hash, expected.hash);
  assert.deepEqual(actual.bytes, expected.bytes);
}

function assertPublications({ tube, world }, cell) {
  const ports = tube.exportPorts(world.tick);
  for (const [field, values, centring] of [
    [tube.pressureField, tube.readPressure(), 'cell'],
    [tube.velocityField, tube.readVelocity(), 'face'],
  ]) {
    assert.equal(field.centring, centring);
    for (const port of [world.fields.port(field.name), ports.find((port) => port.field === field.name)]) {
      assert.deepEqual(port.cell, cell);
      assert.equal(port.region.layout, 1);
      assert.equal(port.region.type, 'f64');
      assert.deepEqual(regionWords(world.memory, port.region), values);
    }
  }
}

function cosine(i, k) {
  return Math.cos(k * (i + 0.5));
}

function sine(j, cells, k) {
  return j === 0 || j === cells ? 0 : Math.sin(k * j);
}

function standingMode(params, mode, { mean = 8.75e-6, pressure = 2.25e-5, velocity = -1.125e-5 } = {}) {
  const { cells, soundSpeed, referenceDensity } = params;
  const bulk = referenceDensity * soundSpeed * soundSpeed;
  const k = (mode * Math.PI) / cells;
  const p = Float64Array.from({ length: cells }, (_, i) => bulk * (mean + pressure * cosine(i, k)));
  const v = Float64Array.from({ length: cells + 1 }, (_, j) => soundSpeed * velocity * sine(j, cells, k));
  return { settings: { ...params, initialPressure: p, initialVelocity: v }, k, bulk, mean, pressure, velocity };
}

// Differences of the face sine and cell cosine both introduce γ = 2sin(k/2).
// Rescaling the modal pressure by sqrt(1 − r²γ²/4) makes the Verlet update a rotation.
function discreteMode(mode, r, ticks) {
  const half = r * Math.sin(mode.k / 2);
  const weight = Math.sqrt(1 - half * half);
  const angle = 2 * Math.asin(half);
  const phase = ticks * angle;
  return {
    pressure: mode.pressure * Math.cos(phase) - (mode.velocity / weight) * Math.sin(phase),
    velocity: mode.velocity * Math.cos(phase) + weight * mode.pressure * Math.sin(phase),
    angle,
    weight,
  };
}

function checkMode(tube, mode, r, ticks) {
  const expected = discreteMode(mode, r, ticks);
  const pressure = tube.readPressure();
  const velocity = tube.readVelocity();
  const { cells, soundSpeed } = mode.settings;
  const scale = Math.abs(mode.mean) + Math.abs(mode.pressure) + Math.abs(mode.velocity);
  const tolerance = roundoff * Math.max(1, ticks) * scale;
  assert.equal(pressure.length, cells);
  assert.equal(velocity.length, cells + 1);
  for (let i = 0; i < cells; i++)
    near(pressure[i] / mode.bulk, mode.mean + expected.pressure * cosine(i, mode.k), tolerance);
  for (let j = 0; j <= cells; j++)
    near(velocity[j] / soundSpeed, expected.velocity * sine(j, cells, mode.k), tolerance);
}

function invariants(tube, bulk, speed, r) {
  const pressure = tube.readPressure().map((value) => value / bulk);
  const velocity = tube.readVelocity().map((value) => value / speed);
  let sum = 0;
  let pressureEnergy = 0;
  let gradientEnergy = 0;
  for (let i = 0; i < pressure.length; i++) {
    sum += pressure[i];
    pressureEnergy += pressure[i] ** 2;
    if (i > 0) gradientEnergy += (pressure[i] - pressure[i - 1]) ** 2;
  }
  const velocityEnergy = velocity.reduce((total, value) => total + value ** 2, 0);
  return {
    mean: sum / pressure.length,
    energy: pressureEnergy + velocityEnergy - (r * r * gradientEnergy) / 4,
  };
}

test('a rigid-ended standing wave follows its modal phase and preserves modified energy and mean pressure', async () => {
  const mode = standingMode({ cells: 31, spacing: 1, soundSpeed: 343, referenceDensity: 1.2 }, 3);
  const subject = await make(mode.settings);
  const { tube, world } = subject;
  const level = tube.describe().stableRate();
  assert.equal(level, 4);
  const r = mode.settings.soundSpeed / (mode.settings.spacing * rateOf(level));
  assert.ok(r <= cflLimit && 2 * r > cflLimit);
  const initial = invariants(tube, mode.bulk, mode.settings.soundSpeed, r);
  for (const frame of [1, 7, 33, 87, 165]) {
    world.advance(frame);
    const ticks = frame * (1 << level);
    checkMode(tube, mode, r, ticks);
    const current = invariants(tube, mode.bulk, mode.settings.soundSpeed, r);
    const bound = roundoff * (ticks + mode.settings.cells);
    near(current.mean, initial.mean, bound * (Math.abs(mode.mean) + Math.abs(mode.pressure)));
    near(current.energy, initial.energy, bound * initial.energy);
    const velocity = tube.readVelocity();
    assert.equal(velocity[0], 0);
    assert.equal(velocity[velocity.length - 1], 0);
  }
  assertPublications(subject, zero);
  const copy = tube.readPressure();
  const accepted = copy.slice();
  copy.fill(17);
  assert.deepEqual(tube.readPressure(), accepted);
});

test('halving the spacing reduces the measured continuum phase error at fixed acoustic Courant number', async () => {
  const length = 64;
  const speed = 300;
  const frame = 7;
  const continuumPhase = (3 * Math.PI * speed * frame * baseDt) / length;
  const errors = [];
  for (const cells of [16, 32]) {
    const mode = standingMode({ cells, spacing: length / cells, soundSpeed: speed, referenceDensity: 1.2 }, 3, {
      mean: 0,
      pressure: 2.25e-5,
      velocity: 0,
    });
    const { tube, world } = await make(mode.settings);
    const level = tube.describe().stableRate();
    const r = speed / (mode.settings.spacing * rateOf(level));
    const ticks = frame * (1 << level);
    assert.equal(r, 0.625);
    world.advance(frame);
    const pressure = tube.readPressure();
    const velocity = tube.readVelocity();
    const p = ((2 / cells) * pressure.reduce((value, sample, i) => value + sample * cosine(i, mode.k), 0)) / mode.bulk;
    const v = ((2 / cells) * velocity.reduce((value, sample, j) => value + sample * sine(j, cells, mode.k), 0)) / speed;
    const { angle, weight } = discreteMode(mode, r, ticks);
    // The modal energy axes convert to a unit vector. Its chord length against the continuum
    // is 2sin(|phase error|/2), so the test has no need for an arbitrary dispersion tolerance.
    const error = Math.hypot(
      p / mode.pressure - Math.cos(continuumPhase),
      v / (weight * mode.pressure) - Math.sin(continuumPhase),
    );
    const chord = 2 * Math.abs(Math.sin((ticks * angle - continuumPhase) / 2));
    near(error, chord, roundoff * (ticks + cells));
    errors.push(error);
  }
  assert.ok(errors[1] > 0 && errors[1] < errors[0]);
});

test('a right-travelling sound pulse reflects with the pressure sign preserved and velocity reversed', async () => {
  const cells = 256;
  const spacing = 0.125;
  const soundSpeed = 300;
  const referenceDensity = 1.2;
  const bulk = referenceDensity * soundSpeed ** 2;
  const centre = 12;
  const width = 4;
  const length = cells * spacing;
  const scale = 1e-5;
  const packet = (x) => {
    const offset = Math.abs(x - centre);
    return offset < width ? scale * Math.cos((Math.PI * offset) / (2 * width)) ** 4 : 0;
  };
  const { tube, world } = await make({
    cells,
    spacing,
    soundSpeed,
    referenceDensity,
    initialPressure: Float64Array.from({ length: cells }, (_, i) => bulk * packet((i + 0.5) * spacing)),
    initialVelocity: Float64Array.from({ length: cells + 1 }, (_, i) => soundSpeed * packet(i * spacing)),
  });
  const maxCell = (pressure) => pressure.reduce((peak, value, i) => (value > pressure[peak] ? i : peak), 0);
  const see = (frame, expectedX, velocitySign) => {
    world.advance(frame);
    const pressure = tube.readPressure();
    const velocity = tube.readVelocity();
    const peak = maxCell(pressure);
    assert.equal(velocity[0], 0);
    assert.equal(velocity[cells], 0);
    assert.ok(pressure[peak] > 0);
    // The pulse centre lies on a face. Either adjacent centre samples its resolved peak.
    near((peak + 0.5) * spacing, expectedX, spacing / 2);
    if (velocitySign) assert.ok(velocity[Math.round(expectedX / spacing)] * velocitySign > 0);
    return pressure[peak];
  };
  const incoming = see(1, centre + soundSpeed * baseDt, 1);
  const impact = see(4, length, 0);
  assert.ok(impact > incoming, 'incident and reflected compressions add at the rigid end');
  see(5, 2 * length - (centre + 5 * soundSpeed * baseDt), -1);
});

test('a late compression outside the small-signal range leaves all pressure, velocity and ports untouched', async () => {
  const soundSpeed = 300;
  const referenceDensity = 1.2;
  const bulk = referenceDensity * soundSpeed ** 2;
  const setup = {
    cells: 5,
    spacing: 10,
    soundSpeed,
    referenceDensity,
    initialPressure: 0.045 * bulk,
    initialVelocity: Float64Array.of(0, 0, 0, 0.02 * soundSpeed, -0.02 * soundSpeed, 0),
  };
  for (const shared of [false, true]) {
    const subject = await make(setup, { shared, cell: first });
    const control = await make(setup, { shared, cell: first });
    const { world, tube } = subject;
    const saved = world.takeSnapshot();
    const context = { tick: 0, level: 0, seed: 1, cell: first, inputs: new Map() };
    // The initially constant pressure does not change half-step velocity. The fourth cell then
    // receives a normalized compression of 0.5 * (0.02 − (−0.02)), moving 0.045 outside the limit.
    assert.throws(() => tube.step(context, baseDt), {
      name: 'MargoError',
      code: 'state',
      message:
        /Reduce the pressure or particle velocity amplitude to stay within the 5% small-signal range.*#physics-acoustic-tube/,
    });
    assertSnapshot(world, saved);
    assertPublications(subject, first);
    assert.throws(() => tube.step(context, 2 * baseDt), {
      name: 'MargoError',
      code: 'state',
      message: /Use the tube's stable dyadic step.*Increase the clock rate or widen the cells.*#physics-acoustic-tube/,
    });
    assertSnapshot(world, saved);
    const finer = { ...context, level: 3 };
    tube.step(finer, baseDt / 8);
    control.tube.step(finer, baseDt / 8);
    near(tube.readPressure()[3] / bulk, 0.0475, roundoff);
    assertSnapshot(world, control.world.takeSnapshot());
  }
});

test('setup names the repair for unresolvable spacing and nonzero rigid-face velocities', async () => {
  const tube = await AcousticTube.load();
  const world = new PhysicsWorld({ rate: baseRate, memory: worldMemory(false) });
  assert.throws(() => world.add(tube, { cells: 3, spacing: 0.01 }), {
    name: 'MargoError',
    code: 'state',
    message: /Increase spacing or reduce sound speed.*7,680 Hz world rate.*#physics-acoustic-tube/,
  });
  assert.throws(() => world.add(tube, { cells: 3, spacing: 8, initialVelocity: [0, 0, 0, 0.01] }), {
    name: 'MargoError',
    code: 'state',
    message: /Set the two rigid end-face velocities to zero.*#physics-acoustic-tube/,
  });
  world.add(tube, { cells: 3, spacing: 8 });
  world.advance(1);
  assert.deepEqual(tube.readPressure(), new Float64Array(3));
  assert.deepEqual(tube.readVelocity(), new Float64Array(4));
});

test('the full 16,385-cell wave matches its mode and capped replay includes the last cell and face', async () => {
  const mode = standingMode({ cells: 16_385, spacing: 2, soundSpeed: 300, referenceDensity: 1.15 }, 103);
  const subject = await make(mode.settings, { shared: true });
  const { tube, world } = subject;
  world.advance(7);
  const saved = world.takeSnapshot();
  const frame = 21;
  world.advance(frame);
  const level = tube.describe().stableRate();
  checkMode(tube, mode, mode.settings.soundSpeed / (mode.settings.spacing * rateOf(level)), frame * (1 << level));
  assertPublications(subject, zero);
  const accepted = world.takeSnapshot();
  world.restoreSnapshot(saved.bytes);
  world.advance(frame, { maxTicks: 333 });
  world.settle();
  assertSnapshot(world, accepted);
});

test('signed acoustic fields replay at 24, 30 and 60 fps and between plain and shared memory', async () => {
  const { settings } = standingMode({ cells: 25, spacing: 8, soundSpeed: 300, referenceDensity: 1.2 }, 4);
  const tubes = await Promise.all(Array.from({ length: 5 }, () => AcousticTube.load()));
  const attach = (presentation) => scene(tubes.pop(), settings, { cell: first, presentation }).world;
  frameRateIndependent(attach);
  seekEqualsContinuous(() => attach({ num: 24, den: 1 }), { frames: 24, at: 8 });
  const subject = await make(settings, { cell: first });
  const shared = await make(settings, { cell: first, shared: true });
  const { tube, world } = subject;
  assertPublications(subject, first);
  world.advance(17);
  const saved = world.takeSnapshot();
  world.advance(60);
  shared.world.advance(60);
  assertSnapshot(shared.world, world.takeSnapshot());
  world.restoreSnapshot(saved.bytes);
  assertPublications(subject, first);
  const pressure = tube.readPressure();
  const velocity = tube.readVelocity();
  world.shiftOrigin(delta);
  assert.deepEqual(tube.grid(), { cells: settings.cells, spacing: settings.spacing, cell: shifted });
  assertPublications(subject, shifted);
  assert.deepEqual(tube.readPressure(), pressure);
  assert.deepEqual(tube.readVelocity(), velocity);
  const originCheckpoint = world.takeSnapshot();
  world.advance(60);
  const accepted = world.takeSnapshot();
  assert.deepEqual(tube.readPressure(), shared.tube.readPressure());
  assert.deepEqual(tube.readVelocity(), shared.tube.readVelocity());
  world.restoreSnapshot(originCheckpoint.bytes);
  assertPublications(subject, shifted);
  world.advance(60);
  assertSnapshot(world, accepted);
});
