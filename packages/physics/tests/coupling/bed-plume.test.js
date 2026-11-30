// G8 bed plume (Fitzgerald film lane): the mud an impact displaces is cut = given to the water + left in the bed, the
// tracer solver is handed exactly what the plume says, and a repeat run replays to the same events and the same hash.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BedPlume, mudSolids } from '../../dist/bed-plume.js';
import { GranularMpmSolver } from '../../dist/granular-mpm.js';
import { TerrainBed } from '../../dist/earth.js';
import { Physics } from '../../dist/index.js';
import { ClaySoil } from '../../dist/terramechanics.js';
import { TracerSolver } from '../../dist/tracers.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';

const g = 9.81;
const close = (actual, expected, error, what = '') =>
  assert.ok(Math.abs(actual - expected) <= error, `${what} ${actual} vs ${expected}, bound ${error}`);

test('dry solids of wet mud follow the density ledger', () => {
  // 1 m^3 at 1,547 kg/m^3 with 1,000 kg/m^3 pore water and 2,650 kg/m^3 grains: 0.3315 solids by volume.
  close(mudSolids(1), (547 / 1650) * 2650, 1e-9, 'solids');
  close(mudSolids(2.5, { bulkDensity: 1800 }), (2.5 * 800 * 2650) / 1650, 1e-9, 'denser');
  assert.throws(() => mudSolids(1, { bulkDensity: 900 }), { code: 'unsupported' });
  assert.throws(() => mudSolids(-1), /non-negative/);
});

/** A 1 m plate dropped on clay with a quarter of the cut lost to compaction, the plume and a tracer solver riding along. */
async function plateRun({ suspended = 0.5 } = {}) {
  await Physics.load();
  const rate = 60,
    dt = 1 / rate,
    grid = { columns: 120, rows: 120, width: 3, depth: 3, centre: [0, 0] },
    plume = new BedPlume({ suspended, interval: dt, duration: 1 }),
    world = new PhysicsWorld({ rate: { num: rate, den: 1 }, memory: worldMemory(false), gravity: [0, -g, 0] }),
    physics = new Physics(null, { arena: world.arena, fixedTimestep: dt, gravity: [0, -g, 0] }),
    rigid = physics.addBody(null, {
      type: 'dynamic',
      colliders: { shape: 'box', halfExtents: [0.5, 0.01, 0.5], mass: 3000 },
      position: [0.0125, 0.0125, 0.0125],
      linearVelocity: [0, -3, 0],
    }),
    soil = new ClaySoil(),
    tracers = new TracerSolver();
  world
    .add(new TerrainBed(), { ...grid, elevations: () => 0 })
    .add(new RigidSolver(), { physics })
    .add(soil, {
      terrain: grid,
      physics,
      material: { strength: 2000, gradient: 0, density: 1600, waterDensity: 1600, compaction: 0.25 },
      bodies: [{ collider: rigid.colliders[0], sideAdhesion: 0 }],
    })
    .add(tracers, { sources: plume.sources(), particleMass: 0.05, capacity: 20000, bed: 30 })
    .couple(['bed', 'rigid', soil.id], 'staggered');
  // The plume reads the budget for 8 s; the last 2 s only let its pours finish.
  let observed;
  for (let frame = 0; frame < 600; frame++) {
    world.advance(frame + 1);
    if (frame < 480) {
      plume.fromClay(soil.budget(), (frame + 1) * dt, [0, -20, 0]);
      observed = soil.budget();
    }
  }
  return { plume, observed, tracers, world };
}

test('the mud cut equals the mud given to the water plus the mud left in the bed', async () => {
  const { plume, observed, tracers } = await plateRun();
  const { removed, deposited, compacted, exported } = observed;
  assert.ok(removed > 0.1, `the plate cut ${removed} m^3`);
  const l = plume.ledger();
  close(l.cut, mudSolids(removed), 1e-9 * l.cut, 'cut is the cut volume');
  close(l.cut, l.tracers + l.current + l.bed, 1e-9 * l.cut, 'cut = water + bed');
  // The bed side, counted from the other end: the berm, and the share of the volume laid nowhere that was not flung.
  close(l.bed, mudSolids(deposited) + 0.5 * mudSolids(compacted + exported), 1e-9 * l.cut, 'bed');
  close(l.tracers, 0.5 * mudSolids(compacted + exported), 1e-9 * l.cut, 'water');
  assert.ok(l.tracers > 10, 'a plume was flung');
  // The tracer solver was handed what the plume gave it, less under one particle's mass per slot it holds back.
  const { released } = tracers.budget;
  assert.ok(released <= l.tracers + 1e-9, `released ${released} of ${l.tracers}`);
  assert.ok(l.tracers - released < 8 * 0.05, `held back ${l.tracers - released}`);
});

test('a repeat run gives the same events, ledger and world hash', async () => {
  const a = await plateRun(),
    b = await plateRun();
  assert.deepEqual(a.plume.history, b.plume.history);
  assert.deepEqual(a.plume.ledger(), b.plume.ledger());
  assert.equal(a.world.hash, b.world.hash);
  assert.notEqual(a.world.hash, undefined);
});

test('no suspended share leaves every cut grain in the bed and nothing in the water', async () => {
  const { plume, tracers } = await plateRun({ suspended: 0 });
  const l = plume.ledger();
  assert.equal(l.tracers, 0);
  close(l.bed, l.cut, 1e-9 * l.cut, 'all kept');
  assert.equal(tracers.budget.released, 0);
});

// MPM points: a ball driven into soft clay throws points up off the surface.
const lattice = (min, max, pitch) => {
  const points = [],
    n = min.map((lo, i) => Math.round((max[i] - lo) / pitch));
  for (let k = 0; k < n[2]; k++)
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++)
        points.push({
          position: [min[0] + (i + 0.5) * pitch, min[1] + (j + 0.5) * pitch, min[2] + (k + 0.5) * pitch],
          volume: pitch ** 3,
        });
  return points;
};

async function ballRun() {
  await Physics.load();
  const level = 5,
    physics = new Physics(null, { fixedTimestep: 1 / (60 * 2 ** level) }),
    ball = physics.addBody(null, {
      position: [0.5, 0.75, 0.5],
      linearVelocity: [0, -5, 0],
      colliders: { shape: 'sphere', radius: 0.2, mass: 800 },
    }),
    clay = await GranularMpmSolver.load({ bodies: true }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, 0, 0], memory: worldMemory(false) }),
    points = lattice([0, 0, 0], [1, 0.4, 1], 0.05),
    plume = new BedPlume({ displaced: 0.02, lift: 0.02, duration: 0.5 });
  world.add(new RigidSolver(), { physics });
  world.add(clay, {
    points,
    materials: [{ kind: 'clay', clay: { strength: 2000 }, density: 1700 }],
    spacing: 0.1,
    rate: level,
    floor: 0,
    contacts: [{ shape: 'sphere', radius: 0.2, body: ball.row, friction: 0.2 }],
  });
  world.couple([clay.id, 'rigid'], 'staggered');
  // The same bookkeeping done again in the test, from the points alone: a point is cut once it has moved 2 cm and thrown
  // once it then stands above 2 cm over the rest surface.
  const rest = points.map((p) => p.position),
    moved = new Uint8Array(points.length),
    thrown = new Uint8Array(points.length),
    dry = (547 * 2650) / (1650 * 1547);
  let cut = 0,
    flung = 0;
  for (let frame = 0; frame < 30; frame++) {
    world.advance(frame + 1);
    plume.fromPoints(clay, points.length, (frame + 1) / 60, () => 0.375);
    for (let i = 0; i < points.length; i++) {
      if (thrown[i]) continue;
      const s = clay.sample(i);
      if (!moved[i]) {
        if (Math.hypot(...s.position.map((v, k) => v - rest[i][k])) < 0.02) continue;
        moved[i] = 1;
        cut += s.mass * dry;
      }
      if (s.position[1] > 0.395) {
        thrown[i] = 1;
        flung += s.mass * dry;
      }
    }
  }
  return { plume, cut, flung };
}

test('mud points that leave the bed are given to the water once and the ledger balances', async () => {
  const { plume, cut, flung } = await ballRun();
  const l = plume.ledger();
  assert.ok(l.cut > 0 && l.tracers > 0, `cut ${l.cut}, flung ${l.tracers}`);
  close(l.cut, l.tracers + l.bed, 1e-9 * l.cut, 'cut = water + bed');
  close(l.tracers, flung, 1e-9 * l.cut, 'water, counted from the points');
  // Each point's mass is added to the cut when it moves, so the cut is the points' own total at that moment.
  close(l.cut, cut, 1e-6 * l.cut, 'cut, counted from the points');
  close(
    plume.history.reduce((a, e) => a + e.mass, 0),
    l.tracers,
    1e-9 * l.cut,
    'events',
  );
});

test('gravity-current releases take the current share of an event as a column of its solids', async () => {
  const plume = new BedPlume({ current: 1, duration: 3 }),
    releases = plume.currentReleases({ count: 2, radius: 2, concentration: 0.05 });
  assert.equal(releases[0].time, Infinity);
  plume.fromClay({ removed: 1, deposited: 0, compacted: 1, exported: 0 }, 4, [1, -20, 3]);
  const l = plume.ledger(),
    column = releases[0];
  assert.equal(column.time, 4);
  assert.deepEqual(column.position, [1, 3]);
  close(column.height * Math.PI * 4 * 0.05, l.current / 2650, 1e-12, 'solids volume');
  close(l.current, 0.5 * mudSolids(1), 1e-9, 'share');
  assert.equal(l.tracers, 0);
  assert.equal(releases[1].time, Infinity);
  // With no release left, the share goes to the tracers instead.
  plume.fromClay({ removed: 2, deposited: 0, compacted: 2, exported: 0 }, 5, [0, -20, 0]);
  plume.fromClay({ removed: 3, deposited: 0, compacted: 3, exported: 0 }, 6, [0, -20, 0]);
  const m = plume.ledger();
  close(m.cut, m.tracers + m.current + m.bed, 1e-9 * m.cut, 'cut = water + bed');
  assert.ok(m.tracers > 0);
});

test('bad input is refused with a coded error that links its help', () => {
  for (const make of [
    () => new BedPlume({ suspended: 2 }),
    () => new BedPlume({ interval: 0 }),
    () => new BedPlume({ slots: -1 }),
    () => new BedPlume().currentReleases({ concentration: 0.9 }),
    () => new BedPlume().currentReleases({ shares: [0.5] }),
  ])
    assert.throws(make, (e) => e.code === 'unsupported' && /errors#bed-plume/.test(e.message));
});
