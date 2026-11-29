// The sea against measured waves (SEA-02, P10 point 2). A record of the sea at one place must behave as a real sea's
// record does: it is ergodic (Jefferys 1987, "Directional seas should be ergodic"), so its long-record variance is the
// spectrum's m0 whatever the seed, and a sea made from a buoy's measured spectrum gives that buoy's measured wave heights.
// The heights are held out: only the buoy's spectrum goes in, and nothing is fitted.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { bandWidth, jonswap, significantHeight } from '../dist/waves.js';

const G = 9.81;
const NF = 34,
  ND = 24;
const frequencies = Float64Array.from({ length: NF }, (_, i) => 0.04 * (1 / 0.04) ** (i / (NF - 1)));
const directions = Float64Array.from({ length: ND }, (_, j) => (2 * Math.PI * j) / ND);

test('a record at one place is ergodic: every wave runs at its own frequency and a 10 hour variance is m0 to its cross terms', () => {
  // Regression (KB-SEA-ERGODIC1): every direction of a frequency bin ran at the bin's frequency, so at one place the
  // waves of a bin added to one sinusoid of random size and a 3 hour record's variance was 0.78 to 1.12 m0 by seed.
  const spectrum = jonswap(
    { height: 4, period: 10, direction: 0 },
    { frequencies, directions, energy: new Float64Array(NF * ND), depth: Infinity, density: 1025 },
  );
  const m0 = (significantHeight(spectrum) / 4) ** 2,
    T = 10 * 3600,
    dt = 0.5,
    steps = T / dt;
  for (const seed of [1, 2, 3]) {
    const sea = new SpectralSea({ waves: spectrum, seed, gravity: G }),
      n = sea.waveCount,
      w = new Float32Array(4 * n);
    sea.waveComponents(0, w);
    const amp = [],
      omega = [];
    for (let i = 0; i < n; i++) {
      amp.push(w[4 * i + 2]);
      omega.push(Math.sqrt(G * Math.hypot(w[4 * i], w[4 * i + 1])));
    }
    const sorted = [...omega].sort((a, b) => a - b);
    for (let i = 1; i < n; i++)
      assert.ok(sorted[i] - sorted[i - 1] > 1e-6, `seed ${seed}: two waves share a frequency`);
    let s1 = 0,
      s2 = 0;
    for (let i = 0; i < steps; i++) {
      const h = sea.elevation(0, 0, i * dt);
      s1 += h;
      s2 += h * h;
    }
    const variance = s2 / steps - (s1 / steps) ** 2;
    // Derived bound: the record's mean square is sum a^2 / 2 (= m0) plus each pair's cross term a_m a_n cos(dw t + phi),
    // whose mean over T is at most min(1, 2 / (|dw| T)) of a_m a_n; the squared mean of the record is at most the same.
    let bound = 0,
      mean = 0;
    for (let a = 0; a < n; a++) {
      mean += amp[a] * Math.min(1, 2 / (omega[a] * T));
      for (let b = a + 1; b < n; b++) bound += amp[a] * amp[b] * Math.min(1, 2 / (Math.abs(omega[a] - omega[b]) * T));
    }
    bound += mean * mean;
    assert.ok(bound < 0.1 * m0, `seed ${seed}: the bound ${bound / m0} m0 says nothing`);
    assert.ok(Math.abs(variance - m0) <= bound, `seed ${seed}: variance ${variance / m0} m0, bound ${bound / m0}`);
  }
});

/** Zero-down-crossing wave heights of a record, each statistic over the record's own Hm0 = 4 sigma. */
function heights(h, dt) {
  const n = h.length;
  let mean = 0;
  for (const v of h) mean += v / n;
  let variance = 0;
  for (const v of h) variance += (v - mean) ** 2 / n;
  const H = [];
  let first = -1,
    last = -1,
    lo = 0,
    hi = 0;
  for (let i = 1; i < n; i++) {
    const a = h[i - 1] - mean,
      b = h[i] - mean;
    if (a > 0 && b <= 0) {
      const crossing = i - 1 + a / (a - b);
      if (last >= 0) H.push(hi - lo);
      else first = crossing;
      last = crossing;
      lo = Infinity;
      hi = -Infinity;
    }
    if (last >= 0) {
      lo = Math.min(lo, b);
      hi = Math.max(hi, b);
    }
  }
  const hm0 = 4 * Math.sqrt(variance),
    N = H.length,
    sorted = [...H].sort((x, y) => y - x),
    top = (q) => sorted.slice(0, Math.floor(N * q)).reduce((x, y) => x + y, 0) / Math.floor(N * q) / hm0;
  return {
    hrms: Math.sqrt(H.reduce((x, y) => x + y * y, 0) / N) / hm0,
    hmean: H.reduce((x, y) => x + y, 0) / N / hm0,
    h13: top(1 / 3),
    h110: top(1 / 10),
    tz: ((last - first) * dt) / N,
  };
}

/** The buoy's band densities on the wave solver's grid, spread cos^2s about each band's mean direction (Kuik et al. 1988). */
function onGrid(record) {
  const energy = new Float64Array(NF * ND);
  for (let b = 0; b < record.frequency.length; b++) {
    const lo = record.frequency[b] - record.bandwidth[b] / 2,
      hi = record.frequency[b] + record.bandwidth[b] / 2,
      m1 = Math.hypot(record.a1[b], record.b1[b]),
      s = m1 / (1 - m1),
      dir = Math.atan2(record.b1[b], record.a1[b]),
      weight = Array.from(directions, (t) => Math.abs(Math.cos((t - dir) / 2)) ** (2 * s)),
      total = (weight.reduce((x, y) => x + y, 0) * 2 * Math.PI) / ND;
    for (let i = 0; i < NF; i++) {
      const df = bandWidth(frequencies, i),
        overlap = Math.min(hi, frequencies[i] + df / 2) - Math.max(lo, frequencies[i] - df / 2);
      if (!(overlap > 0)) continue;
      for (let j = 0; j < ND; j++) energy[i * ND + j] += (record.energy[b] * overlap * weight[j]) / total / df;
    }
  }
  return { frequencies, directions, energy, depth: Infinity, density: 1025 };
}

test("a sea made from CDIP buoy 100's measured spectrum gives the buoy's measured wave heights in two storms (held out)", () => {
  // CDIP station 100, Torrey Pines Outer (Datawell Waverider, 1.28 Hz vertical displacement): two 3 hour storm records,
  // Hs 4.7 m (2021-01-26) and 3.2 m (2020-11-09), with the mean of the buoy's six half-hour spectra over each record.
  const { sampleRate, records } = JSON.parse(readFileSync(new URL('./fixtures/cdip-100-storms.json', import.meta.url)));
  const dt = 1 / sampleRate,
    seeds = 16;
  for (const record of records) {
    const measured = heights(
        record.elevationCm.map((v) => v / 100),
        dt,
      ),
      waves = onGrid(record),
      runs = [];
    for (let seed = 1; seed <= seeds; seed++) {
      const sea = new SpectralSea({ waves, seed, gravity: G }),
        h = new Float64Array(record.elevationCm.length);
      for (let i = 0; i < h.length; i++) h[i] = sea.elevation(0, 0, i * dt);
      runs.push(heights(h, dt));
    }
    for (const key of ['hrms', 'hmean', 'h13', 'h110', 'tz']) {
      const v = runs.map((r) => r[key]),
        mu = v.reduce((x, y) => x + y, 0) / seeds,
        sd = Math.sqrt(v.reduce((x, y) => x + (y - mu) ** 2, 0) / (seeds - 1));
      // Derived bound: a 3 hour record is one draw of its sea, so a statistic scatters by sd from record to record (the
      // model's 16 records measure sd); 3 sd for the measured record, with the model mean's own sd / 4 in quadrature.
      const bound = 3 * sd * Math.sqrt(1 + 1 / seeds);
      assert.ok(
        Math.abs(measured[key] - mu) <= bound,
        `${record.start} ${key}: measured ${measured[key]}, sea ${mu} +- ${bound}`,
      );
    }
  }
});
