// A hull restored into new solvers runs on as the world it was taken from (KB-PHYS-HULLBASIS1). HullSolver makes a hull's
// still-water tables (its radiation memory, roll and drift) at its first step from the body's mass, inertia, rotation and
// centre of mass in its own frame, the last read back from the pose in f32. A world restored into new solvers made them
// again at the step after the restore, from a pose whose rounding differs, so the two runs parted: the Fitzgerald theory
// runs resumed from a snapshot hashed apart from a straight run within one step. The first step's inputs are now kept
// in the `basis` state region, and the tables are made from them wherever the run goes on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { HullSolver, SEA_WATER } from '../../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load({ threads: false });

const [L, D, B, T] = [12, 3, 4, 1.2];

/** A box hull of `size`, each face a grid of n by n cells, wound outward. */
function boxMesh([sx, sy, sz], n = 6) {
  const h = [sx / 2, sy / 2, sz / 2],
    vertices = [],
    indices = [];
  for (const [axis, sign] of [
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [2, 1],
    [2, -1],
  ]) {
    const [u, v] = [0, 1, 2].filter((a) => a !== axis),
      first = vertices.length / 3;
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        const p = [0, 0, 0];
        p[axis] = sign * h[axis];
        p[u] = -h[u] + (2 * h[u] * i) / n;
        p[v] = -h[v] + (2 * h[v] * j) / n;
        vertices.push(...p);
      }
    const at = (i, j) => first + i * (n + 1) + j;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          const p = t.map((k) => vertices.slice(3 * k, 3 * k + 3)),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          indices.push(...(nrm[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

const MESH = boxMesh([L, D, B]);
const G = 9.81;
/** Two crossing regular waves (linear, deep water): enough to heave, pitch and roll the box. */
const WAVES = [
  { a: 0.4, k: (2 * Math.PI) / 30, dir: [0.8, 0.6] },
  { a: 0.25, k: (2 * Math.PI) / 18, dir: [-0.28, 0.96] },
].map((w) => ({ ...w, w: Math.sqrt(G * w.k) }));
const phase = (w, x, z, t) => w.k * (w.dir[0] * x + w.dir[1] * z) - w.w * t;
const SEA = {
  density: SEA_WATER,
  elevation: (x, z, t) => WAVES.reduce((s, w) => s + w.a * Math.cos(phase(w, x, z, t)), 0),
  pressure: (x, y, z, t) =>
    -SEA_WATER * G * y +
    WAVES.reduce((s, w) => s + SEA_WATER * G * w.a * Math.cos(phase(w, x, z, t)) * Math.exp(w.k * Math.min(y, 0)), 0),
};

/** A box underway far from the origin, turned and heeled, its centre of mass off its middle, on crossing waves. */
function build(shift = 0, yaw = 0.6) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -9.81, 0] }),
    mass = SEA_WATER * L * B * T,
    heel = 0.05,
    q = [
      Math.sin(heel / 2) * Math.cos(yaw / 2),
      Math.cos(heel / 2) * Math.sin(yaw / 2),
      -Math.sin(heel / 2) * Math.sin(yaw / 2),
      Math.cos(heel / 2) * Math.cos(yaw / 2),
    ],
    body = physics.addBody(null, {
      position: [1733.3 + shift, D / 2 - T, -911.7 - shift],
      rotation: q,
      linearVelocity: [3.1, 0, -1.7],
      angularVelocity: [0.03, 0.01, -0.02],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass, sensor: true },
    });
  body.setMassProperties({
    mass,
    centerOfMass: [0.37, -0.21, 0.13],
    inertia: [(mass * (B * B + D * D)) / 12, (mass * (L * L + B * B)) / 12, (mass * (L * L + D * D)) / 12],
  });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(new RigidSolver(), { physics })
    .add(new HullSolver(), { hulls: [{ row: body.row, mesh: MESH, course: {} }], sea: SEA })
    .couple(['hull', 'rigid'], 'staggered');
  return { world, physics };
}

test('a hull restored into new solvers runs on bit for bit as the world it was taken from', () => {
  const straight = build();
  for (let tick = 1; tick <= 30; tick++) straight.world.advance(tick);
  const snapshot = straight.world.takeSnapshot();
  const hashes = [];
  for (let tick = 31; tick <= 90; tick++) {
    straight.world.advance(tick);
    hashes.push(straight.world.hash());
  }
  straight.physics.dispose();

  const resumed = build();
  resumed.world.restoreSnapshot(snapshot.bytes);
  assert.equal(resumed.world.hash(), snapshot.hash);
  for (let tick = 31; tick <= 90; tick++) {
    resumed.world.advance(tick);
    assert.equal(resumed.world.hash(), hashes[tick - 31], `tick ${tick}`);
  }
  resumed.physics.dispose();
});

test('restored into solvers that made their tables from another pose, a snapshot runs on as the world it was taken from', () => {
  const straight = build();
  for (let tick = 1; tick <= 30; tick++) straight.world.advance(tick);
  const snapshot = straight.world.takeSnapshot();
  const hashes = [];
  for (let tick = 31; tick <= 60; tick++) {
    straight.world.advance(tick);
    hashes.push(straight.world.hash());
  }
  straight.physics.dispose();

  // Another hull, 41.3 m away and turned another way, has stepped and made its tables from its own pose; the restore must not keep them.
  const other = build(41.3, 1.4);
  for (let tick = 1; tick <= 10; tick++) other.world.advance(tick);
  other.world.restoreSnapshot(snapshot.bytes);
  for (let tick = 31; tick <= 60; tick++) {
    other.world.advance(tick);
    assert.equal(other.world.hash(), hashes[tick - 31], `tick ${tick}`);
  }
  other.physics.dispose();
});
