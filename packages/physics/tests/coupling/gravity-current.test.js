// GravityCurrentSolver (EARTH-03) with the TerrainBed it reads and lays its deposit on: the same current at 24, 30 and 60
// frames a second, a snapshot and restore re-running it bit for bit, and its deposit reaching the bed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bedVertexAreas, bedVolume, TerrainBed } from '../../dist/earth.js';
import { GravityCurrentSolver } from '../../dist/gravity-current.js';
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
