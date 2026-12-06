// Imperfections (`@margoengine/vehicles/wear`): each mask term lands where its physical cause puts it, the result is
// seeded per instance, and the too-clean gate refuses a clean asset, an identical pair, an over-grimed asset, an asset
// with no wear data and one whose record no longer matches its file.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deformForWear,
  measureWear,
  refineForWear,
  solveWear,
  WEAR_PRESETS,
  wearFindings,
  wearLayers,
  wearSeed,
} from '../dist/wear.js';
import { box } from './fixtures/test-caboose.js';

// A shed-like test body: a 6 x 2.4 x 2.4 m box with a roof slab overhanging by 0.25 m, refined to 6 cm.
const wall = refineForWear(box([-3, 0.6, -1.2], [3, 3.0, 1.2]), 0.06);
const roof = refineForWear(box([-3.25, 3.0, -1.45], [3.25, 3.1, 1.45]), 0.06);
const meshes = [
  { name: 'wall', ...wall, substrate: 'painted-wood' },
  { name: 'roof', ...roof, substrate: 'painted-steel' },
];
const causes = {
  wheels: [{ at: [2, 0.45, 1.3], radius: 0.45 }],
  stacks: [{ at: [1.5, 3.7, 0], width: 0.2 }],
  touch: [{ at: [-2.9, 1.2, 1.2], radius: 0.3 }],
};
const preset = WEAR_PRESETS['rail-steam'].average;
const seed = wearSeed('test-shed', 'Test 1885#1');
const result = solveWear(meshes, { preset, causes, seed });

/** Mean of channel c over the vertices of mesh m that pass `where(p, n)`. */
function mean(m, c, where) {
  const g = meshes[m],
    masks = result.masks[m];
  let s = 0,
    n = 0;
  for (let i = 0; i < g.positions.length / 3; i++) {
    const p = [g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]],
      nn = [g.normals[i * 3], g.normals[i * 3 + 1], g.normals[i * 3 + 2]];
    if (where(p, nn)) (s += masks[i * 4 + c]), n++;
  }
  assert.ok(n > 0, 'the test region has vertices');
  return s / n;
}
const side = (p, n) => n[2] > 0.9; // the +z wall face

test('grime sits under the eave and in runoff below it, more than mid-wall and low beside the wheel', () => {
  const underEave = mean(0, 0, (p, n) => side(p, n) && p[1] > 2.75 && Math.abs(p[0]) < 2.5),
    midWall = mean(0, 0, (p, n) => side(p, n) && p[1] > 1.6 && p[1] < 2.0 && Math.abs(p[0]) < 1),
    byWheel = mean(0, 0, (p, n) => side(p, n) && p[1] < 1.0 && Math.abs(p[0] - 2) < 0.5);
  assert.ok(underEave > midWall * 1.3, `under eave ${underEave} vs mid wall ${midWall}`);
  assert.ok(byWheel > midWall * 1.3, `by the wheel ${byWheel} vs mid wall ${midWall}`);
});

test('soot falls on the roof behind the stack, not ahead of it; fade is strongest on the roof', () => {
  const behind = mean(1, 2, (p, n) => n[1] > 0.9 && p[0] < 0.5 && p[0] > -1.5 && Math.abs(p[2]) < 0.4),
    ahead = mean(1, 2, (p, n) => n[1] > 0.9 && p[0] > 2.6 && Math.abs(p[2]) < 0.4);
  assert.ok(behind > 0.05 && behind > 3 * ahead, `soot behind ${behind} vs ahead ${ahead}`);
  const roofFade = mean(1, 3, (p, n) => n[1] > 0.9),
    wallFade = mean(0, 3, side);
  assert.ok(roofFade > wallFade * 1.5, `fade roof ${roofFade} vs wall ${wallFade}`);
});

test('paint wear follows edges and touch zones; rust only on metal and grows with the climate', () => {
  const edge = mean(0, 1, (p, n) => side(p, n) && Math.abs(Math.abs(p[0]) - 3) < 0.07 && p[1] > 1.6 && p[1] < 2.4),
    face = mean(0, 1, (p, n) => side(p, n) && Math.abs(p[0]) < 0.6 && p[1] > 1.6 && p[1] < 2.4),
    touched = mean(0, 1, (p, n) => side(p, n) && Math.hypot(p[0] + 2.9, p[1] - 1.2) < 0.15);
  assert.ok(edge > face * 2, `edge ${edge} vs face ${face}`);
  assert.ok(touched > face * 2, `touched ${touched} vs face ${face}`);
  const glass = solveWear([{ ...meshes[0], substrate: 'glass' }, meshes[1]], { preset, causes, seed });
  assert.equal(glass.stats.mean[1] < result.stats.mean[1], true);
  const humid = solveWear(meshes, { preset, causes, seed, climate: { relativeHumidity: 0.95, chloride: 60 } });
  assert.ok(humid.corrosion > result.corrosion, 'ISO 9223: a wetter, saltier climate corrodes more');
  assert.ok(humid.stats.mean[1] > result.stats.mean[1], 'more corrosion, more rust on the steel roof');
});

test('wear is deterministic for a seed and differs between instances', () => {
  const again = solveWear(meshes, { preset, causes, seed });
  assert.equal(again.stats.fingerprint, result.stats.fingerprint);
  const other = solveWear(meshes, { preset, causes, seed: wearSeed('test-shed', 'Test 1885#2') });
  assert.notEqual(other.stats.fingerprint, result.stats.fingerprint);
  const controller = new AbortController();
  controller.abort();
  assert.throws(() => solveWear(meshes, { preset, causes, seed, signal: controller.signal }), { name: 'AbortError' });
});

test('wearLayers builds fade, grime, wear and soot layers weighted by the mask channels', () => {
  const maps = { map: 'm', normalMap: 'n', heightMap: 'h' };
  const layers = wearLayers('painted-wood', { grime: maps, wear: maps, soot: maps, fade: maps });
  assert.deepEqual(
    layers.map((l) => l.vertexChannel),
    ['a', 'r', 'g', 'b'],
  );
  assert.ok(layers.every((l) => l.tiling[0] === 0.5));
  assert.deepEqual(
    wearLayers('glass', {}).map((l) => l.vertexChannel),
    ['r', 'b'],
  );
});

// The gate: planted defects.
const record = (masks, extra = {}) => ({
  format: 'margo-wear',
  version: 1,
  masks: 'COLOR_0',
  stats: measureWear(masks),
  ...extra,
});
const good = result.masks,
  goodOther = solveWear(meshes, { preset, causes, seed: wearSeed('test-shed', 'Test 1885#2') }).masks;

test('the gate passes two differently worn instances', () => {
  assert.deepEqual(
    wearFindings([
      { id: 'shed-1', record: record(good), masks: good },
      { id: 'shed-2', record: record(goodOther), masks: goodOther },
    ]),
    [],
  );
});

test('the gate refuses a planted clean asset', () => {
  const clean = good.map((m) => new Float32Array(m.length));
  const found = wearFindings([{ id: 'clean', record: record(clean), masks: clean }]);
  assert.deepEqual(
    found.map((f) => f.code),
    ['wear-clean'],
  );
});

test('the gate refuses a planted identical pair', () => {
  const found = wearFindings([
    { id: 'a', record: record(good), masks: good },
    { id: 'b', record: record(good), masks: good.map((m) => Float32Array.from(m)) },
  ]);
  assert.deepEqual(
    found.map((f) => f.code),
    ['wear-identical'],
  );
});

test('the gate refuses a planted over-grimed asset', () => {
  const grimy = good.map((m) => m.map((v, i) => (i % 4 === 0 ? 0.9 : v)));
  const found = wearFindings([{ id: 'grimy', record: record(grimy), masks: grimy }]);
  assert.deepEqual(
    found.map((f) => f.code),
    ['wear-uniform'],
  );
});

test('the gate fails closed on missing wear data and on a stale record', () => {
  const found = wearFindings([
    { id: 'no-record', masks: good },
    { id: 'no-masks', record: record(good), masks: [] },
    { id: 'stale', record: record(goodOther), masks: good },
  ]);
  assert.deepEqual(
    found.map((f) => [f.code, f.asset]),
    [
      ['wear-missing', 'no-record'],
      ['wear-missing', 'no-masks'],
      ['wear-stale', 'stale'],
    ],
  );
});

// Regression (2026-12-06): uniform barycentric splitting cut a long thin triangle by its longest edge in both
// directions, so the test caboose's 9 m x 7 cm trim strips became 453,160 triangles and the whole LOD0 1.08 million
// (a 42 MB .glb). Longest-edge bisection grows with length, and shares midpoints so no T-junction opens.
test('refineForWear grows a long strip with its length, keeps every edge in bounds and leaves no T-junction', () => {
  const strip = refineForWear(box([-4.5, 0, 0], [4.5, 0.07, 0.03]), 0.08);
  assert.ok(strip.indices.length / 3 < 3000, `a 9 m strip refined to ${strip.indices.length / 3} triangles`);
  const P = strip.positions,
    edges = new Map();
  const key = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]].map((x) => x.toFixed(5)).join(',');
  for (let t = 0; t < strip.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = strip.indices[t + k],
        b = strip.indices[t + ((k + 1) % 3)];
      assert.ok(
        Math.hypot(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]) <= 0.08 + 1e-6,
      );
      // Within one face every edge is shared by two triangles in opposite directions, or lies on the face's rim.
      const e = `${key(a)}>${key(b)}`;
      edges.set(e, (edges.get(e) ?? 0) + 1);
    }
  const rim = (e) => {
    const [a, b] = e.split('>').map((s) => s.split(',').map(Number));
    // A rim edge runs along the box's own edges: the two ends share two of their three box-extreme coordinates.
    const ext = (p) => [
      Math.abs(Math.abs(p[0]) - 4.5) < 1e-4,
      Math.abs(p[1]) < 1e-4 || Math.abs(p[1] - 0.07) < 1e-4,
      Math.abs(p[2]) < 1e-4 || Math.abs(p[2] - 0.03) < 1e-4,
    ];
    const ea = ext(a),
      eb = ext(b);
    return [0, 1, 2].filter((c) => ea[c] && eb[c]).length >= 2;
  };
  for (const [e, n] of edges) {
    assert.equal(n, 1, `edge ${e} used once each way`);
    const [a, b] = e.split('>');
    if (!rim(e)) assert.ok(edges.has(`${b}>${a}`), `interior edge ${e} has its twin (no T-junction)`);
  }
});

// Review V5 (from-dev 2026-12-06): a NaN coordinate never gets an edge under the limit, so halving never ended.
test('refineForWear refuses a non-finite position instead of halving forever', () => {
  const g = box([0, 0, 0], [1, 1, 1]);
  const positions = [...g.positions];
  positions[4] = NaN;
  assert.throws(() => refineForWear({ ...g, positions }, 0.1), /position 1 is not finite/);
  positions[4] = Infinity;
  assert.throws(() => refineForWear({ ...g, positions }, 0.1), /not finite/);
});

// Review V4 (from-dev 2026-12-06): the identical-pair check compared only assets of equal vertex totals, so a copied
// wear with one more piece (other lettering, an extra patch) passed.
test('the gate refuses an identical pair whose vertex totals differ by one piece', () => {
  const extra = Float32Array.from({ length: 4 * 40 }, (_, i) => (i % 4 === 1 ? 0.3 : 0.05));
  const more = [...good.map((m) => Float32Array.from(m)), extra];
  const found = wearFindings([
    { id: 'a', record: record(good), masks: good },
    { id: 'b', record: record(more), masks: more },
  ]);
  assert.deepEqual(
    found.map((f) => f.code),
    ['wear-identical'],
  );
});

// Review V6 (from-dev 2026-12-06): a skewed quad's grid cells were all split on one diagonal, so a 0.7 m rhombus at
// 20 degrees kept its 1.379 m diagonal against maxEdge 1.
test('refineForWear keeps every edge of a skewed quad within maxEdge', () => {
  const a = (20 * Math.PI) / 180,
    s = 0.7,
    p = [
      [0, 0, 0],
      [s, 0, 0],
      [s + s * Math.cos(a), s * Math.sin(a), 0],
      [s * Math.cos(a), s * Math.sin(a), 0],
    ];
  // Split across the long diagonal (1 to 3 is short, 0 to 2 is long).
  const quad = { positions: p.flat(), normals: p.flatMap(() => [0, 0, 1]), indices: [0, 1, 2, 0, 2, 3] };
  const out = refineForWear(quad, 1),
    P = out.positions;
  let longest = 0;
  for (let t = 0; t < out.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const i = out.indices[t + k],
        j = out.indices[t + ((k + 1) % 3)];
      longest = Math.max(longest, Math.hypot(P[j * 3] - P[i * 3], P[j * 3 + 1] - P[i * 3 + 1]));
    }
  assert.ok(longest <= 1 + 1e-6, `longest edge ${longest.toFixed(3)} m`);
});

test('a body on supports sags only between them, and a part on it moves with it', () => {
  const preset = { ...WEAR_PRESETS['rail-steam'].worn, dents: 0 };
  // A plank along x from -4 to 4 (a vertex every metre) and a small part riding mid-span at x = 0.5.
  const plank = new Float32Array([-4, -3, -2, -1, 0, 1, 2, 3, 4].flatMap((x) => [x, 1, 0]));
  const part = new Float32Array([0.4, 1.2, 0, 0.6, 1.2, 0, 0.5, 1.4, 0]);
  const { drop } = deformForWear(
    [
      { positions: plank, normals: new Float32Array(plank.length), substrate: 'painted-wood', flex: true },
      { positions: part, normals: new Float32Array(part.length), substrate: 'bare-iron', flex: false },
    ],
    preset,
    1,
    { supports: [-3, 3] },
  );
  const y = (x) => plank[3 * (x + 4) + 1];
  assert.equal(y(-3), 1, 'none at a support');
  assert.equal(y(3), 1);
  assert.equal(y(-4), 1, 'none beyond the supports');
  assert.ok(Math.abs(y(0) - (1 - preset.sag)) < 1e-6, 'the full sag mid-span');
  assert.ok(Math.abs(part[1] - (1.2 + drop([0.5, 1.2, 0]))) < 1e-6 && drop([0.5, 1.2, 0]) < 0, 'the part rides down');
  // Level where it meets a support (KB-KIT-OVERLAP1): a parabola's kink there folded differently split meshes into
  // each other; 10 mm inside a support the body has dropped under a ten-thousandth of the sag.
  assert.ok(Math.abs(drop([2.99, 1, 0])) < 1e-4 * preset.sag, String(drop([2.99, 1, 0])));
});

test('with knots the sag is linear between them, so pieces split there bend as one map and still touch', () => {
  const preset = { ...WEAR_PRESETS['rail-steam'].worn, dents: 0 };
  const sag = (knots) =>
    deformForWear([{ positions: new Float32Array([-3, 1, 0, 3, 1, 0]), normals: new Float32Array(6), substrate: 'painted-wood', flex: true }], preset, 1, {
      supports: [-3, 3],
      ...(knots ? { knots } : {}),
    }).drop;
  const smooth = sag(),
    knots = { origin: -3, step: 1.5 },
    linear = sag(knots);
  // At each knot the smooth sag; between two, the straight line through them; none beyond the supports.
  for (const x of [-3, -1.5, 0, 1.5, 3]) assert.ok(Math.abs(linear([x, 0, 0]) - smooth([x, 0, 0])) < 1e-12, `knot ${x}`);
  assert.ok(Math.abs(linear([0.6, 0, 0]) - 0.6 * smooth([0, 0, 0]) - 0.4 * smooth([1.5, 0, 0])) < 1e-12);
  assert.ok(Math.abs(linear([-0.6, 0, 0]) - (0.6 * smooth([0, 0, 0]) + 0.4 * smooth([-1.5, 0, 0]))) < 1e-12);
  assert.equal(linear([3.4, 0, 0]), 0);
  assert.equal(linear([-4, 0, 0]), 0);
  // KB-KIT-OVERLAP1: a coarse plank and a fine one lying on it (both split at the knots) still touch everywhere once
  // sagged; the smooth sag along the coarse one's chords leaves the fine one up to a few tenths of a millimetre into it.
  const coarse = [-3, -1.5, 0, 1.5, 3],
    fine = Array.from({ length: 61 }, (_, k) => -3 + k * 0.1);
  const on = (drop) => {
    let worst = 0;
    for (const x of fine) {
      const k = Math.min(coarse.length - 2, Math.max(0, Math.floor((x + 3) / 1.5))),
        t = (x - coarse[k]) / 1.5,
        chord = drop([coarse[k], 0, 0]) * (1 - t) + drop([coarse[k + 1], 0, 0]) * t;
      worst = Math.max(worst, Math.abs(drop([x, 0, 0]) - chord));
    }
    return worst;
  };
  assert.ok(on(linear) < 1e-12, String(on(linear)));
  assert.ok(on(smooth) > 1e-4, 'the smooth sag does not keep them together');
  assert.throws(() => sag({ origin: 0, step: 0 }), /knots need a finite origin and a step above 0/);
});
