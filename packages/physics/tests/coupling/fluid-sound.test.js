import assert from 'node:assert/strict';
import test from 'node:test';
import { BubbleRing, FluidSoundSolver } from '../../dist/fluid-sound.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';
import { frameRateIndependent } from './harness.js';

const medium = {
  radius: 0.004,
  pressure: 125000,
  density: 1000,
  soundSpeed: 1500,
  viscosity: 0.001,
  surfaceTension: 0.072,
  gasExponent: 1.4,
  thermalDecay: 12,
};
const excitation = { displacement: 0.00008, velocity: 0.09 };
const sampleRate = 44117;
const source = { time: 0.025, position: [0, 0, 0], medium, excitation };
const listener = [3, 0, 0];
const startCell = [-8, 17, -19];
const frameRate = { num: 60, den: 1 };

function near(actual, expected, bound, name) {
  assert.ok(Math.abs(actual - expected) <= bound, `${name}: ${actual}, expected ${expected} ± ${bound}`);
}

// Linear radial pressure balance. The added liquid inertia follows from integrating the radial kinetic energy, and
// stiffness follows from differentiating the gas pressure and the Laplace jump with respect to radius at equilibrium.
function radialOracle(water, motion) {
  const { radius: r, density: rho, pressure, gasExponent, surfaceTension, viscosity, soundSpeed, thermalDecay } = water;
  const area = 4 * Math.PI * r ** 2;
  const gasPressure = pressure + (2 * surfaceTension) / r;
  const mass = rho * area * r;
  const spring = area * ((3 * gasExponent * gasPressure) / r - (2 * surfaceTension) / r ** 2);
  const omega0 = Math.sqrt(spring / mass);
  const radiation = (r * omega0 ** 2) / (2 * soundSpeed);
  const viscous = (2 * viscosity) / (rho * r ** 2);
  const beta = radiation + viscous + thermalDecay;
  const omega = Math.sqrt(omega0 ** 2 - beta ** 2);
  const d = motion.displacement ?? 0;
  const v = motion.velocity ?? 0;
  const sine = (v + beta * d) / omega;
  return {
    mass,
    omega0,
    omega,
    radiation,
    viscous,
    beta,
    energy: (mass * v ** 2 + spring * d ** 2) / 2,
    pressure(time, distance) {
      const t = time - distance / soundSpeed;
      if (t < 0) return 0;
      // Twice differentiate the exact displacement and multiply its volume acceleration by rho / (4π distance).
      const s = Math.sin(omega * t);
      const c = Math.cos(omega * t);
      const acceleration =
        Math.exp(-beta * t) * ((beta ** 2 - omega ** 2) * (d * c + sine * s) + 2 * beta * omega * (d * s - sine * c));
      return (rho * area * acceleration) / (4 * Math.PI * distance);
    },
  };
}

function make(rate = frameRate, params = {}) {
  const sound = new FluidSoundSolver();
  const world = new PhysicsWorld({ rate }).add(
    sound,
    {
      events: [source],
      listener,
      sampleRate,
      historySeconds: 0.25,
      ...params,
    },
    startCell,
  );
  return { sound, world };
}

function coded(run, reason) {
  assert.throws(run, (error) => {
    assert.equal(error?.code, 'state');
    assert.match(error.message, /https:\/\/margoengine\.com\/errors#physics-fluid-sound\b/);
    assert.match(error.message, reason);
    return true;
  });
}

test('isolated bubble frequency, radial energy, retarded pressure and cycle decay match the linear balance', () => {
  for (const initial of [excitation, { velocity: 0.24 }, { displacement: -0.00009 }]) {
    const ring = new BubbleRing(medium, initial);
    const exact = radialOracle(medium, initial);
    near(ring.mode.naturalFrequency, exact.omega0 / (2 * Math.PI), 1e-11, 'natural frequency in Hz');
    near(ring.mode.frequency, exact.omega / (2 * Math.PI), 1e-11, 'damped frequency in Hz');
    near(ring.mode.radiationDecay, exact.radiation, 2e-12, 'radiation amplitude decay per s');
    near(ring.mode.viscousDecay, exact.viscous, 1e-14, 'viscous amplitude decay per s');
    near(ring.mode.decay, exact.beta, 2e-12, 'total amplitude decay per s');
    near(ring.mode.liquidMass, exact.mass, 1e-17, 'effective liquid mass in kg');
    near(ring.energy, exact.energy, 1e-16, 'initial mode energy in J');

    const distance = 0.75;
    const delay = distance / medium.soundSpeed;
    const period = (2 * Math.PI) / exact.omega;
    assert.equal(ring.pressure(delay - 1e-6, distance), 0);
    for (const phase of [0, 0.13, 0.37, 0.71, 1.62, 10.18]) {
      const age = period * phase;
      const pressure = ring.pressure(delay + age, distance);
      near(pressure, exact.pressure(delay + age, distance), 1e-9, `absolute Pa at ${phase} cycles`);
      near(ring.pressure(2 * delay + age, 2 * distance), pressure / 2, 1e-9, 'same source age at twice range');
    }
    const at = delay + 0.13 * period;
    near(
      ring.pressure(at + period, distance),
      ring.pressure(at, distance) * Math.exp(-exact.beta * period),
      1e-9,
      'one full damped cycle loses the predicted pressure amplitude',
    );
  }
});

test('absolute pressure, radius scale and unexcited equilibrium have their physical limits', () => {
  const baseline = { ...medium, surfaceTension: 0 };
  const shallow = new BubbleRing(baseline, excitation);
  const deep = new BubbleRing({ ...baseline, pressure: 4 * baseline.pressure }, excitation);
  near(deep.mode.naturalFrequency, 2 * shallow.mode.naturalFrequency, 1e-11, 'four times absolute pressure doubles f₀');
  near(
    deep.mode.radiationDecay,
    4 * shallow.mode.radiationDecay,
    2e-12,
    'four times pressure quadruples radiation damping',
  );
  for (const radius of [0.00015, 0.15]) {
    const water = { ...baseline, radius };
    const motion = { displacement: radius * 0.025 };
    const ring = new BubbleRing(water, motion);
    const exact = radialOracle(water, motion);
    near(
      ring.mode.naturalFrequency * radius,
      Math.sqrt((3 * water.gasExponent * water.pressure) / water.density) / (2 * Math.PI),
      1e-14,
      'same radius-frequency product over three orders of magnitude',
    );
    const distance = 12 * radius;
    const at = distance / water.soundSpeed + (0.4 * (2 * Math.PI)) / exact.omega;
    near(ring.pressure(at, distance), exact.pressure(at, distance), 1e-8, 'absolute pressure near range boundary');
  }
  const atEquilibrium = new BubbleRing(medium);
  assert.equal(atEquilibrium.energy, 0);
  assert.equal(atEquilibrium.pressure(0.001, 0.15), 0);
  assert.equal(atEquilibrium.pressure(5, 0.15), 0);
});

test('retarded source arithmetic rejects malformed medium, motion, receiver and sample time', () => {
  coded(() => new BubbleRing({ ...medium, radius: 0 }), /positive radius/i);
  coded(() => new BubbleRing({ ...medium, pressure: -1 }), /absolute pressure/i);
  coded(() => new BubbleRing({ ...medium, soundSpeed: 100 }), /underdamped|wavelength/i);
  coded(() => new BubbleRing({ ...medium, viscosity: 1e10 }), /underdamped/i);
  coded(() => new BubbleRing(medium, { displacement: 0.11 * medium.radius }), /ten percent/i);
  coded(() => new BubbleRing(medium, { velocity: Number.NaN }), /initial wall speed/i);
  const ring = new BubbleRing(medium, excitation);
  coded(() => ring.pressure(1, 9.9 * medium.radius), /ten bubble radii/i);
  coded(() => ring.pressure(Number.NaN, 0.5), /finite time/i);
});

test('a silent or driven world writes causal Pa to the PCM port at exact integer sample indices', () => {
  const silent = make(frameRate, { events: [] });
  silent.world.advance(3);
  const silentStream = silent.sound.copySince(0);
  assert.equal(silentStream.samples.length, Math.floor((sampleRate * 3) / 60));
  assert.ok(silentStream.samples.every((value) => value === 0));

  const { sound, world } = make();
  const distance = 3;
  const arrival = source.time + distance / medium.soundSpeed;
  const start = Math.ceil(arrival * sampleRate);
  const proof = radialOracle(medium, excitation);
  let first = 0;
  for (let frame = 1; frame <= 8; frame++) {
    world.advance(frame);
    const next = Math.floor((sampleRate * frame) / 60);
    const block = sound.block();
    const pcm = world.fields.port(sound.pcmField.name);
    const clock = world.fields.port(sound.clockField.name);
    assert.equal(block.sampleRate, sampleRate);
    assert.equal(block.firstSample, first);
    assert.equal(block.samples.length, next - first);
    assert.equal(pcm.tick, frame - 1);
    assert.equal(clock.tick, frame - 1);
    assert.deepEqual(pcm.cell, startCell);
    assert.deepEqual(clock.cell, startCell);
    const published = regionWords(world.memory, pcm.region);
    assert.deepEqual(published.subarray(0, next - first), block.samples);
    assert.ok(published.subarray(next - first).every((value) => value === 0));
    assert.deepEqual([...regionWords(world.memory, clock.region)].slice(0, 4), [sampleRate, next, first, next - first]);
    first = next;
  }
  const record = sound.copySince(0);
  assert.equal(record.firstSample, 0);
  assert.equal(record.samples.length, first);
  assert.ok(record.samples.subarray(0, start).every((p) => p === 0));
  assert.notEqual(record.samples[start], 0);
  for (const i of [start, start + 17, start + 59, start + 160, start + 2015]) {
    const expected = proof.pressure(i / sampleRate - source.time, distance);
    near(record.samples[i], expected, Math.max(1e-9, Math.abs(expected) * 2 ** -22), `PCM Pa at sample ${i}`);
  }
  record.samples.fill(12);
  assert.equal(sound.copySince(0).samples[0], 0, 'a caller cannot mutate the accepted PCM history');
});

test('integer-rate PCM survives signed origin relocation and exact snapshot seek', () => {
  frameRateIndependent((rate) => make(rate).world);
  const { sound, world } = make();
  const comparison = make();
  world.advance(2);
  const snapshot = world.takeSnapshot();
  const delta = [11, -4, 9];
  const shiftedCell = [-19, 21, -28];
  world.shiftOrigin(delta);
  assert.deepEqual(world.fields.port(sound.pcmField.name).cell, shiftedCell);
  world.advance(18);
  comparison.world.advance(18);
  const next = Math.floor((18 * sampleRate) / 60);
  const accepted = world.takeSnapshot();
  const pcm = sound.copySince(next - 5000);
  assert.deepEqual(pcm, comparison.sound.copySince(next - 5000), 'common rebase preserves propagation');
  coded(() => sound.copySince(0), /retain|history|through|available/i);
  world.restoreSnapshot(snapshot.bytes);
  assert.deepEqual(world.fields.port(sound.pcmField.name).cell, startCell);
  world.shiftOrigin(delta);
  world.advance(18, { maxTicks: 333 });
  world.settle();
  assert.deepEqual(sound.copySince(next - 5000), pcm);
  assert.deepEqual(world.takeSnapshot().bytes, accepted.bytes);
});

test('sound setup rejects unrepresentable clocks, aliasing and a near-field hydrophone', () => {
  coded(() => make(frameRate, { sampleRate: 44100.5 }), /whole sample rate/i);
  coded(() => make(frameRate, { historySeconds: 0 }), /finite sample history/i);
  coded(() => make(frameRate, { listener: [0.039, 0, 0] }), /ten bubble radii/i);
  coded(() => make(frameRate, { events: [{ ...source, time: -1 }] }), /nonnegative release time/i);
  coded(() => make(frameRate, { events: [{ ...source, time: Number.MAX_VALUE }] }), /fit the sample clock/i);
  coded(
    () =>
      make(frameRate, {
        events: [{ ...source, medium: { ...medium, radius: 0.00007 }, excitation: { displacement: 1e-6 } }],
      }),
    /twice the damped bubble frequency/i,
  );
});

test('overlapping pressure that exceeds float32 leaves the accepted acoustic state and publications unchanged', () => {
  const scaling = 1.5e37;
  const strong = {
    ...source,
    medium: { ...medium, density: medium.density * scaling, pressure: medium.pressure * scaling },
  };
  const first = Math.ceil((source.time + listener[0] / medium.soundSpeed) * sampleRate);
  const single = make(frameRate, { events: [strong] });
  single.world.advance(2);
  const p = single.sound.copySince(0).samples[first];
  assert.ok(Number.isFinite(p) && Math.abs(p) > 2e38);
  assert.equal(Math.fround(2 * Math.abs(p)), Infinity);

  const { sound, world } = make(frameRate, { events: [strong, strong] });
  world.advance(1);
  const accepted = world.takeSnapshot();
  const block = sound.block();
  const [pcm, clock] = [sound.pcmField, sound.clockField].map((field) => world.fields.port(field.name));
  const banks = () => sound.stateRegions().map((region) => regionWords(world.memory, region).slice());
  const mirrors = [pcm, clock].map((port) => regionWords(world.memory, port.region).slice());
  const acceptedBanks = banks();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) world.restoreSnapshot(accepted.bytes);
    coded(() => world.advance(2), /float32 pressure finite/i);
    assert.deepEqual(sound.block(), block);
    assert.deepEqual(sound.copySince(0), block);
    assert.deepEqual(banks(), acceptedBanks);
    for (const [i, field] of [sound.pcmField, sound.clockField].entries()) {
      const published = world.fields.port(field.name);
      assert.equal(published.tick, 0);
      assert.deepEqual(regionWords(world.memory, published.region), mirrors[i]);
    }
  }
});

test('late attachment starts at the absolute world sample and exposes only retained real samples', () => {
  const firstFrame = 2;
  const firstSample = Math.floor((firstFrame * sampleRate) / 60);
  const comparison = make();
  const world = new PhysicsWorld({ rate: frameRate });
  world.advance(firstFrame);
  const sound = new FluidSoundSolver();
  world.add(sound, { events: [source], listener, sampleRate, historySeconds: 0.25 }, startCell);
  const empty = sound.block();
  assert.equal(empty.samples.length, 0);

  world.advance(firstFrame + 1);
  comparison.world.advance(firstFrame + 1);
  const block = sound.block();
  const firstEnd = Math.floor(((firstFrame + 1) * sampleRate) / 60);
  assert.equal(block.firstSample, firstSample);
  assert.equal(block.samples.length, firstEnd - firstSample);
  assert.ok(
    block.samples.some((sample) => sample !== 0),
    'a bubble that arrived before attachment is still ringing',
  );
  assert.deepEqual(block, comparison.sound.block());
  assert.deepEqual(sound.copySince(firstSample), block);
  coded(() => sound.copySince(firstSample - 1), /retain|history|available/i);
  const readOldest = () => regionWords(world.memory, world.fields.port(sound.clockField.name).region)[5];
  assert.equal(readOldest(), firstSample);

  const checkpoint = world.takeSnapshot();
  const finalFrame = 20;
  const finalEnd = Math.floor((finalFrame * sampleRate) / 60);
  const oldest = finalEnd - Math.ceil(0.25 * sampleRate);
  world.advance(finalFrame);
  comparison.world.advance(finalFrame);
  assert.equal(readOldest(), oldest);
  assert.deepEqual(sound.copySince(oldest), comparison.sound.copySince(oldest));
  coded(() => sound.copySince(oldest - 1), /retain|history|available/i);
  const final = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  assert.equal(readOldest(), firstSample);
  world.advance(finalFrame);
  assert.deepEqual(world.takeSnapshot().bytes, final.bytes);
});
