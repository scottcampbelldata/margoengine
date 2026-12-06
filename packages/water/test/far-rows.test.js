// The far sea has no rows of crests (KB-WATER-FARROWS1). Water with no `waves` and no `sea` used to draw the eight
// trains of `seaState`: a sum of a few fixed wavelengths repeats along the sea, so from a few tens of metres out to the
// horizon the crests stood in evenly spaced parallel rows (the dune coast's four hand-set trains even more so). It now
// draws its own wind sea, `windSea`: 896 waves of the same JONSWAP spectrum, each with its own frequency.
//
// The measure is on the drawn surface itself (`Water.sample`, the heights the GPU draws): 64 lines 16 m apart along
// +x, the direction the camera of the entry looks (3.6 m up, 5 degrees down: its columns are these lines), sampled every
// metre from 200 m to 2,200 m out at t = 40 s; each line less its mean, its normalised autocorrelation at every lag from
// 100 m to 1,000 m, averaged over the lines; the score is the strongest lag. A repeating sum of trains comes back to
// itself at long lags and scores high; a continuous sea decorrelates.
//
// The bound comes from the spectral sea path itself: the same measure of `SpectralSea` of `@margoengine/physics/sea`
// (34 x 24 waves of the JONSWAP spectrum of the same sea, Water's `sea`) at four seeds gives a mean m and a sample
// spread s; the default must score under m + 3 s, and the trains it replaced must score above it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Water } from '../dist/index.js';
import { seaState, windSea } from '../dist/sea-state.js';
import { SpectralSea } from '../../physics/dist/sea.js';
import { jonswap } from '../../physics/dist/waves.js';

const WIND = 12;
function rowScore(water) {
  const lines = 64,
    n = 2000,
    lags = [100, 1000],
    sum = new Float64Array(lags[1] + 1);
  for (let l = 0; l < lines; l++) {
    const h = new Float64Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) mean += (h[i] = water.sample(200 + i, 16 * l, 40).height) / n;
    let energy = 0;
    for (let i = 0; i < n; i++) energy += (h[i] -= mean) ** 2;
    for (let lag = lags[0]; lag <= lags[1]; lag++) {
      let c = 0;
      for (let i = 0; i + lag < n; i++) c += h[i] * h[i + lag];
      sum[lag] += c / energy / lines;
    }
  }
  let best = -1;
  for (let lag = lags[0]; lag <= lags[1]; lag++) best = Math.max(best, sum[lag]);
  return best;
}
const base = { size: [1200, 1200], segments: 512, horizon: true };

test('the default far sea scores under the spectral sea path bound, and the trains it replaced above it', () => {
  const sea = seaState(WIND),
    spectral = [1, 2, 3, 4].map((seed) => {
      const nf = 34,
        nd = 24,
        spectrum = {
          frequencies: Float64Array.from({ length: nf }, (_, i) => 0.04 * 25 ** (i / (nf - 1))),
          directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
          energy: new Float64Array(nf * nd),
          depth: 1000,
          density: 1025,
        };
      jonswap({ height: sea.significantHeight, period: sea.peakPeriod, direction: Math.atan2(0.3, 1) }, spectrum);
      return rowScore(new Water({ ...base, wind: WIND, sea: new SpectralSea({ waves: spectrum, seed }) }));
    }),
    m = spectral.reduce((a, b) => a + b, 0) / spectral.length,
    s = Math.sqrt(spectral.reduce((a, b) => a + (b - m) ** 2, 0) / (spectral.length - 1)),
    bound = m + 3 * s;
  // The dune coast's defaults (surf 1.2 m, a north wind of 11 m/s): its four hand-set trains.
  const dune = [
    { direction: [-0.97, 0.24], amplitude: 0.45, wavelength: 72, steepness: 0.45, phase: 0.4 },
    { direction: [-0.88, -0.47], amplitude: 0.24, wavelength: 41, steepness: 0.45, phase: 2.2 },
    { direction: [0, 1], amplitude: 0.275, wavelength: 11, steepness: 0.3, phase: 4.1 },
    { direction: [-0.2, 1], amplitude: 0.11, wavelength: 5, steepness: 0.35, phase: 1.3 },
  ];
  const drawn = rowScore(new Water({ ...base, wind: WIND })),
    trains = rowScore(new Water({ ...base, waves: sea.waves })),
    hand = rowScore(new Water({ ...base, waves: dune })),
    seeds = [2, 3].map((seed) => rowScore(new Water({ ...base, sea: windSea(WIND, { seed }) })));
  console.log(JSON.stringify({ drawn, seeds, trains, hand, spectral, bound }));
  assert.ok(
    drawn < bound && seeds.every((x) => x < bound),
    `the default far sea repeats: ${drawn}, ${seeds} >= ${bound}`,
  );
  assert.ok(trains > bound && hand > bound, `the measure no longer sees the trains' rows: ${trains}, ${hand}`);
});

test('windSea holds the Hs of seaState in 896 waves of distinct wavenumbers, seeded, and refuses bad input', () => {
  for (const u of [3, 8, 12, 25]) {
    const sea = windSea(u),
      out = new Float32Array(4 * 896),
      n = sea.waveComponents(0, out);
    assert.equal(n, 896);
    let variance = 0,
      slope = 0;
    const keys = new Set();
    for (let i = 0; i < n; i++) {
      const a = out[4 * i + 2],
        k = Math.hypot(out[4 * i], out[4 * i + 1]);
      variance += (a * a) / 2;
      slope += (a * k) ** 2 / 2;
      keys.add(`${out[4 * i]},${out[4 * i + 1]}`);
    }
    // f32 amplitudes: the variance to 1e-6 of itself.
    assert.ok(
      Math.abs(4 * Math.sqrt(variance) - seaState(u).significantHeight) < 1e-5 * seaState(u).significantHeight + 1e-7,
    );
    assert.ok(Math.abs(slope - sea.meanSquareSlope) < 1e-5 * sea.meanSquareSlope);
    assert.equal(keys.size, 896, 'two waves share a wavenumber');
  }
  const a = new Float32Array(4 * 896),
    b = new Float32Array(4 * 896),
    c = new Float32Array(4 * 896);
  windSea(10).waveComponents(12.5, a);
  windSea(10).waveComponents(12.5, b);
  windSea(10, { seed: 2 }).waveComponents(12.5, c);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(windSea(0).count, 0);
  const refused = { name: 'MargoError', code: 'unsupported', message: /errors#ocean/ };
  assert.throws(() => windSea(10, { seed: 1.5 }), refused);
  assert.throws(() => windSea(-1), refused);
  assert.throws(() => windSea(10).waveComponents(0, new Float32Array(8)), refused);
  assert.throws(() => windSea(10).waveComponents(Infinity, a), refused);
});

test('Water with no waves draws its own wind sea: its sample is the sea, setWaveHeight and setWind follow it', () => {
  const water = new Water({ ...base, wind: 10 }),
    sea = windSea(10),
    out = new Float32Array(4 * 896),
    n = sea.waveComponents(7, out),
    x = 31.5,
    z = -12.25;
  let h = 0;
  for (let i = 0; i < n; i++) {
    const k = Math.hypot(out[4 * i], out[4 * i + 1]),
      t = Math.max(0, Math.min(1, ((2 * Math.PI) / (k * 1.114) / Math.hypot(1200 / 512, 1200 / 512) - 2) * 0.5));
    h += out[4 * i + 2] * t * t * (3 - 2 * t) * Math.cos(out[4 * i] * x + out[4 * i + 1] * z + out[4 * i + 3]);
  }
  assert.ok(Math.abs(water.sample(x, z, 7).height - h) < 1e-4, `${water.sample(x, z, 7).height} vs ${h}`);
  const before = water.sample(x, z, 7).height;
  // setWaveHeight sets the largest train's amplitude; Water's own sea scales with the trains.
  water.setWaveHeight(Math.max(...seaState(10).waves.map((w) => w.amplitude)) / 2);
  assert.ok(Math.abs(water.sample(x, z, 7).height - before / 2) < 1e-4);
  water.setWind(10);
  assert.ok(Math.abs(water.sample(x, z, 7).height - before) < 1e-4);
  // A sea passed with waves: the trains drive only the coast; the open sea is the sea's.
  const both = new Water({ ...base, sea, waves: seaState(10).waves });
  assert.ok(Math.abs(both.sample(x, z, 7).height - h) < 1e-4);
});
