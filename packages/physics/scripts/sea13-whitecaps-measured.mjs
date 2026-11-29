// Run after building Physics:
// node packages/physics/scripts/sea13-whitecaps-measured.mjs
//
// A. Callaghan, G. de Leeuw, L. Cohen & C. D. O'Dowd (2008),
// Relationship of oceanic whitecap coverage to wind speed and wind history,
// https://doi.org/10.1029/2008GL036165. The June 2006 Marine Aerosol
// Production campaign imaged the North Atlantic from R/V Celtic Explorer.
// The target is the half-hour camera-derived total whitecap area, including
// active breakers and residual foam. The original fitted curves supply no inputs.
//
// A. H. Callaghan, J.-R. Bidlot, G. de Leeuw & C. D. O'Dowd (2025),
// Comparing estimates of whitecap coverage from a spectral wave model with
// oceanic observations, https://doi.org/10.1029/2024GL112996. The archived
// data are CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/):
// https://doi.org/10.6084/m9.figshare.25460128.v1
// https://ndownloader.figshare.com/files/51547391 (fig1Data.mat).
// SHA256 5b5f817b3fc3ba457f28463f571c39539539a8a761c4bd0420803d1d85c1332a.
// This selection reproduces nine source rows. In each published wave-age
// class (age <1, 1 through 1.2, >1.2), order by u10N_ECMWF and take
// first, lower middle and last. The original array contains respectively
// 26, 30, and 51 records in those classes. The class and the order use
// only external environmental data. `Map_W` is in percent. Its adjacent
// ECMWF neutral wind and wave age were reconstructed, not observed by the
// ship. The archive provides no separate ship wind or uncertainty column.
// Figure 1's `Model_W` is the untuned ecWAM–C18 model (equation 4). It is a
// comparator, never a measurement or an input. The tuned equation 5 used
// MAP whitecap outcomes to choose its dissipation threshold.
//
// Figure 3 (https://ndownloader.figshare.com/files/51547397) archives the
// authors' independently parameterized Hwang and Sletten (2008) comparator
// from their panel f, `HS08_W`, on the same collocations.
// SHA256 f32b40811c43d5f93571c062f2813f7732cc0d14bc72c8f708b36b58c224c430.
// The paper applies the 0.013 W/m² onset threshold in §3.3 and reports
// approximately 0.19 dex RMS across 107 observations. Those archived
// predictions use ecWAM dissipation and SEA-13 uses homogeneous wind-only
// spin-up. A difference between them cannot isolate the foam closure.
// https://doi.org/10.1029/2007JC004277
//
// A. H. Callaghan & M. White (2009), Automated processing of sea surface
// images for the determination of whitecap coverage, JTECH 26, 383–394,
// https://doi.org/10.1175/2008JTECHO634.1, §3f and Table 1. Perturbing the
// intensity threshold by one resolution unit can understate W by ~10%
// or overstate W by ~20%. The resulting sensitivity interval for the
// unknown true W is [observed/1.20, observed/0.90]. It covers the threshold
// operation only, independent of uncertainties from finite averaging,
// environment reconstruction, or physical model. §3f estimates sample
// variability separately from three other half-hour examples.
//
// Model setup is the existing foam.test.js wind-only ST4 spin-up, fixed
// 48 hours in homogeneous periodic deep water, 34 bins from .03 to 1 Hz
// and default 24 directions, followed by an actual FoamSolver world step.
// The predicted expected coverage includes the full Leckler et al. (2013)
// statistical foam closure. Its kappa=.30 was calibrated against the
// Monahan & Woolf (1989) fit and Anguelova et al. (2009) WindSat coverage
// from March 2006, independent of this June 2006 ship campaign.
// https://doi.org/10.1016/j.ocemod.2013.03.007 (Eqs. 14–15).
// Instantaneous f32 foam is stochastic. We compare expected total area
// to the half-hour camera means. Setup has no actual wind history, swell
// partition, water temperature or surfactant observations. The young
// and swell-dominated bins are out-of-setup wind-only comparisons. This
// tests the coupled wind→spectrum→foam prediction, not the whitecap
// closure under each observed spectrum.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { FoamSolver } from '../dist/foam.js';
import { peakFrequency, significantHeight, WaveSolver } from '../dist/waves.js';
import { PhysicsWorld } from '../dist/world.js';

// Exact archive columns [one-based row, neutral wind m/s, wave age, observed %, untuned ecWAM %, Hwang–Sletten %].
const groups = [
  {
    seaState: 'young',
    points: [
      [107, 11.744905, 0.9379687185259262, 1.29711, 1.505789425789566, 0.9017162000000001],
      [23, 16.318388, 0.6340535018688721, 1.88775, 4.866294340916251, 3.1198188000000004],
      [48, 20.501122, 0.9704821556748633, 6.48299, 6.026930733946601, 6.0255076],
    ],
  },
  {
    seaState: 'developed',
    points: [
      [100, 11.69586, 1.1293575192288356, 1.35517, 1.529234535766889, 0.7482454000000001],
      [64, 16.718418, 1.0972153362084849, 2.93335, 2.385224916818696, 2.0596674000000004],
      [44, 19.953255, 1.010002931220645, 7.06183, 5.028710004795336, 4.987816400000001],
    ],
  },
  {
    seaState: 'swell-dominated',
    points: [
      [78, 4.898307, 2.6104544289328193, 0.00172, 0.06393804342902165, 0.0016631999999999999],
      [3, 8.427754, 1.8103052623381999, 0.08142, 0.31527116941169775, 0.1228906],
      [52, 16.058838, 1.2271945469966412, 2.97556, 2.690513237240386, 2.5031006000000002],
    ],
  },
];

// All Figure 1 measurements in the 1 m/s bin centred on 16 m/s, using
// Callaghan et al. (2008) Figure 2's bin width. No mature row is in this
// neutral-wind bin. The values measure sea-state variability across
// observations, not the uncertainty of an individual camera estimate.
const nearSixteen = [
  [22, 16.025509, 0.6198405467379956, 1.468],
  [23, 16.318388, 0.6340535018688721, 1.88775],
  [25, 16.250095, 0.688918673852841, 2.64064],
  [26, 15.951887, 0.7287012842223536, 2.28905],
  [52, 16.058838, 1.2271945469966412, 2.97556],
];

function predict(neutralWind) {
  const wind = {
    medium: 'air',
    cell: [0, 0, 0],
    sample(_x, _y, _z, _time, out) {
      out.velocity[0] = neutralWind;
      out.velocity[1] = 0;
      out.velocity[2] = 0;
      out.density = 1.225;
      out.temperature = 288;
      return out;
    },
  };
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  const waves = new WaveSolver();
  world.add(waves, {
    cells: [1, 1],
    cellSize: 1e7,
    wind,
    periodic: ['x', 'z'],
    warmUp: 48 * 3600,
    frequencies: { min: 0.03, max: 1, count: 34 },
  });
  const foam = new FoamSolver();
  world.add(foam, { waves, cells: [1, 1], wind, coverageModel: 'spectral' });
  world.advance(1);
  const coverage = foam.expectedCoverage(0, 0);
  assert.ok(Number.isFinite(coverage) && coverage > 0 && coverage <= 1);
  const spectrum = waves.field.sample(0, 0);
  const peakHz = peakFrequency(spectrum);
  return {
    expectedPercent: coverage * 100,
    modeledSignificantHeightMetres: significantHeight(spectrum),
    modeledPeakHz: peakHz,
    modeledWaveAge: Math.abs(world.gravity[1]) / (2 * Math.PI * peakHz * neutralWind),
  };
}

function sensitivity(measuredPercent) {
  return [measuredPercent / 1.2, measuredPercent / 0.9];
}

function withinSensitivity(prediction, measuredPercent) {
  const [low, high] = sensitivity(measuredPercent);
  return prediction >= low && prediction <= high;
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function score(rows, column) {
  const difference = rows.map((row) => row[column] - row.measuredPercent);
  return {
    biasPercentagePoints: mean(difference),
    rmsePercentagePoints: Math.sqrt(mean(difference.map((value) => value * value))),
    rmsLog10Ratio: Math.sqrt(mean(rows.map((row) => Math.log10(row[column] / row.measuredPercent) ** 2))),
    withinThresholdSensitivity: rows.filter((row) => withinSensitivity(row[column], row.measuredPercent)).length,
  };
}

const results = groups.map(({ seaState, points }) => {
  const rows = points.map(
    ([archiveRow, neutralWind, sourceWaveAge, measuredPercent, untunedEcwamPercent, hwangSlettenPercent]) => {
      const prediction = predict(neutralWind);
      return {
        archiveRow,
        neutralWind,
        sourceWaveAge,
        measuredPercent,
        aweThresholdSensitivityPercent: sensitivity(measuredPercent),
        ...prediction,
        untunedEcwamPercent,
        hwangSlettenPercent,
        differencePercentagePoints: prediction.expectedPercent - measuredPercent,
        predictedToMeasuredRatio: prediction.expectedPercent / measuredPercent,
        withinThresholdSensitivity: withinSensitivity(prediction.expectedPercent, measuredPercent),
      };
    },
  );
  return {
    seaState,
    ...score(rows, 'expectedPercent'),
    untunedEcwam: score(rows, 'untunedEcwamPercent'),
    hwangSletten: score(rows, 'hwangSlettenPercent'),
    rows,
  };
});
const rows = results.flatMap((result) => result.rows);
const youngAtSixteen = nearSixteen.filter((point) => point[2] < 1).map((point) => point[3]);
const youngMean = mean(youngAtSixteen);
const near16MetresPerSecond = {
  neutralWindBinMetresPerSecond: [15.5, 16.5],
  young: {
    observations: youngAtSixteen.length,
    meanPercent: youngMean,
    rangePercent: [Math.min(...youngAtSixteen), Math.max(...youngAtSixteen)],
    sampleStandardDeviationPercentagePoints: Math.sqrt(
      youngAtSixteen.reduce((sum, value) => sum + (value - youngMean) ** 2, 0) / (youngAtSixteen.length - 1),
    ),
  },
  matureObservations: nearSixteen.filter((point) => point[2] >= 1 && point[2] <= 1.2).length,
  swellDominatedPercent: nearSixteen.filter((point) => point[2] > 1.2).map((point) => point[3]),
  exact16HomogeneousWindPrediction: predict(16),
  legacyMonahanWoolfCalibrationPercentAt16: 1.95e-3 * 16 ** 2.55,
  // Preserve every source row so the scatter is independently reproducible.
  archiveRows: nearSixteen,
};

const artifact = async (name) => {
  const entry = await readFile(new URL(`../dist/${name}.js`, import.meta.url));
  const sha256 = (data) => createHash('sha256').update(data).digest('hex');
  const match = new RegExp(`from ["'](\\./${name}-[^"']+\\.js)["']`).exec(entry.toString());
  return {
    entrySha256: sha256(entry),
    ...(match && { linkedSha256: sha256(await readFile(new URL(`../dist/${match[1]}`, import.meta.url))) }),
  };
};
const [foamArtifact, waveArtifact] = await Promise.all([artifact('foam'), artifact('waves')]);
console.log(
  JSON.stringify(
    {
      data: 'Callaghan et al. (2025) Fig. 1 archive, camera Map_W paired to ECMWF U10N',
      foamArtifact,
      waveArtifact,
      selectedRowScores: {
        sea13: score(rows, 'expectedPercent'),
        untunedEcwam: score(rows, 'untunedEcwamPercent'),
        hwangSletten: score(rows, 'hwangSlettenPercent'),
      },
      near16MetresPerSecond,
      results,
    },
    null,
    2,
  ),
);
