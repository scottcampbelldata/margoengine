import assert from 'node:assert/strict';
import test from 'node:test';
import { AirborneParticles } from '../../dist/airborne.js';
import { andreasSprayFlux, FoamSolver } from '../../dist/foam.js';
import { jonswap } from '../../dist/waves.js';
import { PhysicsWorld } from '../../dist/world.js';

const elevation = 2;
const cellSize = 4096;
const spacing = 8;
const cells = 4;
const stepsPerSecond = 240;
const ticks = 48;
const openSeaArea = (cells * spacing) ** 2;

async function seaAir({ spume, withinDomain = true, breaking = true }) {
  const frequencies = new Float64Array(24).map((_, i) => 0.06 * 1.12 ** i);
  const directions = new Float64Array(16).map((_, j) => (2 * Math.PI * j) / 16);
  const spectrum = { frequencies, directions, energy: new Float64Array(24 * 16), depth: Infinity, density: 1025 };
  if (breaking) jonswap({ height: 4, period: 6, direction: 0 }, spectrum);
  const waves = {
    cell: [0, 0, 0],
    sample(_x, _z, out = { ...spectrum, energy: new Float64Array(spectrum.energy.length) }) {
      out.energy.set(spectrum.energy);
      return out;
    },
  };
  const wind = {
    medium: 'air',
    cell: [0, 1, 0],
    sample(x, y, _z, _time, out) {
      const atReference = y === elevation + 10 - cellSize;
      out.velocity[0] = atReference ? (x > 0 && withinDomain ? 24 : 32.5001) : 3;
      out.velocity[1] = atReference ? 25 : 0;
      out.velocity[2] = atReference && x > 0 && withinDomain ? 7 : 0;
      out.density = 1.225;
      out.temperature = 288.15;
      return out;
    },
  };
  const foam = new FoamSolver();
  const airborne = await AirborneParticles.load({ whitecaps: true });
  const world = new PhysicsWorld({ rate: { num: stepsPerSecond, den: 1 } })
    .add(foam, { waves, cells: [cells, cells], cellSize: spacing, statistics: spacing, windrows: false })
    .add(airborne, {
      capacity: 4096,
      wind,
      cellSize,
      spray: { columns: cells, rows: cells, centre: [0, 0], elevation, spacing, releaseHeight: 0.5, spume },
    });
  return { world, foam, airborne };
}

function assertMassLedger(airborne) {
  const { initial, supplied, airborne: suspended, deposited, evaporated, outflow, waiting } = airborne.budget;
  assert.ok(
    Math.abs(initial + supplied - suspended - deposited - evaporated - outflow - waiting) <=
      2048 * Number.EPSILON * (initial + supplied),
  );
}

function formationVolumeFlux() {
  const cutoffs = [20, 37.5, 100].map((r80) => (r80 / 0.518) ** (1 / 0.976)).concat(500);
  let flux = 0;
  for (let band = 1; band < cutoffs.length; band++) {
    const width = (cutoffs[band] - cutoffs[band - 1]) / 4096;
    for (let i = 0; i < 4096; i++) {
      const r0 = cutoffs[band - 1] + (i + 0.5) * width;
      flux += ((4 * Math.PI) / 3) * (r0 * 1e-6) ** 3 * andreasSprayFlux(25, r0) * width;
    }
  }
  return flux;
}

function hasActiveCrest(foam) {
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++)
      if (foam.activeCoverage((i + 0.5 - cells / 2) * spacing, (j + 0.5 - cells / 2) * spacing) > 0) return true;
  return false;
}

test('SEA-13 live crests admit large Andreas spray only at cells within the neutral-wind domain', async () => {
  const legacy = await seaAir({ spume: false });
  const coupled = await seaAir({ spume: true });
  legacy.world.advance(ticks);
  coupled.world.advance(ticks);
  assert.ok(legacy.airborne.budget.supplied > 0, 'the live foam field contributes legacy whitecap spray');
  const legacyParcels = legacy.airborne.readParticles();
  const largestLegacyDiameter = Math.max(...legacyParcels.map((p) => p.diameter));
  const spumeParcels = coupled.airborne.readParticles().filter((p) => p.diameter > largestLegacyDiameter);
  assert.equal(new Set(spumeParcels.map((p) => p.diameter)).size, 3);
  assert.ok(spumeParcels.every((p) => p.kind === 'sea-spray' && p.position[0] > 0));
  assert.ok(spumeParcels.some((p) => p.diameter > 200e-6));
  assert.ok(coupled.airborne.budget.supplied > legacy.airborne.budget.supplied);
  assertMassLedger(coupled.airborne);

  const startLegacySupply = legacy.airborne.budget.supplied;
  const startCoupledSupply = coupled.airborne.budget.supplied;
  const saved = coupled.world.takeSnapshot();
  legacy.world.advance(2 * ticks);
  let activeSteps = 0;
  for (let frame = ticks + 1; frame <= 2 * ticks; frame++) {
    coupled.world.advance(frame);
    if (hasActiveCrest(coupled.foam)) activeSteps++;
  }
  assert.ok(activeSteps > 0);
  const later = coupled.airborne.readParticles();
  const laterMass = coupled.airborne.budget;
  // The right half is eligible at U10=25; compare the solver's mass injection to a
  // separate quadrature in formation radius, across all three complete non-overlapping bands.
  const observed = laterMass.supplied - startCoupledSupply - (legacy.airborne.budget.supplied - startLegacySupply);
  const expected =
    formationVolumeFlux() * spumeParcels[0].materialDensity * (openSeaArea / 2) * (activeSteps / stepsPerSecond);
  assert.ok(Math.abs(observed / expected - 1) < 1e-7, `source mass ${observed} kg versus integrated ${expected} kg`);
  coupled.world.restoreSnapshot(saved.bytes);
  coupled.world.advance(2 * ticks);
  assert.deepEqual(coupled.airborne.readParticles(), later);
  assert.deepEqual(coupled.airborne.budget, laterMass);
});

test('SEA-13 spume stops beyond 32.5 m/s and without live breaking', async () => {
  const legacy = await seaAir({ spume: false, withinDomain: false });
  const aboveDomain = await seaAir({ spume: true, withinDomain: false });
  const unbroken = await seaAir({ spume: true, breaking: false });
  legacy.world.advance(ticks);
  aboveDomain.world.advance(ticks);
  unbroken.world.advance(ticks);
  assert.ok(legacy.airborne.budget.supplied > 0);
  assert.deepEqual(aboveDomain.airborne.budget, legacy.airborne.budget);
  assert.deepEqual(aboveDomain.airborne.readParticles(), legacy.airborne.readParticles());
  assert.equal(unbroken.airborne.budget.supplied, 0);
});
