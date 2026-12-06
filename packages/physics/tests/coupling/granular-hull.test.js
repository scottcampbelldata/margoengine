// EARTH-01 hull contact and threads: a convex hull collider (a hull's face planes under the box contact's face-node
// rule) gives the box collider's bits for a box's corners, exchanges equal and opposite momentum with a body shaped as
// a ship's bow and replays to the same hash; a threaded solver gives the one-thread hash.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { GranularMpmSolver, convexSlices, hullPlanes } from '../../dist/granular-mpm.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';

await Physics.load();

const rate = { num: 60, den: 1 };

function lattice(min, max, pitch) {
  const points = [];
  const n = min.map((lo, i) => Math.round((max[i] - lo) / pitch));
  for (let k = 0; k < n[2]; k++)
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++)
        points.push({
          position: [min[0] + (i + 0.5) * pitch, min[1] + (j + 0.5) * pitch, min[2] + (k + 0.5) * pitch],
          volume: pitch ** 3,
        });
  return points;
}

const half = [0.31, 0.12, 0.17];
const corners = [];
for (const x of [-1, 1])
  for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push(x * half[0], y * half[1], z * half[2]);
// A bow: a flat-bottomed hull 0.8 m long whose sides close to a raked stem, in the body frame (x forward).
const bow = [
  [-0.4, -0.1, -0.15],
  [-0.4, -0.1, 0.15],
  [-0.4, 0.12, -0.17],
  [-0.4, 0.12, 0.17],
  [0.2, -0.1, -0.15],
  [0.2, -0.1, 0.15],
  [0.25, 0.12, -0.17],
  [0.25, 0.12, 0.17],
  [0.33, -0.08, 0],
  [0.42, 0.12, 0],
].flat();

async function scene({ contact, shared = false, threads = 1, level = 5, gravity = [0, -9.81, 0] } = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / (60 * 2 ** level) });
  physics.gravity = gravity;
  const angle = 0.23;
  const body = physics.addBody(null, {
    position: [0.513, 0.55, 0.487],
    rotation: [0.05, Math.sin(angle / 2), 0.11, Math.cos(angle / 2)].map((v, _, q) => v / Math.hypot(...q)),
    linearVelocity: [0.4, -3, 0.1],
    angularVelocity: [0.5, 0.2, 1.5],
    colliders: { shape: 'box', halfExtents: half, mass: 30 },
  });
  const clay = await GranularMpmSolver.load({ bodies: true, threads });
  const world = new PhysicsWorld({ rate, gravity, memory: worldMemory(shared) });
  world.add(new RigidSolver(), { physics });
  world.add(clay, {
    points: lattice([0, 0, 0], [1, 0.4, 1], 0.05),
    materials: [{ kind: 'clay', clay: { strength: 2000 }, density: 1700 }],
    spacing: 0.1,
    rate: level,
    contacts: [{ ...contact, body: body.row, offset: [0.013, -0.007, 0.021], friction: 0.2 }],
  });
  world.couple([clay.id, 'rigid'], 'staggered');
  return { world, clay, body };
}

function soilMomentum(clay, count) {
  const p = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const s = clay.sample(i);
    for (let k = 0; k < 3; k++) p[k] += s.mass * s.velocity[k];
  }
  return p;
}

test('the hull planes of a box are its six faces, sorted by axis', () => {
  const { planes, centre, radius } = hullPlanes(corners);
  assert.deepEqual(centre, [0, 0, 0]);
  assert.ok(Math.abs(radius - Math.hypot(...half)) < 1e-15, `radius ${radius}`);
  assert.deepEqual(planes, [
    1,
    0,
    0,
    half[0],
    -1,
    0,
    0,
    half[0],
    0,
    1,
    0,
    half[1],
    0,
    -1,
    0,
    half[1],
    0,
    0,
    1,
    half[2],
    0,
    0,
    -1,
    half[2],
  ]);
});

test("a convex hull of a box's corners lands a body exactly as the box collider does", async () => {
  const box = await scene({ contact: { shape: 'box', halfExtents: half } });
  const hull = await scene({ contact: { shape: 'hull', points: corners } });
  for (const frame of [4, 9]) {
    box.world.advance(frame);
    hull.world.advance(frame);
    assert.deepEqual(hull.clay.contactImpulse(0), box.clay.contactImpulse(0));
    assert.deepEqual(hull.body.position, box.body.position);
    assert.equal(hull.world.hash(), box.world.hash());
  }
  assert.ok(Math.abs(box.clay.contactImpulse(0).total.linear[1]) > 5, 'the box reached the clay');
});

test('a bow-shaped hull and the clay exchange equal and opposite momentum, and replay to the same hash', async () => {
  const { world, clay, body } = await scene({ contact: { shape: 'hull', points: bow }, gravity: [0, 0, 0] });
  const count = 20 * 8 * 20;
  const total = () => soilMomentum(clay, count).map((v, k) => v + 30 * body.linearVelocity[k]);
  const start = total();
  let worst = 0;
  for (let frame = 1; frame <= 9; frame++) {
    world.advance(frame);
    const now = total();
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(now[k] - start[k]));
  }
  const taken = Math.abs(clay.contactImpulse(0).total.linear[1]);
  console.log(`bow hull: momentum drift ${worst.toExponential(3)} N s against ${taken.toFixed(2)} N s exchanged`);
  assert.ok(taken > 20, `contact impulse ${taken} N s`);
  assert.ok(worst <= 1e-4 * taken, `momentum drift ${worst} N s`);
  const snapshot = world.takeSnapshot();
  world.advance(14);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(14);
  assert.equal(world.hash(), hash);
});

test('four threads step the clay to the one-thread hash', async () => {
  const one = await scene({ contact: { shape: 'hull', points: bow }, shared: true });
  const four = await scene({ contact: { shape: 'hull', points: bow }, shared: true, threads: 4 });
  assert.equal(four.clay.threads, 4);
  for (const frame of [1, 6, 12]) {
    one.world.advance(frame);
    four.world.advance(frame);
    assert.equal(four.world.hash(), one.world.hash(), `frame ${frame}`);
  }
  four.clay.dispose();
  await assert.rejects(GranularMpmSolver.load({ threads: 0 }), /whole number of granular threads/);
});

test('slices of a box mesh are hulls that meet on the cut', () => {
  // A 2 x 1 x 1 box as 8 corners and 12 triangles, cut in two along x.
  const positions = [];
  for (const x of [-1, 1]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) positions.push(x, y, z);
  const quads = [
    [0, 1, 3, 2],
    [4, 6, 7, 5],
    [0, 4, 5, 1],
    [2, 3, 7, 6],
    [0, 2, 6, 4],
    [1, 5, 7, 3],
  ];
  const indices = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
  const slices = convexSlices(positions, indices, 2, 0);
  assert.equal(slices.length, 2);
  const [left, right] = slices.map((points) => hullPlanes(points));
  assert.deepEqual(left.centre, [-0.5, 0, 0]);
  assert.deepEqual(right.centre, [0.5, 0, 0]);
  // Each half is a 1 x 1 x 1 box: faces at half a metre from its centre.
  for (const { planes } of [left, right]) for (let f = 0; f < 6; f++) assert.equal(planes[4 * f + 3], 0.5);
});

test('isolated points grow the sparse page until all their nodes fit', async () => {
  const clay = await GranularMpmSolver.load();
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0], memory: worldMemory(false) });
  // Twenty points far apart touch 27 nodes each: 540 nodes, past half of the 64-slot starting page.
  const points = Array.from({ length: 20 }, (_, i) => ({ position: [i * 1.3 + 0.0237, 2.0137, 0.0371], volume: 1e-4 }));
  world.add(clay, { points, materials: [{ kind: 'clay', clay: { strength: 2000 } }], spacing: 0.1 });
  world.advance(2);
  assert.equal(clay.activeNodes, 20 * 27);
  assert.ok(clay.sample(7).velocity[1] < 0, 'the points fall');
});
