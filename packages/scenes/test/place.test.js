// dressPlace: one call re-dresses a place by data (era, season, weather, time, location) into one frozen environment; every
// unknown name or out-of-range number is refused, and nothing is guessed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BEAUFORT, beaufortOf, beaufortWind, dressPlace, eraLighting, seaStateCode } from '../dist/place.js';
import { WeatherMachine } from '@margoengine/weather';

const harbour = {
  id: 'made-up-quay',
  kind: 'harbour',
  location: { latitude: 47.3, longitude: -4.5 },
  fetch: 200000,
  depth: 9,
  eras: { 1910: { year: 1910, built: ['quay', 'gaslamps'] }, 2020: { year: 2020, built: ['quay', 'cranes'] } },
};

test('a made-up harbour at dusk in a Beaufort 8 storm: one state for wind, sea, light and ground', () => {
  const d = dressPlace(harbour, { era: '1910', season: 'autumn', weather: 8, time: 'dusk' });
  assert.equal(d.beaufort.name, 'gale');
  assert.ok(d.wind.speed >= 17.2 && d.wind.speed <= 20.7, `${d.wind.speed} m/s is outside force 8`);
  assert.equal(d.weather.wind, d.wind.speed, 'the weather machine and the sea read the one wind');
  assert.equal(d.sea.windSpeed, d.wind.speed);
  assert.equal(d.weatherPreset, 'storm');
  assert.equal(d.dayPart, 'twilight');
  assert.ok(d.sun.elevation < 0 && d.sun.elevation > -6, `dusk sun at ${d.sun.elevation}`);
  assert.equal(d.date.getUTCFullYear(), 1910, "the sun is the era's own date");
  assert.deepEqual(d.era.built, ['quay', 'gaslamps']);
  assert.equal(d.era.lighting.kind, 'incandescent');
  assert.ok(d.seaStateCode.code >= 5, `a gale over 200 km of fetch is rough or worse, got ${d.seaStateCode.name}`);
  assert.ok(d.ground.wetness > 0.5 && d.visibility < 2000);
  assert.ok(d.sea.waves.length > 0 && Object.isFrozen(d) && Object.isFrozen(d.wind));
  assert.equal(new WeatherMachine(d.weather).state.wind, d.wind.speed);
});

test('the same place dresses differently by era, season, time and weather, deterministically', () => {
  const a = dressPlace(harbour, { era: '2020', season: 'summer', weather: 2, time: 'noon' });
  const b = dressPlace(harbour, { era: '2020', season: 'summer', weather: 2, time: 'noon' });
  assert.deepEqual(a.sun, b.sun);
  assert.equal(a.dayPart, 'day');
  assert.equal(a.era.lighting.kind, 'led');
  const winter = dressPlace(harbour, { era: '2020', season: 'winter', weather: 2, time: 'noon' });
  assert.ok(winter.sun.elevation < a.sun.elevation, 'a winter noon sun is lower');
  const night = dressPlace(harbour, { era: '2020', season: 'summer', weather: { preset: 'snow', beaufort: 3 }, time: { hour: 0 } });
  assert.equal(night.dayPart, 'night');
  assert.ok(night.ground.snow >= 0.5 && night.weatherPreset === 'snow');
  const south = dressPlace(harbour, { era: '2020', season: 'summer', weather: 2, time: 'noon', location: { latitude: -40, longitude: 175 } });
  assert.ok(south.sun.elevation > 60, 'a southern summer noon is high: the season follows the hemisphere');
});

test('the WMO tables hold: Beaufort bands and sea state codes', () => {
  assert.equal(BEAUFORT.length, 13);
  for (let f = 0; f <= 12; f++) assert.equal(beaufortOf(beaufortWind(f).speed), f);
  assert.equal(beaufortOf(20.8), 9);
  assert.deepEqual(seaStateCode(0), { code: 0, name: 'calm (glassy)' });
  assert.equal(seaStateCode(3).code, 5);
  assert.equal(seaStateCode(15).code, 9);
  assert.equal(eraLighting(1850).kind, 'gas');
  assert.equal(eraLighting(1950).kind, 'low-pressure-sodium');
});

test('unknown eras, seasons, times, forces, presets and bad numbers are refused, never guessed', () => {
  const ok = { era: '1910', season: 'autumn', weather: 8, time: 'dusk' };
  const refuses = (change, pattern, place = harbour) => assert.throws(() => dressPlace(place, { ...ok, ...change }), pattern);
  refuses({ era: '1850' }, /no era "1850"; use one of 1910, 2020/);
  refuses({ era: 'toString' }, /no era/);
  refuses({ season: 'monsoon' }, /unknown season "monsoon"/);
  refuses({ time: 'teatime' }, /unknown time "teatime"/);
  refuses({ time: { hour: 25 } }, /time\.hour must be a finite number from 0 to 24/);
  refuses({ time: { date: 'yesterday' } }, /valid Date/);
  refuses({ weather: 13 }, /Beaufort force must be an integer 0 to 12/);
  refuses({ weather: 7.5 }, /integer/);
  refuses({ weather: 'tornado' }, /unknown weather preset|Beaufort|preset/);
  refuses({ weather: { preset: 'tornado' } }, /unknown weather preset "tornado"/);
  refuses({ weather: {} }, /needs a Beaufort force, a preset or both/);
  refuses({ location: { latitude: 95, longitude: 0 } }, /latitude must be a finite number from -90 to 90/);
  refuses({ windDirection: NaN }, /windDirection/);
  assert.throws(() => dressPlace({ ...harbour, kind: 'airfield' }, ok), /unknown place kind "airfield"/);
  assert.throws(() => dressPlace({ ...harbour, location: undefined }, ok), /has no location/);
  assert.throws(() => dressPlace({ ...harbour, eras: {} }, ok), /has no eras/);
  assert.throws(() => dressPlace({ ...harbour, fetch: 0 }, ok), /place\.fetch/);
  assert.throws(() => dressPlace({ ...harbour, eras: { 1910: { year: 1500, built: [] } } }, ok), /year/);
  assert.throws(() => dressPlace(harbour, { ...ok, time: 'dusk', location: { latitude: 78, longitude: 15 }, season: 'summer' }), /polar day or night/);
});

// The tables, pinned to the sources read on 2026-12-06 (place.ts header): Met Office knots and sea states, Wikipedia's m/s.
import { applyGround, snowShare } from '../dist/place.js';
import { BiomeSeasons } from '@margoengine/biomes/seasons';
import { WetGround } from '@margoengine/terrain/wet-ground';

test('the Beaufort table equals the Met Office knots, names and sea states, and its m/s bands agree with the knots', () => {
  const metOffice = [
    [0, 'calm', 0, 1, 0, 0], [1, 'light air', 1, 3, 1, 1], [2, 'light breeze', 4, 6, 2, 2], [3, 'gentle breeze', 7, 10, 3, 3],
    [4, 'moderate breeze', 11, 16, 3, 4], [5, 'fresh breeze', 17, 21, 4, 4], [6, 'strong breeze', 22, 27, 5, 5],
    [7, 'near gale', 28, 33, 5, 6], [8, 'gale', 34, 40, 6, 7], [9, 'strong gale', 41, 47, 7, 7], [10, 'storm', 48, 55, 8, 8],
    [11, 'violent storm', 56, 63, 8, 8], [12, 'hurricane', 64, Infinity, 9, 9],
  ];
  assert.deepEqual(BEAUFORT.map((r) => [r.force, r.name, r.knots[0], r.knots[1], r.seaState[0], r.seaState[1]]), metOffice);
  const wiki = [0.2, 1.5, 3.3, 5.4, 7.9, 10.7, 13.8, 17.1, 20.7, 24.4, 28.4, 32.6];
  assert.deepEqual(BEAUFORT.slice(0, 12).map((r) => r.max), wiki);
  for (const r of BEAUFORT.slice(1, 12)) {
    const knotsMid = ((r.knots[0] + r.knots[1]) / 2) * 0.514, mid = (r.min + r.max) / 2;
    assert.ok(Math.abs(mid - knotsMid) < 0.7, `force ${r.force}: band middle ${mid} m/s against ${knotsMid} from the knots`);
  }
});

test('the WMO sea state bands are pinned, a boundary falls in the lower class', () => {
  const rows = [[0, 0], [0.05, 1], [0.1, 1], [0.3, 2], [0.5, 2], [1, 3], [1.25, 3], [2, 4], [2.5, 4], [3, 5], [4, 5], [5, 6], [6, 6], [8, 7], [9, 7], [12, 8], [14, 8], [14.1, 9]];
  for (const [height, code] of rows) assert.equal(seaStateCode(height).code, code, `${height} m`);
  assert.throws(() => seaStateCode(-1), /significantHeight/);
});

test('era lamps: the year bands, the cited and the typical figures', () => {
  const at = (y) => eraLighting(y);
  assert.deepEqual([1700, 1829, 1830, 1879, 1880, 1929, 1930, 1964, 1965, 2009, 2010, 2100].map((y) => at(y).kind), [
    'oil', 'oil', 'gas', 'gas', 'incandescent', 'incandescent', 'low-pressure-sodium', 'low-pressure-sodium',
    'high-pressure-sodium', 'high-pressure-sodium', 'led', 'led',
  ]);
  assert.equal(at(1800).colourTemperature, 1900);
  assert.ok(at(1800).cited.includes('colourTemperature') && at(1800).typical.includes('years'));
  assert.ok(at(1860).typical.includes('colourTemperature'), 'the gas mantle has no cited colour temperature');
  assert.ok(at(1900).colourTemperature >= 2700 && at(1900).typical.length === 0);
  assert.throws(() => eraLighting(1500), /year must be 1700 to 2100/);
});

test('snow share follows Dai 2008: half at 1.2 C over land and 1.9 C over ocean, all snow well below, none well above', () => {
  assert.ok(Math.abs(snowShare(1.2, 'land') - 0.5) < 1e-12 && Math.abs(snowShare(1.9, 'ocean') - 0.5) < 1e-12);
  assert.ok(snowShare(-6) > 0.99 && snowShare(8) < 0.01);
  assert.ok(snowShare(1.2, 'ocean') > snowShare(1.2, 'land'), 'the sea turns to snow at a higher temperature');
  assert.throws(() => snowShare(NaN), /temperature/);
  assert.throws(() => snowShare(0, 'moon'), /unknown surface/);
});

test('dressing a place drives BiomeSeasons and WetGround, and a different dress drives them differently', () => {
  const world = { tile: () => undefined };
  const seasons = BiomeSeasons.attach(world, { dayOfYear: 1 });
  const wet = new WetGround({ addLighting() {} }, { record: () => undefined, origin: [0, 0], size: [10, 10] });
  let changes = 0;
  seasons.onChange(() => changes++);
  const storm = dressPlace(harbour, { era: '1910', season: 'autumn', weather: 8, time: 'dusk' });
  applyGround(storm, { seasons, wetGround: wet });
  assert.equal(seasons.dayOfYear, storm.ground.seasons.dayOfYear);
  assert.ok(seasons.dayOfYear > 255 && seasons.dayOfYear < 275, `autumn day ${seasons.dayOfYear}`);
  assert.ok(Math.abs(seasons.weather.rain - storm.ground.wetness) < 1e-3 && changes === 1);
  assert.equal(wet.look.darkening, storm.ground.wetLook.darkening);
  assert.ok(wet.look.dryTime > 1800);
  const stormLook = { ...wet.look };
  const dry = dressPlace(harbour, { era: '2020', season: 'summer', weather: 2, time: 'noon' });
  applyGround(dry, { seasons, wetGround: wet });
  assert.ok(seasons.dayOfYear !== storm.ground.seasons.dayOfYear && seasons.weather.rain < 0.1);
  assert.ok(wet.look.darkening < stormLook.darkening && wet.look.gloss < stormLook.gloss, 'drier weather wets the ground less');
  const winter = dressPlace(harbour, { era: '2020', season: 'winter', weather: { preset: 'snow', beaufort: 3 }, time: 'noon' });
  applyGround(winter, { seasons });
  assert.ok(seasons.weather.snowfall > 0.9, 'a snowing winter day: all precipitation lies as snow');
  seasons.dispose();
  assert.throws(() => applyGround(winter, { seasons }), /disposed/);
});

test('applyGround refuses no targets and targets that are not a BiomeSeasons or WetGround', () => {
  const d = dressPlace(harbour, { era: '1910', season: 'autumn', weather: 3, time: 'noon' });
  assert.throws(() => applyGround(d, {}), /needs \{ seasons \}/);
  assert.throws(() => applyGround(d), /needs \{ seasons \}/);
  assert.throws(() => applyGround(d, { seasons: {} }), /set method/);
  assert.throws(() => applyGround(d, { wetGround: {} }), /setLook method/);
});
