// Water draws a choppy sea's surface particles (WaterOptions.choppiness, KB-WATER-SEACHOP1): before, Water summed the
// sea's linear heights alone, so a SpectralSea made with choppiness 1 rode Gerstner crests while the camera saw round,
// symmetric Airy swell (the fz007 storm sea read glassy). Water's CPU query must now answer for the particle over
// (x, z), as the sea's own query does, and its crests must stand sharper than its troughs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Water } from '../dist/index.js';
import { SpectralSea } from '../../physics/dist/sea.js';
import { jonswap } from '../../physics/dist/waves.js';

// A JONSWAP storm sea (Hasselmann et al. 1973) of 6.7 m and 10 s, long-crested enough that every wave sits far above
// Water's grid filter (cell 0.5 m: waves under about 4.5 m fade), so the only difference left is the choppiness.
function stormSea(choppiness) {
  const spectrum = {
    frequencies: Float64Array.from({ length: 16 }, (_, i) => 0.06 + 0.01 * i),
    directions: Float64Array.from({ length: 8 }, (_, j) => (2 * Math.PI * j) / 8),
    energy: new Float64Array(16 * 8),
    depth: Infinity,
    density: 1000,
  };
  jonswap({ height: 6.7, period: 10, direction: 0.3, spread: 'donelan' }, spectrum);
  return new SpectralSea({ waves: spectrum, seed: 7, choppiness });
}

test('Water answers for the choppy sea particle the sea itself answers for', () => {
  const sea = stormSea(1),
    water = new Water({ sea, size: [200, 200], segments: 400 });
  assert.equal(water.choppiness, 1, 'the sea’s own choppiness is drawn by default');
  let worst = 0;
  for (const [x, z, t] of [
    [0, 0, 3],
    [17, -9, 11.5],
    [-41, 23, 40],
    [63, 5, 7.25],
    [-12, -70, 22],
  ]) {
    const ours = water.sample(x, z, t).height,
      theirs = sea.sample(x, z, t).height;
    worst = Math.max(worst, Math.abs(ours - theirs));
  }
  // Water rounds the waves to binary32 rows (2^-24 of each phase near 1e3 rad, times amplitudes summing to about 7 m).
  assert.ok(worst < 2e-3, `Water and the sea disagree by ${worst} m on a choppy sea`);
});

test('choppiness 0 draws heights alone; 1 lowers the mean level by sum k A^2 / 2, as a Gerstner sea does', () => {
  const sea = stormSea(1),
    linear = new Water({ sea, size: [200, 200], segments: 400, choppiness: 0 }),
    choppy = new Water({ sea, size: [200, 200], segments: 400 }),
    flat = stormSea(0);
  // With choppiness 0 Water is the linear sea, point for point.
  for (const [x, z, t] of [
    [3, 4, 5],
    [-80, 31, 17],
  ])
    assert.ok(Math.abs(linear.sample(x, z, t).height - flat.sample(x, z, t).height) < 2e-3);
  // A deep-water Gerstner surface's Eulerian mean sits lambda sum k A^2 / 2 under the still level (the particles
  // crowd under the crests, so a fixed point spends longer in the broad troughs; Fournier and Reeves 1986).
  const rows = new Float32Array(896 * 4),
    n = sea.waveComponents(0, rows);
  let expected = 0;
  for (let i = 0; i < n; i++) expected -= (Math.hypot(rows[i * 4], rows[i * 4 + 1]) * rows[i * 4 + 2] ** 2) / 2;
  const mean = (w) => {
    let sum = 0,
      count = 0;
    for (let line = 0; line < 40; line++)
      for (let x = -1000; x <= 1000; x += 2, count++) sum += w.sample(x, line * 97 - 2000, 30 + line * 3.7).height;
    return sum / count;
  };
  const a = mean(linear),
    b = mean(choppy);
  assert.ok(Math.abs(a) < 0.03, `the linear sea's mean ${a} m is not the still level`);
  assert.ok(Math.abs(b - expected) < 0.03, `the choppy mean ${b} m is not ${expected} m`);
  assert.throws(() => new Water({ sea, choppiness: 1.5 }), { name: 'MargoError', code: 'unsupported' });
});
