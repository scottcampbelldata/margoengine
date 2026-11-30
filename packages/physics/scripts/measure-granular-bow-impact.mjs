// EARTH-01 cost of a tenth-scale bow impact in undrained clay: a 10 t box bow (8.4 x 2.3 x 1.3 m, the Edmund
// Fitzgerald's bow section at 1:10, mass at 1:1000) pitched 20 degrees strikes a 12 x 6 m clay bed 3 m deep at
// 4 m/s (a 12.6 m/s full-scale plunge, Froude-scaled). Prints points, steps, wall time, point-steps per second, the
// bow's penetration and the world hash. Run: node packages/physics/scripts/measure-granular-bow-impact.mjs [spacing] [seconds] [rate level]
import { Physics } from '../dist/index.js';
import { GranularMpmSolver } from '../dist/granular-mpm.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../dist/world.js';

const [spacing = 0.25, seconds = 1.5, level = 4] = process.argv.slice(2).map(Number);
await Physics.load();

const hz = 60 * 2 ** level;
const gravity = [0, -9.81, 0];
const pitch = spacing / 2;
const points = [];
const size = [12, 3, 6];
const n = size.map((s) => Math.round(s / pitch));
for (let k = 0; k < n[2]; k++)
  for (let j = 0; j < n[1]; j++)
    for (let i = 0; i < n[0]; i++)
      points.push({
        position: [(i + 0.5) * pitch - size[0] / 2, (j + 0.5) * pitch - size[1], (k + 0.5) * pitch - size[2] / 2],
        volume: pitch ** 3,
      });
const angle = (20 * Math.PI) / 180;
const rotation = [0, 0, Math.sin(-angle / 2), Math.cos(-angle / 2)];
const physics = new Physics(null, { fixedTimestep: 1 / hz });
physics.gravity = gravity;
const half = [4.2, 0.65, 1.15];
const bow = physics.addBody(null, {
  position: [1, half[0] * Math.sin(angle) + 0.7, 0],
  rotation,
  linearVelocity: [0.8, -4, 0],
  colliders: { shape: 'box', halfExtents: half, mass: 10000 },
});
const clay = await GranularMpmSolver.load({ bodies: true });
const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity, memory: worldMemory(false) });
world.add(new RigidSolver(), { physics });
world.add(clay, {
  points,
  materials: [
    {
      kind: 'clay',
      density: 1600,
      waterDensity: 1000,
      clay: { strength: 3000, strengthGradient: 1500, mudline: 0, rateCoefficient: 0.1, remoulded: 0.4, ductility: 15 },
    },
  ],
  spacing,
  rate: level,
  floor: -size[1],
  groundFriction: 0.3,
  contacts: [{ shape: 'box', halfExtents: half, body: bow.row, friction: 0.2 }],
});
world.couple([clay.id, 'rigid'], 'staggered');
const start = performance.now();
let deepest = Infinity;
for (let frame = 1; frame <= Math.round(seconds * 60); frame++) {
  world.advance(frame);
  const [x, y] = bow.position;
  void x;
  deepest = Math.min(deepest, y);
}
const ms = performance.now() - start;
const steps = Math.round(seconds * hz);
console.log(
  JSON.stringify({
    spacing,
    points: points.length,
    steps,
    seconds: ms / 1000,
    pointStepsPerSecond: Math.round((points.length * steps) / (ms / 1000)),
    bowCentreLowest: Number(deepest.toFixed(3)),
    bowVelocity: bow.linearVelocity.map((v) => Number(v.toFixed(3))),
    hash: world.hash(),
  }),
);
