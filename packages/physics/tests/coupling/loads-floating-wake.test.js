// floating() bodies and the wake they make (SEA-12 with SEA-04's WakeSolver, parity bar P12 point 4). A floating body
// feeds the WakeSolver the water it displaces through WakeBodySource (`displacing(bodies)`), and a body whose sea holds
// the wake rides it. What is conserved where: the wake gains exactly the body's change of submerged volume (water
// volume; the source carries no momentum of its own, the wake's waves take theirs from gravity acting on the heap).
// The energy the floating body loses is taken by its own radiation memory (the panel method's); the wake is the same
// waves drawn and handed to other bodies, so the feeding body reads a sea without its own wake (KB-LOADS-OWNWAKE1).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { displacing, floating, LoadSolver } from '../../dist/loads.js';
import { bodyWakes, WakeBodySource, WakeSolver } from '../../dist/sea.js';
import { BODIES_FIELD, PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';

await Physics.load();
const RHO = 1000,
  G = 9.81,
  RATE = 60,
  R = 0.15,
  grid = { cells: [96, 96], cellSize: 0.05 },
  area = grid.cellSize ** 2,
  // A cell centre, so the source's disc is symmetric on the grid.
  at = grid.cellSize / 2,
  cap = (y) => {
    const h = Math.max(0, Math.min(2 * R, R - y));
    return (Math.PI * h * h * (3 * R - h)) / 3;
  };

/** A half-density sphere let go 3 cm high; `wake` feeds the WakeSolver, `rider` adds a small float 1 m off on its sea. */
async function scene({ wake: fed = true, rider = false } = {}) {
  const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, memory: worldMemory(false), gravity: [0, -G, 0] }),
    physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
    sphere = physics.addBody(null, {
      position: [at, 0.03, at],
      colliders: { shape: 'sphere', radius: R, density: RHO / 2 },
      linearDamping: 0,
      angularDamping: 0,
    }),
    float = rider
      ? physics.addBody(null, {
          position: [at + 1, 0, at],
          colliders: { shape: 'box', halfExtents: [0.05, 0.02, 0.05], density: RHO / 2 },
          linearDamping: 0,
          angularDamping: 0,
        })
      : undefined,
    source = new WakeBodySource(),
    wake = new WakeSolver('wake', source.sourceField),
    water = {
      medium: 'water',
      get cell() {
        return world.fields.port(BODIES_FIELD.name).cell;
      },
      sample: () => ({ velocity: [0, 0, 0], density: RHO, temperature: 288 }),
    },
    still = { density: RHO, elevation: () => 0, water },
    waked = { density: RHO, elevation: (x, z) => wake.sample(x, z).height, water },
    bodies = await floating(physics, sphere, { sea: still, gravity: G }),
    loads = new LoadSolver(),
    riders = new LoadSolver('riders'),
    order = [];
  world.add(new RigidSolver(), { physics });
  if (fed) {
    world.add(source, { bodies: displacing(bodies), grid }).add(wake, { ...grid, density: RHO, depth: 2, sponge: 0 });
    order.push(source.id, wake.id);
  }
  world.add(loads, { sea: still, bodies });
  order.push(loads.id);
  if (float) {
    world.add(riders, {
      sea: fed ? waked : still,
      bodies: await floating(physics, float, { sea: still, radiation: 'none' }),
    });
    order.push(riders.id);
  }
  world.couple([...order, 'rigid'], 'staggered');
  return { world, physics, sphere, float, wake };
}

test('SEA-12 a floating body feeds the wake exactly the water it displaces, and its own motion is unchanged', async () => {
  const fed = await scene(),
    alone = await scene({ wake: false }),
    start = cap(fed.sphere.position[1]),
    held = [];
  for (let frame = 1; frame <= 90; frame++) {
    fed.world.advance(frame);
    alone.world.advance(frame);
    // The feeding body reads still water: bit for bit the motion it has with no wake.
    assert.deepEqual(fed.sphere.position, alone.sphere.position, `frame ${frame}`);
    if (frame % 15) continue;
    // The wake's volume is the sphere's displaced volume since its first pose. The source reads the pose the rigid
    // port publishes (float32: 1e-7 of the 0.15 m radius over a 0.07 m^2 waterplane, 1e-9 m^3), one step behind the
    // body (staggered): the volume the body gained in its last step is not yet in.
    held.push([frame, fed.wake.heights().reduce((sum, h) => sum + h, 0) * area]);
  }
  // Check against the body's volume one step earlier, replayed.
  const replay = await scene({ wake: false }),
    volumes = new Map();
  for (let frame = 1; frame <= 90; frame++) {
    replay.world.advance(frame);
    volumes.set(frame, cap(replay.sphere.position[1]) - start);
  }
  for (const [frame, volume] of held) {
    const now = volumes.get(frame),
      before = volumes.get(frame - 1);
    assert.ok(
      Math.min(Math.abs(volume - now), Math.abs(volume - before)) <= 2e-9,
      `frame ${frame}: the wake holds ${volume} m^3, the sphere displaced ${before} then ${now} m^3`,
    );
  }
  // The waves leave the body: a metre off the surface has moved.
  assert.ok(Math.abs(fed.wake.sample(at + 1, at).height) > 1e-6, 'the wave has reached 1 m');
  for (const s of [fed, alone, replay]) s.physics[Symbol.dispose]();
});

test("SEA-12 a second floating body rides the first one's wake", async () => {
  const fed = await scene({ rider: true }),
    quiet = await scene({ wake: false, rider: true }),
    rest = quiet.float.position[1];
  let swing = 0,
    still = 0;
  for (let frame = 1; frame <= 240; frame++) {
    fed.world.advance(frame);
    quiet.world.advance(frame);
    if (frame > 60) {
      swing = Math.max(swing, Math.abs(fed.float.linearVelocity[1]));
      still = Math.max(still, Math.abs(quiet.float.linearVelocity[1]));
    }
  }
  // With no wake the float settles and stays; on the wake it heaves with the passing waves, well above its settling.
  assert.ok(
    Number.isFinite(rest) && swing > 1e-3 && swing > 20 * still,
    `heave rate ${swing} m/s on the wake, ${still} without`,
  );
  for (const s of [fed, quiet]) s.physics[Symbol.dispose]();
});

// Two bodies that both make waves and both ride them (KB-LOADS-OWNWAKE1): `bodyWakes` gives each its own wake, and each
// reads the sea with the other's wake and without its own.
const pot = (y) => {
    // The work buoyancy does on a sphere from far above the water down to height y, J: rho g times the integral of the cap.
    const h = Math.max(0, Math.min(2 * R, R - y));
    return (RHO * G * Math.PI * (R * h ** 3 - h ** 4 / 4)) / 3;
  },
  /** Spheres a metre apart at the heights given; `wakes` gives each its own wake and the sea without it. */
  fleet = async (heights, { wakes: fed = true, sponge = 0, radiation = 'fast' } = {}) => {
    const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, memory: worldMemory(false), gravity: [0, -G, 0] }),
      physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
      spheres = heights.map((y, i) =>
        physics.addBody(null, {
          position: [at + i, y, at],
          colliders: { shape: 'sphere', radius: R, density: RHO / 2 },
          linearDamping: 0,
          angularDamping: 0,
        }),
      ),
      water = {
        medium: 'water',
        get cell() {
          return world.fields.port(BODIES_FIELD.name).cell;
        },
        sample: () => ({ velocity: [0, 0, 0], density: RHO, temperature: 288 }),
      },
      sea = { density: RHO, elevation: () => 0, water },
      bodies = await floating(physics, spheres, { sea, gravity: G, radiation }),
      loads = new LoadSolver();
    world.add(new RigidSolver(), { physics });
    const made = fed
      ? bodyWakes(world, displacing(bodies), { sea, wake: { ...grid, density: RHO, depth: 2, sponge } })
      : undefined;
    world.add(loads, { sea, bodies: made ? bodies.map((b, i) => ({ ...b, sea: made.sea(i) })) : bodies });
    world.couple([...(made?.ids ?? []), loads.id, 'rigid'], 'staggered');
    return { world, physics, spheres, wakes: made };
  },
  energy = (spheres) =>
    spheres.reduce(
      (sum, s) =>
        sum +
        0.5 * s.mass * s.linearVelocity.reduce((q, v) => q + v * v, 0) +
        s.mass * G * s.position[1] +
        pot(s.position[1]),
      0,
    );

test('SEA-12 a body with its own wake does not ride it: its motion is the motion it has with no wake (KB-LOADS-OWNWAKE1)', async () => {
  const fed = await fleet([0.03]),
    alone = await fleet([0.03], { wakes: false }),
    depth = fed.wakes.sources[0].submergedSource.depths[1],
    start = cap(0.03),
    volumes = [start];
  // Its displaced water enters the wake from under the surface, at the depth its own radiation sets: the panel damping
  // of a half-sunk sphere follows e^(-2 k d) with d near 1.2 radii over the waves it makes, and the step flattens its peak (measured here 1.33).
  assert.ok(depth > 1.15 * R && depth < 1.5 * R, `the source sits ${depth / R} radii down`);
  for (let frame = 1; frame <= 90; frame++) {
    fed.world.advance(frame);
    alone.world.advance(frame);
    assert.deepEqual(fed.spheres[0].position, alone.spheres[0].position, `frame ${frame}`);
    volumes.push(cap(fed.spheres[0].position[1]));
    // The wake holds the volume the sphere has displaced since its first pose, as of the pose one step back (staggered).
    const held = fed.wakes.wakes[0].heights().reduce((sum, h) => sum + h, 0) * area;
    assert.ok(
      Math.abs(held - (volumes[frame - 1] - start)) <= 2e-9,
      `frame ${frame}: the wake holds ${held} m^3, the sphere displaced ${volumes[frame - 1] - start}`,
    );
  }
  // The wave is drawn and leaves: the summed surface a metre off has moved.
  assert.ok(Math.abs(fed.wakes.sample(at + 1, at).height) > 1e-6, 'the wave has reached 1 m');
  for (const s of [fed, alone]) s.physics[Symbol.dispose]();
});

test('SEA-12 two floating bodies rock each other through their wakes: volume kept, no energy gained', async () => {
  // A basin with no absorbing border, so no wave leaves: whatever energy the trade made would stay and show.
  const both = await fleet([0.03, 0]),
    alone = await fleet([0.03, 0], { wakes: false }),
    still = await fleet([0, 0], { wakes: false }),
    [first, second] = both.spheres,
    start = energy(both.spheres),
    rest = energy(still.spheres),
    immersed = (i) => cap(both.spheres[i].position[1]),
    first0 = [immersed(0), immersed(1)],
    before = [...first0];
  let rocked = 0,
    answered = 0,
    highest = -Infinity;
  for (let frame = 1; frame <= 480; frame++) {
    both.world.advance(frame);
    alone.world.advance(frame);
    for (let i = 0; i < 2; i++) {
      // Each wake holds what its own body has displaced under the still sea, as of the pose one step back (the
      // source reads the pose the rigid port publishes, float32: 1e-7 of the radius over a 0.07 m^2 waterplane).
      const held = both.wakes.wakes[i].heights().reduce((sum, h) => sum + h, 0) * area;
      assert.ok(
        Math.abs(held - (before[i] - first0[i])) <= 2e-9,
        `frame ${frame}, body ${i}: its wake holds ${held} m^3, it displaced ${before[i] - first0[i]}`,
      );
      before[i] = immersed(i);
    }
    rocked = Math.max(rocked, Math.abs(second.position[1]));
    answered = Math.max(answered, Math.abs(first.position[1] - alone.spheres[0].position[1]));
    highest = Math.max(highest, energy(both.spheres));
  }
  // The sphere let go 3 cm high rocks the one at rest a metre off by millimetres (2.5 mm measured), and that one's
  // waves come back to the first (0.35 mm off its motion alone): both ways.
  assert.ok(rocked > 1e-3 && rocked < 0.03, `the second sphere heaves ${rocked} m`);
  assert.ok(answered > 1e-4 && answered < rocked, `the first sphere is moved ${answered} m by the second's waves`);
  assert.ok(Math.abs(alone.spheres[1].position[1]) < 1e-6, 'with no wake the second sphere stays at rest');
  // The two bodies never hold more energy than they were let go with, and most of it has gone to their radiation.
  assert.ok(highest <= start, `the pair's energy reached ${highest - rest} J of the ${start - rest} J it began with`);
  assert.ok(energy(both.spheres) - rest < 0.05 * (start - rest), 'the motion has decayed');
  // The same run again, and from a snapshot, gives the same state.
  const again = await fleet([0.03, 0]);
  for (let frame = 1; frame <= 240; frame++) again.world.advance(frame);
  const saved = again.world.takeSnapshot();
  for (let frame = 241; frame <= 480; frame++) again.world.advance(frame);
  assert.equal(again.world.hash(), both.world.hash());
  again.world.restoreSnapshot(saved.bytes);
  for (let frame = 241; frame <= 480; frame++) again.world.advance(frame);
  assert.equal(again.world.hash(), both.world.hash());
  for (const s of [both, alone, still, again]) s.physics[Symbol.dispose]();
});

test('SEA-12 body wakes refuse a body with no radiation, and a body takes only water of the density of its solver sea', async () => {
  await assert.rejects(fleet([0.03], { radiation: 'none' }), { code: 'state', message: /radiation/ });
  const { world, physics, spheres } = await fleet([0], { wakes: false }),
    sea = { density: RHO, elevation: () => 0, water: { medium: 'water', cell: [0, 0, 0], sample: () => ({}) } },
    bodies = await floating(physics, spheres, { sea, radiation: 'none' });
  assert.throws(
    () => world.add(new LoadSolver('other'), { sea, bodies: [{ ...bodies[0], sea: { ...sea, density: 1025 } }] }),
    { message: /density/ },
  );
  physics[Symbol.dispose]();
});
