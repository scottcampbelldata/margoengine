// LIFE-04 point 1: one flock API, two tiers. GPUFlock's 'high' tier for fish (`@margoengine/vfx/flocking`; birds fly
// StarDisplay, test/flock-cohesion.test.js in vfx) is the rule of the
// physics SchoolSolver (`@margoengine/physics/schooling`) in f32: one step of its CPU twin, with the response time set
// to the step and the force and turn limits out of the way, moves each boid at cruiseSpeed along the direction the
// school's Wasm kernel steers the same members, through the repulsion, predator and social branches alike.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SchoolSolver } from '@margoengine/physics/schooling';
import { PhysicsWorld } from '@margoengine/physics/world';
import { FLOCK_BOID_FLOATS as F, createFlockState, stepFlockCPU } from '@margoengine/vfx/flocking';

const COUNT = 400;
const REPULSION = 0.4;
const ORIENTATION = 0.9;
const SENSING = 1.6;
const CRUISE = 2.5;
const VISION = Math.PI * 1.5;
const predator = { position: [-3, 0, 0], velocity: [3, 0.5, 0], radius: 2 };

// f32-exact rows, so the school (f64) and the flock (f32) start from the same numbers: 400 members in a 6 m box,
// heading anywhere at 1 to 2 m/s.
function members() {
  let seed = 0x9e3779b9;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  return Array.from({ length: COUNT }, () => {
    const position = [0, 1, 2].map(() => Math.fround((next() - 0.5) * 6));
    const heading = [0, 1, 2].map(() => next() - 0.5);
    const scale = (1 + next()) / Math.hypot(...heading);
    return { position, velocity: heading.map((x) => Math.fround(x * scale)) };
  });
}

test('LIFE-04 tiers: a high-fidelity fish GPUFlock step heads where SchoolSolver steers the same members', async () => {
  const rows = members();
  const school = await SchoolSolver.load();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(school, {
    members: rows,
    predators: [{ position: predator.position, velocity: predator.velocity }],
    repulsionRadius: REPULSION,
    orientationRadius: ORIENTATION,
    attractionRadius: SENSING,
    visionDot: Math.cos(VISION / 2),
    predatorRadius: predator.radius,
    predictionSeconds: 1,
    cruiseSpeed: CRUISE,
  });
  world.advance(1);

  const options = {
    count: COUNT,
    preset: 'fish',
    fidelity: 'high',
    separationRadius: REPULSION,
    orientationRadius: ORIENTATION,
    neighborRadius: SENSING,
    visionAngle: VISION,
    maxNeighbors: 7,
    cruiseSpeed: CRUISE,
    minSpeed: 0.5,
    maxSpeed: 10,
    maxForce: 1e9,
    maxTurnAccel: 1e9,
    responseSeconds: 1 / 60,
    predictionSeconds: 1,
    predators: [predator],
    bounds: { shape: 'box', halfSize: [1000, 1000, 1000] },
  };
  const flock = createFlockState(options);
  rows.forEach((r, i) => flock.boids.set([...r.position, 0, ...r.velocity, 0], i * F));
  assert.equal(stepFlockCPU(flock, options, 1 / 60), 1);

  // The kernel's intent is cruiseSpeed times a unit direction in f64; the flock's velocity is that, stored in f32. Its
  // components are below 2.5 in magnitude, where half an f32 ulp is 2^-23: the bound, plus f64 rounding.
  const out = { position: [0, 0, 0], velocity: [0, 0, 0], intent: [0, 0, 0] };
  let worst = 0;
  for (let i = 0; i < COUNT; i++) {
    const { intent } = school.read(i, out);
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(flock.boids[i * F + 4 + k] - intent[k]));
  }
  assert.ok(worst <= 2 ** -23 + 1e-12, `largest velocity gap ${worst} m/s`);

  // Every branch of the rule is exercised: members with a neighbour in the repulsion zone, members fleeing the
  // predicted predator course, and members steered by their social neighbours.
  let repelled = 0;
  let fled = 0;
  for (let i = 0; i < COUNT; i++) {
    const a = rows[i].position;
    const near = rows.some((b, j) => j !== i && Math.hypot(...a.map((x, k) => x - b.position[k])) < REPULSION);
    if (near) repelled++;
    else {
      const delta = a.map((x, k) => x - predator.position[k]);
      const rel = rows[i].velocity.map((v, k) => v - predator.velocity[k]);
      const t = Math.min(
        Math.max(-delta.reduce((s, x, k) => s + x * rel[k], 0) / rel.reduce((s, x) => s + x * x, 0), 0),
        1,
      );
      if (Math.hypot(...delta.map((x, k) => x + rel[k] * t)) < predator.radius) fled++;
    }
  }
  assert.ok(repelled >= 20 && fled >= 20 && COUNT - repelled - fled >= 20, `${repelled} repelled, ${fled} fled`);
});
