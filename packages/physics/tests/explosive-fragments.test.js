// Case fragments (FIRE-05) against lab expanding-ring fragmentation: J. C. Nieto-Fuentes, T. Virazels, N. Jacques and
// J. A. Rodriguez-Martinez, "Gas gun driven dynamic expansion of 3D-printed AlSi10Mg rings" (engrXiv preprint 2823):
// rings of 14 mm bore and 2 by 2 mm section, expanded at 8,000 to 15,000 1/s; every recovered fragment measured
// (Appendix A, Tables A.1 to A.34, checked against the page images), and the fragments counted on film (Table 1).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExplosionSolver,
  FRAGMENT_SHAPE,
  FRAGMENT_WORDS,
  fragmentLength,
  meanFragmentLength,
  ringFragmentCount,
} from '../dist/explosive.js';
import { PhysicsWorld } from '../dist/world.js';

// Each fragment's length around the ring, mm, for the rings recovered to 90 % of their mass or more: standard prints (the
// fit) and performance prints (held out).
const STANDARD = {
  'S-10': [13.07, 15.12, 4.74, 7.82, 8.39, 5.52],
  'S-11': [7.97, 9.19, 9.44, 4.06, 4.78, 9.85, 4.8, 8.21],
  'S-12': [10.01, 10.8, 6.46, 10.23, 9.23, 6.12, 5.14],
  'S-14': [4.2, 5.37, 5.04, 9.26, 10.55, 9.09, 7.2, 8.32],
  'S-16': [4.34, 7.79, 3.82, 5.06, 4.08, 7.59, 6.09, 9.16, 7.06],
  'S-20': [5.69, 9.25, 13.82, 10.38, 17.15],
};
const PERFORMANCE = {
  'P-7': [6.42, 11.4, 8.66, 9.0, 7.85, 12.85, 4.3],
  'P-11': [6.4, 11.65, 9.58, 7.21, 9.06, 6.13, 8.47],
  'P-12': [16.49, 10.62, 8.01, 8.4, 8.8],
  'P-13': [7.05, 9.92, 8.27, 12.64, 17.38],
  'P-15': [5.36, 9.05, 10.7, 12.03, 7.69, 13.7],
  'P-16': [5.2, 13.01, 5.13, 6.13, 8.34, 10.07, 6.77],
};
// Table 1: [specimen, outer diameter mm, thickness mm, strain rate 1/s, fragments filmed].
const RINGS = [
  ['S-1', 18.08, 2.0, 9849.7, 8],
  ['S-2', 18.08, 1.98, 12961.6, 9],
  ['S-3', 18.03, 1.96, 15394.9, 9],
  ['S-4', 18.08, 1.96, 8190.1, 8],
  ['S-5', 18.07, 1.97, 8695.8, 6],
  ['S-6', 18.07, 1.95, 10286.2, 8],
  ['S-7', 18.05, 1.96, 13060.9, 10],
  ['S-8', 18.05, 1.94, 14491.9, 10],
  ['S-9', 18.08, 1.97, 8107.5, 6],
  ['S-10', 17.92, 1.9, 8490.5, 6],
  ['S-11', 17.91, 1.91, 10375.1, 8],
  ['S-12', 17.91, 1.9, 10405.8, 7],
  ['S-13', 17.94, 1.91, 13580.2, 10],
  ['S-14', 17.89, 1.89, 13436.4, 9],
  ['S-15', 17.94, 1.89, 14718.0, 10],
  ['S-16', 17.91, 1.91, 14831.5, 11],
  ['S-17', 17.92, 1.87, 14770.8, 10],
  ['S-18', 17.87, 1.86, 13316.1, 10],
  ['S-20', 17.91, 1.9, 8318.9, 5],
  ['P-1', 18.18, 2.04, 8143.0, 4],
  ['P-2', 18.18, 2.07, 10136.1, 8],
  ['P-3', 18.14, 2.05, 12897.3, 7],
  ['P-4', 18.19, 2.06, 14806.2, 8],
  ['P-5', 18.16, 2.03, 7855.7, 5],
  ['P-6', 18.1, 2.0, 9870.6, 7],
  ['P-7', 18.7, 2.3, 13094.0, 7],
  ['P-8', 18.18, 2.06, 14828.9, 9],
  ['P-10', 18.02, 2.01, 14756.9, 11],
  ['P-11', 18.0, 2.01, 13196.7, 7],
  ['P-12', 18.01, 2.01, 10140.4, 6],
  ['P-13', 17.98, 1.99, 10195.6, 5],
  ['P-15', 17.96, 2.0, 8217.5, 6],
  ['P-16', 17.95, 1.99, 14824.9, 8],
  ['P-17', 17.99, 1.98, 12746.8, 7],
];
// Table 2: density kg/m^3 and fracture energy J/m^2 (from the pore spacing, Thomason's model) of each print quality.
const QUALITY = { S: [2590, 3795.4], P: [2650, 5081.3] };

const gamma = (x) => {
  // Lanczos (g = 7, n = 9) for the Weibull mean.
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * t ** (x + 0.5) * Math.exp(-t) * a;
};
// Each fragment over its ring's mean length, sorted.
const normalized = (rings) =>
  Object.values(rings)
    .flatMap((lengths) => {
      const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
      return lengths.map((l) => l / mean);
    })
    .sort((a, b) => a - b);
const ks = (sorted, cdf) => {
  let d = 0;
  sorted.forEach((x, i) => {
    const f = cdf(x);
    d = Math.max(d, Math.abs(f - i / sorted.length), Math.abs(f - (i + 1) / sorted.length));
  });
  return d;
};
const weibull = (k) => {
  const scale = 1 / gamma(1 + 1 / k);
  return (x) => 1 - Math.exp(-((x / scale) ** k));
};

test("ring fragment lengths: Weibull of shape FRAGMENT_SHAPE holds the held-out rings, and Mott's random breaks fail both sets", () => {
  const fit = normalized(STANDARD),
    held = normalized(PERFORMANCE);
  // The shape is the Kolmogorov-Smirnov best on the standard rings, to 0.01.
  let best = [0, Infinity];
  for (let k = 1; k <= 6; k += 0.01) {
    const d = ks(fit, weibull(k));
    if (d < best[1]) best = [k, d];
  }
  assert.ok(Math.abs(best[0] - FRAGMENT_SHAPE) < 0.006, `best shape ${best[0]}`);
  // The 5 % Kolmogorov-Smirnov bound 1.358 / sqrt(n).
  const bound = (n) => 1.358 / Math.sqrt(n);
  assert.ok(ks(fit, weibull(FRAGMENT_SHAPE)) < bound(fit.length));
  assert.ok(ks(held, weibull(FRAGMENT_SHAPE)) < bound(held.length), `held out: ${ks(held, weibull(FRAGMENT_SHAPE))}`);
  // Mott's random breaks put exponential lengths around the ring (relative spread 1, against the rings' 0.3).
  const exponential = (x) => 1 - Math.exp(-x);
  assert.ok(ks(fit, exponential) > bound(fit.length) && ks(held, exponential) > bound(held.length));
  // The sampler draws that Weibull: its quantiles invert the CDF.
  for (const u of [0.1, 0.5, 0.9]) {
    const x = fragmentLength(u);
    assert.ok(Math.abs(Math.exp(-(x ** FRAGMENT_SHAPE)) - u) < 1e-12, `draw ${u}`);
  }
  assert.throws(
    () => fragmentLength(0),
    (e) => e?.code === 'unsupported',
  );
});

test("Kipp and Grady's fragment count: the 34 rings' filmed counts, from their measured strain rates and fracture energies", () => {
  const logs = RINGS.map(([id, outer, thickness, rate, filmed]) => {
    const [density, energy] = QUALITY[id[0]];
    const radius = ((outer - thickness) / 2) * 1e-3;
    return Math.log(filmed / ringFragmentCount(radius, density, rate, energy));
  });
  const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
  const spread = Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / (logs.length - 1));
  // The mean within two standard errors of zero; a filmed count is a whole number of 4 to 11, so the spread of 0.14 is
  // about one fragment.
  assert.ok(Math.abs(mean) < (2 * spread) / Math.sqrt(logs.length), `mean log ratio ${mean}, spread ${spread}`);
  assert.ok(spread < 0.2, `spread ${spread}`);
  const l = meanFragmentLength(2590, 1e4, 3795.4);
  assert.ok(Math.abs(l - Math.cbrt((24 * 3795.4) / (2590 * 1e8))) < 1e-12);
  assert.throws(
    () => meanFragmentLength(2590, 0, 1),
    (e) => e?.code === 'unsupported',
  );
});

test("a case's fragment masses follow the product of two Weibull lengths, around and along the case", () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges: [{ position: [0, 1, 0], mass: 10, case: { mass: 20, fragments: 2000 } }] });
  const f = solver.fragments();
  const masses = [];
  for (let i = 0; i < f.length; i += 2 * FRAGMENT_WORDS) masses.push(f[i + 6]);
  const mean = masses.reduce((a, b) => a + b, 0) / masses.length;
  const sorted = masses.map((m) => m / mean).sort((a, b) => a - b);
  // The CDF of A B / E[A B], A and B Weibull of unit scale: E[A B] = Gamma(1 + 1/k)^2, and
  // P(A B <= y) = integral of f_A(a) F_B(y / a) da, by the midpoint rule.
  const k = FRAGMENT_SHAPE,
    norm = gamma(1 + 1 / k) ** 2;
  const cdf = (x) => {
    const y = x * norm;
    let sum = 0;
    const n = 4000,
      top = 4;
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) * top) / n;
      sum += k * a ** (k - 1) * Math.exp(-(a ** k)) * (1 - Math.exp(-((y / a) ** k))) * (top / n);
    }
    return sum;
  };
  // 1000 pairs; the 1 % Kolmogorov-Smirnov bound 1.63 / sqrt(n).
  assert.ok(ks(sorted, cdf) < 1.63 / Math.sqrt(sorted.length), `KS ${ks(sorted, cdf)}`);
  // Narrower than Mott's: the relative spread of the masses is about 0.55, against Mott's two-dimensional sqrt(5).
  const rsd = Math.sqrt(sorted.reduce((a, x) => a + (x - 1) ** 2, 0) / (sorted.length - 1));
  assert.ok(rsd > 0.45 && rsd < 0.65, `relative spread ${rsd}`);
});
