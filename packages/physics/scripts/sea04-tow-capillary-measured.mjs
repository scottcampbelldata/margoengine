// Build Physics, then run from the repository root:
// node scripts/run-with-timeout.mjs --max=1 -- node packages/physics/scripts/sea04-tow-capillary-measured.mjs
//
// F. Moisy and M. Rabaud, “Mach-like capillary-gravity wakes”, Phys. Rev. E 90, 023009 (2014),
// https://doi.org/10.1103/PhysRevE.90.023009, §§ II–III and Figure 3. This is the controlled
// 2 × 0.4 m towing tank at 0.2 m water depth. The two rods are vertical and immersed at least 0.1 m.
// Shadowgraph angle accuracy is ±1°. The stage independently sets U. The paper estimates
// c_min=0.216±0.002 m/s and surface tension 0.055±0.002 N/m from separate near-onset wavelength
// observations. Those quantities enter the forecast together. The scored camera angles do not.
//
// Vector readout from https://arxiv.org/pdf/1406.0422, page 4, Fig. 3, SHA-256
// da87773cba33b7380cbc1b2097ff6aa2ba06a86c518978c75fb8b4bc30d09bb4. The blue circle centre is
// its bounding-box centre, and the blue down-triangle centre is the vertex centroid. Plot 3(a)
// log axes span x=358.5604…545.8008 PDF pt (1…20), y=56.0369…196.4580 pt (40…3 degrees).
// Both series were cross-checked against 3(b) (max common difference <0.010° and <0.017 U/c_min).
// The final circle appears only in 3(b): use its x ticks 407.7083/501.3109 pt (Fr_D=1/10),
// y=234.4422…374.8290 pt, and U/c_min=Fr_D*sqrt(gD)/0.216. No raw file is distributed.

import assert from 'node:assert/strict';
import { WakeSolver } from '../dist/sea.js';
import { PhysicsWorld, worldMemory } from '../dist/world.js';

const gravity = 9.81;
const density = 1000;
const depth = 0.2;
const rate = 60;
const nominalMinimumSpeed = 0.216;
const nominalSurfaceTension = 0.055;
const surfaceTensionAllowance = 0.002;
const observedAngleAllowance = 1;
const graphAngleAllowance = 0.01;
const graphRatioAllowance = 0.018;

// Each pair is [U/c_min, separately observed angle in degrees]. 3(a), then the 3(b)-only circle.
const observations = [
  {
    diameterMillimetres: 1.5,
    rows: [
      [2.31536, 20.394],
      [2.77782, 17.496],
      [3.24086, 15.253],
      [3.70372, 13.531],
      [4.16704, 12.151],
      [4.62842, 10.919],
      [5.55599, 8.978],
      [6.48212, 7.559],
      [7.40794, 7.198],
      [8.33458, 6.28],
      [9.25747, 5.581],
      [10.18535, 5.271],
      [11.10655, 4.58],
      [12.03684, 4.56],
      [12.95791, 4.292],
      [13.89739, 4.019],
    ],
  },
  {
    diameterMillimetres: 5,
    rows: [
      [1.62032, 29.502],
      [1.85175, 25.277],
      [2.31536, 21.546],
      [2.77782, 18.603],
      [3.24086, 16.25],
      [3.70375, 14.537],
      [4.16704, 12.6],
      [4.62846, 11.149],
      [5.55602, 9.583],
      [6.48216, 8.842],
      [7.40795, 7.6],
      [8.33464, 6.712],
      [9.25748, 6.153],
      [10.18535, 5.633],
      [11.10655, 5.201],
      [12.03684, 5.171],
      [12.9579, 4.502],
    ],
  },
];

async function frequency(k, surfaceTension) {
  const nx = 16;
  const amplitude = 1e-5;
  const h = (2 * Math.PI) / (k * nx);
  const wake = await WakeSolver.load({ signal: AbortSignal.timeout(10_000) });
  const world = new PhysicsWorld({
    rate: { num: rate, den: 1 },
    gravity: [0, -gravity, 0],
    memory: worldMemory(false),
  });
  world.add(wake, {
    cells: [nx, 4],
    cellSize: h,
    depth,
    density,
    surfaceTension,
    sponge: 0,
    waterBelow: false,
    initial: (x) => [amplitude * Math.cos(k * x), 0],
  });
  world.advance(1);
  const height = wake.heights();
  let projection = 0;
  for (let i = 0; i < nx; i++) projection += height[i] * Math.cos(k * h * (i + 0.5 - nx / 2));
  const cosine = (2 * projection) / (amplitude * nx);
  assert.ok(cosine > -1 && cosine < 1, 'Choose a single-step phase without temporal aliasing.');
  return Math.acos(cosine) * rate;
}

async function nativeRays(surfaceTension, count) {
  const kappa = Math.sqrt((density * gravity) / surfaceTension);
  const ks = Array.from({ length: count + 1 }, (_, i) => kappa * (0.125 + (0.525 * i) / count));
  const omega = [];
  for (const k of ks) omega.push(await frequency(k, surfaceTension));
  return ks.slice(1, -1).map((k, index) => ({
    k,
    phase: omega[index + 1] / k,
    group: (omega[index + 2] - omega[index]) / (ks[index + 2] - ks[index]),
  }));
}

function continuumRays(surfaceTension, count) {
  const kappa = Math.sqrt((density * gravity) / surfaceTension);
  return Array.from({ length: count + 1 }, (_, i) => {
    const k = kappa * (0.125 + (0.525 * i) / count);
    const tanh = Math.tanh(k * depth);
    const surface = gravity * k + (surfaceTension * k ** 3) / density;
    const omega = Math.sqrt(surface * tanh);
    return {
      k,
      phase: omega / k,
      group:
        ((gravity + (3 * surfaceTension * k ** 2) / density) * tanh + surface * depth * (1 - tanh ** 2)) / (2 * omega),
    };
  });
}

function capillaryCusp(rays, speed) {
  // Equations (3) and (5): project relative group velocity onto the stationary-mode directions.
  // The capillary cusp is the interior minimum after the gravity cusp's maximum. Unlike a
  // chosen footprint, it requires no force amplitude, effective diameter or fit to an angle.
  const angles = rays.map(({ phase, group }) =>
    phase < speed
      ? (Math.atan2(group * Math.sqrt(speed ** 2 - phase ** 2), speed ** 2 - group * phase) * 180) / Math.PI
      : NaN,
  );
  const i = angles.findIndex((a, i) => a < angles[i - 1] && a <= angles[i + 1]);
  assert.ok(i > 0 && i < angles.length - 1, 'Resolve the interior capillary cusp.');
  return angles[i];
}

const coarse = await nativeRays(nominalSurfaceTension, 210);
const fine = await nativeRays(nominalSurfaceTension, 420);
const analytic = continuumRays(nominalSurfaceTension, 2100);
const forcingBounds = [];
for (const direction of [-1, 1]) {
  const tension = nominalSurfaceTension + direction * surfaceTensionAllowance;
  forcingBounds.push({
    rays: await nativeRays(tension, 420),
    // c_min scales as gamma^1/4. The source U/c_min normalization and gamma use the same
    // near-onset experiment, so move the nominal dimensional speed and gamma together.
    minimumSpeed: nominalMinimumSpeed * (tension / nominalSurfaceTension) ** 0.25,
  });
}

const scores = observations.map(({ diameterMillimetres, rows }) => {
  // The paper's theory places cusp onset at U/c_min ≈ 1.938. Use a fixed threshold of 2 to
  // stay above its merged branch. Preserve the two observed pre-onset rows as unscored.
  const results = rows
    .filter(([ratio]) => ratio >= 2)
    .map(([ratio, measured]) => {
      const speed = ratio * nominalMinimumSpeed;
      const estimate = capillaryCusp(fine, speed);
      const gridChange = Math.abs(estimate - capillaryCusp(coarse, speed));
      const continuumDifference = Math.abs(estimate - capillaryCusp(analytic, speed));
      const perturbed = forcingBounds.flatMap(({ rays, minimumSpeed }) =>
        [-1, 1].map((sign) => capillaryCusp(rays, (ratio + sign * graphRatioAllowance) * minimumSpeed)),
      );
      const allowance = observedAngleAllowance + graphAngleAllowance + Math.max(gridChange, continuumDifference);
      const nominalError = estimate - measured;
      return {
        speedRatio: ratio,
        measured,
        estimate,
        nominalError,
        gridChange,
        continuumDifference,
        inputRangeDegrees: [Math.min(estimate, ...perturbed), Math.max(estimate, ...perturbed)],
        overlapsObservation:
          Math.min(estimate, ...perturbed) <= measured + allowance &&
          Math.max(estimate, ...perturbed) >= measured - allowance,
      };
    });
  return {
    diameterMillimetres,
    unscoredBelowOnset: rows.filter(([ratio]) => ratio < 2),
    overlap: results.filter(({ overlapsObservation }) => overlapsObservation).length,
    rmsDegrees: Math.sqrt(results.reduce((sum, { nominalError }) => sum + nominalError ** 2, 0) / results.length),
    maxContinuumDifferenceDegrees: Math.max(...results.map(({ continuumDifference }) => continuumDifference)),
    results,
  };
});
console.log(
  JSON.stringify(
    {
      source: 'Moisy and Rabaud, Phys. Rev. E 90:023009 (2014), Fig. 3',
      method:
        'Intrinsic frequencies from live native WakeSolver, finite differences for their group speeds, and the stationary angle cusp. This checks dispersion geometry; it leaves cylinder pressure, optical brightness, walls and finite-distance effects open.',
      observationAllowanceDegrees: observedAngleAllowance,
      figureAllowanceDegrees: graphAngleAllowance,
      scores,
    },
    null,
    2,
  ),
);
