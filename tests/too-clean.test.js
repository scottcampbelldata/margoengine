// The "too clean" gate (tools/too-clean.mjs) on real kit-built asset folders: two numbered instances pass; a planted
// clean asset, an identical pair, an over-grimed asset and an asset without wear data are refused; an input it cannot
// check exits 2, never 0.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildVehicle } from '@margoengine/vehicles/kit';
import { measureWear } from '@margoengine/vehicles/wear';
import { checkTooClean, lod0Masks, splitGlb } from '../tools/too-clean.mjs';
import { testBody, testParts, testSpec } from '../packages/vehicles/tests/fixtures/test-caboose.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const font = readFileSync(join(root, 'packages/text/tests/fixtures/fonts/SourceSans3-Regular.ttf'));
const parts = testParts();
const work = mkdtempSync(join(tmpdir(), 'too-clean-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

function write(folder, files) {
  mkdirSync(folder, { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(folder, name), data);
  return folder;
}
const built = (number) => buildVehicle(testSpec(number), { body: testBody(), parts, font });
const a = built('17'),
  b = built('18');
const good = join(work, 'good');
write(join(good, a.id), a.files);
write(join(good, b.id), b.files);

/** A copy of `build`'s files under `id`, its COLOR_0 floats rewritten by `edit(value, channel)`, the record kept honest. */
function planted(build, id, edit) {
  const glb = Uint8Array.from(build.glb),
    { json, bin } = splitGlb(glb);
  for (const node of json.nodes.filter((n) => /_lod0$/.test(n.name ?? '') && n.mesh !== undefined)) {
    const accessor = json.accessors[json.meshes[node.mesh].primitives[0].attributes.COLOR_0],
      view = json.bufferViews[accessor.bufferView],
      floats = new Float32Array(
        bin.buffer,
        bin.byteOffset + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
        accessor.count * 4,
      );
    for (let i = 0; i < floats.length; i++) floats[i] = edit(floats[i], i % 4);
  }
  const asset = JSON.parse(build.files['asset.json']);
  asset.id = id;
  asset.parts = [`${id}.glb`];
  asset.data = `${id}.vehicle.json`;
  asset.imperfections = { ...asset.imperfections, stats: measureWear(lod0Masks(splitGlb(glb))) };
  return {
    'asset.json': JSON.stringify(asset),
    [`${id}.glb`]: glb,
    [`${id}.vehicle.json`]: build.files[`${build.id}.vehicle.json`],
  };
}
const codes = (result) => result.findings.map((f) => f.code).sort();

test('two differently numbered kit-built instances pass, read from their files', async () => {
  const result = await checkTooClean([good]);
  assert.deepEqual(result.unchecked, []);
  assert.equal(result.checked, 2);
  assert.deepEqual(result.findings, []);
});

test('a planted clean asset is refused', async () => {
  const folder = write(
    join(work, 'clean', 'clean-car'),
    planted(a, 'clean-car', () => 0),
  );
  assert.deepEqual(codes(await checkTooClean([folder])), ['wear-clean']);
});

test('a planted identical pair is refused', async () => {
  const fleet = join(work, 'pair');
  write(
    join(fleet, 'car-a'),
    planted(a, 'car-a', (v) => v),
  );
  write(
    join(fleet, 'car-b'),
    planted(a, 'car-b', (v) => v),
  );
  assert.deepEqual(codes(await checkTooClean([fleet])), ['wear-identical']);
});

test('a planted over-grimed asset is refused', async () => {
  const folder = write(
    join(work, 'grimy', 'grimy-car'),
    planted(a, 'grimy-car', (v, c) => (c === 0 ? 0.92 : v)),
  );
  assert.deepEqual(codes(await checkTooClean([folder])), ['wear-uniform']);
});

test('an asset without wear data is refused, and inputs it cannot check exit 2', async () => {
  const files = planted(a, 'bare-car', (v) => v),
    asset = JSON.parse(files['asset.json']);
  delete asset.imperfections;
  const folder = write(join(work, 'bare', 'bare-car'), { ...files, 'asset.json': JSON.stringify(asset) });
  assert.deepEqual(codes(await checkTooClean([folder])), ['wear-missing']);
  const run = (...args) => {
    try {
      execFileSync(process.execPath, [join(root, 'tools/too-clean.mjs'), ...args], { stdio: 'pipe' });
      return 0;
    } catch (error) {
      return error.status;
    }
  };
  assert.equal(run(), 2, 'no input');
  assert.equal(run(join(work, 'missing')), 2, 'a missing folder');
  assert.equal(run(write(join(work, 'empty'), {})), 2, 'a folder with no asset');
  assert.equal(run(folder), 1, 'findings');
  assert.equal(run(good), 0, 'a passing fleet');
});

// Review V1, V2, V3 (from-dev 2026-12-06): NaN masks passed every check, assets two folders down were never read,
// and a LOD0 primitive without COLOR_0 was dropped, so each let an asset through unchecked.
test('NaN masks, a primitive without masks and assets at any depth are all caught', async () => {
  const nan = write(join(work, 'nan', 'nan-car'), planted(a, 'nan-car', () => NaN));
  assert.deepEqual(codes(await checkTooClean([nan])), ['wear-invalid']);
  const deep = join(work, 'library');
  write(join(deep, 'rail', 'cars', 'deep-car'), planted(a, 'deep-car', () => 0));
  const found = await checkTooClean([deep]);
  assert.equal(found.checked, 1, 'the asset three folders down is checked');
  assert.deepEqual(codes(found), ['wear-clean']);
  const stray = join(work, 'stray');
  write(join(stray, 'loose'), { 'loose.glb': a.glb });
  write(join(stray, 'kept', a.id), a.files);
  const r = await checkTooClean([stray]);
  assert.match(r.unchecked[0]?.reason ?? '', /\.glb files with no asset\.json/);
  const { wearFindings } = await import('@margoengine/vehicles/wear');
  const record = JSON.parse(a.files['asset.json']).imperfections;
  const masks = lod0Masks(splitGlb(a.glb));
  assert.deepEqual(wearFindings([{ id: 'part-bare', record, masks: [...masks, new Float32Array(0)] }]).map((f) => f.code), ['wear-missing']);
});
