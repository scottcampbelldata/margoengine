import assert from 'node:assert/strict';
import test from 'node:test';
import { FiniteQuayWake } from '../../dist/loads.js';
import { groupVelocity, waveActionBoundary, WaveSolver } from '../../dist/waves.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';

const cell = [-21622, 3, 85921];
const dx = 0.125;
const localLength = 4;
const faceLength = 0.5;
const gravity = 9.81;
const seconds = 36;
const density = 1000;
const frequency = 1;
const depth = 1;
const omega = 2 * Math.PI * frequency;
const waveAction = waveActionBoundary('transect');
const outlet = { boundary: waveAction, axis: 'x', edge: 'high', segment: 0, frequencyBin: 0 };
const donor = {
  cells: [1, 1],
  cellSize: faceLength,
  centre: [-faceLength / 2, 0],
  depth,
  density,
  frequencies: { min: frequency, max: 2 * frequency, count: 2 },
  directions: 4,
  interval: 3,
  start: { height: 0.008, period: 1, direction: 0 },
};
const local = {
  cells: [localLength / dx, faceLength / dx],
  cellSize: dx,
  origin: [0, -faceLength / 2],
  depths: Array.from({ length: 9 }, (_, i) => i / 8),
  density,
  pressureAtDepth: true,
};
const reader = (world, field) => {
  const port = world.fields.port(field.name);
  assert.deepEqual(port.cell, cell);
  return regionWords(world.memory, port.region).slice();
};

function make(options = {}, waves = new WaveSolver('offshore', outlet)) {
  const finite = new FiniteQuayWake('local', { waveAction });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -gravity, 0] })
    .add(waves, donor, cell)
    .add(finite, { ...local, ...options }, cell)
    .couple(['offshore', 'local'], 'staggered');
  return {
    world,
    finite,
    offer: () => reader(world, waveAction.offer),
    receipt: () => reader(world, waveAction.receipt),
  };
}

function run(tank, end) {
  let energyResidual = 0;
  let volumeResidual = 0;
  let wallCrest = 0;
  let wallArrival = 0;
  let inFlight;

  for (let frame = 1; frame <= end; frame++) {
    tank.world.advance(frame);
    const { joules, absorbedJoules, displacedVolume, absorbedVolume } = tank.finite.work();
    const waveHeight = tank.finite.sample(localLength - dx / 2, 0).height;
    if (waveHeight > wallCrest) {
      wallCrest = waveHeight;
      wallArrival = frame / 60;
    }
    const volume = tank.finite.heights().reduce((sum, h) => sum + h, 0) * dx * dx;
    volumeResidual = Math.max(volumeResidual, Math.abs(volume - displacedVolume + absorbedVolume));
    energyResidual = Math.max(energyResidual, Math.abs(tank.finite.energy() - joules + absorbedJoules));
    if (frame === 660) inFlight = tank.world.takeSnapshot();
  }

  const [, lastOffer] = tank.offer();
  const [, , accepted, reflected, dissipated] = tank.receipt();
  const retained = tank.finite.energy() / omega;
  return {
    lastOffer,
    accepted,
    reflected,
    dissipated,
    retained,
    wallCrest,
    wallArrival,
    energyResidual,
    volumeResidual,
    inFlight,
  };
}

test('offshore action launches a finite wake and receives metered wall reflection and absorber loss', async (t) => {
  const wall = make();
  const sponge = make({ sponge: { cells: 1, rate: 1.5 } });
  const frames = seconds * 60;
  const a = run(wall, frames);
  const b = run(sponge, frames);
  for (const result of [a, b]) {
    // The original face, packet and additional receipts feed the same direction and frequency.
    assert.ok(result.lastOffer > 0);
    assert.equal(result.accepted, result.lastOffer);
    assert.ok(result.reflected > 0 && result.reflected + result.dissipated <= result.accepted);
    assert.ok(result.energyResidual < 2e-11);
    assert.ok(result.volumeResidual < 2e-16);
  }
  assert.equal(a.dissipated, 0);
  // A finite wall does not remove wave energy. In this observation window nearly all of the leading packet
  // reaches the returning aperture. The open damping control spends its action inside the local tank.
  const roundTrip = (2 * localLength) / groupVelocity(frequency, depth, gravity);
  assert.ok(seconds > donor.interval + 8 / frequency + roundTrip);
  assert.ok(a.reflected > 0.95 * a.accepted, `Wall reflected ${a.reflected / a.accepted} of the accepted action.`);
  assert.ok(b.dissipated > 0.5 * b.accepted, `Sponge absorbed ${b.dissipated / b.accepted} of the accepted action.`);
  assert.ok(b.reflected < 0.3 * a.reflected, `Sponge returned ${b.reflected / a.reflected} of the wall receipt.`);
  assert.ok(a.wallCrest > 4 * b.wallCrest, JSON.stringify({ wall: a.wallCrest, sponge: b.wallCrest }));

  const final = wall.world.takeSnapshot();
  assert.ok(a.inFlight);
  wall.world.restoreSnapshot(a.inFlight.bytes).advance(frames);
  assert.deepEqual(wall.world.takeSnapshot(), final);
  const original = make();
  original.world.advance(frames);
  assert.deepEqual(original.world.takeSnapshot().bytes, final.bytes);
  t.diagnostic(
    JSON.stringify([
      { case: 'wall', ...a, inFlight: undefined },
      { case: 'sponge', ...b, inFlight: undefined },
    ]),
  );

  using native = await WaveSolver.load('offshore', { outlet });
  const accelerated = make({}, native);
  accelerated.world.advance(frames);
  assert.deepEqual(accelerated.world.takeSnapshot().bytes, final.bytes);
});

test('finite wake requires the registered offshore face, one physical driver and matched water', () => {
  assert.throws(() => make({ density: 1025 }), /Align the full finite-wake edge/);
  assert.throws(() => make({ origin: [dx, -faceLength / 2] }), /Align the full finite-wake edge/);
  assert.throws(() => make({ temporalOrder: 4 }), /use temporalOrder 2/);
  assert.throws(() => make({ initial: () => [0, 0] }), /Start the receiving wake at rest/);
});
