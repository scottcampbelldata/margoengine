// The sea's spectrum families (SEA-02, P10 point 3): `jonswap` (its peakedness 1 is Pierson-Moskowitz and
// Bretschneider), `tma`, `ochiHubble` and `torsethaugen` of `@margoengine/physics/waves`, with the cos^2, cos^n, cos-2s
// (Mitsuyasu), Donelan-Banner sech^2 and Poisson directional spreads. Each is checked against its paper's closed forms:
// - Pierson-Moskowitz (1964) with alpha = 0.0081 is JONSWAP at peakedness 1, point for point, and its moments give
//   DNV-RP-C205's published Tm01 = 0.7718 Tp and Tz = 0.7104 Tp and the bandwidth sqrt(sqrt(pi) / Gamma(3/4)^2 - 1);
// - TMA (Bouws et al. 1985) is JONSWAP times Kitaigorodskii's phi = (k^-3 dk/df) / (k_inf^-3 dk_inf/df), checked against
//   that definition by central differences of the wavenumber, with its shallow limit (k d)^2 / 2;
// - Ochi-Hubble (1976): shape 1 is Bretschneider, each system holds H^2 / 16 and peaks at its modal frequency, and its
//   moments are (H^2 / 16) f_m^n ((4 lambda + 1) / 4)^(n / 4) Gamma(lambda - n / 4) / Gamma(lambda);
// - Torsethaugen and Haver (2004): the two systems' heights, periods and peakednesses of DNV-RP-C205 Appendix A.2, the
//   G0 = 3.26 of its f^-4 form (4 / Gamma(3/4)), and no jump where the sea turns from wind to swell dominated;
// - the spreads' mean resultant lengths r1: s / (s + 1) for cos-2s, 8 / (3 pi) for cos^2 over the half plane, x for
//   Poisson's kernel and the circle integral of Donelan's sech^2, with each spread keeping the frequency spectrum;
// - the native kernel sums these spectra to the TypeScript bits; refusals are coded errors.
// Bounds: a spectrum on a grid is normalised to its height exactly, so its moments differ from the closed forms only by
// the tail outside the grid (bounded analytically below) and the band rule's error, estimated by halving the grid.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import {
  bandWidth,
  groupVelocity,
  jonswap,
  ochiHubble,
  phillips,
  sumSpectra,
  tma,
  torsethaugen,
  wavenumber,
} from '../dist/waves.js';

const G = 9.81;
const EPS = 2 ** -52;
const coded = { name: 'MargoError', message: /errors#wave-spectrum/ };

/** Gamma(x) by Lanczos's series (g = 7, nine terms; relative error near 1e-15 for x > 0.5). */
function gamma(x) {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * t ** (x + 0.5) * Math.exp(-t) * a;
}

/** The lower incomplete gamma function's share gamma(a, x) / Gamma(a), by its series (x small). */
function lowerShare(a, x) {
  let term = 1 / a,
    sum = term;
  for (let k = 1; k < 200 && term > 1e-17 * sum; k++) sum += term *= x / (a + k);
  return (x ** a * Math.exp(-x) * sum) / gamma(a);
}

const logGrid = (lo, hi, n) => Float64Array.from({ length: n }, (_, i) => lo * (hi / lo) ** (i / (n - 1)));
const dirs = (nd, a0 = 0) => Float64Array.from({ length: nd }, (_, j) => a0 + (j * 2 * Math.PI) / nd);
const make = (fs, ds, depth = Infinity) => ({
  frequencies: fs,
  directions: ds,
  energy: new Float64Array(fs.length * ds.length),
  depth,
  density: 1025,
});

/** E(f), m^2/Hz: the spectrum summed over direction (optionally only the directions `keep(j)` picks). */
function oneD(s, keep = () => true) {
  const nd = s.directions.length,
    dt = (2 * Math.PI) / nd;
  return Float64Array.from(s.frequencies, (_, i) => {
    let e = 0;
    for (let j = 0; j < nd; j++) if (keep(j)) e += s.energy[i * nd + j];
    return e * dt;
  });
}

/** [m0, m1, m2] of E(f) on its grid, by the same band rule the spectra are normalised with. */
function moments(fs, e) {
  const m = [0, 0, 0];
  for (let i = 0; i < fs.length; i++) {
    const df = bandWidth(fs, i);
    for (let n = 0; n < 3; n++) m[n] += e[i] * fs[i] ** n * df;
  }
  return m;
}

/** The mean resultant length of frequency i's directions: |sum E(theta) e^(i theta)| / sum E. */
function resultant(s, i) {
  const nd = s.directions.length;
  let c = 0,
    sn = 0,
    t = 0;
  for (let j = 0; j < nd; j++) {
    const e = s.energy[i * nd + j];
    c += e * Math.cos(s.directions[j]);
    sn += e * Math.sin(s.directions[j]);
    t += e;
  }
  return Math.hypot(c, sn) / t;
}

const argmax = (e) => e.reduce((b, v, i) => (v > e[b] ? i : b), 0);

test('Pierson-Moskowitz and Bretschneider are JONSWAP at peakedness 1, with DNV-RP-C205 moments', () => {
  const tp = 10,
    fp = 1 / tp,
    alpha = 0.0081,
    // m0 = alpha g^2 / (5 (2 pi)^4 fp^4) for PM, so Hs = 4 sqrt(m0): the wind sea alpha belongs to.
    hs = 4 * Math.sqrt((alpha * G * G) / (5 * (2 * Math.PI) ** 4 * fp ** 4)),
    run = (n) => {
      const s = jonswap(
        { height: hs, period: tp, direction: 0, peakedness: 1 },
        make(logGrid(fp / 5, 1000 * fp, n), dirs(8)),
        G,
      );
      return [s.frequencies, oneD(s)];
    },
    [fs, e] = run(6000),
    pm = (f) => alpha * G * G * (2 * Math.PI) ** -4 * f ** -5 * Math.exp(-1.25 * (fp / f) ** 4),
    bretschneider = (f) => (5 / 16) * hs * hs * fp ** 4 * f ** -5 * Math.exp(-1.25 * (fp / f) ** 4);
  // Point for point: both closed forms are the same function (5/16 Hs^2 fp^4 = alpha g^2 (2 pi)^-4 at this Hs), and the
  // spectrum is it times one normalising constant. Rounding: exp(y) and f^-5 carry |y| EPS and 5 |ln f| EPS each.
  const ref = argmax(e),
    r0 = e[ref] / pm(fs[ref]),
    tol = (f) => (32 + 4 * (1.25 * (fp / f) ** 4 + 5 * Math.abs(Math.log(f)))) * EPS;
  for (let i = 0; i < fs.length; i++) {
    if (!(pm(fs[i]) > 1e-300)) continue;
    assert.ok(Math.abs(bretschneider(fs[i]) / pm(fs[i]) - 1) < tol(fs[i]));
    assert.ok(Math.abs(e[i] / pm(fs[i]) / r0 - 1) < tol(fs[i]) + tol(fs[ref]), `PM shape at ${fs[i]} Hz`);
  }
  // The constant: the spectrum's grid m0 is Hs^2 / 16, PM's m0 over all frequencies, to the sum's rounding (n EPS).
  assert.ok(
    Math.abs(
      (r0 * moments(fs, Float64Array.from(fs, pm))[0]) / ((alpha * G * G) / (5 * (2 * Math.PI) ** 4 * fp ** 4)) - 1,
    ) <
      2 * fs.length * EPS,
  );
  // Moments (Gamma integrals): m_n / m0 = fp^n Gamma(1 - n/4) 1.25^(n/4).
  const t1 = 1 / (gamma(0.75) * 1.25 ** 0.25),
    t2 = 1 / Math.sqrt(Math.sqrt(Math.PI) * Math.sqrt(1.25)),
    nu = Math.sqrt(Math.sqrt(Math.PI) / gamma(0.75) ** 2 - 1),
    of = ([f, ee]) => {
      const [m0, m1, m2] = moments(f, ee);
      return [m0 / m1 / tp, Math.sqrt(m0 / m2) / tp, Math.sqrt((m0 * m2) / (m1 * m1) - 1)];
    },
    a = of([fs, e]),
    b = of(run(12000)),
    // Tails above 1000 fp, as shares of m1 and m2: at most u1^(3/4) / (3/4 Gamma(3/4) 1.25^-0.25) and 2 sqrt(1.25 u1 / pi).
    u1 = 1e-12,
    tail1 = u1 ** 0.75 / (0.75 * gamma(0.75) * 1.25 ** -0.75),
    tail2 = 2 * Math.sqrt((1.25 * u1) / Math.PI);
  for (const [k, exact, tail] of [
    [0, t1, tail1],
    [1, t2, tail2 / 2],
    // nu^2 = m0 m2 / m1^2 - 1: a share e of m2 moves nu by nu (1 + nu^2) / (2 nu^2) e, and of m1 by twice that.
    [2, nu, ((1 + nu * nu) / (2 * nu * nu)) * (tail1 * 2 + tail2)],
  ]) {
    const bound = exact * tail + 2 * Math.abs(a[k] - b[k]) + 1e-12;
    assert.ok(Math.abs(a[k] - exact) < bound, `moment ${k}: ${a[k]} against ${exact} (bound ${bound})`);
  }
  // DNV-RP-C205 3.5.5.4 publishes T1 = 0.7718 Tp and Tz = 0.7104 Tp for the PM spectrum: four digits, half a unit.
  assert.ok(Math.abs(a[0] - 0.7718) < 5e-5);
  assert.ok(Math.abs(a[1] - 0.7104) < 5e-5);
  assert.ok(Math.abs((4 * Math.sqrt(moments(fs, e)[0])) / hs - 1) < 64 * EPS);
  assert.ok(Math.abs(fs[argmax(e)] / fp - 1) < fs[1] / fs[0] - 1);
});

test("TMA is JONSWAP times Kitaigorodskii's depth factor, the definition by differences of the wavenumber", () => {
  const tp = 9,
    fp = 1 / tp,
    fs = logGrid(fp / 3, 8 * fp, 400),
    deep = jonswap({ height: 1.5, period: tp, direction: 0.2 }, make(fs, dirs(12)), G);
  // Infinity depth is JONSWAP to the bit.
  assert.deepEqual(tma({ height: 1.5, period: tp, direction: 0.2 }, make(fs, dirs(12)), G).energy, deep.energy);
  for (const depth of [3, 12, 40]) {
    const s = tma({ height: 1.5, period: tp, direction: 0.2 }, make(fs, dirs(12), depth), G),
      e = oneD(s),
      ej = oneD(deep),
      // phi(f) = k^-3 dk/df / (k_inf^-3 dk_inf/df), k_inf = (2 pi f)^2 / g, dk_inf/df = 8 pi^2 f / g; dk/df by central
      // differences of relative step 1e-5 (truncation 1e-10 relative, rounding EPS / 1e-5 = 2e-11).
      phi = (f) => {
        const h = 1e-5 * f,
          k = wavenumber(f, depth, G),
          dk = (wavenumber(f + h, depth, G) - wavenumber(f - h, depth, G)) / (2 * h),
          ki = (2 * Math.PI * f) ** 2 / G;
        return (k ** -3 * dk) / (ki ** -3 * ((8 * Math.PI * Math.PI * f) / G));
      },
      ref = fs.length >> 1;
    for (let i = 0; i < fs.length; i += 7) {
      const got = e[i] / ej[i] / (e[ref] / ej[ref]),
        want = phi(fs[i]) / phi(fs[ref]);
      assert.ok(Math.abs(got / want - 1) < 1e-9, `depth ${depth}, f ${fs[i]}: ${got} against ${want}`);
    }
    // The height is the one asked for, on the grid.
    assert.ok(Math.abs((4 * Math.sqrt(moments(fs, e)[0])) / 1.5 - 1) < 64 * EPS);
    // The peak moves up in shallow water (phi grows with f), never down.
    assert.ok(fs[argmax(e)] >= fs[argmax(ej)]);
  }
  // The shallow limit: tanh^2 x / (1 + 2 x / sinh 2x) = (x^2 / 2) (1 - x^2 / 3 + O(x^4)), x = k d; two bins at k d near
  // 0.01 (2.5 mm of water) have the ratio (x1 / x0)^2 to (x0^2 + x1^2) / 3.
  const pair = Float64Array.of(0.1, 0.12),
    shallow = tma({ height: 0.001, period: 9, direction: 0 }, make(pair, dirs(4), 0.0025), G),
    jon = jonswap({ height: 0.001, period: 9, direction: 0 }, make(pair, dirs(4)), G),
    ratio = oneD(shallow)[1] / oneD(jon)[1] / (oneD(shallow)[0] / oneD(jon)[0]),
    x0 = wavenumber(0.1, 0.0025, G) * 0.0025,
    x1 = wavenumber(0.12, 0.0025, G) * 0.0025;
  assert.ok(x1 < 0.02);
  assert.ok(Math.abs(ratio / (x1 / x0) ** 2 - 1) < (x0 * x0 + x1 * x1) / 3);
});

test('Ochi-Hubble: shape 1 is Bretschneider, each system holds H^2 / 16 and peaks at its modal frequency', () => {
  const tm = 12,
    fm = 1 / tm,
    // A grid through fm: 1801 points log-spaced from fm / 4 to 16 fm, fm the 601st.
    fs = logGrid(fm / 4, 16 * fm, 1801);
  assert.ok(Math.abs(fs[600] / fm - 1) < 16 * EPS);
  const one = oneD(ochiHubble([{ height: 2, period: tm, shape: 1, direction: 0 }], make(fs, dirs(8)))),
    jon = oneD(jonswap({ height: 2, period: tm, direction: 0, peakedness: 1 }, make(fs, dirs(8)), G));
  // Rounding: the two forms' exponents carry their size in EPS (5 |ln x| + 2.5 x^-4 + 2 and 5 |ln f| + 1.25 x^-4) and each
  // normalising sum n EPS.
  for (let i = 0; i < fs.length; i++) {
    const x = fs[i] / fm,
      tol =
        (32 + 4 * (5 * Math.abs(Math.log(x)) + 5 * Math.abs(Math.log(fs[i])) + 3.75 * x ** -4 + 2) + 4 * fs.length) *
        EPS;
    assert.ok(Math.abs(one[i] - jon[i]) <= tol * jon[i] + 1e-300, `f ${fs[i]}`);
  }
  // Two systems travelling opposite ways (cos^2 over disjoint half planes): each half holds its own H^2 / 16.
  const nd = 16,
    systems = [
      { height: 2.4, period: 14, shape: 3, direction: 0 },
      { height: 1.3, period: 6, shape: 1.5, direction: Math.PI },
    ],
    grid = (n) => ochiHubble(systems, make(logGrid(1 / 60, 30, n), dirs(nd))),
    s = grid(3000),
    fine = grid(6000),
    toward = (j) => Math.cos(s.directions[j]) > 1e-9,
    away = (j) => Math.cos(s.directions[j]) < -1e-9,
    swell = oneD(s, toward),
    sea = oneD(s, away);
  assert.ok(Math.abs((4 * Math.sqrt(moments(s.frequencies, swell)[0])) / 2.4 - 1) < 64 * EPS);
  assert.ok(Math.abs((4 * Math.sqrt(moments(s.frequencies, sea)[0])) / 1.3 - 1) < 64 * EPS);
  assert.ok(Math.abs((4 * Math.sqrt(moments(s.frequencies, oneD(s))[0])) / Math.hypot(2.4, 1.3) - 1) < 64 * EPS);
  // Moments of each system: m_n / m0 = f_m^n ((4 lambda + 1) / 4)^(n / 4) Gamma(lambda - n / 4) / Gamma(lambda), less
  // the share above 30 Hz, gamma(lambda - n/4, q (f_m / 30)^4) / Gamma(lambda - n/4) with q = (4 lambda + 1) / 4 (the
  // share below 1/60 Hz is under exp(-50)); the band rule's error is bounded by twice the change on halving the step.
  for (const [k, t, lambda] of [
    [toward, 14, 3],
    [away, 6, 1.5],
  ]) {
    const ratios = (sp) => {
        const [m0, m1, m2] = moments(sp.frequencies, oneD(sp, k));
        return [m1 / m0, m2 / m0];
      },
      a = ratios(s),
      b = ratios(fine),
      q = (4 * lambda + 1) / 4,
      xu = q * (1 / t / 30) ** 4;
    assert.ok(q * (60 / t) ** 4 > 50);
    for (const [n, got, other] of [
      [1, a[0], b[0]],
      [2, a[1], b[1]],
    ]) {
      const want =
          (1 / t) ** n *
          q ** (n / 4) *
          (gamma(lambda - n / 4) / gamma(lambda)) *
          ((1 - lowerShare(lambda - n / 4, xu)) / (1 - lowerShare(lambda, xu))),
        bound = 2 * Math.abs(got - other) + 1e-12 * want;
      assert.ok(Math.abs(got - want) < bound, `m${n} ${got} against ${want} (bound ${bound})`);
    }
  }
  // Peaks at the modal frequency when it is a grid point.
  const peaked = oneD(ochiHubble([{ height: 1, period: tm, shape: 4.5, direction: 0 }], make(fs, dirs(4))));
  assert.equal(argmax(peaked), 600);
});

test('Torsethaugen: DNV-RP-C205 A.2 heights, periods and peakedness, G0 = 3.26, and no jump at Tp = Tf', () => {
  const nd = 16,
    fs = logGrid(1 / 80, 2, 4000),
    opposite = (sea) => torsethaugen({ ...sea, direction: 0, swellDirection: Math.PI }, make(fs, dirs(nd)), G),
    split = (s) => [
      oneD(s, (j) => Math.cos(s.directions[j]) > 1e-9),
      oneD(s, (j) => Math.cos(s.directions[j]) < -1e-9),
    ],
    hsOf = (e) => 4 * Math.sqrt(moments(fs, e)[0]),
    gammaF = (h, t) => Math.max(1, 35 * ((2 * Math.PI * h) / (G * t * t)) ** 0.857),
    shapeOf = (t, gm) =>
      Object.assign(
        (f) => {
          const fn = f * t,
            sg = fn < 1 ? 0.07 : 0.09;
          return fn ** -4 * Math.exp(-(fn ** -4)) * gm ** Math.exp(-((fn - 1) ** 2) / (2 * sg * sg));
        },
        { t },
      ),
    // E_j(f) / shape is one constant (point for point the paper's form) and, for gamma 1, it is H^2 / 16 T G0 with
    // G0 = 1 / integral of fn^-4 exp(-fn^-4) = 4 / Gamma(3/4).
    proportional = (e, shape) => {
      // Rounding: exp(-u) and fn^-4 carry (u + 4 |ln fn|) EPS on each side, u = fn^-4.
      const tol = (f) => (32 + 4 * (f * shape.t) ** -4 + 16 * Math.abs(Math.log(f * shape.t))) * EPS,
        ratios = [];
      for (let i = 0; i < fs.length; i++) if (shape(fs[i]) > 1e-200) ratios.push([fs[i], e[i] / shape(fs[i])]);
      const [f0, r0] = ratios[ratios.length >> 1];
      for (const [f, r] of ratios) assert.ok(Math.abs(r / r0 - 1) < tol(f) + tol(f0), `shape ratio ${r / r0} at ${f}`);
      return r0;
    },
    g0 = 4 / gamma(0.75);
  assert.ok(Math.abs(g0 - 3.26) < 0.005, 'DNV publishes G0 = 3.26');
  // Wind dominated: Hs 4 m, Tp 8 s, Tf = 6.6 4^(1/3) = 10.48 s.
  {
    const hs = 4,
      tp = 8,
      tf = 6.6 * hs ** (1 / 3),
      r = 0.7 + 0.3 * Math.exp(-(((2 * (tf - tp)) / (tf - 2 * Math.sqrt(hs))) ** 2)),
      [wind, swell] = split(opposite({ height: hs, period: tp }));
    assert.ok(Math.abs(hsOf(wind) / (r * hs) - 1) < 64 * EPS);
    assert.ok(Math.abs(hsOf(swell) / (Math.sqrt(1 - r * r) * hs) - 1) < 64 * EPS);
    proportional(wind, shapeOf(tp, gammaF(r * hs, tp)));
    // The swell's constant is H^2 / 16 T G0 over the share of fn^-4 exp(-fn^-4) on the grid: 1 less gamma(3/4, U) /
    // Gamma(3/4) above it, U = (2 Hz T)^-4 (the share below 1/80 Hz is under exp(-1600)); the band rule's error is bounded
    // by twice the change on halving the step.
    const t2 = tf + 2,
      c = proportional(swell, shapeOf(t2, 1)),
      fine = logGrid(1 / 80, 2, 8000),
      sf = torsethaugen({ height: hs, period: tp, direction: 0, swellDirection: Math.PI }, make(fine, dirs(nd)), G),
      ef = oneD(sf, (j) => Math.cos(sf.directions[j]) < -1e-9),
      cf = ef[4000] / shapeOf(t2, 1)(fine[4000]),
      h2 = (1 - r * r) * hs * hs,
      want = ((h2 / 16) * t2 * g0) / (1 - lowerShare(0.75, (2 * t2) ** -4));
    assert.ok(Math.abs(c - want) < 2 * Math.abs(c - cf) + 1e-12 * want, `G0 ${c} against ${want}`);
  }
  // Swell dominated: Hs 3 m, Tp 16 s, Tf = 9.52 s.
  {
    const hs = 3,
      tp = 16,
      tf = 6.6 * hs ** (1 / 3),
      r = 0.6 + 0.4 * Math.exp(-(((tp - tf) / (0.3 * (25 - tf))) ** 2)),
      [wind, swell] = split(opposite({ height: hs, period: tp })),
      hw = Math.sqrt(1 - r * r) * hs;
    // Here the primary system is the swell (travelling at swellDirection, the half plane cos < 0).
    assert.ok(Math.abs(hsOf(swell) / (r * hs) - 1) < 64 * EPS);
    assert.ok(Math.abs(hsOf(wind) / hw - 1) < 64 * EPS);
    proportional(swell, shapeOf(tp, gammaF(hs, tf) * (1 + (6 * (tp - tf)) / (25 - tf))));
    proportional(wind, shapeOf(6.6 * hw ** (1 / 3), 1));
  }
  // No jump at Tp = Tf: r is 1 from both sides and the wind sea's gamma meets the swell's; a period 1e-9 s apart changes
  // the spectrum by its derivative (under 1e-6 of the peak).
  {
    const hs = 5,
      tf = 6.6 * hs ** (1 / 3),
      a = torsethaugen({ height: hs, period: tf, direction: 0 }, make(fs, dirs(4)), G).energy,
      b = torsethaugen({ height: hs, period: tf + 1e-9, direction: 0 }, make(fs, dirs(4)), G).energy,
      top = Math.max(...a);
    for (let k = 0; k < a.length; k++) assert.ok(Math.abs(a[k] - b[k]) < 1e-6 * top);
  }
  // A small sea's gamma below 1 is held at 1: Hs 0.5 m, Tp 5 s gives 35 (2 pi Hw / (g Tp^2))^0.857 under 1.
  {
    const hs = 0.5,
      tp = 5,
      tf = 6.6 * hs ** (1 / 3),
      r = 0.7 + 0.3 * Math.exp(-(((2 * (tf - tp)) / (tf - 2 * Math.sqrt(hs))) ** 2));
    assert.ok(35 * ((2 * Math.PI * r * hs) / (G * tp * tp)) ** 0.857 < 1);
    proportional(split(opposite({ height: hs, period: tp }))[0], shapeOf(tp, 1));
  }
});

test('spreads: cos-2s, cos^n, Poisson and Donelan-Banner give their closed-form r1 and keep the frequency spectrum', () => {
  const fs = logGrid(0.05, 0.4, 60),
    base = { height: 2, period: 10, direction: 0 },
    jon = oneD(jonswap(base, make(fs, dirs(36)), G)),
    keeps = (s) => {
      const e = oneD(s);
      for (let i = 0; i < fs.length; i++) assert.ok(Math.abs(e[i] / jon[i] - 1) < 256 * EPS);
    };
  // cos-2s held at integer s: a trigonometric polynomial of degree s, which the 36-point grid sums exactly (s < 35).
  for (const s of [1, 4, 10, 25]) {
    const out = jonswap({ ...base, spread: { s, constant: true } }, make(fs, dirs(36)), G);
    keeps(out);
    for (let i = 0; i < fs.length; i += 5) assert.ok(Math.abs(resultant(out, i) - s / (s + 1)) < 64 * EPS);
  }
  // Mitsuyasu's s(f) = s_max (f / fp)^5 below the peak and s_max (f / fp)^-2.5 above: r1 = s_f / (s_f + 1) where the
  // grid resolves cos^(2 s_f)(theta / 2) (s_f non-integer: the trapezoid's error is O(h^(2 s_f + 1)), under 1e-9 for s_f >= 3
  // at h = 2 pi / 360).
  {
    const out = jonswap({ ...base, spread: { s: 25 } }, make(fs, dirs(360)), G);
    for (let i = 0; i < fs.length; i++) {
      const r = fs[i] * 10,
        sf = 25 * (r <= 1 ? r ** 5 : r ** -2.5);
      if (sf >= 3) assert.ok(Math.abs(resultant(out, i) - sf / (sf + 1)) < 1e-9, `s ${sf}`);
    }
  }
  // cos^2 over the half plane: r1 = integral cos^3 / integral cos^2 = (4/3) / (pi / 2) = 8 / (3 pi); its odd derivatives
  // vanish at +-pi/2 but cos^3's third does not, so the trapezoid's error is h^4 / 720 times that jump, under 1e-8.
  {
    const out = jonswap({ ...base, spread: { n: 2 } }, make(fs, dirs(360)), G);
    keeps(out);
    assert.ok(Math.abs(resultant(out, 10) - 8 / (3 * Math.PI)) < 1e-8);
  }
  // Poisson: r1 = x; the grid aliases the x^(nd +- 1) harmonics in, under 2 x^35 = 3.4e-8 at x = 0.6 and 36 directions.
  {
    const x = 0.6,
      out = jonswap({ ...base, spread: { poisson: x } }, make(fs, dirs(36)), G);
    keeps(out);
    assert.ok(Math.abs(resultant(out, 20) - x) < 2 * x ** 35);
  }
  // Donelan-Banner sech^2(beta theta) on the circle: r1 against Simpson's rule of 20000 panels on [-pi, pi]; the
  // 72-point grid's error is the kink at +-pi, h^2 / 12 times the jump of the slope (4 beta sech^2(beta pi) tanh(beta pi)),
  // over the integral. beta from Donelan, Hamilton and Hui (1985) and Banner (1990).
  {
    const nd = 72,
      out = jonswap({ ...base, spread: 'donelan' }, make(fs, dirs(nd)), G),
      beta = (r) =>
        r > 0.56 && r < 0.95
          ? 2.61 * r ** 1.3
          : r >= 0.95 && r < 1.6
            ? 2.28 * r ** -1.3
            : r >= 1.6
              ? 10 ** (-0.4 + 0.8393 * Math.exp(-0.567 * Math.log(r * r)))
              : 1.24,
      sech2 = (x) => 1 / Math.cosh(x) ** 2;
    keeps(out);
    for (let i = 0; i < fs.length; i += 3) {
      const b = beta(fs[i] * 10),
        n = 20000,
        h = (2 * Math.PI) / n;
      let num = 0,
        den = 0;
      for (let k = 0; k <= n; k++) {
        const th = -Math.PI + k * h,
          w = k === 0 || k === n ? 1 : k % 2 ? 4 : 2,
          d = sech2(b * th);
        num += w * d * Math.cos(th);
        den += w * d;
      }
      const want = num / den,
        hh = (2 * Math.PI) / nd,
        // r1 = num / den: num's slope jumps by -J, den's by J, so r1 is off by (1 + r1) h^2 / 12 J / den (the next
        // Euler-Maclaurin term is (2 beta h)^2 / 60, under 1 % of it).
        bound =
          (1.01 * (1 + num / den) * ((hh * hh) / 12) * 4 * b * sech2(b * Math.PI) * Math.tanh(b * Math.PI)) /
            ((den * h) / 3) +
          1e-12;
      assert.ok(Math.abs(resultant(out, i) - want) < bound, `beta ${b}: ${resultant(out, i)} against ${want}`);
    }
    // Banner's branch meets Donelan's at 1.6 to the three digits Donelan's 1.24 carries.
    assert.ok(Math.abs(beta(1.6) - 2.28 * 1.6 ** -1.3) < 5e-3);
  }
  // The default cos^2 is the bits it always was: spread 'cos2' and no spread agree.
  assert.deepEqual(
    jonswap({ ...base, spread: 'cos2' }, make(fs, dirs(36)), G).energy,
    jonswap(base, make(fs, dirs(36)), G).energy,
  );
});

test('spectrum families: the native kernel sums them to the TypeScript bits', async () => {
  const fs = logGrid(0.04, 0.5, 14),
    two = torsethaugen(
      { height: 3, period: 13, direction: 0.2, swellDirection: -0.7, spread: 'donelan', swellSpread: { s: 75 } },
      make(fs, dirs(10, 0.1)),
      G,
    ),
    six = ochiHubble(
      [
        { height: 2, period: 14, shape: 3, direction: 0.3, spread: { poisson: 0.7 } },
        { height: 1.2, period: 6, shape: 1.4, direction: -0.5, spread: { n: 4 } },
      ],
      make(fs, dirs(10, 0.1)),
    ),
    shallow = tma({ height: 1.2, period: 8, direction: 0.5, spread: { s: 10 } }, make(fs, dirs(10, 0.1), 15), G),
    wind = phillips({ wind: 11, direction: -0.3, height: 2, small: 0.05, blend: 0.2 }, make(fs, dirs(10, 0.1)), G),
    summed = sumSpectra(make(fs, dirs(10, 0.1)), wind, two, six);
  for (const waves of [two, six, shallow, wind, summed])
    for (const threads of [1, 2]) {
      const options = { waves, gravity: G },
        ts = new SpectralSea(options);
      using native = await SpectralSea.load(options, { threads });
      for (const [x, z, t, y] of [
        [250, -300, 0, -2],
        [-1000, 1000, 3.5, -6],
        [5321.5, -88, 17.25, 0.1],
      ]) {
        assert.deepEqual(native.sample(x, z, t), ts.sample(x, z, t));
        assert.equal(native.pressure(x, y, z, t), ts.pressure(x, y, z, t));
      }
    }
});

test('spectrum families: out-of-range seas, spreads and grids are refused with coded errors', () => {
  const s = () => make(logGrid(0.05, 0.5, 20), dirs(12));
  assert.throws(() => tma({ height: 1, period: 8, direction: 0 }, make(logGrid(0.05, 0.5, 20), dirs(12), 0)), coded);
  assert.throws(() => tma({ height: 1, period: 8, direction: 0 }, make(logGrid(0.05, 0.5, 20), dirs(12), NaN)), coded);
  for (const spread of [
    { s: -1 },
    { s: NaN },
    { n: 0 },
    { poisson: 1 },
    { poisson: -0.1 },
    'cos3',
    { s: 2, constant: 1 },
    null,
  ])
    assert.throws(() => jonswap({ height: 1, period: 8, direction: 0, spread }, s()), coded, JSON.stringify(spread));
  assert.throws(
    () =>
      jonswap(
        { height: 1, period: 8, direction: 0, spread: { s: 1e6, constant: true } },
        make(logGrid(0.05, 0.5, 20), dirs(12, 0.2)),
      ),
    coded,
  );
  assert.throws(() => ochiHubble([], s()), coded);
  assert.throws(() => ochiHubble([{ height: 1, period: 8, shape: 0, direction: 0 }], s()), coded);
  assert.throws(() => ochiHubble([{ height: -1, period: 8, shape: 1, direction: 0 }], s()), coded);
  assert.throws(() => torsethaugen({ height: 60, period: 12, direction: 0 }, s()), coded);
  assert.throws(() => torsethaugen({ height: 2, period: 0, direction: 0 }, s()), coded);
  assert.throws(() => torsethaugen({ height: 2, period: 8, direction: 0, swellDirection: NaN }, s()), coded);
  assert.throws(
    () => torsethaugen({ height: 2, period: 8, direction: 0 }, make(Float64Array.of(0.2, 0.1), dirs(4))),
    coded,
  );
  // A refused spectrum leaves the buffer as it was.
  const kept = s();
  kept.energy.fill(7);
  assert.throws(
    () =>
      ochiHubble(
        [
          { height: 1, period: 8, shape: 1, direction: 0 },
          { height: 1, period: 8, shape: -1, direction: 0 },
        ],
        kept,
      ),
    coded,
  );
  assert.ok(kept.energy.every((v) => v === 7));
});

test("Hasselmann's s(f) and the blend toward every direction give their closed-form r1", () => {
  const fs = logGrid(0.05, 0.4, 60),
    base = { height: 2, period: 10, direction: 0 },
    jon = oneD(jonswap(base, make(fs, dirs(36)), G));
  // Hasselmann, Dunckel and Ewing (1980): s = 6.97 r^4.06 below 1.05 f_p, 9.77 r^(-2.33 - 1.45 (U / c_p - 1.17)) above;
  // r1 = s / (s + 1) where the 360-point grid resolves cos^(2 s)(theta / 2) (s >= 3: under 1e-9, as for Mitsuyasu's).
  for (const age of [0.83, 1.5, 3]) {
    const out = jonswap({ ...base, spread: { hasselmann: age } }, make(fs, dirs(360)), G);
    let checked = 0;
    for (let i = 0; i < fs.length; i++) {
      const r = fs[i] * 10,
        s = r < 1.05 ? 6.97 * r ** 4.06 : 9.77 * r ** (-2.33 - 1.45 * (age - 1.17));
      if (s >= 3) {
        assert.ok(Math.abs(resultant(out, i) - s / (s + 1)) < 1e-9, `U/cp ${age}, s ${s}`);
        checked++;
      }
    }
    assert.ok(checked > 10);
  }
  // The blend: (1 - b) D + b / (2 pi) has r1 (1 - b) times D's (the uniform part has none), the frequency spectrum kept.
  for (const spread of ['cos2', 'donelan', { s: 10, constant: true }])
    for (const blend of [0.25, 0.6, 1]) {
      const plain = jonswap({ ...base, spread }, make(fs, dirs(36)), G),
        mixed = jonswap({ ...base, spread, blend }, make(fs, dirs(36)), G),
        e = oneD(mixed);
      for (let i = 0; i < fs.length; i += 4) {
        assert.ok(
          Math.abs(resultant(mixed, i) - (1 - blend) * resultant(plain, i)) < 64 * EPS,
          `${JSON.stringify(spread)} ${blend}`,
        );
        assert.ok(Math.abs(e[i] / jon[i] - 1) < 256 * EPS);
      }
    }
});

test("Phillips: Tessendorf's spectrum is Pierson-Moskowitz in frequency, peaks at sqrt(2/3) / L, and spreads both ways", () => {
  const wind = 12,
    big = (wind * wind) / G,
    fp = (0.8 ** 0.25 * G) / (2 * Math.PI * wind),
    fs = logGrid(fp / 5, 40 * fp, 2000),
    nd = 36,
    s = phillips({ wind, direction: 0.4, height: 3 }, make(fs, dirs(nd)), G),
    e = oneD(s),
    // In deep water 1 / (k L)^2 = (g / ((2 pi f)^2 L))^2 = 1.25 (fp / f)^4 and k^-3 dk/df is f^-5 up to a constant: the
    // JONSWAP of peakedness 1 at fp = 0.8^(1/4) g / (2 pi V), point for point.
    pm = oneD(jonswap({ height: 3, period: 1 / fp, direction: 0.4, peakedness: 1 }, make(fs, dirs(nd)), G));
  for (let i = 0; i < fs.length; i++) {
    const tol = (64 + 8 * (1.25 * (fp / fs[i]) ** 4 + 5 * Math.abs(Math.log(fs[i]))) + 4 * fs.length) * EPS;
    assert.ok(Math.abs(e[i] - pm[i]) <= tol * pm[i] + 1e-300, `f ${fs[i]}`);
  }
  // The wavenumber spectrum F(k) = E(f) df/dk peaks at k = sqrt(2/3) / L, between the grid's neighbours.
  const fk = Float64Array.from(fs, (f, i) => (e[i] * groupVelocity(f, Infinity, G)) / (2 * Math.PI)),
    at = argmax(fk),
    kOf = (i) => wavenumber(fs[i], Infinity, G),
    kp = Math.sqrt(2 / 3) / big;
  assert.ok(kOf(at - 1) < kp && kp < kOf(at + 1));
  // |k^ . w^|^2 over the whole circle: no mean direction (r1 0) and the second moment cos 2(theta - theta_w) 1/2, exactly
  // on a grid of more than 3 directions (a trigonometric polynomial of degree 2).
  // (from fp / 2 up: below it the energies underflow to 0)
  for (let i = 460; i < fs.length; i += 97) {
    let c1 = 0,
      c2 = 0,
      t = 0;
    for (let j = 0; j < nd; j++) {
      const v = s.energy[i * nd + j],
        d = s.directions[j] - 0.4;
      c1 += v * Math.cos(d);
      c2 += v * Math.cos(2 * d);
      t += v;
    }
    assert.ok(Math.abs(c1 / t) < 64 * EPS && Math.abs(c2 / t - 0.5) < 64 * EPS);
  }
  // The small-wave cut multiplies by exp(-k^2 l^2), and over a bottom E = P k dk/df with dk/df = 2 pi / c_g.
  for (const depth of [Infinity, 9]) {
    const l = 0.4,
      a = oneD(phillips({ wind, direction: 0.4, height: 3 }, make(fs, dirs(nd), depth), G)),
      b = oneD(phillips({ wind, direction: 0.4, height: 3, small: l }, make(fs, dirs(nd), depth), G)),
      ref = argmax(a),
      cut = (i) => Math.exp(-((wavenumber(fs[i], depth, G) * l) ** 2)),
      p = (i) => {
        const k = wavenumber(fs[i], depth, G);
        return (Math.exp(-1 / (k * big) ** 2) * k ** -3 * 2 * Math.PI) / groupVelocity(fs[i], depth, G);
      };
    for (let i = 0; i < fs.length; i += 11) {
      if (!(p(i) > 1e-250 && cut(i) > 1e-250)) continue;
      assert.ok(Math.abs(b[i] / a[i] / (b[ref] / a[ref]) / (cut(i) / cut(ref)) - 1) < 1e-12, `cut at ${fs[i]}`);
      assert.ok(Math.abs(a[i] / p(i) / (a[ref] / p(ref)) - 1) < 1e-12, `P k dk/df at ${fs[i]}, depth ${depth}`);
    }
  }
});

test('sumSpectra: a wind sea and swells sum into one sea, the moments adding', () => {
  const fs = logGrid(0.03, 0.6, 50),
    grid = () => make(fs, dirs(24)),
    parts = [
      jonswap({ height: 2.2, period: 7, direction: 0, spread: 'donelan' }, grid(), G),
      jonswap({ height: 1.4, period: 14, direction: 1.2, peakedness: 6, spread: { s: 75 } }, grid(), G),
      ochiHubble([{ height: 0.9, period: 18, shape: 4, direction: -2, spread: { poisson: 0.8 } }], grid()),
    ],
    sea = sumSpectra(grid(), ...parts);
  for (let k = 0; k < sea.energy.length; k++)
    assert.equal(sea.energy[k], parts[0].energy[k] + parts[1].energy[k] + parts[2].energy[k]);
  const m0 = (s) => moments(fs, oneD(s))[0];
  assert.ok(Math.abs(m0(sea) / (m0(parts[0]) + m0(parts[1]) + m0(parts[2])) - 1) < 64 * EPS);
  assert.ok(Math.abs((4 * Math.sqrt(m0(sea))) / Math.hypot(2.2, 1.4, 0.9) - 1) < 64 * EPS);
  // The output may be one of the parts.
  const into = jonswap({ height: 2.2, period: 7, direction: 0, spread: 'donelan' }, grid(), G);
  assert.deepEqual(sumSpectra(into, into, parts[1], parts[2]).energy, sea.energy);
  // Parts on another grid, depth or with bad energies are refused, the output untouched.
  const kept = grid();
  kept.energy.fill(3);
  const other = make(logGrid(0.03, 0.6, 50), dirs(24), 20),
    shifted = make(logGrid(0.031, 0.6, 50), dirs(24)),
    bad = grid();
  bad.energy[5] = -1;
  for (const part of [other, shifted, bad, make(fs, dirs(12)), null])
    assert.throws(() => sumSpectra(kept, parts[0], part), coded);
  assert.throws(() => sumSpectra(kept), coded);
  assert.ok(kept.energy.every((v) => v === 3));
  assert.throws(() => phillips({ wind: 0, direction: 0, height: 1 }, grid()), coded);
  assert.throws(() => phillips({ wind: 10, direction: 0, height: 1, small: -1 }, grid()), coded);
  assert.throws(() => phillips({ wind: 10, direction: 0, height: 1 }, make(fs, dirs(24), 0)), coded);
  assert.throws(() => jonswap({ height: 1, period: 8, direction: 0, blend: 1.5 }, grid()), coded);
  assert.throws(() => jonswap({ height: 1, period: 8, direction: 0, spread: { hasselmann: 0.1 } }, grid()), coded);
  assert.throws(() => ochiHubble([{ height: 1, period: 8, shape: 1, direction: 0, blend: -0.1 }], grid()), coded);
});
