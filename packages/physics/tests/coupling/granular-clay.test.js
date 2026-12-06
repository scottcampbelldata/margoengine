// EARTH-01 undrained clay and two-way rigid contact (G4, G5): the body and the material exchange equal and opposite
// momentum, the same inputs replay to the same hash, and a strip footing on weightless Tresca clay bears (2 + pi) su
// (Prandtl 1920; Skempton 1951).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { GranularMpmSolver } from '../../dist/granular-mpm.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';

await Physics.load();

const rate = { num: 60, den: 1 };

/** Points on a lattice of pitch `pitch` filling the box [min, max), one per lattice cell centre. */
function lattice(min, max, pitch, material = 0) {
  const points = [];
  const n = min.map((lo, i) => Math.round((max[i] - lo) / pitch));
  for (let k = 0; k < n[2]; k++)
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++)
        points.push({
          position: [min[0] + (i + 0.5) * pitch, min[1] + (j + 0.5) * pitch, min[2] + (k + 0.5) * pitch],
          volume: pitch ** 3,
          material,
        });
  return points;
}

const softClay = { kind: 'clay', clay: { strength: 2000 }, density: 1700 };

async function dropScene({ gravity = [0, 0, 0], level = 5, speed = -4, shared = false } = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / (60 * 2 ** level) });
  physics.gravity = gravity;
  const ball = physics.addBody(null, {
    position: [0.5, 0.75, 0.5],
    linearVelocity: [0.3, speed, 0],
    angularVelocity: [0, 0, 2],
    colliders: { shape: 'sphere', radius: 0.2, mass: 40 },
  });
  const clay = await GranularMpmSolver.load({ bodies: true });
  const world = new PhysicsWorld({ rate, gravity, memory: worldMemory(shared) });
  world.add(new RigidSolver(), { physics });
  world.add(clay, {
    points: lattice([0, 0, 0], [1, 0.4, 1], 0.05),
    materials: [softClay],
    spacing: 0.1,
    rate: level,
    contacts: [{ shape: 'sphere', radius: 0.2, body: ball.row, friction: 0.2 }],
  });
  world.couple([clay.id, 'rigid'], 'staggered');
  return { world, clay, ball, physics };
}

function soilMomentum(clay, count) {
  const p = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const s = clay.sample(i);
    for (let k = 0; k < 3; k++) p[k] += s.mass * s.velocity[k];
  }
  return p;
}

test('a sphere driven into clay and the clay exchange equal and opposite momentum', async () => {
  const { world, clay, ball } = await dropScene();
  const count = 20 * 8 * 20;
  const start = soilMomentum(clay, count).map((v, k) => v + 40 * ball.linearVelocity[k]);
  let worst = 0;
  let taken = 0;
  for (let frame = 1; frame <= 9; frame++) {
    world.advance(frame);
    const now = soilMomentum(clay, count).map((v, k) => v + 40 * ball.linearVelocity[k]);
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(now[k] - start[k]));
    taken = Math.max(taken, Math.abs(clay.contactImpulse(0).total.linear[1]));
  }
  // The body slowed, so the clay took real momentum from it, and the sum stayed where it was.
  assert.ok(ball.linearVelocity[1] > -3.5, `ball still at ${ball.linearVelocity[1]} m/s`);
  assert.ok(taken > 20, `contact impulse ${taken} N s`);
  console.log(`momentum drift ${worst.toExponential(3)} N s against ${taken.toFixed(2)} N s exchanged`);
  assert.ok(worst <= 1e-4 * taken, `momentum drift ${worst} N s`);
});

test('the same clay impact replays to the same hash, from a snapshot and on both memories', async () => {
  const a = await dropScene({ gravity: [0, -9.81, 0] });
  a.world.advance(3);
  const snapshot = a.world.takeSnapshot();
  a.world.advance(8);
  const hash = a.world.hash();
  const b = await dropScene({ gravity: [0, -9.81, 0], shared: true });
  b.world.advance(8);
  assert.equal(b.world.hash(), hash);
  a.world.restoreSnapshot(snapshot.bytes);
  a.world.advance(8);
  assert.equal(a.world.hash(), hash);
});

test('a smooth strip footing on weightless Tresca clay bears Nc = 2 + pi times su', async () => {
  // Plane strain between frictionless walls, a 1 m footing over 10 grid cells, pushed 0.08 m (0.08 B) at 0.05 m/s
  // into clay with E = 100 su; the mean pressure over the last 0.6 s is the bearing capacity. The layer is one footing
  // width deep on a rough base: 2 + pi holds for a rough base at H/B >= 1/sqrt 2 (Mandel and Salencon 1972), as the
  // Prandtl mechanism reaches only B/sqrt 2 down. A smooth base this shallow is not a half-space: three rigid blocks
  // sliding on it bound Nc by 4.87 inside these walls (KB-EARTH01-FOOTING), so it cannot test 2 + pi.
  const su = 10000;
  const level = 5;
  const h = 0.1;
  const width = 1;
  const length = 0.3;
  const clay = await GranularMpmSolver.load();
  const world = new PhysicsWorld({ rate, gravity: [0, 0, 0], memory: worldMemory(false) });
  const wall = (offset, halfExtents) => ({ shape: 'box', offset, halfExtents });
  world.add(clay, {
    points: lattice([-1.6, -1, 0], [1.6, 0, length], h / 2),
    materials: [{ kind: 'clay', clay: { strength: su }, young: 100 * su, density: 1700 }],
    spacing: h,
    rate: level,
    floor: -1,
    groundFriction: 100,
    contacts: [
      {
        shape: 'box',
        offset: [0, 0.5, length / 2],
        halfExtents: [width / 2, 0.5, length + 1],
        velocity: [0, -0.05, 0],
      },
      wall([0, -0.6, -0.5], [3, 3, 0.5]),
      wall([0, -0.6, length + 0.5], [3, 3, 0.5]),
      wall([-2.1, -0.6, 0.5], [0.5, 3, 3]),
      wall([2.1, -0.6, 0.5], [0.5, 3, 3]),
    ],
  });
  world.advance(60);
  const before = clay.contactImpulse(0).total.linear[1];
  world.advance(96);
  const impulse = clay.contactImpulse(0).total.linear[1] - before;
  const nc = impulse / (36 / 60) / (width * length) / su;
  console.log(`Nc measured ${nc.toFixed(3)} against 2 + pi = ${(2 + Math.PI).toFixed(3)}`);
  assert.ok(Math.abs(nc - (2 + Math.PI)) <= 0.1 * (2 + Math.PI), `Nc ${nc}`);
});

test('the strip footing on stiffer clay converges to Nc = 2 + pi as the grid refines', async () => {
  // KB-EARTH01-FOOTING: a grid node on the footing's edge line was held whole, though half its material is the clay
  // beside the footing, which heaves up past the face. That pinned the heave: at B/10, where the edge falls on a node
  // line, E = 300 su read 5.39 (+4.9%), and the excess grew with the clay's stiffness; at B/15, where the edge falls
  // between node lines, 5.11. A node is now held by the share of its cell over the face. The window is just past
  // collapse (0.025 to 0.045 m of push, w/B < 0.05), where the clay is plastic under the whole footing but the heave
  // has not yet raised the bearing (the depth factor of an embedded footing, Salgado et al. 2004).
  const su = 10000;
  const width = 1;
  const length = 0.3;
  const exact = 2 + Math.PI;
  const bearing = async (h, level) => {
    const clay = await GranularMpmSolver.load({ threads: 4 });
    const world = new PhysicsWorld({ rate, gravity: [0, 0, 0], memory: worldMemory(true) });
    const wall = (offset, halfExtents) => ({ shape: 'box', offset, halfExtents });
    world.add(clay, {
      points: lattice([-1.6, -1, 0], [1.6, 0, length], h / 2),
      materials: [{ kind: 'clay', clay: { strength: su }, young: 300 * su, density: 1700 }],
      spacing: h,
      rate: level,
      floor: -1,
      groundFriction: 100,
      contacts: [
        {
          shape: 'box',
          offset: [0, 0.5, length / 2],
          halfExtents: [width / 2, 0.5, length + 1],
          velocity: [0, -0.05, 0],
        },
        wall([0, -0.6, -0.5], [3, 3, 0.5]),
        wall([0, -0.6, length + 0.5], [3, 3, 0.5]),
        wall([-2.1, -0.6, 0.5], [0.5, 3, 3]),
        wall([2.1, -0.6, 0.5], [0.5, 3, 3]),
      ],
    });
    world.advance(30);
    const before = clay.contactImpulse(0).total.linear[1];
    world.advance(54);
    const impulse = clay.contactImpulse(0).total.linear[1] - before;
    clay.dispose();
    return impulse / (24 / 60) / (width * length) / su;
  };
  const coarse = await bearing(0.1, 6);
  const fine = await bearing(1 / 15, 7);
  console.log(`Nc at B/10 ${coarse.toFixed(3)}, at B/15 ${fine.toFixed(3)}, against 2 + pi = ${exact.toFixed(3)}`);
  assert.ok(Math.abs(coarse - exact) <= 0.03 * exact, `Nc at B/10 ${coarse}`);
  assert.ok(Math.abs(fine - exact) <= 0.03 * exact, `Nc at B/15 ${fine}`);
  assert.ok(Math.abs(fine - exact) < Math.abs(coarse - exact), `Nc ${coarse} at B/10, ${fine} at B/15`);
});
