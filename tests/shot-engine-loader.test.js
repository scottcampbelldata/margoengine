import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

test('production imports use only the selected engine workspace', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'margo-engine-import-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, 'snapshot');
  const loader = join(checkout, 'tools/shot/engine-loader.mjs');
  mkdirSync(dirname(loader), { recursive: true });
  cpSync(new URL('../tools/shot/engine-loader.mjs', import.meta.url), loader);
  const production = join(root, 'production');
  // A package physically in the snapshot and a same-name film-side copy.
  const owner = join(checkout, 'packages/sample');
  const put = (folder, value) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({ name: '@margoengine/sample', exports: './index.mjs' }),
    );
    writeFileSync(join(folder, 'index.mjs'), 'export default ' + JSON.stringify(value));
  };
  put(owner, 'from engine');
  put(join(production, 'node_modules/@margoengine/sample'), 'from film');
  const scope = join(checkout, 'node_modules/@margoengine');
  mkdirSync(scope, { recursive: true });
  const entry = join(production, 'entry.mjs');
  writeFileSync(entry, "import value from '@margoengine/sample'; console.log(value)");
  const run = () => spawnSync(process.execPath, ['--import', pathToFileURL(loader).href, entry], { encoding: 'utf8' });
  assert.notEqual(run().status, 0);

  const link = join(scope, 'sample');
  symlinkSync(owner, link, 'junction');
  const loaded = run();
  assert.equal(loaded.status, 0, loaded.stderr);
  assert.equal(loaded.stdout.trim(), 'from engine');
  rmSync(link);
  symlinkSync(join(production, 'node_modules/@margoengine/sample'), link, 'junction');
  const outside = run();
  assert.notEqual(outside.status, 0);
  assert.match(outside.stderr, /outside its engine workspace/);
});
