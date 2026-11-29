import assert from 'node:assert/strict';
import test from 'node:test';
import { DfsphSolver } from '../../dist/dfsph.js';
import { WAKE_PARCEL_STATE_WORDS, WakeParcelExchange, WakeSolver } from '../../dist/sea.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const cell = [-3072, 7, 8305];
const grid = { cells: [16, 16], cellSize: 0.25, sponge: 0 };
const area = grid.cellSize * grid.cellSize;
const density = 1000;
const depth = 0.75;
const station = [0.125, 0.2, 0.125];
const velocity = [0.8125, 0.125, -0.5625];
const origin = [-2, -2];
const spacing = 0.25;
const order = [{ returnRow: 0 }, { emit: station }, { emit: station }, undefined, { returnRow: 0 }];

async function make({
  rate = { num: 60, den: 1 },
  depth: localDepth = depth,
  capacity = 1,
  commands = (tick) => (order[tick] ? [order[tick]] : []),
  wakeDensity = density,
  initial,
  position = station,
  startCurrent = [0, 0],
  native = false,
} = {}) {
  const world = new PhysicsWorld({ rate, memory: worldMemory(false) });
  const liquid = await DfsphSolver.load(world.memory, { parcelCapacity: capacity });
  const link = new WakeParcelExchange({ liquid, capacity, radius: grid.cellSize });
  const wake = native
    ? await WakeSolver.load({ parcels: link })
    : new WakeSolver('wake', undefined, undefined, undefined, link);
  world
    .add(link, { commands }, cell)
    .add(
      liquid,
      {
        capacity,
        spacing,
        density,
        viscosity: 0,
        bounds: [
          [-6, -6, -6],
          [6, 6, 6],
        ],
        particles: [{ position, velocity }],
      },
      cell,
    )
    .add(wake, { ...grid, depth: localDepth, density: wakeDensity, initial, current: startCurrent }, cell)
    .couple([link.id, liquid.id, 'wake'], 'staggered');
  return { world, wake, liquid, link, localDepth };
}

function near(a, b, bound) {
  assert.ok(Math.abs(a - b) <= bound, `${a} vs ${b}, bound ${bound}`);
}

function wakeVolume(wake, localDepth) {
  // Independent physical column volume integral over accepted samples, not the transport bank.
  let total = 0;
  for (const eta of wake.heights()) total += localDepth + eta;
  return total * area;
}

function liquidMomentum(liquid) {
  const momentum = [0, 0];
  for (let i = 0; i < liquid.statistics.particles; i++) {
    const sample = liquid.sample(i);
    momentum[0] += sample.mass * sample.velocity[0];
    momentum[1] += sample.mass * sample.velocity[2];
  }
  return momentum;
}

function field(world, descriptor) {
  const { region } = world.fields.port(descriptor.name);
  return regionWords(world.memory, region);
}

test('live DFSPH parcels return, emit, refuse capacity and settle signed basin volume and both horizontal momenta', async (t) => {
  const { world, wake, liquid, link } = await make();
  const startVolume = wakeVolume(wake, depth) + liquid.mass / density;
  const startP = liquidMomentum(liquid);
  const vBound = 8 * grid.cells[0] * grid.cells[1] * Number.EPSILON * startVolume;
  const pBound = 32 * Number.EPSILON * Math.max(...startP.map(Math.abs));
  const initial = world.takeSnapshot();
  let checkpoint;
  let maxV = 0;
  let maxP = 0;
  for (let frame = 1; frame <= 5; frame++) {
    world.advance(frame);
    assert.equal(liquid.statistics.particles, [0, 1, 1, 1, 0][frame - 1]);
    const state = wake.parcelTransport();
    const volume = wakeVolume(wake, depth);
    const p = liquidMomentum(liquid);
    assert.equal(field(world, link.transport).length, WAKE_PARCEL_STATE_WORDS);
    assert.equal(field(world, link.transport).at(-1), [1, 2, 3, 3, 4][frame - 1]);
    near(volume, state.volume, vBound);
    const vError = Math.abs(volume + liquid.mass / density - startVolume);
    const pError = Math.max(...state.current.map((u, axis) => Math.abs(density * volume * u + p[axis] - startP[axis])));
    near(vError, 0, vBound);
    near(pError, 0, pBound);
    maxV = Math.max(maxV, vError);
    maxP = Math.max(maxP, pError);
    if (frame === 1) {
      checkpoint = world.takeSnapshot();
      link.step({ tick: 0, level: 0, cell, inputs: new Map() });
      assert.deepEqual(
        world.takeSnapshot().bytes,
        checkpoint.bytes,
        'replanning an accepted tick issues no second ticket',
      );
      assert.deepEqual(state.momentum, startP);
      assert.ok(state.current[0] > 0 && state.current[1] < 0);
      world.shiftOrigin([3, -4, 5]);
      assert.deepEqual(world.fields.port(link.transport.name).cell, [-3075, 11, 8300]);
    }
    if (frame === 3 || frame === 4) assert.equal(field(world, link.receipts)[5], 0);
  }
  const final = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  world.shiftOrigin([3, -4, 5]);
  world.advance(5);
  assert.deepEqual(world.takeSnapshot().bytes, final.bytes);
  world.restoreSnapshot(initial.bytes);
  world.advance(1);
  assert.deepEqual(world.takeSnapshot().bytes, checkpoint.bytes);
  t.diagnostic(`Mass-volume residual ${maxV} m³, mean transport impulse residual ${maxP} kg m/s.`);
});

test('a returned parcel changes physical dispersive advection while public wake velocity remains a perturbation', async () => {
  const { world, wake } = await make({
    commands: (tick) => (tick === 0 ? [{ returnRow: 0 }] : []),
    initial: (x, z) => [0.005 * Math.cos((Math.PI * (x + z)) / 2), 0],
  });
  world.advance(1);
  const accepted = wake.parcelTransport();
  const [heightRegion, potentialRegion] = wake.stateRegions();
  const h = regionWords(world.memory, heightRegion).slice();
  const phi = regionWords(world.memory, potentialRegion).slice();
  function reference(current) {
    const real = new WakeSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(real, {
      ...grid,
      depth,
      density,
      current,
      initial: (x, z) => {
        const i =
          Math.floor((x - origin[0]) / grid.cellSize) + grid.cells[0] * Math.floor((z - origin[1]) / grid.cellSize);
        return [h[i], phi[i]];
      },
    });
    return { real, world };
  }
  const moving = reference(accepted.current);
  const still = reference([0, 0]);
  moving.world.advance(1);
  still.world.advance(1);
  world.advance(2);
  assert.deepEqual(wake.heights(), moving.real.heights());
  assert.notDeepEqual(wake.heights(), still.real.heights());
  assert.deepEqual(wake.sample(station[0], station[2]), moving.real.sample(station[0], station[2]));
  assert.deepEqual(wake.parcelTransport().momentum, accepted.momentum, 'the retained receipt is consumed only once');
});

test('a local debit reserves the actual full stamp before requesting a particle', async () => {
  const starved = await make({ depth: 0.125, capacity: 2, commands: () => [{ emit: station }] });
  assert.ok(starved.wake.parcelTransport().volume > starved.liquid.particleVolume);
  starved.world.advance(1);
  assert.equal(starved.liquid.statistics.particles, 1);
  assert.equal(field(starved.world, starved.link.requests)[0], 0);
  assert.equal(starved.wake.parcelTransport().volume, 2);
  assert.ok(starved.wake.heights().every((h) => h === 0));

  const one = await make({
    depth: 0.3,
    capacity: 3,
    position: [-1.125, 0.2, -1.125],
    commands: () => [{ emit: station }, { emit: station }],
  });
  const before = one.wake.parcelTransport().volume;
  one.world.advance(1);
  const request = field(one.world, one.link.requests);
  assert.equal(request[0], 1);
  assert.equal(request[9], 0, 'the second debit would drain the same local wake cell');
  assert.equal(one.liquid.statistics.particles, 2);
  near(one.wake.parcelTransport().volume, before - one.liquid.particleVolume, 64 * Number.EPSILON);
});

test('a foreign density is refused before the particle or wake receives a transaction', async () => {
  const { world, wake, liquid, link } = await make({ wakeDensity: 900 });
  const accepted = wake.parcelTransport();
  const snapshot = liquid.sample(0);
  assert.throws(() => world.advance(1), {
    code: 'state',
    message: /Match the DFSPH rest density.*errors#physics-wake/,
  });
  assert.deepEqual(wake.parcelTransport(), accepted);
  assert.deepEqual(liquid.sample(0), snapshot);
  assert.equal(field(world, link.requests)[0], 0);
});

test('an unauthenticated receipt leaves the whole accepted wake and ticket reusable', async () => {
  const { world, wake, link } = await make();
  const reference = await make();
  world.advance(1);
  const before = world.takeSnapshot();
  const memory = new WebAssembly.Memory({ initial: 1 });
  const inputs = new Map();
  for (const [i, descriptor] of [link.requests, link.receipts].entries()) {
    const live = world.fields.port(descriptor.name);
    const byteOffset = i * live.region.byteLength;
    const words = new Float64Array(memory.buffer, byteOffset, live.region.byteLength / 8);
    words.set(field(world, descriptor));
    words[0] = 2 + i;
    inputs.set(descriptor.name, { ...live, tick: 1, region: { ...live.region, memory, byteOffset } });
  }
  const particles = world.fields.port(link.particleField.name);
  inputs.set(link.particleField.name, { ...particles, tick: 1 });
  assert.throws(() => wake.step({ inputs, tick: 1, level: 0, cell }, 1 / 60), {
    code: 'state',
    message: /matching current request and unique ticket.*errors#physics-wake/,
  });
  assert.deepEqual(world.takeSnapshot().bytes, before.bytes);
  world.advance(2);
  reference.world.advance(2);
  assert.deepEqual(world.takeSnapshot().bytes, reference.world.takeSnapshot().bytes);
});

test('a failure inside the group is refused until the snapshot is restored, then replays bit for bit', async () => {
  const { world, wake, liquid } = await make();
  const reference = await make();
  const startVolume = wakeVolume(wake, depth) + liquid.mass / density;
  const startP = liquidMomentum(liquid);
  world.advance(1);
  const before = world.takeSnapshot();
  const accepted = wake.parcelTransport();
  // Tick 1 emits a parcel. The planner and DFSPH step, then the wake fails before it accepts anything.
  const step = wake.step;
  wake.step = () => {
    throw new Error('injected wake failure');
  };
  assert.throws(() => world.advance(2), /injected wake failure/);
  wake.step = step;
  assert.equal(liquid.statistics.particles, 1, 'DFSPH already holds the emitted parcel');
  assert.deepEqual(wake.parcelTransport(), accepted);
  const torn = world.takeSnapshot();
  assert.notDeepEqual(torn.bytes, before.bytes);
  assert.throws(() => world.advance(2), {
    code: 'state',
    message: /failed part way through this tick. You must restore the whole-world snapshot.*errors#physics-wake/,
  });
  assert.deepEqual(world.takeSnapshot().bytes, torn.bytes, 'the refusal steps nothing a second time');
  world.restoreSnapshot(before.bytes);
  world.advance(5);
  reference.world.advance(5);
  assert.deepEqual(world.takeSnapshot().bytes, reference.world.takeSnapshot().bytes);
  const volume = wakeVolume(wake, depth);
  const p = liquidMomentum(liquid);
  const { current } = wake.parcelTransport();
  near(volume + liquid.mass / density, startVolume, 8 * grid.cells[0] * grid.cells[1] * Number.EPSILON * startVolume);
  const pBound = 32 * Number.EPSILON * Math.max(...startP.map(Math.abs));
  for (const axis of [0, 1]) near(density * volume * current[axis] + p[axis], startP[axis], pBound);
});

test('emission receipts bind the live particle slot and exact requested impulse', async () => {
  const simulation = await make();
  const reference = await make();
  simulation.world.advance(1);
  reference.world.advance(2);
  const before = simulation.world.takeSnapshot();
  const { link, wake, world } = simulation;
  const inputs = new Map();
  const memory = new WebAssembly.Memory({ initial: 1 });
  let byteOffset = 0;
  let receipt;
  for (const descriptor of [link.requests, link.receipts, link.particleField]) {
    const accepted = reference.world.fields.port(descriptor.name);
    const copy = field(reference.world, descriptor);
    const words = new Float64Array(memory.buffer, byteOffset, copy.length);
    words.set(copy);
    inputs.set(descriptor.name, { ...accepted, region: { ...accepted.region, memory, byteOffset } });
    byteOffset += accepted.region.byteLength;
    if (descriptor === link.receipts) receipt = words;
  }
  const context = { tick: 1, level: 0, cell, inputs };
  const xImpulse = receipt[6];
  receipt[6] += 1;
  assert.throws(() => wake.step(context, 1 / 60), { code: 'state', message: /Match the emitted DFSPH impulse/ });
  assert.deepEqual(world.takeSnapshot().bytes, before.bytes);
  receipt[6] = xImpulse;
  receipt[1] = 1;
  assert.throws(() => wake.step(context, 1 / 60), {
    code: 'state',
    message: /identify a unique live DFSPH particle slot/,
  });
  assert.deepEqual(world.takeSnapshot().bytes, before.bytes);
  world.advance(2);
  assert.deepEqual(world.takeSnapshot().bytes, reference.world.takeSnapshot().bytes);
});

test('density proof uses the first live slot and rejects a foreign later slot before publication', async () => {
  const { world, link } = await make({ capacity: 2, commands: () => [{ emit: station }] });
  const initial = world.takeSnapshot();
  const descriptor = link.particleField;
  const particle = world.fields.port(descriptor.name);
  const data = field(world, descriptor);
  const memory = new WebAssembly.Memory({ initial: 1 });
  const rows = new Float64Array(memory.buffer, 0, data.length);
  rows.set(data.subarray(0, 8), 8);
  const inputs = new Map([
    [descriptor.name, { ...particle, region: { ...particle.region, memory, byteOffset: 0 } }],
    [link.transport.name, world.fields.port(link.transport.name)],
    ['wakeHeight', world.fields.port('wakeHeight')],
  ]);
  const context = { tick: 0, level: 0, cell, inputs };
  link.step(context);
  const request = link.exportPorts(0)[0];
  assert.equal(regionWords(world.memory, request.region)[0], 1);
  world.restoreSnapshot(initial.bytes);
  rows.set(data.subarray(0, 8), 0);
  rows[15] += 1;
  assert.throws(() => link.step(context), { code: 'state', message: /Match the DFSPH rest density/ });
  assert.deepEqual(world.takeSnapshot().bytes, initial.bytes);
});

test('WakeParcelExchange follows presentation-rate changes and exact whole-world seeks', async () => {
  const cases = await Promise.all([24, 30, 60].map((num) => make({ rate: { num, den: 1 } })));
  frameRateIndependent(({ num }) => cases[[24, 30, 60].indexOf(num)].world);
  const [continuous, seeking] = await Promise.all([
    make({ rate: { num: 24, den: 1 } }),
    make({ rate: { num: 24, den: 1 } }),
  ]);
  const worlds = [continuous.world, seeking.world];
  seekEqualsContinuous(() => worlds.shift());
});

test('the packaged native wake advances the accepted dynamic parcel current with the scalar bits', async () => {
  const scalar = await make();
  const native = await make({ native: true });
  using wake = native.wake;
  for (let frame = 1; frame <= 7; frame++) {
    native.world.advance(frame);
    scalar.world.advance(frame);
    assert.deepEqual(wake.parcelTransport(), scalar.wake.parcelTransport());
    assert.deepEqual(native.world.takeSnapshot().bytes, scalar.world.takeSnapshot().bytes);
  }
  assert.ok(wake.readNativeWork().pairedModes > 0);
});
