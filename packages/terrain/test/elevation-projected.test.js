// Projected elevation grids (national DEMs such as Swiss swissALTI3D, EPSG:2056 CH1903+ / LV95, metres, 1 km tiles): the
// pixel scale is the sample spacing in metres, units convert from the GeoTIFF's ProjLinearUnits, tiles mosaic on one
// lattice and resample to a local metric frame. The geographic reader is unchanged (test/elevation.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  elevationField,
  mosaicElevation,
  projectedElevationField,
  readElevation,
  readProjectedElevation,
} from '@margoengine/terrain/elevation';

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b} within ${eps}`);

// 0.5 m cells, 8 by 6 per tile; the height is affine in easting and northing, so bilinear lookup must give it exactly.
const lv95 = (west, north, extra = {}) => ({
  transform: [0.5, 0, west, 0, -0.5, north],
  raster: 'area',
  noData: -9999,
  crs: { model: 'projected', epsg: 2056, citation: 'CH1903+ / LV95' },
  verticalUnits: null,
  linearUnits: 'metre',
  ...extra,
});
const swiss = (e, n) => 500 + 0.2 * (e - 2600000) + 0.1 * (n - 1200000);
function swissTile(west, north, cols = 8, rows = 6) {
  const samples = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) samples[j * cols + i] = swiss(west + 0.5 * (i + 0.5), north - 0.5 * (j + 0.5));
  return { width: cols, height: rows, samples, samplesPerPixel: 1 };
}
const tile = (west, north) => readProjectedElevation(swissTile(west, north), lv95(west, north), { datum: 'LN02' });

test('a projected LV95 raster reads with its metre spacing and exact bilinear heights', () => {
  const e = tile(2600000, 1200003);
  assert.deepEqual([...e.step], [0.5, 0.5]);
  assert.equal(e.crs.epsg, 2056);
  assert.equal(e.datum, 'LN02');
  near(e.west, 2600000.25, 1e-9);
  near(e.north, 1200002.75, 1e-9);
  near(e.east, 2600003.75, 1e-9);
  near(e.south, 1200000.25, 1e-9);
  near(e.at(2600001.1, 1200001.7), swiss(2600001.1, 1200001.7), 1e-3, 'inside');
  assert.ok(Number.isNaN(e.at(2600010, 1200001)), 'outside');
  const w = readProjectedElevation(swissTile(2600000, 1200003), lv95(2600000, 1200003), {
    window: { south: 1200001, west: 2600001, north: 1200002, east: 2600002 },
  });
  assert.ok(w.width < 8 && w.height < 6, 'cropped by easting and northing');
});

test('a projected raster in US survey feet is converted to metres, spacing and coordinates', () => {
  const ft = 1200 / 3937,
    e = readProjectedElevation(swissTile(0, 3), lv95(0, 3, { linearUnits: 'us-foot' }));
  near(e.step[0], 0.5 * ft, 1e-12);
  near(e.west, 0.25 * ft, 1e-12);
  near(e.north, (3 - 0.25) * ft, 1e-12);
});

test('projected and geographic rasters are not mixed up, and geographic still reads', () => {
  const geo = {
    transform: [0.01, 0, -86, 0, -0.01, 47.05],
    raster: 'area',
    noData: null,
    crs: { model: 'geographic', epsg: 4269, citation: 'NAD83' },
    verticalUnits: null,
  };
  const page = { width: 2, height: 2, samples: Float32Array.of(1, 2, 3, 4) };
  assert.throws(() => readProjectedElevation(page, geo), /projected/);
  assert.throws(() => readElevation(swissTile(0, 3), lv95(0, 3)), /readProjectedElevation/);
  assert.deepEqual([...readElevation(page, geo).step], [0.01, 0.01]);
});

test('adjacent tiles mosaic on one lattice; a missing tile stays missing', () => {
  const a = tile(2600000, 1200003),
    b = tile(2600004, 1200003),
    c = tile(2600000, 1200000);
  const m = mosaicElevation([a, b, c]);
  assert.equal(m.width, 16);
  assert.equal(m.height, 12);
  near(m.at(2600003.9, 1200001), swiss(2600003.9, 1200001), 1e-3, 'across the seam');
  near(m.at(2600005, 1200001), swiss(2600005, 1200001), 1e-3, 'second tile');
  near(m.at(2600001, 1199998), swiss(2600001, 1199998), 1e-3, 'tile below');
  assert.equal(m.missing, 8 * 6, 'the fourth quarter has no tile');
  assert.throws(() => mosaicElevation([a, { ...b, west: b.west + 0.1 }]), /lattice/);
  assert.throws(() => mosaicElevation([a, { ...b, step: [1, 1] }]), /step/);
  assert.throws(() => mosaicElevation([]), /at least one/);
});

test('projectedElevationField is a local metric frame: x east, z south, the site at the origin', () => {
  const e = mosaicElevation([tile(2600000, 1200003), tile(2600004, 1200003)]),
    site = { easting: 2600004, northing: 1200001.5 },
    f = projectedElevationField(e, { site, spacing: 0.5 });
  near(f(0, 0), swiss(2600004, 1200001.5), 1e-3, 'site');
  near(f(1, 0), swiss(2600005, 1200001.5), 1e-3, 'one metre east');
  near(f(0, -1), swiss(2600004, 1200002.5), 1e-3, 'one metre north is -z');
  assert.deepEqual(f.toWorld(2600005, 1200002.5), [1, -1]);
  assert.deepEqual(f.toProjected(1, -1), [2600005, 1200002.5]);
  assert.equal(f.datum, 'LN02');
  assert.throws(() => projectedElevationField(e, { site, spacing: 0 }), /spacing/);
  assert.throws(() => projectedElevationField(e, { site: { easting: 1, northing: 1 } }), /outside/);
  assert.equal(typeof elevationField, 'function');
});
