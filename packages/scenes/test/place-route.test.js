// Places in a library and routes through them: found by kind, region, era and tags; a schedule's route divided into
// places; one wind across every boundary and a sea that blends; every unknown name or order refused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PlaceLibrary, parsePlaceData, placeRun } from '../dist/place-route.js';
import { readSchedule, seaLane } from '@margoengine/physics/schedule';
import { certified } from './certified.js';

const manifest = (id, meta) => ({ format: 'margo-asset', version: 1, id, parts: [`${id}.margo`], data: 'place.json', meta });
const place = (id, kind, extra = {}) => certified({
  id, kind, location: { latitude: 47.3, longitude: -4.5 },
  eras: { 1910: { year: 1910, built: [`${id}-1910`] }, 2020: { year: 2020, built: [`${id}-2020`] } }, ...extra,
});
const pairs = () => [
  { manifest: manifest('quay', { kind: 'harbour', region: 'Brittany', era: [1850, 2020], tags: ['stone', 'tidal'] }), place: place('quay', 'harbour', { fetch: 3000, depth: 8 }) },
  { manifest: manifest('bay', { kind: 'coast', region: 'Brittany', era: [1900, 2020], tags: ['rocks'] }), place: place('bay', 'coast', { fetch: 40000, depth: 25 }) },
  { manifest: manifest('sea', { kind: 'open-sea', region: 'Atlantic', era: [1700, 2100], tags: ['deep'] }), place: place('sea', 'open-sea', { depth: 3000 }) },
];

test('places are found by kind, region, era and tags', () => {
  const lib = PlaceLibrary.from(pairs());
  assert.deepEqual(lib.ids, ['quay', 'bay', 'sea']);
  assert.deepEqual(lib.find({ kind: 'harbour' }).map((e) => e.place.id), ['quay']);
  assert.deepEqual(lib.find({ region: 'Brittany' }).map((e) => e.place.id), ['quay', 'bay']);
  assert.deepEqual(lib.find({ era: 1860 }).map((e) => e.place.id), ['quay', 'sea']);
  assert.deepEqual(lib.find({ tags: ['rocks'] }).map((e) => e.place.id), ['bay']);
  assert.deepEqual(lib.find({ region: 'Brittany', era: 1950, tags: ['stone', 'tidal'] }).map((e) => e.place.id), ['quay']);
  assert.deepEqual(lib.find({ kind: 'harbour', region: 'Atlantic' }), []);
  assert.equal(lib.find().length, 3);
  assert.equal(lib.get('bay').manifest.meta.region, 'Brittany');
});

test('the library and the files refuse what they cannot place', () => {
  const lib = PlaceLibrary.from(pairs());
  assert.throws(() => lib.get('dock'), /Unknown place "dock"; the library holds quay, bay, sea/);
  assert.throws(() => lib.find({ kind: 'airfield' }), /Unknown place kind/);
  assert.throws(() => lib.find({ colour: 'red' }), /Unknown place query key "colour"/);
  assert.throws(() => PlaceLibrary.from([pairs()[0], pairs()[0]]), /already has quay/);
  assert.throws(() => PlaceLibrary.from([]), /one or more/);
  const [q] = pairs();
  assert.throws(() => PlaceLibrary.from([{ ...q, place: place('other', 'harbour') }]), /must share one id/);
  assert.throws(() => PlaceLibrary.from([{ ...q, place: place('quay', 'coast') }]), /is not the place's kind coast/);
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('quay', { kind: 'harbour', era: [1700, 1800] }), place: q.place }]), /holds none of its era years/);
  assert.throws(() => PlaceLibrary.from([{ manifest: { ...manifest('quay'), meta: undefined }, place: q.place }]), /no meta/);
  assert.throws(() => parsePlaceData({ ...place('x', 'harbour'), mood: 'grim' }), /no key "mood"/);
  assert.throws(() => parsePlaceData({ ...place('x', 'harbour'), format: 'other' }), /margo-place/);
  assert.throws(() => parsePlaceData(place('x', 'airfield')), /unknown kind "airfield"/);
  assert.throws(() => parsePlaceData(place('x', 'harbour', { fetch: 0 })), /fetch must be a number/);
  assert.throws(() => parsePlaceData(place('x', 'harbour', { eras: {} })), /one or more eras/);
  assert.throws(() => parsePlaceData(place('x', 'harbour', { eras: { a: { year: 1500, built: [] } } })), /year \(1700 to 2100\)/);
  assert.throws(() => parsePlaceData(place('x', 'harbour', { location: { latitude: 99, longitude: 0 } })), /location is/);
});

test('PlaceLibrary.load reads each asset folder and its data file', async () => {
  const files = new Map();
  for (const p of pairs()) {
    files.set(`/lib/${p.manifest.id}/asset.json`, p.manifest);
    files.set(`/lib/${p.manifest.id}/place.json`, p.place);
  }
  const fetch = async (url) => (files.has(url) ? new Response(JSON.stringify(files.get(url))) : new Response('', { status: 404 }));
  const lib = await PlaceLibrary.load(['/lib/quay/', '/lib/sea/'], { fetch });
  assert.deepEqual(lib.ids, ['quay', 'sea']);
  await assert.rejects(PlaceLibrary.load(['/lib/missing/'], { fetch }), /status 404/);
  await assert.rejects(PlaceLibrary.load([], { fetch }), /one or more/);
});

// A made-up coastal run: harbour, then the bay behind a breakwater, then open sea, on a 6 km lane.
const lane = seaLane({ waypoints: [[0, 0], [6000, 0]] });
const schedule = readSchedule(
  { format: 'margo-schedule', version: 1, reference: 'midship', marks: { breakwater: { at: 1500 }, offing: { at: 3500 } },
    entries: [{ name: 'out', start: { time: 0, at: 0, speed: 0 } }, { depart: { speed: 6, at: 2 } }] },
  lane,
);
const legs = [{ place: 'quay', from: 0 }, { place: 'bay', from: { mark: 'breakwater' } }, { place: 'sea', from: { mark: 'offing' } }];
const dress = { era: '1910', season: 'autumn', weather: 8, time: 'dusk', windDirection: Math.PI / 2 };

test('a run through places: the place follows the distance, the wind is one value, the sea blends', () => {
  const run = placeRun(schedule, PlaceLibrary.from(pairs()), legs, { dress });
  assert.deepEqual(run.legs.map((l) => l.start), [0, 1500, 3500]);
  assert.equal(run.legAt(0), 0); assert.equal(run.legAt(1499), 0); assert.equal(run.legAt(1500), 1); assert.equal(run.legAt(5000), 2);
  const seen = [];
  let last;
  let step = 0;
  for (let t = 0; t <= 900; t += 2) {
    const s = run.at(t);
    seen.push(s);
    assert.equal(s.dressed.wind.speed, seen[0].dressed.wind.speed, 'one wind in every place');
    assert.equal(s.dressed.sea.windSpeed, s.dressed.wind.speed);
    assert.equal(s.dressed.weather.wind, s.dressed.wind.speed);
    if (last) step = Math.max(step, Math.abs(s.dressed.sea.significantHeight - last.dressed.sea.significantHeight));
    last = s;
  }
  const hs = (d) => seen.find((s) => s.distance >= d).dressed.sea.significantHeight;
  const jump = Math.max(Math.abs(hs(2500) - hs(100)), Math.abs(hs(4500) - hs(2500)));
  assert.ok(jump > 0.5, `the places raise different seas (${jump} m)`);
  assert.ok(step < 0.12 * jump, `the sea steps ${step} m at most between samples 12 m apart, against ${jump} m across a boundary`);
  const at = (d) => seen.find((s) => s.distance >= d);
  assert.equal(at(100).place, 'quay');
  assert.deepEqual(at(100).dressed.era.built, ['quay-1910']);
  assert.equal(at(2500).place, 'bay');
  assert.deepEqual(at(2500).dressed.era.built, ['bay-1910']);
  assert.equal(at(4500).place, 'sea');
  assert.equal(at(4500).dressed.kind, 'open-sea');
  assert.ok(seen.some((s) => s.blend > 0 && s.from === 'quay' && s.to === 'bay'), 'a boundary is crossed through a blend');
  assert.ok(at(4500).dressed.sea.significantHeight > at(100).dressed.sea.significantHeight * 2, 'open water raises a bigger sea than the harbour');
  assert.ok(at(100).dressed.depth < at(4500).dressed.depth, 'depth deepens toward the open sea');
  assert.ok(Math.abs(at(100).vehicle.distance - at(100).distance) < 1e-9, 'the vehicle state is the schedule state');
});

test('the sun moves with the run clock, and a weather that changes over time changes everywhere at once', () => {
  const stormy = { ...dress, weather: (t) => (t < 300 ? 4 : 8) };
  const run = placeRun(schedule, PlaceLibrary.from(pairs()), legs, { dress: stormy });
  const a = run.at(0), b = run.at(600);
  assert.notEqual(a.dressed.sun.elevation, b.dressed.sun.elevation);
  assert.ok(b.dressed.sun.elevation < a.dressed.sun.elevation, 'dusk goes on getting darker');
  assert.equal(a.dressed.beaufort.force, 4);
  assert.equal(b.dressed.beaufort.force, 8);
  assert.equal(run.at(300).dressed.wind.speed, run.at(300).dressed.sea.windSpeed);
});

test('a leg per era: a place dressed in another era than the run', () => {
  const run = placeRun(schedule, PlaceLibrary.from(pairs()), [{ place: 'quay', from: 0, era: '2020' }, { place: 'sea', from: 3000, era: '1910' }], { dress });
  assert.equal(run.at(0).dressed.era.lighting.kind, 'led');
  assert.equal(run.at(900).place, 'sea');
  assert.equal(run.at(900).dressed.era.name, '1910');
});

test('a run refuses unknown places, marks and eras, and legs that do not cover the route in order', () => {
  const lib = PlaceLibrary.from(pairs());
  const refuses = (legsIn, pattern, options = { dress }) => assert.throws(() => placeRun(schedule, lib, legsIn, options), pattern);
  refuses([{ place: 'dock', from: 0 }], /Unknown place "dock"/);
  refuses([{ place: 'quay', from: 0 }, { place: 'sea', from: { mark: 'lighthouse' } }], /no mark "lighthouse"; it names breakwater, offing/);
  refuses([{ place: 'quay', from: 0, era: '1850' }], /no era "1850"/);
  refuses([{ place: 'quay', from: 10 }], /must start at 0/);
  refuses([{ place: 'quay', from: 0 }, { place: 'bay', from: 2000 }, { place: 'sea', from: 2000 }], /not after leg 1/);
  refuses([{ place: 'quay', from: 0 }, { place: 'bay', from: 3000 }, { place: 'sea', from: 2000 }], /not after leg 1/);
  refuses([{ place: 'quay', from: 0 }, { place: 'sea', from: 9000 }], /beyond the route's 6000 m/);
  refuses([{ place: 'quay', from: 0 }, { place: 'sea', from: { mark: 'offing', plus: NaN } }], /not a finite distance/);
  refuses([{ place: 'quay', from: 'start' }], /from is metres or/);
  refuses([], /one or more legs/);
  refuses(legs, /blend is a number/, { dress, blend: -5 });
  assert.throws(() => placeRun({}, lib, legs, { dress }), /needs a Schedule/);
  assert.throws(() => placeRun(schedule, {}, legs, { dress }), /needs a PlaceLibrary/);
  assert.throws(() => placeRun(schedule, lib, legs, {}), /needs \{ dress \}/);
  const run = placeRun(schedule, lib, legs, { dress });
  assert.throws(() => run.at(NaN), /finite number of seconds/);
  assert.throws(() => run.legAt(Infinity), /finite number of metres/);
});

test('a run through places reads the legs from the schedule file; explicit legs override them', () => {
  const named = readSchedule(
    { format: 'margo-schedule', version: 1, reference: 'midship', marks: { breakwater: { at: 1500 }, offing: { at: 3500 } },
      places: [{ place: 'quay' }, { place: 'bay', from: { mark: 'breakwater' } }, { place: 'sea', from: { mark: 'offing' } }],
      entries: [{ name: 'out', start: { time: 0, at: 0, speed: 0 } }, { depart: { speed: 6, at: 2 } }] },
    lane,
  );
  const lib = PlaceLibrary.from(pairs());
  const fromFile = placeRun(named, lib, undefined, { dress });
  assert.deepEqual(fromFile.legs.map((l) => [l.place.id, l.start]), [['quay', 0], ['bay', 1500], ['sea', 3500]]);
  assert.equal(fromFile.at(300).place, placeRun(schedule, lib, legs, { dress }).at(300).place);
  const override = placeRun(named, lib, [{ place: 'quay', from: 0 }, { place: 'sea', from: 2000 }], { dress });
  assert.deepEqual(override.legs.map((l) => l.start), [0, 2000]);
  assert.throws(() => placeRun(schedule, lib, undefined, { dress }), /names its "places"/);
  const ghost = readSchedule({ format: 'margo-schedule', version: 1, reference: 'midship', places: [{ place: 'nowhere' }], entries: [{ start: { time: 0, at: 0, speed: 0 } }] }, lane);
  assert.throws(() => placeRun(ghost, lib, undefined, { dress }), /nowhere/);
});
