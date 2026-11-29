import assert from 'node:assert/strict';
import test from 'node:test';
import { FoamSolver } from '../../dist/foam.js';
import { jonswap } from '../../dist/waves.js';
import { PhysicsWorld } from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

function make({ coverageModel, waterLevel, depth = 1000, direction = 0, windSpeed = 16, riseAt = Infinity } = {}) {
  const frequencies = new Float64Array(26).map((_, i) => 0.065 * 1.11 ** i);
  const directions = new Float64Array(24).map((_, i) => (i * 2 * Math.PI) / 24);
  const spectrum = jonswap(
    { height: 4.6, period: 9.4, direction },
    { frequencies, directions, energy: new Float64Array(frequencies.length * directions.length), depth, density: 1025 },
  );
  const seen = [];
  const wind = {
    medium: 'air',
    cell: [0, 1, 0],
    sample(_x, y, _z, t) {
      seen.push(y);
      return { velocity: [t >= riseAt ? 18 : windSpeed, 0, 0], density: 1.25, temperature: 287 };
    },
  };
  const foam = new FoamSolver();
  const world = new PhysicsWorld({ rate: { num: 30, den: 1 }, cellSize: 64 }).add(foam, {
    waves: { sample: () => spectrum, cell: [0, 0, 0] },
    wind,
    windrows: false,
    windDrift: 0,
    cells: [22, 22],
    cellSize: 4,
    originCellSize: 64,
    statistics: 88,
    coverageModel,
    ...(waterLevel === undefined ? {} : { windSeaCoverage: { waterLevel } }),
  });
  return { foam, world, seen };
}

function activeStrip(foam) {
  return Array.from({ length: 22 ** 2 }, (_, i) =>
    foam.activeCoverage(-42 + (i % 22) * 4, -42 + Math.floor(i / 22) * 4),
  );
}

test('default 16 m/s wind-sea coverage changes transported residual foam and preserves the breaking crests', () => {
  const spectral = make({ coverageModel: 'spectral' });
  const windSea = make();
  const raised = make({ waterLevel: 4 });
  spectral.world.advance(300);
  windSea.world.advance(300);
  raised.world.advance(300);
  const baseline = spectral.foam.expectedCoverage(0, 0);
  assert.ok(windSea.foam.expectedCoverage(0, 0) > baseline);
  assert.ok(windSea.foam.meanCoverage() > spectral.foam.meanCoverage());
  assert.equal(windSea.foam.breakerCount, spectral.foam.breakerCount);
  assert.deepEqual(activeStrip(windSea.foam), activeStrip(spectral.foam));
  assert.equal(raised.foam.expectedCoverage(0, 0), windSea.foam.expectedCoverage(0, 0));
  assert.ok(raised.seen.includes(4 + 10 - 64), 'sampled 10 m above the waterline in the wind field’s origin cell');
  assert.ok(!windSea.seen.includes(4 + 10 - 64), 'the default water level is zero');
});

test('wind-sea coverage keeps the spectral closure in shallow and opposing seas', () => {
  for (const params of [{ depth: 2 }, { direction: Math.PI }, { windSpeed: 0 }]) {
    const spectral = make({ ...params, coverageModel: 'spectral' });
    const windSea = make(params);
    spectral.world.advance(40);
    windSea.world.advance(40);
    assert.equal(windSea.foam.expectedCoverage(0, 0), spectral.foam.expectedCoverage(0, 0));
    assert.equal(windSea.foam.meanCoverage(), spectral.foam.meanCoverage());
  }
});

test('the accepted wind-sea estimate and its visual effect restore through a changed wind', () => {
  const { world, foam } = make({ riseAt: 1 });
  world.advance(20);
  const saved = world.takeSnapshot();
  const expected = foam.expectedCoverage(0, 0);
  world.advance(60);
  assert.notEqual(foam.expectedCoverage(0, 0), expected);
  world.restoreSnapshot(saved.bytes);
  assert.equal(foam.expectedCoverage(0, 0), expected);
  seekEqualsContinuous(() => make({ riseAt: 1 }).world, { frames: 90, at: 20 });
});
