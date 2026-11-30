// EARTH-01 threads, paired A/B: the tenth-scale bow impact of measure-granular-bow-impact.mjs (a 10 t box bow at 4 m/s
// into a 12 x 6 x 3 m clay bed) stepped on one thread and on N threads in turns in one process, each round the same
// frames from the same start, compared by per-round minimums. Both runs share a world memory, so the only difference is
// the thread count, and the script fails unless every round ends on the same world hash.
// Run: node packages/physics/scripts/measure-granular-threads.mjs [threads] [spacing] [frames] [rounds]
import { Physics } from '../dist/index.js';
import { GranularMpmSolver } from '../dist/granular-mpm.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../dist/world.js';

const [threads = 8, spacing = 0.25, frames = 6, rounds = 3] = process.argv.slice(2).map(Number);
const level = 4;
await Physics.load();

async function run(count) {
  const hz = 60 * 2 ** level;
  const gravity = [0, -9.81, 0];
  const pitch = spacing / 2;
  const size = [12, 3, 6];
  const n = size.map((s) => Math.round(s / pitch));
  const points = [];
  for (let k = 0; k < n[2]; k++)
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++)
        points.push({
          position: [(i + 0.5) * pitch - size[0] / 2, (j + 0.5) * pitch - size[1], (k + 0.5) * pitch - size[2] / 2],
          volume: pitch ** 3,
        });
  const angle = (20 * Math.PI) / 180;
  const physics = new Physics(null, { fixedTimestep: 1 / hz });
  physics.gravity = gravity;
  const half = [4.2, 0.65, 1.15];
  const bow = physics.addBody(null, {
    position: [1, half[0] * Math.sin(angle) + 0.2, 0],
    rotation: [0, 0, Math.sin(-angle / 2), Math.cos(-angle / 2)],
    linearVelocity: [0.8, -4, 0],
    colliders: { shape: 'box', halfExtents: half, mass: 10000 },
  });
  const clay = await GranularMpmSolver.load({ bodies: true, threads: count });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity, memory: worldMemory(true) });
  world.add(new RigidSolver(), { physics });
  world.add(clay, {
    points,
    materials: [
      { kind: 'clay', density: 1600, waterDensity: 1000, clay: { strength: 3000, strengthGradient: 1500, mudline: 0 } },
    ],
    spacing,
    rate: level,
    floor: -size[1],
    groundFriction: 0.3,
    contacts: [{ shape: 'box', halfExtents: half, body: bow.row, friction: 0.2 }],
  });
  world.couple([clay.id, 'rigid'], 'staggered');
  const start = performance.now();
  for (let frame = 1; frame <= frames; frame++) world.advance(frame);
  const ms = performance.now() - start;
  const hash = world.hash();
  clay.dispose();
  return { ms, hash, points: points.length, steps: frames * 2 ** level };
}

const best = { one: Infinity, many: Infinity };
let hash, info;
for (let round = 0; round < rounds; round++) {
  // Alternate which goes first, so neither always runs on a warmer machine.
  const order = round % 2 ? ['many', 'one'] : ['one', 'many'];
  for (const which of order) {
    const result = await run(which === 'one' ? 1 : threads);
    hash ??= result.hash;
    if (result.hash !== hash) throw new Error(`hash ${result.hash} differs from ${hash} on ${which}`);
    best[which] = Math.min(best[which], result.ms);
    info = result;
  }
}
console.log(
  JSON.stringify({
    threads,
    spacing,
    points: info.points,
    steps: info.steps,
    oneThreadMs: Math.round(best.one),
    threadedMs: Math.round(best.many),
    gain: Number((best.one / best.many).toFixed(2)),
    pointStepsPerSecond: Math.round((info.points * info.steps) / (best.many / 1000)),
    hash,
  }),
);
