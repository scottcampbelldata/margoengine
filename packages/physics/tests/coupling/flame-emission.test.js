import assert from 'node:assert/strict';
import test from 'node:test';
import { FlameEmission } from '../../dist/flame-emission.js';
import { SmokeFlowSolver } from '../../dist/smoke-flow.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const zero = [0, 0, 0];
const first = [-211, 19, -48];
const delta = [37, -11, 52];
const shifted = [-248, 30, -100];
const rate = { num: 60, den: 1 };
const dt = 1 / rate.num;
const sigma = 5.670374419e-8;
const referenceTemperature = 293.15;
const massAbsorption = 0.625;
const gravity = [0, -9.81, 0];
const roundoff = 32 * Number.EPSILON;
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} versus ${expected} ± ${tolerance}`);

async function load(level = 0) {
  const smoke = await SmokeFlowSolver.load();
  const emission = await FlameEmission.load({
    densityField: smoke.densityField,
    temperatureField: smoke.temperatureField,
    rate: level,
  });
  return { smoke, emission };
}

function scene(
  pair,
  settings,
  { presentation = rate, shared = false, cell = zero, acceleration = zero, absorption = massAbsorption } = {},
) {
  const { smoke, emission } = pair;
  const world = new PhysicsWorld({ rate: presentation, gravity: acceleration, memory: worldMemory(shared) });
  world.add(smoke, settings, cell);
  world.add(
    emission,
    {
      cellCount: settings.cells.reduce((count, axis) => count * axis, 1),
      referenceTemperature: settings.referenceTemperature ?? referenceTemperature,
      massAbsorption: absorption,
    },
    cell,
  );
  world.couple([smoke.describe().id, emission.describe().id], 'staggered');
  return { ...pair, world };
}

async function make(settings, options, level) {
  return scene(await load(level), settings, options);
}

function stillField(density, temperature) {
  return {
    cells: [density.length, 1, 1],
    spacing: 0.25,
    referenceTemperature,
    initial: { density: Float64Array.from(density), temperature: Float64Array.from(temperature) },
  };
}

function kilnField() {
  const cells = [8, 8, 3];
  const faceX = 4;
  const count = cells[0] * cells[1] * cells[2];
  const warmHalf = (value) =>
    Float64Array.from({ length: count }, (_, index) => (index % cells[0] < faceX ? value : 0));
  return {
    cells,
    spacing: 0.25,
    referenceTemperature,
    initial: { density: warmHalf(0.5), temperature: warmHalf(25) },
    doorway: { faceX, y: [1, 7], z: [1, 2], opensAt: 0.125, closesAt: 0.75 },
  };
}

function assertSnapshot(world, expected) {
  const actual = world.takeSnapshot();
  assert.equal(actual.hash, expected.hash);
  assert.deepEqual(actual.bytes, expected.bytes);
}

function assertPublication({ world, emission }, cell) {
  const direct = emission.exportPorts(world.tick).find((port) => port.field === emission.emissionField.name);
  const published = world.fields.port(emission.emissionField.name);
  for (const port of [published, direct]) {
    assert.deepEqual(port.cell, cell);
    assert.equal(port.region.type, 'f64');
    assert.equal(port.region.layout, 1);
    assert.deepEqual(regionWords(world.memory, port.region), emission.readEmission());
  }
}

function externalInputs({ world, smoke }, authoredDensity, authoredTemperature) {
  const memory = worldMemory(false);
  const word = Float64Array.BYTES_PER_ELEMENT;
  const count = authoredDensity.length;
  const density = new Float64Array(memory.buffer, word, count);
  const temperature = new Float64Array(memory.buffer, (count + 1) * word, count);
  density.set(authoredDensity);
  temperature.set(authoredTemperature);
  const inputs = new Map(
    [
      [smoke.densityField, density],
      [smoke.temperatureField, temperature],
    ].map(([field, values]) => {
      const port = world.fields.port(field.name);
      return [field.name, { ...port, tick: 1, region: { ...port.region, byteOffset: values.byteOffset, memory } }];
    }),
  );
  return { density, temperature, inputs };
}

function checkRadiance(emission, density, anomaly, absorption = massAbsorption, reference = referenceTemperature) {
  if (density === 0 || anomaly <= 0 || absorption === 0) {
    assert.equal(emission, 0);
    return;
  }
  const scale = (absorption * density * sigma) / Math.PI;
  const hotPower = (reference + anomaly) ** 4;
  const ambientPower = reference ** 4;
  // The independent fourth-power difference loses bits when the two powers are close.
  near(emission, scale * (hotPower - ambientPower), roundoff * scale * (hotPower + ambientPower));
  assert.ok(emission > 0);
}

test('the gray radiant law tracks live smoke and leaves cold, ambient and empty cells dark', async () => {
  const subject = await make(stillField([0.5, 1, 4, 4, 0, 0.25, 0.5], [20, 20, 0, -15, 35, 10, 30]));
  const { smoke, emission, world } = subject;
  for (const frame of [0, 1, 6]) {
    world.advance(frame);
    const actual = emission.readEmission();
    const density = smoke.density();
    const temperature = smoke.temperature();
    for (const [index, value] of actual.entries()) checkRadiance(value, density[index], temperature[index]);
    assert.equal(actual[1], 2 * actual[0]);
    assert.ok(actual[6] > actual[0]);
    assertPublication(subject, zero);
    const detachedCopy = emission.readEmission();
    detachedCopy.fill(0);
    assert.deepEqual(emission.readEmission(), actual);
  }
  const transparent = await make(stillField([1], [25]), { absorption: 0 });
  transparent.world.advance(1);
  assert.deepEqual(transparent.emission.readEmission(), new Float64Array(1));
});

test('a positive anomaly smaller than a kelvin ulp still emits its first-order radiant excess', async () => {
  const tiny = 2 ** -60;
  const density = 0.5;
  assert.equal(referenceTemperature + tiny, referenceTemperature);
  const { smoke, emission, world } = await make(stillField([density, density, density], [tiny, -tiny, 0]));
  world.advance(1);
  assert.deepEqual(smoke.temperature(), Float64Array.of(tiny, -tiny, 0));
  const actual = emission.readEmission();
  const scale = (massAbsorption * density * sigma) / Math.PI;
  const firstDerivative = 4 * referenceTemperature ** 3 * scale;
  const firstOrder = tiny * firstDerivative;
  const remainder =
    scale * (6 * referenceTemperature ** 2 * tiny ** 2 + 4 * referenceTemperature * tiny ** 3 + tiny ** 4);
  near(actual[0], firstOrder, roundoff * firstOrder + remainder);
  assert.ok(actual[0] > 0);
  assert.equal(actual[1], 0);
  assert.equal(actual[2], 0);
});

test('the representable radiant range survives overflowing fourth powers and subnormal anomalies', async () => {
  const subject = await make(stillField([0.25, 0.5], [12, 18]));
  const { emission } = subject;
  const high = 2 ** 300;
  const low = 16 * Number.MIN_VALUE;
  const { inputs } = externalInputs(subject, [2 ** -700, 1], [high, low]);
  emission.step({ tick: 1, level: 0, seed: 1, inputs, cell: zero }, dt);
  const actual = emission.readEmission();
  const gain = (massAbsorption * sigma) / Math.PI;
  assert.equal(high ** 4, Infinity);
  // Here ρd⁴ = 2^500. Relative to d⁴, the terms involving the reference are below one ulp.
  const highExpected = gain * 2 ** 500;
  near(actual[0], highExpected, roundoff * highExpected);
  const lowUlpCount = Math.round(16 * gain * 4 * referenceTemperature ** 3);
  assert.ok(lowUlpCount > 0);
  assert.equal(actual[1], lowUlpCount * Number.MIN_VALUE);
});

test('a finer optical observer holds accepted 60 Hz inputs between smoke ticks', async () => {
  const settings = {
    ...stillField([0.5], [15]),
    source: { density: Float64Array.of(0.125), temperature: Float64Array.of(30) },
  };
  const subject = await make(settings, { presentation: { num: 120, den: 1 } }, 1);
  const { world, smoke, emission } = subject;
  const initial = emission.readEmission()[0];
  world.advance(1);
  assert.equal(emission.readEmission()[0], initial);
  assert.equal(smoke.temperature()[0], 15);
  world.advance(2);
  const updated = emission.readEmission()[0];
  assert.equal(smoke.temperature()[0], 15.5);
  checkRadiance(updated, smoke.density()[0], 15.5);
  assert.ok(updated > initial);
  world.advance(3);
  assert.equal(emission.readEmission()[0], updated);
  assertPublication(subject, zero);
});

test('kiln doorway advection carries visible emission downstream without changing the gas state', async () => {
  const settings = kilnField();
  const subject = await make(settings, { acceleration: gravity });
  const control = await SmokeFlowSolver.load();
  const withoutOptics = new PhysicsWorld({ rate, gravity, memory: worldMemory(false) }).add(control, settings);
  const { smoke, emission, world } = subject;
  const { cells, doorway } = settings;
  const inReceivingChamber = (radiance, index) => index % cells[0] >= doorway.faceX && radiance > 0;
  world.advance(7);
  assert.ok(!emission.readEmission().some(inReceivingChamber));
  for (const frame of [18, 36]) {
    world.advance(frame);
    withoutOptics.advance(frame);
    assert.deepEqual(smoke.density(), control.density());
    assert.deepEqual(smoke.temperature(), control.temperature());
    assert.deepEqual(smoke.velocities(), control.velocities());
    assert.deepEqual(smoke.work(), control.work());
    const density = smoke.density();
    const temperature = smoke.temperature();
    const radiance = emission.readEmission();
    for (const [index, value] of radiance.entries()) checkRadiance(value, density[index], temperature[index]);
    assert.ok(radiance.some(inReceivingChamber));
    assert.ok(smoke.work().doorOutflow > 0 && smoke.work().doorInflow > 0);
    assertPublication(subject, zero);
  }
});

test('12,317 nonuniform smoke cells preserve the optical field including the last scalar lane', async () => {
  const cells = [113, 109, 1];
  const count = cells[0] * cells[1];
  const density = Float64Array.from({ length: count }, (_, index) => (index % 23) / 64);
  const temperature = Float64Array.from({ length: count }, (_, index) => (index % 29) - 7);
  density[count - 1] = 0.625;
  temperature[count - 1] = 30;
  const subject = await make({ cells, spacing: 0.0625, initial: { density, temperature } }, { shared: true });
  const { world, emission } = subject;
  world.advance(5);
  const checkpoint = world.takeSnapshot();
  world.advance(12);
  const accepted = world.takeSnapshot();
  const radiance = emission.readEmission();
  assert.equal(radiance.length, count);
  for (const [index, value] of radiance.entries()) checkRadiance(value, density[index], temperature[index]);
  assert.ok(radiance[count - 1] > radiance[count - 2]);
  assertPublication(subject, zero);
  world.restoreSnapshot(checkpoint.bytes);
  world.advance(12, { maxTicks: 333 });
  world.settle();
  assertSnapshot(world, accepted);
});

test('late negative, subabsolute and overflowing input rows preserve the whole accepted optical field', async () => {
  const settings = stillField([0.25, 0.5, 1], [12, 18, 24]);
  const repair = {
    name: 'MargoError',
    code: 'state',
    message:
      /Supply finite nonnegative densities and temperatures above absolute zero.*keep the radiant source representable.*#physics-flame-emission/,
  };
  for (const shared of [false, true]) {
    const subject = await make(settings, { shared, cell: first });
    const control = await make(settings, { shared, cell: first });
    const { world, emission } = subject;
    world.advance(1);
    control.world.advance(1);
    const snapshot = world.takeSnapshot();
    const accepted = emission.readEmission();
    const { density, temperature, inputs } = externalInputs(subject, [0.75, 0.875, 1.25], [22, 26, 36]);
    const step = (solver) => solver.step({ tick: 1, level: 0, seed: 1, inputs, cell: first }, dt);
    for (const [badDensity, badAnomaly] of [
      [-1, 36],
      [1.25, -referenceTemperature - 1],
      [Number.MAX_VALUE, 1000],
    ]) {
      density[2] = badDensity;
      temperature[2] = badAnomaly;
      assert.throws(() => step(emission), repair);
      assertSnapshot(world, snapshot);
      assert.deepEqual(emission.readEmission(), accepted);
      assertPublication(subject, first);
    }
    density[2] = 1.25;
    temperature[2] = 36;
    step(emission);
    step(control.emission);
    for (const [index, value] of emission.readEmission().entries())
      checkRadiance(value, density[index], temperature[index]);
    assertSnapshot(world, control.world.takeSnapshot());
  }
});

test('signed kiln emission replays at 24, 30 and 60 fps and between memory modes', async () => {
  const settings = kilnField();
  const pairs = await Promise.all(Array.from({ length: 5 }, () => load()));
  const attach = (presentation) =>
    scene(pairs.pop(), settings, { cell: first, presentation, acceleration: gravity }).world;
  frameRateIndependent(attach);
  seekEqualsContinuous(() => attach({ num: 24, den: 1 }), { frames: 24, at: 8 });

  const subject = await make(settings, { cell: first, acceleration: gravity });
  const shared = await make(settings, { cell: first, acceleration: gravity, shared: true });
  assertPublication(subject, first);
  subject.world.advance(17);
  const checkpoint = subject.world.takeSnapshot();
  subject.world.advance(60);
  shared.world.advance(60);
  assertSnapshot(shared.world, subject.world.takeSnapshot());
  subject.world.restoreSnapshot(checkpoint.bytes);
  assertPublication(subject, first);
  const prior = subject.emission.readEmission();
  subject.world.shiftOrigin(delta);
  assertPublication(subject, shifted);
  assert.deepEqual(subject.emission.readEmission(), prior);
  const shiftedCheckpoint = subject.world.takeSnapshot();
  subject.world.advance(60);
  const accepted = subject.world.takeSnapshot();
  assert.deepEqual(subject.emission.readEmission(), shared.emission.readEmission());
  assert.deepEqual(subject.smoke.density(), shared.smoke.density());
  assert.deepEqual(subject.smoke.temperature(), shared.smoke.temperature());
  subject.world.restoreSnapshot(shiftedCheckpoint.bytes);
  assertPublication(subject, shifted);
  subject.world.advance(60);
  assertSnapshot(subject.world, accepted);
});
