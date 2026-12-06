// tools/place-certify.mjs: exit 0 and a written record on a pass; exit 1 on a failed check; exit 2 (NOT RUN, nothing written)
// when a check cannot run; a folder it cannot read is NOT RUN. Made-up places in a temporary folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const tool = join(import.meta.dirname, '..', '..', '..', 'tools', 'place-certify.mjs');
const root = mkdtempSync(join(tmpdir(), 'margo-place-certify-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const make = (name, place, parts = ['p.margo']) => {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'asset.json'), JSON.stringify({ format: 'margo-asset', version: 1, id: place.id, parts, data: 'place.json', meta: { kind: place.kind } }));
  writeFileSync(join(dir, 'place.json'), JSON.stringify({ format: 'margo-place', version: 1, ...place }));
  return dir;
};
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', timeout: 120_000 });
const loc = { latitude: 51.5, longitude: -0.1 };
const rail = { id: 'main', kind: 'rail', centreline: [[0, 12, 0], [100, 12, 0]] };

test('a place with nothing built and no route passes and gets its record', () => {
  const dir = make('empty', { id: 'empty', kind: 'town', location: loc, eras: { 1903: { year: 1903, built: [] } } });
  const r = run(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(readFileSync(join(dir, 'place.json'), 'utf8')).certification, undefined, 'without --certify nothing is written');
  const c = run(dir, '--certify');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'place.json'), 'utf8')).certification.checks, ['headless']);
});

test('a check that cannot run is NOT RUN, exit 2, and nothing is written', () => {
  const dir = make('shed', { id: 'shed', kind: 'town', location: loc, eras: { 1903: { year: 1903, built: ['shed'] } } });
  const r = run(dir, '--certify');
  assert.equal(r.status, 2); assert.match(r.stdout, /NOT-RUN\s+contacts[\s\S]*glTF parts only/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'place.json'), 'utf8')).certification, undefined);
  const gone = run(join(root, 'nothere'));
  assert.equal(gone.status, 2); assert.match(gone.stdout, /NOT-RUN manifest/);
  assert.equal(run().status, 2); assert.equal(run(dir, '--wat').status, 2);
});

test('a rail line needs a ground module: none is NOT RUN, a wrong ground fails, the right one passes', () => {
  const dir = make('line', { id: 'line', kind: 'rail-line', location: loc, eras: { 1903: { year: 1903, built: [] } }, routes: [rail] });
  const none = run(dir);
  assert.equal(none.status, 2); assert.match(none.stdout, /no drawn-ground function/);
  writeFileSync(join(root, 'bad.mjs'), 'export const drawnHeight = () => 20;\n');
  writeFileSync(join(root, 'good.mjs'), 'export const drawnHeight = () => 11.5;\n');
  const bad = run(dir, '--ground', join(root, 'bad.mjs'));
  assert.equal(bad.status, 1); assert.match(bad.stdout, /FAIL\s+corridor/);
  const good = run(dir, '--certify', '--ground', join(root, 'good.mjs'));
  assert.equal(good.status, 0, good.stdout);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'place.json'), 'utf8')).certification.checks, ['headless', 'corridor']);
  const missing = run(dir, '--ground', join(root, 'absent.mjs'));
  assert.equal(missing.status, 2);
});
