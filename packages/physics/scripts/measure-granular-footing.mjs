// EARTH-01 strip footing convergence: the footing case of tests/coupling/granular-clay.test.js (a smooth 1 m footing in
// plane strain between frictionless walls on a rough base one width down, pushed 0.08 m at 0.05 m/s into weightless
// Tresca clay, E = 100 su) at grid spacing h, two points a cell per axis. Prints Nc against 2 + pi. The test runs
// h = 0.1 (B = 10 cells); this script runs finer grids, stiffer clay (E / su) and other Poisson ratios outside the
// 5-minute test budget, on worker threads. Stiffer clay reaches its plateau in a shorter push, so pass a window.
// Run: node packages/physics/scripts/measure-granular-footing.mjs [h] [threads] [transfer apic|pic] [E/su] [poisson]
//   [window start m] [window end m]
import { GranularMpmSolver } from '../dist/granular-mpm.js';
import { PhysicsWorld, worldMemory } from '../dist/world.js';

const [
  hArg = '0.1',
  threadsArg = '16',
  transfer = 'apic',
  ratioArg = '100',
  poissonArg,
  fromArg = '0.05',
  toArg = '0.08',
] = process.argv.slice(2);
const ratio = Number(ratioArg);
const poisson = poissonArg === undefined ? undefined : Number(poissonArg);
const [from, to] = [Number(fromArg), Number(toArg)];
const h = Number(hArg);
const threads = Number(threadsArg);
const su = 10000;
const width = 1;
const length = 0.3;
// The elastic wave bound scales with h: one rate level finer per halving of the grid.
const level = 5 + Math.round(Math.log2(0.1 / h)) + Math.round(Math.log2(ratio / 100) / 2) + (poisson > 0.46 ? 1 : 0);
const pitch = h / 2;
const points = [];
const min = [-1.6, -1, 0],
  max = [1.6, 0, length];
const n = min.map((lo, i) => Math.round((max[i] - lo) / pitch));
for (let k = 0; k < n[2]; k++)
  for (let j = 0; j < n[1]; j++)
    for (let i = 0; i < n[0]; i++)
      points.push({
        position: [min[0] + (i + 0.5) * pitch, min[1] + (j + 0.5) * pitch, min[2] + (k + 0.5) * pitch],
        volume: pitch ** 3,
      });
const clay = await GranularMpmSolver.load({ threads });
const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, 0, 0], memory: worldMemory(threads > 1) });
const wall = (offset, halfExtents) => ({ shape: 'box', offset, halfExtents });
world.add(clay, {
  points,
  materials: [{ kind: 'clay', clay: { strength: su }, young: ratio * su, poisson, density: 1700 }],
  spacing: h,
  rate: level,
  transfer,
  floor: -1,
  groundFriction: 100,
  contacts: [
    { shape: 'box', offset: [0, 0.5, length / 2], halfExtents: [width / 2, 0.5, length + 1], velocity: [0, -0.05, 0] },
    wall([0, -0.6, -0.5], [3, 3, 0.5]),
    wall([0, -0.6, length + 0.5], [3, 3, 0.5]),
    wall([-2.1, -0.6, 0.5], [0.5, 3, 3]),
    wall([2.1, -0.6, 0.5], [0.5, 3, 3]),
  ],
});
const start = performance.now();
const [first, last] = [Math.round((from / 0.05) * 60), Math.round((to / 0.05) * 60)];
world.advance(first);
const before = clay.contactImpulse(0).total.linear[1];
world.advance(last);
const impulse = clay.contactImpulse(0).total.linear[1] - before;
const nc = impulse / ((last - first) / 60) / (width * length) / su;
clay.dispose();
console.log(
  JSON.stringify({
    h,
    cellsAcrossFooting: Math.round(width / h),
    youngOverSu: ratio,
    poisson: poisson ?? 0.45,
    window: [from, to],
    transfer,
    points: points.length,
    level,
    threads,
    seconds: Math.round((performance.now() - start) / 1000),
    nc: Number(nc.toFixed(3)),
    exact: Number((2 + Math.PI).toFixed(3)),
    error: `${((100 * (nc - 2 - Math.PI)) / (2 + Math.PI)).toFixed(1)}%`,
  }),
);
