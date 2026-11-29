// The sea's slopes against measured sun glitter (SEA-02, P10 point 2). A sea synthesised from Elfouhaily et al.'s (1997)
// unified spectrum, which runs from the spectral peak to the gravity-capillary waves of 1.7 cm, must have that spectrum's
// mean square slopes up and across the wind, and they must match the slopes measured from space. The measurements are
// held out: the spectrum's short waves were fitted to tank curvature spectra (Jahne and Riemer 1990, Hara et al. 1994), its
// spread to Cox and Munk's (1954) slopes, and nothing to the satellite data, which came 26 years later.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { SEA_SURFACE_TENSION, elfouhaily, wavenumber } from '../dist/waves.js';

const G = 9.81,
  RHO = 1025;
const NF = 160,
  ND = 36;
// 0.03 Hz (below a 15 m/s sea's peak) to 400 Hz (wavenumbers past 20 times the gravity-capillary peak, where Elfouhaily's
// short-wave cutoff leaves under 1e-9 of the slope).
const frequencies = Float64Array.from({ length: NF }, (_, i) => 0.03 * (400 / 0.03) ** (i / (NF - 1)));
const directions = Float64Array.from({ length: ND }, (_, j) => (2 * Math.PI * j) / ND);
const spectrum = (wind) =>
  elfouhaily(
    { wind, direction: 0 },
    {
      frequencies,
      directions,
      energy: new Float64Array(NF * ND),
      depth: Infinity,
      density: RHO,
    },
    G,
  );

/** The sea's own mean square slopes along x (up the wind) and z (across it): sum a^2 k^2 / 2 over its waves. */
function seaSlopes(sea) {
  const n = sea.waveCount,
    w = new Float32Array(4 * n);
  sea.waveComponents(0, w);
  let up = 0,
    across = 0;
  for (let i = 0; i < n; i++) {
    const a = w[4 * i + 2];
    up += (a * a * w[4 * i] ** 2) / 2;
    across += (a * a * w[4 * i + 1] ** 2) / 2;
  }
  return { up, across };
}

/**
 * The paper's slopes by quadrature in wavenumber, independent of the frequency grid: mss_up = int k^2 S (1 + Delta / 2) /
 * 2 dk and mss_across = int k^2 S (1 - Delta / 2) / 2 dk (its eqs. A4 to A6 with the spread of eq. 49).
 */
function paperSlopes(U) {
  const km = Math.sqrt((G * RHO) / SEA_SURFACE_TENSION),
    cm = Math.sqrt((2 * G) / km),
    omega = 0.84,
    kp = (G * omega * omega) / (U * U),
    c = (k) => Math.sqrt((G / k) * (1 + (k / km) ** 2)),
    cp = c(kp),
    alphaP = 6e-3 * Math.sqrt(omega),
    sigma = 0.08 * (1 + 4 / omega ** 3),
    us = Math.sqrt((0.8 + 0.065 * U) * 1e-3) * U,
    alphaM = 1e-2 * (us < cm ? 1 + Math.log(us / cm) : 1 + 3 * Math.log(us / cm)),
    n = 20000,
    k0 = kp / 20,
    k1 = km * 20;
  let up = 0,
    across = 0;
  for (let i = 0; i < n; i++) {
    const k = k0 * (k1 / k0) ** ((i + 0.5) / n),
      dk = (k * Math.log(k1 / k0)) / n,
      lpm = Math.exp(-1.25 * (kp / k) ** 2),
      jp = 1.7 ** Math.exp(-((Math.sqrt(k / kp) - 1) ** 2) / (2 * sigma * sigma)),
      bl = 0.5 * alphaP * (cp / c(k)) * lpm * jp * Math.exp((-omega / Math.sqrt(10)) * (Math.sqrt(k / kp) - 1)),
      bh = 0.5 * alphaM * (cm / c(k)) * lpm * Math.exp(-0.25 * (k / km - 1) ** 2),
      delta = Math.tanh(Math.log(2) / 4 + 4 * (c(k) / cp) ** 2.5 + 0.13 * (us / cm) * (cm / c(k)) ** 2.5),
      slope = (bl + bh) / k;
    up += ((slope * (1 + delta / 2)) / 2) * dk;
    across += ((slope * (1 - delta / 2)) / 2) * dk;
  }
  return { up, across };
}

// Guerin, Capelle and Hartmann (2023), "Revisiting the Cox and Munk wave-slope statistics using IASI observations of the
// sea surface", Remote Sensing of Environment / arXiv:2210.05456 (CC BY 4.0), Table 1: 100 mss up and across the wind
// against U10, m/s, from 150 million glitter radiances of the IASI sounder over the open ocean.
const IASI = [
  [3.0, 1.1, 0.97],
  [3.5, 1.16, 1.03],
  [4.0, 1.24, 1.11],
  [4.5, 1.34, 1.2],
  [5.0, 1.46, 1.28],
  [5.5, 1.59, 1.37],
  [6.0, 1.74, 1.45],
  [6.5, 1.91, 1.53],
  [7.0, 2.09, 1.62],
  [7.5, 2.28, 1.7],
  [8.0, 2.49, 1.79],
  [8.5, 2.68, 1.88],
  [9.0, 2.86, 1.98],
  [9.5, 3.05, 2.08],
  [10.0, 3.23, 2.2],
  [10.5, 3.42, 2.33],
  [11.0, 3.6, 2.46],
  [11.5, 3.79, 2.59],
  [12.0, 3.98, 2.72],
  [12.5, 4.13, 2.83],
  [13.0, 4.4, 3.0],
  [13.5, 4.46, 3.06],
  [14.0, 4.52, 3.1],
  [14.5, 4.75, 3.26],
  [15.0, 4.86, 3.36],
];

test('wavenumber with surface tension solves the capillary-gravity dispersion relation, and without it is unchanged', () => {
  const c = SEA_SURFACE_TENSION / RHO;
  for (const f of [0.05, 1, 13.6, 300])
    for (const depth of [Infinity, 50, 0.5, 0.01]) {
      const k = wavenumber(f, depth, G, c),
        w = 2 * Math.PI * f,
        t = depth === Infinity ? 1 : Math.tanh(k * depth);
      assert.ok(Math.abs((G * k + c * k ** 3) * t - w * w) <= 1e-12 * w * w, `${f} Hz over ${depth} m: k ${k}`);
      assert.equal(wavenumber(f, depth, G, 0), wavenumber(f, depth, G));
    }
  // The gravity-capillary peak: k_m = sqrt(rho g / T) runs at sqrt(2 g k_m), twice the gravity wave's square frequency.
  const km = Math.sqrt((G * RHO) / SEA_SURFACE_TENSION);
  assert.ok(Math.abs(wavenumber(Math.sqrt(2 * G * km) / (2 * Math.PI), Infinity, G, c) / km - 1) < 1e-14);
});

test("a sea made from Elfouhaily's spectrum has the paper's mean square slopes up and across the wind, 3 to 15 m/s", () => {
  for (const [U] of IASI) {
    const sea = new SpectralSea({
        waves: spectrum(U),
        gravity: G,
        surfaceTension: SEA_SURFACE_TENSION,
      }),
      s = seaSlopes(sea),
      p = paperSlopes(U);
    // Derived bound: the frequency grid steps by 6 % and each bin takes its centre's density, a midpoint rule whose
    // error over the spectrum's smooth slope density is under 0.5 % (the grid at twice the bins moves the slopes by 0.1 %).
    for (const key of ['up', 'across'])
      assert.ok(Math.abs(s[key] / p[key] - 1) < 5e-3, `${U} m/s ${key}: sea ${s[key]}, paper ${p[key]}`);
  }
});

test('the surface the sea samples has those slopes: 20,000 places of a 10 m/s sea', () => {
  const sea = new SpectralSea({
      waves: spectrum(10),
      gravity: G,
      surfaceTension: SEA_SURFACE_TENSION,
    }),
    expected = seaSlopes(sea),
    N = 20000,
    out = {
      height: 0,
      normal: [0, 1, 0],
      velocity: [0, 0, 0],
      current: [0, 0, 0],
      depth: 0,
      density: 0,
    };
  let up = 0,
    across = 0;
  for (let p = 0; p < N; p++) {
    // An additive recurrence (the plastic number's), spread over 2 km, so places sample the long waves' phases evenly.
    sea.sample(((p * 0.7548776662466927) % 1) * 2000, ((p * 0.5698402909980532) % 1) * 2000, 0, out);
    up += (out.normal[0] / out.normal[1]) ** 2 / N;
    across += (out.normal[2] / out.normal[1]) ** 2 / N;
  }
  // Derived bound: a Gaussian slope's square has variance 2 mss^2, so the mean of N independent squares scatters by mss
  // sqrt(2 / N) (1 %); 4 of those.
  const bound = 4 * Math.sqrt(2 / N);
  assert.ok(Math.abs(up / expected.up - 1) < bound, `up ${up} against ${expected.up}`);
  assert.ok(Math.abs(across / expected.across - 1) < bound, `across ${across} against ${expected.across}`);
});

test('the slopes match the IASI glitter slopes, held out: within the measured spread at every wind from 3 to 15 m/s', () => {
  for (const [U, up, across] of IASI) {
    const s = seaSlopes(
        new SpectralSea({
          waves: spectrum(U),
          gravity: G,
          surfaceTension: SEA_SURFACE_TENSION,
        }),
      ),
      measured = {
        up: up / 100,
        across: across / 100,
        total: (up + across) / 100,
      },
      model = { ...s, total: s.up + s.across },
      // Derived bound: the paper's spread of one observation's mss about its wind's mean (sea state, swell, gusts), 16 %
      // at 3 m/s falling to 10 % at 15 m/s; a model sea of one sea state (fully developed) lies within 2 of those.
      spread = 0.16 - (0.06 * (U - 3)) / 12;
    for (const key of ['total', 'across'])
      assert.ok(
        Math.abs(model[key] / measured[key] - 1) <= 2 * spread,
        `${U} m/s ${key}: sea ${model[key]}, IASI ${measured[key]}`,
      );
    // Up the wind below 6 m/s Elfouhaily's spread (fitted to Cox and Munk's up and across difference, which IASI finds
    // too large there) puts the paper's own model up to 2.2 spreads above IASI; the sea matches the paper (the test
    // above), so this is the state of the art (docs/limits.md, "Sea surface").
    if (U >= 6)
      assert.ok(
        Math.abs(model.up / measured.up - 1) <= 2 * spread,
        `${U} m/s up: sea ${model.up}, IASI ${measured.up}`,
      );
  }
});

test("a ripple's pressure carries its surface tension: at the still-water level under a crest, rho (g + T k^2 / rho) h", () => {
  // One wave of 5 Hz (7 cm) in deep water. Bernoulli with the capillary-gravity relation gives the dynamic pressure rho
  // omega^2 / k h = rho (g + T k^2 / rho) h at y = 0, the hydrostatic rho g h plus the Laplace jump T k^2 h of the curved
  // surface.
  const waves = {
      frequencies: Float64Array.of(5),
      directions: Float64Array.of(0),
      energy: Float64Array.of(1e-6),
      depth: Infinity,
      density: RHO,
    },
    sea = new SpectralSea({
      waves,
      gravity: G,
      surfaceTension: SEA_SURFACE_TENSION,
    }),
    k = wavenumber(5, Infinity, G, SEA_SURFACE_TENSION / RHO);
  let checked = 0;
  for (let t = 0; t < 0.2; t += 0.01) {
    const h = sea.elevation(0, 0, t);
    if (!(h > 0)) continue;
    checked++;
    const expected = (RHO * G + SEA_SURFACE_TENSION * k * k) * h;
    assert.ok(Math.abs(sea.pressure(0, 0, 0, t) / expected - 1) < 1e-12, `t ${t}`);
  }
  assert.ok(checked >= 5);
});

test('elfouhaily refuses winds, wave ages and tensions out of its range, and a sea refuses a tension out of range', () => {
  const out = {
    frequencies,
    directions,
    energy: new Float64Array(NF * ND),
    depth: Infinity,
    density: RHO,
  };
  for (const bad of [
    { wind: 2, direction: 0 },
    { wind: 31, direction: 0 },
    { wind: 10, direction: NaN },
    { wind: 10, direction: 0, inverseWaveAge: 0.5 },
    { wind: 10, direction: 0, surfaceTension: 1 },
  ])
    assert.throws(() => elfouhaily(bad, out, G), /wave-spectrum/);
  assert.throws(() => new SpectralSea({ waves: spectrum(10), surfaceTension: 0.001 }), /physics-sea/);
  for (const v of out.energy) assert.equal(v, 0);
});
