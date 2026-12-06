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
