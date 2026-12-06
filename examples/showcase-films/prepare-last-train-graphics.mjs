// Last Train graphics data (examples/showcase-films/last-train-graphics.js): open survey data cut down to what the
// explainers draw, written to the asset library's last-tram-2/graphics folder (assets never go in git).
//
// - swissALTIRegio (swisstopo, open data; the 10 m national terrain model as one cloud-optimised GeoTIFF): Switzerland
//   from its 160 m overview for the C3 map, and the Bergün-Preda step at the full 10 m for C6. Only the needed 256 x 256
//   tiles are read, by HTTP range requests (the file is 10 GB).
// - swiss map vector 1000 (swisstopo, open data; the 1:1,000,000 national map): lakes and the national border.
// - Schienennetz (Federal Office of Transport FOT, open data): today's rail network as segments between operating
//   points; each historical line is the shortest path through its named stations, metre or standard gauge.
// - OpenStreetMap (ODbL): the Albula line's ways between Bergün and Preda with their tunnel and bridge tags.
//
// The raw downloads sit in graphics/raw/ (see THIRD-PARTY-NOTICES.md for sources and terms).
// Usage: node examples/showcase-films/prepare-last-train-graphics.mjs [--library=<asset library>/showcase-films]
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const LIBRARY = arg(
  'library',
  process.env.MARGO_ASSET_LIBRARY
    ? join(process.env.MARGO_ASSET_LIBRARY, 'showcase-films')
    : '../Assets/blender-library/showcase-films',
);
const OUT = join(LIBRARY, 'last-tram-2/graphics');
const RAW = join(OUT, 'raw');
const REGIO = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif';
mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------------------------------------------ the COG, by ranges
async function range(url, start, length) {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${start + length - 1}` },
    signal: AbortSignal.timeout(120000),
  });
  if (response.status !== 206) throw new Error(`${url}: range request answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** The image file directories of a BigTIFF or classic TIFF whose directories sit in its first `head` bytes (a COG). */
function directories(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    le = bytes[0] === 0x49;
  const big = dv.getUint16(2, le) === 43;
  const u64 = (o) => Number(dv.getBigUint64(o, le));
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8 };
  const value = (type, o) =>
    type === 3
      ? dv.getUint16(o, le)
      : type === 4
        ? dv.getUint32(o, le)
        : type === 16
          ? u64(o)
          : type === 12
            ? dv.getFloat64(o, le)
            : type === 2
              ? bytes[o]
              : dv.getUint32(o, le);
  const list = [];
  let at = big ? u64(8) : dv.getUint32(4, le);
  while (at) {
    const count = big ? u64(at) : dv.getUint16(at, le),
      tags = {};
    let p = at + (big ? 8 : 2);
    for (let i = 0; i < count; i++, p += big ? 20 : 12) {
      const tag = dv.getUint16(p, le),
        type = dv.getUint16(p + 2, le),
        n = big ? u64(p + 4) : dv.getUint32(p + 4, le);
      const inline = n * (size[type] ?? 1) <= (big ? 8 : 4),
        vo = p + (big ? 12 : 8);
      const base = inline ? vo : big ? u64(vo) : dv.getUint32(vo, le);
      if (base + n * (size[type] ?? 1) > bytes.length)
        throw new Error('a TIFF tag lies beyond the bytes read; read more of the head');
      tags[tag] = Array.from({ length: n }, (_, k) => value(type, base + k * (size[type] ?? 1)));
    }
    list.push(tags);
    at = big ? u64(p) : dv.getUint32(p, le);
  }
  return list;
}

/** TIFF's LZW (compression 5): MSB-first codes of 9 to 12 bits, clear 256, end 257, the code width growing one early. */
function lzw(input, expected) {
  const out = new Uint8Array(expected);
  let o = 0,
    bit = 0,
    width = 9,
    prev = null;
  const table = [];
  const reset = () => {
    table.length = 258;
    for (let i = 0; i < 256; i++) table[i] = Uint8Array.of(i);
    width = 9;
    prev = null;
  };
  reset();
  for (;;) {
    let code = 0;
    for (let k = 0; k < width; k++, bit++) code = (code << 1) | ((input[bit >> 3] >> (7 - (bit & 7))) & 1);
    if (code === 257 || bit > input.length * 8) break;
    if (code === 256) {
      reset();
      continue;
    }
    let entry;
    if (code < table.length) entry = table[code];
    else if (prev) entry = Uint8Array.of(...prev, prev[0]);
    else throw new Error('LZW: a code before any entry');
    out.set(entry.subarray(0, Math.max(0, Math.min(entry.length, expected - o))), o);
    o += entry.length;
    if (prev) table.push(Uint8Array.of(...prev, entry[0]));
    prev = entry;
    if (table.length + 1 >= 1 << width && width < 12) width++;
  }
  return out;
}

/** A box of one level of the swissALTIRegio COG as float metres, north row first (missing samples NaN), with the
 * level's own cell size (an overview's cells are the full grid's times its width over the overview's). */
async function regioWindow(level, { west, north, east, south }) {
  const head = await range(REGIO, 0, 1 << 20);
  const ifds = directories(head);
  const base = ifds[0],
    ifd = ifds[level];
  const [scaleX] = base[33550],
    [, , , e0, n0] = base[33922];
  const factor = base[256][0] / ifd[256][0],
    cell = scaleX * factor;
  if (ifd[259][0] !== 5 || ifd[339][0] !== 3 || ifd[258][0] !== 32) throw new Error('expected LZW float32 tiles');
  const tw = ifd[322][0],
    th = ifd[323][0],
    across = Math.ceil(ifd[256][0] / tw);
  const col0 = Math.round((west - e0) / cell),
    row0 = Math.round((n0 - north) / cell);
  const width = Math.round((east - west) / cell),
    height = Math.round((north - south) / cell);
  const out = new Float32Array(width * height).fill(NaN);
  const tiles = [];
  for (let ty = Math.floor(row0 / th); ty <= Math.floor((row0 + height - 1) / th); ty++)
    for (let tx = Math.floor(col0 / tw); tx <= Math.floor((col0 + width - 1) / tw); tx++) tiles.push([tx, ty]);
  for (let i = 0; i < tiles.length; i += 8)
    await Promise.all(
      tiles.slice(i, i + 8).map(async ([tx, ty]) => {
        const k = ty * across + tx,
          count = ifd[325][k];
        if (!count) return;
        const raw = lzw(await range(REGIO, ifd[324][k], count), tw * th * 4);
        const f = new Float32Array(raw.buffer, 0, tw * th);
        for (let y = 0; y < th; y++) {
          const r = ty * th + y - row0;
          if (r < 0 || r >= height) continue;
          for (let x = 0; x < tw; x++) {
            const c = tx * tw + x - col0;
            if (c >= 0 && c < width && f[y * tw + x] > -1000) out[r * width + c] = f[y * tw + x];
          }
        }
      }),
    );
  return { heights: out, width, height, spacing: cell, west: e0 + col0 * cell, north: n0 - row0 * cell };
}

/** Heights as u16, metres = sample / 4 (0 to 16,383.75 m); a missing sample is 0. */
function writeGrid(name, { heights, ...info }) {
  const u16 = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i++)
    u16[i] = Number.isNaN(heights[i]) ? 0 : Math.max(0, Math.min(65535, Math.round(heights[i] * 4)));
  writeFileSync(join(OUT, `${name}.u16`), u16);
  return {
    file: `${name}.u16`,
    encoding: 'little-endian u16, row-major, row 0 north; metres = sample / 4; 0 = no data',
    ...info,
  };
}

// ------------------------------------------------------------------------------------------------ vectors
/** A GeoPackage geometry as rings or lines of [E, N] (Z and M dropped). */
function geometry(blob) {
  const flags = blob[3],
    envelope = [0, 32, 48, 48, 64][(flags >> 1) & 7];
  const dv = new DataView(blob.buffer, blob.byteOffset + 8 + envelope);
  let p = 0;
  const parts = [];
  const read = () => {
    const le = dv.getUint8(p) === 1;
    let type = dv.getUint32(p + 1, le);
    p += 5;
    let dims = 2;
    if (type & 0x80000000) dims += 1;
    if (type & 0x40000000) dims += 1;
    type &= 0xffff;
    if (type >= 3000) (dims = 4), (type -= 3000);
    else if (type >= 2000) (dims = 3), (type -= 2000);
    else if (type >= 1000) (dims = 3), (type -= 1000);
    const points = () => {
      const n = dv.getUint32(p, le),
        out = [];
      p += 4;
      for (let i = 0; i < n; i++, p += 8 * dims) out.push([dv.getFloat64(p, le), dv.getFloat64(p + 8, le)]);
      return out;
    };
    if (type === 1) {
      parts.push([[dv.getFloat64(p, le), dv.getFloat64(p + 8, le)]]);
      p += 8 * dims;
    } else if (type === 2) parts.push(points());
    else if (type === 8) parts.push(arcs(points()));
    else if (type === 3) {
      const n = dv.getUint32(p, le);
      p += 4;
      for (let i = 0; i < n; i++) parts.push(points());
    } else if ((type >= 4 && type <= 7) || (type >= 9 && type <= 12)) {
      const n = dv.getUint32(p, le);
      p += 4;
      for (let i = 0; i < n; i++) read();
    } else throw new Error(`WKB type ${type}`);
  };
  read();
  return parts;
}

/** A circular string (ISO SQL/MM: each arc through three points) as a polyline of 16 chords an arc. */
function arcs(points) {
  const out = [points[0]];
  for (let i = 2; i < points.length; i += 2) {
    const [a, b, c] = [points[i - 2], points[i - 1], points[i]];
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-9) {
      out.push(b, c);
      continue;
    }
    const s = (p) => p[0] * p[0] + p[1] * p[1];
    const ux = (s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d;
    const uy = (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d;
    const r = Math.hypot(a[0] - ux, a[1] - uy),
      angle = (p) => Math.atan2(p[1] - uy, p[0] - ux);
    const t0 = angle(a),
      wrap = (x) => (((x - t0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // Sweep the way that passes through b.
    let sweep = wrap(angle(c));
    if (wrap(angle(b)) > sweep) sweep -= 2 * Math.PI;
    for (let k = 1; k <= 16; k++)
      out.push([ux + r * Math.cos(t0 + (sweep * k) / 16), uy + r * Math.sin(t0 + (sweep * k) / 16)]);
  }
  return out;
}

/** Douglas-Peucker: the fewest points within `tolerance` metres of the line. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  // A closed ring has no chord to measure from: split it at its farthest point and simplify the halves.
  if (points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) {
    let far = 1;
    for (let i = 1; i < points.length; i++)
      if (
        Math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]) >
        Math.hypot(points[far][0] - points[0][0], points[far][1] - points[0][1])
      )
        far = i;
    return [...simplify(points.slice(0, far + 1), tolerance), ...simplify(points.slice(far), tolerance).slice(1)];
  }
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a],
      [bx, by] = points[b],
      dx = bx - ax,
      dy = by - ay,
      len = Math.hypot(dx, dy) || 1;
    let worst = -1,
      far = 0;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[i][0] - ax) * dy - (points[i][1] - ay) * dx) / len;
      if (d > far) (far = d), (worst = i);
    }
    if (far > tolerance) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
const round = (points) => points.map(([e, n]) => [Math.round(e), Math.round(n)]);

/** swisstopo's approximate WGS84 to LV95 formulas (about 1 m; "Approximate formulas for the transformation between
 * Swiss projection coordinates and WGS84", swisstopo, 2016). */
function lv95(lat, lon) {
  const p = (lat * 3600 - 169028.66) / 10000,
    l = (lon * 3600 - 26782.5) / 10000;
  const e = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3;
  const n = 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3;
  return [e, n];
}

// ------------------------------------------------------------------------------------------------ the rail network
const net = new DatabaseSync(join(RAW, 'schienennetz/schienennetz_2056_de.gpkg'), { readOnly: true });
const nodes = new Map(
  net
    .prepare('select interlis_oid id, Betriebspunkt_Name name, geom from Netzknoten')
    .all()
    .map((r) => [r.id, { name: r.name, at: geometry(r.geom)[0][0] }]),
);
const byName = (name) => {
  const hit = [...nodes].find(([, n]) => n.name === name);
  if (!hit) throw new Error(`no operating point named ${name}`);
  return hit[0];
};
const segments = net
  .prepare('select rAnfangsknoten a, rEndknoten b, Spurweite gauge, geom from Netzsegment')
  .all()
  .map((s) => {
    const line = geometry(s.geom).flat();
    let length = 0;
    for (let i = 1; i < line.length; i++)
      length += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    return { ...s, line, length };
  });

/** The shortest path through `stops` on track of one gauge, as one polyline [E, N] from the first stop to the last. */
function route(stops, gauge) {
  const edges = new Map();
  for (const s of segments) {
    if (s.gauge !== gauge) continue;
    for (const [from, to, forward] of [
      [s.a, s.b, true],
      [s.b, s.a, false],
    ]) {
      if (!edges.has(from)) edges.set(from, []);
      edges.get(from).push({ to, s, forward });
    }
  }
  const path = [];
  // A station may be several operating points ("Landquart", "Landquart [Gleis 5-8]"): any of them starts or ends a leg.
  const points = (name) => {
    const ids = [...nodes].filter(([, n]) => n.name === name || n.name.startsWith(name + ' [')).map(([id]) => id);
    if (!ids.length) throw new Error(`no operating point named ${name}`);
    return ids;
  };
  let from = points(stops[0]);
  for (let k = 1; k < stops.length; k++) {
    const goals = new Set(points(stops[k]));
    const dist = new Map(from.map((id) => [id, 0])),
      back = new Map(),
      open = new Set(from);
    let reached = null;
    while (open.size) {
      let at = null;
      for (const n of open) if (at === null || dist.get(n) < dist.get(at)) at = n;
      open.delete(at);
      if (goals.has(at)) {
        reached = at;
        break;
      }
      for (const e of edges.get(at) ?? []) {
        const d = dist.get(at) + e.s.length;
        if (d < (dist.get(e.to) ?? Infinity)) dist.set(e.to, d), back.set(e.to, e), open.add(e.to);
      }
    }
    if (!reached) throw new Error(`no ${gauge} track from ${stops[k - 1]} to ${stops[k]}`);
    const leg = [];
    for (let n = reached; back.has(n); ) {
      const e = back.get(n);
      leg.unshift(e.forward ? e.s.line : [...e.s.line].reverse());
      n = e.forward ? e.s.a : e.s.b;
    }
    from = [reached];
    for (const piece of leg) path.push(...(path.length ? piece.slice(1) : piece));
  }
  return round(simplify(path, 15));
}

// Each line's stations and dates from the film's sources (sources.md: S1 ICOMOS 2008, S3 RhB, S7 Albula, S19 SNM).
const ROUTES = [
  { id: 'rigi', name: 'Vitznau–Rigi', stops: ['Vitznau', 'Rigi Kulm'], gauge: 'mm1435', opened: 1871, rack: true },
  {
    id: 'landquart-davos',
    name: 'Landquart–Davos',
    stops: ['Landquart', 'Klosters Platz', 'Davos Platz'],
    gauge: 'mm1000',
    opened: 1889,
  },
  {
    id: 'chur-thusis',
    name: 'Landquart–Chur–Thusis',
    stops: ['Landquart', 'Chur', 'Reichenau-Tamins', 'Thusis'],
    gauge: 'mm1000',
  },
  {
    id: 'albula',
    name: 'Albula line',
    stops: ['Thusis', 'Filisur', 'Bergün/Bravuogn', 'Preda', 'Bever', 'Samedan', 'Celerina', 'St. Moritz'],
    gauge: 'mm1000',
    opened: 1903,
    electric: 1919,
  },
  { id: 'davos-filisur', name: 'Davos–Filisur', stops: ['Davos Platz', 'Filisur'], gauge: 'mm1000' },
  {
    id: 'engadine',
    name: 'Engadine line',
    stops: ['Bever', 'Zernez', 'Scuol-Tarasp'],
    gauge: 'mm1000',
    opened: 1913,
    electric: 1913,
  },
  {
    id: 'bernina',
    name: 'Bernina line',
    stops: ['St. Moritz', 'Pontresina', 'Ospizio Bernina', 'Poschiavo', 'Campocologno', 'Tirano'],
    gauge: 'mm1000',
    opened: 1910,
    electric: 1910,
  },
  {
    id: 'gotthard',
    name: 'Gotthard line',
    stops: ['Erstfeld', 'Göschenen', 'Airolo', 'Biasca'],
    gauge: 'mm1435',
    electric: 1920,
  },
];
const PLACES = [
  ['Zürich', 'Zürich HB'],
  ['Bern', 'Bern'],
  ['Luzern', 'Luzern'],
  ['Genève', 'Genève'],
  ['Basel', 'Basel SBB'],
  ['Rigi', 'Rigi Kulm'],
  ['Landquart', 'Landquart'],
  ['Chur', 'Chur'],
  ['Davos', 'Davos Platz'],
  ['Klosters', 'Klosters Platz'],
  ['Thusis', 'Thusis'],
  ['Filisur', 'Filisur'],
  ['Bergün', 'Bergün/Bravuogn'],
  ['Preda', 'Preda'],
  ['St. Moritz', 'St. Moritz'],
  ['Scuol', 'Scuol-Tarasp'],
  ['Tirano', 'Tirano'],
  ['Erstfeld', 'Erstfeld'],
  ['Göschenen', 'Göschenen'],
  ['Airolo', 'Airolo'],
  ['Biasca', 'Biasca'],
].map(([label, name]) => ({ label, name, at: round([nodes.get(byName(name)).at])[0] }));

// ------------------------------------------------------------------------------------------------ write
const MAP = { west: 2470000, east: 2850000, south: 1060000, north: 1310000 };
const map = new DatabaseSync(join(RAW, 'map1000/SMV1000-4-ALLLAYERS-CHLV95_NONE-GPKG/SMV1000.gpkg'), {
  readOnly: true,
});
const inside = ([e, n], pad = 0) =>
  e > MAP.west - pad && e < MAP.east + pad && n > MAP.south - pad && n < MAP.north + pad;
const lakes = map
  .prepare('select NAME name, SHAPEAREA area, SHAPE g from T22_DKM1M_GEWAESSER_PLY where SHAPEAREA > 4e6')
  .all()
  .flatMap((r) => geometry(r.g).map((ring) => ({ name: r.name, ring })))
  .filter(({ ring }) => ring.some((p) => inside(p)))
  .map(({ name, ring }) => ({ name, ring: round(simplify(ring, 60)) }))
  .filter(({ ring }) => ring.length > 3);
// The national border and Graubünden: swissBOUNDARIES3D's country and canton polygons, each outer ring.
const bounds = new DatabaseSync(join(RAW, 'boundaries/swissBOUNDARIES3D_1_5_LV95_LN02.gpkg'), { readOnly: true });
const outer = (rows) => rows.flatMap((r) => geometry(r.geom)).sort((a, b) => b.length - a.length)[0];
const border = [round(simplify(outer(bounds.prepare("select geom from tlm_landesgebiet where icc = 'CH'").all()), 40))];
const graubuenden = round(
  simplify(outer(bounds.prepare('select geom from tlm_kantonsgebiet where kantonsnummer = 18').all()), 40),
);

const grids = { switzerland: writeGrid('switzerland-160m', await regioWindow(3, MAP)) };
console.log(`switzerland: ${grids.switzerland.width} x ${grids.switzerland.height} at ${grids.switzerland.spacing} m`);
const routes = ROUTES.map(({ stops, gauge, ...r }) => ({ ...r, gauge, stops, line: route(stops, gauge) }));
writeFileSync(
  join(OUT, 'map.json'),
  JSON.stringify({
    crs: 'EPSG:2056 (LV95), metres',
    bounds: MAP,
    grid: grids.switzerland,
    border: border[0],
    graubuenden,
    lakes,
    routes,
    places: PLACES,
  }) + '\n',
);
console.log(
  `map.json: ${lakes.length} lakes, border ${border[0].length} points, ${routes.map((r) => `${r.id} ${r.line.length}`).join(', ')}`,
);

// The Bergün-Preda step at 10 m, and the line through it from OpenStreetMap with its tunnels and bridges.
const STEP = { west: 2773500, east: 2781500, south: 1159500, north: 1169500 };
const albulaGrid = writeGrid('albula-10m', await regioWindow(0, STEP));
const osm = JSON.parse(readFileSync(join(RAW, 'osm-albula/berguen-preda.json'), 'utf8'));
const ways = osm.elements
  .filter(
    (w) => w.type === 'way' && w.tags?.railway === 'narrow_gauge' && !/siding|yard|spur/.test(w.tags.service ?? ''),
  )
  .map((w) => ({
    id: w.id,
    tunnel: w.tags.tunnel === 'yes' || w.tags.tunnel === 'building_passage',
    bridge: w.tags.bridge === 'yes' || w.tags.bridge === 'viaduct',
    name: w.tags['tunnel:name'] ?? w.tags['bridge:name'] ?? w.tags.name ?? null,
    line: w.geometry.map((g) => lv95(g.lat, g.lon)),
  }));
// Chain the main line's ways from Bergün to Preda: start at the way nearest Bergün and follow shared end nodes.
const at = (name) => nodes.get(byName(name)).at;
const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const berguen = at('Bergün/Bravuogn'),
  preda = at('Preda');
const pool = [...ways];
const chain = pool.splice(
  pool.reduce(
    (b, w, i) =>
      Math.min(near(w.line[0], berguen), near(w.line.at(-1), berguen)) <
      Math.min(near(pool[b].line[0], berguen), near(pool[b].line.at(-1), berguen))
        ? i
        : b,
    0,
  ),
  1,
);
if (near(chain[0].line[0], berguen) > near(chain[0].line.at(-1), berguen)) chain[0].line.reverse();
while (near(chain.at(-1).line.at(-1), preda) > 150) {
  const end = chain.at(-1).line.at(-1);
  const options = pool
    .map((w, i) => ({ i, d: Math.min(near(w.line[0], end), near(w.line.at(-1), end)) }))
    .filter((o) => o.d < 3);
  if (!options.length) throw new Error(`the Albula ways stop ${Math.round(near(end, preda))} m short of Preda`);
  // Of the ways that continue here (a station's loops), the one whose far end lies nearest Preda.
  const pick = options.sort(
    (a, b) =>
      Math.min(near(pool[a.i].line[0], preda), near(pool[a.i].line.at(-1), preda)) -
      Math.min(near(pool[b.i].line[0], preda), near(pool[b.i].line.at(-1), preda)),
  )[0];
  const [w] = pool.splice(pick.i, 1);
  if (near(w.line[0], end) > near(w.line.at(-1), end)) w.line.reverse();
  chain.push(w);
}
const alignment = chain.map(({ line, ...w }) => ({ ...w, line: round(line) }));
writeFileSync(
  join(OUT, 'albula.json'),
  JSON.stringify({ crs: 'EPSG:2056 (LV95), metres', bounds: STEP, grid: albulaGrid, berguen, preda, alignment }) + '\n',
);
console.log(
  `albula.json: ${alignment.length} ways, ${alignment.filter((w) => w.tunnel).length} tunnels, ${alignment.filter((w) => w.bridge).length} bridges`,
);
