import { DfsphSolver } from '@margoengine/physics/dfsph';
import { PhysicsWorld, regionWords, worldMemory } from '@margoengine/physics/world';

export const particleCount = 175;
const origin = [1_125_000_001, -985_000_003, 1_887_000_009];
const offset = [25_400_003, -5_600_011, 17_800_029];
export const shiftedCell = origin.map((value, axis) => value - offset[axis]);

function initialWater() {
  const particles = [];
  for (let z = 0; z < 5; z++) {
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 7; x++) {
        particles.push({
          position: [(x - 3) * 0.055 + 0.003 * (y % 2), 0.031 + y * 0.054, (z - 2) * 0.052 + (x % 2) * 0.002],
          velocity: [0.16 - x * 0.055, -0.33 + y * 0.008, 0.05 - z * 0.013],
        });
      }
    }
  }
  return particles;
}

const sameBytes = (a, b) =>
  a.hash === b.hash && a.bytes.length === b.bytes.length && a.bytes.every((byte, index) => byte === b.bytes[index]);

function observe(world, solver) {
  const particlePort = world.fields.port(solver.particleField.name);
  const impactPort = world.fields.port(solver.impactField.name);
  return {
    snapshot: world.takeSnapshot(),
    particleCell: [...particlePort.cell],
    impactCell: [...impactPort.cell],
    impact: Array.from(regionWords(world.memory, impactPort.region)),
    mass: solver.mass,
    statistics: solver.statistics,
    work: solver.workerWork.map((entry) => ({ ...entry })),
  };
}

async function run(threads) {
  const memory = worldMemory(true);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory, cellSize: 8 });
  const solver = await DfsphSolver.load(memory, { rate: 0, impacts: true, threads });
  try {
    world.add(
      solver,
      {
        spacing: 0.06,
        particles: initialWater(),
        bounds: [
          [-0.65, 0, -0.33],
          [0.65, 0.57, 0.41],
        ],
        cellSize: 8,
        viscosity: 0.00014,
        surfaceTension: 0.07274,
        profile: 'accurate',
      },
      origin,
    );
    world.advance(2);
    const checkpoint = observe(world, solver);
    function readvance() {
      world.shiftOrigin(offset);
      const results = [];
      for (let frame = 3; frame <= 6; frame++) {
        world.advance(frame);
        results.push(observe(world, solver));
      }
      return results;
    }
    const accepted = readvance();
    world.restoreSnapshot(checkpoint.snapshot.bytes);
    const restored = sameBytes(world.takeSnapshot(), checkpoint.snapshot);
    const replay = readvance();
    return {
      shared: memory.buffer instanceof SharedArrayBuffer,
      checkpoint,
      accepted,
      replayed:
        restored &&
        accepted.every(
          (entry, i) =>
            sameBytes(entry.snapshot, replay[i].snapshot) &&
            JSON.stringify(entry.work) === JSON.stringify(replay[i].work),
        ),
    };
  } finally {
    solver[Symbol.dispose]();
  }
}

export async function verifyDfsphWorkers() {
  const BrowserWorker = globalThis.Worker;
  let starts = 0;
  let stops = 0;
  globalThis.Worker = class extends BrowserWorker {
    constructor(url, options) {
      super(url, options);
      starts++;
    }
    terminate() {
      super.terminate();
      stops++;
    }
  };
  const runs = [];
  try {
    for (const threads of [1, 2, 4]) {
      const earlier = [starts, stops];
      const result = await run(threads);
      runs.push({ ...result, helpers: [starts - earlier[0], stops - earlier[1]] });
    }
  } finally {
    globalThis.Worker = BrowserWorker;
  }
  const serial = runs[0];
  function serialize({ snapshot, ...entry }) {
    return { ...entry, hash: snapshot.hash, bytes: snapshot.bytes.length };
  }
  return {
    isolated: globalThis.crossOriginIsolated,
    exact: runs.every(
      ({ checkpoint, accepted }) =>
        sameBytes(checkpoint.snapshot, serial.checkpoint.snapshot) &&
        accepted.every((state, i) => sameBytes(state.snapshot, serial.accepted[i].snapshot)),
    ),
    runs: runs.map(({ checkpoint, accepted, ...result }) => ({
      ...result,
      checkpoint: serialize(checkpoint),
      accepted: accepted.map(serialize),
    })),
  };
}
