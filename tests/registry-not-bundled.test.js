// @margoengine/math/registry must be one module per page: a package bundle carrying its own copy defines the global
// slots first, and the next copy (another package's import of the real module) refuses them as forged. Studio declared
// math only as a devDependency, so scripts/build-optional.js did not keep it external and its bundle inlined the
// registry; scripts/build-catalog.js, which imports every package in one process, then failed with "Forged engine
// registry margoengine.mesh-sources.v1". Worker bundles (dist/workers) run in their own realm and may carry a copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function* scripts(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'workers' && entry.name !== 'node_modules') yield* scripts(path);
    } else if (/\.m?js$/.test(entry.name)) yield path;
  }
}

test('no package bundle but math carries its own copy of the registry', () => {
  let files = 0;
  const inlined = [];
  for (const pkg of readdirSync('packages')) {
    const dist = join('packages', pkg, 'dist');
    if (pkg === 'math' || !existsSync(dist)) continue;
    for (const file of scripts(dist)) {
      files++;
      if (readFileSync(file, 'utf8').includes('Forged engine registry')) inlined.push(file);
    }
  }
  assert.ok(files > 1000, `only ${files} package dist files: build the packages first`);
  assert.deepEqual(inlined, []);
});

test('two package bundles that use the registry load in one process', () => {
  const script =
    "await import('@margoengine/gltf/physics'); await import('@margoengine/studio'); await import('@margoengine/scatter/contact-check'); console.log('LOADED');";
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(run.error, undefined);
  assert.equal(run.signal, null);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'LOADED');
});
