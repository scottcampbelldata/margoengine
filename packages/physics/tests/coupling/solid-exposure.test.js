import assert from 'node:assert/strict';
import test from 'node:test';
import { SolidExposure } from '../../dist/solid-exposure.js';
import { HeatConduction } from '../../dist/thermal.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const zero = [0, 0, 0];
const first = [-211, 19, -48];
const delta = [37, -11, 52];
const shifted = [-248, 30, -100];
const baseRate = { num: 60, den: 1 };
const dt = 1 / baseRate.num;
const reference = 370;
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} versus ${expected} ± ${tolerance}`);

async function load(rate = 0) {
  const heat = await HeatConduction.load();
  const exposure = await SolidExposure.load({ temperatureField: heat.temperatureField, rate });
  return { heat, exposure };
}

function scene(pair, settings, { presentation = baseRate, shared = false, cell = zero, threshold = reference } = {}) {
  const { heat, exposure } = pair;
  const world = new PhysicsWorld({ rate: presentation, memory: worldMemory(shared) });
  world.add(heat, settings, cell);
  const initialTemperature = heat.readTemperature();
  world.add(
    exposure,
    { cellCount: initialTemperature.length, initialTemperature, referenceTemperature: threshold },
    cell,
  );
  world.couple([heat.id, exposure.describe().id], 'staggered');
  return { ...pair, world, initialTemperature };
}

async function make(settings, options, rate) {
  return scene(await load(rate), settings, options);
}

function ramp(initial, kelvinPerSecond) {
  const heatCapacity = 8;
  return {
    dimensions: [1, 1, 1],
    materials: { heatCapacity, conductivity: 0 },
    initialTemperature: initial,
    boundaries: { xMin: { kind: 'flux', wattsPerSquareMetre: heatCapacity * kelvinPerSecond } },
  };
}

function assertSnapshot(world, expected) {
  const actual = world.takeSnapshot();
  assert.equal(actual.hash, expected.hash);
  assert.deepEqual(actual.bytes, expected.bytes);
}

function assertPublication({ world, exposure }, cell) {
  const direct = exposure.exportPorts(world.tick).find((port) => port.field === exposure.exposureField.name);
  const retained = world.fields.port(exposure.exposureField.name);
  for (const port of [retained, direct]) {
    assert.deepEqual(port.cell, cell);
    assert.equal(port.region.type, 'f64');
    assert.equal(port.region.layout, 1);
    assert.deepEqual(regionWords(world.memory, port.region), exposure.readExposure());
  }
}

// The primitive of max(0,a+bt) is max(0,a+bt)^2/(2b) when b is nonzero.
function linearExposure(start, end, seconds) {
  if (start === end) return Math.max(start, 0) * seconds;
  const primitive = (value) => Math.max(value, 0) ** 2;
  return (primitive(end) - primitive(start)) / (2 * ((end - start) / seconds));
}

test('live heat flux crosses the reference both directions with the exact triangular exposure', async () => {
  for (const sign of [-1, 1]) {
    const excess = -sign * 3.25;
    const slope = sign * 300;
    const fixture = await make(ramp(reference + excess, slope));
    const { heat, exposure, world } = fixture;
    const independentHeat = await HeatConduction.load();
    const withoutExposure = new PhysicsWorld({ rate: baseRate, memory: worldMemory(false) }).add(
      independentHeat,
      ramp(reference + excess, slope),
    );
    assert.deepEqual(exposure.readExposure(), new Float64Array(1));
    for (const frame of [1, 2, 3, 9]) {
      world.advance(frame);
      withoutExposure.advance(frame);
      const end = excess + slope * frame * dt;
      near(heat.readTemperature()[0], reference + end, 16 * Number.EPSILON * reference);
      assert.deepEqual(heat.readTemperature(), independentHeat.readTemperature());
      const expected = linearExposure(excess, end, frame * dt);
      near(exposure.readExposure()[0], expected, 128 * Number.EPSILON * Math.max(1, expected));
      assertPublication(fixture, zero);
    }
    if (sign < 0) {
      const afterwards = exposure.readExposure()[0];
      world.advance(16);
      assert.equal(exposure.readExposure()[0], afterwards);
    }
  }
});

test('an observer on a finer clock holds only the available source publication', async () => {
  const halfStep = dt / 2;
  const initialExcess = 3.25;
  const temperatureRise = 4;
  const subject = await make(
    ramp(reference + initialExcess, temperatureRise / dt),
    { presentation: { num: 120, den: 1 } },
    1,
  );
  const { heat, exposure, world } = subject;
  assert.equal(heat.describe().stableRate(), 0);
  world.advance(1);
  // The first observer substep precedes the heat tick. It only sees the initial publication.
  assert.equal(heat.readTemperature()[0], reference + initialExcess);
  const heldExposure = initialExcess * halfStep;
  near(exposure.readExposure()[0], heldExposure, 8 * Number.EPSILON);
  world.advance(2);
  assert.equal(heat.readTemperature()[0], reference + initialExcess + temperatureRise);
  const next = heldExposure + (initialExcess + temperatureRise / 2) * halfStep;
  near(exposure.readExposure()[0], next, 8 * Number.EPSILON);
  world.advance(3);
  assert.equal(heat.readTemperature()[0], reference + initialExcess + temperatureRise);
  near(exposure.readExposure()[0], next + (initialExcess + temperatureRise) * halfStep, 8 * Number.EPSILON);
  assertPublication(subject, zero);
});

test('diffusion spreads the thermal dose across conducting neighbours and leaves an insulated cell clear', async () => {
  const conductivity = 10;
  const heatCapacity = 2;
  const mean = reference + 2;
  const amplitude = 8;
  const insulated = reference - 9;
  const material = [
    { conductivity, heatCapacity },
    { conductivity: 0, heatCapacity },
  ];
  const fixture = await make({
    dimensions: [3, 1, 1],
    materials: material,
    materialIndices: [0, 0, 1],
    initialTemperature: [mean + amplitude, mean - amplitude, insulated],
  });
  const { heat, exposure, world } = fixture;
  const decay = 1 - (2 * conductivity * dt) / heatCapacity;
  const theory = (frame) => {
    const amplitudeAtFrame = amplitude * decay ** frame;
    return [mean + amplitudeAtFrame, mean - amplitudeAtFrame, insulated];
  };
  const sum = [0, 0, 0];
  const crossingFrame = Math.log((mean - reference) / amplitude) / Math.log(decay);
  for (let frame = 1; frame <= 22; frame++) {
    world.advance(frame);
    const previous = theory(frame - 1);
    const next = theory(frame);
    const observed = heat.readTemperature();
    const dose = exposure.readExposure();
    for (let i = 0; i < observed.length; i++) {
      const roundoff = 32 * Number.EPSILON * reference * frame;
      near(observed[i], next[i], roundoff);
      sum[i] += linearExposure(previous[i] - reference, next[i] - reference, dt);
      near(dose[i], sum[i], frame * dt * roundoff);
    }
    assert.equal(dose[2], 0);
    if (frame < crossingFrame) assert.equal(dose[1], 0);
    else assert.ok(dose[0] > dose[1] && dose[1] > 0);
  }
  assertPublication(fixture, zero);
});

test('16,641 insulated temperature cells preserve uniform-rate, zero and tail-lane exposure', async () => {
  const edge = 129;
  const count = edge ** 2;
  const plateStart = Float64Array.from({ length: count }, (_, index) => reference + (index % 11) - 5);
  plateStart[count - 1] = reference + 16;
  const fixture = await make(
    {
      dimensions: [edge, edge, 1],
      cellSize: [0.001, 0.001, 0.004],
      materials: { conductivity: 0, heatCapacity: 1_500_000 },
      initialTemperature: plateStart,
    },
    { shared: true },
  );
  const { heat, exposure, world, initialTemperature } = fixture;
  world.advance(17);
  const checkpoint = world.takeSnapshot();
  const frame = 48;
  world.advance(frame);
  assert.deepEqual(heat.readTemperature(), initialTemperature);
  const dose = exposure.readExposure();
  assert.equal(dose.length, count);
  for (const [index, temperature] of initialTemperature.entries()) {
    const excess = Math.max(temperature - reference, 0);
    near(dose[index], excess * frame * dt, 16 * Number.EPSILON * frame * Math.max(1, excess * dt));
  }
  assert.equal(dose[0], 0);
  assert.ok(dose[count - 1] > dose[count - 2]);
  assertPublication(fixture, zero);
  const accepted = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  world.advance(frame, { maxTicks: 333 });
  world.settle();
  assertSnapshot(world, accepted);
});

test('a nonfinite final reading cannot change prior temperatures, exposure or published bytes', async () => {
  const settings = {
    dimensions: [3, 1, 1],
    materials: { conductivity: 0, heatCapacity: 8 },
    initialTemperature: [reference + 1, reference + 2, reference + 3],
  };
  for (const shared of [false, true]) {
    const subject = await make(settings, { shared, cell: first });
    const control = await make(settings, { shared, cell: first });
    const { heat, exposure, world } = subject;
    world.advance(1);
    control.world.advance(1);
    const saved = world.takeSnapshot();
    const dose = exposure.readExposure();
    assert.ok(dose.every((value) => value > 0));
    const temperature = heat.readTemperature();
    const port = world.fields.port(heat.temperatureField.name);
    const memory = worldMemory(false);
    const external = new Float64Array(memory.buffer, 8, temperature.length);
    external.set([reference + 11, reference + 12, Number.NaN]);
    const next = { ...port, tick: 1, region: { ...port.region, byteOffset: 8, memory } };
    const step = (solver, input = next) =>
      solver.step({ tick: 1, level: 0, seed: 1, cell: first, inputs: new Map([[port.field, input]]) }, dt);
    assert.throws(() => step(exposure, { ...next, region: { ...next.region, layout: 2 } }), {
      name: 'MargoError',
      code: 'state',
      message: /Publish one layout 1 f64 temperature per solid exposure cell.*#physics-solid-exposure/,
    });
    assert.throws(() => step(exposure, { ...next, cell: shifted }), {
      name: 'MargoError',
      code: 'state',
      message: /Place solid exposure and its temperature grid in the same signed world cell.*#physics-solid-exposure/,
    });
    assert.throws(() => step(exposure), {
      name: 'MargoError',
      code: 'state',
      message: /Supply finite nonnegative temperatures and a representable exposure.*#physics-solid-exposure/,
    });
    assertSnapshot(world, saved);
    assert.deepEqual(heat.readTemperature(), temperature);
    assert.deepEqual(exposure.readExposure(), dose);
    assertPublication(subject, first);
    external[external.length - 1] = reference + 13;
    step(exposure);
    step(control.exposure);
    for (const [index, value] of exposure.readExposure().entries()) {
      const expected = dose[index] + (6 + index) * dt;
      near(value, expected, 16 * Number.EPSILON);
    }
    assertSnapshot(world, control.world.takeSnapshot());
  }
});

test('signed thermal dose fields replay at 24, 30 and 60 fps and in plain and shared memory', async () => {
  const settings = ramp(reference - 3.25, 10);
  const pairs = await Promise.all(Array.from({ length: 5 }, () => load()));
  const attach = (presentation) => scene(pairs.pop(), settings, { cell: first, presentation }).world;
  frameRateIndependent(attach);
  seekEqualsContinuous(() => attach({ num: 24, den: 1 }), { frames: 24, at: 8 });

  const subject = await make(settings, { cell: first });
  const shared = await make(settings, { cell: first, shared: true });
  assertPublication(subject, first);
  subject.world.advance(25);
  const checkpoint = subject.world.takeSnapshot();
  subject.world.advance(75);
  shared.world.advance(75);
  assertSnapshot(shared.world, subject.world.takeSnapshot());
  subject.world.restoreSnapshot(checkpoint.bytes);
  assertPublication(subject, first);
  const dose = subject.exposure.readExposure();
  subject.world.shiftOrigin(delta);
  assertPublication(subject, shifted);
  assert.deepEqual(subject.exposure.readExposure(), dose);
  const shiftedCheckpoint = subject.world.takeSnapshot();
  subject.world.advance(75);
  const accepted = subject.world.takeSnapshot();
  const observed = subject.exposure.readExposure();
  assert.ok(observed[0] > 0);
  assert.deepEqual(observed, shared.exposure.readExposure());
  const callerCopy = subject.exposure.readExposure();
  callerCopy.fill(0);
  assert.deepEqual(subject.exposure.readExposure(), observed);
  subject.world.restoreSnapshot(shiftedCheckpoint.bytes);
  assertPublication(subject, shifted);
  subject.world.advance(75);
  assertSnapshot(subject.world, accepted);
});
