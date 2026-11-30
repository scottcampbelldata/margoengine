// The tracers' coupling checks (SEA-15): `TracerSolver` held to the harness, the same plume at 24, 30 and 60 frames a second
// and a seek equal to a continuous run, with a breach leaking ore and a slick drifting in a current.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVortexRingSpeeds } from '../../scripts/sea15-vortex-ring-measured.mjs';
import sanDiegoWash from '../data/sea15-san-diego-wash.json' with { type: 'json' };
import { bedErosionFields, bedSurface, TerrainBed } from '../../dist/earth.js';
import { ShallowWaterSolver } from '../../dist/hydro.js';
import { Physics } from '../../dist/index.js';
import { SWIM_WAKE_FIELD, SwimSolver } from '../../dist/life.js';
import { SwimDragToWater } from '../../dist/loads.js';
import { SpectralSea, WakeSolver } from '../../dist/sea.js';
import { KVLCC2_L7, ShipSolver } from '../../dist/ship.js';
import { johansenOilDropMedian, submergedJetWallFlow, SwimVortexWake, TracerSolver } from '../../dist/tracers.js';
import { PhysicsWorld, regionWords, RigidSolver } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const water = {
  medium: 'water',
  cell: [0, 0, 0],
  sample(_x, y, _z, t, out = { velocity: [0, 0, 0], density: 1025, temperature: 285 }) {
    out.velocity[0] = 0.3 + 0.1 * Math.sin(t);
    out.velocity[1] = 0;
    out.velocity[2] = 0.05 * y;
    return out;
  },
};

const make = (rate = { num: 24, den: 1 }) =>
  new PhysicsWorld({ rate }).add(new TracerSolver(), {
    water,
    capacity: 2000,
    sources: [
      { material: 'ironOre', position: (t) => [2 * t, -4, 0], rate: 30 },
      { material: 'oil', position: [0, 0, 3], rate: 20, stop: 0.5 },
    ],
  });

test('TracerSolver: the same plume at 24, 30 and 60 frames a second', () => frameRateIndependent(make));
test('TracerSolver: a seek equals a continuous run', () => seekEqualsContinuous(() => make()));

test('SEA-15 concentrations and exceedance from independent current realizations replay across signed cells', () => {
  const cell = [-900_000_000, 82, -43];
  const makeRun = (speed, delta, cellSize = 64) => {
    const tracer = new TracerSolver();
    const origin = [cell[0] + delta, cell[1], cell[2]];
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, seed: 17, cellSize })
      .add(tracer, {
        cellSize,
        horizontalDiffusivity: 0,
        verticalDiffusivity: 0,
        sources: [{ material: 'dye', position: [0.25 - delta * cellSize, -0.5, 0.5], rate: 60, stop: 1 / 60 }],
        water: {
          medium: 'water',
          cell: origin,
          sample: () => ({ velocity: [speed, 0, 0], density: 1025, temperature: 285 }),
        },
      })
      .setCell('tracers', origin);
    world.advance(1);
    return { tracer, world, start: world.takeSnapshot().bytes };
  };
  const runs = [makeRun(0, 0), makeRun(1.2, 1), makeRun(1.5, -1)];
  const members = runs.map(({ tracer }) => tracer);
  const grid = [
    [0, -1, 0],
    [2, 0, 1],
    [2, 1, 1],
  ];
  const read = () => TracerSolver.ensembleConcentration(members, ...grid, 0.5);
  for (const { world } of runs) world.advance(60);
  const result = read();
  const hashes = runs.map(({ world }) => world.hash());
  for (const { tracer } of runs) assert.equal(tracer.budget.water, 1);
  assert.deepEqual([...result.exceedance], [1 / 3, 2 / 3]);
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.abs(result.mean[i] - result.exceedance[i]) < Number.EPSILON);
    assert.ok(Math.abs(result.deviation[i] - Math.sqrt(2) / 3) < Number.EPSILON);
  }
  for (const { world, start } of runs) {
    world.restoreSnapshot(start);
    world.advance(60);
  }
  assert.deepEqual(read(), result);
  assert.deepEqual(
    runs.map(({ world }) => world.hash()),
    hashes,
  );
  assert.throws(() => TracerSolver.ensembleConcentration([], ...grid), { code: 'unsupported' });
  assert.throws(() => TracerSolver.ensembleConcentration(members, ...grid, -1), { code: 'unsupported' });
  assert.throws(() => TracerSolver.ensembleConcentration([members[0], makeRun(0, 0, 128).tracer], ...grid), {
    code: 'unsupported',
  });
});

test('SEA-15 real tail momentum returns through the water and carries a conservative dye parcel', async (t) => {
  const dt = 1 / 60;
  const density = 1000;
  const depth = 0.5;
  const side = 2;
  const initialZ = -0.05;
  const setup = async (withWake) => {
    const bed = bedSurface({ columns: 1, rows: 1, width: side, depth: side, centre: [0, 0] }, [
      -depth,
      -depth,
      -depth,
      -depth,
    ]);
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
    const hydro = new ShallowWaterSolver();
    const swimmer = await SwimSolver.load();
    const tracer = new TracerSolver();
    world.add(hydro, {
      bed,
      depth,
      density,
      roughness: 0,
      sides: { minX: 'periodic', maxX: 'periodic', minZ: 'periodic', maxZ: 'periodic' },
    });
    const flow = hydro.flow;
    world.add(swimmer, {
      flow,
      bodies: [
        {
          position: [-0.5, -0.25, -0.3],
          velocity: [0, 0, 0.15],
          mass: 8,
          volume: 8 / density,
          length: 0.5,
          width: 0.12,
          height: 0.12,
          tail: { amplitude: 0.13, span: 0.22, wavelength: 0.75 },
          frequency: 1.6,
          wettedArea: 0,
          formDragArea: 0,
          crossflowDrag: [0, 0],
          axialAddedMassRatio: 0,
          steering: [0, 0, 1],
        },
      ],
    });
    const order = [swimmer.id];
    if (withWake) {
      const receiver = SwimDragToWater.actuators();
      world.add(receiver, { bed, density });
      order.push(receiver.id);
    }
    world.add(tracer, {
      water: flow,
      waterDensity: density,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      capacity: 1,
      sources: [{ material: 'dye', position: [0, -0.25, initialZ], rate: 60, stop: dt }],
    });
    world.couple([...order, hydro.id, tracer.id], 'staggered');
    return { world, swimmer, tracer };
  };

  const { world, swimmer, tracer } = await setup(true);
  let impulse = 0;
  let expectedZ = initialZ;
  const advance = (first, last) => {
    for (let frame = first; frame <= last; frame++) {
      world.advance(frame);
      const wake = world.fields.port(SWIM_WAKE_FIELD.name);
      assert.equal(wake.tick, frame - 1);
      const values = regionWords(world.memory, wake.region);
      assert.ok(
        values[11] === 0 && values[12] === 0 && values[13] === 0,
        'The configuration has no active pectoral stroke.',
      );
      impulse += values[5];
      expectedZ += (impulse * dt) / (density * depth * side * side);
    }
  };
  advance(1, 16);
  const snapshot = world.takeSnapshot();
  advance(17, 40);
  const [dye] = tracer.particlesOf();
  const displacement = dye.position[2] - initialZ;
  assert.ok(impulse < 0);
  assert.ok(displacement < 0);
  assert.ok(Math.abs(dye.position[2] - expectedZ) < 128 * Number.EPSILON);
  assert.equal(tracer.budget.water, 1);
  const end = world.takeSnapshot();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(40);
  assert.deepEqual(world.takeSnapshot().bytes, end.bytes);

  const control = await setup(false);
  control.world.advance(40);
  assert.equal(control.tracer.particlesOf().next().value.position[2], initialZ);
  assert.ok(swimmer.read(0).velocity[2] < control.swimmer.read(0).velocity[2], 'The return flow alters tail thrust.');
  t.diagnostic(JSON.stringify({ impulse, displacement, controlDisplacement: 0 }));
});

test('SEA-15 thin-ring convection matches the published model error on six measured speeds', () => {
  const { comparisons, productionRMSE, previousRMSE, publishedRMSE } = compareVortexRingSpeeds();
  assert.equal(comparisons.length, 6);
  assert.ok(Math.abs(productionRMSE - publishedRMSE) <= 8 * Number.EPSILON);
  assert.ok(productionRMSE < previousRMSE);
});

test('SEA-15 a live tail sheds finite-core rings, moves dye and balances impulse through replay', async (t) => {
  const density = 1000;
  const coreRatio = 0.25;
  const dyeStart = [0, -0.25, -0.36];
  const body = {
    position: [0, -0.25, 0],
    velocity: [0, 0, 0.15],
    mass: 8,
    volume: 8 / density,
    length: 0.5,
    width: 0.12,
    height: 0.12,
    tail: { amplitude: 0.08, span: 0.22, wavelength: 0.75 },
    frequency: 1.6,
    wettedArea: 0,
    formDragArea: 0,
    crossflowDrag: [0, 0],
    axialAddedMassRatio: 0,
    steering: [0, 0, 1],
  };
  const still = {
    medium: 'water',
    cell: [0, 0, 0],
    sample: () => ({ velocity: [0, 0, 0], density, temperature: 288 }),
  };
  const setup = async (enabled) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
    const swimmer = await SwimSolver.load();
    const wake = new SwimVortexWake();
    const dye = new TracerSolver();
    const flow = enabled ? wake : still;
    world.add(swimmer, { flow, bodies: [body] });
    if (enabled) world.add(wake, { swim: swimmer, density, coreRatio, capacity: 2 });
    world.add(dye, {
      water: flow,
      waterDensity: density,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      capacity: 1,
      sources: [{ material: 'dye', position: dyeStart, rate: 60, stop: 1 / 60 }],
    });
    world.couple(enabled ? [swimmer.id, wake.id, dye.id] : [swimmer.id, dye.id], 'staggered');
    return { world, swimmer, wake, dye };
  };
  const { world, swimmer, wake, dye } = await setup(true);
  const impulse = [0, 0, 0];
  let axialSpeed;
  const run = (first, last) => {
    for (let frame = first; frame <= last; frame++) {
      world.advance(frame);
      const port = world.fields.port(SWIM_WAKE_FIELD.name);
      const source = regionWords(world.memory, port.region);
      for (let axis = 0; axis < 3; axis++) impulse[axis] += source[3 + axis];
      const owned = wake.momentum();
      for (let axis = 0; axis < 3; axis++) {
        const stored = owned.coherent[axis] + owned.pending[axis] + owned.retired[axis];
        assert.ok(Math.abs(stored - impulse[axis]) < 128 * Number.EPSILON * Math.max(1, Math.abs(impulse[axis])));
      }
      if (owned.rings !== 1 || axialSpeed !== undefined) continue;
      const [x, y, z] = source;
      const radius = source[6];
      const circulation = Math.hypot(...owned.coherent) / (density * Math.PI * radius ** 2);
      const q = 1 / coreRatio;
      const intervals = 2048;
      const integrand = (s) => s * s * Math.exp(-s * s);
      const dx = q / intervals;
      let mass = integrand(q);
      for (let i = 1; i < intervals; i++) mass += (i % 2 === 0 ? 2 : 4) * integrand(i * dx);
      const enclosed = (4 * dx * mass) / (3 * Math.sqrt(Math.PI));
      const scale = circulation / (2 * radius);
      axialSpeed = wake.sample(x, y, z, frame / 60).velocity[2];
      assert.ok(Math.abs(axialSpeed + scale * enclosed) <= scale * 1.5e-7);
      const right = wake.sample(x + 0.6 * radius, y, z - 0.5 * radius, frame / 60).velocity;
      const left = wake.sample(x - 0.6 * radius, y, z - 0.5 * radius, frame / 60).velocity;
      assert.ok(right[0] > 0);
      assert.equal(right[0], -left[0]);
      assert.equal(right[2], left[2]);
    }
  };
  run(1, 28);
  const localFlow = wake.sample(...dyeStart, world.time).velocity;
  world.shiftOrigin([7, -3, 5]);
  assert.deepEqual(wake.cell, [-7, 3, -5]);
  assert.deepEqual(wake.sample(...dyeStart, world.time).velocity, localFlow);
  const checkpoint = world.takeSnapshot();
  run(29, 70);
  assert.ok(axialSpeed < 0);
  assert.equal(wake.momentum().rings, 2);
  assert.ok(wake.momentum().retired[2] < 0);
  const parcel = dye.particlesOf().next().value;
  assert.equal(parcel.mass, 1);
  assert.ok(parcel.position[2] < dyeStart[2]);
  const end = world.takeSnapshot().bytes;
  world.restoreSnapshot(checkpoint.bytes);
  world.advance(70);
  assert.deepEqual(world.takeSnapshot().bytes, end);
  const control = await setup(false);
  control.world.advance(70);
  assert.deepEqual(control.dye.particlesOf().next().value.position, dyeStart);
  assert.ok(swimmer.read(0).velocity[2] < control.swimmer.read(0).velocity[2]);
  t.diagnostic(
    JSON.stringify({ axialSpeed, tailImpulse: impulse[2], dyeDisplacement: parcel.position[2] - dyeStart[2] }),
  );
});

test('SEA-15 an authored ray pose places the real fin wake on the moving bed path and preserves its stroke', async () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  const swim = await SwimSolver.load();
  const terrain = new TerrainBed();
  const tracer = TracerSolver.withBedChange();
  world.add(terrain, { columns: 48, rows: 48, width: 6, depth: 6, elevations: () => -0.5, bedrock: () => -0.55 });
  world.add(swim, {
    bodies: [
      {
        position: [0, -0.2, 0],
        mass: 8,
        volume: 8 / 1025,
        length: 1,
        width: 0.2,
        height: 0.2,
        tail: { amplitude: 0, span: 0.16, wavelength: 0.85 },
        steering: [0, 1, 0],
        fins: { area: 0.05, strokeAmplitude: 0.2, strokeFrequency: 1, momentArm: 0.12 },
      },
    ],
  });
  world.add(tracer, {
    bed: terrain.bed,
    bedJets: { mobileLayer: { thickness: 0.03, porosity: 0.4 } },
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
  });
  world.couple([swim.id, 'tracers', 'bed'], 'staggered');
  // The start pose is a 90° yaw around +y. The fin arm is along the negative local z axis.
  const orientation = [0, 1, 0, 1];
  const position = (frame) => [0.75 + frame / 120, -0.2, 1.0];
  const advance = (first, last) => {
    for (let frame = first; frame <= last; frame++) {
      const before = swim.read(0).finDisplacement;
      const at = position(frame);
      swim.setKinematicPose(0, { position: at, velocity: [0.5, 0, 0], orientation });
      assert.deepEqual(swim.read(0).position, at);
      assert.equal(swim.read(0).finDisplacement, before);
      world.advance(frame);
      const wake = world.fields.port(SWIM_WAKE_FIELD.name);
      const words = regionWords(world.memory, wake.region);
      const tolerance = 16 * Number.EPSILON;
      assert.ok(Math.abs(words[8] - (at[0] - 0.12)) < tolerance);
      assert.ok(Math.abs(words[9] - at[1]) < tolerance);
      assert.ok(Math.abs(words[10] - at[2]) < tolerance);
      assert.ok(words[12] < 0);
      assert.ok(Math.abs(swim.read(0).finDisplacement - 0.2 * Math.sin((2 * Math.PI * frame) / 60)) < 2e-14);
    }
  };
  advance(1, 7);
  const checkpoint = world.takeSnapshot();
  assert.throws(
    () => swim.setKinematicPose(0, { position: [1, 2, 3], velocity: [0, 0, 0], orientation: [0, 0, 0, 0] }),
    /nonzero finite orientation quaternion/,
  );
  assert.deepEqual(world.takeSnapshot().bytes, checkpoint.bytes);
  advance(8, 17);
  assert.ok(tracer.jetErosion > 0);
  assert.ok(tracer.budget.water > 0);
  assert.ok(terrain.revisions() > 0);
  const accepted = world.takeSnapshot().bytes;
  world.restoreSnapshot(checkpoint.bytes);
  advance(8, 17);
  assert.deepEqual(world.takeSnapshot().bytes, accepted);
});

test('SEA-15 a failed second water sample preserves accepted parcels, source balance and port bytes', () => {
  const setup = () => {
    const tracer = new TracerSolver();
    let badSecondSample = false;
    let calls = 0;
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, seed: 42 }).add(tracer, {
      capacity: 11,
      breaches: 0,
      horizontalDiffusivity: 0.002,
      sources: [{ material: 'dye', position: [1, -2, 3], rate: 180 }],
      water: {
        ...water,
        sample(_x, _y, _z, _t, out) {
          out.velocity[0] = ++calls === 2 && badSecondSample ? Infinity : 0.25;
          out.velocity[1] = 0;
          out.velocity[2] = 0;
          return out;
        },
      },
    });
    return {
      tracer,
      world,
      arm: () => {
        badSecondSample = true;
        calls = 0;
      },
      disarm: () => {
        badSecondSample = false;
      },
    };
  };
  const trial = setup(),
    control = setup();
  trial.world.advance(1);
  control.world.advance(1);
  const before = [...trial.tracer.particlesOf()];
  assert.equal(before.length, 3);
  const budget = trial.tracer.budget;
  const acceptedBytes = () =>
    trial.tracer
      .stateRegions()
      .map((region) => new Uint8Array(trial.world.memory.buffer, region.byteOffset, region.byteLength).slice());
  const bytes = acceptedBytes();
  const ports = trial.tracer.exportPorts(1);
  trial.arm();
  assert.throws(() => trial.world.advance(2), {
    code: 'failed',
    message: /Return three finite velocity components in m\/s.*#water-tracers/,
  });
  assert.deepEqual([...trial.tracer.particlesOf()], before);
  assert.deepEqual(trial.tracer.budget, budget);
  assert.deepEqual(acceptedBytes(), bytes);
  assert.deepEqual(trial.tracer.exportPorts(1), ports);
  assert.throws(() => trial.tracer.concentration([0, 0, 0], [0, 1, 1], [2, 2, 2]), {
    code: 'unsupported',
    message: /Give increasing metre bounds.*#water-tracers/,
  });
  trial.disarm();
  trial.world.advance(2);
  control.world.advance(2);
  assert.equal(trial.world.hash(), control.world.hash());
});

test('SEA-15 supplied water is sampled in its own signed origin cell and replays exactly', () => {
  const tracerCell = [-1_040_000_000, 940_000_000, -1_130_000_000];
  const cellSize = 64;
  const setup = (fieldCell, expected) => {
    const tracer = new TracerSolver();
    const queried = [];
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, cellSize })
      .add(tracer, {
        cellSize,
        capacity: 3,
        breaches: 0,
        horizontalDiffusivity: 0,
        verticalDiffusivity: 0,
        sources: [{ material: 'dye', position: [2, -3, 4], rate: 60, stop: 1 / 60 }],
        water: {
          ...water,
          cell: fieldCell,
          sample(x, y, z, _time, out) {
            queried.push([x, y, z]);
            out.velocity[0] = x >= expected[0] ? 0.5 : -0.5;
            out.velocity[1] = 0;
            out.velocity[2] = 0;
            return out;
          },
        },
      })
      .setCell('tracers', tracerCell);
    world.advance(1);
    assert.deepEqual(queried[0], expected);
    return { world, tracer };
  };
  const local = setup(tracerCell, [2, -3, 4]);
  const shifted = setup([tracerCell[0] + 2, tracerCell[1] - 2, tracerCell[2] + 3], [-126, 125, -188]);
  const replay = shifted.world.takeSnapshot();
  local.world.advance(5);
  shifted.world.advance(5);
  assert.deepEqual([...shifted.tracer.particlesOf()], [...local.tracer.particlesOf()]);
  const hash = shifted.world.hash();
  shifted.world.restoreSnapshot(replay.bytes);
  shifted.world.advance(5);
  assert.equal(shifted.world.hash(), hash);
});

test('SEA-15 a finite waxy film thins to the Bingham yield level and conserves its oil', () => {
  const tracer = new TracerSolver();
  const volume = 0.004;
  const density = 894;
  const waterDensity = 1025;
  const viscosity = 1e-6;
  const yieldStress = 0.36;
  const mass = volume * density;
  const material = { density, floats: true, colour: [0.05, 0.03, 0.01] };
  const world = new PhysicsWorld({ rate: { num: 20, den: 1 } }).add(tracer, {
    waterDensity,
    viscosity,
    horizontalDiffusivity: 0,
    oilSpills: [{ mass, material, position: [0, 0], spreadingCoefficient: 0, yieldStress, parcels: 256 }],
  });
  assert.equal(tracer.oilFilm(0), undefined);
  const reducedGravity = 9.80665 * ((waterDensity - density) / waterDensity);
  const terminalThickness = (2 * Math.sqrt(3) * yieldStress) / (density * reducedGravity);
  const terminalRadius = Math.sqrt((3 * volume) / (2 * Math.PI * terminalThickness));
  // Independently integrate the differential equation for R⁴, with two different RK4 refinements.
  const dragScale = 1.45 ** 4 * ((reducedGravity * volume ** 2) / Math.sqrt(viscosity)) ** (2 / 3);
  const derivative = (areaSquared) =>
    dragScale * Math.max(0, 1 - Math.sqrt(areaSquared) / terminalRadius ** 2) ** (2 / 3);
  function reference(duration, count) {
    const dt = duration / count;
    let state = 0;
    for (let i = 0; i < count; i++) {
      const a = derivative(state);
      const b = derivative(state + (dt * a) / 2);
      const c = derivative(state + (dt * b) / 2);
      const d = derivative(state + dt * c);
      state += (dt * (a + 2 * b + 2 * c + d)) / 6;
    }
    return state ** 0.25;
  }
  world.advance(400);
  const fine = reference(20, 8192);
  const coarse = reference(20, 4096);
  const film = tracer.oilFilm(0);
  assert.ok(
    Math.abs(film.radius - fine) <= Math.abs(coarse - fine),
    `${film.radius} vs RK4 ${fine} (${coarse} coarse)`,
  );
  assert.ok(film.centreThickness > terminalThickness);
  assert.ok(Math.max(...film.centre.map(Math.abs)) < 1e-15);
  assert.ok(Math.abs(film.meanThickness * Math.PI * film.radius ** 2 - volume) <= 8 * Number.EPSILON * volume);
  const moment = [...tracer.particlesOf()].reduce((sum, { position, mass }) => {
    return sum + mass * (position[0] ** 2 + position[2] ** 2);
  }, 0);
  // The analytic radial moment is 2R²/5. Midpoint quantiles on a monotone function bound error by one stratum.
  assert.ok(Math.abs(moment / (mass * film.radius ** 2) - 0.4) <= 1 / 128);
  const snapshot = world.takeSnapshot();
  world.advance(1800);
  assert.ok(Math.abs(tracer.oilFilm(0).radius - terminalRadius) < 8 * Number.EPSILON * terminalRadius);
  assert.ok(Math.abs(tracer.oilFilm(0).centreThickness - terminalThickness) < 8 * Number.EPSILON * terminalThickness);
  assert.deepEqual(tracer.budget, { released: mass, water: 0, surface: mass, bed: 0 });
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(1800);
  assert.equal(world.hash(), hash);
});

test('SEA-15 yield resistance improves held-out terminal slick radii in the wax tank', (t) => {
  // Brönner et al. Tables 1–2. Densities and oscillatory rheometer readings drive the model.
  // The film observations were taken at 180 s. Group repeats by their stated experiment IDs:
  // WRD 11–13, 5% 14, 10% 8, 20% 15–17 and 30% 10.
  const observations = [
    [894, 0.36, 1.22, 1.28, 1.27],
    [894.1, 1.25, 1.21],
    [893.7, 0.46, 1.15],
    [893.1, 1.65, 0.77, 0.71, 0.79],
    [892.4, 13.6, 0.77],
  ];
  const volume = 0.004;
  const tracer = new TracerSolver();
  const oilSpills = observations.flatMap(([density, shear], group) =>
    [0, shear].map((yieldStress) => ({
      mass: volume * density,
      material: { density, floats: true, colour: [0.05, 0.03, 0.01] },
      position: [group * 8, yieldStress > 0 ? 0 : 8],
      spreadingCoefficient: 0,
      yieldStress,
      parcels: 8,
    })),
  );
  const world = new PhysicsWorld({ rate: { num: 2, den: 1 } }).add(tracer, { oilSpills, horizontalDiffusivity: 0 });
  world.advance(360);
  let baseline = 0;
  let corrected = 0;
  let count = 0;
  let worst = 1;
  for (const [group, [, , ...radii]] of observations.entries()) {
    const unyielded = tracer.oilFilm(2 * group).radius;
    const waxy = tracer.oilFilm(2 * group + 1).radius;
    for (const measured of radii) {
      baseline += Math.log(unyielded / measured) ** 2;
      corrected += Math.log(waxy / measured) ** 2;
      worst = Math.max(worst, measured / waxy, waxy / measured);
      count++;
    }
  }
  assert.ok(corrected < baseline, 'yield should reduce the RMS log radius error across all tank observations');
  t.diagnostic(
    `RMS log radius error ${Math.sqrt(baseline / count).toFixed(3)} → ${Math.sqrt(corrected / count).toFixed(3)}. Worst ratio ${worst.toFixed(2)}.`,
  );
});

test('SEA-15 wax and constant-rate oil releases validate their time and forcing bounds', () => {
  const release = { mass: 1, position: [0, 0], spreadingCoefficient: 0 };
  const add = (settings) => new PhysicsWorld().add(new TracerSolver(), { oilSpills: [{ ...release, ...settings }] });
  assert.throws(() => add({ yieldStress: -1 }), /nonnegative shear yield stress/);
  assert.throws(() => add({ yieldStress: 1, spreadingCoefficient: 0.001 }), /gravity-spreading law/);
  assert.throws(() => add({ yieldStress: 1, evaporation: {} }), /gravity-spreading law/);
  assert.throws(() => add({ yieldStress: 1, dispersion: {} }), /gravity-spreading law/);
  assert.throws(() => add({ releaseDuration: Infinity }), /nonnegative duration/);
  assert.throws(
    () => add({ releaseDuration: 1, yieldStress: 1, evaporation: {} }),
    /fed oil patch uses gravity spreading/,
  );
  assert.throws(() => add({ releaseDuration: 1, spreadingCoefficient: 0.001 }), /fed oil patch uses gravity spreading/);
});

test('SEA-15 a metered wax release predicts the held-out coherent radii and replays through pump shutoff', (t) => {
  // Brönner et al. (2018), Tables 1–2: three 20% blend repeats and the fractured 30% blend run.
  // Rheometer and density measurements drive the model. The 180 s radii only score the prediction.
  const blends = [
    { density: 893.1, shear: 1.65, radii: [0.77, 0.71, 0.79], thicknesses: [0.0054, 0.0065, 0.0051] },
    { density: 892.4, shear: 13.6, radii: [0.77], thicknesses: [0.0057] },
    // A second independent rheometry method for the same fractured run. The outcome is still one measurement.
    { density: 892.4, shear: 44.6, radii: [0.77], thicknesses: [0.0057] },
  ];
  const volume = 0.004;
  const duration = 120;
  const waterDensity = 1025;
  const rate = 4;
  const parcels = 32;
  const tracer = new TracerSolver();
  const oilSpills = blends.map(({ density, shear }, index) => ({
    mass: volume * density,
    material: { density, floats: true, colour: [0.05, 0.03, 0.01] },
    position: [index * 8, 0],
    spreadingCoefficient: 0,
    yieldStress: shear,
    releaseDuration: duration,
    parcels,
  }));
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    waterDensity,
    viscosity: 1e-6,
    horizontalDiffusivity: 0,
    oilSpills,
  });
  // Independently integrate the thickness over a disk in units of its visible radius (paper A11–A13).
  function profileIntegral(edge, intervals) {
    const dx = edge / intervals;
    const integrand = (x) => 2 * x * Math.exp(-((1.5 * x) ** 3.5));
    let sum = integrand(edge);
    for (let i = 1; i < intervals; i++) sum += (i % 2 === 0 ? 2 : 4) * integrand(i * dx);
    return (dx * sum) / 3;
  }
  const profileMean = profileIntegral(1, 2048);
  const profileError = Math.abs(profileIntegral(1, 1024) - profileMean);
  const mass = oilSpills.reduce((sum, spill) => sum + spill.mass, 0);
  world.advance((duration - 0.25) * rate);
  assert.ok(Math.abs(tracer.budget.surface - (mass * (duration - 0.25)) / duration) <= 64 * Number.EPSILON * mass);
  const before = tracer.oilFilm(0).radius;
  const snapshot = world.takeSnapshot();
  world.advance(duration * rate);
  assert.ok(tracer.oilFilm(0).radius >= before);
  assert.ok(tracer.oilFilm(0).radius - before < 0.001, 'the radius stays continuous when the pump stops');
  assert.ok(Math.abs(tracer.budget.surface - mass) <= 64 * Number.EPSILON * mass);
  world.advance(180 * rate);

  const totalExpectedMass = { released: mass, water: 0, surface: mass, bed: 0 };
  assert.deepEqual(tracer.budget, totalExpectedMass);
  const firstParcel = [...tracer.particlesOf()].find(
    ({ material }) => tracer.materialList[material].density === blends[0].density,
  );
  const firstFilm = tracer.oilFilm(0);
  const firstRadius =
    Math.hypot(firstParcel.position[0] - firstFilm.centre[0], firstParcel.position[2] - firstFilm.centre[1]) /
    firstFilm.radius;
  const firstBinMass = profileIntegral(firstRadius, 1024);
  assert.ok(Math.abs(firstBinMass / profileMean - 1 / parcels) < 2e-12);
  for (const [index, blend] of blends.entries()) {
    const film = tracer.oilFilm(index);
    // Brönner Eq. A7. At arrest the Bingham stress just balances the pressure at the centre.
    const head = (blend.density * 9.80665 * (waterDensity - blend.density)) / waterDensity;
    const arrestThickness = (2 * Math.sqrt(3) * blend.shear) / head;
    const radius = Math.sqrt(volume / (Math.PI * profileMean * arrestThickness));
    const tolerance = radius * (profileError / profileMean + 32 * Number.EPSILON);
    assert.ok(Math.abs(film.radius - radius) <= tolerance);
    assert.ok(Math.abs(film.centreThickness - arrestThickness) <= 32 * Number.EPSILON * arrestThickness);

    const mean = (samples) => samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
    const radiusMean = mean(blend.radii);
    const thicknessMean = mean(blend.thicknesses);
    const publishedRadius = Math.sqrt(volume / (Math.PI * 0.396 * arrestThickness));
    // Table 2 reports centimetres. Score every observed radius, including the fractured run,
    // against the same zero-fit coherent model within half a readout unit.
    assert.ok(Math.abs(film.radius - radiusMean) <= Math.abs(publishedRadius - radiusMean) + 0.005);
    if (blend.radii.length > 1) {
      const scatter = (samples, average) =>
        Math.sqrt(samples.reduce((sum, sample) => sum + (sample - average) ** 2, 0) / (samples.length - 1));
      // Scatter and half the 1 cm table readout step bound the mean-to-prediction comparison.
      assert.ok(Math.abs(film.radius - radiusMean) <= Math.hypot(scatter(blend.radii, radiusMean), 0.005));
      assert.ok(
        Math.abs(film.centreThickness - thicknessMean) <=
          Math.hypot(scatter(blend.thicknesses, thicknessMean), 0.00005),
      );
    }
    t.diagnostic(
      `Wax blend ${index === 0 ? 20 : 30}% at ${blend.shear} Pa: ${film.radius.toFixed(3)} m, measured ${radiusMean.toFixed(3)} m, published coherent law ${publishedRadius.toFixed(3)} m. Centre thickness ${(1000 * film.centreThickness).toFixed(2)} mm, measured ${(1000 * thicknessMean).toFixed(2)} mm.`,
    );
  }
  const fracturedRadius = blends[1].radii[0];
  const largestCoherentRadius = tracer.oilFilm(1).radius;
  const smallestCoherentRadius = tracer.oilFilm(2).radius;
  assert.ok(smallestCoherentRadius < largestCoherentRadius);
  t.diagnostic(
    `Fractured radius disagreement across the two rheometry methods and half a table unit: ${(
      fracturedRadius - 0.005 - largestCoherentRadius
    ).toFixed(3)} to ${(fracturedRadius + 0.005 - smallestCoherentRadius).toFixed(3)} m.`,
  );
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(180 * rate);
  assert.equal(world.hash(), hash);
});

test('SEA-15 constant-rate gravity spreading tracks the held-out MGO tank run through feed shutoff', (t) => {
  // Brönner et al. (2018), Table 1 and section 3: 2 L/min for 120 s, marine gas oil, experiment 18.
  const material = { density: 846, floats: true, colour: [0.05, 0.03, 0.01] };
  const volume = 0.004;
  const mass = volume * material.density;
  const releaseDuration = 120;
  const start = 0.25;
  const rate = 4;
  const waterDensity = 1025;
  const tracer = new TracerSolver();
  const batch = { mass, material, start, position: [0, 0], parcels: 32, spreadingCoefficient: 0 };
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    waterDensity,
    viscosity: 1e-6,
    horizontalDiffusivity: 0,
    oilSpills: [
      { ...batch, releaseDuration },
      { ...batch, position: [10, 0] },
    ],
  });
  world.advance(start * rate);
  assert.equal(tracer.budget.released, 0);
  assert.equal(tracer.oilFilm(0), undefined);
  assert.equal(tracer.oilFilm(1), undefined);
  const reducedGravity = (9.80665 * (waterDensity - material.density)) / waterDensity;
  // Maderich et al., Eqs. 27 and 30, use different prefactors for continuous and fixed-volume radial motion.
  const scale = ((reducedGravity * volume ** 2) / 1e-3) ** (1 / 6);
  const stoppedAt = 0.816 * scale * releaseDuration ** 0.25;
  const instantaneous = 1.06 * scale;
  const coastBias = (stoppedAt / instantaneous) ** 4;
  // Fig. 4, open circles, metres. Axes read to the nearest centimetre. These radii are not model inputs.
  const observations = [
    [30, 0.73],
    [60, 1.14],
    [90, 1.43],
    [120, 1.63],
    [180, 1.84],
    [240, 1.91],
  ];
  let baseline = 0;
  let fed = 0;
  let maxRelativeError = 0;
  let snapshot;
  for (const [time, observed] of observations) {
    world.advance((time + start) * rate);
    const film = tracer.oilFilm(0);
    const fraction = Math.min(1, time / releaseDuration);
    const expected =
      time <= releaseDuration
        ? stoppedAt * fraction ** (7 / 12)
        : instantaneous * (coastBias + time - releaseDuration) ** 0.25;
    assert.ok(Math.abs(film.radius - expected) < 64 * Number.EPSILON * expected);
    assert.ok(Math.abs(film.meanThickness * Math.PI * film.radius ** 2 - volume * fraction) < 1e-16);
    const released = mass * (1 + fraction);
    assert.ok(
      Math.abs(tracer.budget.released - released) < 64 * Number.EPSILON * released,
      `${tracer.budget.released} vs ${released} kg at ${time} s`,
    );
    assert.equal(tracer.budget.surface, tracer.budget.released);
    assert.equal(tracer.budget.water, 0);
    const batchRadius = tracer.oilFilm(1).radius;
    baseline += (batchRadius - observed) ** 2;
    fed += (film.radius - observed) ** 2;
    maxRelativeError = Math.max(maxRelativeError, Math.abs(film.radius - observed) / observed);
    if (time === 60) snapshot = world.takeSnapshot();
  }
  assert.ok(fed < baseline, 'the feed model must explain more of the observed radius history than an instant release');
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance((240 + start) * rate);
  assert.equal(world.hash(), hash);
  t.diagnostic(
    `RMS radius error ${Math.sqrt(baseline / observations.length).toFixed(3)} → ${Math.sqrt(fed / observations.length).toFixed(3)} m. Peak relative error ${(100 * maxRelativeError).toFixed(1)}%.`,
  );
});

test('SEA-15 a slick rides live wave height while dye follows submerged orbital flow across an origin cell', () => {
  const frequencies = new Float64Array([0.2, 0.4, 0.6]);
  const directions = new Float64Array([0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]);
  const energy = new Float64Array(12);
  energy[4] = 0.25 / (0.2 * Math.PI);
  const sea = new SpectralSea({ waves: { frequencies, directions, energy, depth: Infinity, density: 1025 } });
  const tracer = new TracerSolver();
  const dt = 1 / 60;
  const cellSize = 128;
  const stillLevel = 1.25;
  let x = -cellSize;
  let z = 0;
  let dx = x;
  let dy = stillLevel - 2;
  let dz = z;
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, cellSize })
    .add(tracer, {
      sea,
      cellSize,
      waterLevel: stillLevel,
      sources: [
        { material: 'oil', position: [x, 0, z], rate: 60, stop: dt },
        { material: 'dye', position: [dx, dy, dz], rate: 60, stop: dt },
      ],
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
    })
    .setCell('tracers', [1, 0, 0]);
  for (let step = 1; step <= 18; step++) {
    const time = step * dt;
    const { velocity } = sea.sample(x + cellSize, z, time);
    x += velocity[0] * dt;
    z += velocity[2] * dt;
    const y = stillLevel + sea.elevation(x + cellSize, z, time);
    const submerged = sea.water.sample(dx + cellSize, dy - stillLevel, dz, time).velocity;
    dx += submerged[0] * dt;
    dy += submerged[1] * dt;
    dz += submerged[2] * dt;
    world.advance(step);
    const particles = [...tracer.particlesOf()];
    assert.equal(particles.length, 2);
    assert.equal(particles[0].state, 'surface');
    assert.deepEqual(particles[0].position, [x, y, z]);
    assert.equal(particles[1].state, 'water');
    assert.deepEqual(particles[1].position, [dx, dy, dz]);
  }
  assert.notEqual(x, -cellSize);
  assert.equal(tracer.budget.surface, 1);
  assert.equal(tracer.budget.water, 1);
  const snapshot = world.takeSnapshot();
  world.advance(25);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(25);
  assert.equal(world.hash(), hash);

  const depthSpeed = 2;
  const crest = sea.elevation(0, 0, dt);
  const reflection = new TracerSolver();
  const secondWorld = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(reflection, {
    sea,
    water: { ...water, sample: () => ({ velocity: [0, depthSpeed, 0], density: 1025, temperature: 285 }) },
    sources: [{ material: 'dye', position: [0, crest - dt, 0], rate: 60, stop: dt }],
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
  });
  secondWorld.advance(1);
  const [parcel] = [...reflection.particlesOf()];
  assert.ok(Math.abs(parcel.position[1] - (crest - dt)) < 4 * Number.EPSILON);
  assert.equal(parcel.state, 'water');
});

test('SEA-15 dye follows the SEA-04 patch potential below a level surface', () => {
  const cells = 64;
  const spacing = 0.25;
  const k = (2 * Math.PI * 2) / (cells * spacing);
  const potential = 0.2;
  const wake = new WakeSolver();
  new PhysicsWorld().add(wake, {
    cells: [cells, cells],
    cellSize: spacing,
    sponge: 0,
    depth: Infinity,
    waterBelow: true,
    initial: (x) => [0, potential * Math.cos(k * x)],
  });
  const calm = {
    frequencies: Float64Array.from([0.1, 0.2]),
    directions: Float64Array.from([0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]),
    energy: new Float64Array(8),
    depth: Infinity,
    density: 1025,
  };
  // Pick a published depth layer and exact cell centres, where no interpolation error enters the potential gradient.
  const initial = [2.125, -0.5, -4.875];
  const dt = 1 / 60;
  const sample = (patches) => {
    const sea = new SpectralSea({ waves: calm, patches });
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      sea,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: 'dye', position: initial, rate: 60, stop: dt }],
    });
    world.advance(1);
    assert.equal(tracer.budget.water, 1);
    return [...tracer.particlesOf()][0].position;
  };
  const [x, y, z] = initial;
  const flow = potential * k * Math.exp(k * y);
  const moved = sample([wake]);
  const expected = [x - dt * flow * Math.sin(k * x), y + dt * flow * Math.cos(k * x), z];
  for (let axis = 0; axis < 3; axis++)
    assert.ok(Math.abs(moved[axis] - expected[axis]) < 64 * Number.EPSILON, `${moved} vs ${expected}`);
  assert.ok(moved[0] < x);
  assert.deepEqual(sample([]), initial);
});

test('SEA-15 an oil release conserves mass and expands through Fay’s three radial regimes', () => {
  const mass = 0.025;
  const oil = 870;
  const waterDensity = 1025;
  const nu = 1e-6;
  const strength = 0.0003;
  const gravity = 9.80665;
  const volume = mass / oil;
  const reducedG = gravity * (1 - oil / waterDensity);
  const positions = [0.25, -0.5];
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 64,
    waterDensity,
    viscosity: nu,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    oilSpills: [{ mass, position: positions, spreadingCoefficient: strength, parcels: 64 }],
  });
  // Fay 1971, Tables I and II. The times lie inside the indicated dominant regimes.
  const cases = [
    [0.5, (t) => 1.14 * (reducedG * volume * t * t) ** 0.25],
    [10, (t) => 1.45 * ((reducedG * volume * volume * t ** 1.5) / Math.sqrt(nu)) ** (1 / 6)],
    [40, (t) => 2.3 * ((strength * strength * t ** 3) / (waterDensity * waterDensity * nu)) ** 0.25],
  ];
  let saved;
  for (const [time, radius] of cases) {
    world.advance(time * 60);
    const particles = [...tracer.particlesOf()];
    assert.equal(particles.length, 64);
    assert.equal(tracer.budget.released, mass);
    assert.equal(tracer.budget.surface, mass);
    let squared = 0;
    for (const particle of particles) {
      assert.equal(particle.state, 'surface');
      squared += (particle.position[0] - positions[0]) ** 2 + (particle.position[2] - positions[1]) ** 2;
    }
    const equivalent = Math.sqrt((2 * squared) / particles.length);
    assert.ok(
      Math.abs(equivalent - radius(time)) < 2e-12 * radius(time),
      `${equivalent} vs ${radius(time)} at ${time} s`,
    );
    if (time === 10) saved = world.takeSnapshot();
  }
  const hash = world.hash();
  world.restoreSnapshot(saved.bytes);
  world.advance(40 * 60);
  assert.equal(world.hash(), hash);
});

test('SEA-15 a delayed oil spill keeps its slots and follows the current alongside an ordinary source', () => {
  const tracer = new TracerSolver();
  const dt = 1 / 60;
  const oilMass = 0.5;
  const flow = { ...water, sample: () => ({ velocity: [0.25, 0, -0.5], density: 1025, temperature: 280 }) };
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 3,
    water: flow,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    sources: [{ material: 'dye', position: [0, -1, 0], rate: 60, stop: dt }],
    oilSpills: [{ mass: oilMass, position: [4, 2], start: 1, spreadingCoefficient: 0, parcels: 2 }],
  });
  world.advance(60);
  assert.equal([...tracer.particlesOf()].length, 1);
  assert.equal(tracer.budget.surface, 0);
  world.advance(61);
  const particles = [...tracer.particlesOf()];
  const oil = particles.filter((parcel) => parcel.state === 'surface');
  assert.equal(oil.length, 2);
  assert.equal(oil[0].mass + oil[1].mass, oilMass);
  assert.equal(tracer.budget.water, 1);
  const centre = (axis) => (oil[0].position[axis] + oil[1].position[axis]) / 2;
  assert.ok(Math.abs(centre(0) - (4 + 0.25 * dt)) < 8 * Number.EPSILON);
  assert.ok(Math.abs(centre(2) - (2 - 0.5 * dt)) < 8 * Number.EPSILON);
});

test('SEA-15 Fingas evaporation preserves water and dry oil balances and replays both curve families', () => {
  const makeWorld = (model, extra = {}) => {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 1, den: 1 } }).add(tracer, {
      capacity: 2,
      oilSpills: [
        {
          mass: 1,
          position: [0, 0],
          spreadingCoefficient: 0,
          parcels: 2,
          fingasEvaporation: { model, temperature: 298.15, distilledMassFractionAt180C: 0.2 },
          ...extra,
        },
      ],
    });
    return { world, tracer };
  };
  for (const model of ['fingas-log', 'fingas-sqrt']) {
    const { world, tracer } = makeWorld(model);
    world.advance(30);
    if (model === 'fingas-log') assert.equal(tracer.evaporatedMass, 0);
    const snapshot = world.takeSnapshot();
    world.advance(180);
    const expected =
      model === 'fingas-log'
        ? ((0.165 * 20 + 0.045 * 10) * Math.log(3)) / 100
        : ((0.0254 * 20 + 0.01 * 10) * Math.sqrt(3)) / 100;
    assert.ok(Math.abs(tracer.evaporatedMass - expected) < 16 * Number.EPSILON);
    assert.ok(Math.abs(tracer.budget.surface + tracer.evaporatedMass - 1) < 16 * Number.EPSILON);
    assert.deepEqual([tracer.budget.released, tracer.budget.water, tracer.budget.bed], [1, 0, 0]);
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    world.advance(180);
    assert.equal(world.hash(), hash);
  }
  assert.throws(() => makeWorld('fingas'), /Choose fingas-log or fingas-sqrt/);
  assert.throws(
    () => makeWorld('fingas-log', { evaporation: { massTransferCoefficient: 0 } }),
    /Use evaporation or fingasEvaporation/,
  );
});

test('SEA-15 Fingas evaporation reduces the held-out Sierra field sample error against Fay exposure', (t) => {
  // SINTEF, OCS MMS 2005-020 Task 7, §5.1 and Tables 5.2, 5.4 and 5.5.
  // The weathered, de-watered Sierra slick samples are held out. Distillation and wind are separate inputs.
  const observations = [
    [0.4, 0.036],
    [0.7, 0.041],
    [0.9, 0.06],
    [3.1, 0.119],
    [7.2, 0.125],
  ];
  const temperature = 288.15; // Fig. 5.1 models both trials at 15 °C.
  const density = 893;
  const mass = 25 * density;
  const material = { density, floats: true, colour: [0.1, 0.1, 0.1] };
  // Table 5.5 gives 13.83 vol% at 180 °C, between 8 vol%/7 wt% and 15 vol%/13 wt% from lab topping.
  const distilledMassFractionAt180C = 0.07 + ((0.1383 - 0.08) / (0.15 - 0.08)) * (0.13 - 0.07);

  // Stiver–Mackay comparison. Linearize the separately measured volatile part of the true boiling curve
  // through the 240 °C cut, using every tabulated point in the first quarter of distilled volume.
  const cuts = [
    [0.0143, 65],
    [0.0304, 90],
    [0.0957, 150],
    [0.1383, 180],
    [0.2449, 240],
  ];
  const meanCut = cuts.reduce((sum, [fraction]) => sum + fraction, 0) / cuts.length;
  const meanTemperature = cuts.reduce((sum, [, celsius]) => sum + celsius + 273.15, 0) / cuts.length;
  const covariance = cuts.reduce(
    (sum, [fraction, c]) => sum + (fraction - meanCut) * (c + 273.15 - meanTemperature),
    0,
  );
  const spread = cuts.reduce((sum, [fraction]) => sum + (fraction - meanCut) ** 2, 0);
  const distillationSlope = covariance / spread;
  const initialBoilingPoint = meanTemperature - distillationSlope * meanCut;
  const windByHalfHour = [5.6, 6.1, 5.6, 5.6, 5.6, 5.2, 4.7, 4.7, 4.2, 3.8, 3.3, 2.3, 1.4, 2.3, 2.3];
  const meanWind = windByHalfHour.reduce((sum, value) => sum + value, 0) / windByHalfHour.length;
  // Mackay et al., 1980, chapter 3. Transfer in m/s for its reference 100 m slick and cumene vapour.
  const massTransferCoefficient = 0.0015 * meanWind ** 0.78;
  const cases = [
    { fingasEvaporation: { model: 'fingas-log', temperature, distilledMassFractionAt180C } },
    { evaporation: { temperature, initialBoilingPoint, distillationSlope, massTransferCoefficient } },
  ].map((model) => {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 1, den: 1 } }).add(tracer, {
      capacity: 2,
      horizontalDiffusivity: 0,
      oilSpills: [{ mass, material, position: [0, 0], spreadingCoefficient: 0, parcels: 2, ...model }],
    });
    return { world, tracer };
  });
  let fingasSquared = 0;
  let exposureSquared = 0;
  for (const [hours, measured] of observations) {
    const [estimated, fromArea] = cases.map(({ world, tracer }) => {
      world.advance(Math.round(hours * 3600));
      return tracer.evaporatedMass / mass;
    });
    fingasSquared += (estimated - measured) ** 2;
    exposureSquared += (fromArea - measured) ** 2;
    t.diagnostic(
      `${hours} h: ${[estimated, fromArea, measured].map((value) => (100 * value).toFixed(2)).join(' / ')} wt% (Fingas / exposure / sample).`,
    );
  }
  const rms = (squared) => (100 * Math.sqrt(squared / observations.length)).toFixed(2);
  t.diagnostic(`Sierra field residue RMS: ${rms(fingasSquared)} / ${rms(exposureSquared)} percentage points.`);
  assert.ok(fingasSquared < exposureSquared);
});

test('SEA-15 evaporation integrates the spreading area and conserves released, liquid and vapour mass', () => {
  const mass = 0.025;
  const volume = mass / 870;
  const buoyancy = 9.80665 * (1 - 870 / 1025);
  const tension = 0.0003;
  const evaporation = {
    temperature: 290,
    initialBoilingPoint: 400,
    distillationSlope: 650,
    massTransferCoefficient: 0.003,
  };
  const expected = (age) => {
    // Integrate the published radius curves by midpoint quadrature, independently of the solver's analytic area integral.
    const width = age / 32_768;
    let area = 0;
    for (let i = 0; i < 32_768; i++) {
      const t = (i + 0.5) * width;
      const inertial = 1.14 * (buoyancy * volume * t ** 2) ** 0.25;
      const viscous = 1.45 * ((buoyancy * volume ** 2 * t ** 1.5) / 1e-3) ** (1 / 6);
      const surface = 2.3 * ((tension ** 2 * t ** 3) / (1025 ** 2 * 1e-6)) ** 0.25;
      area += Math.max(Math.min(inertial, viscous), surface) ** 2;
    }
    const theta = (evaporation.massTransferCoefficient * Math.PI * area * width) / volume;
    const gradient = (10.3 * evaporation.distillationSlope) / evaporation.temperature;
    return (
      (mass *
        Math.log1p(
          gradient * theta * Math.exp(6.3 - (10.3 * evaporation.initialBoilingPoint) / evaporation.temperature),
        )) /
      gradient
    );
  };
  const start = 0.25;
  const times = [0.8, 10.3, 40.3]; // One age in each Fay regime, at clock times common to both rates.
  const reference = times.map((time) => expected(time - start));
  const coarse = [];
  for (const rate of [30, 60]) {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
      capacity: 8,
      oilSpills: [{ mass, position: [0, 0], start, spreadingCoefficient: tension, parcels: 8, evaporation }],
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
    });
    world.advance(Math.floor(start * rate));
    assert.equal(tracer.evaporatedMass, 0);
    assert.equal(tracer.budget.released, 0);
    let save;
    for (const [i, time] of times.entries()) {
      world.advance(Math.round(time * rate));
      const want = reference[i];
      assert.ok(Math.abs(tracer.evaporatedMass - want) < 2e-10, `${tracer.evaporatedMass} vs ${want} kg`);
      if (rate === 30) coarse.push(tracer.evaporatedMass);
      else assert.equal(tracer.evaporatedMass, coarse[i]);
      const { released, surface } = tracer.budget;
      const parcelMass = [...tracer.particlesOf()].reduce((sum, p) => sum + p.mass, 0);
      assert.equal(released, mass);
      assert.ok(Math.abs(surface + tracer.evaporatedMass - released) < 1e-15);
      assert.ok(Math.abs(surface - parcelMass) < 1e-15);
      if (i === 1) save = world.takeSnapshot();
    }
    const hash = world.hash();
    world.restoreSnapshot(save.bytes);
    world.advance(Math.round(times.at(-1) * rate));
    assert.equal(world.hash(), hash);
  }
});

test('SEA-15 fixed-area exposure agrees with independent 0 °C Norman Wells evaporation measurements', (t) => {
  // Stiver and Mackay (EE-49, 1983). Fit the boiling curve to the 12 Norman Wells markers in Fig. 9.
  // The evaporation measurements in Fig. 12 were collected at 0 °C, outside the 22 °C rate regression.
  const evaporation = {
    temperature: 273.15,
    initialBoilingPoint: 380.03,
    distillationSlope: 463.83,
    massTransferCoefficient: 0.01,
    referenceThickness: 1e-5,
  };
  const measured = [
    [560, 0.0791],
    [1490, 0.1243],
    [4210, 0.1795],
    [9370, 0.2291],
    [13240, 0.249],
    [20660, 0.2774],
    [32280, 0.299],
  ];
  const mass = 0.025;
  const rate = 60;
  const exposureRate = evaporation.massTransferCoefficient / evaporation.referenceThickness;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 4,
    oilSpills: [{ mass, position: [0, 0], spreadingCoefficient: 0, parcels: 4, evaporation }],
    horizontalDiffusivity: 0,
  });
  const slope = (10.3 * evaporation.distillationSlope) / evaporation.temperature;
  let maximumError = 0;
  for (const [exposure, fraction] of measured) {
    world.advance(Math.round((exposure / exposureRate) * rate));
    // The distillation fit residual plus plot reading uncertainty is ≤4.3 K. The largest effect
    // on evaporated fraction is that error divided by the distillation slope (Eq. 13).
    // Fig. 12 reading adds 0.001 in fraction and up to 75 in exposure, plus half a tick.
    const exposureError = 75 + exposureRate / (2 * rate);
    const bound = 4.3 / evaporation.distillationSlope + 0.001 + Math.log(exposure / (exposure - exposureError)) / slope;
    const predicted = tracer.evaporatedMass / mass;
    const error = Math.abs(predicted - fraction);
    assert.ok(error <= bound, `exposure ${exposure}: ${predicted} vs ${fraction} ± ${bound}`);
    assert.ok(Math.abs(tracer.budget.surface + tracer.evaporatedMass - mass) < 1e-15);
    maximumError = Math.max(maximumError, error);
  }
  t.diagnostic(`Peak evaporation error ${(100 * maximumError).toFixed(2)} percentage points.`);
});

test('SEA-15 fixed evaporative exposure requires a finite positive reference thickness', () => {
  for (const referenceThickness of [0, -1e-5, NaN, Infinity]) {
    const tracer = new TracerSolver();
    const evaporation = {
      temperature: 273.15,
      initialBoilingPoint: 380,
      distillationSlope: 460,
      massTransferCoefficient: 0.01,
      referenceThickness,
    };
    assert.throws(
      () =>
        new PhysicsWorld().add(tracer, {
          capacity: 2,
          oilSpills: [{ mass: 0.025, position: [0, 0], spreadingCoefficient: 0, parcels: 2, evaporation }],
        }),
      /positive finite referenceThickness/,
    );
  }
});

test('SEA-15 submerged source components lose only their own mass and replay the biodegradation ledger', () => {
  const dt = 1 / 60;
  const material = { density: 1025, colour: [0.03, 0.03, 0.02] };
  const source = { material, position: [0, -0.5, 0], rate: 60, stop: dt };
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 3,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    sources: [{ ...source, biodegradationHalfLife: 0.5 }, { ...source, biodegradationHalfLife: 1 }, source],
  });
  world.advance(12);
  const checkpoint = world.takeSnapshot();
  world.advance(30);
  const masses = [...tracer.particlesOf()].map(({ mass }) => mass);
  assert.ok(Math.abs(masses[0] - 0.5) < 64 * Number.EPSILON);
  assert.ok(Math.abs(masses[1] - Math.SQRT1_2) < 64 * Number.EPSILON);
  assert.equal(masses[2], 1);
  assert.equal(tracer.budget.released, 3);
  assert.ok(Math.abs(tracer.budget.water + tracer.biodegradedMass - 3) < 64 * Number.EPSILON);
  assert.ok(Math.abs(tracer.budget.water - masses.reduce((sum, mass) => sum + mass, 0)) < 64 * Number.EPSILON);
  const end = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  world.advance(30);
  assert.deepEqual(world.takeSnapshot().bytes, end.bytes);
  for (const invalid of [0, -1, Infinity, NaN]) {
    assert.throws(
      () => new PhysicsWorld().add(new TracerSolver(), { sources: [{ ...source, biodegradationHalfLife: invalid }] }),
      { code: 'unsupported', message: /positive finite half-life/ },
    );
  }
  assert.throws(
    () =>
      new PhysicsWorld().add(new TracerSolver(), {
        sources: [{ ...source, material: 'oil', biodegradationHalfLife: 0.5 }],
      }),
    { code: 'unsupported', message: /submerged source/ },
  );
});

test('SEA-15 Arctic oil components improve three held-out October biodegradation observations', (t) => {
  // McFarlin et al. (2018), Table 1, September collection calibration. Least squares on 16%,
  // 29% and 36% loss at days 5, 10 and 28 gives a 0.37521884 decaying fraction and 0.12861086 d^-1.
  // The reference is the paper's September rate with one decaying fraction and the measured initial mass.
  const fraction = 0.37521884;
  const componentRate = 0.12861086;
  const publishedRate = 0.01;
  const secondsPerDay = 86400;
  const outcome = [
    [5, 0.16, 0.046],
    [10, 0.28, 0.031],
    [28, 0.41, 0.0002],
  ];
  const material = { density: 1025, colour: [0.03, 0.03, 0.02] };
  const advance = (days, reactive, rate) => {
    const tracer = new TracerSolver();
    const source = {
      material,
      position: [0, -0.5, 0],
      stop: 1,
      rate: reactive,
      biodegradationHalfLife: (Math.LN2 * secondsPerDay) / rate,
    };
    new PhysicsWorld().add(tracer, {
      capacity: reactive < 1 ? 2 : 1,
      particleMass: reactive,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: reactive < 1 ? [source, { ...source, rate: 1 - reactive, biodegradationHalfLife: undefined }] : [source],
    });
    // Isolate the exact laboratory reaction at the measured sample ages without 145 million transport ticks.
    tracer.step({ tick: 0, level: 0, seed: 0, inputs: new Map(), cell: [0, 0, 0] }, days * secondsPerDay);
    assert.equal(tracer.budget.released, 1);
    assert.ok(Math.abs(tracer.budget.water + tracer.biodegradedMass - 1) < 8 * Number.EPSILON);
    return tracer.biodegradedMass;
  };
  for (const [age, measured, scatter] of outcome) {
    const estimated = advance(age, fraction, componentRate);
    const reference = advance(age, 1, publishedRate);
    const error = Math.abs(estimated - measured);
    const publishedError = Math.abs(reference - measured);
    assert.ok(error < publishedError, `day ${age}: ${estimated} vs one component ${reference}, measured ${measured}`);
    if (age < 28) assert.ok(error <= scatter);
    t.diagnostic(JSON.stringify({ age, measured, scatter, estimated, reference }));
  }
});

test('SEA-15 soluble oil exchanges with finite water and biodegrades with the two-compartment exact solution', () => {
  const mass = 2;
  const density = 800;
  const soluteMass = 0.25 * mass;
  const rate = 20;
  const kineticRate = 0.4;
  const waterVolume = 0.01;
  const transferArea = 0.5;
  const transferVelocity = (kineticRate * waterVolume) / transferArea;
  const partition = waterVolume / (mass / density);
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 4,
    oilSpills: [
      {
        mass,
        material: { density, floats: true, colour: [0.1, 0.1, 0] },
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: 4,
        dissolution: {
          waterVolume,
          transferArea,
          solutes: [
            {
              massFraction: 0.25,
              oilWaterPartition: partition,
              transferVelocity,
              biodegradationHalfLife: Math.LN2 / kineticRate,
            },
            { massFraction: 0.1, oilWaterPartition: partition, transferVelocity },
          ],
        },
      },
    ],
  });
  const check = (age) => {
    world.advance(age * rate);
    const root = Math.sqrt(5);
    const slow = Math.exp((-kineticRate * (3 - root) * age) / 2);
    const fast = Math.exp((-kineticRate * (3 + root) * age) / 2);
    const dissolved = (soluteMass * (slow - fast)) / root;
    const surface = 0.5 * soluteMass * ((1 + 1 / root) * slow + (1 - 1 / root) * fast);
    const biodegraded = soluteMass - surface - dissolved;
    const stable = 0.05 * mass * -Math.expm1(-2 * kineticRate * age);
    assert.ok(Math.abs(tracer.oilSolute(0, 0).dissolved - dissolved) < 5e-13);
    assert.ok(Math.abs(tracer.oilSolute(0, 0).biodegraded - biodegraded) < 5e-13);
    assert.ok(Math.abs(tracer.oilSolute(0, 1).dissolved - stable) < 5e-13);
    assert.equal(tracer.oilSolute(0, 1).biodegraded, 0);
    assert.equal(tracer.oilSolute(0, 2), undefined);
    assert.ok(Math.abs(tracer.budget.water - dissolved - stable) < 5e-13);
    assert.ok(Math.abs(tracer.budget.surface - (mass - dissolved - stable - biodegraded)) < 5e-13);
    assert.ok(Math.abs(tracer.biodegradedMass - biodegraded) < 5e-13);
    const film = tracer.oilFilm(0);
    assert.ok(Math.abs(film.meanThickness * Math.PI * film.radius ** 2 * density - tracer.budget.surface) < 5e-13);
  };
  check(2);
  const snapshot = world.takeSnapshot();
  check(8);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  check(8);
  assert.equal(world.hash(), hash);
});

test('SEA-15 a flow-through oil pool separates exported mass from biodegradation through replay', () => {
  const tracer = new TracerSolver();
  const rate = 8;
  const spill = {
    mass: 500,
    material: { density: 1000, floats: true, colour: [0.1, 0.1, 0] },
    spreadingCoefficient: 0,
    parcels: 2,
  };
  const solute = { massFraction: 0.2, oilWaterPartition: 2 / 3, transferVelocity: 1 };
  const pool = { waterVolume: 0.5, transferArea: 1 };
  const oilSpills = [
    {
      ...spill,
      position: [0, 0],
      dissolution: {
        ...pool,
        waterFlowRate: 0.5,
        solutes: [{ ...solute, biodegradationHalfLife: Math.LN2 }],
      },
    },
    { ...spill, position: [100, 0], dissolution: { ...pool, solutes: [solute] } },
  ];
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 4,
    horizontalDiffusivity: 0,
    oilSpills,
  });
  const check = (age) => {
    world.advance(age * rate);
    // The through-flow test has W' = 3O - 4W, O' = 2W - 3O and roots -1 and -6.
    const slow = Math.exp(-age);
    const fast = Math.exp(-6 * age);
    const dissolved = 60 * (slow - fast);
    const oil = 60 * slow + 40 * fast;
    const eachSink = (100 - oil - dissolved) / 2;
    const closed = 60 * -Math.expm1(-5 * age);
    const tolerance = 128 * Number.EPSILON * 1000;
    const open = tracer.oilSolute(0, 0);
    assert.ok(Math.abs(open.dissolved - dissolved) < tolerance);
    assert.ok(Math.abs(open.biodegraded - eachSink) < tolerance);
    assert.ok(Math.abs(open.flushed - eachSink) < tolerance);
    assert.ok(Math.abs(tracer.oilSolute(1, 0).dissolved - closed) < tolerance);
    assert.equal(tracer.oilSolute(1, 0).flushed, undefined);
    const { released, surface, water, bed } = tracer.budget;
    assert.equal(released, 1000);
    assert.ok(Math.abs(water - dissolved - closed) < tolerance);
    assert.ok(
      Math.abs(released - (surface + water + bed + tracer.flushedOilMass + tracer.biodegradedMass)) < tolerance,
    );
    assert.equal(open.flushed, tracer.flushedOilMass);
    assert.equal(open.biodegraded, tracer.biodegradedMass);
  };
  check(0.5);
  const snapshot = world.takeSnapshot();
  check(2);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  check(2);
  assert.equal(world.hash(), hash);

  oilSpills[0].dissolution.waterFlowRate = -0.5;
  assert.throws(
    () => new PhysicsWorld().add(new TracerSolver(), { oilSpills }),
    (error) => error.code === 'unsupported' && /non-negative water flow/.test(error.message),
  );
});

test('SEA-15 one soluble oil component can evaporate, flush and biodegrade with an exact mass balance', () => {
  const duration = 2;
  const rate = 8;
  const mass = 500;
  const solubleMass = 100;
  const tracer = new TracerSolver();
  const solute = {
    massFraction: solubleMass / mass,
    oilWaterPartition: 1,
    transferVelocity: 1,
    oilAirTransferVelocity: 0.5,
    biodegradationHalfLife: 4 * Math.LN2,
  };
  const oilSpills = [
    {
      mass,
      material: { density: 1000, floats: true, colour: [0.1, 0.1, 0] },
      position: [0, 0],
      spreadingCoefficient: 0,
      parcels: 2,
      dissolution: { waterVolume: 0.5, waterFlowRate: 0.375, transferArea: 1, solutes: [solute] },
    },
  ];
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 2,
    horizontalDiffusivity: 0,
    oilSpills,
  });
  const check = (age) => {
    world.advance(age * rate);
    // O' = 2W - 3O and W' = 2O - 3W. Their sum and difference have rates -1 and -5.
    const slow = Math.exp(-age);
    const fast = Math.exp(-5 * age);
    const oilRemaining = (solubleMass / 2) * (slow + fast);
    const dissolved = (solubleMass / 2) * (slow - fast);
    const vapour = (solubleMass / 2) * (-Math.expm1(-age) - Math.expm1(-5 * age) / 5);
    const out = solubleMass - oilRemaining - dissolved - vapour;
    const result = tracer.oilSolute(0, 0);
    const tolerance = 128 * Number.EPSILON * mass;
    assert.ok(Math.abs(result.dissolved - dissolved) <= tolerance);
    assert.ok(Math.abs(result.evaporated - vapour) <= tolerance);
    assert.ok(Math.abs(result.flushed - 0.75 * out) <= tolerance);
    assert.ok(Math.abs(result.biodegraded - 0.25 * out) <= tolerance);
    const { released, surface, water, bed } = tracer.budget;
    assert.equal(released, mass);
    assert.equal(tracer.evaporatedMass, result.evaporated);
    assert.ok(Math.abs(surface - (mass - solubleMass + oilRemaining)) <= tolerance);
    assert.ok(
      Math.abs(
        released - (surface + water + bed + tracer.evaporatedMass + tracer.flushedOilMass + tracer.biodegradedMass),
      ) <= tolerance,
    );
  };
  check(0.5);
  const snapshot = world.takeSnapshot();
  check(duration);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  check(duration);
  assert.equal(world.hash(), hash);

  solute.oilAirTransferVelocity = -0.5;
  assert.throws(
    () => new PhysicsWorld().add(new TracerSolver(), { oilSpills }),
    (error) => error.code === 'unsupported' && /non-negative finite oil-side transfer/.test(error.message),
  );
});

test('SEA-15 open water volatilizes a dissolved constituent alongside the oil interface, flush and decay', () => {
  const rate = 8;
  const mass = 500;
  const solubleMass = 100;
  const waterAirArea = 0.75;
  const solute = {
    massFraction: solubleMass / mass,
    oilWaterPartition: 1,
    transferVelocity: 1,
    waterAirTransferVelocity: 1 / 6,
    biodegradationHalfLife: 4 * Math.LN2,
  };
  const dissolution = { waterVolume: 0.5, waterFlowRate: 0.25, transferArea: 1, waterAirArea, solutes: [solute] };
  const oilSpill = {
    mass,
    material: { density: 1000, floats: true, colour: [0.1, 0.1, 0] },
    position: [0, 0],
    spreadingCoefficient: 0,
    parcels: 2,
    dissolution,
  };
  const checkInput = (options) =>
    assert.throws(
      () => new PhysicsWorld().add(new TracerSolver(), { oilSpills: [{ ...oilSpill, dissolution: options }] }),
      (error) => error.code === 'unsupported' && /positive exposed water area/.test(error.message),
    );
  checkInput({ ...dissolution, waterAirArea: undefined });
  checkInput({ ...dissolution, solutes: [{ ...solute, waterAirTransferVelocity: -0.1 }] });
  assert.throws(
    () =>
      new PhysicsWorld().add(new TracerSolver(), {
        oilSpills: [{ ...oilSpill, dissolution: { ...dissolution, solutes: [null] } }],
      }),
    (error) => error.code === 'unsupported' && /at least one solute/.test(error.message),
  );

  for (const oilAirTransferVelocity of [0, 0.5]) {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
      capacity: 2,
      horizontalDiffusivity: 0,
      oilSpills: [{ ...oilSpill, dissolution: { ...dissolution, solutes: [{ ...solute, oilAirTransferVelocity }] } }],
    });
    function sample(time) {
      world.advance(time * rate);
      // 2 s⁻¹ exchange in each direction. Water loses 1 s⁻¹, divided 1/2, 1/4 and 1/4 among
      // flushing, biodegradation and volatilization. The optional oil surface also loses 1 s⁻¹.
      const oilExit = 2 + 2 * oilAirTransferVelocity;
      const shift = (oilExit + 3) / 2;
      const delta = shift - oilExit;
      const root = Math.hypot(delta, 2);
      const slow = shift - root;
      const fast = shift + root;
      const slowWeight = Math.exp(-slow * time);
      const fastWeight = Math.exp(-fast * time);
      const slowIntegral = -Math.expm1(-slow * time) / slow;
      const fastIntegral = -Math.expm1(-fast * time) / fast;
      const dissolved = (solubleMass * (slowWeight - fastWeight)) / root;
      const totalWaterLoss = (solubleMass * (slowIntegral - fastIntegral)) / root;
      const vapourFromOil =
        solubleMass * oilAirTransferVelocity * ((1 + delta / root) * slowIntegral + (1 - delta / root) * fastIntegral);
      const accepted = tracer.oilSolute(0, 0);
      const tolerance = 128 * Number.EPSILON * mass;
      assert.ok(Math.abs(accepted.dissolved - dissolved) <= tolerance);
      assert.ok(Math.abs(accepted.flushed - totalWaterLoss / 2) <= tolerance);
      assert.ok(Math.abs(accepted.biodegraded - totalWaterLoss / 4) <= tolerance);
      assert.ok(Math.abs(accepted.evaporated - (vapourFromOil + totalWaterLoss / 4)) <= tolerance);
      assert.equal(tracer.evaporatedMass, accepted.evaporated);
      const { surface, water, bed } = tracer.budget;
      assert.ok(
        Math.abs(mass - surface - water - bed - accepted.flushed - accepted.evaporated - accepted.biodegraded) <=
          tolerance,
      );
    }
    sample(0.5);
    const saved = world.takeSnapshot();
    sample(2);
    const accepted = world.hash();
    world.restoreSnapshot(saved.bytes);
    sample(2);
    assert.equal(world.hash(), accepted);
  }
});

test('SEA-15 naphthalene dissolution matches the published error on held-out stirred chambers', (t) => {
  // Payne et al. (1984), Volume I, Figs. 5-25 and 5-31. Approximate readings of Kovat 1185
  // markers in hours and micrograms per litre. Use only markers distinguishable from other compounds.
  // Input geometry and material rates come separately from Tables 5-18 and 5-24.
  const chambers = [
    {
      temperature: 3,
      oilWaterPartition: 5570,
      oilAirCmPerHour: 0.0009807,
      publishedModes: [0.09524, 0.002966, 0.06341],
      readings: [
        [10, 12.1],
        [19, 24.2],
        [24, 20.4],
        [48, 24.2],
        [288, 8.9],
      ],
    },
    {
      temperature: 19,
      oilWaterPartition: 6800,
      oilAirCmPerHour: 0.004474,
      publishedModes: [0.09434, 0.01342, 0.06341],
      readings: [
        [6, 12.3],
        [12, 14.1],
        [24, 3.1],
        [46, 1.6],
        [70, 0.2],
      ],
    },
  ];
  const waterVolume = 0.03;
  const oilVolume = 0.0002;
  const oilDensity = 880;
  const area = 0.0617;
  const secondsPerHour = 3600;
  const toMetresPerSecond = 0.01 / secondsPerHour;
  const mass = oilVolume * oilDensity;
  // Table 8-4's same-lab triplicate naphthalene FID-GC analysis has 7% CV.
  // This is the analytical scatter only. The chamber runs have no physical replicate bars.
  const analyticalCv = 0.07;
  const chartReadout = 0.25;
  for (const { temperature, oilWaterPartition, oilAirCmPerHour, publishedModes, readings } of chambers) {
    const tracer = new TracerSolver();
    new PhysicsWorld().add(tracer, {
      capacity: 2,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      oilSpills: [
        {
          mass,
          material: { density: oilDensity, floats: true, colour: [0.1, 0.1, 0.1] },
          position: [0, 0],
          spreadingCoefficient: 0,
          parcels: 2,
          dissolution: {
            waterVolume,
            transferArea: area,
            solutes: [
              {
                massFraction: 520e-6,
                oilWaterPartition,
                transferVelocity: 2.999 * toMetresPerSecond,
                oilAirTransferVelocity: oilAirCmPerHour * toMetresPerSecond,
              },
            ],
          },
        },
      ],
    });
    const [amplitude, slowDecay, fastDecay] = publishedModes;
    const step = { tick: 0, level: 0, seed: 0, inputs: new Map(), cell: [0, 0, 0] };
    let solverError = 0;
    let publishedError = 0;
    let outsideScatter = 0;
    for (const [hour, measured] of readings) {
      for (; step.tick < hour; step.tick++) tracer.step(step, secondsPerHour);
      const predicted = (1e6 * tracer.oilSolute(0, 0).dissolved) / waterVolume;
      // Eq. 5.1, with reported modes and amplitudes, converted to micrograms per litre.
      const published = 1e3 * amplitude * (Math.exp(-slowDecay * hour) - Math.exp(-fastDecay * hour));
      const scatter = analyticalCv * measured + chartReadout;
      const error = Math.abs(predicted - measured);
      outsideScatter += Number(error > scatter);
      solverError += error ** 2;
      publishedError += (published - measured) ** 2;
      const excessError = (value) => Math.max(0, Math.abs(value - measured) - scatter);
      assert.ok(excessError(predicted) <= excessError(published));
      const { released, surface, water, bed } = tracer.budget;
      assert.ok(Math.abs(released - surface - water - bed - tracer.evaporatedMass) <= 64 * Number.EPSILON * mass);
    }
    assert.ok(solverError <= publishedError);
    const rms = (value) => Math.sqrt(value / readings.length).toFixed(2);
    t.diagnostic(
      `${temperature} °C: ${rms(solverError)} vs ${rms(publishedError)} µg/L RMS, ${outsideScatter}/${readings.length} outside analytical and chart scatter.`,
    );
  }
});

test('SEA-15 dissolution on the expanding Fay footprint is invariant to tick partition', () => {
  function released(rate) {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
      capacity: 2,
      oilSpills: [
        {
          mass: 0.5,
          position: [0, 0],
          start: 0.035,
          spreadingCoefficient: 0.03,
          parcels: 2,
          dissolution: {
            waterVolume: 0.001,
            solutes: [{ massFraction: 0.3, oilWaterPartition: 2, transferVelocity: 0.0002 }],
          },
        },
      ],
    });
    world.advance(2 * rate);
    const dissolved = tracer.oilSolute(0, 0).dissolved;
    assert.ok(dissolved > 0 && dissolved < 0.15);
    assert.ok(Math.abs(tracer.budget.surface + tracer.budget.water - 0.5) < 1e-15);
    return dissolved;
  }
  assert.ok(Math.abs(released(20) - released(64)) < 5e-15);
});

test('SEA-15 finite-film partition predicts measured naphthalene in independently assayed Kuwait seawater', (t) => {
  // Ali (1994), Table 3.12: 7.9 g oil, 850 mL water, 3950 µg naphthalene initially in the oil.
  // The exchange area and exposure come from the §2.4.2 preparation, not the GC-MS water result.
  const mass = 7.9e-3;
  const density = 878;
  const initialNaphthalene = 3950e-9;
  // The ideal dilute mixture uses independent subcooled liquid solubility from Rojo-Nieto et al.,
  // Table 1, and molecular weights of 128.17 and 210 g/mol for naphthalene and Kuwaiti Export oil.
  const liquidSolubility = 0.098929754;
  const partition = (density * 128.17) / (liquidSolubility * 210);
  const tracer = new TracerSolver();
  // One simulated second is one lab hour. Use the midpoint of Ghoshal et al.'s independent
  // BBL crude exchange velocity range 7–12 × 10⁻⁴ cm/s. The 24 h result is near equilibrium.
  const world = new PhysicsWorld({ rate: { num: 20, den: 1 } }).add(tracer, {
    capacity: 4,
    oilSpills: [
      {
        mass,
        material: { density, floats: true, colour: [0.1, 0.1, 0] },
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: 4,
        dissolution: {
          waterVolume: 0.00085,
          transferArea: 0.00654,
          solutes: [
            { massFraction: initialNaphthalene / mass, oilWaterPartition: partition, transferVelocity: 9.5e-6 * 3600 },
          ],
        },
      },
    ],
  });
  world.advance(480);
  const measured = 75.7e-9;
  const actual = tracer.oilSolute(0, 0).dissolved;
  // Two times the independent seawater-solubility coefficient of variation in Rojo-Nieto Table 1.
  assert.ok(Math.abs(actual - measured) <= 2 * 0.07 * actual, `${actual * 1e9} vs ${measured * 1e9} µg`);
  t.diagnostic(
    `24 h dissolved naphthalene ${(actual * 1e9).toFixed(2)} µg vs ${(measured * 1e9).toFixed(2)} µg GC-MS.`,
  );
});

test('SEA-15 soluble oil rejects nonphysical exchange parameters with recovery guidance', () => {
  const solute = { massFraction: 0.1, oilWaterPartition: 100, transferVelocity: 1e-5 };
  for (const invalid of [
    { ...solute, oilWaterPartition: 0 },
    { ...solute, massFraction: 1.1 },
    { ...solute, transferVelocity: Infinity },
    { ...solute, biodegradationHalfLife: -1 },
  ]) {
    const tracer = new TracerSolver();
    assert.throws(
      () =>
        new PhysicsWorld().add(tracer, {
          capacity: 2,
          oilSpills: [
            {
              mass: 0.025,
              position: [0, 0],
              spreadingCoefficient: 0,
              parcels: 2,
              dissolution: { waterVolume: 0.01, solutes: [invalid] },
            },
          ],
        }),
      /use finite positive partition, transfer velocity and optional half-life/,
    );
  }
});

test('SEA-15 emulsion takes up water at the specified half time and thickens the oil film with exact replay', () => {
  const mass = 0.025;
  const oilDensity = 870;
  const waterDensity = 1025;
  const rate = 60;
  const wind = {
    medium: 'air',
    cell: [0, 0, 0],
    sample: () => ({ velocity: [6, 0, 8], density: 1.2, temperature: 285 }),
  };
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 4,
    wind,
    oilSpills: [
      {
        mass,
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: 4,
        emulsification: { maximumWaterFraction: 0.6, halfTimeAt10: 1, oilViscosity: 0.02 },
      },
    ],
    horizontalDiffusivity: 0,
  });
  assert.equal(tracer.oilEmulsion(0), undefined);
  world.advance(rate);
  const emulsion = tracer.oilEmulsion(0);
  assert.ok(Math.abs(emulsion.waterFraction - 0.3) < 1e-13);
  assert.ok(Math.abs(emulsion.waterMass - ((mass / oilDensity) * 0.3 * waterDensity) / 0.7) < 1e-14);
  assert.ok(Math.abs(emulsion.density - (0.3 * waterDensity + 0.7 * oilDensity)) < 1e-10);
  assert.ok(Math.abs(emulsion.viscosity - 0.02 * Math.exp((2.5 * 0.3) / (1 - 0.654 * 0.3))) < 1e-13);
  const film = tracer.oilFilm(0);
  assert.ok(Math.abs(film.meanThickness * Math.PI * film.radius ** 2 - mass / (oilDensity * 0.7)) < 1e-14);
  assert.equal(tracer.budget.released, mass);
  assert.equal(tracer.budget.surface, mass);
  const snapshot = world.takeSnapshot();
  world.advance(2 * rate);
  assert.ok(Math.abs(tracer.oilEmulsion(0).waterFraction - 0.45) < 1e-13);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(2 * rate);
  assert.equal(world.hash(), hash);
});

test('SEA-15 Troll oil reaches the independent late North Sea water content band', (t) => {
  // Reed et al. (2005), Table 5.3. Winds at half-hour intervals after the Charlie release.
  const winds = [
    6.5, 5.9, 6.4, 6.5, 7, 6.8, 6.2, 7.2, 7, 7.5, 7.5, 7, 7.5, 6.6, 6.6, 5.6, 5.2, 4.7, 6.1, 5.6, 5.6, 5.6, 5.6, 5.6,
    5.2, 5.2, 4.7, 4.7, 4.7, 4.2, 4.7, 5.2, 5.2, 6.1, 6.1, 6.6, 7, 7.5, 8, 7.5, 7, 7.5, 7, 6.1, 6.1, 6.1, 7, 7, 7, 6.6,
    7.5, 7, 7.5, 7.5, 5.6, 5.6, 5.2, 5.6, 6.1, 5.6, 5.6, 5.6, 5.2, 4.7, 4.7, 4.2, 3.8, 3.3,
  ];
  // Table 5.1 water fraction was measured in the field. Table 5.5 supplies the independent laboratory inputs.
  const measured = [
    [0.25, 0.05],
    [0.5, 0.29],
    [1, 0.66],
    [2.2, 0.57],
    [3.8, 0.59],
    [7.3, 0.74],
    [11.6, 0.78],
    [25, 0.73],
    [33.5, 0.77],
  ];
  // Convert the 1989 COZOIL coefficient (Reed, Gundlach and Kana, Eq. 24) to half time.
  // One simulation second represents one field hour.
  const halfTimeAt10 = (Math.LN2 * 0.75) / (2e-6 * 121 * 3600);
  const wind = {
    medium: 'air',
    cell: [0, 0, 0],
    sample(_x, _y, _z, time) {
      const low = Math.min(winds.length - 1, Math.floor(time * 2));
      const high = Math.min(winds.length - 1, low + 1);
      return {
        velocity: [winds[low] + (time * 2 - low) * (winds[high] - winds[low]), 0, 0],
        density: 1.2,
        temperature: 286,
      };
    },
  };
  const rate = 60;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 4,
    wind,
    oilSpills: [
      {
        mass: 0.025,
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: 4,
        emulsification: { maximumWaterFraction: 0.75, halfTimeAt10, oilViscosity: 0.027 },
      },
    ],
    horizontalDiffusivity: 0,
  });
  const field = measured.map(([hours, fraction]) => {
    world.advance(Math.round(hours * rate));
    return { hours, fraction, residual: tracer.oilEmulsion(0).waterFraction - fraction };
  });
  // The original field report describes the 7–34 h samples as near the measured saturation plateau.
  const late = field.filter(({ hours }) => hours >= 7);
  const mean = late.reduce((sum, { fraction }) => sum + fraction, 0) / late.length;
  const scatter = Math.sqrt(late.reduce((sum, { fraction }) => sum + (fraction - mean) ** 2, 0) / (late.length - 1));
  const lateRms = Math.sqrt(late.reduce((sum, { residual }) => sum + residual ** 2, 0) / late.length);
  const peak = Math.max(...field.map(({ residual }) => Math.abs(residual)));
  assert.ok(lateRms <= scatter, `late RMS ${lateRms} vs observed scatter ${scatter}`);
  t.diagnostic(
    `Late RMS ${(100 * lateRms).toFixed(2)} vs observed scatter ${(100 * scatter).toFixed(2)} points. All-time peak residual ${(100 * peak).toFixed(2)} points.`,
  );
});

test('SEA-15 dry film threshold stops uptake and mixed weathering keeps the vapour and water ledgers separate', () => {
  const rate = 60;
  const mass = 0.025;
  const oil = { maximumWaterFraction: 0.8, halfTimeAt10: 0.02, oilViscosity: 0.015 };
  const wind = {
    medium: 'air',
    cell: [0, 0, 0],
    sample: () => ({ velocity: [10, 0, 0], density: 1.2, temperature: 285 }),
  };
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
    capacity: 4,
    wind,
    oilSpills: [
      {
        mass,
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: 2,
        emulsification: oil,
        evaporation: {
          temperature: 300,
          initialBoilingPoint: 300,
          distillationSlope: 0,
          massTransferCoefficient: 0.0001,
          referenceThickness: 1e-5,
        },
      },
      {
        mass,
        position: [1, 0],
        spreadingCoefficient: 0,
        parcels: 2,
        emulsification: { ...oil, minimumOilThickness: 1 },
      },
    ],
  });
  world.advance(rate);
  assert.ok(tracer.oilEmulsion(0).waterMass > 0);
  assert.equal(tracer.oilEmulsion(1).waterMass, 0);
  assert.ok(tracer.evaporatedMass > 0);
  assert.ok(Math.abs(tracer.budget.surface + tracer.evaporatedMass - 2 * mass) < 1e-15);
  world.advance(6 * rate);
  assert.equal(tracer.oilEmulsion(0), undefined);
  assert.equal(tracer.oilEmulsion(1).waterMass, 0);
  assert.ok(Math.abs(tracer.budget.surface - mass) <= 2 * mass * Number.EPSILON * (6 * rate));
  assert.equal(tracer.evaporatedMass, mass);
  assert.equal(tracer.budget.released, 2 * mass);
});

test('SEA-15 oil emulsification refuses invalid or saturated input fractions', () => {
  for (const maximumWaterFraction of [-0.1, 1, NaN, Infinity]) {
    assert.throws(
      () =>
        new PhysicsWorld().add(new TracerSolver(), {
          oilSpills: [
            {
              mass: 0.025,
              position: [0, 0],
              spreadingCoefficient: 0,
              parcels: 2,
              emulsification: { maximumWaterFraction, halfTimeAt10: 1, oilViscosity: 0.02 },
            },
          ],
        }),
      /a water fraction from zero to less than one/,
    );
  }
});

test('SEA-15 a completely evaporated release clears its parcels and leaves the other slick unchanged', () => {
  const tracer = new TracerSolver();
  const config = { temperature: 300, initialBoilingPoint: 300, distillationSlope: 0, massTransferCoefficient: 3 };
  const world = new PhysicsWorld().add(tracer, {
    capacity: 4,
    oilSpills: [
      { mass: 0.02, position: [-1, 0], spreadingCoefficient: 0.01, parcels: 2, evaporation: config },
      {
        mass: 0.03,
        position: [1, 0],
        spreadingCoefficient: 0,
        parcels: 2,
        evaporation: { ...config, massTransferCoefficient: 0 },
      },
    ],
    horizontalDiffusivity: 0,
  });
  world.advance(120);
  const parcels = [...tracer.particlesOf()];
  assert.equal(parcels.length, 2);
  assert.equal(parcels[0].mass + parcels[1].mass, 0.03);
  assert.equal(tracer.evaporatedMass, 0.02);
  assert.ok(Math.abs(tracer.budget.surface - 0.03) < 1e-16);
  assert.equal(tracer.budget.released, 0.05);
});

function verticalMoments(tracer, initialHeight) {
  const heights = [...tracer.particlesOf()].map((parcel) => parcel.position[1] - initialHeight);
  const mean = heights.reduce((total, height) => total + height, 0) / heights.length;
  const variance = heights.reduce((total, height) => total + (height - mean) ** 2, 0) / (heights.length - 1);
  return { mean, variance };
}

test('SEA-15 a vertical diffusivity gradient gives the drift and midpoint variance in a linear mixing layer', () => {
  const surface = 5;
  const depth = 14;
  const n = 8192;
  const worldRate = { num: 60, den: 1 };
  const dt = 1 / worldRate.num;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: worldRate }).add(tracer, {
    waterLevel: surface,
    sources: [{ material: 'dye', position: [0, surface - depth, 0], rate: n / dt, stop: dt }],
    capacity: n,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    verticalDiffusivityProfile: [
      { depth: 10, diffusivity: 0.2 / dt },
      { depth: 20, diffusivity: 1.4 / dt },
    ],
  });
  world.advance(1);
  const { mean, variance } = verticalMoments(tracer, surface - depth);
  // Fick's law in a locally linear layer gives a drift -K′t of -0.12 m and variance 2 K₀t + (K′t)².
  const want = 2 * 0.68 + 0.12 ** 2;
  const meanSE = Math.sqrt(want / n);
  const varianceSE = want * Math.sqrt(2 / (n - 1));
  assert.ok(Math.abs(mean + 0.12) < 4 * meanSE, `${mean} vs -0.12 m`);
  assert.ok(Math.abs(variance - want) < 4 * varianceSE, `${variance} vs ${want} m²`);
  assert.equal(tracer.budget.water, n);
  // A uniform control sees the same normal for parcel zero. Only the drift differs at the sampled midpoint K.
  const control = new TracerSolver();
  const controlWorld = new PhysicsWorld({ rate: worldRate }).add(control, {
    waterLevel: surface,
    capacity: 1,
    sources: [{ material: 'dye', position: [0, surface - depth, 0], rate: 1 / dt, stop: dt }],
    horizontalDiffusivity: 0,
    verticalDiffusivity: (0.68 + 0.12 ** 2 / 2) / dt,
  });
  controlWorld.advance(1);
  const drift = tracer.particlesOf().next().value.position[1] - control.particlesOf().next().value.position[1];
  assert.ok(Math.abs(drift + 0.12) < 8 * Number.EPSILON, `${drift} vs -0.12 m after equal noise`);
  const save = world.takeSnapshot();
  world.advance(3);
  const hash = world.hash();
  world.restoreSnapshot(save.bytes);
  world.advance(3);
  assert.equal(world.hash(), hash);
});

test('SEA-15 CMO experiment 4 compares a profile from microstructure with separate Rhodamine dispersion', () => {
  // Oakey & Greenan (2004), Table 2. The midpoint of the independent EPSONDE range (1.0–2.0) drives local diffusion.
  const microstructure = 1.5e-6;
  const depth = 17;
  const n = 4096;
  const hours = 97;
  const hour = 3600;
  const rate = { num: 60, den: 1 };
  const dt = 1 / rate.num;
  // In still water, replacing each physical hour by one world step leaves the diffusion product K·t unchanged.
  const accelerated = (microstructure * hour) / dt;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate }).add(tracer, {
    capacity: n,
    bed: 70,
    horizontalDiffusivity: 0,
    verticalDiffusivityProfile: [
      { depth: 14, diffusivity: accelerated },
      { depth: 20, diffusivity: accelerated },
    ],
    sources: [{ material: 'dye', position: [0, -depth, 0], rate: n / dt, stop: dt }],
  });
  world.advance(hours);
  const { variance } = verticalMoments(tracer, -depth);
  const inferred = variance / (2 * hours * hour);
  // Held-out response: dye-based 1.8 ± 0.4 from Ledwell et al. (2004), Fig. 14, inferred from fluorescence surveys.
  assert.ok(inferred >= 1.4e-6 && inferred <= 2.2e-6, `${inferred} m²/s from parcel dispersion`);
  assert.equal(tracer.budget.water, n);
});

test('SEA-15 wave-averaged tracers follow the directional Stokes transport in deep and finite water', () => {
  const gravity = 9.80665;
  const waveNumbers = [0.18, 0.46];
  const amplitudes = [0.3, 0.15];
  const headings = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  const level = 1.25;
  const releaseDepths = [0, 0.75, 4];
  const rate = { num: 60, den: 1 };
  for (const depth of [Infinity, 7]) {
    // Pick two exact roots of linear dispersion, then obtain their corresponding frequency bins.
    const omega = waveNumbers.map((k) => Math.sqrt(gravity * k * Math.tanh(k * depth)));
    const frequencies = Float64Array.from(omega, (speed) => speed / (2 * Math.PI));
    const width = frequencies[1] - frequencies[0];
    const energy = new Float64Array(8);
    energy[0] = amplitudes[0] ** 2 / (2 * width * (Math.PI / 2));
    energy[5] = amplitudes[1] ** 2 / (2 * width * (Math.PI / 2));
    const waves = { frequencies, directions: Float64Array.from(headings), energy, depth, density: 1025 };
    const sea = new SpectralSea({ waves });
    const tracer = new TracerSolver();
    const mean = depth === Infinity ? undefined : [0.1, 0, -0.045];
    const world = new PhysicsWorld({ rate }).add(tracer, {
      capacity: 3,
      sea,
      water: mean && { ...water, sample: () => ({ velocity: mean, density: 1025, temperature: 285 }) },
      stokesSpectrum: waves,
      waterLevel: level,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: releaseDepths.map((d, index) => ({
        material: index === 0 ? 'oil' : 'dye',
        position: [0, level - d, 0],
        rate: 60,
        stop: 1 / 60,
      })),
    });
    world.advance(60);
    const snapshot = world.takeSnapshot();
    const seconds = 2.5;
    world.advance(60 * seconds);
    const particles = [...tracer.particlesOf()];
    for (const [index, d] of releaseDepths.entries()) {
      const wants = waveNumbers.map((k, i) => {
        // Breivik et al. (2014), eqs. 1 and 4, per monochromatic component; use the cosh/sinh form in finite water.
        const weight =
          depth === Infinity ? Math.exp(-2 * k * d) : Math.cosh(2 * k * (depth - d)) / (2 * Math.sinh(k * depth) ** 2);
        return (amplitudes[i] ** 2 * omega[i] * k * weight + (mean?.[i * 2] ?? 0)) * seconds;
      });
      const [x, y, z] = particles[index].position;
      assert.ok(Math.abs(x - wants[0]) < 1e-12, `${x} vs ${wants[0]} at ${d} m`);
      assert.ok(Math.abs(z - wants[1]) < 1e-12, `${z} vs ${wants[1]} at ${d} m`);
      if (index === 0) assert.equal(y, level + sea.elevation(x, z, seconds));
      else assert.equal(y, level - d);
    }
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    world.advance(60 * seconds);
    assert.equal(world.hash(), hash);
  }
});

test('SEA-15 shallow-wave Stokes drift agrees with independent particle-tracking profiles', (t) => {
  // Melito et al. (2026), section 3.1: camera waterline, measured above the platform.
  const depth = 0.12;
  const period = 1;
  const amplitude = 0.025 / 2;
  const density = 1000;
  const spectrum = {
    frequencies: new Float64Array([1 / period]),
    directions: new Float64Array([0]),
    energy: new Float64Array([(amplitude * amplitude * period) / (4 * Math.PI)]),
    depth,
    density,
  };
  // Fig. 7 red triangles, mm/s, for the three six-wave blocks. The velocity observations come from the
  // Lagrangian–Eulerian difference of subsurface particle tracks. No velocity enters the simulated spectrum.
  const profiles = [
    [0.05, [7.2, 6.5, 5.1]],
    [0.06, [6.0, 4.7, 4.6]],
    [0.075, [5.2, 4.4, 4.0]],
    [0.09, [5.6, 4.8, 3.7]],
    [0.1, [4.7, 4.0, 4.0]],
  ];
  const tracer = new TracerSolver();
  const hz = 60;
  const world = new PhysicsWorld({ rate: { num: hz, den: 1 } }).add(tracer, {
    waterDensity: density,
    bed: depth,
    stokesSpectrum: spectrum,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    sources: profiles.map(([depth]) => ({ material: 'dye', rate: hz, stop: 1 / hz, position: [0, -depth, 0] })),
  });
  const duration = 6;
  world.advance(hz * duration);
  const particles = [...tracer.particlesOf()];
  assert.equal(particles.length, profiles.length);
  // Axis tick spacing is 5 mm/s per 48 pixels. Allow two pixels for reading an overlapping marker.
  const digitization = (2 * 5) / 48;
  const velocities = [];
  let squared = 0;
  for (const [i, [depth, blocks]] of profiles.entries()) {
    const [x, y, z] = particles[i].position;
    const speed = (x / duration) * 1000;
    assert.equal(y, -depth);
    assert.equal(z, 0);
    assert.ok(speed >= Math.min(...blocks) - digitization && speed <= Math.max(...blocks) + digitization);
    for (const measured of blocks) squared += (speed - measured) ** 2;
    velocities.push(speed.toFixed(2));
  }
  const rmse = Math.sqrt(squared / (profiles.length * 3));
  t.diagnostic(`Drift ${velocities.join(', ')} mm/s. RMS error across the 15 measured values ${rmse.toFixed(2)} mm/s.`);
});

function radialVariance(particles) {
  const n = particles.length;
  const cx = particles.reduce((sum, p) => sum + p.position[0], 0) / n;
  const cz = particles.reduce((sum, p) => sum + p.position[2], 0) / n;
  return particles.reduce((sum, p) => sum + (p.position[0] - cx) ** 2 + (p.position[2] - cz) ** 2, 0) / (n - 1);
}

test('SEA-15 a Richardson cloud grows cubically from each release time and replays its age state', () => {
  const n = 4096;
  const dt = 1 / 60;
  const delayedStop = 61 / 60;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 2 * n,
    horizontalDiffusivity: 0.75,
    horizontalDispersion: { referenceScale: 3 },
    verticalDiffusivity: 0,
    sources: [
      { material: 'dye', position: [0, -1, 0], rate: n / dt, start: 0, stop: dt },
      { material: 'dye', position: [50, -1, 0], rate: n / (delayedStop - 1), start: 1, stop: delayedStop },
    ],
  });
  world.advance(60);
  const initial = [...tracer.particlesOf()];
  assert.equal(initial.length, n);
  // With K_ref=3/4 m²/s at 3 m, the radial variance satisfies q′=3q^(2/3) and q=t³ from a point.
  const fractionalSE = 1 / Math.sqrt(n - 1);
  assert.ok(Math.abs(radialVariance(initial) - 1) < 6 * fractionalSE);
  const snapshot = world.takeSnapshot();
  world.advance(120);
  const particles = [...tracer.particlesOf()];
  assert.equal(particles.length, 2 * n);
  for (const [cohort, want] of [
    [particles.slice(0, n), 8],
    [particles.slice(n), 1],
  ]) {
    const variance = radialVariance(cohort);
    assert.ok(Math.abs(variance - want) < 6 * want * fractionalSE, `${variance} vs ${want} m²`);
  }
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(120);
  assert.equal(world.hash(), hash);
});

test('SEA-15 Poje drifter calibration improves nine held-out Cape Kennedy dye extents', (context) => {
  // Poje et al. (2014) Fig. 6 black squares: apparent K_a = 37.6 m²/s at 30 km from the log fit.
  // A four-thirds scale law gives q ∝ t³, so instantaneous K at that scale is 3 K_a.
  const inputDiffusivity = 112.9;
  // Okubo (1971) Table 1, all nine open-water Cape Kennedy observations from releases 3–6. No fit uses these rows.
  const observations = [
    [76, 1200],
    [112, 2400],
    [185, 5010],
    [197, 8580],
    [256, 3150],
    [266, 8970],
    [269, 4650],
    [284, 3870],
    [356, 5040],
  ];
  const n = 4096;
  const dt = 1 / 60;
  const errors = [];
  for (const horizontalDispersion of [undefined, { referenceScale: 30_000 }]) {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      capacity: n,
      // Still-water similarity: each tick represents 1,000 s, with K rescaled to preserve K dt.
      horizontalDiffusivity: (inputDiffusivity * 1000) / dt,
      horizontalDispersion,
      verticalDiffusivity: 0,
      sources: [{ material: 'dye', position: [0, -1, 0], rate: n / dt, stop: dt }],
    });
    errors.push(
      observations.map(([tick, observed]) => {
        world.advance(tick);
        const scale = 3 * Math.sqrt(radialVariance([...tracer.particlesOf()]));
        return Math.abs(Math.log(scale / observed));
      }),
    );
    assert.equal(tracer.budget.water, n);
  }
  const [constant, scaled] = errors;
  for (const [i, error] of scaled.entries())
    assert.ok(error < constant[i], `${observations[i][0]} ks: log error ${error} vs fixed-K ${constant[i]}`);
  const rms = (values) => Math.sqrt(values.reduce((sum, error) => sum + error ** 2, 0) / values.length);
  context.diagnostic(
    `RMS log extent error ${rms(constant).toFixed(3)} fixed, ${rms(scaled).toFixed(3)} scaled. Worst scale-law ratio ${Math.exp(Math.max(...scaled)).toFixed(2)}.`,
  );
});

test('SEA-15 independently measured plunge geometry predicts absolute entrained oil volume', (t) => {
  // Zeinstra-Helfrich et al. (2015), Fig. 3-5 in the thesis. The 20 cm plunge panel in full.
  // Each range spans the plotted repeat frames at one measured oil thickness. Readout is ~0.01 mL.
  const measured = [
    [0.224, 0.23, 0.37],
    [0.42, 0.44, 0.5],
    [0.626, 0.53, 0.59],
    [0.752, 0.7, 0.79],
    [0.816, 0.76, 1.0],
    [1.053, 1.16, 1.23],
  ];
  // Section 3.4.3, pure-water dye and frame measurements. No oil-volume output calibrates this area.
  const sweptArea = 1113.7e-6;
  const sweepDuration = 0.85;
  const density = 850;
  const areaCoveredByOil = 0.03;
  const graphReadout = 0.01;
  let squared = 0;
  let referenceSquared = 0;
  let covered = 0;
  for (const [millimetres, low, high] of measured) {
    const filmThickness = millimetres / 1000;
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      capacity: 36,
      bed: 0.3,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      oilSpills: [
        {
          mass: areaCoveredByOil * filmThickness * density,
          material: { density, colour: [0.09, 0.06, 0.03], floats: true },
          position: [0, 0],
          spreadingCoefficient: 0,
          parcels: 12,
          dispersion: {
            entrainmentCoefficient: 0,
            maximumDiameter: 0.002,
            trackEntrainment: true,
            breaking: (_x, _z, time) => ({
              energy: 0,
              turnover: 0,
              height: 0.2,
              sweep: { areaRate: time < sweepDuration ? sweptArea / sweepDuration : 0, filmThickness },
            }),
          },
        },
      ],
    });
    world.advance(24);
    const halfway = world.takeSnapshot();
    world.advance(300);
    const volume = (tracer.oilEntrainedMass(0) / density) * 1e6;
    const reference = sweptArea * filmThickness * 1e6;
    assert.ok(Math.abs(volume - reference) < graphReadout / 1000);
    assert.equal(tracer.oilEntrainedMass(1), undefined);
    const midpoint = (low + high) / 2;
    squared += (volume - midpoint) ** 2;
    // The paper's regression uses measurements from this panel. It is a comparison, not a solver input.
    referenceSquared += (1.189 * millimetres - 0.062 - midpoint) ** 2;
    if (volume >= low - graphReadout && volume <= high + graphReadout) covered++;
    const budget = tracer.budget;
    assert.ok(Math.abs(budget.surface + budget.water - budget.released) < 2e-15);
    const hash = world.hash();
    world.restoreSnapshot(halfway.bytes);
    world.advance(300);
    assert.equal(world.hash(), hash);
    assert.equal((tracer.oilEntrainedMass(0) / density) * 1e6, volume);
  }
  const rms = Math.sqrt(squared / measured.length);
  const fittedRms = Math.sqrt(referenceSquared / measured.length);
  assert.equal(covered, 4);
  assert.ok(rms <= fittedRms + graphReadout);
  t.diagnostic(
    `Absolute entrainment includes ${covered}/${measured.length} measurement spans. Midpoint RMS ${rms.toFixed(3)} mL; published in-sample fit ${fittedRms.toFixed(3)} mL.`,
  );
});

test('SEA-15 rejects a nonphysical geometric oil sweep with the accepted parcel state intact', () => {
  const tracer = new TracerSolver();
  let areaRate = 0.001;
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    oilSpills: [
      {
        mass: 0.02,
        position: [0, 0],
        spreadingCoefficient: 0,
        dispersion: {
          entrainmentCoefficient: 0,
          maximumDiameter: 0.002,
          trackEntrainment: true,
          breaking: () => ({ energy: 0, turnover: 0, height: 0.2, sweep: { areaRate, filmThickness: 0.0004 } }),
        },
      },
    ],
  });
  world.advance(1);
  const budget = tracer.budget;
  const gross = tracer.oilEntrainedMass(0);
  areaRate = -1;
  assert.throws(() => world.advance(2), { code: 'unsupported', message: /Use a finite nonnegative swept area rate/ });
  assert.deepEqual(tracer.budget, budget);
  assert.equal(tracer.oilEntrainedMass(0), gross);
});

test('SEA-15 Johansen volume sizing matches the published model on six independent North Sea camera medians', (t) => {
  // Nordam et al. (2026), Table 2, Oseberg leading-edge transects. Thickness, properties and waves were
  // measured separately. The two underwater targets at each station are 0.5 m and 1.5 m below the surface.
  const transects = [
    { thickness: 0.005, viscosity: 0.0064, density: 832, height: 1.375, observed: [1667, 394] },
    { thickness: 0.0011, viscosity: 0.946, density: 905, height: 1.85, observed: [411, 229] },
    { thickness: 0.0007, viscosity: 1.561, density: 908, height: 2.15, observed: [398, 452] },
  ];
  const tension = 0.017;
  const gravity = 9.80665;
  const waterDensity = 1025;
  const errors = { engine: [], johansen: [], li: [], mostaani: [] };
  for (const { thickness, viscosity, density, height, observed } of transects) {
    const speed = Math.sqrt(gravity * height);
    const we = (density * thickness * gravity * height) / tension;
    const vi = (viscosity * speed) / tension;
    // Table 3. Evaluate the reference independently of the implementation and the field camera values.
    const published = 7.93 * thickness * (we ** -0.66 + 0.023 * (vi / we) ** 0.66);
    const dRT = 4 * Math.sqrt(tension / (gravity * (waterDensity - density)));
    const weRT = (waterDensity * dRT * gravity * height) / tension;
    const ohRT = viscosity / Math.sqrt(density * tension * dRT);
    const li = 1.791 * dRT * (1 + 10 * ohRT) ** 0.46 * weRT ** -0.518;
    const mostaani = 35.37 * thickness * we ** -0.88 * vi ** 0.13;
    const predicted = johansenOilDropMedian(thickness, height, density, viscosity, tension);
    assert.ok(Math.abs(predicted - published) <= 3e-14 * published);
    const spread = Math.abs(observed[0] - observed[1]);
    assert.ok(Math.abs(predicted - published) * 1e6 < spread);
    for (const value of observed) {
      errors.engine.push(predicted * 1e6 - value);
      errors.johansen.push(published * 1e6 - value);
      errors.li.push(li * 1e6 - value);
      errors.mostaani.push(mostaani * 1e6 - value);
    }
  }
  const rms = (values) => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
  assert.ok(Math.abs(rms(errors.engine) - rms(errors.johansen)) < 1e-8);
  assert.ok(rms(errors.engine) < rms(errors.li));
  assert.ok(rms(errors.engine) < rms(errors.mostaani));
  t.diagnostic(
    `Volume median RMS in µm. Engine ${rms(errors.engine).toFixed(2)}, published Johansen ${rms(errors.johansen).toFixed(2)}, Li ${rms(errors.li).toFixed(2)}, Mostaani ${rms(errors.mostaani).toFixed(2)}.`,
  );
});

test('SEA-15 Johansen droplet bins carry the predicted median and conserved oil through replay', () => {
  const mass = 1;
  const density = 832;
  const viscosity = 0.0064;
  const tension = 0.017;
  const thickness = 0.005;
  const height = 1.375;
  const classes = 96;
  const minimum = 3e-6;
  const maximum = 0.012;
  const make = (log10Deviation = 0.38) => {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      capacity: classes + 4,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      oilSpills: [
        {
          mass,
          material: { density, colour: [0.1, 0.1, 0.1], floats: true },
          position: [0, 0],
          spreadingCoefficient: 0,
          parcels: 4,
          liDispersion: {
            oilViscosity: viscosity,
            oilWaterTension: tension,
            minimumDiameter: minimum,
            maximumDiameter: maximum,
            classes,
            breaking: { energy: 0, turnover: 1, height },
            johansen: { slickThickness: thickness, significantWaveHeight: height, log10Deviation },
          },
        },
      ],
    });
    return { world, tracer };
  };
  const { world, tracer } = make();
  world.advance(1);
  const first = world.takeSnapshot();
  const drops = [...tracer.particlesOf()].filter(({ state }) => state === 'water');
  const total = drops.reduce((sum, drop) => sum + drop.mass, 0);
  let accumulated = 0;
  let median = 0;
  for (const drop of drops) {
    accumulated += drop.mass;
    if (accumulated < total / 2) continue;
    median = tracer.materialList[drop.material].diameter;
    break;
  }
  const expected = johansenOilDropMedian(thickness, height, density, viscosity, tension);
  const binFactor = (maximum / minimum) ** (0.5 / classes);
  assert.ok(median >= expected / binFactor && median <= expected * binFactor);
  assert.ok(Math.abs(total + tracer.budget.surface - mass) < 8 * Number.EPSILON);
  world.advance(20);
  const hash = world.hash();
  world.restoreSnapshot(first.bytes);
  world.advance(20);
  assert.equal(world.hash(), hash);
  assert.throws(() => make(0), { code: 'unsupported' });
  assert.throws(() => johansenOilDropMedian(thickness, 0, density, viscosity, tension), { code: 'unsupported' });
});

test('SEA-15 Li entrainment depletes floating oil at the published fractional rate and replays', () => {
  const density = 900;
  const waterDensity = 1025;
  const mass = 1.25;
  const oilViscosity = 0.012;
  const oilWaterTension = 0.019;
  const wave = { energy: 0, turnover: 0.0225, height: 3.57 };
  const dispersion = {
    oilViscosity,
    oilWaterTension,
    maximumDiameter: 30e-6,
    classes: 12,
    breaking: () => wave,
  };
  const make = (options = dispersion, legacy) => {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      waterDensity,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      capacity: 16,
      oilSpills: [
        {
          mass,
          material: { density, colour: [0.1, 0.1, 0.1], floats: true },
          position: [0, 0],
          spreadingCoefficient: 0,
          parcels: 4,
          liDispersion: options,
          dispersion: legacy,
        },
      ],
    });
    return { tracer, world };
  };
  const { tracer, world } = make();
  const gravity = 9.80665;
  const d = 4 * Math.sqrt(oilWaterTension / (gravity * (waterDensity - density)));
  const weber = (waterDensity * gravity * wave.height * d) / oilWaterTension;
  const ohnesorge = oilViscosity / Math.sqrt(density * oilWaterTension * d);
  const rate = 4.604e-10 * weber ** 1.805 * ohnesorge ** -1.023 * wave.turnover;
  world.advance(30);
  const mid = world.takeSnapshot();
  world.advance(60);
  const expected = mass * -Math.expm1(-rate);
  assert.ok(Math.abs(tracer.budget.water - expected) < 8 * Number.EPSILON * mass);
  assert.ok(Math.abs(tracer.budget.water + tracer.budget.surface - mass) < 8 * Number.EPSILON * mass);
  assert.equal([...tracer.particlesOf()].filter((particle) => particle.state === 'water').length, 12);
  const hash = world.hash();
  world.restoreSnapshot(mid.bytes);
  world.advance(60);
  assert.equal(world.hash(), hash);
  assert.throws(() => make({ ...dispersion, oilWaterTension: 0 }), { code: 'unsupported' });
  assert.throws(() => make(dispersion, { ...dispersion, entrainmentCoefficient: 840 }), { code: 'unsupported' });
  const invalid = make({ ...dispersion, breaking: () => undefined });
  assert.throws(() => invalid.world.advance(1), { code: 'unsupported' });
});

test('SEA-15 a mixed wave tank exports dispersed oil without replenishing the slick through replay', () => {
  const mass = 1.25;
  const density = 900;
  const waterDensity = 1025;
  const tension = 0.019;
  const viscosity = 0.012;
  const waterVolume = 2;
  const waterFlowRate = 0.5;
  const height = 3.57;
  const dt = 1 / 60;
  let breakerEnergy = 0;
  const make = (volume = waterVolume) => {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      waterDensity,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      capacity: 16,
      oilSpills: [
        {
          mass,
          material: { density, colour: [0.1, 0.1, 0.1], floats: true },
          position: [0, 0],
          spreadingCoefficient: 0,
          parcels: 4,
          liDispersion: {
            oilViscosity: viscosity,
            oilWaterTension: tension,
            maximumDiameter: 30e-6,
            classes: 12,
            outflow: { waterVolume: volume, waterFlowRate },
            breaking: (_x, _z, time) => ({
              energy: breakerEnergy,
              height,
              turnover: time < dt || (time > 1 && time < 1 + dt) ? 1 : 0,
            }),
          },
        },
      ],
    });
    return { tracer, world };
  };
  const { tracer, world } = make();
  const gravity = 9.80665;
  const dRT = 4 * Math.sqrt(tension / (gravity * (waterDensity - density)));
  const weber = (waterDensity * gravity * height * dRT) / tension;
  const ohnesorge = viscosity / Math.sqrt(density * tension * dRT);
  const fraction = -Math.expm1(-4.604e-10 * weber ** 1.805 * ohnesorge ** -1.023 * dt);
  const first = mass * fraction;
  const second = (mass - first) * fraction;
  world.advance(1);
  const start = world.takeSnapshot();
  assert.equal(tracer.flushedOilMass, 0);
  assert.ok(Math.abs(tracer.budget.water - first) < 2e-15);
  const acceptedBytes = () =>
    tracer
      .stateRegions()
      .map((region) => new Uint8Array(world.memory.buffer, region.byteOffset, region.byteLength).slice());
  const before = acceptedBytes();
  breakerEnergy = -1;
  assert.throws(() => world.advance(2), { code: 'unsupported' });
  assert.deepEqual(acceptedBytes(), before);
  assert.equal(tracer.flushedOilMass, 0);
  breakerEnergy = 0;
  world.advance(61);
  const retainedFirst = first * Math.exp(-waterFlowRate / waterVolume);
  assert.ok(Math.abs(tracer.budget.water - (retainedFirst + second)) < 2e-15);
  assert.ok(Math.abs(tracer.flushedOilMass - (first - retainedFirst)) < 2e-15);
  assert.ok(Math.abs(tracer.budget.surface - (mass - first - second)) < 2e-15);
  assert.ok(Math.abs(tracer.budget.water + tracer.budget.surface + tracer.flushedOilMass - mass) < 2e-15);
  const hash = world.hash();
  world.restoreSnapshot(start.bytes);
  world.advance(61);
  assert.equal(world.hash(), hash);
  assert.throws(() => make(0), { code: 'unsupported' });
});

test('SEA-15 a breaker entrains the Delvigne–Sweeney mass and number moments by diameter class', () => {
  const mass = 0.025;
  const dt = 1 / 60;
  const minimum = 20e-6;
  const maximum = 400e-6;
  const coefficient = 840;
  const count = 8;
  const height = 0.3;
  const energy = 15;
  const turnover = 0.5;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 2 * count,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    oilSpills: [
      {
        mass,
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: count,
        dispersion: {
          minimumDiameter: minimum,
          maximumDiameter: maximum,
          entrainmentCoefficient: coefficient,
          classes: count,
          breaking: { energy, height, turnover },
        },
      },
    ],
  });
  world.advance(1);
  const drops = [...tracer.particlesOf()].filter((parcel) => parcel.state === 'water');
  const inertialRadiusScale = 1.14 * ((9.80665 * (1 - 870 / 1025) * mass) / 870) ** 0.25;
  const areaTime = 0.5 * Math.PI * inertialRadiusScale ** 2 * dt ** 2;
  const expected = (areaTime * coefficient * energy ** 0.57 * turnover * (maximum ** 1.7 - minimum ** 1.7)) / 1.7;
  assert.equal(drops.length, count);
  assert.ok(Math.abs(tracer.budget.water - expected) < 1e-12 * expected);
  assert.ok(Math.abs(tracer.budget.surface + tracer.budget.water - mass) < 1e-15);
  let numberMoment = 0;
  for (const [index, drop] of drops.entries()) {
    const diameter = tracer.materialList[drop.material].diameter;
    const lo = minimum * (maximum / minimum) ** (index / count);
    const hi = minimum * (maximum / minimum) ** ((index + 1) / count);
    assert.ok(lo < diameter && diameter < hi);
    assert.ok(-1.5 * height < drop.position[1] && drop.position[1] < 0);
    numberMoment += drop.mass / diameter ** 3;
  }
  const exactNumber = (areaTime * coefficient * energy ** 0.57 * turnover * (minimum ** -1.3 - maximum ** -1.3)) / 1.3;
  assert.ok(Math.abs(numberMoment - exactNumber) < 1e-12 * exactNumber);
});

test('SEA-15 submerged oil resurfaces into its parent slick while vapour and ordinary dye stay accounted', () => {
  const mass = 0.025;
  const dt = 1 / 60;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 17,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    sources: [{ material: 'dye', position: [0, -0.1, 0], rate: 60, stop: dt }],
    oilSpills: [
      {
        mass,
        position: [0, 0],
        spreadingCoefficient: 0.0003,
        parcels: 8,
        evaporation: {
          temperature: 290,
          initialBoilingPoint: 400,
          distillationSlope: 650,
          massTransferCoefficient: 0.003,
        },
        dispersion: {
          minimumDiameter: 0.001,
          maximumDiameter: 0.002,
          classes: 8,
          entrainmentCoefficient: 840,
          breaking: (_x, _z, time) => ({ energy: 15, height: 0.05, turnover: time < dt ? 1 : 0 }),
        },
      },
    ],
  });
  world.advance(1);
  assert.ok(tracer.budget.water > 1);
  assert.ok(tracer.evaporatedMass > 0);
  const saved = world.takeSnapshot();
  world.advance(2400);
  assert.equal([...tracer.particlesOf()].length, 9);
  assert.ok(Math.abs(tracer.budget.water - 1) < 1e-15);
  assert.ok(Math.abs(tracer.budget.surface + tracer.evaporatedMass - mass) < 1e-15);
  const hash = world.hash();
  world.restoreSnapshot(saved.bytes);
  world.advance(2400);
  assert.equal(world.hash(), hash);
});

test('SEA-15 an invalid breaker sample leaves both slicks ready to retry the same tick', () => {
  const make = (energy) => {
    const tracer = new TracerSolver();
    const dispersion = {
      minimumDiameter: 20e-6,
      maximumDiameter: 50e-6,
      classes: 2,
      entrainmentCoefficient: 840,
      breaking: { energy: 10, height: 0.2, turnover: 0.8 },
    };
    const release = { mass: 0.025, spreadingCoefficient: 0, parcels: 2 };
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      capacity: 8,
      oilSpills: [
        { ...release, position: [0, 0], dispersion },
        {
          ...release,
          position: [1, 0],
          dispersion: {
            ...dispersion,
            breaking: () => ({ ...dispersion.breaking, energy: energy() }),
          },
        },
      ],
    });
    return { tracer, world };
  };
  let energy = -1;
  const trial = make(() => energy);
  assert.throws(() => trial.world.advance(1), /supply finite nonnegative energy/);
  assert.equal(trial.tracer.budget.released, 0);
  energy = 10;
  trial.world.advance(1);
  const control = make(() => 10);
  control.world.advance(1);
  assert.equal(trial.world.hash(), control.world.hash());
});

test('SEA-15 a live propeller race lifts its predicted sediment mass and cuts the same packed volume from TerrainBed', async () => {
  await Physics.load();
  const model = KVLCC2_L7;
  const dt = 1 / 60;
  const waterDensity = 1025;
  const grainDensity = 2650;
  const grain = 0.00025;
  const porosity = 0.4;
  const height = 0.05;
  const roughness = 0.001;
  const bottom = -0.5;
  const x = -4.1;
  const width = 0.2;
  const make = (revolutions) => {
    const physics = new Physics(null, { fixedTimestep: dt, gravity: [0, 0, 0] });
    const body = physics.addBody(null, {
      position: [0, 0, 0],
      colliders: {
        shape: 'box',
        halfExtents: [model.length / 2, model.draught, model.beam / 2],
        mass: waterDensity * model.volume,
      },
    });
    const ship = new ShipSolver();
    const terrain = new TerrainBed();
    const tracer = TracerSolver.withBedWash();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(ship, { ships: [{ row: body.row, model }] })
      .add(terrain, {
        columns: 32,
        rows: 10,
        width: 12,
        depth: 3,
        elevations: () => bottom,
        bedrock: () => bottom - 0.025,
      })
      .add(tracer, {
        bed: terrain.bed,
        water: ship.water,
        bedWash: {
          water: ship.water,
          bounds: [x - width / 2, -width / 2, x + width / 2, width / 2],
          cells: [1, 1],
          referenceHeight: height,
          roughnessLength: roughness,
        },
        bedJets: { mobileLayer: { thickness: 0.025, porosity } },
        horizontalDiffusivity: 0,
        verticalDiffusivity: 0,
      })
      .couple(['ship', 'rigid', 'tracers', 'bed'], 'staggered');
    ship.control(0).revolutions = revolutions;
    return { world, tracer, terrain, ship };
  };
  const { world, tracer, terrain, ship } = make(16);
  const bedBefore = terrain.volume(bottom);
  world.advance(1);
  const velocity = ship.water.sample(x, bottom + height, 0, dt).velocity;
  const friction = (0.4 * Math.hypot(velocity[0], velocity[2])) / Math.log(height / roughness);
  const stress = waterDensity * friction ** 2;
  const reducedG = 9.80665 * (grainDensity / waterDensity - 1);
  const size = grain * Math.cbrt(reducedG / 1e-12);
  const critical =
    (0.3 / (1 + 1.2 * size) + 0.055 * (1 - Math.exp(-0.02 * size))) * (grainDensity - waterDensity) * 9.80665 * grain;
  assert.ok(stress > critical, `${stress} Pa vs ${critical} Pa`);
  const mass =
    dt *
    width ** 2 *
    0.00033 *
    grainDensity *
    Math.sqrt(reducedG * grain) *
    size ** 0.3 *
    (stress / critical - 1) ** 1.5;
  assert.ok(Math.abs(tracer.jetErosion - mass) < 1e-12 * mass, `${tracer.jetErosion} vs ${mass} kg`);
  assert.ok(Math.abs((bedBefore - terrain.volume(bottom)) * grainDensity * (1 - porosity) - mass) < 1e-10);
  assert.equal(terrain.refusedVolume(), 0);
  const [parcel] = [...tracer.particlesOf()];
  assert.equal(parcel.state, 'water');
  assert.ok(Math.abs(parcel.position[0] - x) < 1e-12);
  assert.ok(Math.abs(parcel.position[1] - (bottom + height)) < 1e-12);
  const snapshot = world.takeSnapshot();
  world.advance(12);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(12);
  assert.equal(world.hash(), hash);
  const idle = make(0);
  idle.world.advance(1);
  assert.equal(idle.tracer.jetErosion, 0);
});

test('SEA-15 a bare corner leaves adjacent mobile bed sediment available to a wash', () => {
  const floor = -0.5;
  const thickness = 0.01;
  const porosity = 0.4;
  const bulkDensity = 2650 * (1 - porosity);
  const waterDensity = 1025;
  const dt = 1 / 60;
  const referenceHeight = 0.04;
  const roughnessLength = 0.001;
  const criticalShields = 0.05;
  const criticalStress = criticalShields * (2650 - waterDensity) * 9.80665 * 2.5e-4;
  const speed = (Math.sqrt((2 * criticalStress) / waterDensity) * Math.log(referenceHeight / roughnessLength)) / 0.4;
  const water = {
    medium: 'water',
    cell: [0, 0, 0],
    sample: () => ({ velocity: [speed, 0, 0], density: waterDensity, temperature: 285 }),
  };
  const terrain = new TerrainBed();
  const tracer = TracerSolver.withBedWash();
  // A corner of a one-square-metre cell supplies 1/6 m² of bed. The next forcing point splits
  // its request equally between that depleted corner and the shared vertex with 1/3 m².
  const cornerStock = (thickness * bulkDensity) / 6;
  const cellArea = 0.5 * 0.2;
  const erodibility = (2 * cornerStock) / (cellArea * dt);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(terrain, {
      columns: 1,
      rows: 1,
      width: 1,
      depth: 1,
      elevations: () => floor,
      bedrock: () => floor - thickness,
    })
    .add(tracer, {
      bed: terrain.bed,
      capacity: 2,
      bedWash: { water, bounds: [-0.75, -0.6, 0.25, -0.4], cells: [2, 1], referenceHeight, roughnessLength },
      bedJets: { criticalShields, erodibility, mobileLayer: { thickness, porosity } },
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
    })
    .couple([tracer.id, terrain.id], 'staggered');
  world.advance(1);
  assert.ok(Math.abs(tracer.jetErosion - 2 * cornerStock) < 1e-12, `lifted ${tracer.jetErosion} kg`);
  assert.ok(Math.abs(tracer.budget.water + terrain.volume(floor) * bulkDensity) < 1e-12);
  assert.equal(terrain.refusedVolume(), 0);
  const [corner, adjacent] = [...tracer.particlesOf()];
  assert.ok(Math.abs(corner.mass - cornerStock) < 1e-12);
  assert.ok(Math.abs(adjacent.mass - cornerStock) < 1e-12);
  assert.equal(terrain.elevations()[0], floor - thickness);
  assert.equal(terrain.elevations()[2], floor - thickness * 0.5);
  const first = world.takeSnapshot();
  world.advance(2);
  const hash = world.hash();
  world.restoreSnapshot(first.bytes);
  world.advance(2);
  assert.equal(world.hash(), hash);
});

test('SEA-15 mobile bed exchange stays inside the finite terrain and conserves returning sediment', () => {
  const dt = 1 / 60;
  const floor = -0.5;
  const thickness = 0.025;
  const porosity = 0.4;
  const bulkDensity = 2650 * (1 - porosity);
  const close = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) <= 128 * Number.EPSILON * Math.max(1, Math.abs(expected)));
  const setup = (x) => {
    const terrain = new TerrainBed();
    const tracer = TracerSolver.withBedWash();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(terrain, {
        columns: 2,
        rows: 2,
        width: 1,
        depth: 1,
        elevations: () => floor,
        bedrock: () => floor - thickness,
      })
      .add(tracer, {
        bed: terrain.bed,
        capacity: 4,
        water: {
          ...water,
          sample: (_x, _y, _z, time) => ({
            velocity: [time <= 2 * dt ? 3 : -3, -4, 0],
            density: 1025,
            temperature: 285,
          }),
        },
        bedWash: {
          water: {
            ...water,
            sample: (_x, _y, _z, time) => ({
              velocity: [time <= dt ? 1 : 0, 0, 0],
              density: 1025,
              temperature: 285,
            }),
          },
          bounds: [x - 0.005, -0.01, x + 0.005, 0.01],
          cells: [1, 1],
          referenceHeight: 0.04,
          roughnessLength: 0.001,
        },
        bedJets: { mobileLayer: { thickness, porosity } },
        horizontalDiffusivity: 0,
        verticalDiffusivity: 0,
      })
      .couple([tracer.id, terrain.id], 'staggered');
    return { world, terrain, tracer };
  };

  const outside = setup(0.525);
  outside.world.advance(1);
  assert.equal(outside.tracer.jetErosion, 0, 'An exterior wash may not debit the border vertex.');
  assert.equal(outside.terrain.volume(floor), 0);

  const { world, terrain, tracer } = setup(0.475);
  world.advance(1);
  const mass = tracer.budget.water;
  assert.ok(mass > 0);
  close(-terrain.volume(floor) * bulkDensity, mass);
  const lifted = world.takeSnapshot();
  world.advance(2);
  const [travelling] = tracer.particlesOf();
  close(travelling.position[0], 0.525);
  assert.equal(travelling.state, 'water');
  assert.equal(tracer.budget.bed, 0);
  assert.equal(tracer.budget.water, mass);
  close(-terrain.volume(floor) * bulkDensity, mass);
  world.advance(3);
  const [settled] = tracer.particlesOf();
  close(settled.position[0], 0.475);
  assert.equal(settled.state, 'bed');
  assert.equal(tracer.budget.bed, mass);
  assert.equal(tracer.budget.water, 0);
  close(terrain.volume(floor), 0);
  const finalHash = world.hash();
  world.restoreSnapshot(lifted.bytes);
  world.advance(3);
  assert.equal(world.hash(), finalHash);
});

test('SEA-15 shared sediment writers receive only accepted bed cuts and replay pending parcels', () => {
  const dt = 1 / 60;
  const floor = -1;
  const thickness = 1e-5;
  const porosity = 0.4;
  const grainDensity = 2650;
  const volumeMass = grainDensity * (1 - porosity);
  const acceptedMass = thickness * (4 / 3) * volumeMass;
  const ids = ['tracers', 'other-sediment'];
  const setup = (fail, secondBed) => {
    const terrain = new TerrainBed('bed', { sedimentWriters: [...ids].reverse() });
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(terrain, {
      columns: 1,
      rows: 1,
      width: 2,
      depth: 2,
      elevations: () => floor,
      bedrock: (x, z) => (x === 1 && z === -1 ? floor : floor - thickness),
    });
    const writers = ids.map((id, index) => {
      const tracer = TracerSolver.withSharedBed(id, { porosity });
      const water = {
        medium: 'water',
        cell: [0, 0, 0],
        sample: (_x, _y, _z, time) => ({
          velocity: [0, time > 2 * dt ? -10 : 0, 0],
          density: 1025,
          temperature: 285,
        }),
      };
      world.add(tracer, {
        bed: index === 1 && secondBed ? secondBed : terrain.bed,
        water,
        horizontalDiffusivity: 0,
        verticalDiffusivity: 0,
        capacity: 2,
        bedWash: {
          water: {
            ...water,
            sample: (_x, _y, _z, time) => {
              if (index === 1 && fail.value) throw new Error('wash unavailable');
              return { velocity: [time <= dt ? 8 : 0, 0, 0], density: 1025, temperature: 285 };
            },
          },
          bounds: [-0.5, -0.5, 0.5, 0.5],
          cells: [1, 1],
          referenceHeight: 0.04,
          roughnessLength: 0.001,
        },
        bedJets: { criticalShields: 0.05, erodibility: (index + 1) * 0.01, suspensionReferenceHeight: 0.05 },
      });
      return tracer;
    });
    world.couple([...ids, 'bed'], 'staggered');
    return { world, terrain, writers };
  };
  const close = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) <= 8 * Number.EPSILON * volumeMass, `${actual} vs ${expected}`);
  const differentFootprint = bedSurface(
    { columns: 1, rows: 1, width: 3, depth: 2, centre: [0, 0] },
    new Float32Array(4).fill(floor),
  );
  const incompatible = setup({ value: false }, differentFootprint);
  assert.throws(() => incompatible.world.advance(1), { code: 'unsupported', message: /use the live TerrainBed grid/ });
  assert.deepEqual(incompatible.terrain.elevations(), new Float64Array(4).fill(floor));
  assert.equal(incompatible.writers[1].budget.released, 0);
  const fail = { value: true };
  const { world, terrain, writers } = setup(fail);
  assert.throws(() => world.advance(1), /wash unavailable/);
  assert.deepEqual(terrain.elevations(), new Float64Array(4).fill(floor));
  assert.equal(writers[0].jetErosion + writers[1].jetErosion, 0);
  fail.value = false;
  world.advance(1);
  const clean = setup({ value: false });
  clean.world.advance(1);
  assert.equal(world.hash(), clean.world.hash());

  assert.equal(world.fields.port('tracers').tick, 0);
  assert.equal(world.fields.port('other-sediment:tracers').tick, 0);
  assert.equal(terrain.elevations()[2], floor);
  assert.equal(terrain.elevations()[1], floor - thickness);
  for (const [i, tracer] of writers.entries()) {
    const { accepted } = bedErosionFields(ids[i]);
    const receipt = regionWords(world.memory, world.fields.port(accepted.name).region);
    assert.equal(receipt[2], 0);
    close(receipt[1], ((i + 1) * thickness) / 3);
    close(tracer.sedimentInTransit, ((i + 1) * acceptedMass) / 3);
    assert.equal(tracer.budget.released, 0);
  }
  close(-terrain.volume(floor) * volumeMass, acceptedMass);

  world.shiftOrigin([4, -2, 7]);
  const pending = world.takeSnapshot();
  world.advance(2);
  for (const [i, tracer] of writers.entries()) {
    close(tracer.budget.water, ((i + 1) * acceptedMass) / 3);
    assert.equal(tracer.sedimentInTransit, 0);
    assert.equal([...tracer.particlesOf()].length, 1);
  }
  world.advance(3);
  close(terrain.volume(floor), 0);
  close(writers[0].budget.bed + writers[1].budget.bed, acceptedMass);
  const final = world.takeSnapshot();
  world.restoreSnapshot(pending.bytes);
  world.advance(3);
  assert.deepEqual(world.takeSnapshot().bytes, final.bytes);
});

test('SEA-15 developed radial wall flow transports the water parcels and closes at the bed', () => {
  const bed = bedSurface({ columns: 1, rows: 1, width: 1, depth: 1, centre: [0, 0] }, new Float32Array(4).fill(-1));
  const jet = { height: 0.1, diameter: 0.01, speed: 2, density: 1000, viscosity: 1e-6 };
  const water = submergedJetWallFlow({ jet, bed, stop: 0.1 });
  const radius = 0.1;
  const halfWidth = (0.098 * 3 ** 0.1) ** (1 / 0.9) * radius;
  const y = -1 + halfWidth;
  const dt = 1 / 60;
  const outerMaximum = (1.32 * jet.speed * Math.sqrt(Math.PI) * jet.diameter * 0.5) / radius;
  // Numerically integrate erf at the measured half-width coordinate instead of mirroring the approximation.
  const partitions = 256;
  const dx = 0.68 / partitions;
  let integral = 1 + Math.exp(-(0.68 ** 2));
  for (let i = 1; i < partitions; i++) integral += (i % 2 ? 4 : 2) * Math.exp(-((i * dx) ** 2));
  const erfc = 1 - (2 * dx * integral) / (3 * Math.sqrt(Math.PI));
  const expected = outerMaximum * 1.48 * erfc;
  const right = water.sample(radius, y, 0, dt).velocity;
  assert.ok(Math.abs(right[0] - expected) <= 1.48 * 1.5e-7 * outerMaximum);
  assert.deepEqual(water.sample(-radius, y, 0, dt).velocity, [-right[0], 0, 0]);
  assert.deepEqual(water.sample(radius, -1, 0, dt).velocity, [0, 0, 0]);
  assert.deepEqual(water.sample(0, y, 0, dt).velocity, [0, 0, 0]);
  assert.deepEqual(water.sample(radius, y, 0, 0.1).velocity, [0, 0, 0]);
  assert.throws(() => submergedJetWallFlow({ jet: { ...jet, height: 0.03 }, bed }), { code: 'unsupported' });
  const tracer = new TracerSolver();
  new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(tracer, {
      bed,
      water,
      capacity: 1,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: 'dye', rate: 60, stop: dt, position: [radius, y, 0] }],
    })
    .advance(1);
  const parcel = [...tracer.particlesOf()][0];
  assert.equal(parcel.position[0], radius + right[0] * dt);
  assert.equal(parcel.mass, 1);
});

test('SEA-15 bed wash uses the true sloping bed area and the tangential flow in another origin cell', () => {
  const terrain = new TerrainBed();
  const tracer = new TracerSolver();
  const cellSize = 32;
  const slope = 0.5;
  const normalY = 1 / Math.hypot(1, slope);
  const normalX = -slope * normalY;
  const speed = 0.6;
  const height = 0.04;
  const roughness = 0.001;
  const referenceBottom = -0.75;
  const shear = 1025 * ((0.4 * speed) / Math.log(height / roughness)) ** 2;
  const threshold = 0.05 * (2650 - 1025) * 9.80665 * 0.00025;
  const erodibility = 0.02;
  const samples = [];
  const wash = {
    medium: 'water',
    cell: [1, 1, 1],
    sample(x, y, z) {
      samples.push([x, y, z]);
      return {
        velocity: [speed * normalY + 0.7 * normalX, -speed * normalX + 0.7 * normalY, 0],
        density: 1025,
        temperature: 285,
      };
    },
  };
  const world = new PhysicsWorld({ cellSize, rate: { num: 60, den: 1 } })
    .add(terrain, { columns: 8, rows: 8, width: 2, depth: 2, elevations: (x) => referenceBottom + slope * x })
    .add(tracer, {
      bed: terrain.bed,
      cellSize,
      bedWash: {
        water: wash,
        bounds: [-0.1, -0.05, 0.1, 0.05],
        cells: [1, 1],
        referenceHeight: height,
        roughnessLength: roughness,
      },
      bedJets: { criticalShields: 0.05, erodibility },
    });
  world.advance(1);
  assert.equal(samples.length, 1);
  const expected = [normalX * height - cellSize, referenceBottom + normalY * height - cellSize, -cellSize];
  for (const [axis, value] of samples[0].entries())
    assert.ok(Math.abs(value - expected[axis]) < 1e-12, `${samples[0]} vs ${expected}`);
  const mass = ((0.02 / normalY) * erodibility * (shear / threshold - 1)) / 60;
  assert.ok(Math.abs(tracer.jetErosion - mass) < 1e-14, `${tracer.jetErosion} vs ${mass} kg`);
});

test('SEA-15 propeller wash predicts held-out dry sediment loading from five vessel movements', (t) => {
  // U.S. Navy (2010), §5.2 and Tables 5-5 and 5-7. The 1996 field measurements
  // are total source masses divided by vessel units. The steady forcing is the
  // separate representative tug calculation in Fig. 5-3, not the observed plume.
  const measuredMean = 1166;
  const measuredScatter = 503;
  const publishedModel = 1422;
  const duration = 900;
  const { bounds, cells, stressMillipascals } = sanDiegoWash;
  const [minX, minZ, maxX, maxZ] = bounds;
  const [nx, nz] = cells;
  const density = 1026;
  const gravity = 9.80665;
  const grains = { density: 2650, diameter: 0.000063, shape: 0.7, colour: [0.5, 0.4, 0.3] };
  const criticalStress = 0.17;
  // Paleta Creek PRISM (2006), Table 5-28, initial rates from the separate P17 and P04
  // deployment and duplicate runs. Use all points in the published forcing range up
  // to 0.85 Pa. Column two is in 10^-6 g/cm²/s. The slope is fixed from these inputs.
  const coreRates = [
    [0.226, 0.8],
    [0.309, 2.7],
    [0.433, 32.2],
    [0.557, 45.6],
    [0.729, 98.6],
    [0.225, 0.6],
    [0.309, 4.4],
    [0.225, 1.1],
    [0.309, 7.0],
    [0.433, 22.1],
    [0.557, 42.1],
    [0.729, 130.6],
    [0.225, 2.4],
    [0.309, 14.8],
    [0.433, 28.6],
    [0.557, 53.8],
  ];
  let normal = 0;
  let product = 0;
  for (const [stress, rate] of coreRates) {
    const excess = (stress - criticalStress) / criticalStress;
    normal += excess * excess;
    product += excess * rate * 1e-5; // 1 g/cm² = 10 kg/m².
  }
  const erodibility = product / normal;
  const criticalShields = criticalStress / ((grains.density - density) * gravity * grains.diameter);
  const referenceHeight = 0.15;
  const roughnessLength = 0.00023 / 30;
  const velocityScale = Math.log(referenceHeight / roughnessLength) / 0.4;
  const tracer = new TracerSolver();
  const reportWash = {
    medium: 'water',
    cell: [0, 0, 0],
    sample(x, _y, z, _time, out) {
      const i = Math.floor(((x - minX) * nx) / (maxX - minX));
      const j = Math.floor(((z - minZ) * nz) / (maxZ - minZ));
      const tau = stressMillipascals[j]?.[i] / 1000;
      assert.ok(
        Number.isFinite(tau) && tau >= 0,
        JSON.stringify({ x, z, i, j, tau, samples: stressMillipascals.length }),
      );
      // Express the plotted surface stress as its equivalent velocity at the
      // sample plane, without estimating a second hydrodynamic transfer.
      out.velocity[0] = Math.sqrt(tau / density) * velocityScale;
      out.velocity[1] = out.velocity[2] = 0;
      out.density = density;
      out.temperature = 285;
      return out;
    },
  };
  const world = new PhysicsWorld({ gravity: [0, -gravity, 0] }).add(tracer, {
    waterDensity: density,
    bed: 10.5,
    capacity: nx * nz,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    bedWash: { water: reportWash, bounds, cells, referenceHeight, roughnessLength },
    bedJets: { grains, erodibility, criticalShields },
  });
  const snapshot = world.takeSnapshot();
  // Under the report's steady 15 min operating assumption, the gross source
  // integral is linear in duration. There is no preexisting water-column mass.
  const context = { tick: 0, level: 0, seed: 0, inputs: new Map(), cell: [0, 0, 0] };
  tracer.step(context, duration);
  const mass = tracer.jetErosion;
  const accepted = world.hash();
  assert.ok(Math.abs(mass - tracer.budget.released) < 1e-8);
  assert.ok(Math.abs(mass - tracer.budget.water) < 1e-8);
  assert.ok(Math.abs(mass - measuredMean) <= measuredScatter, `${mass} kg vs ${measuredMean} ± ${measuredScatter}`);
  assert.ok(Math.abs(mass - measuredMean) <= Math.abs(publishedModel - measuredMean));
  assert.ok(Array.from(tracer.particlesOf()).length < nx * nz, 'Wash stays below parcel capacity.');
  world.restoreSnapshot(snapshot.bytes);
  tracer.step(context, duration);
  assert.equal(world.hash(), accepted);
  t.diagnostic(
    `accepted ${mass.toFixed(1)} kg, measured ${measuredMean} ± ${measuredScatter} kg/VU, published ${publishedModel} kg`,
  );
});

test('SEA-15 the native bow tunnel jet cuts and advects the same dry sand from the live bed', async () => {
  await Physics.load();
  const dt = 1 / 60;
  const model = KVLCC2_L7;
  const density = 1025;
  const bulk = 2650 * 0.6;
  const bottom = -0.5;
  const height = 0.05;
  const roughness = 0.001;
  const jetX = 2;
  const jetZ = -0.7;
  const physics = new Physics(null, { fixedTimestep: dt, gravity: [0, 0, 0] });
  const body = physics.addBody(null, {
    position: [0, 0, 0],
    colliders: {
      shape: 'box',
      halfExtents: [model.length / 2, model.draught, model.beam / 2],
      mass: density * model.volume,
    },
  });
  const ship = new ShipSolver();
  const terrain = new TerrainBed();
  const tracer = TracerSolver.withBedWash();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(new RigidSolver(), { physics })
    .add(ship, {
      ships: [
        {
          row: body.row,
          model,
          thruster: { diameter: 0.2, power: 5, position: jetX },
          thrusterOutlet: { halfSpan: 0.43, depth: -(bottom + height) },
        },
      ],
    })
    .add(terrain, {
      columns: 20,
      rows: 12,
      width: 5,
      depth: 3,
      elevations: () => bottom,
      bedrock: () => bottom - 0.025,
    })
    .add(tracer, {
      bed: terrain.bed,
      water: ship.water,
      bedWash: {
        water: ship.water,
        bounds: [jetX - 0.05, jetZ - 0.05, jetX + 0.05, jetZ + 0.05],
        cells: [1, 1],
        referenceHeight: height,
        roughnessLength: roughness,
      },
      bedJets: { mobileLayer: { thickness: 0.025, porosity: 0.4 } },
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
    })
    .couple(['ship', 'rigid', 'tracers', 'bed'], 'staggered');
  const bedBefore = terrain.volume(bottom);
  const controls = ship.control(0);
  world.advance(1);
  assert.equal(tracer.jetErosion, 0);
  controls.thruster = 1;
  world.advance(2);
  assert.ok(ship.status(0).thruster > 0);
  const velocity = ship.water.sample(jetX, bottom + height, jetZ, 2 * dt).velocity;
  assert.ok(velocity[2] < 0);
  const raised = tracer.jetErosion;
  assert.ok(raised > 0 && raised === tracer.budget.water);
  assert.ok(Math.abs((bedBefore - terrain.volume(bottom)) * bulk - raised) < 1e-12);
  assert.equal(terrain.refusedVolume(), 0);
  const snapshot = world.takeSnapshot();
  world.advance(3);
  assert.ok(tracer.particlesOf().next().value.position[2] < jetZ);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(3);
  assert.equal(world.hash(), hash);
});

test('SEA-15 dense sand pickup reduces error against independent high-velocity flume erosion', (t) => {
  // Heijmeijer et al. (2022), Tables 2–3 and Figure 11. Independent shear and bed retreat in the BOKA flume.
  const observations = [
    [3.5, 4],
    [10, 7],
    [43, 28],
    [62, 29],
  ];
  const material = { density: 2650, diameter: 125e-6, colour: [0.7, 0.6, 0.4] };
  const waterDensity = 1000;
  const porosity = 0.43;
  const bulkDensity = material.density * (1 - porosity);
  const referenceHeight = 0.02;
  const roughnessLength = 0.0001;
  const width = 0.1;
  const area = width * width;
  const measure = (shear, denseSand) => {
    const terrain = new TerrainBed();
    const tracer = TracerSolver.withBedWash();
    const speed = (Math.sqrt(shear / waterDensity) * Math.log(referenceHeight / roughnessLength)) / 0.4;
    const fluid = {
      medium: 'water',
      cell: [0, 0, 0],
      sample: () => ({ velocity: [speed, 0, 0], density: waterDensity, temperature: 293 }),
    };
    const bottom = -0.3;
    const thickness = 0.08;
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(terrain, {
      columns: 8,
      rows: 8,
      width: 0.4,
      depth: 0.4,
      elevations: () => bottom,
      bedrock: () => bottom - thickness,
    });
    world.add(tracer, {
      bed: terrain.bed,
      waterDensity,
      viscosity: 1e-6,
      bedWash: {
        water: fluid,
        bounds: [-width / 2, -width / 2, width / 2, width / 2],
        cells: [1, 1],
        referenceHeight,
        roughnessLength,
      },
      bedJets: { grains: material, denseSand, mobileLayer: { thickness, porosity } },
    });
    world.couple(['tracers', 'bed'], 'staggered');
    const before = terrain.volume(bottom);
    world.advance(1);
    assert.equal(terrain.refusedVolume(), 0);
    assert.ok(Math.abs((before - terrain.volume(bottom)) * bulkDensity - tracer.jetErosion) < 1e-12);
    return ((tracer.jetErosion * 60) / area / bulkDensity) * 1000;
  };
  const grainStress = (material.density - waterDensity) * 9.80665 * material.diameter;
  assert.equal(measure(grainStress / 2, true), measure(grainStress / 2, false));
  let baseline = 0;
  let damped = 0;
  let worst = 1;
  for (const [stress, rate] of observations) {
    const original = measure(stress, false);
    const updated = measure(stress, true);
    assert.ok(Math.abs(original / updated - stress / grainStress) < 1e-12);
    baseline += Math.log(original / rate) ** 2;
    damped += Math.log(updated / rate) ** 2;
    worst = Math.max(worst, rate / updated, updated / rate);
  }
  assert.ok(damped < baseline, 'damping must reduce the pooled error, including the highest shear runs');
  t.diagnostic(
    `RMS log erosion error ${Math.sqrt(baseline / observations.length).toFixed(3)} → ${Math.sqrt(damped / observations.length).toFixed(3)}. Worst ratio ${worst.toFixed(2)}.`,
  );
});

function estuarineFlocSpeed(diameter) {
  const primary = 40e-6;
  const stokes = ((2650 / 1025 - 1) * 9.80665 * primary * diameter) / 18e-6;
  let lo = 0;
  let hi = stokes;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (mid * (1 + 0.15 * ((mid * diameter) / 1e-6) ** 0.687) < stokes) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

test('SEA-15 Winterwerp floc growth converges to the integrated settling path under fixed exposure', () => {
  const primary = 40e-6;
  const equilibrium = 120e-6;
  const seconds = 1.5;
  const G = 4;
  const breakup = 1e8;
  const aggregation = 40_000;
  const concentration = 0.4;
  const primitive = (x) => Math.log(x / (1 - x)) - 1 / x;
  const start = primitive(primary / equilibrium);
  const lambda = 0.5 * breakup * G ** 1.5 * equilibrium ** 2;
  const exactSpeed = (time) => {
    const target = start + lambda * time;
    let lo = primary / equilibrium;
    let hi = 1;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (primitive(mid) < target) lo = mid;
      else hi = mid;
    }
    return estuarineFlocSpeed((equilibrium * (lo + hi)) / 2);
  };
  // Composite Simpson quadrature of the independent implicit diameter solution.
  const intervals = 1024;
  const h = seconds / intervals;
  let exact = exactSpeed(0) + exactSpeed(seconds);
  for (let i = 1; i < intervals; i++) exact += (i % 2 ? 4 : 2) * exactSpeed(i * h);
  exact *= h / 3;
  const errors = [1, 2].map((factor) => {
    // Scaling both kinetic coefficients changes only the time coordinate of the held exposure.
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: 'silt', position: [0, -1, 0], rate: 60, stop: 1 / 60 }],
      flocculation: {
        aggregation: aggregation / factor,
        breakup: breakup / factor,
        environment: { concentration, shearRate: G },
      },
    });
    world.advance(seconds * factor * 60);
    const [parcel] = [...tracer.particlesOf()];
    assert.equal(tracer.budget.water, 1);
    return Math.abs((-1 - parcel.position[1]) / factor - exact);
  });
  assert.ok(errors[0] < 3e-5 && errors[1] < errors[0], `${errors}`);
  assert.ok(Math.abs(errors[0] / errors[1] - 2) < 0.2, `${errors}`);
});

test('SEA-15 shear-limited breakup predicts the held-out Tran dilution trials', (t) => {
  // Tran et al. (2018), Set B. Mean D50 and its temporal sample SD over eleven 1-minute measurements
  // centred at preparation, dilution start, midpoint, end and 30 minutes after each dilution.
  const trials = [
    [
      50,
      [
        [133.88, 6.88],
        [135.39, 6.19],
        [116.7, 7.54],
        [84.18, 7.01],
        [79.61, 3.53],
      ],
    ],
    [
      100,
      [
        [124.99, 5.2],
        [133.14, 8.23],
        [121.94, 5.46],
        [80.69, 3.16],
        [85.1, 4.81],
      ],
    ],
    [
      200,
      [
        [137.7, 7.04],
        [130.42, 14.25],
        [121.91, 4.08],
        [78.71, 3.4],
        [82.82, 7.68],
      ],
    ],
  ];
  const primary = 5e-6;
  const viscosity = 1e-6;
  const waterDensity = 1000;
  const yieldForce = 1e-10;
  const grain = { density: 2650, diameter: primary, colour: [0.21, 0.18, 0.14] };
  const targetShear = 50;
  const rate = 60;
  const timeScale = 300;
  const labSecondsPerStep = timeScale / rate;
  // Kuprenas et al. (2018), §4.2. Transform the published Set A coefficients to the n_f=2 SI form.
  // Multiplying both rates by the clock scale preserves the competition and stands for 5 s of lab time per tick.
  const aggregation = (0.45 * timeScale) / (grain.density * primary);
  const breakup = (1.16e-6 * timeScale * Math.sqrt((waterDensity * viscosity) / yieldForce)) / primary;
  const stokesFactor = ((grain.density / waterDensity - 1) * 9.80665 * primary) / (18 * viscosity);
  let squaredError = 0;
  let observedVariance = 0;
  let maximumError = 0;
  for (const [duration, observed] of trials) {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: rate, den: 1 } }).add(tracer, {
      capacity: 1,
      bed: 500,
      viscosity,
      waterDensity,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: grain, position: [0, -1, 0], rate, stop: 1 / rate }],
      flocculation: {
        material: grain,
        aggregation,
        breakup,
        yieldForce,
        environment: (_x, _y, _z, time) => ({
          concentration: 0.4 - 0.35 * Math.min(1, Math.max(0, (time * timeScale) / 60 - 60) / duration),
          shearRate: targetShear,
        }),
      },
    });
    const times = [30, 60, 60 + duration / 2, 60 + duration, 90 + duration];
    const height = () => tracer.particlesOf().next().value.position[1];
    let snapshot;
    for (const [i, minute] of times.entries()) {
      const tick = (minute * 60) / labSecondsPerStep;
      world.advance(tick - 1);
      const previous = height();
      world.advance(tick);
      const speed = (previous - height()) * rate;
      // Invert the independently evaluated drag balance, using only the observed terminal displacement.
      let lower = speed / stokesFactor;
      let upper = 0.01;
      for (let k = 0; k < 43; k++) {
        const d = (lower + upper) / 2;
        if (speed * (1 + 0.15 * ((speed * d) / viscosity) ** 0.687) > stokesFactor * d) lower = d;
        else upper = d;
      }
      const actual = 1e6 * (lower + upper) * 0.5;
      const [reference, scatter] = observed[i];
      const error = Math.abs(actual - reference);
      squaredError += error ** 2;
      observedVariance += scatter ** 2;
      maximumError = Math.max(maximumError, error);
      assert.equal(tracer.budget.water, 1);
      if (i === 2) snapshot = world.takeSnapshot();
    }
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    world.advance((times.at(-1) * 60) / labSecondsPerStep);
    assert.equal(world.hash(), hash);
  }
  const rmsError = Math.sqrt(squaredError / 15);
  const pooledScatter = Math.sqrt(observedVariance / 15);
  assert.ok(rmsError <= pooledScatter, `RMS error ${rmsError} µm vs measured scatter ${pooledScatter} µm`);
  t.diagnostic(
    `Set B RMS ${rmsError.toFixed(2)} µm, measured scatter ${pooledScatter.toFixed(2)} µm, peak ${maximumError.toFixed(2)} µm.`,
  );
});

test('SEA-15 shear-limited flocculation refuses invalid yield force', () => {
  for (const yieldForce of [0, -1e-10, Infinity, NaN, 1e-8]) {
    assert.throws(
      () =>
        new PhysicsWorld().add(new TracerSolver(), {
          flocculation: {
            aggregation: 30,
            breakup: 700,
            yieldForce,
            environment: { concentration: 0.4, shearRate: 50 },
          },
        }),
      /finite positive yieldForce/,
    );
  }
});

test('SEA-15 removing suspended concentration breaks mature flocs back toward primary grains and replays', () => {
  const primary = 40e-6;
  const mature = 120e-6;
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(tracer, {
    capacity: 1,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    sources: [{ material: 'silt', position: [0, -1, 0], rate: 60, stop: 1 / 60 }],
    flocculation: {
      initialDiameter: mature,
      aggregation: 40_000,
      breakup: 1e8,
      environment: (_x, _y, _z, time) => ({ concentration: time <= 1 ? 0.4 : 0, shearRate: 4 }),
    },
  });
  const height = () => tracer.particlesOf().next().value.position[1];
  world.advance(60);
  assert.ok(Math.abs(-1 - height() - estuarineFlocSpeed(mature)) < 1e-12);
  const snapshot = world.takeSnapshot();
  world.advance(60 * 29);
  const before = height();
  world.advance(60 * 30);
  assert.ok(Math.abs(before - height() - estuarineFlocSpeed(primary)) < 2e-10);
  assert.equal(tracer.budget.water, 1);
  assert.equal(tracer.budget.released, 1);
  const hash = world.hash();
  world.restoreSnapshot(snapshot.bytes);
  world.advance(60 * 30);
  assert.equal(world.hash(), hash);
});

test('SEA-15 fixed measured aggregate sizes improve held-out Wax Lake Delta settling predictions', (t) => {
  // Nghiem et al. (2024), Fig. 6. Site median of the sample-wise number-weighted RMS primary diameter,
  // then geometric mean of optical diameters and displacement speeds. Units are µm and mm/s.
  const profiles = [
    { id: 'WDs21-DP18', primary: 3.75428, aggregate: 157.52492, observed: 0.455868 },
    { id: 'WDs21-DP19', primary: 1.56645, aggregate: 131.43677, observed: 0.299166 },
    { id: 'WDs21-DP22', primary: 3.25672, aggregate: 122.10597, observed: 0.452429 },
    { id: 'Wf21B-DP08', primary: 1.52641, aggregate: 122.00899, observed: 0.830128 },
  ];
  const settling = (primary, aggregate) => {
    const tracer = new TracerSolver();
    const grain = { density: 2650, diameter: primary * 1e-6, colour: [0.45, 0.35, 0.2] };
    const rate = { num: 60, den: 1 };
    const world = new PhysicsWorld({ rate }).add(tracer, {
      capacity: 1,
      waterDensity: 1000,
      viscosity: 1e-6,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: grain, position: [0, -1, 0], rate: 60, stop: 1 / 60 }],
      flocculation:
        aggregate === undefined
          ? undefined
          : {
              material: grain,
              initialDiameter: aggregate * 1e-6,
              aggregation: 0,
              breakup: 1,
              environment: { concentration: 0, shearRate: 0 },
            },
    });
    world.advance(60);
    const [parcel] = [...tracer.particlesOf()];
    assert.equal(parcel.mass, 1);
    assert.equal(tracer.budget.water, 1);
    return (-1 - parcel.position[1]) * 1000;
  };
  let baseline = 0;
  let cohesive = 0;
  let worst = 1;
  const predictions = [];
  for (const { id, primary, aggregate, observed } of profiles) {
    const ordinary = settling(primary);
    const floc = settling(primary, aggregate);
    assert.ok(Math.abs(Math.log(floc / observed)) < Math.abs(Math.log(ordinary / observed)), id);
    baseline += Math.log(ordinary / observed) ** 2;
    cohesive += Math.log(floc / observed) ** 2;
    worst = Math.max(worst, observed / floc, floc / observed);
    predictions.push(floc.toFixed(3));
  }
  t.diagnostic(
    `Predicted ${predictions.join(', ')} mm/s. RMS log speed error ${Math.sqrt(baseline / profiles.length).toFixed(3)} → ${Math.sqrt(cohesive / profiles.length).toFixed(3)}. Worst ratio ${worst.toFixed(2)}.`,
  );
});

test('SEA-15 freshwater equilibrium settling reaches the held-out Wax Lake fall tracks', (t) => {
  // Nghiem et al. 2024, depthprofile_data.csv, Wf21B-DP08. These drivers come from the flow,
  // sediment and water surveys. Camera displacements are held out.
  const site = {
    medianPrimaryDiameter: 6.36105502548805e-6,
    kolmogorovScale: 393.077297314402e-6,
    mudVolumeFraction: 5.33480243326983e-6,
    organicCoverFraction: 0.028964946475139,
    aluminiumSiliconRatio: 0.233576924918163,
    relativeChargeDensity: 1.61365782940375e-5,
  };
  // All positive tracked fall speeds in floccam.csv, Wf21B-DP08-FC02, in mm/s.
  const observed = [
    3.70587461, 0.580658974, 0.665234287, 1.258425093, 0.728962527, 0.609308921, 0.577926915, 0.78988115, 0.627351738,
    0.733082677, 1.352438607, 1.276182138, 1.195655235, 1.504478349, 1.562813894, 0.854223462, 0.988755547, 0.756620191,
    0.818186647, 0.997035888, 0.481424431, 0.927971512, 0.657497106, 0.790830494, 0.782130241, 0.739997659, 0.805235555,
    0.604647112, 0.657060757, 0.575571018, 0.659079373, 0.871588527, 0.565292008, 0.521723799,
  ];
  const grain = { density: 2650, diameter: 1.52641e-6, colour: [0.45, 0.35, 0.2] };
  const makeWorld = (freshwaterSettling) => {
    const tracer = new TracerSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
    world.add(tracer, {
      capacity: 1,
      waterDensity: 1000,
      viscosity: 1e-6,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: grain, position: [0, -1, 0], rate: 60, stop: 1 / 60 }],
      flocculation: {
        material: grain,
        initialDiameter: 122.00899e-6,
        aggregation: 0,
        breakup: 1,
        environment: { concentration: 0, shearRate: 0 },
        freshwaterSettling,
      },
    });
    const fall = () => (-1 - tracer.particlesOf().next().value.position[1]) * 1000;
    return { tracer, world, fall };
  };
  const original = makeWorld();
  original.world.advance(60);
  const trial = makeWorld(site);
  trial.world.advance(30);
  const halfway = trial.world.takeSnapshot();
  trial.world.advance(60);
  const prediction = trial.fall();
  assert.equal(trial.tracer.budget.water, 1);
  assert.equal(trial.tracer.budget.released, 1);
  const expectedState = trial.world.takeSnapshot();
  trial.world.restoreSnapshot(halfway.bytes);
  trial.world.advance(60);
  assert.deepEqual(trial.world.takeSnapshot().bytes, expectedState.bytes);
  assert.throws(() => makeWorld({ ...site, relativeChargeDensity: 0 }), { code: 'unsupported' });

  const logSpeed = observed.map(Math.log);
  const logMean = logSpeed.reduce((sum, x) => sum + x, 0) / logSpeed.length;
  const scatter = Math.sqrt(logSpeed.reduce((sum, x) => sum + (x - logMean) ** 2, 0) / (logSpeed.length - 1));
  // The archived authors’ prediction gives a separate comparison on the same deployment, with the same measured target.
  const archivedPrediction = 0.728821131854742;
  const error = (speed) => Math.abs(Math.log(speed) - logMean);
  assert.ok(error(prediction) <= scatter);
  assert.ok(error(prediction) <= error(archivedPrediction));
  assert.ok(error(original.fall()) > scatter);
  t.diagnostic(
    JSON.stringify({
      measuredGeometricMean: Math.exp(logMean),
      logScatter: scatter,
      prediction,
      archivedPrediction,
      original: original.fall(),
    }),
  );
});
