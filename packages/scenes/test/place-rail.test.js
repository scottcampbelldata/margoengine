// Rail places: station, rail line (cutting, embankment, viaduct approach) and town, re-dressed by era, season, weather
// and time like the sea places; the wind where the train runs follows the roughness and the track's height; one wind
// and one ground in every place; a run on a rail route changes places smoothly.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROUGHNESS, dressPlace, roughnessOf, applyGround, eraLighting } from '../dist/place.js';
import { PlaceLibrary, parsePlaceData, placeRun } from '../dist/place-route.js';
import { railTrack } from '@margoengine/physics/rail';
import { railRoute, readSchedule } from '@margoengine/physics/schedule';
import { certified } from './certified.js';

const eras = { 1903: { year: 1903, built: ['gaslamps'] }, 1985: { year: 1985, built: ['sodium'] } };
const at = { latitude: 51.5, longitude: -0.1 };
const mk = (id, kind, extra = {}) => ({ id, kind, location: at, eras, ...extra });
const dress = { era: '1903', season: 'winter', weather: 7, time: { hour: 8, dayOfYear: 20 } };
const speed = (p, d = dress) => dressPlace(p, d).land.wind.speed;

test('a land place has no sea; its wind at 10 m over open flat ground is the Beaufort wind itself', () => {
  const d = dressPlace(mk('flat', 'rail-line'), { ...dress, windHeight: 10 });
  assert.equal(d.sea, null); assert.equal(d.seaStateCode, null); assert.equal(d.depth, null);
  assert.equal(d.kind, 'rail-line');
  near(d.land.wind.speed, d.wind.speed, 1e-9);
  assert.equal(d.land.roughness, 0.03);
});
function near(a, b, tol) { assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`); }

test('the log law: rougher ground slows the wind near the track, a higher track speeds it, a cutting shelters it', () => {
  const base = dressPlace(mk('x', 'rail-line'), dress);
  const town = speed(mk('t', 'town')), station = speed(mk('s', 'station')), line = speed(mk('l', 'rail-line'));
  assert.ok(town < station && station < line, `town ${town} < station ${station} < line ${line}`);
  assert.ok(line < base.wind.speed * 1.0001 + 1e-9 && line < base.wind.speed, 'at 4 m the line wind is under the 10 m wind');
  const viaduct = speed(mk('v', 'rail-line', { trackHeight: 25 })), embankment = speed(mk('e', 'rail-line', { trackHeight: 6 })), cutting = speed(mk('c', 'rail-line', { trackHeight: -3 }));
  assert.ok(cutting < line && line < embankment && embankment < viaduct, `${cutting} < ${line} < ${embankment} < ${viaduct}`);
  // Hand check: over z0 0.03 the 4 m wind is u10 ln(4/0.03)/ln(10/0.03) at one profile (the blending-height ratio cancels).
  near(line, base.wind.speed * (Math.log(100 / 0.03) / Math.log(10 / 0.03)) * (Math.log(4 / 0.03) / Math.log(100 / 0.03)), 1e-9);
  // A very deep cutting reads the 1 m floor, not a log of a negative height, and is never dead calm.
  const deep = speed(mk('d', 'rail-line', { trackHeight: -30 }));
  assert.ok(deep > 0 && deep <= cutting);
});

test('one wind and one ground across every place; era, season, weather and time re-dress each', () => {
  const kinds = ['station', 'rail-line', 'town'];
  const all = kinds.map((k) => dressPlace(mk(k, k), dress));
  assert.ok(all.every((d) => d.wind.speed === all[0].wind.speed && d.weather.wind === all[0].weather.wind), 'one wind');
  assert.ok(all.every((d) => d.ground.wetness === all[0].ground.wetness && d.ground.snow === all[0].ground.snow), 'one ground');
  const old = dressPlace(mk('s', 'station'), dress), later = dressPlace(mk('s', 'station'), { ...dress, era: '1985' });
  assert.equal(old.era.lighting.kind, eraLighting(1903).kind); assert.notEqual(old.era.lighting.kind, later.era.lighting.kind);
  const storm = dressPlace(mk('s', 'station'), { ...dress, season: 'autumn', weather: 'storm', time: 'midnight' });
  assert.equal(storm.dayPart, 'night'); assert.ok(storm.ground.wetness > old.ground.wetness - 1e-9);
  assert.ok(dressPlace(mk('s', 'station'), { ...dress, weather: 9 }).land.wind.speed > old.land.wind.speed);
  // The ground targets take a rail place like any other.
  const seen = [];
  applyGround(old, { seasons: { set: (o) => seen.push(o) }, wetGround: { setLook: (o) => seen.push(o) } });
  assert.equal(seen.length, 2);
});

test('rail places refuse what is not theirs, fail closed', () => {
  assert.throws(() => dressPlace(mk('a', 'town', { fetch: 1000 }), dress), /no fetch or depth/);
  assert.throws(() => dressPlace(mk('a', 'harbour', { trackHeight: 3 }), dress), /for land kinds/);
  assert.throws(() => dressPlace(mk('a', 'town', { surface: 'moon' }), dress), /unknown surface/);
  assert.throws(() => dressPlace(mk('a', 'town', { surface: 50 }), dress), /place.surface/);
  assert.throws(() => dressPlace(mk('a', 'rail-line', { trackHeight: 500 }), dress), /trackHeight/);
  assert.throws(() => dressPlace(mk('a', 'rail-line'), { ...dress, windHeight: 90 }), /windHeight/);
  assert.throws(() => roughnessOf({ kind: 'harbour' }), /no roughness/);
  assert.deepEqual(Object.values(ROUGHNESS), [0.0002, 0.005, 0.03, 0.1, 0.25, 0.5, 1, 2]);
});

const file = (id, kind, extra = {}) => certified({ id, kind, location: at, eras, ...extra });
test('margo-place files for land kinds', () => {
  const p = parsePlaceData(file('cut', 'rail-line', { trackHeight: -8, surface: 'low-crops' }));
  assert.equal(p.trackHeight, -8); assert.equal(p.surface, 'low-crops');
  assert.throws(() => parsePlaceData(file('x', 'town', { depth: 4 })), /no depth/);
  assert.throws(() => parsePlaceData(file('x', 'coast', { surface: 'parkland' })), /no surface/);
  assert.throws(() => parsePlaceData(file('x', 'rail-line', { surface: 'sand' })), /surface is one of/);
  assert.throws(() => parsePlaceData(file('x', 'rail-line', { trackHeight: -90 })), /trackHeight is metres/);
});

test('a run on a rail route: station, cutting, viaduct approach, town; the wind is one value, the wind at the track blends', () => {
  const track = railTrack(Array.from({ length: 501 }, (_, i) => ({ centre: [10 * i, 0, 40 * Math.sin(i / 30)], chainage: 100 + 10 * i })));
  const route = railRoute(track);
  const schedule = readSchedule(
    { format: 'margo-schedule', version: 1, reference: 'front buffer', marks: { out: { at: 700 }, cut: { at: 1800 }, viaduct: { at: 3200 } },
      places: [{ place: 'terminus' }, { place: 'cutting', from: { mark: 'cut' } }, { place: 'viaduct', from: { mark: 'viaduct' } }, { place: 'town', from: 4400 }],
      entries: [{ start: { time: 0, at: 0, speed: 0 } }, { depart: { speed: 20, at: 2 } }] },
    route,
  );
  const lib = PlaceLibrary.from([
    ['terminus', 'station'], ['cutting', 'rail-line', { trackHeight: -9 }], ['viaduct', 'rail-line', { trackHeight: 22 }], ['town', 'town'],
  ].map(([id, kind, extra]) => ({ manifest: { format: 'margo-asset', version: 1, id, parts: [`${id}.margo`], data: 'p.json', meta: { kind } }, place: file(id, kind, extra) })));
  const run = placeRun(schedule, lib, undefined, { dress });
  assert.deepEqual(run.legs.map((l) => l.place.id), ['terminus', 'cutting', 'viaduct', 'town']);
  const seen = [];
  for (let t = 0; t <= 250; t += 1) seen.push(run.at(t));
  const first = seen[0].dressed.wind.speed;
  assert.ok(seen.every((s) => s.dressed.wind.speed === first && s.dressed.sea === null), 'one wind, no sea');
  const where = (id) => seen.filter((s) => s.place === id && s.blend === 0).map((s) => s.dressed.land.wind.speed);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(mean(where('cutting')) < speed(mk('flat', 'rail-line'), { ...dress, time: { date: seen[0].dressed.date } }), 'sheltered in the cutting against the same line on the flat');
  assert.ok(mean(where('terminus')) < mean(where('viaduct')) && mean(where('cutting')) < mean(where('viaduct')), 'exposed on the viaduct');
  assert.ok(mean(where('town')) < mean(where('terminus')), 'slower among the houses');
  let step = 0, jump = 0;
  for (let i = 1; i < seen.length; i++) step = Math.max(step, Math.abs(seen[i].dressed.land.wind.speed - seen[i - 1].dressed.land.wind.speed));
  jump = Math.abs(mean(where('viaduct')) - mean(where('cutting')));
  assert.ok(step < 0.5 * jump, `a step ${step} against a jump ${jump}`);
  assert.ok(seen.some((s) => s.blend > 0 && s.from === 'cutting' && s.to === 'viaduct') || seen.some((s) => s.blend > 0), 'boundaries are crossed through a blend');
});
