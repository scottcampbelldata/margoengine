// Writes made-up-ship.gltf: the made-up destroyer of the loadShip tests and README (a ship that never existed). Her hull
// is 100 m long, 14.5 m wide and 9 m deep, drawing 5 m: below the waterline each half-breadth is
// (B / 2) (1 - (2x / L)^4) (1 - (z / T)^2), z the depth under the waterline, and above it the sides rise straight to the
// deck. The underwater body's block coefficient is (4/5)(2/3) = 8/15 exactly (each factor's mean over its range), so her
// spec's displacement follows from her dimensions; L/B 6.9 and C_B 0.53 lie inside the hulls empiricalModel's
// regressions were fitted to, so her manoeuvring model is not an extrapolation. Inside: two compartments, a breach low on her starboard side that a
// torpedo opens, a door between them and a hatch on her fore deck under a steel hatch cover.
// Run: node packages/scenes/test/fixtures/made-up-ship/make.mjs
import { writeFileSync } from 'node:fs';

const L = 100, B = 14.5, T = 5, D = 9, stations = 40;
const half = (x, y) => (B / 2) * (1 - (2 * x / L) ** 4) * (y < 0 ? 1 - (y / T) ** 2 : 1);

const meshes = [], nodes = [];
const add = (name, positions, indices, extras, translation) => {
  meshes.push({ positions, indices });
  nodes.push({ name, mesh: meshes.length - 1, ...(translation ? { translation } : {}), ...(extras ? { extras } : {}) });
};

// The hull: a ring per station, starboard from the deck down to the keel and back up the port side, the deck closing it.
{
  const ys = [D - T, (D - T) / 2, 0];
  for (let k = 1; k <= 8; k++) ys.push(-(k * T) / 8);
  const p = [], idx = [], rings = [];
  for (let i = 0; i <= stations; i++) {
    const x = -L / 2 + (i * L) / stations, ring = [];
    for (const y of ys) { p.push(x, y, half(x, y)); ring.push(p.length / 3 - 1); }
    for (const y of ys.slice(0, -1).reverse()) { p.push(x, y, -half(x, y)); ring.push(p.length / 3 - 1); }
    rings.push(ring);
  }
  const n = rings[0].length;
  for (let i = 0; i < stations; i++)
    for (let j = 0; j < n; j++) {
      const a = rings[i][j], b = rings[i][(j + 1) % n], c = rings[i + 1][(j + 1) % n], d = rings[i + 1][j];
      idx.push(a, b, c, a, c, d);
    }
  // Wind it outward: a positive signed volume.
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((k) => p.slice(3 * k, 3 * k + 3));
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  if (v < 0) for (let t = 0; t < idx.length; t += 3) [idx[t + 1], idx[t + 2]] = [idx[t + 2], idx[t + 1]];
  add('Hull', p, idx);
}

const box = (x0, x1, y0, y1, z0, z1) => [
  [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1],
  [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
];
add('Compartment_fore', ...box(0, 20, -2, 3, -2, 2), { 'margo:compartment': 'fore', 'margo:permeability': 0.85 });
add('Compartment_aft', ...box(-20, 0, -2, 3, -2, 2), { 'margo:compartment': 'aft', 'margo:permeability': 0.85 });
// A plane in x and y faces +z (to starboard): the breach, from the fore compartment out through her side.
add('Breach', [-1, -0.5, 0, 1, -0.5, 0, 1, 0.5, 0, -1, 0.5, 0], [0, 1, 2, 0, 2, 3], { 'margo:opening': ['fore', 'outside'], 'margo:damage': 'torpedo' }, [10, -1, 2]);
// A plane in y and z faces -x: the door, from the fore compartment aft.
add('Door', [0, -1, -0.5, 0, -1, 0.5, 0, 1, 0.5, 0, 1, -0.5], [0, 1, 2, 0, 2, 3], { 'margo:opening': ['fore', 'aft'] }, [0, 0, 0]);
// A plane in x and z faces +y: the hatch, from the fore compartment up to the sky, and its steel cover over it.
add('Hatch', [-1.5, 0, -1, 1.5, 0, -1, 1.5, 0, 1, -1.5, 0, 1], [0, 3, 2, 0, 2, 1], { 'margo:opening': ['fore', 'outside'] }, [12, 3, 0]);
add('Hatch_cover', ...box(10.35, 13.65, 3, 3.02, -1.15, 1.15), { 'margo:hatchCover': { opening: 'Hatch', plate: 0.008, material: 'shipGradeA', stiffener: [0.12, 0.01, 0.6], edges: 'resting', segments: 4 } });

// Pack: positions as float32, indices as uint32, one buffer.
const parts = [], accessors = [], bufferViews = [], gltfMeshes = [];
let offset = 0;
const view = (bytes, target) => {
  parts.push(bytes);
  bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
  offset += bytes.length;
  return bufferViews.length - 1;
};
for (const m of meshes) {
  const pos = Buffer.from(new Float32Array(m.positions).buffer), ind = Buffer.from(new Uint32Array(m.indices).buffer);
  const min = [0, 1, 2].map((k) => Math.min(...m.positions.filter((_, i) => i % 3 === k))),
    max = [0, 1, 2].map((k) => Math.max(...m.positions.filter((_, i) => i % 3 === k)));
  accessors.push({ bufferView: view(pos, 34962), componentType: 5126, count: m.positions.length / 3, type: 'VEC3', min, max });
  accessors.push({ bufferView: view(ind, 34963), componentType: 5125, count: m.indices.length, type: 'SCALAR' });
  gltfMeshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
}
const buffer = Buffer.concat(parts);
const doc = {
  asset: { version: '2.0', generator: 'Margo test fixture (made up)' },
  scene: 0,
  scenes: [{ name: 'made-up destroyer', nodes: nodes.map((_, i) => i) }],
  nodes,
  meshes: gltfMeshes,
  accessors,
  bufferViews,
  buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${buffer.toString('base64')}` }],
};
writeFileSync(new URL('./made-up-ship.gltf', import.meta.url), JSON.stringify(doc) + '\n');
