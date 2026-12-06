// Imperfections (`@margoengine/vehicles/wear`): each mask term lands where its physical cause puts it, the result is
// seeded per instance, and the too-clean gate refuses a clean asset, an identical pair, an over-grimed asset, an asset
// with no wear data and one whose record no longer matches its file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { measureWear, refineForWear, solveWear, WEAR_PRESETS, wearFindings, wearLayers, wearSeed } from '../dist/wear.js';
import { box, merge } from './fixtures/test-caboose.js';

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
  assert.deepEqual(layers.map((l) => l.vertexChannel), ['a', 'r', 'g', 'b']);
  assert.ok(layers.every((l) => l.tiling[0] === 0.5));
  assert.deepEqual(wearLayers('glass', {}).map((l) => l.vertexChannel), ['r', 'b']);
});

// The gate: planted defects.
const record = (masks, extra = {}) => ({ format: 'margo-wear', version: 1, masks: 'COLOR_0', stats: measureWear(masks), ...extra });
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
  assert.deepEqual(found.map((f) => f.code), ['wear-clean']);
});

test('the gate refuses a planted identical pair', () => {
  const found = wearFindings([
    { id: 'a', record: record(good), masks: good },
    { id: 'b', record: record(good), masks: good.map((m) => Float32Array.from(m)) },
  ]);
  assert.deepEqual(found.map((f) => f.code), ['wear-identical']);
});

test('the gate refuses a planted over-grimed asset', () => {
  const grimy = good.map((m) => m.map((v, i) => (i % 4 === 0 ? 0.9 : v)));
  const found = wearFindings([{ id: 'grimy', record: record(grimy), masks: grimy }]);
  assert.deepEqual(found.map((f) => f.code), ['wear-uniform']);
});

test('the gate fails closed on missing wear data and on a stale record', () => {
  const found = wearFindings([
    { id: 'no-record', masks: good },
    { id: 'no-masks', record: record(good), masks: [] },
    { id: 'stale', record: record(goodOther), masks: good },
  ]);
  assert.deepEqual(found.map((f) => [f.code, f.asset]), [
    ['wear-missing', 'no-record'],
    ['wear-missing', 'no-masks'],
    ['wear-stale', 'stale'],
  ]);
});
