// The hull girder's loads in balance (KB-PHYS-GIRDERBALANCE1). A HullSolver moves a hull under the water's whole load:
// its pressure, and the radiation and added mass of the water it carries. A girder whose load function gives the weight
// with the hull's real inertia and the water's pressure (`addSea`, Froude-Krylov) leaves the radiation and added mass
// out, so its loads do not sum to zero: the sum stood at the far end of the girder and every section between carried a
// spurious part of it. The Fitzgerald theory runs broke the girder 8 s after it started checking, in all three load
// cases alike, on that part. Here a uniform box barge heaves and pitches freely in calm water from a pose off its
// equilibrium: weight, buoyancy and added mass are all even along it, so by strip theory no section carries a bending
// moment beyond the small one of its pitch, and the far end closes.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addReaction,
  addSea,
  addWeight,
  hullGirderCapacity,
  HullGirderSolver,
  HULL_STEEL_A,
  hullStrips,
  StationLoads,
  stationAddedMass,
  stationEdges,
  totalLoad,
} from '../../dist/hull-girder.js';
import { Physics } from '../../dist/index.js';
import { HullSolver } from '../../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';

const G = 9.81,
  RHO = 1000,
  L = 100,
  B = 10,
  D = 8,
  T = 4,
  MASS = RHO * L * B * T,
  EDGES = stationEdges(-L / 2 - 1, L / 2 + 1, 102),
  MID = 51,
  LAST = EDGES.length - 1;

/** A box from `lo` to `hi`, its faces gridded `n` along x and `m` across, wound outward. */
function box(lo, hi, n, m = 4) {
  const vertices = [],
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
      nu = u === 0 ? n : m,
      nv = v === 0 ? n : m,
      first = vertices.length / 3;
    for (let i = 0; i <= nu; i++)
      for (let j = 0; j <= nv; j++) {
        const p = [0, 0, 0];
        p[axis] = sign > 0 ? hi[axis] : lo[axis];
        p[u] = lo[u] + ((hi[u] - lo[u]) * i) / nu;
        p[v] = lo[v] + ((hi[v] - lo[v]) * j) / nv;
        vertices.push(...p);
      }
    const at = (i, j) => first + i * (nv + 1) + j;
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++)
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

function unrotate(q, v) {
  const [x, y, z, w] = [-q[0], -q[1], -q[2], q[3]],
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

// The body frame's origin at the keel amidships, as a ship's; the centre of mass at mid-depth.
const MESH = box([-L / 2, 0, -B / 2], [L / 2, D, B / 2], 50);
const STRIPS = hullStrips(MESH, EDGES);
const panel = (name, start, end) => ({ name, start, end, thickness: 0.02, source: { kind: 'stated', note: 'test' } });
const CAPACITY = hullGirderCapacity(
  {
    young: HULL_STEEL_A.young,
    poisson: HULL_STEEL_A.poisson,
    yield: HULL_STEEL_A.yield,
    frameSpacing: 0.9,
    panels: [
      panel('bottom', [B / 2, 0], [-B / 2, 0]),
      panel('starboard side', [-B / 2, 0], [-B / 2, D]),
      panel('deck', [-B / 2, D], [B / 2, D]),
      panel('port side', [B / 2, D], [B / 2, 0]),
    ],
  },
  { count: 8 },
);
const WEIGHT = [{ mass: MASS, from: -L / 2, to: L / 2, y: D / 2 }];

await Physics.load({ threads: false });

/** The barge let go 0.6 m high and 0.5 degrees bow up in calm water, its girder balanced as `balance` says. */
function barge(balance, seconds = 6) {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -G, 0], memory: worldMemory(false) });
  const physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / 60, substeps: 8, gravity: [0, -G, 0] });
  const half = (0.5 * Math.PI) / 360;
  const body = physics.addBody(null, {
    position: [0, -T + 0.6, 0],
    rotation: [0, 0, Math.sin(half), Math.cos(half)],
    colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], offset: [0, D / 2, 0], mass: MASS, sensor: true },
  });
  body.setMassProperties({
    mass: MASS,
    centerOfMass: [0, D / 2, 0],
    inertia: [(MASS * (B * B + D * D)) / 12, (MASS * (L * L + B * B)) / 12, (MASS * (L * L + D * D)) / 12],
  });
  const calm = { density: RHO, elevation: () => 0 };
  let prev,
    motion = { acceleration: [0, 0, 0], angularVelocity: [0, 0, 0], angularAcceleration: [0, 0, 0] };
  const girder = new HullGirderSolver();
  world
    .add(new RigidSolver(), { physics, capacity: physics.kernel.capacity })
    .add(new HullSolver(), { hulls: [{ row: body.row, mesh: MESH }], sea: calm, gravity: [0, -G, 0] })
    .add(girder, {
      edges: EDGES,
      capacities: [CAPACITY],
      // No edge checked: the barge must not break, so every step's loads are the whole hull's.
      sections: new Int32Array(EDGES.length).fill(-1),
      balance,
      loads: ({ loads, time }) => {
        const pose = { position: body.position, rotation: body.rotation };
        addWeight(loads, WEIGHT, { gravity: unrotate(body.rotation, [0, -G, 0]), motion });
        addSea(loads, STRIPS, pose, calm, time);
      },
    });
  world.couple(['hull', 'rigid'], 'staggered');
  let worst = { closure: 0, mid: 0, reaction: 0, heave: 0, draft: 0 };
  for (let tick = 1; tick <= seconds * 60; tick++) {
    world.advance(tick);
    // The hull's motion for the girder's d'Alembert loads, from its last two states, as a film run takes it. The centre of
    // mass is above the origin: its acceleration differs from the origin's by alpha x r and omega x (omega x r), small here.
    const v = body.linearVelocity,
      w = body.angularVelocity,
      q = body.rotation;
    if (prev)
      motion = {
        acceleration: unrotate(
          q,
          v.map((c, i) => (c - prev.v[i]) * 60),
        ),
        angularVelocity: unrotate(q, w),
        angularAcceleration: unrotate(
          q,
          w.map((c, i) => (c - prev.w[i]) * 60),
        ),
      };
    prev = { v: [...v], w: [...w] };
    if (tick < 3) continue;
    const end = girder.read(LAST),
      mid = girder.read(MID);
    worst = {
      closure: Math.max(worst.closure, Math.abs(end.vertical), Math.abs(end.shearVertical) * L),
      mid: Math.max(worst.mid, Math.abs(mid.vertical)),
      reaction: Math.max(worst.reaction, Math.abs(girder.reaction().force[1])),
      heave: Math.max(worst.heave, Math.abs(motion.acceleration[1]) * MASS),
      draft: Math.max(worst.draft, -body.position[1]),
    };
  }
  physics.dispose();
  return worst;
}

test('a heaving barge leaves the added mass out of its girder loads: unbalanced, the far end carries it', () => {
  const raw = barge('none');
  // The water's added mass: about as heavy as the barge in heave. Its load, A a, is the same order as M a.
  assert.ok(raw.heave > 1e6, `the barge heaves (M a ${raw.heave} N)`);
  assert.ok(raw.closure > 0.3 * raw.heave * L, `unbalanced, the far end carries ${raw.closure} N m`);
  assert.ok(raw.mid > 0.05 * raw.heave * L, `and mid-span a spurious ${raw.mid} N m`);
});

for (const [name, balance] of [
  ['its stations’ added mass', stationAddedMass(STRIPS, EDGES, T, RHO)],
  ['the default, its mass', undefined],
]) {
  test(`balanced by ${name}, the girder closes at its far end and the even barge carries no spurious moment`, () => {
    const raw = barge('none'),
      balanced = barge(balance);
    // The reaction the balance added is the added mass's load, which the unbalanced girder carried to its far end.
    assert.ok(balanced.reaction > 0.3 * raw.heave, `reaction ${balanced.reaction} N`);
    assert.ok(balanced.closure <= 1e-9 * raw.heave * L, `far end ${balanced.closure} N m`);
    // What mid-span still carries is real: the water's push on the two end faces, rho g B d^2 / 2 at d / 3 above the
    // keel the moments are taken about (no edge is checked, so about y = 0), rho g B d^3 / 6 at the deepest draft d.
    const ends = (RHO * G * B * balanced.draft ** 3) / 6;
    assert.ok(balanced.mid <= 1.05 * ends, `mid-span ${balanced.mid} N m against the end faces' ${ends}`);
    assert.ok(raw.mid > 10 * ends, `unbalanced, mid-span carried ${raw.mid} N m`);
  });
}

test('addReaction puts any load set in balance, sharing the reaction by the weights, linear along x', () => {
  const loads = new StationLoads(EDGES),
    weights = stationAddedMass(STRIPS, EDGES, T, RHO);
  // An uneven load: a lift over the forward half, a side push aft and a twist.
  addWeight(loads, [{ mass: 3e5, from: 0, to: L / 2, y: 2 }], { gravity: [0.4, 9, -0.7] });
  loads.addAt(loads.bucket(-30), [-30, 5, 0], [1e3, -2e4, 5e4]);
  loads.addMoment(loads.bucket(10), [7e5, -2e5, 3e5]);
  const before = totalLoad(loads),
    given = Float64Array.from(loads.force),
    added = addReaction(loads, weights, 3.1),
    after = totalLoad(loads);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(after.force[i]) <= 1e-9 * 3e6, `force ${i}: ${after.force[i]}`);
    assert.ok(Math.abs(after.torque[i]) <= 1e-9 * 3e6 * L, `torque ${i}: ${after.torque[i]}`);
    assert.equal(added.force[i], -before.force[i]);
  }
  // Each station's vertical share over its added mass is linear along x: no second difference.
  const share = (b) => (loads.force[3 * b + 1] - given[3 * b + 1]) / weights.vertical[b];
  for (let b = 5; b < 45; b++) {
    const curve = share(b + 1) - 2 * share(b) + share(b - 1);
    assert.ok(Math.abs(curve) <= 1e-9 * Math.abs(share(b)) + 1e-12, `station ${b}: ${curve}`);
  }
  assert.throws(() => addReaction(new StationLoads([0, 1, 2]), weights), /stationAddedMass/);
});
