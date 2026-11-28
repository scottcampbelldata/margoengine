import assert from 'node:assert/strict';
import test from 'node:test';
import { DfsphSolver } from '../../dist/dfsph.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';

const origin = [-21, 13, 47];
const shift = [5, -17, 56];
const rebased = [-26, 30, -9];
const spacing = 1 / 16;

// 75 densely packed rows force a real pressure solve. Two isolated rows hit the real floor.
function liquidParams(cacheNeighbors) {
  const separation = 7 / 128;
  const particles = [];
  for (let z = 0; z < 3; z++)
    for (let y = 0; y < 5; y++)
      for (let x = 0; x < 5; x++)
        particles.push({
          position: [0.125 + x * separation, 0.2 + y * separation, 0.125 + z * separation],
          velocity: [(2 - x) / 32, (2 - y) / 32, (1 - z) / 32],
        });
  particles.push(
    { position: [0.8, spacing / 2 + 1 / 512, 0.33], velocity: [0.1, -0.5, 0] },
    { position: [1.25, spacing / 2 + 1 / 512, 0.41], velocity: [-0.1, -0.75, 0.02] },
  );
  return {
    particles,
    spacing,
    profile: 'accurate',
    viscosity: 0,
    friction: 0.2,
    cacheNeighbors,
    bounds: [
      [0, 0, 0],
      [1.5, 1, 0.8],
    ],
  };
}

function readPort(world, field, frame) {
  const { cell, tick, region } = world.fields.port(field.name);
  assert.deepEqual(cell, rebased);
  assert.equal(tick, frame - 1);
  return regionWords(world.memory, region).slice();
}

function checkWork(work, threads, rows) {
  assert.equal(work.length, threads);
  const { residualCalls } = work[0];
  assert.ok(Number.isSafeInteger(residualCalls) && residualCalls > 0);
  let neighborEvaluations = 0;
  for (const [part, receipt] of work.entries()) {
    const partition = Math.floor(((part + 1) * rows) / threads) - Math.floor((part * rows) / threads);
    assert.equal(receipt.participant, part);
    assert.equal(receipt.residualCalls, residualCalls);
    assert.equal(receipt.particleRows, residualCalls * partition);
    assert.ok(Number.isSafeInteger(receipt.neighborEvaluations) && receipt.neighborEvaluations > 0);
    neighborEvaluations += receipt.neighborEvaluations;
  }
  return { residualCalls, neighborEvaluations };
}

async function runLiquid(params, shared, threads) {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0], memory: worldMemory(shared) });
  using liquid = await DfsphSolver.load(world.memory, { threads, rate: 0, impacts: true });
  world.add(liquid, params, origin);
  try {
    const checkpoint = world.takeSnapshot();
    const run = () => {
      world.shiftOrigin(shift);
      assert.deepEqual(world.cellOf(liquid.id), rebased);
      return [1, 3].map((frame) => {
        world.advance(frame);
        const statistics = liquid.statistics;
        const impact = readPort(world, liquid.impactField, frame);
        assert.equal(statistics.particles, params.particles.length);
        if (frame === 1) {
          assert.ok(statistics.densityIterations > 0);
          assert.equal(statistics.cachedPressurePairs > 0, params.cacheNeighbors);
          assert.ok(impact[4] > 0 && impact[5] > 0);
          assert.equal(impact[6], 2);
        }
        return {
          state: {
            snapshot: world.takeSnapshot(),
            particles: readPort(world, liquid.particleField, frame),
            impact,
          },
          work: liquid.workerWork,
        };
      });
    };
    const forward = run();
    world.restoreSnapshot(checkpoint.bytes);
    assert.deepEqual(world.cellOf(liquid.id), origin);
    assert.deepEqual(run(), forward);
    return {
      accepted: forward.map(({ state }) => state),
      totals: forward.map(({ work }) => checkWork(work, threads, params.particles.length)),
    };
  } finally {
    world.remove(liquid.id);
  }
}

for (const cacheNeighbors of [false, true]) {
  test(`DFSPH residual workers preserve accepted liquid and signed replay with cache=${cacheNeighbors}`, async () => {
    const params = liquidParams(cacheNeighbors);
    const plain = await runLiquid(params, false, 1);
    for (const threads of [1, 2, 4]) {
      const shared = await runLiquid(params, true, threads);
      assert.deepEqual(shared, plain);
    }
  });
}

test('DFSPH validates worker options, preserves cancellation, and refuses reuse after disposal', async () => {
  await assert.rejects(DfsphSolver.load(worldMemory(true), { threads: 3 }), {
    name: 'MargoError',
    code: 'state',
    message: /choose.*1.*2.*4/i,
  });
  await assert.rejects(DfsphSolver.load(worldMemory(false), { threads: 2 }), {
    name: 'MargoError',
    code: 'unsupported',
    message: /create a shared physicsworld/i,
  });
  const stop = new Error('Cancel DFSPH before starting helpers.');
  await assert.rejects(
    DfsphSolver.load(worldMemory(true), { threads: 2, signal: AbortSignal.abort(stop) }),
    (cause) => cause === stop,
  );

  const world = new PhysicsWorld({ memory: worldMemory(true) });
  using liquid = await DfsphSolver.load(world.memory, { threads: 2 });
  liquid.dispose();
  assert.throws(() => world.add(liquid, liquidParams(false)), {
    name: 'MargoError',
    code: 'state',
    message: /load a fresh dfsph solver/i,
  });
});
