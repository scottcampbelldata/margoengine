import { vortexRingConvection, vortexRingVelocity } from '../src/tracer-wake/ring.ts';

// Jha & Govardhan (2015), Table 1. Ring radius and core radius in mm, circulation in cm²/s,
// convection speed in m/s. The last column comes from separate position–time tracking.
const observations = [
  [7.3, 2.2, 28, 0.13],
  [9.4, 2.3, 98, 0.31],
  [10.4, 2.6, 174, 0.47],
  [11.5, 2.9, 245, 0.73],
  [11.7, 3.1, 371, 0.95],
  [12.1, 3.4, 505, 1.13],
];

function previousSpeed(radius, core, circulation) {
  const velocity = [0, 0];
  vortexRingVelocity(radius, core, circulation, radius, 0, velocity);
  return velocity[1];
}

// Fukumoto & Moffatt (2008), Eq. 53, with Gaussian scale core = 2 sqrt(viscosity * age).
// Use the measured ring radius as the reference radius for this initial-speed comparison.
function publishedSpeed(radius, core, circulation) {
  const ratio = core / radius;
  return (circulation / (4 * Math.PI * radius)) * (Math.log(8 / ratio) - 0.558 - (3.6716 * ratio ** 2) / 4);
}

function compare([radiusMM, coreMM, gammaCM2, observed]) {
  const radius = radiusMM * 1e-3;
  const core = coreMM * 1e-3;
  const circulation = gammaCM2 * 1e-4;
  const scratch = [0, 0];
  const predicted = vortexRingConvection(radius, core, circulation, scratch);
  const published = publishedSpeed(radius, core, circulation);

  // Sweep the stated input uncertainty and both core-radius conventions. The swirl peak of a
  // straight Lamb–Oseen vortex is at sqrt(1.25643) times its Gaussian scale.
  const samples = [];
  for (const loop of [radius - 0.2e-3, radius + 0.2e-3]) {
    for (const size of [core - 0.15e-3, core + 0.15e-3]) {
      for (const gamma of [0.95 * circulation, 1.05 * circulation]) {
        for (const scale of [size, size / Math.sqrt(1.25643)]) {
          samples.push(vortexRingConvection(loop, scale, gamma, scratch));
        }
      }
    }
  }
  const high = Math.max(...samples);
  return {
    observed,
    predicted,
    previous: previousSpeed(radius, core, circulation),
    published,
    lowestEstimate: Math.min(...samples),
    highestEstimate: high,
    lowByMoreThanTableRounding: high < observed - 0.005,
  };
}

function rmsError(comparisons, model) {
  return Math.sqrt(comparisons.reduce((sum, row) => sum + (row[model] - row.observed) ** 2, 0) / comparisons.length);
}

export function compareVortexRingSpeeds() {
  const comparisons = observations.map(compare);
  return {
    comparisons,
    productionRMSE: rmsError(comparisons, 'predicted'),
    previousRMSE: rmsError(comparisons, 'previous'),
    publishedRMSE: rmsError(comparisons, 'published'),
  };
}

if (import.meta.main) console.log(JSON.stringify(compareVortexRingSpeeds(), null, 2));
