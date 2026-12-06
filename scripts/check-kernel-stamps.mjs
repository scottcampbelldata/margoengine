// The guard for files generated from the physics kernel's sources (KB-PHYS-REPLAYSTALE1): the Wasm blueprints
// (packages/physics/src/wasm.ts, wasm-scalar.ts, wasm-threads.ts) and the replay fixture
// (packages/physics/tests/fixtures/replay-hash.json) each record the hash of the kernel sources they were made from
// (`kernelSourceHash`, packages/physics/scripts/build-kernel.mjs). A commit that changes a kernel source and leaves one of
// them as it was fails here in a second, before the push, instead of in local CI's native replay test after it.
// check:pinned-math runs it too, so it is one of the checks every push already runs.
//
// Run: node scripts/check-kernel-stamps.mjs (exit code 1 and every stale file when one is found).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kernelSourceHash } from '../packages/physics/scripts/build-kernel.mjs';

const root = resolve(fileURLToPath(import.meta.url), '../..');

/** The generated files that carry the kernel's source hash, with how to make each again. */
export const STAMPED = [
  ['packages/physics/src/wasm.ts', 'npm run build:physics-kernel'],
  ['packages/physics/src/wasm-scalar.ts', 'npm run build:physics-kernel'],
  ['packages/physics/src/wasm-threads.ts', 'npm run build:physics-kernel'],
  [
    'packages/physics/tests/fixtures/replay-hash.json',
    'node scripts/build-modern.js --precompiled --only=physics, then node packages/physics/scripts/replay-golden.mjs',
  ],
];

/** The source hash a generated file records: the blueprint's `kernelSource` constant or the fixture's field; null if none. */
export function stampOf(path, text) {
  if (path.endsWith('.json')) {
    const value = JSON.parse(text).kernelSource;
    return typeof value === 'string' ? value : null;
  }
  return /kernelSource: string = '([0-9a-f]{64})'/.exec(text)?.[1] ?? null;
}

/**
 * The stale files: each [path, text, fix] whose recorded hash is missing or is not `source`, as `path: what it records
 * (fix: how to make it again)`.
 */
export function staleStamps(source, files) {
  const stale = [];
  for (const [path, text, fix] of files) {
    const stamp = stampOf(path, text);
    if (stamp !== source)
      stale.push(`${path}: records ${stamp ?? 'no source hash'}, the sources hash to ${source} (fix: ${fix})`);
  }
  return stale;
}

/** Runs the check on the tree; returns true when every stamp matches. */
export function checkKernelStamps() {
  const source = kernelSourceHash();
  const stale = staleStamps(
    source,
    STAMPED.map(([path, fix]) => [path, readFileSync(resolve(root, path), 'utf8'), fix]),
  );
  if (stale.length) {
    console.error(
      `check:kernel-stamps: ${stale.length} file(s) generated from older physics kernel sources. Fix: regenerate them in the order given (build the kernel first):\n  ${stale.join('\n  ')}`,
    );
    return false;
  }
  console.log(`check:kernel-stamps: ok, ${STAMPED.length} generated file(s) match the kernel sources.`);
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // It ends by its event loop with code 1, as every check does (KB-OWN-EXIT2).
  if (!checkKernelStamps()) process.exitCode = 1;
}
