// Place certification: a place needs a passing record made on exactly this place; each check fails, or does not run, on a
// planted defect; the library and placeRun refuse an uncertified place; routes are searchable. Made-up places only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PlaceLibrary, assertCertified, certifyPlace, parsePlaceData, placeFile, placeFingerprint, placeRun, requiredChecks, routeLength } from '../dist/place-route.js';
import { readSchedule, seaLane } from '@margoengine/physics/schedule';
import { certified } from './certified.js';

const manifest = (id, kind, extra = {}) => ({ format: 'margo-asset', version: 1, id, parts: [`${id}.margo`], data: 'place.json', meta: { kind, ...extra } });
const at = { latitude: 51.5, longitude: -0.1 };
const rail = { id: 'main', kind: 'rail', centreline: [[0, 12, 0], [100, 12, 0], [200, 12, 50]] };
const sea = { id: 'channel', kind: 'sea', waypoints: [[0, 0], [400, 0]], width: 60, draught: 7 };
const depot = (extra = {}) => ({ id: 'depot', kind: 'station', location: at, eras: { 1903: { year: 1903, built: ['shed'] } }, routes: [rail], ...extra });
const quay = (extra = {}) => ({ id: 'quay', kind: 'harbour', location: at, fetch: 3000, depth: 9, eras: { 1910: { year: 1910, built: ['crane'] } }, routes: [sea], ...extra });
const ok = (place, extra = {}) => ({ engine: 'abc1234', contacts: [{ era: '1903', lod: 0, checked: 4, missed: 0 }], drawnHeight: () => 11.5, waterDepth: () => 12, ...extra });
const names = (r) => r.checks.map((c) => `${c.name}:${c.result}`).join(' ');
const parse = (data) => parsePlaceData({ format: 'margo-place', version: 1, ...data });

test('a place that passes every check gets a record on exactly that place; the checks follow its content', () => {
  const place = parse(depot());
  assert.deepEqual(requiredChecks(place), ['headless', 'contacts', 'corridor']);
  assert.deepEqual(requiredChecks(parse({ id: 'sea', kind: 'open-sea', eras: { 1910: { year: 1910, built: [] } } })), ['headless']);
  const report = certifyPlace(place, ok(place));
  assert.equal(report.result, 'pass', JSON.stringify(report.checks));
  assert.equal(names(report), 'headless:pass contacts:pass corridor:pass');
  const c = report.place.certification;
  assert.deepEqual([c.result, c.engine, c.checks.join()], ['pass', 'abc1234', 'headless,contacts,corridor']);
  assert.equal(c.fingerprint, placeFingerprint(place));
  assert.doesNotThrow(() => assertCertified(report.place));
  assert.equal(parsePlaceData(placeFile(report.place)).certification.fingerprint, c.fingerprint, 'the record round-trips through the file');
});

test('the library and placeRun refuse a place with no record, a stale record, a record missing a check or one that does not pass', () => {
  const good = certified(depot());
  assert.doesNotThrow(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: good }]));
  const bare = { ...depot(), format: 'margo-place', version: 1 };
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: bare }]), /Place depot is not certified: it has no certification record; certify it with node tools\/place-certify\.mjs/);
  const edited = { ...good, routes: [{ ...rail, centreline: [[0, 12, 0], [100, 14, 0], [200, 12, 50]] }] };
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: edited }]), /was changed after it was certified/);
  const moved = { ...good, location: { latitude: 52, longitude: -0.1 } };
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: moved }]), /was changed after it was certified/);
  const noCorridor = { ...good, certification: { ...good.certification, checks: ['headless', 'contacts'] } };
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: noCorridor }]), /not certified for corridor/);
  const noContacts = { ...good, certification: { ...good.certification, checks: ['headless', 'corridor'] } };
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: noContacts }]), /not certified for contacts/);
  const failed = { ...good, certification: { ...good.certification, result: 'fail' } };
  assert.throws(() => parsePlaceData(failed), /certification is \{ result: 'pass'/);
  const forged = { ...good, certification: { ...good.certification, fingerprint: '0000000000000000' } };
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: forged }]), /was changed after it was certified/);
  assert.throws(() => PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: { ...good, certification: { ...good.certification, date: 'never' } } }]), /certification is/);
  // placeRun checks again: a library object whose place changed after it was added is refused at the run.
  const lib = PlaceLibrary.from([{ manifest: manifest('depot', 'station'), place: good }]);
  const schedule = readSchedule({ format: 'margo-schedule', version: 1, reference: 'midship', entries: [{ start: { time: 0, at: 0, speed: 0 } }, { depart: { speed: 6, at: 2 } }] }, seaLane({ waypoints: [[0, 0], [3000, 0]] }));
  const dress = { era: '1903', season: 'winter', weather: 3, time: 'noon' };
  assert.doesNotThrow(() => placeRun(schedule, lib, [{ place: 'depot', from: 0 }], { dress }));
  const entry = lib.get('depot');
  lib.get = () => ({ manifest: entry.manifest, place: { ...entry.place, depth: undefined, trackHeight: 5 } });
  assert.throws(() => placeRun(schedule, lib, [{ place: 'depot', from: 0 }], { dress }), /changed after it was certified/);
});

test('contacts: a miss fails, no audit or a state without one does not run, an audit of nothing does not pass', () => {
  const place = parse(depot({ lods: 3, routes: undefined }));
  const all = [0, 1, 2].map((lod) => ({ era: '1903', lod, checked: 5, missed: 0 }));
  assert.equal(certifyPlace(place, { engine: 'e', contacts: all }).result, 'pass');
  const miss = certifyPlace(place, { engine: 'e', contacts: all.map((c) => (c.lod === 2 ? { ...c, missed: 2 } : c)) });
  assert.equal(miss.result, 'fail'); assert.match(miss.checks[1].details.join(), /era 1903 level 2: 2 of 5 contacts miss/); assert.equal(miss.place, undefined);
  const gap = certifyPlace(place, { engine: 'e', contacts: all.slice(0, 2) });
  assert.equal(gap.result, 'not-run'); assert.match(gap.checks[1].details.join(), /level 2: no audit result/);
  assert.equal(certifyPlace(place, { engine: 'e' }).result, 'not-run');
  const empty = certifyPlace(place, { engine: 'e', contacts: all.map((c) => ({ ...c, checked: 0 })) });
  assert.equal(empty.result, 'not-run'); assert.match(empty.checks[1].details.join(), /checked no contact/);
  const stale = certifyPlace(place, { engine: 'e', contacts: [...all, { era: '1999', lod: 0, checked: 1, missed: 0 }] });
  assert.equal(stale.result, 'fail'); assert.match(stale.checks[1].details.join(), /era "1999" level 0, which the place does not have/);
  const over = certifyPlace(place, { engine: 'e', contacts: [...all, { era: '1903', lod: 3, checked: 1, missed: 0 }] });
  assert.equal(over.result, 'fail');
  const nan = certifyPlace(place, { engine: 'e', contacts: all.map((c) => (c.lod === 1 ? { ...c, checked: NaN } : c)) });
  assert.equal(nan.result, 'fail');
});

test('corridor: ground off the formation under a rail line fails; no ground function does not run; a shoal in a sea lane fails', () => {
  const place = parse(depot());
  const base = ok(place);
  const hump = certifyPlace(place, { ...base, drawnHeight: (x, z) => base.drawnHeight(x, z) + (x > 90 && x < 110 ? 1 : 0) });
  assert.equal(hump.result, 'fail'); assert.match(hump.checks[2].details.join(), /route main .* the band draws .* where the formation is/);
  const none = certifyPlace(place, { ...base, drawnHeight: undefined });
  assert.equal(none.result, 'not-run'); assert.match(none.checks[2].details.join(), /no drawn-ground function/);
  const nan = certifyPlace(place, { ...base, drawnHeight: () => NaN });
  assert.equal(nan.result, 'fail');
  const side = certifyPlace(place, { ...base, drawnHeight: (x, z) => base.drawnHeight(x, z) + (Math.abs(z) > 1 && Math.abs(z) < 4 ? 2 : 0) });
  assert.equal(side.result, 'fail', 'ground beside the line, inside the band, counts');
  const wet = parse(quay());
  const sOk = { engine: 'e', contacts: [{ era: '1910', lod: 0, checked: 2, missed: 0 }], waterDepth: () => 8 };
  assert.equal(certifyPlace(wet, sOk).result, 'pass');
  const shoal = certifyPlace(wet, { ...sOk, waterDepth: (x) => (x > 200 && x < 260 ? 6 : 20) });
  assert.equal(shoal.result, 'fail'); assert.match(shoal.checks[2].details.join(), /route channel .* depth 6\.0 m, needs 7\.7 m/);
  const edge = certifyPlace(wet, { ...sOk, waterDepth: (x, z) => (Math.abs(z) > 20 ? 3 : 20) });
  assert.equal(edge.result, 'fail', 'a lane is as deep as its edges');
  assert.equal(certifyPlace(wet, { ...sOk, waterDepth: undefined }).result, 'not-run');
  assert.equal(certifyPlace(wet, { ...sOk, waterDepth: () => NaN }).result, 'fail');
  assert.equal(certifyPlace(parse(quay({ routes: [{ ...sea, underKeel: 0.5 }] })), { ...sOk, waterDepth: () => 9 }).result, 'fail', 'the under-keel share is the route\'s');
  assert.equal(certifyPlace(parse(depot({ routes: [{ ...rail, halfWidth: 3 }] })), { ...base, tolerance: 0.25 }).result, 'pass');
  assert.equal(certifyPlace(place, { ...base, tolerance: 0 }).result, 'fail', 'a zero tolerance is refused, not ignored');
});

test('headless: a place that cannot be dressed fails and nothing runs for a place with no era; evidence needs an engine', () => {
  const place = parse(depot({ routes: undefined }));
  const broken = { ...place, eras: { 1903: { year: 3000, built: ['shed'] } }, certification: undefined };
  const r = certifyPlace(broken, { engine: 'e', contacts: [{ era: '1903', lod: 0, checked: 1, missed: 0 }] });
  assert.equal(r.result, 'fail'); assert.match(r.checks[0].details.join(), /1903 summer force 0 dawn: .*year/);
  const none = certifyPlace({ ...place, eras: {}, certification: undefined }, { engine: 'e' });
  assert.equal(none.result, 'not-run');
  assert.throws(() => certifyPlace(place, {}), /evidence\.engine/);
  assert.throws(() => certifyPlace(null, { engine: 'e' }), /needs a place/);
  assert.throws(() => certifyPlace(place, { engine: 'e', date: 'soon' }), /ISO date/);
});

test('routes are searchable and listed; bad routes are refused', () => {
  const lib = PlaceLibrary.from([
    { manifest: manifest('depot', 'station'), place: certified(depot()) },
    { manifest: manifest('quay', 'harbour'), place: certified(quay()) },
    { manifest: manifest('flat', 'rail-line'), place: certified({ id: 'flat', kind: 'rail-line', location: at, eras: { 1903: { year: 1903, built: [] } } }) },
  ]);
  assert.deepEqual(lib.find({ route: { kind: 'rail' } }).map((e) => e.place.id), ['depot']);
  assert.deepEqual(lib.find({ route: { kind: 'sea' } }).map((e) => e.place.id), ['quay']);
  assert.deepEqual(lib.find({ route: { id: 'main' } }).map((e) => e.place.id), ['depot']);
  assert.deepEqual(lib.find({ route: {} }).map((e) => e.place.id), ['depot', 'quay']);
  assert.deepEqual(lib.find({ route: { kind: 'rail', id: 'channel' } }), []);
  const list = lib.routes();
  assert.deepEqual(list.map((r) => `${r.place}/${r.id}/${r.kind}`), ['depot/main/rail', 'quay/channel/sea']);
  assert.ok(Math.abs(list[1].length - 400) < 1e-9 && Math.abs(list[0].length - (100 + Math.hypot(100, 50))) < 1e-9);
  assert.deepEqual(lib.routes({ kind: 'harbour' }).map((r) => r.id), ['channel']);
  assert.equal(routeLength(parse(depot()).routes[0]), list[0].length);
  assert.throws(() => lib.find({ route: { kind: 'road' } }), /route is \{ kind/);
  assert.throws(() => lib.find({ route: { colour: 1 } }), /route is \{ kind/);
  assert.throws(() => parse(depot({ routes: [{ ...rail, kind: 'sea' }] })), /a sea lane is for an open-sea/);
  assert.throws(() => parse(quay({ routes: [rail] })), /a rail line is for a station/);
  assert.throws(() => parse(depot({ routes: [rail, rail] })), /used twice/);
  assert.throws(() => parse(depot({ routes: [] })), /list of rail lines/);
  assert.throws(() => parse(depot({ routes: [{ ...rail, centreline: [[0, 0, 0]] }] })), /two or more \[x, y, z\]/);
  assert.throws(() => parse(depot({ routes: [{ ...rail, width: 3 }] })), /no key "width"/);
  assert.throws(() => parse(quay({ routes: [{ ...sea, draught: 0 }] })), /width and draught/);
  assert.throws(() => parse(quay({ routes: [{ ...sea, underKeel: 2 }] })), /underKeel/);
  assert.throws(() => parse(depot({ lods: 9 })), /lods is a whole number/);
  assert.throws(() => parse(depot({ routes: [{ id: 'x', kind: 'road' }] })), /kind is 'rail' or 'sea'/);
});
