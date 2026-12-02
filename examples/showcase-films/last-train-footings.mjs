// Last Train's footing check: every structure that stands on the ground (viaduct piers, tunnel portals, the station,
// the village's chalets and church) must meet the ground the film draws. For each footing (the pieces of a structure
// whose plan boxes overlap, merged; its vertices within 5 cm of its lowest point) it reads the terrain the film draws
// near the camera: the finest survey that covers a point (0.5 m corridor, 2 m, 8 m, 30 m, as last-train.js `height`),
// read on the 0.5 m lattice of the stream's finest rings (TerrainStream's cells are its tile spacing), and reports how
// far each footing's lowest corner stands above that ground. Fails (exit 1) when any stands more than `--tolerance`
// metres (default 0.05) clear of it. The grouping and the clipmap read are the engine's `footingClearance`
// (@margoengine/terrain/height-grid); this file holds only the valley's assets and survey: a pier "sitting in mid air" (Scott, draft 01). Sinking into the ground is how a
// footing is built and passes.
//   node examples/showcase-films/last-train-footings.mjs [--library=<asset library>] [--tolerance=0.05]
// The library defaults to MARGO_ASSET_LIBRARY, else C:\Development\Assets\blender-library.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { footingClearance } from '@margoengine/terrain/height-grid';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const library = arg('library', process.env.MARGO_ASSET_LIBRARY ?? 'C:\\Development\\Assets\\blender-library');
const tolerance = Number(arg('tolerance', '0.05'));
const root = join(library, 'alpine-railway/valley/valley-film');

/** The film's ground height: the finest survey covering (x, z), bilinear (as last-train.js `height`). */
export function filmHeight(terrainFolder) {
  const info = JSON.parse(readFileSync(join(terrainFolder, 'terrain.json'), 'utf8'));
  const grid = (name) => {
    const g = info.grids[name],
      raw = new Uint16Array(readFileSync(join(terrainFolder, g.file)).buffer.slice(0)),
      { width, height, spacing, origin } = g;
    return {
      inside: (x, z) => x >= origin[0] && z >= origin[1] && x <= origin[0] + (width - 1) * spacing && z <= origin[1] + (height - 1) * spacing,
      sample(x, z) {
        const fx = Math.min(Math.max((x - origin[0]) / spacing, 0), width - 1.000001),
          fz = Math.min(Math.max((z - origin[1]) / spacing, 0), height - 1.000001);
        const i = Math.floor(fx), j = Math.floor(fz), s = fx - i, t = fz - j, k = j * width + i, h = (q) => 500 + raw[q] / 16;
        return (h(k) * (1 - s) + h(k + 1) * s) * (1 - t) + (h(k + width) * (1 - s) + h(k + width + 1) * s) * t;
      },
    };
  };
  const grids = ['corridor', 'near', 'mid', 'far'].filter((n) => info.grids[n]).map(grid);
  return (x, z) => (grids.find((g) => g.inside(x, z)) ?? grids[grids.length - 1]).sample(x, z);
}

const multiply = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const trs = (n) => {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1], t = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
};

/** The world positions and indices of the nodes of `file` whose names match `pattern`. */
export function footings(file, pattern) {
  const gl = JSON.parse(readFileSync(join(root, 'gltf', file + '.gltf'), 'utf8')),
    bin = readFileSync(join(root, 'gltf', gl.buffers[0].uri));
  const read = (i) => {
    const a = gl.accessors[i], v = gl.bufferViews[a.bufferView], off = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const C = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType], n = { SCALAR: 1, VEC3: 3 }[a.type];
    return new C(bin.buffer.slice(off, off + a.count * n * C.BYTES_PER_ELEMENT));
  };
  const world = new Array(gl.nodes.length);
  const visit = (i, parent) => {
    world[i] = multiply(parent, trs(gl.nodes[i]));
    for (const c of gl.nodes[i].children ?? []) visit(c, world[i]);
  };
  const roots = gl.scenes[gl.scene ?? 0].nodes;
  for (const r of roots) visit(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const out = [];
  gl.nodes.forEach((node, index) => {
    if (node.mesh === undefined || !pattern.test(node.name ?? '') || !world[index]) return;
    const m = world[index], positions = [], indices = [];
    for (const p of gl.meshes[node.mesh].primitives) {
      const P = read(p.attributes.POSITION), I = p.indices !== undefined ? read(p.indices) : null, first = positions.length / 3;
      for (let i = 0; i < P.length; i += 3) {
        const [x, y, z] = [P[i], P[i + 1], P[i + 2]];
        positions.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      if (I) for (const i of I) indices.push(first + i);
    }
    out.push({ node: node.name, positions, indices });
  });
  return out;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('last-train-footings.mjs')) {
  const ground = filmHeight(join(root, 'terrain'));
  const checks = [
    ['structures', /_piers$|_portals$/],
    ['station', /^station_(building|platform)$/],
    ['village', /_body$/],
  ];
  const rows = [];
  for (const [file, pattern] of checks)
    for (const { node, positions, indices } of footings(file, pattern))
      for (const f of footingClearance(positions, indices, ground, { cell: 0.5 }))
        rows.push({ node, x: +f.x.toFixed(1), z: +f.z.toFixed(1), clear: +f.clearance.toFixed(3) });
  rows.sort((a, b) => b.clear - a.clear);
  const bad = rows.filter((r) => r.clear > tolerance);
  console.log(`${rows.length} footings; ${bad.length} stand more than ${tolerance} m clear of the drawn ground`);
  if (bad.length) console.table(bad);
  process.exitCode = bad.length ? 1 : 0;
}
