// GPUFlock cohesion: a free flock of the default 'fast' tier stays one group, as real starling flocks do.
//
// Before the fix the fast tier pulled every boid to the centroid of its 7 topological neighbours at full strength, so
// the interior clumped into crystals of 8 that drifted apart: from one aligned ball of 300 at 0.2 birds/m^3 the flock
// broke into groups of about 30 within 30 s and its polarization fell to about 0.8. Cohesion now scales with
// centrality, as in StarDisplay (Hildenbrandt, Carere & Hemelrijk 2010; Hemelrijk & Hildenbrandt 2011, Equ. 5-7).
//
// Bound: the polarization of the 24 starling flocks of Cavagna et al. 2010 (PNAS 107:11865, Table S1) spans 0.844 to
// 0.995; the flock is one group when its largest cluster linked at 3 m (about 3 nearest-neighbour distances) holds at
// least 95% of the boids.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFlockState, stepFlockCPU } from '../dist/flocking.js';

const F = 8;

/** A ball of `n` boids at `density` birds/m^3 (0.2 to 0.8 in Ballerini et al. 2008), all flying near +x. */
function ball(options, n, density = 0.2) {
  const s = createFlockState(options);
  let a = 12345;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = Math.cbrt((3 * n) / (4 * Math.PI * density));
  for (let i = 0; i < n; i++) {
    let x, y, z;
    do {
      x = 2 * rnd() - 1;
      y = 2 * rnd() - 1;
      z = 2 * rnd() - 1;
    } while (x * x + y * y + z * z > 1);
    s.boids.set([x * r, y * r, z * r, 0, 10, 2 * rnd() - 1, 2 * rnd() - 1, 0], i * F);
  }
  return s;
}

/** Sizes of the single-link clusters at `link` metres, largest first. */
function clusters(b, n, link) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      if (Math.hypot(b[i * F] - b[j * F], b[i * F + 1] - b[j * F + 1], b[i * F + 2] - b[j * F + 2]) < link)
        parent[root(i)] = root(j);
  const size = new Map();
  for (let i = 0; i < n; i++) size.set(root(i), (size.get(root(i)) ?? 0) + 1);
  return [...size.values()].sort((x, y) => y - x);
}

/** Polarization of the boids `members` (default: all `n`). */
function polarization(b, n, members = Array.from({ length: n }, (_, i) => i)) {
  let x = 0,
    y = 0,
    z = 0;
  for (const i of members) {
    const l = Math.hypot(b[i * F + 4], b[i * F + 5], b[i * F + 6]);
    x += b[i * F + 4] / l;
    y += b[i * F + 5] / l;
    z += b[i * F + 6] / l;
  }
  return Math.hypot(x, y, z) / members.length;
}

/** The boids of the largest single-link cluster at `link` metres. */
function largest(b, n, link) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      if (Math.hypot(b[i * F] - b[j * F], b[i * F + 1] - b[j * F + 1], b[i * F + 2] - b[j * F + 2]) < link)
        parent[root(i)] = root(j);
  const groups = new Map();
  for (let i = 0; i < n; i++) groups.set(root(i), [...(groups.get(root(i)) ?? []), i]);
  return [...groups.values()].sort((p, q) => q.length - p.length)[0];
}

test('GPUFlock cohesion: a free fast-tier flock stays one group, polarized as measured starling flocks', () => {
  const n = 300;
  const options = { count: n, seed: 11, bounds: { shape: 'sphere', radius: 5000 } };
  const s = ball(options, n);
  for (let k = 0; k < 30 * 60; k++) stepFlockCPU(s, options, 1 / 60);
  const sizes = clusters(s.boids, n, 3);
  assert.ok(sizes[0] >= 0.95 * n, `one group: clusters ${sizes.slice(0, 4).join('/')}`);
  const pol = polarization(s.boids, n);
  assert.ok(pol >= 0.844 && pol <= 0.995, `polarization ${pol.toFixed(3)} within Cavagna 2010's 0.844 to 0.995`);
});

// KB-FLOCK-HIGHSPLIT1: the bird 'high' tier steered by the zones of Couzin et al. (2002) over the 7 nearest, with the
// repulsion zone at the measured 1.05 m spacing: half the flock sat in the priority repulsion branch at any moment and
// only about one boid in eight felt any attraction, so the free flock of 400 shed groups (302/39/24/20 at 60 s). The
// bird high tier is now StarDisplay (Hildenbrandt, Carere & Hemelrijk 2010): a half-Gaussian separation to 4 m,
// cohesion scaled by centrality, alignment, cruise-speed control and banked flight.
test('GPUFlock cohesion: a free high-tier flock of 400 birds stays one group for 60 s (KB-FLOCK-HIGHSPLIT1)', () => {
  const n = 400;
  const options = { count: n, seed: 11, fidelity: 'high', bounds: { shape: 'sphere', radius: 5000 } };
  const s = ball(options, n);
  for (let k = 0; k < 60 * 60; k++) stepFlockCPU(s, options, 1 / 60);
  const sizes = clusters(s.boids, n, 3);
  assert.ok(sizes[0] >= 0.95 * n, `one group: clusters ${sizes.slice(0, 4).join('/')}`);
});

// StarDisplay's social forces as revised by Hemelrijk & Hildenbrandt (2015, PLoS ONE e0126913, S1 Equ. S5-S9): a level
// bird at cruise speed with two neighbours 0.5 m and 3 m straight ahead. Separation pushes from the nearest only, by
// ws (1 - s(0.5)), s the smootherstep of (d - 0.2) / (1.05 - 0.2); cohesion is wc C^2 (C = 1: both ahead, within 2 R_i) times
// the mean of s(d) times the unit directions, s(3) = 1; alignment and speed control are zero, lift cancels gravity and
// thrust cancels drag. The 2010 forces (half-Gaussian separation over every neighbour, cohesion by centrality) give
// 5.62 m/s^2 against the 2015 forces' -1.75. The bound is the 0.125 m/s^2 random force (0.01 N) plus 0.01.
test('GPUFlock cohesion: a StarDisplay bird feels the 2015 separation from its nearest and rim-weighted cohesion', () => {
  const options = { count: 3, seed: 5, fidelity: 'high', bounds: { shape: 'sphere', radius: 5000 } };
  const s = createFlockState(options);
  const v = 10.6;
  s.boids.set([0, 0, 0, 0, v, 0, 0, 0, 0.5, 0, 0, 0, v, 0, 0, 0, 3, 0, 0, 0, v, 0, 0, 0]);
  const dt = 1 / 600;
  stepFlockCPU(s, options, dt);
  const x = (0.5 - 0.2) / (1.05 - 0.2);
  const sm = x * x * x * (x * (6 * x - 15) + 10);
  const want = 12.5 * ((sm + 1) / 2 - (1 - sm));
  const got = (s.boids[4] - v) / dt;
  assert.ok(Math.abs(got - want) <= 0.135, `forward acceleration ${got.toFixed(3)} m/s^2, want ${want.toFixed(3)}`);
});

// Held out: the defaults were set from Ballerini et al. 2008 (Animal Behaviour), Table 1's spacing and speeds, and from
// the PNAS paper's six to seven neighbours; no default was fitted to polarization. The bound is the scatter of the 24
// flocks of Cavagna et al. 2010, Table S1 (test/fixtures/starling-flocks.json): their mean +- 2 SD.
test('GPUFlock held out: both tiers fly as polarized as the 24 measured starling flocks (Cavagna 2010, Table S1)', () => {
  const data = JSON.parse(readFileSync(new URL('./fixtures/starling-flocks.json', import.meta.url), 'utf8'));
  const pols = data.cavagna2010TableS1.flocks.map((f) => f.polarization);
  assert.equal(pols.length, 24);
  const mean = pols.reduce((s, v) => s + v, 0) / pols.length;
  const sd = Math.sqrt(pols.reduce((s, v) => s + (v - mean) ** 2, 0) / (pols.length - 1));
  const lo = mean - 2 * sd,
    hi = Math.min(1, mean + 2 * sd);
  const n = 300;
  for (const fidelity of ['fast', 'high']) {
    const options = { count: n, seed: 11, fidelity, bounds: { shape: 'sphere', radius: 5000 } };
    const s = ball(options, n);
    for (let k = 0; k < 30 * 60; k++) stepFlockCPU(s, options, 1 / 60);
    // Polarization as Cavagna et al. measure it, over one flock: the largest cluster linked at 3 m.
    const pol = polarization(s.boids, n, largest(s.boids, n, 3));
    assert.ok(
      pol >= lo && pol <= hi,
      `${fidelity}: polarization ${pol.toFixed(3)} outside ${lo.toFixed(3)}..${hi.toFixed(3)}`,
    );
  }
});

// Held out against the 2015 revision's own yardsticks (Hemelrijk & Hildenbrandt 2015 compare StarDisplay with these
// measurements; no default was fitted to them). A free flock of 800 (Cavagna et al. 2013 tracked 239 to 1246) starts
// at Ballerini's 28-10 density and settles 40 s.
// - Correlation lengths (Cavagna et al. 2010, Fig. 2C-D, fixture cavagna2010Fig2C): the zero of the velocity and the
//   speed fluctuation correlations is slope x L, slope 0.35 and 0.36 with Pearson r 0.98 and 0.97 over the 24 flocks
//   of Table S1. The residual scatter of a fit y = aL is a SD_L sqrt(1 - r^2) / r (SD_L over the 24 sizes); the bound
//   is 2 of those at the simulated flock's L.
// Diffusion (Cavagna et al. 2013, Table 1, fixture cavagna2013Table1), alpha and polarization are not held here: the
// model misses them and docs/limits.md states each miss against the data and against the 2015 model's own figures.
// The nearest-neighbour distance is calibrated by separationRadius, as the 2015 authors calibrate r_sep, not checked.
function correlationLengths(fidelity, held) {
  const data = JSON.parse(readFileSync(new URL('./fixtures/starling-flocks.json', import.meta.url), 'utf8'));
  const n = 800;
  const options = { count: n, seed: 11, fidelity, bounds: { shape: 'sphere', radius: 5000 } };
  const s = ball(options, n, 0.54);
  for (let k = 0; k < 40 * 60; k++) stepFlockCPU(s, options, 1 / 60);
  const b = s.boids;
  const mem = largest(b, n, 3);
  const m = mem.length;
  assert.ok(m >= 0.95 * n, `one flock: ${m} of ${n}`);
  // Correlation lengths: the first zero of C(r) in 0.25 m bins, velocity and speed fluctuations about the flock's mean.
  let mx = 0,
    my = 0,
    mz = 0,
    ms = 0;
  for (const i of mem) {
    mx += b[i * F + 4] / m;
    my += b[i * F + 5] / m;
    mz += b[i * F + 6] / m;
    ms += Math.hypot(b[i * F + 4], b[i * F + 5], b[i * F + 6]) / m;
  }
  const bins = 400,
    w = 0.25,
    cv = new Float64Array(bins),
    cs = new Float64Array(bins),
    cn = new Float64Array(bins);
  let L = 0;
  for (const i of mem) {
    const ux = b[i * F + 4] - mx,
      uy = b[i * F + 5] - my,
      uz = b[i * F + 6] - mz;
    const pi = Math.hypot(b[i * F + 4], b[i * F + 5], b[i * F + 6]) - ms;
    for (const j of mem) {
      if (j === i) continue;
      const d = Math.hypot(b[j * F] - b[i * F], b[j * F + 1] - b[i * F + 1], b[j * F + 2] - b[i * F + 2]);
      L = Math.max(L, d);
      const k = Math.floor(d / w);
      if (k >= bins) continue;
      cv[k] += ux * (b[j * F + 4] - mx) + uy * (b[j * F + 5] - my) + uz * (b[j * F + 6] - mz);
      cs[k] += pi * (Math.hypot(b[j * F + 4], b[j * F + 5], b[j * F + 6]) - ms);
      cn[k]++;
    }
  }
  const zero = (c) => {
    for (let k = 1; k < bins; k++)
      if (cn[k] > 0 && cn[k - 1] > 0 && c[k - 1] / cn[k - 1] > 0 && c[k] / cn[k] <= 0) {
        const y0 = c[k - 1] / cn[k - 1],
          y1 = c[k] / cn[k];
        return (k - 0.5 + y0 / (y0 - y1)) * w;
      }
    return NaN;
  };
  const sizes = data.cavagna2010TableS1.flocks.map((f) => f.size);
  const meanL = sizes.reduce((p, q) => p + q, 0) / sizes.length;
  const sdL = Math.sqrt(sizes.reduce((p, q) => p + (q - meanL) ** 2, 0) / (sizes.length - 1));
  for (const [name, c] of [
    ['velocity', cv],
    ['speed', cs],
  ].filter(([q]) => held.includes(q))) {
    const { slope, pearsonR } = data.cavagna2010Fig2C[name];
    const resid = (slope * sdL * Math.sqrt(1 - pearsonR * pearsonR)) / pearsonR;
    const xi = zero(c);
    assert.ok(
      Math.abs(xi - slope * L) <= 2 * resid,
      `${fidelity}: ${name} correlation length ${xi.toFixed(2)} m in a flock of L ${L.toFixed(1)} m, want ${(slope * L).toFixed(2)} +- ${(2 * resid).toFixed(2)}`,
    );
  }
}

test('GPUFlock held out: the high tier against the measured starling correlation lengths (Cavagna 2010)', () => {
  correlationLengths('high', ['velocity', 'speed']);
});

// The fast tier (Reynolds's rules, the rivals' model) on the same bar: the velocity correlation length is held; the
// speed one is not, since separation's braking keeps the speed near the minSpeed floor (docs/limits.md, GPUFlock row).
test('GPUFlock held out: the fast tier against the measured starling velocity correlation length (Cavagna 2010)', () => {
  correlationLengths('fast', ['velocity']);
});
