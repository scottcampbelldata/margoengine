// Real elevation grids as terrain (GAP-FILM-ELEVATION): a geographic raster band cropped by latitude and longitude, its
// datum named and its no-data marked; the local tangent plane at a site against the ellipsoid's own radii of curvature;
// and the band resampled onto that plane as a height function in metres.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GRS80, WGS84, elevationField, localFrame, readElevation } from '@margoengine/terrain/elevation';

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b} within ${eps}`);

// An 8 by 6 area-registered raster, 0.01 degree cells, the top-left corner at 47.05 N, 86.00 W. The height is affine in
// latitude and longitude, so bilinear lookup must give it exactly; sample (5, 4) is missing.
const W = 8,
  H = 6,
  lonOf = (i) => -86 + 0.01 * (i + 0.5),
  latOf = (j) => 47.05 - 0.01 * (j + 0.5),
  truth = (lat, lon) => -100 + 1000 * (lon + 86) - 400 * (47.05 - lat);
function raster(type = Float32Array) {
  const samples = new type(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) samples[j * W + i] = Math.round(truth(latOf(j), lonOf(i)));
  samples[4 * W + 5] = -9999;
  return { width: W, height: H, samples, samplesPerPixel: 1 };
}
const geo = {
  transform: [0.01, 0, -86, 0, -0.01, 47.05],
  raster: 'area',
  noData: -9999,
  crs: { model: 'geographic', epsg: 4269, citation: 'NAD83' },
  verticalUnits: null,
};

test('the whole band: sample centres, datum, missing samples, and exact bilinear heights', () => {
  const e = readElevation(raster(), geo, { datum: 'test datum' });
  assert.equal(e.width, W);
  assert.equal(e.height, H);
  near(e.west, lonOf(0), 1e-12);
  near(e.east, lonOf(W - 1), 1e-12);
  near(e.north, latOf(0), 1e-12);
  near(e.south, latOf(H - 1), 1e-12);
  assert.deepEqual([...e.step], [0.01, 0.01]);
  assert.equal(e.datum, 'test datum');
  assert.deepEqual(e.crs, { epsg: 4269, citation: 'NAD83' });
  assert.equal(e.missing, 1);
  assert.ok(Number.isNaN(e.heights[4 * W + 5]));
  // Away from the hole the affine height comes back exactly (the samples are whole metres of an affine function).
  near(e.at(latOf(1) - 0.0037, lonOf(2) + 0.0061), truth(latOf(1) - 0.0037, lonOf(2) + 0.0061), 1e-3, 'between');
  near(e.at(latOf(0), lonOf(0)), truth(latOf(0), lonOf(0)), 1e-9, 'corner');
  assert.ok(Number.isNaN(e.at(latOf(4), lonOf(5))), 'the missing sample');
  assert.ok(Number.isNaN(e.at(47.2, -85.95)), 'outside');
  near(e.min, truth(latOf(H - 1), lonOf(0)), 1e-9);
  near(e.max, truth(latOf(0), lonOf(W - 1)), 1e-9);
});

test('a window keeps the cells it meets plus one ring, by latitude and longitude', () => {
  const e = readElevation(raster(Int16Array), geo, {
    window: { south: 47.017, west: -85.973, north: 47.033, east: -85.957 },
  });
  // Columns 2 to 4 (centres -85.975 .. -85.955 bracket the box) and rows 1 to 3.
  near(e.west, lonOf(2), 1e-12);
  near(e.east, lonOf(4), 1e-12);
  near(e.north, latOf(1), 1e-12);
  near(e.south, latOf(3), 1e-12);
  assert.equal(e.width, 3);
  assert.equal(e.height, 3);
  assert.equal(e.missing, 0);
  near(e.at(47.025, -85.965), truth(47.025, -85.965), 1e-6);
  assert.equal(e.datum, 'unknown');
});

test('units and scale: feet become metres, and a depth-positive file turns over', () => {
  const feet = readElevation(raster(), { ...geo, verticalUnits: 'foot' });
  near(feet.heights[0], truth(latOf(0), lonOf(0)) * 0.3048, 1e-4);
  const depth = readElevation(raster(), geo, { scale: -1 });
  near(depth.heights[0], -truth(latOf(0), lonOf(0)), 1e-6);
});

test('a raster it cannot place is refused with the reason', () => {
  assert.throws(() => readElevation(raster(), { ...geo, transform: null }), /no georeference/);
  assert.throws(() => readElevation(raster(), { ...geo, crs: { ...geo.crs, model: 'projected' } }), /geographic/);
  assert.throws(() => readElevation(raster(), { ...geo, transform: [0.01, 0.001, -86, 0, -0.01, 47.05] }), /rotated/);
  assert.throws(() => readElevation({ ...raster(), samples: new Float32Array(3) }, geo), /samples/);
  assert.throws(() => readElevation(raster(), geo, { window: { south: 10, west: 10, north: 11, east: 11 } }), /window/);
});

test('the local frame: east, up, south axes match the ellipsoid radii of curvature and invert exactly', () => {
  const site = { lat: 46.9983, lon: -85.11 },
    frame = localFrame(site),
    { a, f } = GRS80,
    e2 = f * (2 - f),
    s = Math.sin((site.lat * Math.PI) / 180),
    N = a / Math.sqrt(1 - e2 * s * s),
    M = (a * (1 - e2)) / (1 - e2 * s * s) ** 1.5,
    d = 1e-4; // degrees, about 11 m
  const [x0, y0, z0] = frame.toLocal(site.lat, site.lon);
  near(x0, 0, 1e-6);
  near(y0, 0, 1e-6);
  near(z0, 0, 1e-6);
  // A step north is M dphi toward -z; a step east is N cos(phi) dlambda toward +x.
  near(frame.toLocal(site.lat + d, site.lon)[2], (-M * d * Math.PI) / 180, 1e-4, 'north');
  near(
    frame.toLocal(site.lat, site.lon + d)[0],
    (N * Math.cos((site.lat * Math.PI) / 180) * d * Math.PI) / 180,
    1e-4,
    'east',
  );
  near(frame.toLocal(site.lat, site.lon, 25)[1], 25, 1e-6, 'up');
  // 10 km north, the ground falls below the plane by about d^2 / 2M.
  const far = frame.toLocal(site.lat + 0.09, site.lon);
  near(far[1], -(far[2] ** 2) / (2 * M), 0.05, 'curvature');
  // The inverse returns the same point to well below a millimetre, 30 km out, at any height.
  for (const [lat, lon, h] of [
    [47.2, -85.4, 0],
    [46.8, -84.8, -160],
    [47.35, -85.83, 300],
  ]) {
    const [x, y, z] = frame.toLocal(lat, lon, h),
      [la, lo, hh] = frame.toGeographic(x, z, y);
    near(la, lat, 1e-9, 'lat');
    near(lo, lon, 1e-9, 'lon');
    near(hh, h, 1e-4, 'height');
  }
  // WGS 84 and GRS 80 differ by a tenth of a millimetre in b: the same point within a millimetre.
  near(localFrame(site, WGS84).toLocal(47.2, -85.4)[2], frame.toLocal(47.2, -85.4)[2], 1e-3, 'wgs84');
  assert.throws(() => localFrame({ lat: 91, lon: 0 }), /latitude/);
});

test('the field: heights at local metres are the band at the same latitude and longitude, the site at the origin', () => {
  const e = readElevation(raster(), geo, { datum: 'test datum' }),
    site = { lat: 47.02, lon: -85.96 },
    field = elevationField(e, { site, spacing: 50 });
  assert.equal(field.datum, 'test datum');
  assert.equal(field.detailed, false);
  assert.equal(field.spacing, 50);
  // The source cells are 0.01 degree: about 1112 m north-south and 759 m east-west at 47 N.
  near(field.surveyed[1], 1112, 2);
  near(field.surveyed[0], 759, 2);
  near(field(0, 0), truth(site.lat, site.lon), 0.5, 'site');
  // A point 1 km east and 1.5 km north, read back through the frame.
  const [la, lo] = field.frame.toGeographic(1000, -1500);
  near(field(1000, -1500), truth(la, lo), 0.5, 'away');
  // The default box is centred on the site and inside the samples.
  near(field.origin[0], -field.size[0] / 2, 1e-9);
  assert.ok(field.size[0] > 2000 && field.size[1] > 2000, `size ${field.size}`);
  // The hole was filled from a neighbour, so the field is finite everywhere.
  assert.ok(field.filled > 0);
  for (let x = -2000; x <= 2000; x += 250) assert.ok(Number.isFinite(field(x, 0)));
});

test('curvature, and procedural detail is flagged so it is never taken for survey', () => {
  const e = readElevation(raster(), geo),
    site = { lat: 47.02, lon: -85.96 },
    level = elevationField(e, { site, spacing: 100 }),
    curved = elevationField(e, { site, spacing: 100, curvature: true });
  const z = -2000,
    drop = level(0, z) - curved(0, z);
  near(drop, 2000 ** 2 / (2 * 6.37e6), 0.05, 'drop at 2 km');
  assert.equal(curved.datum, 'tangent plane');
  const rough = elevationField(e, { site, spacing: 100, detail: () => 0.25 });
  assert.equal(rough.detailed, true);
  near(rough(0, 100) - level(0, 100), 0.25, 1e-3);
  assert.throws(() => elevationField(e, { site, spacing: 0 }), /spacing/);
  assert.throws(() => elevationField(e, { site: { lat: 10, lon: 10 } }), /outside/);
});

test('the default box puts a texel on the site, so a shoal top there keeps its own depth', () => {
  const step = 3 / 3600,
    tent = readElevation(
      { width: 3, height: 3, samples: new Float32Array([-30, -20, -30, -20, -12, -20, -30, -20, -30]) },
      { ...geo, transform: [step, 0, -85.8, 0, -step, 47.42] },
    );
  for (const spacing of [7, 10, 33]) {
    const bed = elevationField(tent, { site: { lat: 47.42 - 1.5 * step, lon: -85.8 + 1.5 * step }, spacing });
    near(bed(0, 0), -12, 1e-4, `spacing ${spacing}`);
    near(bed.size[0] / spacing, Math.round(bed.size[0] / spacing), 1e-9);
  }
});

test('a lake grid is rebased by a stated offset and joined to land only on one datum', async () => {
  const { rebaseElevation, joinElevations } = await import('@margoengine/terrain/elevation');
  const lake = readElevation(raster(), geo, { datum: 'lake low water datum' });
  const land = readElevation(raster(), { ...geo, transform: [0.01, 0, -85.92, 0, -0.01, 47.05] }, { datum: 'NAVD88' });
  // 183 m is the stated offset of the lake datum in NAVD88, as a test value.
  const rebased = rebaseElevation(lake, { datum: 'NAVD88', offset: 183 });
  assert.equal(rebased.datum, 'NAVD88');
  near(rebased.at(47.02, -85.97), lake.at(47.02, -85.97) + 183, 1e-9, 'height');
  near(rebased.max, lake.max + 183, 1e-9, 'max');
  assert.equal(lake.datum, 'lake low water datum', 'the source grid is untouched');
  // The lake grid spans 86.00 W to 85.92 W and the land grid 85.92 W to 85.84 W: each answers on its own side.
  const both = joinElevations([land, rebased]);
  assert.equal(both.datum, 'NAVD88');
  assert.equal(both.at(47.02, -85.88), land.at(47.02, -85.88));
  near(both.at(47.02, -85.97), rebased.at(47.02, -85.97), 1e-9, 'lake side');
  assert.ok(Number.isNaN(both.at(10, 10)));
  // Fail closed: different datums, an unknown datum, no grids, and a bad offset are all refused with what to do.
  assert.throws(() => joinElevations([land, lake]), /will not join.*NAVD88.*lake low water datum.*rebaseElevation/);
  assert.throws(() => joinElevations([readElevation(raster(), geo)]), /unknown/);
  assert.throws(() => joinElevations([]), /at least one grid/);
  assert.throws(() => rebaseElevation(lake, { datum: 'NAVD88', offset: Number.NaN }), /offset in metres/);
  assert.throws(() => rebaseElevation(lake, { datum: ' ', offset: 1 }), /datum/);
});

test('a join can pick the lake bed under a land tile that holds the water surface', async () => {
  const { rebaseElevation, joinElevations } = await import('@margoengine/terrain/elevation');
  // Land tile: 190 m everywhere, and a flat 183.5 m "water surface" patch where the lake is. The lake grid: 20 m deep.
  const bed = readElevation({ ...raster(), samples: new Float32Array(W * H).fill(-20) }, geo, { datum: 'lake datum' });
  const land = readElevation({ ...raster(), samples: new Float32Array(W * H).fill(183.5) }, geo, { datum: 'NAVD88' });
  const lake = rebaseElevation(bed, { datum: 'NAVD88', offset: 183 });
  const first = joinElevations([land, lake]);
  assert.equal(first.at(47.02, -85.97), 183.5, 'by default the first valid grid wins, the water surface here');
  const picked = joinElevations([land, lake], { pick: ([ground, deep]) => (deep < ground - 1 ? 1 : 0) });
  near(picked.at(47.02, -85.97), 163, 1e-9, 'lake bed');
  assert.ok(Number.isNaN(picked.at(10, 10)));
  const wrong = joinElevations([land, lake], { pick: () => 5 });
  assert.ok(Number.isNaN(wrong.at(47.02, -85.97)), 'an index with no grid gives NaN, never a made-up height');
});
