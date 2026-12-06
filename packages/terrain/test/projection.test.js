// UTM and the transverse Mercator projection: the central meridian, the meridian arc (integrated independently), the
// scale and convergence against finite differences on the ellipsoid, round trips, the zone rules, and a UTM DEM meeting
// a latitude and longitude site. Fail-closed refusals.
import assert from 'node:assert/strict';
import test from 'node:test';
import { WGS84, localFrame, readProjectedElevation, projectedElevationField } from '../dist/elevation.js';
import { transverseMercator, utm, utmZone, UTM_SCALE } from '../dist/projection.js';

const RAD = Math.PI / 180;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

test('on the central meridian: easting 500 km, the scale 0.9996, northing = k0 times the meridian arc (integrated by Simpson)', () => {
  const grid = utm(33, 'north');
  const e2 = WGS84.f * (2 - WGS84.f);
  const arc = (lat) => {
    const m = 20000, h = (lat * RAD) / m;
    const g = (p) => (WGS84.a * (1 - e2)) / (1 - e2 * Math.sin(p) ** 2) ** 1.5;
    let s = g(0) + g(lat * RAD);
    for (let i = 1; i < m; i++) s += g(i * h) * (i % 2 ? 4 : 2);
    return (s * h) / 3;
  };
  for (const lat of [0, 10, 45, 60, 80]) {
    const p = grid.forward(lat, 15);
    near(p.easting, 500000, 1e-6, `easting at ${lat}`);
    near(p.northing, UTM_SCALE * arc(lat), 1e-5, `northing at ${lat}`);
    near(p.scale, UTM_SCALE, 1e-12, `scale at ${lat}`);
    near(p.convergence, 0, 1e-12, `convergence at ${lat}`);
  }
  assert.equal(utm(33, 'south').forward(0, 15).northing, 10000000);
});

test('the scale is the ratio of grid to ground distance, and the convergence the turn of grid north (finite differences)', () => {
  const grid = utm(33, 'north');
  for (const [lat, lon] of [[52.5, 13.4], [10, 17.5], [-0, 12.5], [70, 19], [40, 11]]) {
    const here = localFrame({ lat, lon }), at = grid.forward(lat, lon);
    const step = 100;
    const east = here.toGeographic(step, 0), north = here.toGeographic(0, -step);
    const pe = grid.forward(east[0], east[1]), pn = grid.forward(north[0], north[1]);
    const ke = Math.hypot(pe.easting - at.easting, pe.northing - at.northing) / step;
    const kn = Math.hypot(pn.easting - at.easting, pn.northing - at.northing) / step;
    near(ke, at.scale, 2e-6, `scale east at ${lat}, ${lon}`);
    near(kn, at.scale, 2e-6, `scale north at ${lat}, ${lon}`);
    // True north moves the grid point by (-sin(c), cos(c)) in (easting, northing): c is the convergence.
    near(Math.atan2(-(pn.easting - at.easting), pn.northing - at.northing) / RAD, at.convergence, 2e-4, `convergence at ${lat}, ${lon}`);
  }
});

test('forward then inverse returns the point to well under a millimetre across a zone and the hemispheres', () => {
  let worst = 0;
  for (const hemi of ['north', 'south']) {
    const grid = utm(31, hemi);
    for (let lat = hemi === 'north' ? 0.5 : -79; lat <= (hemi === 'north' ? 83 : -0.5); lat += 6.5)
      for (let dl = -4; dl <= 4; dl += 1.7) {
        const lon = 3 + dl, p = grid.forward(lat, lon), q = grid.inverse(p.easting, p.northing);
        worst = Math.max(worst, Math.abs(q.lat - lat) * 111000, Math.abs(q.lon - lon) * 111000 * Math.cos(lat * RAD));
        near(q.scale, p.scale, 1e-12, 'scale back'); near(q.convergence, p.convergence, 1e-9, 'convergence back');
      }
  }
  assert.ok(worst < 1e-4, `worst round trip ${worst} m`);
});

test('a generic transverse Mercator: a false origin and another scale move the numbers as they should', () => {
  const tm = transverseMercator({ centralMeridian: -85, scale: 1, falseEasting: 1000, falseNorthing: -50 });
  const p = tm.forward(47, -85);
  near(p.easting, 1000, 1e-6, 'easting'); near(p.scale, 1, 1e-12, 'scale');
  const back = tm.inverse(p.easting, p.northing);
  near(back.lat, 47, 1e-10, 'lat'); near(back.lon, -85, 1e-10, 'lon');
});

test('UTM zones: numbering, the Norway and Svalbard exceptions, wrapping', () => {
  assert.equal(utmZone(-177), 1); assert.equal(utmZone(177), 60); assert.equal(utmZone(15, 10), 33); assert.equal(utmZone(-0.1), 30); assert.equal(utmZone(0.1), 31);
  assert.equal(utmZone(5, 60), 32, 'Norway'); assert.equal(utmZone(5, 50), 31, 'not Norway');
  assert.deepEqual([utmZone(5, 75), utmZone(15, 75), utmZone(27, 75), utmZone(38, 75)], [31, 33, 35, 37], 'Svalbard');
  assert.equal(utmZone(183), 1, 'wraps');
  assert.equal(utm(33, 'north').centralMeridian, 15); assert.equal(utm(1, 'north').centralMeridian, -177);
});

test('refusals: a zone, a hemisphere, a latitude or distance outside the grid, non-finite input', () => {
  assert.throws(() => utm(0, 'north'), /1 to 60/); assert.throws(() => utm(61, 'north'), /1 to 60/); assert.throws(() => utm(33.5, 'north'), /1 to 60/);
  assert.throws(() => utm(33, 'up'), /north/);
  assert.throws(() => utm(33, 'north').forward(85, 15), /-80 to 84/); assert.throws(() => utm(33, 'north').forward(-81, 15), /-80 to 84/);
  assert.throws(() => utm(33, 'north').forward(40, 60), /20/);
  assert.throws(() => utm(33, 'north').forward(Number.NaN, 15), /latitude/); assert.throws(() => utm(33, 'north').inverse(Number.NaN, 0), /finite/);
  assert.throws(() => utmZone(10, 89), /-80 to 84/); assert.throws(() => utmZone(Number.NaN), /finite/);
  assert.throws(() => transverseMercator({ centralMeridian: Number.NaN }), /centralMeridian/); assert.throws(() => transverseMercator({ centralMeridian: 0, scale: 0 }), /scale/);
});

test('a UTM DEM and a site given by latitude and longitude meet: the site is a texel with the surveyed height', () => {
  const grid = utm(33, 'north'), site = { lat: 47.5, lon: 14.2 }, at = grid.forward(site.lat, site.lon);
  // A made-up 10 m grid of UTM cells around the site whose height is a plane: 100 + 0.01 easting + 0.02 northing (relative to the site cell).
  const e0 = Math.floor(at.easting / 10) * 10 - 100, n1 = Math.ceil(at.northing / 10) * 10 + 100;
  const w = 21, h = 21, samples = new Float32Array(w * h);
  const height = (e, n) => 100 + 0.01 * (e - e0) + 0.02 * (n - (n1 - 210));
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) samples[j * w + i] = height(e0 + 10 * i + 5, n1 - 10 * j - 5);
  const georef = { transform: [10, 0, e0, 0, -10, n1], raster: 'area', noData: -9999, crs: { model: 'projected', epsg: 32633, citation: 'WGS 84 / UTM zone 33N' }, verticalUnits: null, linearUnits: 'metre' };
  const dem = readProjectedElevation({ width: w, height: h, samples }, georef, { datum: 'made up' });
  const field = projectedElevationField(dem, { site: { easting: at.easting, northing: at.northing }, spacing: 10 });
  const z = field(0, 0);
  near(z, height(at.easting, at.northing), 0.05, 'height at the site');
  // And the latitude and longitude of a world point (grid plane, 100 m east) come back from the projection.
  const [e, n] = field.toProjected(100, 0);
  near(e, at.easting + 100, 1e-6, 'east'); near(n, at.northing, 1e-6, 'north');
  const g = grid.inverse(e, n);
  near(g.lat, site.lat, 1e-4, 'lat'); assert.ok(g.lon > site.lon);
});
