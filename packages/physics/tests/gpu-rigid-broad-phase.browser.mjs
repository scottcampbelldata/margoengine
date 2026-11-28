import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';

const grid = { origin: [-0.5, -1.5, -0.5], cells: [64, 32, 16], cellWidth: 0.0625 };
const cellSize = grid.cellWidth;
const maxRadius = cellSize / 2;
const edge = 2 ** -14;
const edges = [
  // A truly overlapping pair across the corner of negative and positive cell indices.
  [-0.125 - edge, 0.125 - edge, 0.125 - edge, maxRadius],
  [-0.125 + edge, 0.125 + edge, 0.125 + edge, maxRadius],
  // Exact tangency with representable Float32 coordinates and a cell boundary.
  [1, 0.25, 0.125, maxRadius],
  [1 + cellSize, 0.25, 0.125, maxRadius],
  // Same-cell and same-centre records still have distinct body indices.
  [2.5, -1.25, 0.125, maxRadius],
  [2.5, -1.25, 0.125, 0.015625],
  // Neighbor cells alone do not prove a sphere overlap.
  [3.125, 0.125, 0.125, 0.015625],
  [3.1875, 0.1875, 0.1875, 0.015625],
  // The signed floor bins differ by two despite centers near the origin.
  [-3 * cellSize - edge, -1.25, 0.125, maxRadius],
  [-2 * cellSize + edge, -1.25, 0.125, maxRadius],
];
const dense = edges.slice();
for (let z = 0; z < 5; z++) {
  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < 13; x++) {
      const radius = [maxRadius, 0.0234375, 0.015625][(x + 5 * y + 3 * z) % 3];
      dense.push([
        (x - 6) * cellSize + (y % 2) * (cellSize / 8),
        (y - 4) * cellSize,
        (z - 2) * cellSize + (x % 2) * (cellSize / 8),
        radius,
      ]);
    }
  }
}

function referencePairs(spheres) {
  const overlap = [];
  const neighbors = [];
  const cells = spheres.map((sphere) =>
    sphere.slice(0, 3).map((axis, i) => Math.floor((axis - grid.origin[i]) / cellSize)),
  );
  const [nx, ny] = grid.cells;
  const keys = cells.map(([x, y, z]) => (z * ny + y) * nx + x);
  for (let i = 0; i < spheres.length; i++) {
    const [ax, ay, az, ar] = spheres[i];
    const adjacent = [];
    for (let j = i + 1; j < spheres.length; j++) {
      const [bx, by, bz, br] = spheres[j];
      const distanceSq = (ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2;
      if (distanceSq <= (ar + br) ** 2) overlap.push([i, j]);
      if (cells[i].every((axis, k) => Math.abs(axis - cells[j][k]) <= 1)) adjacent.push(j);
    }
    adjacent.sort((a, b) => keys[a] - keys[b] || a - b);
    for (const j of adjacent) neighbors.push(i, j);
  }
  return { overlap, neighbors, occupiedCells: new Set(keys).size };
}

const { page, close, hardware } = await openBrowser({
  startPath: '/tools/shot/blank.html',
  port: 'free',
  compat: false,
});
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  assert.ok(hardware.webgpu);
  const result = await page.evaluate(
    async ({ grid, dense, edges }) => {
      const { createGpuRigidBroadPhase } = await import('/packages/physics/dist/gpu-rigid.js');
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('The broad-phase test needs native WebGPU.');
      const device = await adapter.requestDevice();
      const proto = GPUComputePassEncoder.prototype;
      const originalDispatch = proto.dispatchWorkgroups;
      const originalSetPipeline = proto.setPipeline;
      const labels = new WeakMap();
      const workgroups = [];
      proto.setPipeline = function (pipeline) {
        labels.set(this, pipeline.label);
        return originalSetPipeline.call(this, pipeline);
      };
      proto.dispatchWorkgroups = function (x, y = 1, z = 1) {
        workgroups.push({ label: labels.get(this) ?? '', count: x * y * z });
        return originalDispatch.call(this, x, y, z);
      };
      device.pushErrorScope('validation');
      let search;
      try {
        search = await createGpuRigidBroadPhase(device, grid);
        const collect = async (spheres) => {
          workgroups.length = 0;
          const { pairs, work } = await search.candidates(Float32Array.from(spheres.flat()));
          return { pairs: Array.from(pairs), work, workgroups: [...workgroups] };
        };
        const first = await collect(dense);
        const corners = await collect(edges);
        const upper = grid.origin[0] + grid.cells[0] * grid.cellWidth;
        const bad = await search.candidates(Float32Array.of(upper, 0, 0, grid.cellWidth / 2)).then(
          () => null,
          ({ name, code, message }) => ({ name, code, message }),
        );
        // The exact pair total exceeds u32, but its wrapped value would fit in storage.
        const coincident = new Float32Array(92_683 * 4);
        for (let i = 3; i < coincident.length; i += 4) coincident[i] = grid.cellWidth / 2;
        workgroups.length = 0;
        const overflow = await search.candidates(coincident).then(
          () => null,
          ({ name, code, message }) => ({ name, code, message }),
        );
        const overflowWork = [...workgroups];
        const repeat = await collect(dense);
        const nearFace = await createGpuRigidBroadPhase(device, {
          origin: [2 ** -53, 0, 0],
          cells: [3, 1, 1],
          cellWidth: 1,
        });
        let tangent;
        try {
          // Center 2 minus the tiny origin rounds back to 2 in binary64, even though it belongs in cell 1.
          const { pairs, work } = await nearFace.candidates(Float32Array.of(1, 0.5, 0.5, 0.5, 2, 0.5, 0.5, 0.5));
          tangent = { pairs: Array.from(pairs), work };
        } finally {
          nearFace.dispose();
        }
        await device.queue.onSubmittedWorkDone();
        return {
          first,
          corners,
          repeat,
          bad,
          overflow,
          overflowWork,
          tangent,
          validation: (await device.popErrorScope())?.message ?? null,
        };
      } finally {
        search?.dispose();
        proto.dispatchWorkgroups = originalDispatch;
        proto.setPipeline = originalSetPipeline;
        device.destroy();
      }
    },
    { grid, dense, edges },
  );
  assert.deepEqual(errors, []);
  assert.equal(result.validation, null);
  assert.equal(result.bad?.name, 'MargoError');
  assert.equal(result.bad?.code, 'state');
  assert.match(result.bad?.message, /Move sphere.*half-open local grid.*errors#gpu-rigid/);
  assert.equal(result.overflow?.name, 'MargoError');
  assert.equal(result.overflow?.code, 'state');
  assert.match(result.overflow?.message, /Use fewer spheres.*fits device storage.*errors#gpu-rigid/);
  assert.ok(result.overflowWork.some(({ label }) => label === 'gpu-rigid.check-offsets'));
  assert.ok(result.overflowWork.every(({ label }) => label !== 'gpu-rigid.write-pairs'));
  assert.deepEqual(result.repeat.pairs, result.first.pairs);
  assert.deepEqual(result.repeat.work, result.first.work);
  assert.equal(Math.floor(2 - 2 ** -53), 2);
  assert.deepEqual(result.tangent, { pairs: [0, 1], work: { spheres: 2, occupiedCells: 2, candidatePairs: 1 } });
  for (const sample of [result.first, result.repeat]) {
    for (const phase of ['gpu-rigid.count-pairs', 'gpu-rigid.write-pairs']) {
      assert.ok(
        sample.workgroups.some(({ label, count }) => label === phase && count > 1),
        phase +
          ' must dispatch more than one native workgroup for the dense fixture: ' +
          JSON.stringify(sample.workgroups),
      );
    }
  }
  for (const [spheres, sample] of [
    [edges, result.corners],
    [dense, result.first],
  ]) {
    const { overlap, neighbors, occupiedCells } = referencePairs(spheres);
    const { pairs, work } = sample;
    assert.deepEqual(pairs, neighbors, 'Emit each adjacent-cell pair once in a, X-fast neighbor key, b order.');
    assert.deepEqual(work, { spheres: spheres.length, occupiedCells, candidatePairs: neighbors.length / 2 });
    const found = new Set();
    for (let i = 0; i < pairs.length; i += 2) found.add(pairs[i] + ':' + pairs[i + 1]);
    for (const [a, b] of overlap) assert.ok(found.has(a + ':' + b), 'True sphere overlap omitted: ' + a + ':' + b);
  }
  const report = referencePairs(dense);
  console.log(
    JSON.stringify({
      bodies: dense.length,
      occupiedCells: report.occupiedCells,
      candidates: result.first.pairs.length / 2,
      actualOverlaps: report.overlap.length,
      nativePhases: result.first.workgroups.filter(({ label }) => label.startsWith('gpu-rigid.')),
    }),
  );
  const scaled = await page.evaluate(async () => {
    const { RigidSphereSettlingSolver } = await import('/packages/physics/dist/gpu-rigid.js');
    const { PhysicsWorld } = await import('/packages/physics/dist/world.js');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('Use native WebGPU to check the 100,000-body settling step.');
    const device = await adapter.requestDevice();
    const groups = 50 * 40 * 25;
    const count = 2 * groups;
    const spheres = new Float32Array(4 * count);
    const velocities = new Float64Array(3 * count);
    for (let group = 0; group < groups; group++) {
      const x = (group % 50) + 0.5;
      const y = (Math.floor(group / 50) % 40) + 0.5;
      const z = Math.floor(group / (50 * 40)) + 0.5;
      spheres.set([x, y, z, 0.125, x + 0.25, y, z, 0.125], 8 * group);
      velocities[6 * group] = 1;
      velocities[6 * group + 3] = -1;
    }
    const solver = await RigidSphereSettlingSolver.load();
    try {
      const world = new PhysicsWorld({ rate: { num: 240, den: 1 }, gravity: [0, 0, 0] });
      world.add(solver, { spheres, velocities, lower: [0, 0, 0], upper: [51, 41, 26], maxTravel: 1 / 128 });
      const gpu = await solver.prepareGpu(device);
      world.advance(1);
      const stopped = solver.velocities().every((value) => value === 0);
      const fixed = solver.spheres().every((value, index) => value === spheres[index]);
      using falling = await RigidSphereSettlingSolver.load();
      const replay = new PhysicsWorld({ rate: { num: 240, den: 1 } });
      replay.add(falling, {
        spheres: Float32Array.of(0, 1, 0, 0.125),
        lower: [-1, 0, -1],
        upper: [1, 2, 1],
        maxTravel: 1 / 128,
      });
      const start = replay.takeSnapshot();
      replay.advance(1);
      const later = replay.takeSnapshot();
      replay.advance(2);
      const expected = replay.hash();
      replay.restoreSnapshot(start.bytes);
      await falling.prepareGpu(device);
      replay.restoreSnapshot(later.bytes);
      replay.advance(2);
      const staleRoute = falling.candidateBackend();
      const staleReplay = replay.hash() === expected;
      return { gpu, work: solver.work(), backend: solver.candidateBackend(), stopped, fixed, staleRoute, staleReplay };
    } finally {
      solver[Symbol.dispose]();
      device.destroy();
    }
  });
  assert.deepEqual(errors, []);
  assert.equal(scaled.gpu.spheres, 100_000);
  assert.equal(scaled.gpu.candidatePairs, 50_000);
  assert.deepEqual(scaled.work, { pairVisits: 100_000, pairImpulses: 50_000, planeImpulses: 0, maxTravelObserved: 0 });
  assert.equal(scaled.backend, 'webgpu');
  assert.equal(scaled.stopped, true);
  assert.equal(scaled.fixed, true);
  assert.equal(scaled.staleRoute, 'cpu');
  assert.equal(scaled.staleReplay, true);
  console.log(JSON.stringify({ scale: scaled }));
} finally {
  await close();
}
