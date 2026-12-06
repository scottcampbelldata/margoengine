import assert from 'node:assert/strict';
import test from 'node:test';
import { AirborneParticles } from '../../dist/airborne.js';
import { andreasSprayFlux, FoamSolver, SEA_FOAM_FIELD, SEA_FOAM_LAYOUT } from '../../dist/foam.js';
import { jonswap } from '../../dist/waves.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';

const elevation = 2;
const cellSize = 4096;
const spacing = 8;
const cells = 4;
const stepsPerSecond = 240;
const ticks = 48;
const openSeaArea = (cells * spacing) ** 2;

async function seaAir({ spume, spumePlacement, uniform = false, withinDomain = true, breaking = true }) {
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
      out.velocity[0] = atReference ? (uniform ? 25 : x > 0 && withinDomain ? 24 : 32.5001) : 3;
      out.velocity[1] = atReference ? 25 : 0;
      out.velocity[2] = atReference && !uniform && x > 0 && withinDomain ? 7 : 0;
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
      spray: {
        columns: cells,
        rows: cells,
        centre: [0, 0],
        elevation,
        spacing,
        releaseHeight: 0.5,
        spume,
        spumePlacement,
      },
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

function formationVolumeFlux(wind = 25) {
  const cutoffs = [20, 37.5, 100].map((r80) => (r80 / 0.518) ** (1 / 0.976)).concat(500);
  let flux = 0;
  for (let band = 1; band < cutoffs.length; band++) {
    const width = (cutoffs[band] - cutoffs[band - 1]) / 4096;
    for (let i = 0; i < 4096; i++) {
      const r0 = cutoffs[band - 1] + (i + 0.5) * width;
      flux += ((4 * Math.PI) / 3) * (r0 * 1e-6) ** 3 * andreasSprayFlux(wind, r0) * width;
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

test('SEA-13 crest placement follows accepted foam cells and preserves the Andreas bulk flux', async () => {
  const [crests, area, legacy] = await Promise.all([
    seaAir({ spume: true, spumePlacement: 'crests', uniform: true }),
    seaAir({ spume: true, uniform: true }),
    seaAir({ spume: false, uniform: true }),
  ]);
  let lastID = -1;
  let breakingSteps = 0;
  let restrictedSteps = 0;
  let released = 0;
  for (let frame = 1; frame <= ticks; frame++) {
    for (const { world } of [crests, area, legacy]) world.advance(frame);
    const coverage = Array.from({ length: cells ** 2 }, (_, i) => {
      const x = ((i % cells) + 0.5 - cells / 2) * spacing;
      const z = (Math.floor(i / cells) + 0.5 - cells / 2) * spacing;
      return crests.foam.activeCoverage(x, z);
    });
    const active = coverage.filter((value) => value > 0).length;
    const totalCoverage = coverage.reduce((sum, value) => sum + value, 0);
    if (active) breakingSteps++;
    const newBands = new Map();
    for (const parcel of crests.airborne.readParticles()) {
      if (parcel.id <= lastID) continue;
      lastID = parcel.id;
      if (parcel.diameter <= 54e-6) continue;
      const [x, , z] = parcel.position;
      const cellX = Math.floor(x / spacing + cells / 2);
      const cellZ = Math.floor(z / spacing + cells / 2);
      const cell = cellX + cellZ * cells;
      assert.ok(coverage[cell] > 0, `particle ${parcel.id} released outside the accepted crest: ${x}, ${z}`);
      const band = newBands.get(parcel.diameter) ?? [];
      band.push([cell, parcel.mass]);
      newBands.set(parcel.diameter, band);
      released++;
    }
    if (active > 0 && active < cells ** 2 && newBands.size) restrictedSteps++;
    for (const band of newBands.values()) {
      assert.equal(band.length, active, 'each representative band emits in every eligible active cell');
      const totalMass = band.reduce((sum, [, mass]) => sum + mass, 0);
      for (const [cell, mass] of band)
        assert.ok(Math.abs(mass / totalMass - coverage[cell] / totalCoverage) < 128 * Number.EPSILON);
    }
  }
  assert.ok(restrictedSteps > 0 && released > 0, 'the real solver publishes partially occupied crest footprints');
  const density = crests.airborne.readParticles().find(({ diameter }) => diameter > 54e-6).materialDensity;
  const expected = formationVolumeFlux() * density * openSeaArea * (breakingSteps / stepsPerSecond);
  const spumeMass = crests.airborne.budget.supplied - legacy.airborne.budget.supplied;
  assert.ok(Math.abs(spumeMass / expected - 1) < 1e-7, `spume mass ${spumeMass} kg against integrated ${expected} kg`);
  assert.ok(
    Math.abs(crests.airborne.budget.supplied - area.airborne.budget.supplied) <
      4096 * Number.EPSILON * area.airborne.budget.supplied,
    'redistributing a uniform wind keeps the same total supplied mass',
  );
  assertMassLedger(crests.airborne);

  const saved = crests.world.takeSnapshot();
  const held = { particles: crests.airborne.readParticles(), budget: crests.airborne.budget };
  crests.world.advance(ticks);
  assert.deepEqual(crests.airborne.readParticles(), held.particles);
  assert.deepEqual(crests.airborne.budget, held.budget);
  crests.world.advance(ticks + 8);
  const continued = { particles: crests.airborne.readParticles(), budget: crests.airborne.budget };
  crests.world.restoreSnapshot(saved.bytes);
  crests.world.advance(ticks + 8);
  assert.deepEqual(crests.airborne.readParticles(), continued.particles);
  assert.deepEqual(crests.airborne.budget, continued.budget);
});

async function scriptedCrests({
  coverage,
  rightWind,
  spume = true,
  placement = 'crests',
  capacity = 32,
  full = false,
}) {
  const world = new PhysicsWorld({ rate: { num: stepsPerSecond, den: 1 } });
  let host;
  let region;
  // Supply the actual SEA-13 port layout independently of the spectral breaker model for controlled edge cases.
  const publish = (tick) => {
    const [left, right] = coverage(tick);
    regionWords(host.memory, region).set([left, left, right, right]);
  };
  world.add({
    describe: () => ({
      id: 'shot-crests',
      fields: [{ field: SEA_FOAM_FIELD, access: 'write' }],
      rate: 2,
      stableRate: () => 2,
    }),
    init(nextHost) {
      host = nextHost;
      region = host.allocate('shot-crests', 16, 'f32', SEA_FOAM_LAYOUT);
      publish(0);
    },
    step(context) {
      publish(context.tick);
    },
    exportPorts: (tick) => [{ field: SEA_FOAM_FIELD.name, region, tick, cell: host.cell }],
    importPorts() {},
    stateRegions: () => [region],
    extraState: () => [],
  });
  const airborne = await AirborneParticles.load({ whitecaps: true });
  world.add(airborne, {
    capacity,
    initial: full
      ? [{ kind: 'freshwater-mist', diameter: 0.0005, mass: 0.001, position: [-8, 1, 0], velocity: [-2, 0, 0] }]
      : undefined,
    bounds: full
      ? [
          [-8, 0, -4],
          [8, 1.5, 4],
        ]
      : undefined,
    wind: {
      medium: 'air',
      cell: [0, 0, 0],
      sample(x, y, _z, _time, out) {
        out.velocity[0] = y === 10 ? (x < 0 ? 25 : rightWind) : 0;
        out.velocity[1] = out.velocity[2] = 0;
        out.temperature = 288.15;
        out.density = 1.225;
        return out;
      },
    },
    spray: { columns: 2, rows: 1, spacing, centre: [0, 0], releaseHeight: 2, spume, spumePlacement: placement },
  });
  return { world, airborne };
}

test('SEA-13 crest spume requires locally eligible wind and keeps held mass off inactive cells', async () => {
  const disjoint = { coverage: () => [0, 0.5], rightWind: 32.5001 };
  const crest = await scriptedCrests(disjoint);
  const aggregate = await scriptedCrests({ ...disjoint, placement: 'area' });
  const control = await scriptedCrests({ ...disjoint, spume: false, placement: 'area' });
  for (const { world } of [crest, aggregate, control]) world.advance(1);
  assert.deepEqual(crest.airborne.budget, control.airborne.budget);
  assert.deepEqual(crest.airborne.readParticles(), control.airborne.readParticles());
  assert.ok(aggregate.airborne.budget.supplied > control.airborne.budget.supplied);

  const mixed = await scriptedCrests({ coverage: () => [0.25, 0.75], rightWind: 30 });
  mixed.world.advance(1);
  const large = mixed.airborne.readParticles().filter(({ diameter }) => diameter > 54e-6);
  const total = large.reduce((sum, parcel) => sum + parcel.mass, 0);
  const left = large.filter(({ position }) => position[0] < 0).reduce((sum, parcel) => sum + parcel.mass, 0);
  const leftFlux = formationVolumeFlux(25);
  const rightFlux = formationVolumeFlux(30);
  const expectedMass = (leftFlux + rightFlux) * large[0].materialDensity * (spacing ** 2 / stepsPerSecond);
  assert.equal(large.length, 6);
  assert.ok(Math.abs(total / expectedMass - 1) < 1e-7);
  assert.ok(Math.abs(left / total - (0.25 * leftFlux) / (0.25 * leftFlux + 0.75 * rightFlux)) < 1e-7);

  const held = await scriptedCrests({
    coverage: (tick) => (tick <= 1 ? [0.75, 0] : [0, 0]),
    rightWind: 25,
    capacity: 1,
    full: true,
  });
  held.world.advance(1);
  assert.ok(held.airborne.budget.waiting > 0);
  held.world.advance(5);
  const waiting = held.airborne.budget.waiting;
  assert.ok(waiting > 0, 'large spray mass is waiting in the inactive source cell');
  assert.equal(
    held.airborne.readParticles().length,
    0,
    'the initial parcel and released short-lived mist left the bounds',
  );
  const saved = held.world.takeSnapshot();
  held.world.advance(10);
  assert.equal(
    held.airborne.budget.waiting,
    waiting,
    'vacant capacity cannot release old spray away from a live crest',
  );
  assertMassLedger(held.airborne);
  const continued = held.airborne.budget;
  held.world.restoreSnapshot(saved.bytes);
  held.world.advance(10);
  assert.deepEqual(held.airborne.budget, continued);
});
