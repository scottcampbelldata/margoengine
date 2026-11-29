// The column's dust (FIRE-05 into ATMO-06, lifted by FIRE-03): the crater dust a charge throws into its fireball is
// emitted into AirborneParticles, whose wind is the plume's (`plumeWind`), so the dust rises with the thermal and its
// mass is kept to the gram, at any frame rate.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AirborneParticles } from '../../dist/airborne.js';
import { bedSurface } from '../../dist/earth.js';
import { ExplosionSolver } from '../../dist/explosive.js';
import { hotGasReleases, PlumeSolver, plumeWind, thermalRise } from '../../dist/plume.js';
import { PhysicsWorld } from '../../dist/world.js';

const shape = { columns: 4, rows: 4, width: 4000, depth: 4000, centre: [0, 0] };
const still = {
  medium: 'air',
  cell: [0, 0, 0],
  sample(_x, _y, _z, _t, out) {
    out.velocity[0] = 0;
    out.velocity[1] = 0;
    out.velocity[2] = 0;
    out.density = 1.2;
    out.temperature = 288;
    return out;
  },
};

async function make(fps, lifted = true) {
  const airborne = await AirborneParticles.load({ emissions: true });
  const blast = new ExplosionSolver('blast', { dust: airborne.emissionField });
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, gravity: [0, -9.81, 0] }).add(blast, {
    charges: [{ position: [0, -2, 0], time: 0.1, mass: 1000, depth: 2 }],
    dust: { sources: 1, links: [{ charge: 0, source: 0 }], fraction: 0.01 },
  });
  const plume = new PlumeSolver(blast.hotGasField);
  world.add(plume, {});
  // The dust enters at the fireball's centre, where the crater throws it.
  const [release] = hotGasReleases(blast.hotGas());
  const source = {
    kind: 'mineral-dust',
    diameter: 20e-6,
    mass: 0.05,
    position: [0, release.at[1] + release.radius, 0],
    rate: 0,
  };
  world.add(airborne, {
    capacity: 4096,
    wind: lifted ? plumeWind(hotGasReleases(blast.hotGas())) : still,
    terrain: bedSurface(shape, new Float64Array(25)),
    sources: [source],
  });
  return { world, blast, plume, airborne, release };
}

const mean = (airborne) => {
  let m = 0,
    my = 0;
  for (const p of airborne.readParticles()) {
    m += p.mass;
    my += p.mass * p.position[1];
  }
  return m > 0 ? my / m : 0;
};

test('the crater dust rises with the thermal, its mass kept whole', async () => {
  const { world, plume, airborne, release } = await make(30);
  world.advance(30 * 40);
  const b = airborne.budget;
  assert.ok(b.supplied > 0, 'the crater dust arrived');
  const kept = b.airborne + b.deposited + b.outflow + b.waiting + b.evaporated;
  assert.ok(Math.abs(kept - b.supplied) < 1e-9 * b.supplied, `${kept} kg of ${b.supplied}`);
  // The dust is up in the column, inside the thermal the PlumeSolver lifts (thermal.ts's own, on its own).
  const thermal = plume.thermal(0),
    alone = thermalRise(release.heat, release.radius, 40 - 0.1, release.at, { gravity: 9.81 });
  assert.ok(Math.abs(thermal.top - alone.top) < 1e-6 * alone.top);
  const height = mean(airborne);
  assert.ok(height > 0.5 * thermal.centre[1], `dust at ${height} m, the thermal's centre at ${thermal.centre[1]} m`);
  // In still air alone the same dust stays near where it entered.
  const flat = await make(30, false);
  flat.world.advance(30 * 40);
  assert.ok(mean(flat.airborne) < 0.5 * height, `still air ${mean(flat.airborne)} m against lifted ${height} m`);
});

test('the lifted dust is the same at 30 and 60 frames a second', async () => {
  const a = await make(30),
    b = await make(60);
  a.world.advance(30 * 5);
  b.world.advance(60 * 5);
  assert.equal(a.airborne.budget.supplied, b.airborne.budget.supplied);
  const ha = mean(a.airborne),
    hb = mean(b.airborne);
  assert.ok(Math.abs(ha - hb) < 1e-3 * Math.max(ha, 1), `${ha} m against ${hb} m`);
});
