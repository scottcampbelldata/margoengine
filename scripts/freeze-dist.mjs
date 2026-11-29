// Freezes a built package for measuring: copies its dist and package.json to a folder of its own, with frozen-from.json,
// the checkout it was built in and the stamp build-modern recorded for that build (test-results/package-stamps, see
// scripts/package-stamps.mjs). A harness that must keep measuring one build while the sources move on loads the copy.
// The loader still checks it (assertLoadedDists in scripts/measured-dist.mjs, which packages/ragdoll/scripts/push-sweep.mjs
// calls on every dist it resolves): the copy is current while its stamp equals the stamp of the sources of the checkout
// it names, so a copy of a build whose sources have since changed, or a copied folder without frozen-from.json, is
// refused with MARGO_DIST_STALE (KB-RAGDOLL-STALEDIST1).
//
//   node scripts/freeze-dist.mjs <package> <folder>
//
//   <package>   the directory name under packages/ (physics, ragdoll)
//   <folder>    where the copy goes, for example <harness>/node_modules/@margoengine/physics; its dist is replaced
//
// It refuses to freeze a dist that is not the build of the sources as they are now.
import { cpSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertMeasuredDists, FROZEN_FILE } from './measured-dist.mjs';
import { readStamp } from './package-stamps.mjs';

/** Copies packages/<dir>/dist and package.json of `root` to `folder`, with the stamp it was built from. */
export async function freezeDist(root, dir, folder) {
  await assertMeasuredDists(root, [dir]);
  const source = resolve(root, 'packages', dir),
    target = resolve(folder);
  rmSync(resolve(target, 'dist'), { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(resolve(source, 'dist'), resolve(target, 'dist'), { recursive: true });
  copyFileSync(resolve(source, 'package.json'), resolve(target, 'package.json'));
  writeFileSync(
    resolve(target, FROZEN_FILE),
    `${JSON.stringify({ dir, root: resolve(root), stamp: readStamp(root, dir), frozenAt: new Date().toISOString() }, null, 2)}\n`,
  );
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, folder] = process.argv.slice(2);
  if (!dir || !folder || dir.startsWith('-')) throw new RangeError('Usage: node scripts/freeze-dist.mjs <package> <folder>');
  const root = fileURLToPath(new URL('..', import.meta.url));
  console.log(`froze packages/${dir}/dist of ${root} to ${await freezeDist(root, dir, folder)}`);
}
