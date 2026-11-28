import assert from 'node:assert/strict';
import test from 'node:test';
import { RealFft2 } from '@margoengine/math/fft';
import { wakeRainSource, wakeRainSources, WakeSolver } from '../dist/sea.js';
import { PhysicsWorld, regionWords } from '../dist/world.js';

const n = 64;
const gravity = 9.81;
const initialCell = [-79_000_002, 33_490_000, 27_000_001];
const shift = [83_100, -17_500, 26_210];

function integratedWeight(row, grid) {
  const {
    cells: [nx, nz],
    cellSize,
    origin: [x0, z0],
  } = grid;
  let w = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const r = Math.hypot(x0 + (i + 0.5) * cellSize - row.x, z0 + (j + 0.5) * cellSize - row.z);
      if (r < row.radius) w += 0.5 * (1 + Math.cos((Math.PI * r) / row.radius)) * cellSize * cellSize;
    }
  }
  return w;
}

function legacy(drop, grid, dt) {
  const row = {
    ...drop,
    radius: Math.max(grid.cellSize, drop.diameter / 2),
    volume: (Math.PI * drop.diameter ** 3) / 6,
  };
  row.pressure = (drop.density * row.volume * drop.fallSpeed) / (integratedWeight(row, grid) * dt);
  return row;
}

function waveEnergy(heights, potential, grid, water, fft) {
  const height = fft.forward(heights);
  const phi = fft.forward(potential);
  const dx = grid.cellSize;
  const half = n / 2 + 1;
  let total = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < half; i++) {
      const k = (2 * Math.PI * Math.hypot(i, Math.min(j, n - j))) / (n * dx);
      const at = 2 * (j * half + i);
      const e = (water.density * gravity + water.surfaceTension * k * k) * (height[at] ** 2 + height[at + 1] ** 2);
      const q = water.density * k * Math.tanh(k * water.depth) * (phi[at] ** 2 + phi[at + 1] ** 2);
      total += (i === 0 || i === n / 2 ? 1 : 2) * (e + q);
    }
  }
  return (total * dx * dx) / (2 * n * n);
}

function impact(row, grid, water, level, replay) {
  const hz = 60 * 2 ** level;
  const wake = new WakeSolver();
  const world = new PhysicsWorld({ rate: { num: hz, den: 1 }, gravity: [0, -gravity, 0] });
  world.add(
    wake,
    {
      ...grid,
      ...water,
      kinematicViscosity: 1e-6,
      sponge: 0,
      rate: level,
      sources: (time) => (time < 1 / hz ? [row] : []),
    },
    initialCell,
  );
  const start = world.takeSnapshot();
  world.shiftOrigin(shift);
  world.advance(1);
  assert.deepEqual(
    world.cellOf('wake'),
    initialCell.map((value, axis) => value - shift[axis]),
  );
  const energy = waveEnergy(
    wake.heights(),
    regionWords(world.memory, wake.stateRegions()[1]),
    grid,
    water,
    new RealFft2(n, n),
  );
  const volume = wake.heights().reduce((sum, h) => sum + h, 0) * grid.cellSize ** 2;
  assert.ok(Math.abs(volume / row.volume - 1) < 2e-12);
  if (replay) {
    const captured = world.takeSnapshot().bytes;
    world.restoreSnapshot(start.bytes);
    world.shiftOrigin(shift);
    world.advance(1);
    assert.deepEqual(world.takeSnapshot().bytes, captured);
  }
  return energy;
}

// Craeye et al. (1999) §II supplies the 2.8 mm geometry and 5.5 m fall rate;
// Moisy, Rabaud and Salsac (2009) §6 supplies the 1 mm, 1 cm drop and 4 cm depth.
// No measured ring data set any source coefficient. The comparator here is
// the maximum available contact energy of the incoming equivalent sphere.
test('rain conserves deposited volume and impulse within the incident energy at three live wake rates', (t) => {
  const geometries = [
    { diameter: 0.0028, fallSpeed: 7.2726, depth: 0.2, surfaceTension: 0.06, waterDensity: 1025 },
    {
      diameter: 0.001,
      fallSpeed: Math.sqrt(2 * gravity * 0.01),
      depth: 0.04,
      surfaceTension: 0.07,
      waterDensity: 1000,
    },
  ];
  const dropSurfaceTension = 0.073;
  for (const { diameter, fallSpeed, depth, surfaceTension, waterDensity } of geometries) {
    for (const cellSize of [0.0005, 0.00025]) {
      const grid = { cells: [n, n], cellSize, origin: [(-n * cellSize) / 2, (-n * cellSize) / 2] };
      const water = { density: waterDensity, depth, surfaceTension };
      const drop = { x: 0.37 * cellSize, z: -0.21 * cellSize, diameter, fallSpeed, density: 1000 };
      const mass = (drop.density * Math.PI * diameter ** 3) / 6;
      const available =
        mass * (0.5 * fallSpeed ** 2 + (gravity * diameter) / 2) + dropSurfaceTension * Math.PI * diameter ** 2;
      const receipts = [];
      for (const level of [0, 4, 7]) {
        const hz = 60 * 2 ** level;
        const dt = 1 / hz;
        const row = wakeRainSource(drop, grid, dt, {
          density: water.density,
          gravity,
          surfaceTension,
          dropSurfaceTension,
        });
        const energy = impact(row, grid, water, level, level === 7);
        assert.ok(energy > 0 && energy <= available, `${energy} J against ${available} J at ${hz} Hz`);
        assert.ok(
          Math.abs((row.pressure * integratedWeight(row, grid) * dt) / (mass * fallSpeed) - 1) < 48 * Number.EPSILON,
        );
        receipts.push({ hz, radius: row.radius, energy, available });
      }
      assert.equal(receipts[0].radius, receipts[1].radius);
      assert.equal(receipts[1].radius, receipts[2].radius);
      const former = impact(legacy(drop, grid, 1 / 960), grid, water, 4, false);
      assert.ok(former > 2 * available, `the former drop disk gives ${former} J for ${available} J`);
      t.diagnostic(JSON.stringify({ diameter, cellSize, former, receipts }));
    }
  }
});

test('an impact must leave room for its momentum and energy support on the actual grid', () => {
  const grid = { cells: [n, n], cellSize: 0.0005, origin: [0, 0] };
  const dt = 1 / 960;
  const drop = { x: 0.0016, z: 0.01, diameter: 0.0028, fallSpeed: 7.2726 };
  assert.throws(() => wakeRainSource(drop, grid, dt), /more surrounding water grid.*#physics-wake/);
  assert.throws(
    () => wakeRainSource({ ...drop, x: 0.01 }, grid, dt, { surfaceTension: NaN }),
    /finite nonnegative.*#physics-wake/,
  );
});

test('rain source helpers report corrective errors for absent drops and invalid contact rows', () => {
  const grid = { cells: [n, n], cellSize: 0.001, origin: [0, 0] };
  const dt = 1 / 60;
  const precipitation = { cell: [0, 0, 0], sample: () => ({ rain: { rate: 0, impactRate: 0, energyFlux: 0 } }) };
  assert.throws(() => wakeRainSource(null, grid, dt), /impact as a drop.*#physics-wake/);
  assert.throws(() => wakeRainSources({ grid, dt, precipitation, impacts: null }), /ordered array.*#physics-wake/);
  assert.throws(
    () => wakeRainSources({ grid, dt, precipitation, impacts: [null] }),
    /contact rows with time.*#physics-wake/,
  );
});
