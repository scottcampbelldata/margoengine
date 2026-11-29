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
import { WakeBodySource, WakeSolver } from '../../dist/sea.js';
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
