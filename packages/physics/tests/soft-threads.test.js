// Soft volumes on threads (P8, SOFT-04 and SOFT-06, point 6).
//
// `SoftBodies.attach(physics, { threads })` sweeps the bodies of cells of each pass on that many threads, a body whole
// to one thread on a fixed schedule (soft-kernel/src/vertex_block.rs, `schedule_sweeps`). A sweep visits one vertex at a
// time and reads only the cells at it, and bodies share no cell, so the threads write to different bodies and every
// count must step to the bits of one thread. One thread runs the plain kernel; more run the shared-memory build on
// real workers.
//
// The work is counted, not timed: a step solves every free vertex of every body of cells once a pass of a piece, and
// meets each cell once for each of its four free vertices, so the counts are known in closed form and their sums are
// the same at every count of threads.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MargoError } from '@margoengine/math/errors';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const SUBSTEPS = 4;
const ITERATIONS = 2;
const material = (extra) => Object.assign(new CellMaterial(), { youngsModulus: 2e5, poissonRatio: 0.45, ...extra });
// Fourteen blocks of four sizes and three laws, in three rows over a floor: the lowest land in the run.
const SIZES = [1, 3, 2, 4, 2, 1, 3, 2, 4, 1, 2, 3, 1, 2];
const LAWS = [{}, { network: { lockingStretch: 5, entanglement: 0.3 } }, { relaxation: { strength: 0.5, time: 0.05 } }];

async function scene(threads, sizes = SIZES) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0] });
  const soft = await SoftBodies.attach(physics, { substeps: SUBSTEPS, iterations: ITERATIONS, threads });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [20, 0.5, 20], friction: 1 },
  });
  const bodies = sizes.map((n, k) =>
    soft.create(
      SoftBodyDesc.box(
        [(k % 5) * 0.9 - 1.8, 0.35 + 0.8 * Math.floor(k / 5), 0.1 * k],
        [0.2 * n, 0.4, 0.4],
        [n, 2, 2],
        material(LAWS[k % LAWS.length]),
      ).setSolver('vertex-block'),
    ),
  );
  return { physics, soft, bodies };
}

/** Steps a scene of `threads`, keeping the state hash of every step, the last positions and the work of the last step. */
async function run(threads, steps, sizes) {
  const { physics, soft, bodies } = await scene(threads, sizes);
  const hashes = [];
  for (let step = 0; step < steps; step++) {
    physics.step();
    hashes.push(soft.hash());
  }
  const result = {
    hashes,
    positions: bodies.map((body) => Array.from(new Uint32Array(body.particlePositions().slice().buffer))),
    work: soft.threadWork,
    free: bodies.reduce((sum, body) => sum + body.particlePositions().length / 3, 0),
    cells: bodies.reduce((sum, body) => sum + body.cells().length / 4, 0),
  };
  soft.dispose();
  return result;
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

test('bodies of cells step to the same bits on 1, 2, 4 and 8 threads, with the same work', async () => {
  const one = await run(1, 40);
  assert.equal(one.work.vertices.length, 1);
  // Every particle of a block is free: each is solved once a pass of a piece, and each cell is met at its four corners.
  assert.equal(one.work.vertices[0], one.free * SUBSTEPS * ITERATIONS);
  assert.equal(one.work.cells[0], 4 * one.cells * SUBSTEPS * ITERATIONS);
  for (const threads of [2, 4, 8]) {
    const many = await run(threads, 40);
    assert.deepEqual(many.hashes, one.hashes, `${threads} threads: the state hash of every step`);
    assert.deepEqual(many.positions, one.positions, `${threads} threads: every particle's bits`);
    assert.equal(many.work.vertices.length, threads);
    assert.equal(sum(many.work.vertices), one.work.vertices[0], `${threads} threads: vertices solved`);
    assert.equal(sum(many.work.cells), one.work.cells[0], `${threads} threads: cells met`);
    // Fourteen bodies over at most eight threads: each has work, and none more than twice an even share plus the
    // largest body (the schedule cuts between bodies).
    const even = one.work.cells[0] / threads,
      largest = (4 * SUBSTEPS * ITERATIONS * Math.max(...SIZES) * one.cells) / sum(SIZES);
    for (const cells of many.work.cells) {
      assert.ok(cells > 0, `${threads} threads: a thread had no work (${many.work.cells})`);
      assert.ok(cells <= even + largest, `${threads} threads: a thread's share ${cells} of ${many.work.cells}`);
    }
  }
});

test("fewer bodies than threads: the spare threads sweep nothing and the bits are one thread's", async () => {
  const one = await run(1, 12, [3, 2]);
  const four = await run(4, 12, [3, 2]);
  assert.deepEqual(four.hashes, one.hashes);
  assert.deepEqual(four.positions, one.positions);
  assert.equal(four.work.cells.filter((cells) => cells > 0).length, 2);
  assert.equal(sum(four.work.cells), one.work.cells[0]);
});

test('a threaded world restores a snapshot and steps on to the same bits', async () => {
  const { physics, soft } = await scene(4);
  for (let step = 0; step < 10; step++) physics.step();
  const rigid = physics.takeSnapshot(),
    snapshot = soft.takeSnapshot(),
    at = soft.hash();
  const first = [];
  for (let step = 0; step < 10; step++) {
    physics.step();
    first.push(soft.hash());
  }
  physics.restoreSnapshot(rigid);
  soft.restoreSnapshot(snapshot);
  assert.equal(soft.hash(), at);
  const second = [];
  for (let step = 0; step < 10; step++) {
    physics.step();
    second.push(soft.hash());
  }
  assert.deepEqual(second, first);
  soft.dispose();
});

test('a count of threads out of range is refused, naming the range', async () => {
  const physics = new Physics(null);
  for (const threads of [0, 9, 1.5, Number.NaN])
    await assert.rejects(
      SoftBodies.attach(physics, { threads }),
      (error) => error instanceof MargoError && /from 1 to 8/.test(error.message),
    );
});
