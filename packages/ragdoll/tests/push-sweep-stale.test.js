// KB-RAGDOLL-STALEDIST1: the push sweep measured a physics dist built hours before from other sources and said nothing.
// Each case builds a small tree in a temp folder: push-sweep.mjs and the scripts it runs before any figure (copied from
// the repository as they are), stand-in physics and ragdoll packages, and a stand-in tests/figures.js that stands one
// figure up without physics. The sweep must refuse every stale dist with MARGO_DIST_STALE and run on a current one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { freezeDist } from '../../../scripts/freeze-dist.mjs';
import { moduleClosure, packageStamps, workspaceManifests, writeStamp } from '../../../scripts/package-stamps.mjs';

const repository = fileURLToPath(new URL('../../..', import.meta.url));
const SWEEP = 'packages/ragdoll/scripts/push-sweep.mjs';

const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

// One figure, Seed, that stands through any push, so a sweep that gets past its check prints its totals.
const FIGURES = `const still = () => ({ rig: { frames() {}, dispose() {} }, ragdoll: { bones: [] }, keeper: { steps: 0, state: 'standing' } });
export const figures = { Seed: {} };
export const kin = () => ({});
export const figure = async () => still();
`;

async function tree(t) {
  const root = mkdtempSync(join(tmpdir(), 'margo-stale-dist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of moduleClosure(repository, [SWEEP]))
    if (!path.startsWith('packages/ragdoll/tests/')) cpSync(join(repository, path), join(root, path));
  put(root, 'packages/ragdoll/tests/figures.js', FIGURES);
  put(root, 'package.json', JSON.stringify({ workspaces: ['packages/physics', 'packages/ragdoll'] }));
  put(
    root,
    'packages/physics/package.json',
    JSON.stringify({ name: '@margoengine/physics', exports: { '.': { import: './dist/index.js' } } }),
  );
  put(root, 'packages/physics/dist/index.js', 'export const built = 1;\n');
  put(
    root,
    'packages/ragdoll/package.json',
    JSON.stringify({ name: '@margoengine/ragdoll', dependencies: { '@margoengine/physics': '^1.0.0' } }),
  );
  put(root, 'packages/physics/src/index.ts', 'export const step = 1;\n');
  put(root, 'packages/physics/kernel/Cargo.toml', '[package]\nname = "kernel"\n');
  put(root, 'packages/physics/kernel/Cargo.lock', '');
  put(root, 'packages/physics/kernel/src/lib.rs', 'pub fn step() {}\n');
  await blueprints(root);
  return root;
}

// The kernel blueprints carry the hash of the kernel sources, as `npm run build:physics-kernel` writes it.
async function blueprints(root) {
  const { kernelSourceHash } = await import(
    pathToFileURL(join(root, 'packages/physics/scripts/build-kernel.mjs')).href
  );
  const hash = kernelSourceHash();
  for (const file of ['wasm.ts', 'wasm-scalar.ts', 'wasm-threads.ts'])
    put(root, `packages/physics/src/${file}`, `export const kernelSource: string = '${hash}';\n`);
}

// What build-modern records once it has built both packages from the sources as they are.
function build(root) {
  const stamps = packageStamps(root, workspaceManifests(root));
  for (const dir of ['physics', 'ragdoll']) writeStamp(root, dir, stamps.get(dir));
}

const sweep = (root) =>
  spawnSync(process.execPath, [join(root, SWEEP), '--figures=Seed', '--speeds=1', '--seeds=1', '--dirs=f'], {
    encoding: 'utf8',
    timeout: 60_000,
  });

function refuses(root, why) {
  const run = sweep(root);
  assert.notEqual(run.status, 0, `${why}: the sweep ran`);
  assert.match(run.stderr, /MARGO_DIST_STALE/, why);
  assert.match(run.stderr, /Fix: .*node scripts\/build-modern\.js --precompiled --only=physics,ragdoll/, why);
  assert.doesNotMatch(run.stdout, /TOTAL/, `${why}: the sweep measured`);
  return run.stderr;
}

function runs(root) {
  const run = sweep(root);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^TOTAL\s+1: 0\/1$/m);
}

test('the push sweep refuses a physics dist with no build stamp, then runs once both are built', async (t) => {
  const root = await tree(t);
  assert.match(refuses(root, 'no stamp'), /packages\/physics\/dist has no build stamp/);
  build(root);
  runs(root);
});

test('the push sweep refuses a physics dist built before its TypeScript sources changed', async (t) => {
  const root = await tree(t);
  build(root);
  runs(root);
  put(root, 'packages/physics/src/index.ts', 'export const step = 2;\n');
  const why = refuses(root, 'a source changed after the build');
  assert.match(why, /packages\/physics\/dist was built from other sources/);
  // ragdoll builds after physics, so its stamp, which holds physics's, is stale with it.
  assert.match(why, /packages\/ragdoll\/dist was built from other sources/);
  build(root);
  runs(root);
});

test('the push sweep refuses an old stamp, and a kernel change the blueprint does not carry', async (t) => {
  const root = await tree(t);
  build(root);
  writeStamp(root, 'physics', '0'.repeat(64));
  assert.match(refuses(root, 'an old stamp'), /stamp 000000000000/);
  // The kernel moves on and the package is built --precompiled again: its stamp is current, its blueprint is not.
  put(root, 'packages/physics/kernel/src/lib.rs', 'pub fn step() { let _ = 1; }\n');
  build(root);
  const why = refuses(root, 'a kernel blueprint of older kernel sources');
  assert.match(why, /packages\/physics\/src\/wasm\.ts: records [0-9a-f]{64}, the sources hash to/);
  assert.match(why, /Fix: npm run build:physics-kernel, then node scripts\/build-modern\.js/);
  await blueprints(root);
  build(root);
  runs(root);
});

// A harness that measures one build while the sources move on loads a frozen copy of physics through node_modules. The
// sweep checks the dist its imports resolve to, so the copy it loads is the one it checks (KB-RAGDOLL-STALEDIST1).
const FROZEN = 'node_modules/@margoengine/physics';

function refusesFrozen(root, why) {
  const run = sweep(root);
  assert.notEqual(run.status, 0, `${why}: the sweep ran`);
  assert.match(run.stderr, /MARGO_DIST_STALE/, why);
  assert.doesNotMatch(run.stdout, /TOTAL/, `${why}: the sweep measured`);
  return run.stderr;
}

test('the sweep runs on a frozen physics copy that is the build of the sources it names', async (t) => {
  const root = await tree(t);
  build(root);
  await freezeDist(root, 'physics', join(root, FROZEN));
  runs(root);
});

test('the sweep refuses a frozen physics copy whose sources changed after it was frozen, though the checkout is rebuilt', async (t) => {
  const root = await tree(t);
  build(root);
  await freezeDist(root, 'physics', join(root, FROZEN));
  put(root, 'packages/physics/src/index.ts', 'export const step = 2;\n');
  build(root); // the checkout's own dist is current again; the copy the sweep loads is not
  const why = refusesFrozen(root, 'a frozen copy of older sources');
  assert.match(why, /the frozen copy .*physics was built from other sources/);
  assert.match(why, /Fix: .*build-modern\.js --precompiled --only=physics, then node scripts\/freeze-dist\.mjs physics /);
  await freezeDist(root, 'physics', join(root, FROZEN));
  runs(root);
});

test('the sweep refuses a copied physics dist that carries no stamp', async (t) => {
  const root = await tree(t);
  build(root);
  cpSync(join(root, 'packages/physics'), join(root, FROZEN), { recursive: true });
  const why = refusesFrozen(root, 'a copy with no stamp');
  assert.match(why, /carries no frozen-from\.json/);
  assert.match(why, /node scripts\/freeze-dist\.mjs physics /);
});
