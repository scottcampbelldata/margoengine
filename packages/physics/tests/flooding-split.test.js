// SEA-10 hull split (Fitzgerald film lane, G1): one flooding hull breaks into two bodies, each taking its share of the
// water, the air, the cargo and the motion. The ledgers balance across the split, the pieces start as the whole's rigid
// parts did, the pieces' own flooding starts from what they took, and the scripted break replays to the same hash.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { Flooding, HullSolver, SEA_WATER, splitHull } from '../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';

await Physics.load();

/** A box of `size` about `offset`, each face a grid of n by n cells, wound outward. */
function boxMesh([sx, sy, sz], [ox, oy, oz] = [0, 0, 0], n = 4) {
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
        vertices.push(p[0] + ox, p[1] + oy, p[2] + oz);
      }
    const at = (i, j) => first + i * (n + 1) + j;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          const p = t.map((k) => [vertices[3 * k] - ox, vertices[3 * k + 1] - oy, vertices[3 * k + 2] - oz]),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          indices.push(...(nrm[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

const sea = { density: SEA_WATER, elevation: () => 0 },
  mass = SEA_WATER * 20 * 8 * 2,
  // The barge's spaces: a wing tank in each half, holed low in its side and vented at its top, and a sealed hold of
  // taconite in the bow half.
  compartments = [
    { mesh: boxMesh([8, 4, 1.5], [-5, 0, 3.25]) },
    { mesh: boxMesh([8, 4, 1.5], [5, 0, 3.25]) },
    {
      mesh: boxMesh([8, 3, 5], [5, 0, -1]),
      permeability: 0.4,
      cargo: { material: 'ironOre', mass: 0.1 * mass, diameter: 0.012 },
    },
  ],
  breach = (from, x) => [
    { from, to: 'outside', centre: [x, -1.5, 4], normal: [0, 0, 1], width: 2, height: 0.5 },
    { from, to: 'outside', centre: [x, 2, 3.25], normal: [0, 1, 0], width: 0.3, height: 0.3 },
  ],
  whole = { mesh: boxMesh([20, 4, 8]), compartments, openings: [...breach(0, -5), ...breach(1, 5)] },
  // Each half: its closed mesh, its share of the mass (uniform with the box collider), its centre, its inertia.
  half = (x, kept, openings) => ({
    mesh: boxMesh([10, 4, 8], [x, 0, 0]),
    mass: mass / 2,
    centerOfMass: [x, 0, 0],
    principalInertia: [((mass / 2) * (16 + 64)) / 12, ((mass / 2) * (100 + 64)) / 12, ((mass / 2) * (100 + 16)) / 12],
    compartments: kept,
    openings,
  });

/** Breaks the flooding barge: the split, its new bodies and the pieces' HullSolver. */
function breakApart({ physics, body, world }, hullSolver) {
  const contents = hullSolver.floodedCompartments(body.row),
    split = splitHull({ row: body.row, ...whole }, body, contents, [
      half(-5, [0], breach(0, -5)),
      half(
        5,
        [1, 2],
        [...breach(0, 5), { from: 1, to: 'outside', centre: [1, -0.5, -1], normal: [-1, 0, 0], width: 3, height: 2 }],
      ),
    ]);
  world.remove('hull');
  physics.removeBody(body);
  const bodies = split.pieces.map((p) => {
    const made = physics.addBody(null, {
      position: p.position,
      rotation: p.rotation,
      colliders: { shape: 'box', halfExtents: [5, 2, 4], offset: p.centerOfMass, mass: p.mass },
    });
    made.setMassProperties({
      mass: p.mass,
      centerOfMass: p.centerOfMass,
      inertia: p.principalInertia,
      inertiaFrame: p.inertiaFrame,
    });
    made.setLinearVelocity(p.linearVelocity);
    made.setAngularVelocity(p.angularVelocity);
    return made;
  });
  const pieces = new HullSolver();
  world
    .add(pieces, { hulls: split.pieces.map((p, i) => ({ row: bodies[i].row, ...p.hull })), sea, greenWater: false })
    .couple(['hull', 'rigid'], 'staggered');
  return { split, bodies, pieces, contents };
}

function run(seconds = 20, after = 10) {
  const hull = new HullSolver(),
    physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    body = physics.addBody(null, { colliders: { shape: 'box', halfExtents: [10, 2, 4], mass } }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, { hulls: [{ row: body.row, ...whole }], sea, greenWater: false })
      .couple(['hull', 'rigid'], 'staggered');
  let frame = 0;
  while (frame < seconds * 60) world.advance(++frame);
  const before = { velocity: [...body.linearVelocity], spin: [...body.angularVelocity], rotation: [...body.rotation] },
    broken = breakApart({ physics, body, world }, hull);
  const start = broken.bodies.map((b) => ({ velocity: [...b.linearVelocity], spin: [...b.angularVelocity] }));
  while (frame < (seconds + after) * 60) world.advance(++frame);
  return { world, before, start, ...broken };
}

const close = (a, b, bound, what) =>
  assert.ok(
    Math.hypot(...a.map((x, k) => x - b[k])) <= bound * Math.max(Math.hypot(...b), 1e-30),
    `${what}: ${a} against ${b}`,
  );

test('SEA-10 split: the pieces take the water, air, cargo and motion the hull had, and the ledgers balance', () => {
  const { split, contents, before, start, bodies, pieces, world } = run();
  const { ledger } = split;
  assert.ok(contents[0].waterVolume > 1 && contents[1].waterVolume > 1, 'both wing tanks have flooded');
  assert.ok(Math.hypot(...before.spin) > 1e-4 || Math.abs(before.rotation[0]) > 1e-3, 'the barge heels as it floods');
  // The flooding's inventories move exactly; the mass and the momenta to the rigid kernel's float32 mass (6e-8).
  for (const key of ['water', 'air', 'cargo']) assert.equal(ledger[key][1], ledger[key][0], `${key} balances`);
  assert.equal(ledger.cargo[1], 0.1 * mass, 'the sealed hold keeps its cargo');
  assert.ok(Math.abs(ledger.mass[1] - ledger.mass[0]) <= 1e-7 * mass, `mass ${ledger.mass}`);
  close(ledger.momentum[1], ledger.momentum[0], 1e-7, 'momentum');
  close(ledger.angularMomentum[1], ledger.angularMomentum[0], 1e-7, 'angular momentum');
  // Each piece moves as the whole's rigid part did: its centre at v + w x r, turning at w (to the kernel's float32).
  split.pieces.forEach((p, i) => {
    close(start[i].velocity, p.linearVelocity, 1e-6, `piece ${i}'s velocity`);
    close(start[i].spin, before.spin, 1e-6, `piece ${i}'s spin`);
  });
  // The bow half took the hold and its own tank; each piece's flooding started from what it took.
  assert.deepEqual(
    split.pieces.map((p) => p.hull.compartments.map((c) => c.water)),
    [[contents[0].waterVolume], [contents[1].waterVolume, contents[2].waterVolume]],
  );
  // Ten seconds on, the stern half is open at its torn end and the hold at the bow's: both pieces flood further.
  const stern = pieces.floodedCompartments(bodies[0].row),
    bow = pieces.floodedCompartments(bodies[1].row);
  assert.ok(stern[0].waterVolume >= contents[0].waterVolume - 1e-9, 'the stern tank holds its water');
  assert.ok(bow[1].waterVolume > contents[2].waterVolume, 'the hold floods through the torn end');
  assert.ok(
    bodies.every((b) => [...b.position, ...b.rotation].every(Number.isFinite)),
    'the pieces float on',
  );
  assert.ok(world.hash().length > 0);
});

test('SEA-10 split: the whole break replays to the same hash, and a seek after it equals a continuous run', () => {
  const first = run(5, 2),
    second = run(5, 2);
  assert.equal(second.world.hash(), first.world.hash(), 'the same break, the same state');
  const saved = second.world.takeSnapshot(),
    frame = 7 * 60;
  for (let f = frame + 1; f <= frame + 60; f++) first.world.advance(f);
  for (let f = frame + 1; f <= frame + 60; f++) second.world.advance(f);
  second.world.restoreSnapshot(saved.bytes);
  for (let f = frame + 1; f <= frame + 60; f++) second.world.advance(f);
  assert.equal(second.world.hash(), first.world.hash(), 'a restore after the break re-runs to the same state');
});

test('SEA-10 split: pieces that do not make up the hull are refused with what to fix', () => {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    body = physics.addBody(null, { colliders: { shape: 'box', halfExtents: [10, 2, 4], mass } }),
    contents = compartments.map((c) => ({
      waterVolume: 0,
      airMass: 1.225 * 0.95 * 48,
      cargoMass: c.cargo?.mass ?? 0,
    })),
    hull = { row: body.row, ...whole };
  assert.throws(
    () => splitHull(hull, body, contents, [half(-5, [0], []), { ...half(5, [1, 2], []), mass: mass / 3 }]),
    /weigh/,
  );
  assert.throws(() => splitHull(hull, body, contents, [half(-5, [0], []), half(5, [1], [])]), /goes to no piece/);
  assert.throws(() => splitHull(hull, body, contents, [half(-5, [0, 1], []), half(5, [1, 2], [])]), /give each/);
  assert.throws(
    () => splitHull(hull, body, contents, [half(-5, [0], []), { ...half(5, [1, 2], []), principalInertia: [1, 1, 1] }]),
    /inertias/,
  );
  // A piece's compartment takes its air as given: none of it negative, and no more water than its space.
  const tank = compartments[0],
    state = new Float64Array(3);
  new Flooding([{ ...tank, water: 1, air: 2.5 }], []).initialise(state);
  assert.deepEqual([...state], [1, 2.5, 0]);
  assert.throws(() => new Flooding([{ ...tank, air: -1 }], []), /air/);
  assert.throws(() => new Flooding([{ ...tank, water: 50, air: 0 }], []), /free space/);
});
