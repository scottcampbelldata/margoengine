import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { breakingStatistics, FoamSolver, windSeaCoverage } from '../dist/foam.js';
import { PhysicsWorld, worldMemory } from '../dist/world.js';

const gravity = 9.80665;
const source = new URL('./fixtures/sea13-hiwings-hourly.csv', import.meta.url);
const frozenSha256 = 'ba8c5635566f90041e40b51f4250bb90281cc2380bf5a1c110e118af940fa913';
const spectraSource = new URL('./fixtures/sea13-hiwings-spectra.txt.gz', import.meta.url);
const spectraSha256 = '7c7d313ab02dbfa48be7048fd49b60fc09dad2b9a93b9f765b49a1c29a54edaf';
const radians = Math.PI / 180;
const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;
const nearSixteen = ({ wind, inverseAge }) => wind >= 15.5 && wind < 16.5 && inverseAge >= 0.8 && inverseAge <= 3;

function readObservations() {
  const raw = readFileSync(source, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(createHash('sha256').update(raw).digest('hex'), frozenSha256);
  return raw
    .trimEnd()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [dayOfYear, wind, height, period, density, observed] = line.split(',').map(Number);
      const inverseAge = (2 * Math.PI * wind) / (gravity * period);
      return { dayOfYear, wind, height, period, density, observed, inverseAge };
    });
}

// Hwang & Sletten (2008), eqs. 15 and 18, doi:10.1029/2007JC004277.
// Evaluate dimensionless wave variance and wind input directly. The engine
// uses logarithms and combines exponents to avoid intermediate overflow.
function hwangSletten({ wind, height, period, density, inverseAge }) {
  const variance = (height / 4) ** 2;
  const dimensionlessVariance = (gravity ** 2 * variance) / wind ** 4;
  const windInput = 0.2 * inverseAge ** 3.3 * dimensionlessVariance;
  const dissipation = windInput * density * wind ** 3;
  const fraction = Math.max(0, Math.min(1, 0.014 * (dissipation - 0.013)));
  const logarithmScale =
    Math.abs(Math.log(0.2 / 16)) +
    3.3 * Math.abs(Math.log(2 * Math.PI)) +
    Math.abs(Math.log(density)) +
    2 * Math.abs(Math.log(height)) +
    3.3 * Math.abs(Math.log(period)) +
    2.3 * Math.abs(Math.log(wind)) +
    1.3 * Math.abs(Math.log(gravity));
  // Both pinned exponentials and logarithms have a two-ulp error, and the
  // remaining log terms use at most sixteen binary64 multiplications and adds.
  const allowance = 32 * Number.EPSILON * (1 + logarithmScale) * 0.014 * (dissipation + 0.013);
  return { fraction, allowance };
}

function score(rows, predict) {
  const errors = [];
  const logs = [];
  let withinFactorTwo = 0;
  for (const row of rows) {
    const prediction = predict(row);
    const { observed } = row;
    errors.push(prediction - observed);
    if (observed > 0 && prediction > 0) logs.push(Math.log10(prediction / observed));
    if (prediction >= observed / 2 && prediction <= 2 * observed) withinFactorTwo++;
  }
  return {
    count: rows.length,
    biasPercentagePoints: mean(errors),
    rmsePercentagePoints: Math.sqrt(mean(errors.map((error) => error ** 2))),
    rmsLog10Ratio: Math.sqrt(mean(logs.map((error) => error ** 2))),
    positivePairs: logs.length,
    withinFactorTwo,
  };
}

function sampleScatter(values) {
  const average = mean(values);
  return Math.sqrt(values.reduce((total, value) => total + (value - average) ** 2, 0) / (values.length - 1));
}

test('wind-sea coverage matches the untuned Hwang–Sletten model on independent HiWinGS hours', (context) => {
  const rows = readObservations().map((row) => {
    const { wind, density, height, period } = row;
    const expected = hwangSletten(row);
    return { ...row, expected, actual: windSeaCoverage(wind, density, height, period, gravity) };
  });
  const inDomain = rows.filter((row) => row.inverseAge >= 0.8 && row.inverseAge <= 3);
  const beyondDomain = rows.filter((row) => row.inverseAge < 0.8 || row.inverseAge > 3);
  assert.equal(inDomain.length, 101);
  assert.equal(beyondDomain.length, 7);
  const actual = score(inDomain, (row) => 100 * row.actual);
  const publishedFormula = (row) => 100 * row.expected.fraction;
  const comparator = score(inDomain, publishedFormula);
  assert.equal(actual.positivePairs, 100, 'score the observed zero in linear units');
  for (const row of inDomain) {
    const { fraction, allowance } = row.expected;
    assert.ok(Number.isFinite(row.actual) && row.actual >= 0 && row.actual <= 1);
    assert.ok(Math.abs(row.actual - fraction) <= allowance, `independent source hour ${row.dayOfYear}`);
  }
  // The difference of the RMS losses cannot exceed the RMS difference of
  // the predictions. This checks actual losses against the measured Wf,
  // with only evaluation round-off available to differ from the comparator.
  const predictionRoundoff = 100 * Math.sqrt(mean(inDomain.map((row) => row.expected.allowance ** 2)));
  const accumulationRoundoff = (inDomain.length + 2) * Number.EPSILON * comparator.rmsePercentagePoints;
  assert.ok(
    actual.rmsePercentagePoints <= comparator.rmsePercentagePoints + predictionRoundoff + accumulationRoundoff,
    `measured RMSE ${actual.rmsePercentagePoints} versus Hwang–Sletten ${comparator.rmsePercentagePoints}`,
  );
  const nearSixteenRows = inDomain.filter(nearSixteen);
  const observed = nearSixteenRows.map((row) => row.observed);
  assert.equal(observed.length, 15);
  const scatter = {
    count: observed.length,
    rangePercent: [Math.min(...observed), Math.max(...observed)],
    meanPercent: mean(observed),
    sampleStandardDeviationPercentagePoints: sampleScatter(observed),
    coverage: score(nearSixteenRows, (row) => 100 * row.actual),
  };

  // The SO GasEx-only fits in Brumer et al. (2017), Tables 1 and 3, predate
  // this test and did not use these HiWinGS outcomes. Score each on its own
  // published range and compare Hwang–Sletten on exactly the same hours.
  const ageRange = inDomain.filter(({ inverseAge }) => 1 / inverseAge >= 0.69 && 1 / inverseAge <= 1.86);
  const windRange = inDomain.filter(({ wind }) => wind >= 5.61 && wind <= 15.82);
  const thomsonRange = inDomain.filter(({ wind }) => wind >= 5.5 && wind <= 16);
  const benchmarks = {
    brumerSO: {
      windSeaWaveAge: {
        newer: score(ageRange, ({ inverseAge }) => 0.711 * inverseAge ** 1.04),
        hwangSletten: score(ageRange, publishedFormula),
      },
      windOnly: {
        newer: score(windRange, ({ wind }) => 0.0231 * (wind - 4.2) ** 2.03),
        hwangSletten: score(windRange, publishedFormula),
      },
    },
    // Schwendeman & Thomson (2015), Table 2, doi:10.1002/2015JC011196.
    schwendemanThomsonWindOnly: {
      newer: score(thomsonRange, ({ wind }) => 0.00281 * (wind - 3.87) ** 2.76),
      hwangSletten: score(thomsonRange, publishedFormula),
    },
  };
  context.diagnostic(
    JSON.stringify({
      inDomain: { actual, comparator },
      beyondDomain: score(beyondDomain, (row) => 100 * row.actual),
      near16MetresPerSecond: scatter,
      benchmarks,
    }),
  );
});

function acceptedCoverage(spectrum, wind, density, downwind) {
  const x = wind * Math.cos(downwind);
  const z = wind * Math.sin(downwind);
  const solver = new FoamSolver();
  const world = new PhysicsWorld({
    rate: { num: 60, den: 1 },
    gravity: [0, -gravity, 0],
    memory: worldMemory(false),
  }).add(solver, {
    waves: {
      cell: [0, 0, 0],
      sample(_x, _z, out = spectrum) {
        out.energy.set(spectrum.energy);
        out.depth = spectrum.depth;
        out.density = spectrum.density;
        return out;
      },
    },
    wind: {
      medium: 'air',
      cell: [0, 0, 0],
      sample(_x, _y, _z, _t, out = { velocity: [0, 0, 0], density, temperature: 288 }) {
        out.velocity[0] = x;
        out.velocity[1] = 0;
        out.velocity[2] = z;
        out.density = density;
        out.temperature = 288;
        return out;
      },
    },
    cells: [4, 4],
    windrows: false,
    windSeaCoverage: {},
  });
  world.advance(1);
  return solver.expectedCoverage(0, 0);
}

test('FoamSolver routes synthetic single-bin projections of measured moments at 16 m/s', (context) => {
  const rows = readObservations().filter(nearSixteen);
  assert.equal(rows.length, 15);
  const predictions = new Map();
  const withoutBreaking = [];
  for (const row of rows) {
    const { dayOfYear, wind, density, height, period } = row;
    // The observed height and period select the synthetic bin amplitude and
    // frequency. The measured coverage never enters the world.
    const frequency = 1 / period;
    const variance = (height / 4) ** 2;
    const spectrum = {
      frequencies: Float64Array.of(frequency),
      directions: Float64Array.of(0),
      energy: Float64Array.of(variance / (2 * Math.PI * frequency)),
      depth: Infinity,
      density: 1025,
    };
    const actual = acceptedCoverage(spectrum, wind, density, 0);
    predictions.set(dayOfYear, 100 * actual);

    // For a single bin with deep-water dispersion, Leckler et al. (2013)
    // eqs. 2, 4, 5 and 15 reduce to B = k² variance / 2 and W = 4 kappa P_b.
    // Reul and Chapron's 0.8 T / 5 T gives the active coverage floor.
    const wavenumber = (2 * Math.PI * frequency) ** 2 / gravity;
    const steepness = wavenumber * Math.sqrt(variance / 2);
    const threshold = Math.sqrt(0.0009);
    const breaking = 28.4 * Math.max(0, steepness - threshold) ** 2;
    if (breaking === 0) {
      assert.equal(actual, 0, `no resolved breaker at HiWinGS hour ${dayOfYear}`);
      withoutBreaking.push(dayOfYear);
      continue;
    }
    const active = (0.8 / 5) * Math.min(1, 4 * 0.3 * breaking);
    const expected = hwangSletten(row);
    const steepnessRoundoff = 64 * Number.EPSILON * (0.8 / 5) * 4 * 0.3 * 28.4 * (steepness + threshold) ** 2;
    assert.ok(
      Math.abs(actual - Math.max(active, expected.fraction)) <= expected.allowance + steepnessRoundoff,
      `accepted coverage at HiWinGS hour ${dayOfYear}`,
    );
  }
  assert.ok(withoutBreaking.length > 0 && withoutBreaking.length < rows.length, 'exercise both routes');
  context.diagnostic(
    JSON.stringify({
      projection: 'single aligned bin at measured variance and peak frequency',
      withoutResolvedBreaking: withoutBreaking,
      allHours: score(rows, (row) => predictions.get(row.dayOfYear)),
    }),
  );
});

function readSpectra() {
  const raw = gunzipSync(readFileSync(spectraSource));
  assert.equal(createHash('sha256').update(raw).digest('hex'), spectraSha256);
  const lines = raw.toString('ascii').trimEnd().split(/\r?\n/);
  const records = new Map();
  // Each record adds one wave/ship join line before 125 raw BODC lines.
  const frequenciesCount = 121;
  const linesPerSpectrum = frequenciesCount + 5;
  assert.equal(lines.length % linesPerSpectrum, 0);
  for (let at = 0; at < lines.length; at += linesPerSpectrum) {
    const [day, fromDegrees] = lines[at].split(',').map(Number);
    const frequencies = Float64Array.from(lines[at + 3].trim().split(/\s+/), Number);
    const directions = Float64Array.from(
      lines[at + 4].trim().split(/\s+/),
      (degree) => ((Number(degree) + 180) % 360) * radians,
    );
    const energy = new Float64Array(frequencies.length * directions.length);
    assert.equal(frequencies.length, frequenciesCount);
    assert.equal(directions.length, 360);
    for (let i = 0; i < frequencies.length; i++) {
      const cells = lines[at + 5 + i].trim().split(/\s+/);
      assert.equal(cells.length, directions.length);
      for (let j = 0; j < cells.length; j++) {
        // The source is 1° wide per column. Integrating densities in radians
        // preserves the tabulated energy per frequency band and direction.
        energy[i * directions.length + j] = Number(cells[j]) / radians;
      }
    }
    const downwind = ((fromDegrees + 180) % 360) * radians;
    records.set(day, { downwind, spectrum: { frequencies, directions, energy, depth: Infinity, density: 1025 } });
  }
  return records;
}

function spectrumComparator({ wind, density }, { frequencies, directions, energy }, downwind) {
  // WAVEWATCH III v6.07 eq. 2.252. Select each frequency/direction from
  // the measured spectrum using its phase speed and the ship wind bearing.
  let integratedVariance = 0;
  let peakDensity = 0;
  let peakFrequency = 0;
  for (let i = 0; i < frequencies.length; i++) {
    const frequency = frequencies[i];
    const phaseSpeed = gravity / (2 * Math.PI * frequency);
    let bandDensity = 0;
    for (let j = 0; j < directions.length; j++) {
      const windComponent = wind * Math.cos(directions[j] - downwind);
      if (1.7 * windComponent > phaseSpeed) bandDensity += energy[i * directions.length + j];
    }
    integratedVariance += bandDensity * radians * 0.005;
    if (bandDensity > peakDensity) {
      peakDensity = bandDensity;
      peakFrequency = frequency;
    }
  }
  const inverseAge = (2 * Math.PI * wind * peakFrequency) / gravity;
  assert.ok(inverseAge >= 0.8 && inverseAge <= 3, 'published paired wind-sea domain');
  return hwangSletten({
    wind,
    density,
    height: 4 * Math.sqrt(integratedVariance),
    period: 1 / peakFrequency,
    inverseAge,
  });
}

test('FoamSolver coverage on measured directional seas matches HS08 and improves on Leckler at 16 m/s', (context) => {
  const spectra = readSpectra();
  const candidates = readObservations().filter(nearSixteen);
  assert.deepEqual(
    [...spectra.keys()],
    candidates.map((row) => row.dayOfYear).filter((day) => day !== 284.833333),
  );
  assert.equal(spectra.size, 14);
  const rows = candidates
    .filter((row) => spectra.has(row.dayOfYear))
    .map((row) => {
      const { downwind, spectrum } = spectra.get(row.dayOfYear);
      const actual = acceptedCoverage(spectrum, row.wind, row.density, downwind);
      const expected = spectrumComparator(row, spectrum, downwind);
      // Positive bin sums have a relative error bounded by N epsilon per
      // reduction. Include both reductions and the sensitivity of W to Hs².
      const allowance =
        expected.allowance + 8 * spectrum.energy.length * Number.EPSILON * (expected.fraction + 0.014 * 0.013);
      assert.ok(Math.abs(actual - expected.fraction) <= allowance, `measured spectrum at hour ${row.dayOfYear}`);
      return {
        ...row,
        actual,
        expected: expected.fraction,
        allowance,
        original: breakingStatistics(spectrum, gravity).coverage,
      };
    });
  const actual = score(rows, (row) => 100 * row.actual);
  const sameSpectrumComparator = score(rows, (row) => 100 * row.expected);
  const original = score(rows, (row) => 100 * row.original);
  const roundoff = 100 * Math.sqrt(mean(rows.map((row) => row.allowance ** 2)));
  assert.ok(actual.rmsePercentagePoints <= sameSpectrumComparator.rmsePercentagePoints + roundoff);
  assert.ok(actual.rmsePercentagePoints < original.rmsePercentagePoints);
  const days = [...new Set(rows.map((row) => Math.trunc(row.dayOfYear)))];
  const leaveOneDateOut = days.map((day) => {
    const otherDays = rows.filter((row) => Math.trunc(row.dayOfYear) !== day);
    const integrated = score(otherDays, (row) => 100 * row.actual).rmsePercentagePoints;
    const standalone = score(otherDays, (row) => 100 * hwangSletten(row).fraction).rmsePercentagePoints;
    return { excludedDayOfYear: day, integratedMinusStandaloneRmsePercentagePoints: integrated - standalone };
  });
  context.diagnostic(
    JSON.stringify({
      actual,
      sameSpectrumComparator,
      original,
      standaloneWithArchivedWaveMoments: score(rows, (row) => 100 * hwangSletten(row).fraction),
      measuredSampleStandardDeviationPercentagePoints: sampleScatter(rows.map((row) => row.observed)),
      leaveOneDateOut,
    }),
  );
});
