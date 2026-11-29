import assert from 'node:assert/strict';
import test from 'node:test';
import { BubbleSolver } from '../../dist/bubbles.js';
import { FoamSolver } from '../../dist/foam.js';
import { SpectralSea } from '../../dist/sea.js';
import { WaveSolver } from '../../dist/waves.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

function make({
  rate = { num: 24, den: 1 },
  height = 0.8,
  depth = Infinity,
  exchange = true,
  bubbleRate = 0,
  cell = [0, 0, 0],
  badOrder = false,
} = {}) {
  const waves = new WaveSolver();
  const foam = new FoamSolver('foam', undefined, exchange);
  const bubbles = new BubbleSolver('bubbles', exchange);
  const world = new PhysicsWorld({ rate, seed: 351 });
  world.add(waves, {
    cells: [1, 1],
    cellSize: 5000,
    depth,
    periodic: ['x', 'z'],
    start: { height, period: 2.3, direction: 0.7 },
    frequencies: { min: 0.28, max: 0.8, count: 8 },
    directions: 12,
  });
  const sea = new SpectralSea({ waves: waves.field });
  world.add(foam, { waves, cells: [20, 20], cellSize: 1, windrows: false, capacity: 384 });
  world.add(bubbles, { sources: () => [], sea, water: sea.water, capacity: 1536, rate: bubbleRate }, cell);
  if (exchange) world.couple(badOrder ? ['bubbles', 'foam'] : ['foam', 'bubbles'], 'staggered');
  return { world, foam, bubbles };
}

test('spectral breakers entrain bubbles and resurfacing increases accepted foam', () => {
  const live = make();
  const calm = make({ height: 0 });
  const shallow = make({ depth: 0.3 });
  const foamOnly = make({ exchange: false });
  for (const { world } of [live, calm, shallow, foamOnly]) world.advance(72);
  const { taken, dissolved, surfaced, held } = live.bubbles.ledger();
  assert.ok(taken > 0 && surfaced > 0 && held > 0, JSON.stringify(live.bubbles.ledger()));
  assert.ok(Math.abs(taken - (dissolved + surfaced + held)) <= taken * 32 * Number.EPSILON);
  assert.equal(calm.bubbles.ledger().taken, 0);
  assert.equal(shallow.bubbles.ledger().taken, 0);
  assert.equal(foamOnly.bubbles.ledger().taken, 0);
  assert.ok(
    live.foam.meanCoverage() > foamOnly.foam.meanCoverage(),
    `${live.foam.meanCoverage()} <= ${foamOnly.foam.meanCoverage()}`,
  );
});

test('the connected wave, foam and bubble world replays at 24, 30 and 60 fps', () => {
  frameRateIndependent((rate) => make({ rate }).world);
  seekEqualsContinuous(() => make().world, { frames: 60, at: 25 });
});

test('breaker air and returned foam cross origin cells', () => {
  const base = make();
  const shifted = make({ cell: [1, 0, -1] });
  base.world.advance(48);
  shifted.world.advance(48);
  assert.equal(shifted.bubbles.ledger().taken, base.bubbles.ledger().taken);
  assert.ok(Math.abs(shifted.bubbles.ledger().surfaced - base.bubbles.ledger().surfaced) < 1e-10);
  assert.ok(Math.abs(shifted.foam.meanCoverage() - base.foam.meanCoverage()) < 1e-7);
});

test('the exchange refuses mismatched rates and reverse scheduling with a coded fix', () => {
  assert.throws(() => make({ bubbleRate: 1 }).world.advance(1), {
    name: 'MargoError',
    code: 'state',
    message: /same rate level/,
  });
  assert.throws(() => make({ badOrder: true }).world.advance(1), {
    name: 'MargoError',
    code: 'state',
    message: /before BubbleSolver/,
  });
});
