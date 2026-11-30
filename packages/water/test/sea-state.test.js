import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Water } from '../dist/index.js';
import { foamCoverage, seaState, seaWavelengths, streakCoverage, whitecapCoverage } from '../dist/sea-state.js';
const refused = { name: 'MargoError', code: 'unsupported', message: /errors#ocean/ };

// Plan bounds (private elements-real-plan.md, section 2, Water): Hs = 0.0016 sqrt(g F / U^2) U^2 / g, never above the
// fully developed 0.22 U^2 / g; the sea's height is Hs; no fold at any wind from 0 to 40.
const G = 9.81;

// Height of the Gerstner sea at random parametric points: sum of a cos(k d.x - w t + phase), variance sum a^2 / 2.
function heightVariance(waves, samples = 200000) {
  let seed = 12345;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  let sum = 0, sum2 = 0;
  for (let n = 0; n < samples; n++) {
    const x = random() * 60000, z = random() * 60000;
    let y = 0;
    for (const w of waves) {
      const k = (2 * Math.PI) / w.wavelength, l = Math.hypot(...w.direction);
      y += w.amplitude * Math.cos(k * ((w.direction[0] * x + w.direction[1] * z) / l) + w.phase);
    }
    sum += y;
    sum2 += y * y;
  }
  return sum2 / samples - (sum / samples) ** 2;
}

test('the sea for U 10 and F 100 km is Hs 1.6 m, peak 6 s, 57 m', () => {
  const sea = seaState(10);
  assert.ok(Math.abs(sea.significantHeight - 1.615) < 0.01, `Hs ${sea.significantHeight}`);
  assert.ok(Math.abs(sea.peakPeriod - 6.05) / 6.05 < 0.05, `Tp ${sea.peakPeriod}`);
  assert.ok(Math.abs(sea.peakWavelength - 57) / 57 < 0.15, `L ${sea.peakWavelength}`);
  assert.equal(sea.fullyDeveloped, false);
});

test('4 x the standard deviation of the generated sea is Hs within 10% at U 3, 8, 15 and 25', () => {
  for (const u of [3, 8, 15, 25]) {
    const sea = seaState(u),
      measured = 4 * Math.sqrt(heightVariance(sea.waves));
    assert.ok(Math.abs(measured - sea.significantHeight) / sea.significantHeight < 0.1, `U ${u}: ${measured} against ${sea.significantHeight}`);
    assert.ok(sea.significantHeight <= (0.22 * u * u) / G + 1e-9);
  }
});

test('the sea never grows past the fully developed 0.22 U^2 / g, however long the fetch', () => {
  for (const u of [3, 10, 25, 40]) {
    const sea = seaState(u, { fetch: 1e7 });
    assert.ok(Math.abs(sea.significantHeight - (0.22 * u * u) / G) < 1e-9);
    assert.equal(sea.fullyDeveloped, true);
    assert.ok(sea.peakPeriod <= (2 * Math.PI * u) / (0.877 * G) * 1.2);
  }
  assert.ok(seaState(10, { fetch: 5000 }).significantHeight < seaState(10, { fetch: 50000 }).significantHeight);
});

test('the real wind of NDBC station 46042 (17.2 m/s, 100 km authored fetch) gives a sea inside the fully developed bound', () => {
  const line = readFileSync(new URL('./data/46042-20230101.txt', import.meta.url), 'utf8').split('\n').find((l) => /^\d{4} /.test(l));
  const speed = Number(line.trim().split(/\s+/)[6]);
  assert.equal(speed, 17.2);
  const sea = seaState(speed);
  assert.ok(sea.significantHeight > 2.5 && sea.significantHeight < (0.22 * speed * speed) / G);
});

test('no wind from 0 to 40 m/s folds the surface, at construction or through setWind', () => {
  const water = new Water({ wind: 0 });
  for (let u = 0; u <= 40; u += 2.5) {
    assert.doesNotThrow(() => new Water({ wind: { speed: u, fetch: 1e7 } }), `U ${u}`);
    assert.doesNotThrow(() => water.setWind({ speed: u, fetch: 1e7 }), `setWind ${u}`);
  }
  assert.throws(() => new Water({ wind: 101 }), refused);
  assert.throws(() => new Water({ waves: [{ direction: [1, 0], amplitude: 0.1, wavelength: 5 }] }).setWind(5), refused);
  assert.doesNotThrow(() => new Water().setWind(5));
});

test('only amplitudes, directions and steepness change with the wind: the wavelengths are fixed', () => {
  const calm = seaState(2), gale = seaState(25, { direction: [0, 1] });
  assert.deepEqual(calm.waves.map((w) => w.wavelength), gale.waves.map((w) => w.wavelength));
  assert.deepEqual(calm.waves.map((w) => w.wavelength).slice().reverse(), seaWavelengths(8));
  const water = new Water({ wind: 2 }), before = [...water.values.slice(32, 96)];
  water.setWind({ speed: 25, direction: [0, 1] });
  const after = [...water.values.slice(32, 96)];
  for (let i = 0; i < 8; i++) {
    assert.equal(after[i * 8 + 3], before[i * 8 + 3], 'wavenumber');
    assert.equal(after[i * 8 + 5], before[i * 8 + 5], 'frequency');
    assert.equal(after[i * 8 + 6], before[i * 8 + 6], 'phase');
  }
  assert.notDeepEqual(after, before);
  assert.ok(Math.abs(water.values[34] - gale.waves[0].amplitude) < 1e-6, 'the longest train carries the gale');
});

test('wind 0 is a flat sea and the trains of a gale are bigger than a breeze', () => {
  assert.ok(seaState(0).waves.every((w) => w.amplitude === 0));
  assert.equal(seaState(0).significantHeight, 0);
  const max = (u) => Math.max(...seaState(u).waves.map((w) => w.amplitude));
  assert.ok(max(20) > max(10) && max(10) > max(4));
});

test('wind-only whitecap coverage follows the published overlapping fits and holds at their upper limit', () => {
  assert.equal(whitecapCoverage(8), 3.18e-5 * (8 - 3.7) ** 3);
  assert.equal(whitecapCoverage(15), 4.82e-6 * (15 + 1.98) ** 3);
  for (const speed of [0, 2.9, 3.7]) assert.equal(whitecapCoverage(speed), 0);
  assert.equal(whitecapCoverage(25), whitecapCoverage(23.09));
  assert.equal(whitecapCoverage(100), whitecapCoverage(23.09));
  assert.equal(seaState(10).whitecapCoverage, whitecapCoverage(10));
  const ratio = Math.cbrt(3.18e-3 / 4.82e-4);
  const crossing = (ratio * 3.7 + 1.98) / (ratio - 1);
  const delta = 1e-5;
  // The two cubics meet at the derived crossing. Over this interval the slope of each is below its upper endpoint.
  const slope = 3 * 3.18e-5 * (crossing + delta - 3.7) ** 2;
  assert.ok(whitecapCoverage(crossing + delta) - whitecapCoverage(crossing - delta) <= 2 * delta * slope);
});

test('the wind-only render target improves held-out optical whitecap coverage on HiWinGS', (context) => {
  const csv = readFileSync(
    new URL('../../physics/tests/fixtures/sea13-hiwings-hourly.csv', import.meta.url),
    'utf8',
  );
  const rows = csv.trim().split(/\r?\n/).slice(1).map((line) => {
    const [day, wind, , , , coverage] = line.split(',').map(Number);
    return { day: Math.floor(day), wind, coverage };
  });
  const rms = (hours, predict) =>
    Math.sqrt(hours.reduce((sum, row) => sum + (predict(row.wind) - row.coverage) ** 2, 0) / hours.length);
  const newModel = (speed) => 100 * whitecapCoverage(speed);
  const oldModel = (speed) => 3.84e-4 * speed ** 3.41;
  const valid = rows.filter(({ wind }) => wind >= 3.7 && wind <= 23.09);
  const common = valid.filter(({ wind }) => wind >= 5.61 && wind <= 15.82);
  assert.equal(valid.length, 100);
  assert.equal(common.length, 73);
  for (const day of new Set(valid.map((row) => row.day))) {
    const withoutDay = valid.filter((row) => row.day !== day);
    assert.ok(rms(withoutDay, newModel) <= rms(withoutDay, oldModel));
  }
  const modelRmse = rms(common, newModel);
  const brumerRmse = rms(common, (wind) => 0.0231 * (wind - 4.2) ** 2.03);
  const pacificRmse = rms(common, (wind) => 0.00281 * (wind - 3.87) ** 2.76);
  assert.ok(modelRmse <= Math.min(brumerRmse, pacificRmse));
  context.diagnostic(JSON.stringify({
    inRange: rms(valid, newModel), previous: rms(valid, oldModel), modelRmse, brumerRmse, pacificRmse,
  }));
});

test('bad inputs are refused', () => {
  assert.throws(() => seaState(-1), refused);
  assert.throws(() => seaState(5, { fetch: 0 }), refused);
  assert.throws(() => seaState(5, { trains: 9 }), refused);
  assert.throws(() => seaState(5, { direction: [0, 0] }), refused);
  assert.throws(() => seaState(Number.NaN), refused);
});

test('setWind with a fetch or direction left out or undefined keeps the held ones, and builds the sea from them', () => {
  const held = { fetch: 5000, direction: [0, 1] },
    read = (water) => [...water.values.slice(32, 96)];
  const expected = read(new Water({ wind: { speed: 12, ...held } }));
  for (const next of [{ speed: 12 }, { speed: 12, fetch: undefined }, { speed: 12, direction: undefined }, { speed: 12, fetch: undefined, direction: undefined }]) {
    const water = new Water({ wind: { speed: 4, ...held } });
    water.setWind(next);
    assert.deepEqual(read(water), expected, JSON.stringify(next));
    assert.equal(water.windSea.fetch, 5000);
    assert.deepEqual(water.windSea.direction, [0, 1]);
  }
});

// KB-WATER-STORMFOAM1: a Beaufort 10 to 11 sea drew a few foam patches, the whitecaps' 7.6% at most. The white of a storm
// sea is the wind-blown streaks past the whitecaps' saturation (Holthuijsen, Powell and Pietrzak 2012).
test('the white cover follows Holthuijsen et al. 2012 and the streaks take what the whitecaps cannot', () => {
  const hpp = (u) => 0.98 * Math.tanh(0.00255 * Math.exp(0.166 * u));
  for (const u of [0, 10, 20, 24, 28, 30, 36, 40, 50, 80]) assert.equal(foamCoverage(u), hpp(u));
  // The values the fit gives, read off its curve: about 13% at 24 m/s, 35% at 30, 94% at 40, a whiteout by 50.
  assert.ok(Math.abs(foamCoverage(24) - 0.133) < 0.002 && Math.abs(foamCoverage(30) - 0.348) < 0.002);
  assert.ok(foamCoverage(40) > 0.93 && foamCoverage(50) > 0.979);
  const most = whitecapCoverage(23.09);
  for (const u of [0, 10, 15, 20, 20.5]) assert.equal(streakCoverage(u), 0, `no streaks at ${u} m/s`);
  // Streaks start where the white cover passes the whitecaps' most, about 20.6 m/s (Beaufort 9's dense streaks).
  const onset = Math.log(Math.atanh(most / 0.98) / 0.00255) / 0.166;
  assert.ok(onset > 20.5 && onset < 20.8, `onset ${onset}`);
  assert.ok(streakCoverage(onset + 0.1) > 0);
  for (const u of [24, 28, 30, 40, 50]) assert.ok(Math.abs(streakCoverage(u) - (hpp(u) - most)) < 1e-15);
  // Force 10 (24.5 to 28.4 m/s) and 11 (28.5 to 32.6) are streaked: their streaks cover more than the whitecaps do.
  assert.ok(streakCoverage(26) > most && streakCoverage(30) > 3 * most);
  let last = 0;
  for (let u = 0; u <= 100; u += 0.5) {
    assert.ok(streakCoverage(u) >= last, 'never falls as the wind rises');
    last = streakCoverage(u);
  }
  assert.ok(last < 0.98 - most + 1e-12, 'never more than the white cover less the whitecaps');
  assert.equal(seaState(30).streakCoverage, streakCoverage(30));
  assert.equal(seaState(0).streakCoverage, 0);
  assert.throws(() => foamCoverage(-1));
});

test('Water draws the wind streaks by default, by hand with streaks, and none without a wind', () => {
  const values = (w) => [w.values[STREAK_AT], w.values[STREAK_AT + 1]];
  // The frame uniform's streak row follows the far field: 144 + 8 + 64.
  const STREAK_AT = 216;
  const water = new Water({ wind: 30 });
  assert.deepEqual(values(water), [Math.fround(streakCoverage(30)), 30]);
  water.setWind(36);
  assert.deepEqual(values(water), [Math.fround(streakCoverage(36)), 36], 'they follow the wind');
  water.setStreaks(0.5);
  water.setWind(40);
  assert.deepEqual(values(water), [0.5, 40], 'a hand cover stays');
  water.setStreaks(null);
  assert.equal(values(water)[0], Math.fround(streakCoverage(40)), 'null hands them back to the wind');
  assert.throws(() => water.setStreaks(1.5));
  assert.equal(values(new Water({ wind: 30, streaks: 0 }))[0], 0);
  assert.equal(values(new Water({ waves: [{ direction: [1, 0], amplitude: 1, wavelength: 40 }] }))[0], 0, 'no wind, no streaks');
});
