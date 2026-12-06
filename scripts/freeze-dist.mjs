// Freezes a built package for measuring: copies its dist and package.json to a folder of its own, with frozen-from.json:
// the checkout it was built in, the commit it was built from (HEAD's full id), the stamp of that commit's sources, the
// stamp build-modern recorded for the build (test-results/package-stamps, see scripts/package-stamps.mjs) and a hash of
// the copy's files. A harness that must keep measuring one build while the sources move on loads the copy. The loader
// still checks it (assertLoadedDists in scripts/measured-dist.mjs, which packages/ragdoll/scripts/push-sweep.mjs calls on
// every dist it resolves): the copy is current while its files are as frozen and its commit's sources, read from git,
// still give the stamp it records. A rebase of the checkout does not strand it (ruling R11); a copy changed since, one
// that records no commit, or a copied folder without frozen-from.json is refused with MARGO_DIST_STALE
// (KB-RAGDOLL-STALEDIST1).
//
//   node scripts/freeze-dist.mjs <package> <folder>
//
//   <package>   the directory name under packages/ (physics, ragdoll)
//   <folder>    where the copy goes, for example <harness>/node_modules/@margoengine/physics; its dist is replaced
//
// It refuses to freeze a dist that is not the build of the sources as they are now (MARGO_DIST_STALE), and a build of
// sources that are not all committed (MARGO_DIST_UNCOMMITTED: a file the stamp reads changed, added or removed since
// HEAD). It refuses rather than record "the working tree" as what the copy was built from: a working tree is what a
// rebase moves, so such a copy could never be checked again. Commit (on the lane branch) and build first.
import { cpSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertMeasuredDists,
  committedSources,
  FROZEN_FILE,
  frozenFilesHash,
  STALE_DIST,
  staleFrozenDist,
} from './measured-dist.mjs';
import { readStamp } from './package-stamps.mjs';

/** Copies packages/<dir>/dist and package.json of `root` to `folder`, with what it was built from. */
export async function freezeDist(root, dir, folder) {
  await assertMeasuredDists(root, [dir]);
  const { commit, sources } = committedSources(root, dir);
  const source = resolve(root, 'packages', dir),
    target = resolve(folder);
  rmSync(resolve(target, 'dist'), { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(resolve(source, 'dist'), resolve(target, 'dist'), { recursive: true });
  copyFileSync(resolve(source, 'package.json'), resolve(target, 'package.json'));
  const frozen = {
    dir,
    root: resolve(root),
    commit,
    sources,
    stamp: readStamp(root, dir),
    files: frozenFilesHash(target),
    frozenAt: new Date().toISOString(),
  };
  writeFileSync(resolve(target, FROZEN_FILE), `${JSON.stringify(frozen, null, 2)}\n`);
  // The copy passes the check every loader makes on it, or the freeze says why not.
  const { problems, fixes } = await staleFrozenDist(target);
  if (problems.length) {
    const error = new Error(`The copy just frozen is refused: ${problems.join('; ')}. Fix: ${fixes.join('; ')}.`);
    error.code = STALE_DIST;
    throw error;
  }
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, folder] = process.argv.slice(2);
  if (!dir || !folder || dir.startsWith('-'))
    throw new RangeError('Usage: node scripts/freeze-dist.mjs <package> <folder>');
  const root = fileURLToPath(new URL('..', import.meta.url));
  console.log(`froze packages/${dir}/dist of ${root} to ${await freezeDist(root, dir, folder)}`);
}
