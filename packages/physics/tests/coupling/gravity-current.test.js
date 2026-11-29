// GravityCurrentSolver (EARTH-03) with the TerrainBed it reads and lays its deposit on: the same current at 24, 30 and 60
// frames a second, a snapshot and restore re-running it bit for bit, its deposit reaching the bed, and the base surge an
// ExplosionSolver's buried charge sends out the same way.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CRATER_GROUNDS, craterSize } from '../../dist/crater.js';
import { bedVertexAreas, bedVolume, TerrainBed } from '../../dist/earth.js';
import { ExplosionSolver } from '../../dist/explosive.js';
import { AirborneParticles } from '../../dist/airborne.js';
import { GravityCurrentSolver } from '../../dist/gravity-current.js';
import { GranularFlowSolver } from '../../dist/granular-flow.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const shape = { columns: 32, rows: 32, width: 64, depth: 64, centre: [0, 0] };
const make = (rate = { num: 24, den: 1 }) => {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] });
  world.add(new TerrainBed(), { ...shape, elevations: (x) => -0.02 * x });
  world.add(new GravityCurrentSolver(), {
    bed: shape,
    grains: [{ diameter: 2e-4, density: 2500 }],
    releases: [{ position: [0, 0], radius: 6, height: 4, fractions: [0.02], temperature: 400, time: 0.1 }],
  });
  return world;
};

test('GravityCurrentSolver steps the same at 24, 30 and 60 frames a second', () =>
  frameRateIndependent(make, { seconds: 2 }));
test('GravityCurrentSolver: a snapshot and restore re-runs it bit for bit', () => seekEqualsContinuous(() => make()));

test("a hot dusty column spreads downhill, its grains land on the bed and the bed's volume is the deposit", () => {
  const world = new PhysicsWorld({ rate: { num: 30, den: 1 }, gravity: [0, -9.81, 0] }),
    bed = new TerrainBed(),
    current = new GravityCurrentSolver();
  world.add(bed, { ...shape, elevations: () => 0 });
  world.add(current, {
    bed: shape,
    grains: [{ diameter: 3e-4, density: 2500 }],
    packing: 0.6,
    releases: [{ position: [0, 0], radius: 6, height: 4, fractions: [0.03], temperature: 350 }],
  });
  world.advance(600);
  const l = current.ledgerTotals(),
    landed = bedVolume(shape, bed.elevations());
  assert.ok(l.grains[0].settled > 0, 'grains settled');
  assert.ok(
    Math.abs(landed - l.grains[0].settled / 0.6) < 1e-6 * landed,
    `${landed} against ${l.grains[0].settled / 0.6}`,
  );
  assert.ok(bedVertexAreas(shape).length > 0);
});

const surgeWorld = (rate = { num: 24, den: 1 }) => {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] });
  world.add(new ExplosionSolver(), { charges: [{ position: [0, -4, 0], time: 0.1, mass: 2000, depth: 4 }] });
  world.add(new TerrainBed(), { ...shape, elevations: () => 0 });
  world.add(new GravityCurrentSolver('current', 'explosion'), {
    bed: shape,
    grains: [{ diameter: 5e-5, density: 2700 }],
    surge: { duration: 1 },
  });
  return world;
};

test("a charge's base surge, poured from when it goes off: the same at 24, 30 and 60 frames a second", () =>
  frameRateIndependent(surgeWorld, { seconds: 2 }));
test("a charge's base surge: a snapshot and restore re-runs it bit for bit", () =>
  seekEqualsContinuous(() => surgeWorld()));
test("a charge's base surge restores from a snapshot taken before the charge went off", () =>
  seekEqualsContinuous(() => surgeWorld(), { at: 0 }));

test('a base surge pours its whole column, at once or over its duration, whichever solver steps first', () => {
  const size = craterSize(2000 * 4.184e6 * 1.09, 4, CRATER_GROUNDS.drySoil, 9.81),
    big = { columns: 64, rows: 64, width: 128, depth: 128, centre: [0, 0] };
  let cells = 0;
  for (let c = 0; c < 64; c++)
    for (let r = 0; r < 64; r++) if (Math.hypot(-64 + (c + 0.5) * 2, -64 + (r + 0.5) * 2) <= size.radius) cells++;
  for (const duration of [0, 1])
    for (const first of ['explosion', 'current']) {
      const world = new PhysicsWorld({ rate: { num: 24, den: 1 }, gravity: [0, -9.81, 0] }),
        current = new GravityCurrentSolver('current', 'explosion'),
        adds = {
          // A TNT charge's energy is its heat of detonation, 1.09 kcal/g.
          explosion: () =>
            world.add(new ExplosionSolver(), { charges: [{ position: [0, -4, 0], time: 0.1, mass: 2000, depth: 4 }] }),
          current: () =>
            world.add(current, { bed: big, grains: [{ diameter: 5e-5, density: 2700 }], surge: { duration } }),
        };
      world.add(new TerrainBed(), { ...big, elevations: () => 0 });
      adds[first]();
      adds[first === 'explosion' ? 'current' : 'explosion']();
      world.advance(72);
      const column = cells * 4 * 8 * size.radius; // 8 crater radii tall, the default
      assert.ok(
        Math.abs(current.ledgerTotals().released / column - 1) < 1e-12,
        `${duration} s, ${first} first: ${current.ledgerTotals().released} of ${column}`,
      );
    }
});

test('the grains a hot current lifts off go on as airborne dust (ATMO-06), the same mass', async () => {
  // A column of hot gas carrying a little fine ash: as its ash settles it turns lighter than the air and lifts off, and
  // the AirborneParticles solver reading the current's lofted field as its dust field carries that mass on.
  const world = new PhysicsWorld({ rate: { num: 30, den: 1 }, gravity: [0, -9.81, 0] }),
    current = new GravityCurrentSolver(),
    air = await AirborneParticles.load({ terrain: true, dustField: current.loftedField });
  world.add(new TerrainBed(), { ...shape, elevations: () => 0 });
  world.add(current, {
    bed: shape,
    grains: [{ diameter: 3e-5, density: 2500 }],
    releases: [{ position: [0, 0], radius: 8, height: 6, fractions: [4e-4], temperature: 900 }],
  });
  world.add(air, { terrain: shape, capacity: 20000 });
  // While it lifts off the airborne solver reads each step's flux a step later, never more than lifted; once it is done,
  // all of it.
  world.advance(120);
  assert.ok(air.budget.supplied <= current.ledgerTotals().grains[0].lofted * 2500);
  world.advance(300);
  const lofted = current.ledgerTotals().grains[0].lofted * 2500,
    { supplied } = air.budget;
  assert.ok(lofted > 0, 'grains lifted off');
  assert.ok(Math.abs(supplied / lofted - 1) < 1e-12, `airborne took ${supplied} kg of ${lofted} kg lofted`);
});

test("the current's deposit changes the bed EARTH-02's granular flow runs on", async () => {
  // A dusty column's grains settle on the TerrainBed through bedChange; the GranularFlowSolver reading that live bed sees
  // the ground they built: its cells' bed, summed over their area, is the bed's volume (to its f32 published heights).
  const world = new PhysicsWorld({ rate: { num: 30, den: 1 }, gravity: [0, -9.81, 0] }),
    bed = new TerrainBed(),
    current = new GravityCurrentSolver(),
    flow = await GranularFlowSolver.load({ liveTerrain: true });
  world.add(bed, { ...shape, elevations: () => 0 });
  world.add(current, {
    bed: shape,
    grains: [{ diameter: 3e-4, density: 2500 }],
    releases: [{ position: [0, 0], radius: 6, height: 4, fractions: [0.03] }],
  });
  world.add(flow, { grid: shape, depth: 0, friction: 0.5 });
  world.advance(600);
  const area = (shape.width / shape.columns) * (shape.depth / shape.rows);
  let seen = 0;
  for (let x = 0; x < shape.columns; x++)
    for (let z = 0; z < shape.rows; z++) seen += flow.sample(x, z).bedElevation * area;
  const built = bed.volume();
  assert.ok(
    built > 0 && Math.abs(seen / built - 1) < 1e-5,
    `the flow's bed holds ${seen} m^3 of the ${built} m^3 laid`,
  );
  assert.ok(flow.sample(16, 16).bedElevation > 0, 'the flow runs on the deposit under the column');
});
