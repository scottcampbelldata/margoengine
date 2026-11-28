import assert from 'node:assert/strict';
import test from 'node:test';
import { bandWidth, groupVelocity, waveActionBoundary, WaveSolver } from '../../dist/waves.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';

const boundary = waveActionBoundary('quayAction');
const options = {
  cells: [1, 1],
  cellSize: 8,
  depth: 12,
  density: 1000,
  frequencies: { min: 0.5, max: 1, count: 2 },
  directions: 4,
  interval: 2 / 60,
  start: { height: 0.02, period: 2, direction: 0 },
};
const outlet = { boundary, axis: 'x', edge: 'high', segment: 0, frequencyBin: 0 };
const gravity = 9.81;
const clock = { rate: { num: 60, den: 1 }, gravity: [0, -gravity, 0] };

function settlement({ tick, offer }) {
  if (tick === 1) {
    const [sequence, action] = offer;
    return [1, sequence, action, action / 2, action / 4];
  }
}

// A controlled receiver for the offshore half of the transaction. The wall qualification uses the actual wake receiver.
function receiver({ reply = settlement, layout = 1 } = {}) {
  let region, memory;
  const row = () => new Float64Array(memory.buffer, region.byteOffset, 5);
  return {
    describe: () => ({
      id: 'local',
      fields: [
        { field: boundary.offer, access: 'read' },
        { field: boundary.receipt, access: 'write' },
      ],
      rate: 0,
      stableRate: () => 0,
    }),
    init(host) {
      memory = host.memory;
      region = host.allocate('receipt', 40, 'f64', layout);
    },
    step(context) {
      const { tick, cell } = context;
      const port = context.inputs.get(boundary.offer.name);
      assert.equal(port.tick, tick);
      assert.deepEqual(port.cell, cell);
      const offer = regionWords(memory, port.region);
      const next = reply({ tick, offer });
      if (next) row().set(next);
    },
    importPorts() {},
    exportPorts(tick) {
      return [{ field: boundary.receipt.name, region, tick, cell: [0, 0, 0] }];
    },
    stateRegions: () => [region],
    extraState: () => [],
  };
}

function couple(waves = new WaveSolver('waves', outlet), local = receiver(), params = options) {
  const world = new PhysicsWorld(clock);
  world.add(waves, params).add(local, {}).couple(['waves', 'local'], 'staggered');
  return { world, waves, local };
}

function portWords(world, field) {
  return regionWords(world.memory, world.fields.port(field.name).region).slice();
}

function exactActionUnits(value) {
  // Express each finite input as an integer times a power of two without decoding its bit pattern.
  let exponent = 1074;
  while (!Number.isInteger(value)) {
    value *= 2;
    exponent--;
  }
  return BigInt(value) << BigInt(exponent);
}

function unofferedUnits(world, waves) {
  const region = waves.extraState().find(({ name }) => name === 'waveActionUnoffered');
  return regionWords(world.memory, region).reduceRight((units, word) => (units << 32n) | BigInt(word), 0n);
}

function integratedOutletUnits(initialVariance, frequencies, params) {
  const { cellSize, depth, interval, density } = params;
  const velocities = frequencies.map((frequency) => groupVelocity(frequency, depth, gravity));
  const substeps = Math.max(1, Math.ceil((2 * Math.max(...velocities) * interval) / cellSize));
  const dt = interval / substeps;
  const factor = (density * gravity * bandWidth(frequencies, 0) * (Math.PI / 2)) / (2 * Math.PI * frequencies[0]);
  let variance = initialVariance;
  let units = 0n;
  for (let step = 0; step < substeps; step++) {
    const flux = velocities[0] * variance;
    variance -= (dt / cellSize) * flux;
    units += exactActionUnits(dt * flux * cellSize * factor);
  }
  return units;
}

test('the selected exterior loss offers measured action and an accepted receipt credits only its reflected bin', () => {
  const { world, waves } = couple();
  const reference = new WaveSolver();
  const control = new PhysicsWorld(clock).add(reference, options);
  const start = waves.sample(0, 0);
  const frequency = start.frequencies[0];
  const factor =
    (options.density * gravity * bandWidth(start.frequencies, 0) * (Math.PI / 2)) / (2 * Math.PI * frequency);
  const expected =
    options.interval * (groupVelocity(frequency, options.depth, gravity) * start.energy[0]) * options.cellSize * factor;
  world.advance(1);
  assert.deepEqual(Array.from(portWords(world, boundary.offer)), [0, 0, 4, 0, 1, 0, 8, 12, 1000, 0.5, 0, Math.PI]);
  world.advance(2);
  control.advance(2);
  const offer = portWords(world, boundary.offer);
  assert.equal(offer[0], 1);
  assert.equal(offer[1], expected);
  assert.deepEqual(waves.sample(0, 0).energy, reference.sample(0, 0).energy);
  const unsettled = world.takeSnapshot();
  world.advance(3);
  control.advance(3);
  const predicted = reference.sample(0, 0).energy;
  predicted[2] += expected / 2 / (factor * options.cellSize * options.cellSize);
  assert.deepEqual(waves.sample(0, 0).energy, predicted);
  assert.equal(waves.time, options.interval);
  const firstSettlement = world.takeSnapshot();
  world.advance(4);
  const afterAdvection = waves.sample(0, 0).energy;
  world.advance(5);
  assert.deepEqual(waves.sample(0, 0).energy, afterAdvection); // the repeated receipt was not paid twice
  assert.ok(afterAdvection.every((value) => value >= 0));
  const afterDuplicate = world.takeSnapshot();
  world.restoreSnapshot(unsettled.bytes).advance(3);
  assert.deepEqual(world.takeSnapshot(), firstSettlement);
  world.advance(5);
  assert.deepEqual(world.takeSnapshot(), afterDuplicate);
});

test('a Courant-split interval offers the sum of all accepted upwind substep face fluxes', () => {
  const h = 0.01;
  const params = { ...options, cellSize: h };
  const { world, waves } = couple(undefined, undefined, params);
  const { frequencies, energy } = waves.sample(0, 0);
  assert.ok((2 * groupVelocity(frequencies[0], options.depth, gravity) * options.interval) / h > 2);
  const expected = integratedOutletUnits(energy[0], frequencies, params);
  world.advance(2);
  const offer = portWords(world, boundary.offer);
  assert.equal(offer[0], 1);
  // The cumulative f64 rounds down, so include the exact remainder instead of a rounded running sum.
  assert.equal(exactActionUnits(offer[1]) + unofferedUnits(world, waves), expected);
});

test('sub-ULP action accumulates through donor depletion, survives replay, and allows a delayed reciprocal credit', () => {
  const params = {
    ...options,
    depth: 1,
    cellSize: 0.25,
    frequencies: { min: 1, max: 2, count: 2 },
    interval: 2,
    start: { height: 0.008, period: 1, direction: 0 },
  };
  const receiptFrame = 2998;
  const end = receiptFrame + 1;
  const local = receiver({
    reply({ tick, offer: [sequence, action] }) {
      if (tick === receiptFrame - 1) return [1, sequence, action, action / 2, action / 4];
    },
  });
  const { world, waves } = couple(undefined, local, params);
  const { frequencies } = waves.sample(0, 0);
  let expected = 0n;
  let previousCarry = 0n;
  let previousSequence = 0;
  let previousOffer = 0;
  let intervals = 0;
  let checkpoint;
  for (let frame = 1; frame <= receiptFrame; frame++) {
    const time = waves.time;
    const outgoing = waves.sample(0, 0).energy[0];
    world.advance(frame);
    if (waves.time === time) continue;
    intervals++;
    expected += integratedOutletUnits(outgoing, frequencies, params);
    const [sequence, action] = portWords(world, boundary.offer);
    const carry = unofferedUnits(world, waves);
    assert.equal(exactActionUnits(action) + carry, expected);
    assert.ok(action >= previousOffer);
    assert.equal(sequence, previousSequence + Number(action > previousOffer));
    if (!checkpoint && action > 0 && action === previousOffer && carry > previousCarry)
      checkpoint = { carry, snapshot: world.takeSnapshot() };
    previousCarry = carry;
    previousSequence = sequence;
    previousOffer = action;
  }
  assert.ok(intervals >= 20);
  assert.ok(checkpoint?.carry > 0n);
  const elapsed = waves.time;
  const before = waves.sample(0, 0).energy[2];
  const [, , , reflected] = portWords(world, boundary.receipt);
  assert.ok(reflected > 0);
  world.advance(end);
  assert.equal(waves.time, elapsed);
  const factor =
    (params.density * gravity * bandWidth(frequencies, 0) * (Math.PI / 2)) / (2 * Math.PI * frequencies[0]);
  assert.equal(waves.sample(0, 0).energy[2], before + reflected / (factor * params.cellSize * params.cellSize));
  const accepted = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.snapshot.bytes);
  assert.equal(unofferedUnits(world, waves), checkpoint.carry);
  world.advance(end);
  assert.deepEqual(world.takeSnapshot(), accepted);
});

test('flat scalar and native upwind outlets have identical snapshots on a negative Z face', async () => {
  const zOutlet = { ...outlet, axis: 'z', edge: 'low' };
  const params = { ...options, start: { ...options.start, direction: (3 * Math.PI) / 2 } };
  const scalar = couple(new WaveSolver('waves', zOutlet), undefined, params);
  using native = await WaveSolver.load('waves', { outlet: zOutlet });
  const accelerated = couple(native, undefined, params);
  scalar.world.advance(5);
  accelerated.world.advance(5);
  assert.ok(portWords(accelerated.world, boundary.offer)[1] > 0);
  assert.ok(native.readNativeWork().fluxes > 0);
  assert.deepEqual(accelerated.world.takeSnapshot(), scalar.world.takeSnapshot());
});

test('retry after the local solver fails preserves the offshore interval and offer exactly', () => {
  let fail = true;
  const local = receiver({
    reply(input) {
      if (input.tick === 1 && fail) throw new Error('Injected local failure. Clear the failure before replay.');
      return settlement(input);
    },
  });
  const { world, waves } = couple(undefined, local);
  assert.throws(() => world.advance(2), /Injected local failure/);
  const sent = portWords(world, boundary.offer);
  assert.equal(sent[0], 1);
  assert.ok(sent[1] > 0);
  assert.deepEqual(Array.from(portWords(world, boundary.receipt)), [0, 0, 0, 0, 0]);
  const state = waves.sample(0, 0).energy;
  fail = false;
  world.advance(2);
  assert.deepEqual(portWords(world, boundary.offer), sent);
  assert.deepEqual(waves.sample(0, 0).energy, state);
  assert.equal(waves.time, options.interval);
  const clean = couple();
  clean.world.advance(3);
  world.advance(3);
  assert.deepEqual(world.takeSnapshot(), clean.world.takeSnapshot());
});

test('a failure after candidate face transport leaves the offshore action in its accepted spectrum', () => {
  let fail = true;
  const winds = {
    medium: 'air',
    cell: [0, 0, 0],
    sample: () => ({ velocity: [fail ? NaN : 0, 0, 0], density: 1.225, temperature: 288 }),
  };
  const { world, waves } = couple(undefined, undefined, { ...options, wind: winds });
  world.advance(1);
  const sent = portWords(world, boundary.offer);
  const before = waves.sample(0, 0).energy;
  assert.throws(() => world.advance(2), /wind.*finite/);
  assert.deepEqual(portWords(world, boundary.offer), sent);
  assert.deepEqual(waves.sample(0, 0).energy, before);
  assert.equal(waves.time, 0);
  fail = false;
  world.advance(2);
  const clean = couple(undefined, undefined, { ...options, wind: winds });
  clean.world.advance(2);
  assert.deepEqual(world.takeSnapshot(), clean.world.takeSnapshot());
});

test('a forged or mutated receipt changes neither the offshore clock nor accepted spectrum', () => {
  const examples = [
    ([sequence, action]) => [1, sequence + 1, action, 0, 0],
    ([sequence, action]) => [1, sequence, action / 2, 0, 0],
    ([sequence, action]) => [1, sequence, action, action / 2, action],
    ([sequence, action]) => [2, sequence, action, 0, 0],
    ([sequence, action]) => [1, sequence, action, NaN, 0],
  ];
  for (const forge of examples) {
    const { world, waves } = couple(
      undefined,
      receiver({ reply: ({ tick, offer }) => (tick === 1 ? forge(offer) : undefined) }),
    );
    world.advance(2);
    const sent = portWords(world, boundary.offer);
    const accepted = waves.sample(0, 0).energy;
    assert.throws(() => world.advance(3), {
      name: 'MargoError',
      code: 'state',
      message: /wave-action exchange.*wave-spectrum/,
    });
    assert.deepEqual(portWords(world, boundary.offer), sent);
    assert.deepEqual(waves.sample(0, 0).energy, accepted);
    assert.equal(waves.time, options.interval);
  }

  const local = receiver({
    reply(input) {
      if (input.tick === 2) {
        const [, action] = input.offer;
        return [1, 1, action, action / 3, action / 4];
      }
      return settlement(input);
    },
  });
  const { world, waves } = couple(undefined, local);
  world.advance(3);
  const before = waves.sample(0, 0).energy;
  assert.throws(() => world.advance(4), /Reuse an identical receipt.*next sequence/);
  assert.deepEqual(waves.sample(0, 0).energy, before);
});

test('borrowed receipt memory is read at its current backing buffer and incompatible initial layout is rejected', () => {
  const { world, waves } = couple();
  world.advance(2);
  const expected = portWords(world, boundary.receipt);
  const memory = new WebAssembly.Memory({ initial: 1 });
  const region = { name: 'borrowed-receipt', byteOffset: 32, byteLength: 40, type: 'f64', layout: 1, memory };
  const port = { ...world.fields.port(boundary.receipt.name), region };
  const direct = () =>
    waves.step({ tick: 2, level: 0, seed: 0, cell: [0, 0, 0], inputs: new Map([[port.field, port]]) }, 1 / 60);
  memory.grow(1);
  const row = new Float64Array(memory.buffer, region.byteOffset, 5);
  const before = waves.sample(0, 0).energy[2];
  row[4] = 1;
  assert.throws(direct, /zero initial receipt/);
  assert.equal(waves.sample(0, 0).energy[2], before);
  row.set(expected);
  direct();
  assert.ok(waves.sample(0, 0).energy[2] > before);

  const wrong = couple(undefined, receiver({ layout: 2 }));
  assert.throws(() => wrong.world.advance(1), /whole f64 boundary row/);
});

test('an action outlet requires a single resolvable face and compatible uniform water and clock', () => {
  assert.throws(() => new WaveSolver('waves', { ...outlet, segment: -1 }), /one exterior.*nonnegative/);
  for (const [params, pattern] of [
    [{ periodic: ['x'] }, /nonperiodic selected edge/],
    [{ depth: () => 12 }, /constant finite positive depth/],
    [{ timeScale: 2 }, /one shared physical clock/],
    [{ warmUp: 1 }, /one shared physical clock/],
    [{ swell: options.start }, /without imposed swell/],
    [{ directions: 5 }, /even number of directions/],
  ])
    assert.throws(
      () => new PhysicsWorld(clock).add(new WaveSolver('waves', outlet), { ...options, ...params }),
      pattern,
    );
  assert.throws(
    () => new PhysicsWorld(clock).add(new WaveSolver('waves', { ...outlet, segment: 1 }), options),
    /one segment.*existing frequency index/,
  );
});
