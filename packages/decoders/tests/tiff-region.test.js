// Windowed and decimated TIFF reads: openTIFF(bytes).read(0, signal, region) decodes only the strips or tiles that meet a
// rectangle and holds only its samples, so a raster far too large to decode whole (a 117 million sample USGS 3DEP tile)
// can be read a window at a time. The samples must be those of a whole read, and the georeference the region's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { openTIFF } from '../dist/tiff.js';
import { geoRegion, readGeoTIFF } from '../dist/geotiff.js';

const T = { short: 3, long: 4, double: 12 };
const SIZE = { 3: 2, 4: 4, 12: 8 };
const value = (x, y) => y * 1000 + x; // exact in float32 for these sizes

/**
 * A little-endian float32 GeoTIFF. `tile: [tw, th]` makes it tiled, `rows` makes strips of that many rows. `block(bx, by)`
 * gives a block's raw bytes or null for a block that is not stored (offset 0, count 0). 0.001 degree pixels, top-left
 * corner at 47.000 N, 85.000 W, EPSG:4269.
 */
function build({ width, height, tile, rows, deflate = false, block, point = false }) {
  const [tw, th] = tile ?? [width, rows];
  const across = Math.ceil(width / tw),
    down = Math.ceil(height / th),
    blocks = [];
  for (let by = 0; by < down; by++)
    for (let bx = 0; bx < across; bx++) {
      const supplied = block?.(bx, by);
      if (supplied === null) {
        blocks.push(null);
        continue;
      }
      const raw = supplied ?? Buffer.alloc(tw * th * 4);
      if (!supplied) {
        const f = new Float32Array(tw * th);
        for (let y = 0; y < th; y++)
          for (let x = 0; x < tw; x++) f[y * tw + x] = value(bx * tw + x, by * th + y);
        Buffer.from(f.buffer).copy(raw);
      }
      blocks.push(deflate ? deflateSync(raw) : raw);
    }
  const entries = [
    [256, T.long, [width]],
    [257, T.long, [height]],
    [258, T.short, [32]],
    [259, T.short, [deflate ? 8 : 1]],
    [262, T.short, [1]],
    [277, T.short, [1]],
    ...(tile
      ? [[322, T.long, [tw]], [323, T.long, [th]], [324, T.long, blocks.map(() => 0)], [325, T.long, blocks.map((b) => b?.length ?? 0)]]
      : [[273, T.long, blocks.map(() => 0)], [278, T.long, [th]], [279, T.long, blocks.map((b) => b?.length ?? 0)]]),
    [339, T.short, [3]],
    [33550, T.double, [0.001, 0.001, 0]],
    [33922, T.double, [0, 0, 0, -85, 47, 0]],
    [34735, T.short, [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, point ? 2 : 1, 2048, 0, 1, 4269]],
  ].sort((a, b) => a[0] - b[0]);
  const ifdSize = 2 + entries.length * 12 + 4;
  let heap = 8 + ifdSize;
  const table = Buffer.alloc(ifdSize),
    heapParts = [],
    patch = {};
  table.writeUInt16LE(entries.length, 0);
  const write = (b, type, v, i) =>
    type === T.short ? b.writeUInt16LE(v, i * 2) : type === T.long ? b.writeUInt32LE(v, i * 4) : b.writeDoubleLE(v, i * 8);
  entries.forEach(([id, type, values], n) => {
    const at = 2 + n * 12,
      data = Buffer.alloc(values.length * SIZE[type]);
    values.forEach((v, i) => write(data, type, v, i));
    table.writeUInt16LE(id, at);
    table.writeUInt16LE(type, at + 2);
    table.writeUInt32LE(values.length, at + 4);
    if (data.length <= 4) data.copy(table, at + 8);
    else {
      table.writeUInt32LE(heap, at + 8);
      patch[id] = heap;
      heapParts.push(data, Buffer.alloc(data.length % 2));
      heap += data.length + (data.length % 2);
    }
  });
  const head = Buffer.alloc(8);
  head.write('II', 0, 'latin1');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  const heapBytes = Buffer.concat(heapParts);
  let at = 8 + ifdSize + heapBytes.length;
  const body = [];
  blocks.forEach((b, i) => {
    if (!b) return;
    const where = at;
    at += b.length;
    body.push(b);
    heapBytes.writeUInt32LE(where, patch[tile ? 324 : 273] - (8 + ifdSize) + i * 4);
  });
  return new Uint8Array(Buffer.concat([head, table, heapBytes, ...body]));
}

const crop = (page, x, y, w, h, step = 1) => {
  const out = [];
  for (let j = 0; j < Math.ceil(h / step); j++)
    for (let i = 0; i < Math.ceil(w / step); i++) out.push(page.samples[(y + j * step) * page.width + x + i * step]);
  return out;
};

for (const [name, options] of [
  ['tiled, uncompressed', { tile: [32, 16] }],
  ['tiled, deflate', { tile: [32, 16], deflate: true }],
  ['striped, uncompressed', { rows: 10 }],
  ['striped, deflate', { rows: 10, deflate: true }],
]) {
  test(`a region of a ${name} page holds the samples of the whole read, whole or decimated`, () => {
    const file = openTIFF(build({ width: 100, height: 70, ...options })),
      whole = file.read(0);
    assert.equal(whole.samples[69 * 100 + 99], value(99, 69));
    for (const [x, y, w, h, step] of [
      [0, 0, 100, 70, 1],
      [30, 14, 40, 20, 1], // across tile and strip seams
      [95, 65, 5, 5, 1], // the partial blocks at the bottom right
      [3, 2, 90, 60, 4],
      [1, 1, 98, 68, 7],
      [64, 48, 1, 1, 1],
    ]) {
      const page = file.read(0, undefined, { x, y, width: w, height: h, step });
      assert.equal(page.width, Math.ceil(w / step));
      assert.equal(page.height, Math.ceil(h / step));
      assert.equal(page.samples.length, page.width * page.height, 'only the region is held');
      assert.deepEqual(Array.from(page.samples), crop(whole, x, y, w, h, step), `${x},${y} ${w}x${h} step ${step}`);
      assert.deepEqual(page.region, { x, y, step, fullWidth: 100, fullHeight: 70 });
    }
  });
}

test('a block that does not meet the region is never decompressed', () => {
  // Every block but the four around (40, 20) holds bytes that are not a deflate stream: a whole read cannot decode them.
  const garbage = Buffer.from('not a deflate stream at all, so inflating it fails');
  const bytes = build({
    width: 100,
    height: 70,
    tile: [32, 16],
    deflate: true,
    block: (bx, by) => ([1, 2].includes(bx) && [1, 2].includes(by) ? undefined : garbage),
  });
  assert.throws(() => openTIFF(bytes).read(0));
  const page = openTIFF(bytes).read(0, undefined, { x: 40, y: 20, width: 20, height: 10 });
  assert.equal(page.samples[0], value(40, 20));
  assert.equal(page.samples[9 * 20 + 19], value(59, 29));
});

test('a page too large to hold whole reads a window within the maxPixels bound', () => {
  // 20,000 by 20,000 samples (400 million, over the 2^26 default): only the one 1,024 square tile at (3, 5) is stored.
  const bytes = build({
    width: 20000,
    height: 20000,
    tile: [1024, 1024],
    block: (bx, by) => (bx === 3 && by === 5 ? undefined : null),
  });
  const file = openTIFF(bytes);
  assert.throws(() => file.read(0), { code: 'failed', message: /exceeds sample bound/ }, 'a whole read is refused');
  const x = 3 * 1024 + 10,
    y = 5 * 1024 + 20,
    page = file.read(0, undefined, { x, y, width: 30, height: 12 });
  assert.equal(page.samples.length, 360, 'the memory held is the region, not 400 million samples');
  assert.equal(page.samples[0], value(x, y));
  assert.equal(page.samples[359], value(x + 29, y + 11));
  const overview = file.read(0, undefined, { x: 3 * 1024, y: 5 * 1024, width: 1024, height: 1024, step: 16 });
  assert.equal(overview.samples.length, 64 * 64);
  assert.equal(overview.samples[65], value(3 * 1024 + 16, 5 * 1024 + 16));
  assert.throws(() => file.read(0, undefined, { x: 0, y: 0, width: 20000, height: 20000 }), /exceeds sample bound/, 'a region is bounded by what it holds');
});

test('header() gives the size, tags and georeference of a page without allocating its pixels', () => {
  const file = openTIFF(build({ width: 20000, height: 20000, tile: [1024, 1024], block: () => null })),
    header = file.header(0);
  assert.deepEqual([header.width, header.height, header.bits, header.samplesPerPixel], [20000, 20000, 32, 1]);
  assert.equal('samples' in header, false);
  const info = readGeoTIFF(header);
  assert.deepEqual(info.crs.epsg, 4269);
  assert.deepEqual(info.box, [-85, 27, -65, 47]);
  assert.throws(() => file.header(1), /page index/);
});

test('geoRegion picks the pixels of a window and the region page carries its own georeference', () => {
  const file = openTIFF(build({ width: 100, height: 70, tile: [32, 16] })),
    info = readGeoTIFF(file.header(0)),
    window = { south: 46.93, west: -84.95, north: 46.97, east: -84.9 };
  const region = geoRegion(info, window);
  // Sample centres lie at -85 + 0.001 (i + 0.5): the window's samples are columns 50..99 and rows 30..69, and a
  // one sample ring is kept on each side that the raster allows (column 100 and row 70 do not exist).
  assert.deepEqual(region, { x: 48, y: 28, width: 52, height: 42, step: 1 });
  const page = file.read(0, undefined, region),
    georeference = readGeoTIFF(page);
  assert.equal(georeference.raster, 'area');
  const [a, , c, , e, f] = georeference.transform;
  // The region's first sample is stored sample (48, 28): centre longitude -85 + 0.001 * 48.5, latitude 47 - 0.001 * 28.5.
  assert.ok(Math.abs(a * 0.5 + c - (-85 + 0.001 * 48.5)) < 1e-12);
  assert.ok(Math.abs(e * 0.5 + f - (47 - 0.001 * 28.5)) < 1e-12);
  assert.equal(page.samples[0], value(48, 28));
  // A decimated read is point samples at the kept stored samples' centres, spaced by the step.
  const coarse = geoRegion(info, window, { maxSamples: 10 }),
    cpage = file.read(0, undefined, coarse),
    cgeo = readGeoTIFF(cpage);
  assert.equal(coarse.step, 6);
  assert.equal(cgeo.raster, 'point');
  assert.ok(Math.abs(cgeo.transform[0] - 0.006) < 1e-12);
  assert.ok(Math.abs(cgeo.transform[2] - (-85 + 0.001 * (coarse.x + 0.5))) < 1e-12);
  assert.equal(cpage.samples[1], value(coarse.x + 6, coarse.y));
});

test('regions and windows that cannot be read are refused with what to pass', () => {
  const file = openTIFF(build({ width: 100, height: 70, tile: [32, 16] })),
    info = readGeoTIFF(file.header(0));
  for (const bad of [
    { x: -1, y: 0, width: 5, height: 5 },
    { x: 0, y: 0, width: 0, height: 5 },
    { x: 0.5, y: 0, width: 5, height: 5 },
    { x: 0, y: 0, width: 5, height: 5, step: 0 },
    { x: 98, y: 0, width: 5, height: 5 },
    { x: 0, y: 68, width: 5, height: 5 },
  ])
    assert.throws(() => file.read(0, undefined, bad), RangeError, JSON.stringify(bad));
  assert.throws(() => geoRegion(info, { south: 10, west: 10, north: 11, east: 11 }), /misses the raster/);
  assert.throws(() => geoRegion(info, { south: 47, west: -85, north: 46, east: -84 }), /south below north/);
  assert.throws(() => geoRegion(info, { south: 46.9, west: -85, north: 47, east: -84.9 }, { step: 0 }), /step/);
  assert.throws(() => geoRegion({ ...info, transform: null }, { south: 46.9, west: -85, north: 47, east: -84.9 }), /georeferenced/);
  assert.throws(() => geoRegion({ ...info, transform: [0.001, 0.0005, -85, 0, -0.001, 47] }, { south: 46.9, west: -85, north: 47, east: -84.9 }), /north-up/);
});
