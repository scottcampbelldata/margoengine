// OSM maxspeed read as m/s (OSM wiki Key:maxspeed, revision 3108313): units, "none", implicit country codes, the
// direction keys, and the values that give no number read as unknown with a warning, never guessed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { IMPLICIT_MAXSPEEDS, KNOT, MPH, importGeoJSON, importOSM, readMaxspeed, wayMaxspeeds } from '../dist/geojson.js';

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a} vs ${b}`);

test('maxspeed values: bare km/h, mph, knots, none, zones and implicit codes; mistakes read as unknown', () => {
  near(readMaxspeed('50').speed, 50 / 3.6, 'bare km/h');
  near(readMaxspeed('80 km/h').speed, 80 / 3.6, 'km/h suffix');
  near(readMaxspeed('30 mph').speed, 30 * 0.44704, 'mph');
  near(MPH, 0.44704, 'one mph');
  near(readMaxspeed('10 knots').speed, 10 * KNOT, 'knots');
  assert.equal(readMaxspeed('none').speed, Infinity);
  near(readMaxspeed('GB:nsl_single').speed, 60 * MPH, 'GB single carriageway national limit');
  near(readMaxspeed('GB:nsl_dual').speed, 70 * MPH, 'GB dual carriageway');
  near(readMaxspeed('RU:urban').speed, 60 / 3.6, 'RU urban');
  assert.equal(readMaxspeed('DE:motorway').speed, Infinity);
  near(readMaxspeed('DE:zone30').speed, 30 / 3.6, 'zone 30');
  near(readMaxspeed('DE:zone:20').speed, 20 / 3.6, 'zone:20');
  for (const v of ['walk', 'signals', 'variable', 'XX:urban', '0', 'fast', '30;50']) {
    const r = readMaxspeed(v);
    assert.equal(r.speed, null, v);
    assert.ok(r.problem, v);
  }
  assert.ok(Object.isFrozen(IMPLICIT_MAXSPEEDS));
});

test('a way\'s limits: maxspeed for both ways, :forward and :backward over it, and an implicit code in maxspeed:type', () => {
  const warnings = [];
  const a = wayMaxspeeds({ maxspeed: '50', 'maxspeed:backward': '30' }, 'w1', warnings);
  near(a.forward, 50 / 3.6, 'forward');
  near(a.backward, 30 / 3.6, 'backward');
  const b = wayMaxspeeds({ 'maxspeed:type': 'GB:nsl_single' }, 'w2', warnings);
  near(b.forward, 60 * MPH, 'implicit forward');
  near(b.backward, 60 * MPH, 'implicit backward');
  assert.deepEqual(wayMaxspeeds({}, 'w3', warnings), { forward: null, backward: null });
  assert.deepEqual(wayMaxspeeds({ maxspeed: 'signals' }, 'w4', warnings), { forward: null, backward: null });
  assert.deepEqual(warnings, ['w4: maxspeed: maxspeed signals gives no number; set a number or a schedule speed']);
});

test('imports carry each road\'s limits both ways, split edges included, from GeoJSON properties and OSM tags', () => {
  const n = importGeoJSON(
    {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', id: 'high', properties: { highway: 'primary', maxspeed: '40 mph', 'maxspeed:backward': '30 mph' }, geometry: { type: 'LineString', coordinates: [[0, 0], [100, 0], [200, 0]] } },
        { type: 'Feature', id: 'lane', properties: { highway: 'residential', maxspeed: 20 }, geometry: { type: 'LineString', coordinates: [[100, 0], [100, 100]] } },
        { type: 'Feature', id: 'farm', properties: { highway: 'track' }, geometry: { type: 'LineString', coordinates: [[200, 0], [200, 100]] } },
      ],
    },
    { project: ([x, z]) => [x, 0, z] },
  );
  const high = n.roads.filter((r) => r.sourceId === 'high');
  assert.equal(high.length, 2, 'split at the junction');
  for (const r of high) {
    near(r.speedLimit, 40 * MPH, 'high forward');
    near(r.speedLimitReverse, 30 * MPH, 'high backward');
  }
  near(n.roads.find((r) => r.sourceId === 'lane').speedLimit, 20 / 3.6, 'a numeric property');
  assert.equal(n.roads.find((r) => r.sourceId === 'farm').speedLimit, null);
  const osm = importOSM(
    {
      elements: [
        { type: 'node', id: 1, lat: 0, lon: 0 },
        { type: 'node', id: 2, lat: 0, lon: 0.001 },
        { type: 'way', id: 7, nodes: [1, 2], tags: { highway: 'unclassified', 'source:maxspeed': 'GB:nsl_single' } },
      ],
    },
    {},
  );
  near(osm.roads[0].speedLimit, 60 * MPH, 'OSM implicit');
});
