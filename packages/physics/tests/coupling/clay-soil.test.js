import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '@margoengine/physics';
import { TerrainBed } from '@margoengine/physics/earth';
import { ClaySoil, clayBearingFactor } from '@margoengine/physics/terramechanics';
import { PhysicsWorld, RigidSolver, worldMemory } from '@margoengine/physics/world';
import { energyNeverRises, frameRateIndependent, seekEqualsContinuous } from './harness.js';

const g = 9.81;
const PRANDTL = 2 + Math.PI;
const close = (actual, expected, error, what = '') =>
  assert.ok(Math.abs(actual - expected) <= error, `${what} ${actual} vs ${expected}, bound ${error}`);

// A 1 m square steel plate, 2 cm thick, lying flat on uniform clay. Its edges fall mid-cell so the silhouette is 40 x 40
// vertices of 2.5 cm, exactly 1 m^2. waterDensity = density cancels the soil buoyancy, so the weight is the only load.
const plate = { half: [0.5, 0.01, 0.5], centre: [0.0125, 0.0125] };
const uniform = { strength: 2000, gradient: 0, density: 1600, waterDensity: 1600 };
const grid = { columns: 120, rows: 120, width: 3, depth: 3, centre: [0, 0] };

function scene({ rate = 120, mass, velocity = 0, damping = 0, material = uniform, body = {}, shared = false } = {}) {
  const dt = 1 / rate;
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, memory: worldMemory(shared), gravity: [0, -g, 0] });
  const physics = new Physics(null, { arena: world.arena, fixedTimestep: dt, gravity: [0, -g, 0] });
  const rigid = physics.addBody(null, {
    type: 'dynamic',
    colliders: { shape: 'box', halfExtents: plate.half, mass },
    position: [plate.centre[0], plate.half[1], plate.centre[1]],
    linearVelocity: [0, velocity, 0],
    linearDamping: damping,
  });
  const bed = new TerrainBed();
  const soil = new ClaySoil();
  world
    .add(bed, { ...grid, elevations: () => 0 })
    .add(new RigidSolver(), { physics })
    .add(soil, { terrain: grid, physics, material, bodies: [{ collider: rigid.colliders[0], ...body }] })
    .couple(['bed', 'rigid', soil.id], 'staggered');
  return { world, physics, rigid, bed, soil, dt };
}

const bottom = (rigid) => rigid.position[1] - plate.half[1];

test('a plate at rest sinks to the undrained bearing depth and stays put', async () => {
  await Physics.load();
  const D = 0.3;
  // Weight that the square plate carries at D: su A (2 + pi + 2 atan(D / B)) (1 + B / ((2 + pi) L)).
  const weight = uniform.strength * (PRANDTL + 2 * Math.atan(D)) * (1 + 1 / PRANDTL);
  close(clayBearingFactor(D, 1, 1), weight / uniform.strength, 1e-12, 'factor');
  close(clayBearingFactor(0, 1, 1e9), PRANDTL, 1e-6, 'strip surface');
  close(clayBearingFactor(1e9, 1, 1), (PRANDTL + Math.PI) * (1 + 1 / PRANDTL), 1e-6, 'deep square');
  // Damping (time constant m c / (dQ/dD) of 1.6 s) lowers it quasi-statically, so it stops where the clay first bears it
  // instead of overshooting on its momentum; the next test drops one undamped.
  const { world, rigid, soil } = scene({ mass: weight / g, damping: 5, body: { sideAdhesion: 0 } });
  let frame = 0;
  for (; frame < 1200; frame++) world.advance(frame + 1);
  close(Math.abs(rigid.linearVelocity[1]), 0, 1e-3, 'speed');
  // Undamped, it creeps its last millimetre (a few newtons over the weight decelerate it) and stops.
  rigid.linearDamping = 0;
  while (frame < 3600 && (soil.contact(0).yielding || Math.abs(rigid.linearVelocity[1]) > 1e-6)) world.advance(++frame);
  assert.ok(frame < 3600, 'stopped');
  const settled = -bottom(rigid);
  close(settled, D, 2e-3, 'rest depth');
  close(soil.contact(0).area, 1, 1e-9, 'silhouette');
  for (const end = frame + 480; frame < end; frame++) world.advance(frame + 1);
  close(-bottom(rigid), settled, 1e-6, 'stays put');
  close(rigid.linearVelocity[1], 0, 1e-6, 'at rest');
  assert.equal(soil.contact(0).yielding, false);
});

test('the berm holds the displaced volume less compaction, and the bed volume moves by the compaction', async () => {
  await Physics.load();
  const D = 0.2;
  const weight = uniform.strength * (PRANDTL + 2 * Math.atan(D)) * (1 + 1 / PRANDTL);
  const material = { ...uniform, compaction: 0.25 };
  const { world, rigid, bed, soil } = scene({ mass: weight / g, material, body: { sideAdhesion: 0 } });
  const before = bed.volume();
  // Undamped: it overshoots the bearing depth on its momentum, stops, and the bed takes the last cuts.
  for (let frame = 0; frame < 1200; frame++) world.advance(frame + 1);
  close(rigid.linearVelocity[1], 0, 1e-6, 'at rest');
  const { removed, deposited, compacted, exported } = soil.budget();
  // Displaced volume: the silhouette times the depth the plate's underside went below the mudline (one cell of slack for
  // the overlap the bed has not yet been cut to).
  close(removed, -bottom(rigid), 3e-3, 'displaced');
  close(deposited, 0.75 * removed, 1e-12 * removed, 'berm');
  close(compacted, 0.25 * removed, 1e-12 * removed, 'compaction');
  assert.equal(exported, 0);
  close(bed.volume() - before, deposited - removed, 1e-9, 'bed ledger');
  assert.ok(Math.max(...bed.elevations()) > 0, 'a berm stands above the mudline');
});

test('the bed takes the opposite of every impulse it gives a dropped plate', async () => {
  await Physics.load();
  const mass = 800;
  const { world, rigid, soil, dt } = scene({ mass, velocity: -1.5 });
  let given = 0;
  const v0 = rigid.linearVelocity[1];
  const steps = 360;
  for (let frame = 0; frame < steps; frame++) {
    if (frame > 0) given += soil.read(rigid.row).force[1] * dt;
    world.advance(frame + 1);
  }
  const held = soil.read(rigid.row).force[1] * dt;
  // The body's momentum change is gravity plus what the clay gave it over the steps it was applied.
  close(
    mass * (rigid.linearVelocity[1] - v0),
    -mass * g * steps * dt + given,
    1e-3 * mass * g * steps * dt,
    'momentum',
  );
  const [bx, by, bz] = soil.bedImpulse();
  close(by, -(given + held), 1e-9 * Math.abs(given), 'reaction');
  assert.equal(bx, 0);
  assert.equal(bz, 0);
  const { force, torque } = soil.read(rigid.row);
  // A level plate centred on its silhouette takes no moment, to rounding of the f32 poses.
  close(torque[0], 0, 1e-9 * force[1], 'balanced');
  close(torque[2], 0, 1e-9 * force[1], 'balanced');
});

test('a sinking plate replays across snapshots and memories', async () => {
  await Physics.load({ threads: true });
  const hashes = [];
  for (const shared of [false, true]) {
    const { world } = scene({ mass: 900, velocity: -2, shared });
    for (let frame = 0; frame < 20; frame++) world.advance(frame + 1);
    const snapshot = world.takeSnapshot();
    for (let frame = 20; frame < 60; frame++) world.advance(frame + 1);
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    for (let frame = 20; frame < 60; frame++) world.advance(frame + 1);
    assert.equal(world.hash(), hash);
    hashes.push(hash);
  }
  assert.equal(hashes[0], hashes[1]);
});

// True (1975), CEL TR R-822, "Example Problem" and Table 8: a 300 lb blunt penetrator, frontal area 0.1 ft^2, 5 ft long,
// enters a deep-sea sediment (su = 10 psf per ft, 96.6 lb/ft^3, St = 3) at 60 ft/s with Nc = 9, Cd = 0.7, delta = 0.3 and
// his Eq. 9 strain-rate constants (Ce = 20 psf s), and comes to rest at 38 ft. None of these numbers tuned this solver.
test("a dropped penetrator reaches True's published embedment", async () => {
  await Physics.load();
  const ft = 0.3048,
    lbf = 4.448222,
    psf = lbf / ft ** 2;
  const rate = 480,
    dt = 1 / rate;
  const radius = Math.sqrt((0.1 * ft * ft) / Math.PI),
    half = 2.5 * ft;
  const terrain = { columns: 80, rows: 80, width: 0.4, depth: 0.4, centre: [0, 0] };
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, memory: worldMemory(false), gravity: [0, -g, 0] });
  const physics = new Physics(null, { arena: world.arena, fixedTimestep: dt, gravity: [0, -g, 0] });
  const rigid = physics.addBody(null, {
    type: 'dynamic',
    colliders: { shape: 'cylinder', radius, halfHeight: half, mass: 300 * 0.45359237 },
    position: [0.0025, half, 0.0025],
    linearVelocity: [0, -60 * ft, 0],
  });
  const soil = new ClaySoil();
  world
    .add(new TerrainBed(), { ...terrain, elevations: () => 0 })
    .add(new RigidSolver(), { physics })
    .add(soil, {
      terrain,
      physics,
      material: {
        strength: 0,
        gradient: (10 * psf) / ft,
        density: (96.6 * 0.45359237) / ft ** 3,
        sensitivity: 3,
        waterDensity: 0,
        strainRate: { maximum: 5, coefficient: 20 * psf, constant: 0.04, minimum: 0 },
      },
      bodies: [{ collider: rigid.colliders[0], drag: 0.7, sideAdhesion: 0.3, bearingFactor: 9, shearLength: 5 * ft }],
    })
    .couple(['bed', 'rigid', soil.id], 'staggered');
  let frame = 0;
  while (frame < 4 * rate && !(frame > 10 && rigid.linearVelocity[1] >= 0)) world.advance(++frame);
  const depth = -(rigid.position[1] - half) / ft;
  console.log(`True example: ${depth.toFixed(2)} ft against 38 ft`);
  // True's hand solution steps 5 ft at a time; his own two-sided difference is good to about a step's tenth.
  close(depth, 38, 0.1 * 38, 'embedment ft');
});

// The coupling harness (docs/physics-framework.md, section 10): the clay steps at its own fixed 1/120 s whatever the
// presentation clock, so a plate dropped into it gives the same state at 24, 30 and 60 frames a second, replays from a
// snapshot bit for bit, and, with no motion of the bed, its kinetic plus potential energy only falls (the clay dissipates).
test('a plate sinking into clay meets the coupling harness', async () => {
  await Physics.load();
  const step = 1 / 120;
  const model = (rate = { num: 24, den: 1 }) => {
    const world = new PhysicsWorld({ rate, memory: worldMemory(false), gravity: [0, -g, 0] });
    const physics = new Physics(null, { arena: world.arena, fixedTimestep: step, gravity: [0, -g, 0] });
    const rigid = physics.addBody(null, {
      type: 'dynamic',
      colliders: { shape: 'box', halfExtents: plate.half, mass: 900 },
      position: [plate.centre[0], plate.half[1], plate.centre[1]],
      linearVelocity: [0, -2, 0],
    });
    const soil = new ClaySoil();
    world
      .add(new TerrainBed(), { ...grid, elevations: () => 0 })
      .add(new RigidSolver(), { physics })
      .add(soil, { terrain: grid, physics, material: uniform, bodies: [{ collider: rigid.colliders[0] }] })
      .couple(['bed', 'rigid', soil.id], 'staggered');
    world.plate = rigid;
    return world;
  };
  frameRateIndependent(model);
  seekEqualsContinuous(() => model(), { at: 6, frames: 24 });
  const mass = 900;
  energyNeverRises(
    () => model(),
    (world) => {
      const v = world.plate.linearVelocity;
      return 0.5 * mass * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) + mass * g * world.plate.position[1];
    },
    { frames: 24 },
  );
});
