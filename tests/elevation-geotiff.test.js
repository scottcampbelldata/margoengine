// A real elevation path end to end (GAP-FILM-ELEVATION): a GeoTIFF written here byte by byte from TIFF 6.0 (Adobe 1992,
// sections 2, 13, 14 and 15: the header, the image file directory, LZW, tiles) and OGC GeoTIFF 1.1 (OGC 19-008r4: the model
// pixel scale and tiepoint and the GeoKey directory), in float32 strips (uncompressed and LZW) and in int16 Deflate tiles,
// is read by `@margoengine/decoders/tiff` and `/geotiff`, cropped by `@margoengine/terrain/elevation`, resampled to local
// metres and handed to the physics `TerrainBed` as its starting elevations.
import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { openTIFF } from '@margoengine/decoders/tiff';
import { readGeoTIFF } from '@margoengine/decoders/geotiff';
import { elevationField, readElevation } from '@margoengine/terrain/elevation';
import { TerrainBed } from '@margoengine/physics/earth';
import { PhysicsWorld } from '@margoengine/physics/world';

// A 40 by 30 grid of 3 arc-second cells (as the NOAA NCEI Great Lakes grids), top-left corner 47.05 N, 85.20 W, of a
// basin: depth grows away from a shoal at 47.035 N, 85.18 W. Sample (30, 12) is missing (-9999).
const W = 40,
  H = 30,
  STEP = 3 / 3600,
  WEST = -85.2,
  NORTH = 47.05,
  lonOf = (i) => WEST + STEP * (i + 0.5),
  latOf = (j) => NORTH - STEP * (j + 0.5),
  depth = (lat, lon) => -10 - 40 * Math.hypot((lat - 47.035) / 0.01, (lon + 85.18) / 0.015);
const grid = new Float32Array(W * H);
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) grid[j * W + i] = depth(latOf(j), lonOf(i));
grid[12 * W + 30] = -9999;

/** LZW as TIFF 6.0 section 13 writes it: MSB-first codes, 9 to 12 bits, Clear 256 first, EndOfInformation 257 last. */
function lzw(bytes) {
  const out = [];
  let acc = 0,
    nbits = 0,
    width = 9,
    table = new Map(),
    next = 258;
  const put = (code) => {
    acc = (acc << width) | code;
    nbits += width;
    while (nbits >= 8) {
      out.push((acc >>> (nbits - 8)) & 255);
      nbits -= 8;
    }
    acc &= (1 << nbits) - 1;
  };
  const reset = () => {
    table = new Map();
    for (let k = 0; k < 256; k++) table.set(String.fromCharCode(k), k);
    next = 258;
    width = 9;
  };
  reset();
  put(256);
  let w = '';
  for (const byte of bytes) {
    const c = String.fromCharCode(byte),
      wc = w + c;
    if (table.has(wc)) {
      w = wc;
      continue;
    }
    put(table.get(w));
    table.set(wc, next++);
    // The reader adds each entry one code later than the writer and widens one entry early (TIFF's "early change"),
    // so the writer widens once entry 511 (1023, 2047) is in its table.
    if (next === 512) width = 10;
    else if (next === 1024) width = 11;
    else if (next === 2048) width = 12;
    if (next === 4094) {
      put(256);
      reset();
    }
    w = c;
  }
  if (w) put(table.get(w));
  put(257);
  if (nbits) out.push((acc << (8 - nbits)) & 255);
  return new Uint8Array(out);
}

/**
 * A little-endian single-image GeoTIFF. `layout` is { strips: rowsPerStrip } or { tile: [w, h] }; `type` 'f32' or 'i16';
 * `compression` 1 (none), 5 (LZW) or 8 (Deflate).
 */
function geotiff({ type, compression, strips, tile }) {
  const bps = type === 'f32' ? 4 : 2,
    sample = (i, j) => (i < W && j < H ? grid[j * W + i] : 0),
    chunk = (x0, y0, cw, ch) => {
      const view = new DataView(new ArrayBuffer(cw * ch * bps));
      for (let y = 0; y < ch; y++)
        for (let x = 0; x < cw; x++) {
          const v = sample(x0 + x, y0 + y),
            at = (y * cw + x) * bps;
          if (type === 'f32') view.setFloat32(at, v, true);
          else view.setInt16(at, Math.round(v), true);
        }
      const raw = new Uint8Array(view.buffer);
      return compression === 5 ? lzw(raw) : compression === 8 ? new Uint8Array(deflateSync(raw)) : raw;
    };
  const chunks = [];
  if (strips) for (let y = 0; y < H; y += strips) chunks.push(chunk(0, y, W, Math.min(strips, H - y)));
  else
    for (let y = 0; y < H; y += tile[1])
      for (let x = 0; x < W; x += tile[0]) chunks.push(chunk(x, y, tile[0], tile[1]));
  // Directory entries: tag, field type (3 SHORT, 4 LONG, 12 DOUBLE, 2 ASCII), values.
  const geokeys = [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4269];
  const entries = [
    [256, 4, [W]],
    [257, 4, [H]],
    [258, 3, [bps * 8]],
    [259, 3, [compression]],
    [262, 3, [1]],
    [277, 3, [1]],
    [284, 3, [1]],
    [339, 3, [type === 'f32' ? 3 : 2]],
    [33550, 12, [STEP, STEP, 0]],
    [33922, 12, [0, 0, 0, WEST, NORTH, 0]],
    [34735, 3, geokeys],
    [42113, 2, '-9999'],
  ];
  if (strips) entries.push([273, 4, chunks.map(() => 0)], [278, 4, [strips]], [279, 4, chunks.map((c) => c.length)]);
  else
    entries.push(
      [322, 3, [tile[0]]],
      [323, 3, [tile[1]]],
      [324, 4, chunks.map(() => 0)],
      [325, 4, chunks.map((c) => c.length)],
    );
  entries.sort((a, b) => a[0] - b[0]);
  const size = { 2: 1, 3: 2, 4: 4, 12: 8 },
    valueBytes = (e) => (e[1] === 2 ? e[2].length + 1 : e[2].length * size[e[1]]);
  // Layout: header 8, the directory, then values over 4 bytes, then the chunks.
  const dirBytes = 2 + entries.length * 12 + 4;
  let cursor = 8 + dirBytes;
  const offsets = entries.map((e) => {
    if (valueBytes(e) <= 4) return -1;
    const at = cursor;
    cursor += valueBytes(e) + (valueBytes(e) & 1);
    return at;
  });
  const chunkAt = [];
  for (const c of chunks) {
    chunkAt.push(cursor);
    cursor += c.length;
  }
  const offsetTag = strips ? 273 : 324;
  for (const e of entries) if (e[0] === offsetTag) e[2] = chunkAt;
  const out = new Uint8Array(cursor),
    view = new DataView(out.buffer);
  out.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, entries.length, true);
  const write = (at, e) => {
    if (e[1] === 2) for (let k = 0; k < e[2].length; k++) out[at + k] = e[2].charCodeAt(k);
    else
      e[2].forEach((v, k) => {
        if (e[1] === 3) view.setUint16(at + 2 * k, v, true);
        else if (e[1] === 4) view.setUint32(at + 4 * k, v, true);
        else view.setFloat64(at + 8 * k, v, true);
      });
  };
  entries.forEach((e, k) => {
    const at = 10 + 12 * k;
    view.setUint16(at, e[0], true);
    view.setUint16(at + 2, e[1], true);
    view.setUint32(at + 4, e[1] === 2 ? e[2].length + 1 : e[2].length, true);
    if (offsets[k] < 0) write(at + 8, e);
    else {
      view.setUint32(at + 8, offsets[k], true);
      write(offsets[k], e);
    }
  });
  view.setUint32(10 + 12 * entries.length, 0, true);
  chunks.forEach((c, k) => out.set(c, chunkAt[k]));
  return out;
}

const cases = [
  ['float32 strips, uncompressed', { type: 'f32', compression: 1, strips: 7 }, 1e-4],
  ['float32 strips, LZW', { type: 'f32', compression: 5, strips: 16 }, 1e-4],
  ['int16 tiles, Deflate', { type: 'i16', compression: 8, tile: [16, 16] }, 0.5],
];

for (const [name, layout, eps] of cases)
  test(`a GeoTIFF in ${name} reads back as the grid it was written from, by latitude and longitude`, () => {
    const page = openTIFF(geotiff(layout)).read(0),
      info = readGeoTIFF(page);
    assert.equal(info.crs.epsg, 4269);
    const e = readElevation(page, info, {
      window: { south: 47.03, west: -85.18, north: 47.045, east: -85.16 },
      datum: 'test lake datum',
    });
    assert.equal(e.datum, 'test lake datum');
    assert.equal(e.missing, 1, 'the -9999 sample is missing');
    // Sample centres sit where they were written.
    for (const [j, i] of [
      [6, 26],
      [20, 36],
      [14, 33],
    ]) {
      const lat = latOf(j),
        lon = lonOf(i);
      assert.ok(
        Math.abs(e.at(lat, lon) - depth(lat, lon)) <= eps,
        `(${i}, ${j}) ${e.at(lat, lon)} vs ${depth(lat, lon)}`,
      );
    }
  });

test('the cropped grid in local metres is the TerrainBed the lake bed starts from', () => {
  const page = openTIFF(geotiff({ type: 'f32', compression: 8, tile: [16, 16] })).read(0),
    e = readElevation(page, readGeoTIFF(page)),
    site = { lat: 47.035, lon: -85.18 },
    field = elevationField(e, { site, spacing: 20 });
  // The shoal top is at the site, the world origin: the grid's own bilinear value there.
  assert.ok(
    Math.abs(field(0, 0) - e.at(site.lat, site.lon)) < 0.05,
    `site ${field(0, 0)} vs ${e.at(site.lat, site.lon)}`,
  );
  assert.ok(field(0, 0) > -15, 'the shoal is shallow');
  const shape = { columns: 32, rows: 32, width: 800, depth: 800, centre: [0, 0] },
    world = new PhysicsWorld({ rate: { num: 60, den: 1 } }),
    bed = new TerrainBed();
  world.add(bed, { ...shape, elevations: field });
  const start = bed.elevations().slice();
  // Vertex (c, r) is at r + (rows + 1) c, at x = -400 + 25 c, z = -400 + 25 r; the middle vertex is the site.
  const mid = 16 + 33 * 16;
  assert.ok(Math.abs(start[mid] - field(0, 0)) < 1e-9);
  // 300 m north of the site (z = -300) the bed is the grid at that latitude and longitude: deeper than the shoal top.
  const [la, lo] = field.frame.toGeographic(0, -300),
    north = start[4 + 33 * 16];
  assert.ok(Math.abs(north - e.at(la, lo)) < 0.05, `north ${north} vs ${e.at(la, lo)}`);
  assert.ok(Math.abs(north - depth(la, lo)) < 1.5, `north ${north} vs the written ${depth(la, lo)}`);
  assert.ok(north < start[mid] - 5, 'the bed falls away from the shoal');
  world.advance(3);
  assert.deepEqual(Array.from(bed.elevations()), Array.from(start), 'no writer, no change');
});
