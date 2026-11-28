import assert from 'node:assert/strict';
import test from 'node:test';
import { FoamSolver } from '../../dist/foam.js';
import { FiniteQuayWake } from '../../dist/loads.js';
import { WAKE_BREAKING_HEADER_WORDS, WAKE_BREAKING_WORDS, WAKE_SOURCE_LAYOUT } from '../../dist/sea.js';
import { waveActionBoundary, WaveSolver } from '../../dist/waves.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';
import { resolvedWakeBreakingCentres } from '../../src/sea/wake-breaking.ts';

const gravity = 9.81;
const depth = 0.4;
const dx = 0.125;
const cells = [64, 16];
const origin = [-4, -1];
const layers = 8;
const depths = Array.from({ length: layers + 1 }, (_, i) => (depth * i) / layers);
const k = Math.PI / 2;
const vertical = k * Math.tanh(k * depth);
const omega = Math.sqrt(gravity * vertical);
const startCell = [-820_620_101, 18_001_987, 102_376_225];
const shift = [10_217, -44_019, 78_601];
const rebased = startCell.map((value, axis) => value - shift[axis]);
const wakeSourceField = {
  name: 'quay-crest-forcing',
  kind: 'particleSet',
  quantity: 'seaSource',
  unit: 'SI',
  centring: 'particle',
};

class SurfacePulse {
  constructor(row) {
    this.row = row;
  }

  describe() {
    return {
      id: 'crest-pulse',
      rate: 0,
      stableRate: () => 0,
      fields: [{ field: wakeSourceField, access: 'write' }],
    };
  }

  init(host) {
    this.host = host;
    this.region = host.allocate(wakeSourceField.name, 40, 'f64', WAKE_SOURCE_LAYOUT);
    this.step({ tick: -1 });
  }

  step({ tick }) {
    regionWords(this.host.memory, this.region).set(this.row(tick));
  }

  importPorts() {}
  exportPorts(tick) {
    return [{ field: wakeSourceField.name, region: this.region, tick, cell: this.host.cell }];
  }

  stateRegions() {
    return [this.region];
  }

  extraState() {
    return [];
  }
}

function fixture({
  ratio = 0.99,
  breaking = true,
  readPort = true,
  barriers = false,
  pulse,
  hull = false,
  density = 1025,
} = {}) {
  const wake = new FiniteQuayWake('finiteQuayWake', {
    breaking: breaking ? { capacity: 256 } : undefined,
    surface: pulse ? wakeSourceField : undefined,
  });
  const foam = new FoamSolver('foam', readPort ? wake.breakingField : undefined);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -gravity, 0], cellSize: 1024 });
  const wave = {
    frequencies: Float64Array.of(0.25, 0.5),
    directions: Float64Array.of(0, Math.PI),
    energy: new Float64Array(4),
    depth,
    density: 1025,
  };
  const h = (ratio * vertical) / (k * k);
  const [nx, nz] = cells;
  const count = nx * nz * layers;
  const mask = new Uint8Array(count);
  // A submerged obstacle with every surface cell above it still open.
  mask[58 + nx * 10 + nx * nz * 4] = 1;
  const openZ =
    barriers &&
    Float64Array.from({ length: count }, (_, i) => {
      const z = Math.floor(i / nx) % nz;
      return z === 7 ? 0 : z === 4 ? 0.4 : 1;
    });
  if (pulse) world.add(new SurfacePulse(pulse), {}, startCell);
  world.add(
    wake,
    {
      cells,
      cellSize: dx,
      depths,
      origin,
      density,
      pressureAtDepth: true,
      ...(openZ ? { openZ } : {}),
      ...(hull
        ? { hull: { mask, centre: [3.3, -0.2, 0.3], velocity: (t) => [0.001 * Math.sin(t), 0, 0, 0, 0, 0] } }
        : {}),
      initial(x) {
        const edge = Math.min(1, Math.max(0, (4 - Math.abs(x)) / 1.5));
        const taper = 0.5 - 0.5 * Math.cos(Math.PI * edge);
        return [taper * h * Math.cos(k * x), taper * ((h * omega) / vertical) * Math.sin(k * x)];
      },
    },
    startCell,
  );
  world.add(
    foam,
    {
      cells: [32, 8],
      cellSize: 2 * dx,
      waves: {
        get cell() {
          return world.cellOf('finiteQuayWake');
        },
        sample: () => wave,
      },
      bubbles: false,
      windrows: false,
    },
    startCell,
  );
  if (pulse) world.couple(['crest-pulse', 'finiteQuayWake', 'foam'], 'staggered');
  return { world, wake, foam };
}

function portOf({ world, wake }) {
  return world.fields.port(wake.breakingField.name);
}

function rowsOf(fixture) {
  return regionWords(fixture.world.memory, portOf(fixture).region);
}

function records(words) {
  return Array.from({ length: words[0] }, (_, i) => {
    const j = WAKE_BREAKING_HEADER_WORDS + i * WAKE_BREAKING_WORDS;
    return words.subarray(j, j + WAKE_BREAKING_WORDS);
  });
}

test('a finite quay publishes physical crest candidates to live foam and spray without changing the wave state', (t) => {
  const live = fixture();
  const disconnected = fixture({ readPort: false });
  const below = fixture({ ratio: 0.69 });
  const legacy = fixture({ breaking: false });
  assert.deepEqual(rowsOf(live).slice(0, 3), Float64Array.of(0, 0, dx));
  assert.equal(legacy.wake.breakingField, undefined);
  assert.deepEqual(legacy.wake.extraState(), []);
  assert.deepEqual(
    legacy.wake.describe().fields.map((entry) => entry.field.name),
    [legacy.wake.heightField.name],
  );
  const checkpoint = live.world.takeSnapshot();
  for (const item of [live, disconnected, below, legacy]) {
    item.world.shiftOrigin(shift);
    item.world.advance(5);
  }
  assert.deepEqual(Array.from(portOf(live).cell), rebased);
  const rows = rowsOf(live);
  assert.ok(rows[0] > 0 && rows[0] === rows[1] && rows[2] === dx);
  for (const [x, z, , , , c, u, ratio] of records(rows)) {
    assert.ok(c > 0 && u / c === ratio && ratio >= 0.85);
    assert.ok(live.foam.activeCoverage(x, z) >= 0.25);
    assert.equal(disconnected.foam.activeCoverage(x, z), 0);
  }
  const [[x, z]] = records(rows);
  assert.ok(live.foam.spray(x, z, 5) > 0);
  assert.equal(disconnected.foam.spray(x, z, 5), 0);
  assert.equal(disconnected.foam.meanCoverage(), 0);
  assert.equal(below.foam.meanCoverage(), 0);
  assert.equal(rowsOf(below)[0], 0);
  for (const other of [legacy, disconnected]) {
    assert.deepEqual(
      live.wake.stateRegions().map((region) => regionWords(live.world.memory, region)),
      other.wake.stateRegions().map((region) => regionWords(other.world.memory, region)),
    );
  }
  const accepted = live.world.takeSnapshot();
  live.world.restoreSnapshot(checkpoint.bytes);
  live.world.shiftOrigin(shift);
  live.world.advance(5);
  assert.deepEqual(live.world.takeSnapshot().bytes, accepted.bytes);
  t.diagnostic(JSON.stringify({ rows: rows[0], meanCoverage: live.foam.meanCoverage(), hash: accepted.hash }));
});

test('closed and partial faces suppress exactly the otherwise identical live crest rows across them', (t) => {
  const clear = fixture();
  const split = fixture({ barriers: true });
  for (const item of [clear, split]) item.world.advance(3);
  const blocked = (z) => [4, 5, 7, 8].includes(Math.floor((z - origin[1]) / dx));
  const seen = records(rowsOf(clear));
  const kept = records(rowsOf(split));
  assert.ok(seen.some((row) => blocked(row[1])));
  assert.ok(kept.length > 0 && kept.every((row) => !blocked(row[1])));
  assert.equal(kept.length, seen.filter((row) => !blocked(row[1])).length);
  assert.ok(split.foam.meanCoverage() > 0);
  const water = (item) => regionWords(item.world.memory, item.wake.stateRegions()[0]);
  assert.ok(water(clear).every((value, i) => Math.abs(value - water(split)[i]) < 1e-10));
  t.diagnostic(JSON.stringify({ openRows: seen.length, blockedRows: seen.length - kept.length }));
});

test('the resolved top stencil rejects every incident dry cell, closed X face and partial Z face', () => {
  const small = [7, 7];
  const nx = small[0];
  const dry = (x, z) => x === 1 && z === 5;
  const wet = Uint8Array.from({ length: nx * small[1] }, (_, i) => Number(!dry(i % nx, Math.floor(i / nx))));
  const openX = new Float64Array(wet.length).fill(1);
  const openZ = new Float64Array(wet.length).fill(1);
  openX[2 + 2 * nx] = 0;
  openZ[5 + 3 * nx] = 0.4;
  const resolved = resolvedWakeBreakingCentres({ cells: small, wet, openX, openZ });
  for (let z = 0; z < 7; z++)
    for (let x = 0; x < 7; x++) {
      const expected =
        x > 0 &&
        x < 6 &&
        z > 0 &&
        z < 6 &&
        !(Math.abs(x - 1) <= 1 && Math.abs(z - 5) <= 1) &&
        !([2, 3].includes(x) && Math.abs(z - 2) <= 1) &&
        !(Math.abs(x - 5) <= 1 && [3, 4].includes(z));
      assert.equal(resolved[x + nx * z], Number(expected), `top cell ${x}, ${z}`);
    }
});

test('external pressure and displacement do not create foam from directly forced crest stencils', () => {
  for (const [p, volume] of [
    [1e-12, 0],
    [0, 1e-12],
  ]) {
    const forced = fixture({ pulse: (tick) => (tick < 3 ? [0, 0, 4, p, volume] : [0, 0, 4, 0, 0]) });
    const free = fixture();
    forced.world.advance(3);
    free.world.advance(3);
    assert.ok(rowsOf(free)[0] > 0);
    assert.equal(rowsOf(forced)[0], 0);
    assert.equal(forced.foam.meanCoverage(), 0);
    forced.world.advance(4);
    assert.ok(rowsOf(forced)[0] > 0);
  }
});

test('a finite but excessive later source preserves the crest, head, hull and water publications', () => {
  let overdrive = false;
  const sample = fixture({
    hull: true,
    density: 1e306,
    pulse: () => [-3.2, -0.1, 0.27, 0, overdrive ? 250 : 0],
  });
  sample.world.advance(3);
  assert.ok(rowsOf(sample)[0] > 0);
  const read = () =>
    [sample.wake, sample.foam].flatMap((solver) =>
      [...solver.stateRegions(), ...solver.extraState()].map((region) =>
        regionWords(sample.world.memory, region).slice(),
      ),
    );
  const empty = read();
  const lastPort = rowsOf(sample).slice();
  const saved = sample.world.takeSnapshot();
  overdrive = true;
  assert.throws(() => sample.world.advance(4), /finite-wake state and ledgers stay finite/);
  assert.deepEqual(read(), empty);
  assert.deepEqual(rowsOf(sample), lastPort);
  overdrive = false;
  sample.world.restoreSnapshot(saved.bytes);
  sample.world.advance(4);
  const accepted = read();
  sample.world.restoreSnapshot(saved.bytes);
  sample.world.advance(4);
  assert.deepEqual(read(), accepted);
});

test('adding a crest observer preserves active offshore action, pressure head and exact replay', () => {
  const exchange = waveActionBoundary('foam-crest-action');
  function tank(breaking) {
    const wave = new WaveSolver('offshore', {
      boundary: exchange,
      axis: 'x',
      edge: 'high',
      segment: 0,
      frequencyBin: 0,
    });
    const wake = new FiniteQuayWake('local', { waveAction: exchange, breaking });
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -gravity, 0] });
    world
      .add(wave, {
        cells: [1, 1],
        cellSize: 0.5,
        centre: [-0.25, 0],
        depth: 1,
        density: 1000,
        frequencies: { min: 1, max: 2, count: 2 },
        directions: 4,
        interval: 1,
        start: { height: 0.008, period: 1, direction: 0 },
      })
      .add(wake, {
        cells: [32, 4],
        cellSize: 0.125,
        origin: [0, -0.25],
        depths: Array.from({ length: 9 }, (_, i) => i / 8),
        density: 1000,
        pressureAtDepth: true,
      })
      .couple(['offshore', 'local'], 'staggered');
    return { world, wake };
  }
  const plain = tank();
  const active = tank({});
  const start = active.world.takeSnapshot();
  for (const item of [plain, active]) item.world.advance(160);
  const read = ({ world, wake }) => wake.stateRegions().map((r) => regionWords(world.memory, r).slice());
  const port = active.world.fields.port(exchange.receipt.name);
  assert.ok(regionWords(active.world.memory, port.region)[2] > 0);
  assert.ok(active.wake.heights().some((value) => Math.abs(value) > 1e-6));
  assert.deepEqual(read(active), read(plain));
  assert.equal(rowsOf(active)[0], 0, 'the mild carrier stays below onset');
  const accepted = active.world.takeSnapshot().bytes;
  active.world.restoreSnapshot(start.bytes);
  active.world.advance(160);
  assert.deepEqual(active.world.takeSnapshot().bytes, accepted);
});
