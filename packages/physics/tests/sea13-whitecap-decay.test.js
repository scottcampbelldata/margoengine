import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACTIVE_PERIODS, ACTIVE_SHARE, FoamSolver, whitecapDecayTime } from '../dist/foam.js';
import { PhysicsWorld, regionWords } from '../dist/world.js';

function readTracks() {
  const csv = readFileSync(new URL('./fixtures/sea13-whitecap-decay.csv', import.meta.url), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(csv).digest('hex'),
    '32b0cda22a62019713c29b9e24a96f0ac4ed2203e6a3b791ccaa3b1adf6656ea',
  );
  return csv
    .trimEnd()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [group, date, growth, window, area, integral] = line.split(',');
      return {
        group,
        date,
        growth: Number(growth),
        window: Number(window),
        area: Number(area),
        integral: Number(integral),
      };
    });
}

function modeledIntegral(tau, window) {
  return -tau * Math.expm1(-window / tau);
}

function measuredLifetime({ window, integral }) {
  // Recover the e-folding time on the actual recording window, including its finite end.
  assert.ok(integral > 0 && integral < window);
  let lower = 0;
  let upper = window;
  while (modeledIntegral(upper, window) < integral) upper *= 2;
  for (let step = 0; step < 60; step++) {
    const middle = (lower + upper) / 2;
    if (modeledIntegral(middle, window) < integral) lower = middle;
    else upper = middle;
  }
  return (lower + upper) / 2;
}

function rmse(rows, lifetime, byArea) {
  let squared = 0;
  let total = 0;
  for (const row of rows) {
    const weight = byArea ? row.area : 1;
    squared += weight * (modeledIntegral(lifetime(row.growth), row.window) - row.integral) ** 2;
    total += weight;
  }
  return Math.sqrt(squared / total);
}

test('the lab-derived whitecap lifetime improves matched-window SPACE08 decay from observed growth', (context) => {
  const tracks = readTracks();
  const lab = tracks.filter(({ group }) => group === 'filtered-lab');
  const field = tracks.filter(({ group }) => group === 'SPACE08');
  assert.equal(lab.length, 20);
  assert.equal(field.length, 508);

  // Only Fig. 2a estimates the multiplier. The held-out comparison uses Fig. 2c.
  const ratios = lab.map((row) => measuredLifetime(row) / row.growth).sort((a, b) => a - b);
  const median = (ratios[9] + ratios[10]) / 2;
  assert.ok(Math.abs(whitecapDecayTime(1) - median) <= 4 * Number.EPSILON * median);

  const dates = [...new Set(field.map(({ date }) => date))].sort();
  assert.deepEqual(
    dates.map((date) => field.filter((row) => row.date === date).length),
    [183, 203, 122],
  );
  const receipt = [];
  for (const excluded of [null, ...dates]) {
    const rows = field.filter(({ date }) => date !== excluded);
    for (const byArea of [false, true]) {
      const model = rmse(rows, whitecapDecayTime, byArea);
      const monahan = rmse(rows, () => 3.53, byArea);
      const previous = rmse(rows, () => 3.8, byArea);
      // The strongest comparison bound is recomputed from measured errors on the same camera windows.
      // Dropping one full recording date includes within-date correlation in the sensitivity check.
      const bound = Math.min(monahan, previous);
      assert.ok(model <= bound, `excluding ${excluded}, area weighting ${byArea}: ${model}s against ${bound}s`);
      receipt.push({ excluded, byArea, model, monahan, previous });
    }
  }
  context.diagnostic(JSON.stringify({ filteredLabMultiplier: median, comparisons: receipt }));
});

test('Ekofisk tracks the storm breaker through its independently observed formation and residual windows', (context) => {
  const csv = readFileSync(new URL('./fixtures/sea13-ekofisk-fig1c.csv', import.meta.url), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(csv).digest('hex'),
    '190bd3494c60d8d481eb62a70ee025d28b2adde9493397b0ffdf82ae3672c0e4',
  );
  const observations = csv
    .trimEnd()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [, elapsed, area] = line.split(',');
      return { elapsed: Number(elapsed), area: Number(area) };
    });
  assert.equal(observations.length, 271);
  const peak = observations.reduce((best, row, i) => (row.area > observations[best].area ? i : best), 0);
  const residual = (cut) => {
    let areaTime = 0;
    for (let i = cut + 1; i < observations.length; i++) {
      const current = observations[i];
      const previous = observations[i - 1];
      areaTime += 0.5 * (current.area + previous.area) * (current.elapsed - previous.elapsed);
    }
    return areaTime / observations[peak].area;
  };
  const growth = observations[peak].elapsed;
  const window = observations.at(-1).elapsed - growth;
  const observed = residual(peak);
  assert.equal(growth, 3.73993); // Source onset metadata and the maximum sample's camera timestamp.
  assert.equal(observed.toFixed(2), '14.75');
  context.diagnostic(
    JSON.stringify({
      observed,
      window,
      growth,
      neighboringFrames: [residual(peak + 1), residual(peak - 1)],
      fromLocalPeriod: modeledIntegral(whitecapDecayTime(ACTIVE_PERIODS * 8), window),
      fromObservedGrowth: modeledIntegral(whitecapDecayTime(growth), window),
    }),
  );
});

test('spectral foam uses each breaker formation time and preserves its own integrated residual coverage', () => {
  const frequencies = Float64Array.of(0.5, 0.8);
  const spectrum = {
    frequencies,
    directions: Float64Array.of(0),
    energy: Float64Array.of(0.0011, 0.000085),
    depth: Infinity,
    density: 1025,
  };
  const region = (foam, world, name) =>
    regionWords(
      world.memory,
      foam.stateRegions().find((candidate) => candidate.name === name),
    );
  for (const fixed of [undefined, 3.8]) {
    const foam = new FoamSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, seed: 42 }).add(foam, {
      waves: { cell: [0, 0, 0], sample: () => spectrum },
      cells: [18, 18],
      cellSize: 4,
      statistics: 72,
      windrows: false,
      decay: fixed,
    });
    world.advance(90);
    const count = region(foam, world, 'clock')[0];
    const breakers = region(foam, world, 'breakers');
    const activeTimes = new Set();
    for (let i = 0; i < count; i++) {
      // Layout 1 retains [x,z,dx,dz,speed,halfLength,halfDepth,age,activeDuration,coverage,inverseDecay].
      const at = 11 * i;
      const duration = breakers[at + 8];
      activeTimes.add(duration);
      const eFold = fixed ?? whitecapDecayTime(duration);
      assert.equal(breakers[at + 10], 1 / eFold);
      const integral = breakers[at + 9] / breakers[at + 10];
      const expected = ((1 - ACTIVE_SHARE) * 0.3 * duration) / (ACTIVE_PERIODS + ACTIVE_SHARE * 0.3);
      assert.ok(Math.abs(integral - expected) <= 8 * Number.EPSILON * expected);
    }
    assert.deepEqual(
      [...activeTimes].sort((a, b) => a - b),
      Array.from(frequencies, (frequency) => ACTIVE_PERIODS * (1 / frequency)).reverse(),
    );
  }
  for (const invalid of [0, -1, NaN, Infinity, Number.MIN_VALUE])
    assert.throws(() => whitecapDecayTime(invalid), /Pass positive finite seconds/);
});
