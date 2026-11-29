// BREAK-05: a pointed shot through a ductile metal plate, by thin-layer cylindrical cavity expansion (Forrestal, Luk and
// Brar 1990; Forrestal and Warren 2009) with the cavity's stress derived from the metal's constants, nothing fitted to
// firings. Held-out data: Ryan et al.'s ballistic limits of the 7.62 mm APM2 (10.8 g, a = 3.93 mm, crh 3) into
// 6061-T6511 plates, as Z. Guo plots them (INL/JOU-22-65791, 2022, fig. 3; https://www.osti.gov/servlets/purl/1895364).
// The markers are read from the figure's raster (1,920 px wide) by Hough circles on their outlines, their grey fill
// checked: a reading is good to about 2 m/s and 0.1 mm. Overlapping markers in the 38 to 40 mm and 50 to 53 mm clusters
// hide some firings; the 27 visible ones are all used. Guo's own curves (his fig. 3) are read at 60, 70 and 79 mm, where
// they stand apart.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AL_6061_T6511,
  ballisticLimit,
  cavityStress,
  noseFactor,
  passageTime,
  penetration,
  plate,
  plateBallisticLimit,
  plateResidualSpeed,
  residualSpeed,
} from '../dist/ballistics.js';

const APM2 = { mass: 0.0108, diameter: 0.00786, crh: 3 };
// [plate thickness mm, ballistic limit m/s]
const RYAN = [
  [25.6, 598],
  [25.9, 584],
  [26.1, 718],
  [26.2, 703],
  [32.1, 749],
  [32.2, 757],
  [38.4, 729],
  [38.8, 790],
  [39.3, 729],
  [39.4, 714],
  [39.5, 744],
  [39.5, 757],
  [40.0, 760],
  [45.0, 837],
  [50.8, 904],
  [51.2, 848],
  [51.2, 903],
  [51.6, 896],
  [52.0, 895],
  [52.4, 867],
  [52.4, 886],
  [52.4, 1031],
  [52.4, 1081],
  [52.5, 1020],
  [52.9, 908],
  [53.0, 938],
  [57.4, 930],
];

// The firings' own scatter: the pooled standard deviation within thickness groups.
function scatter() {
  const groups = new Map();
  for (const [t, v] of RYAN) {
    const g = t < 29 ? 0 : t < 35 ? 1 : t < 42 ? 2 : t < 47 ? 3 : t < 55 ? 4 : 5;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(v);
  }
  let ss = 0,
    dof = 0;
  for (const vs of groups.values()) {
    if (vs.length < 2) continue;
    const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
    for (const v of vs) ss += (v - mean) ** 2;
    dof += vs.length - 1;
  }
  return Math.sqrt(ss / dof);
}

const rms = (f) => Math.sqrt(RYAN.reduce((s, [t, v]) => s + (f(t / 1000) - v) ** 2, 0) / RYAN.length);

test('plate: the quasi-static cavity stress of a perfectly plastic metal is the closed form', () => {
  const m = { name: 'ideal', yieldStress: 300e6, modulus: 200e9, poisson: 0.3, density: 7800 };
  const p = plate(m),
    G = m.modulus / (2 * (1 + m.poisson)),
    exact = (m.yieldStress / Math.sqrt(3)) * (1 + Math.log((Math.sqrt(3) * G) / m.yieldStress));
  assert.ok(Math.abs(p.cavity.statical / exact - 1) < 1e-9, `${p.cavity.statical} against ${exact}`);
  assert.equal(cavityStress(p, 0, 0.004), p.cavity.statical);
  // Faster, the target's inertia adds, and keeps adding past the elastic wave.
  const a = cavityStress(p, 200, 0.004),
    b = cavityStress(p, 2000, 0.004);
  assert.ok(a > p.cavity.statical && b > a && Number.isFinite(b));
  // 6061-T6511's hardening raises it from 3.92 to 4.17 Y.
  assert.ok(Math.abs(plate(AL_6061_T6511).cavity.statical / 276e6 - 4.1689) < 1e-4);
});

test('plate: the thin-layer nose factor of an ogive is its integral, 0.1272 at crh 3 as Guo prints it', () => {
  for (const psi of [1, 2, 3, 6, 20]) {
    const R = 2 * psi,
      steps = 20000;
    let f = 0;
    for (let i = 0; i < steps; i++) {
      const x = (i + 0.5) / steps,
        w = x + R - 1;
      f += (2 * x * ((R * R) / (w * w) - 1)) / steps;
    }
    assert.ok(Math.abs(noseFactor(psi) / f - 1) < 1e-6, `psi ${psi}: ${noseFactor(psi)} against ${f}`);
  }
  assert.equal(Math.round(noseFactor(3) * 1e4), 1272);
});

test("plate: the full law lies on Guo's rate-dependent CCE, and drops to his rate-free curves without the rate", () => {
  const p = plate(AL_6061_T6511),
    still = plate({ ...AL_6061_T6511, rate: undefined });
  // [mm, variation IV (rate, inertia), II (inertia only), I (neither)] read from his fig. 3.
  for (const [t, iv, ii, i] of [
    [60, 960, 918, 780],
    [70, 1077, 1020, 846],
    [79, 1167, 1100, 900],
  ]) {
    const h = t / 1000,
      none = Math.sqrt((2 * Math.PI * (APM2.diameter / 2) ** 2 * h * p.cavity.statical) / APM2.mass);
    assert.ok(Math.abs(plateBallisticLimit(p, APM2, h) / iv - 1) < 0.025, `${t} mm IV`);
    assert.ok(Math.abs(plateBallisticLimit(still, APM2, h) / ii - 1) < 0.025, `${t} mm II`);
    assert.ok(Math.abs(none / i - 1) < 0.015, `${t} mm I`);
  }
});

test("plate: Ryan et al.'s APM2 firings into 6061-T6511, every one held out, within twice their scatter", () => {
  const p = plate(AL_6061_T6511),
    bar = 2 * scatter(),
    fine = rms((h) => plateBallisticLimit(p, APM2, h)),
    fast = rms((h) => ballisticLimit(p, APM2, h, 'fast'));
  assert.ok(bar > 100 && bar < 140, `scatter bar ${bar}`);
  assert.ok(fine < bar, `full law rms ${fine} against ${bar}`);
  assert.ok(fast < bar, `fast law rms ${fast} against ${bar}`);
  // The fast law is fitted to the full one, and stays within 1% of it over the firings' range.
  for (const t of [20, 40, 60]) {
    const a = ballisticLimit(p, APM2, t / 1000, 'fast'),
      b = plateBallisticLimit(p, APM2, t / 1000);
    assert.ok(Math.abs(a / b - 1) < 0.01, `${t} mm: fast ${a}, full ${b}`);
  }
});

test('plate: the speed left is the law integrated, plate by plate, and nothing below the limit', () => {
  const p = plate(AL_6061_T6511),
    h = 0.02,
    limit = plateBallisticLimit(p, APM2, h);
  assert.equal(plateResidualSpeed(p, APM2, 0.98 * limit, h), 0);
  assert.equal(plateResidualSpeed(p, APM2, 800, 0), 800);
  // Two plates one behind the other leave what one of both thicknesses leaves.
  const one = plateResidualSpeed(p, APM2, 900, 0.025),
    two = plateResidualSpeed(p, APM2, plateResidualSpeed(p, APM2, 900, 0.01), 0.015);
  assert.ok(one > 0 && Math.abs(two / one - 1) < 1e-6, `${one} against ${two}`);
  // The fast tier's closed form agrees.
  assert.ok(Math.abs(residualSpeed(p, APM2, 900, 0.025, 'fast') / one - 1) < 0.02);
});

test('plate: out-of-range metals and strikes are refused with a coded error naming the fix', () => {
  const bad = [
    { ...AL_6061_T6511, yieldStress: 0 },
    { ...AL_6061_T6511, modulus: 1e9 },
    { ...AL_6061_T6511, poisson: 0.5 },
    { ...AL_6061_T6511, hardening: 0.9 },
    { ...AL_6061_T6511, rate: { stress: 32e6, exponent: 2, reference: 1000 } },
  ];
  for (const m of bad)
    assert.throws(
      () => plate(m),
      (e) => e.code === 'unsupported' && /pass/.test(e.message),
    );
  const p = plate(AL_6061_T6511);
  assert.throws(
    () => plateResidualSpeed(p, APM2, 3000, 0.01),
    (e) => e.code === 'unsupported',
  );
  assert.throws(
    () => plateResidualSpeed(p, APM2, 800, -1),
    (e) => e.code === 'unsupported',
  );
  assert.throws(
    () => plateBallisticLimit(p, { ...APM2, mass: 0 }, 0.01),
    (e) => e.code === 'unsupported',
  );
});

// The high tier's mean stress over the APM2's ogive at striking speed v, as plate.ts integrates it (8-point
// Gauss-Legendre on each half of the base), from the exported cavity stress.
const GX = [-0.960289856497536, -0.7966664774136267, -0.525532409916329, -0.1834346424956498];
const GW = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362];
function noseStress(p, v) {
  const R = 2 * APM2.crh;
  let f = 0;
  for (let half = 0; half < 2; half++)
    for (let i = 0; i < 8; i++) {
      const g = i < 4 ? GX[i] : -GX[7 - i],
        x = 0.25 * (g + 1) + 0.5 * half,
        w = x + R - 1;
      f +=
        0.25 *
        GW[i < 4 ? i : 7 - i] *
        2 *
        x *
        cavityStress(p, v * Math.sqrt(Math.max((R * R) / (w * w) - 1, 0)), APM2.diameter / 2);
    }
  return f;
}

test("plate: one option picks the tier, 'high' by default, and the fast tier keeps within its derived bound", () => {
  const p = plate(AL_6061_T6511);
  // 'high' (the default) is the cavity law, bit for bit.
  assert.equal(residualSpeed(p, APM2, 900, 0.025), plateResidualSpeed(p, APM2, 900, 0.025));
  assert.equal(ballisticLimit(p, APM2, 0.03), plateBallisticLimit(p, APM2, 0.03));
  assert.equal(residualSpeed(p, APM2, 900, 0.025, 'high'), plateResidualSpeed(p, APM2, 900, 0.025));
  // A depth is where the speed left reaches 0, and passage times add up along the way.
  const deep = penetration(p, APM2, 700);
  assert.ok(plateResidualSpeed(p, APM2, 700, 0.999 * deep.depth) > 0);
  assert.equal(plateResidualSpeed(p, APM2, 700, 1.001 * deep.depth), 0);
  const whole = passageTime(p, APM2, 700, 100),
    parts = passageTime(p, APM2, 700, 350) + passageTime(p, APM2, 350, 100);
  assert.ok(Math.abs(parts / whole - 1) < 1e-6, `${parts} against ${whole}`);
  assert.ok(deep.time > whole);
  // The derived bound: with the fast force within a fraction e of the full one at every speed up to V, the depth
  // (m / A) integral of u du / sigma and the time (m / A) integral of du / sigma are within e / (1 - e) of the full
  // law's, plus Simpson's error on 64 panels of a smooth integrand (under 1e-6 here).
  const N = 2 * noseFactor(APM2.crh);
  for (const V of [200, 500, 900]) {
    let e = 0;
    for (let k = 0; k <= 400; k++) {
      const u = (k * V) / 400;
      e = Math.max(e, Math.abs((p.strength + p.inertia * N * u * u) / noseStress(p, u) - 1));
    }
    const bound = e / (1 - e) + 1e-6,
      fast = penetration(p, APM2, V, 'fast'),
      full = penetration(p, APM2, V);
    // The fit is least squares from 25 m/s up: it misses most near rest, where the rate term (u^0.348) is all curve.
    assert.ok(e < 0.15, `${V} m/s: the fast force within ${e}`);
    assert.ok(Math.abs(fast.depth / full.depth - 1) <= bound, `${V} m/s depth: ${fast.depth} against ${full.depth}`);
    assert.ok(Math.abs(fast.time / full.time - 1) <= bound, `${V} m/s time: ${fast.time} against ${full.time}`);
  }
  assert.throws(
    () => residualSpeed(p, APM2, 900, 0.025, 'medium'),
    (e) => e.code === 'unsupported' && /'high' or 'fast'/.test(e.message),
  );
});
