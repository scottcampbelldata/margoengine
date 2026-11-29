// The Cusick drape test (ISO 9073-9) against measured fabrics (SOFT-01 point 2): a round specimen 30 cm across laid on a
// round table 18 cm across; the drape coefficient DC is the specimen's shadow past the table over the flat specimen's area
// past it. Measured: Gürarda and Çeven, "Influence of women's dress woven fabric structure on bending and drapability
// properties", Uludağ University Journal of the Faculty of Engineering 22(1), 2017, https://doi.org/10.17482/uumfd.309475,
// tables 1 to 3: eight viscose wovens with their weight, their cantilever bending length along the warp and the weft
// (ASTM D1388, flexural rigidity G = W c^3 in mg cm with W in mg/cm^2) and their DC, 25.56 to 34.25 percent.
//
// Nothing is fitted: each fabric's weight and bending are the paper's, so all eight are held out. The paper did not measure
// shear, so each specimen shears as the default fabric does (cotton shirting, KES-F G 0.344 gf/(cm deg)).
//
// The bound is the best published model's own miss: CLO 3D's virtual drape against the real one over 30 silks is 0.088 of
// DC in the mean (Kim and Lee, "Investigating parameters affecting the real and virtual drapability of silk fabrics for
// traditional Hanbok", Fashion and Textiles 11:21, 2024, https://doi.org/10.1186/s40691-024-00388-6). Every fabric here is
// held inside it, and the mean inside 3.4 points: twice the 1.7 points (28.72 to 30.43) the paper's own grouping test
// (Student-Newman-Keuls, table 3) cannot tell apart. Measured here at 31 by 31: mean 1.2, worst 2.9.
//
// The specimen is cut from the woven sheet (`SoftBodyDesc.cloth(..., inside)`) and stepped by the GPU cloth's CPU twin, which
// the WebGPU route matches to rounding (tests/gpu-cloth-check.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUCloth } from '../dist/gpu-cloth.js';
import { FABRICS, SoftBodyDesc } from '../dist/soft.js';

await GPUCloth.load();

// code: [weight g/m^2, bending length along the warp cm, along the weft cm, drape coefficient percent]
const MEASURED = {
  T1: [160, 1.38, 1.12, 31.76],
  T2: [145, 1.24, 1.1, 31.13],
  T3: [160, 1.24, 1.09, 31.52],
  T4: [145, 1.22, 1.16, 29.97],
  P5: [163, 1.12, 0.9, 28.72],
  P6: [104, 0.95, 0.85, 25.56],
  P7: [155, 1.53, 1.18, 34.25],
  P8: [154, 1.25, 0.96, 30.43],
};
const SPECIMEN = 0.15,
  TABLE = 0.09,
  N = 31,
  CLO_MISS = 8.8;

/** The table as a signed distance field: a disk of radius TABLE, 2 cm thick, its top at y = 0. */
function table() {
  const size = [97, 25, 97],
    min = [-0.12, -0.04, -0.12],
    max = [0.12, 0.02, 0.12],
    data = new Float32Array(size[0] * size[1] * size[2]),
    at = (k, axis) => min[axis] + (k / (size[axis] - 1)) * (max[axis] - min[axis]);
  for (let k = 0; k < size[2]; k++)
    for (let j = 0; j < size[1]; j++)
      for (let i = 0; i < size[0]; i++) {
        const dr = Math.hypot(at(i, 0), at(k, 2)) - TABLE,
          dy = Math.abs(at(j, 1) + 0.01) - 0.01;
        data[(k * size[1] + j) * size[0] + i] =
          Math.min(Math.max(dr, dy), 0) + Math.hypot(Math.max(dr, 0), Math.max(dy, 0));
      }
  return { shape: 'sdf', sdf: { data, size, min, max } };
}

/** The area of the cloth's shadow past the table, m^2, rastered at 1 mm. */
function shadow(cloth) {
  const p = cloth.positions(),
    tris = cloth.indices,
    cells = 360,
    half = 0.18,
    cell = (2 * half) / cells,
    grid = new Uint8Array(cells * cells),
    index = (v) => Math.min(cells - 1, Math.max(0, Math.floor((v + half) / cell)));
  for (let t = 0; t < tris.length; t += 3) {
    const [ax, az, bx, bz, cx, cz] = [0, 1, 2].flatMap((k) => [p[tris[t + k] * 3], p[tris[t + k] * 3 + 2]]),
      area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (area === 0) continue;
    for (let i = index(Math.min(ax, bx, cx)); i <= index(Math.max(ax, bx, cx)); i++)
      for (let j = index(Math.min(az, bz, cz)); j <= index(Math.max(az, bz, cz)); j++) {
        const x = (i + 0.5) * cell - half,
          z = (j + 0.5) * cell - half,
          u = ((bx - x) * (cz - z) - (bz - z) * (cx - x)) / area,
          v = ((cx - x) * (az - z) - (cz - z) * (ax - x)) / area;
        if (u >= 0 && v >= 0 && u + v <= 1) grid[i * cells + j] = 1;
      }
  }
  let sum = 0;
  for (let i = 0; i < cells; i++)
    for (let j = 0; j < cells; j++)
      if (grid[i * cells + j] && Math.hypot((i + 0.5) * cell - half, (j + 0.5) * cell - half) > TABLE)
        sum += cell * cell;
  return sum;
}

/** The drape coefficient, percent, of fabric `code` after `seconds` on the table. */
function drape(code, seconds, options = {}) {
  const [weight, warp, weft] = MEASURED[code],
    perArea = weight / 10, // mg/cm^2
    d = (2 * SPECIMEN) / (N - 1),
    fabric = {
      ...FABRICS.cottonShirting,
      // mg cm to gf cm^2/cm.
      bending: { warp: (perArea * warp ** 3) / 1000, weft: (perArea * weft ** 3) / 1000 },
      arealDensity: weight / 1000,
    },
    desc = SoftBodyDesc.cloth(
      [-SPECIMEN, 0.003, -SPECIMEN],
      [d, 0, 0],
      [0, 0, d],
      N,
      N,
      (x, _y, z) => Math.hypot(x, z) < SPECIMEN,
    )
      .setFabric(fabric)
      .setParticleRadius(0.002),
    cloth = new GPUCloth(desc, {
      physics: { gravity: [0, -9.81, 0] },
      colliders: [table()],
      friction: 0.5,
      ...options,
    }),
    flat = shadow(cloth);
  cloth.step(Math.round(seconds * 60));
  const p = cloth.positions();
  for (const v of p) assert.ok(Number.isFinite(v), `${code}: every particle finite`);
  const dc = (100 * shadow(cloth)) / flat;
  cloth.dispose();
  return dc;
}

test('eight measured viscose fabrics drape to their Cusick drape coefficient within the best published model', {
  timeout: 480_000,
}, () => {
  const codes = Object.keys(MEASURED),
    measured = codes.map((code) => MEASURED[code][3]),
    found = codes.map((code) => drape(code, 4)),
    miss = found.map((dc, k) => dc - measured[k]),
    report = codes.map((code, k) => `${code} ${found[k].toFixed(1)} (${measured[k]})`).join(', ');
  for (const [k, code] of codes.entries())
    assert.ok(Math.abs(miss[k]) < CLO_MISS, `${code} within CLO's ${CLO_MISS} points: ${report}`);
  const mean = miss.reduce((a, m) => a + Math.abs(m), 0) / miss.length;
  assert.ok(mean < 3.4, `the mean miss ${mean.toFixed(2)} points is under 3.4: ${report}`);
  // The stiffer fabric drapes less: the model's DC rises with the measured one.
  const average = (list) => list.reduce((a, b) => a + b, 0) / list.length,
    [mf, mm] = [average(found), average(measured)],
    covariance = found.reduce((a, f, k) => a + (f - mf) * (measured[k] - mm), 0),
    spread = Math.sqrt(found.reduce((a, f) => a + (f - mf) ** 2, 0) * measured.reduce((a, m) => a + (m - mm) ** 2, 0)),
    r = covariance / spread;
  assert.ok(r > 0.6, `the model's DC follows the measured one: r = ${r.toFixed(2)}; ${report}`);
});

test('a fabric shears as measured: diagonals that hold their length drape the limpest fabric stiffer', {
  timeout: 120_000,
}, () => {
  // A woven fabric drapes by shearing. With its diagonals held (shearCompliance 0, the default before the fabric's shear
  // reached the GPU cloth) the limpest fabric stood 6.5 points over its measured 25.56; with its shear, within 2.
  const sheared = drape('P6', 4),
    held = drape('P6', 4, { shearCompliance: 0 });
  assert.ok(held > sheared + 2, `held diagonals drape less: ${held.toFixed(1)} against ${sheared.toFixed(1)}`);
  assert.ok(Math.abs(sheared - MEASURED.P6[3]) < 3.4, `P6 with its shear: ${sheared.toFixed(1)} against 25.56`);
});
