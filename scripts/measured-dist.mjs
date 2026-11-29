// A measurement refuses a built package that is not the build of its sources (KB-RAGDOLL-STALEDIST1). The ragdoll push
// sweep loads packages/ragdoll/dist and packages/physics/dist; on 2026-11-29 a lane worktree's physics dist was built at
// 09:45 from older sources (no `addJointTree`, another kernel blueprint) and band tables measured on it all day said
// nothing of it. A dist is current when the stamp scripts/build-modern.js wrote as it built the package
// (test-results/package-stamps/<dir>.json, scripts/package-stamps.mjs: the package's sources, kernel included, what it
// builds after and the build tools) equals the stamp of the sources now, and, for physics, when the kernel blueprints
// in its src carry the hash of the kernel sources (`kernelSourceHash`, the check scripts/check-kernel-stamps.mjs runs),
// since a --precompiled build keeps whatever blueprint is committed.
//
// assertMeasuredDists throws an Error with code MARGO_DIST_STALE naming each stale dist and the command that rebuilds
// it. It hashes the packages named and the packages they build after, about 3 s for physics and ragdoll.
//
// assertLoadedDists is the check a loader makes on the dist it is about to load, wherever that is, so no harness depends
// on remembering which folder to name (KB-RAGDOLL-STALEDIST1, second part): given the file a specifier resolves to, it
// finds the dist's package and checks that dist. A dist inside a checkout is checked against that checkout's stamps. A
// copy made by `node scripts/freeze-dist.mjs <package> <folder>` carries frozen-from.json (the checkout it was built in
// and the stamp the build recorded) and is checked against the sources of that checkout now. Any other dist, a copied
// folder with no stamp, is refused. packages/ragdoll/scripts/push-sweep.mjs is the loader harnesses copy or import.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STAMPED, staleStamps } from './check-kernel-stamps.mjs';
import { packageStamps, readStamp, STAMP_DIR, workspaceManifests } from './package-stamps.mjs';

/** The error code of a measurement refused for a stale or unstamped dist. */
export const STALE_DIST = 'MARGO_DIST_STALE';

/** The kernel blueprints a measurement loads (the replay fixture is a test's, not the package's). */
const BLUEPRINTS = STAMPED.filter(([path]) => path.startsWith('packages/physics/src/'));

/**
 * Why the dists of the packages `dirs` (directory names under packages/) are not the build of the sources under `root`
 * now, with `fix`, the command that rebuilds them; `problems` is empty when every one is current.
 */
export async function staleMeasuredDists(root, dirs, recordedStamp = (dir) => readStamp(root, dir)) {
  const problems = [],
    stamps = packageStamps(root, workspaceManifests(root), new Set(dirs));
  for (const dir of dirs) {
    const recorded = recordedStamp(dir),
      now = stamps.get(dir);
    if (recorded === undefined) problems.push(`packages/${dir}/dist has no build stamp (${STAMP_DIR}/${dir}.json)`);
    else if (recorded !== now)
      problems.push(
        `packages/${dir}/dist was built from other sources (stamp ${recorded.slice(0, 12)}, the sources now ${now.slice(0, 12)})`,
      );
  }
  let kernel = false;
  if (dirs.includes('physics')) {
    // The hash of the kernel sources of `root`, by the build-kernel it holds: a checkout other than the one this script
    // sits in (a frozen copy names its own) has its own kernel.
    const { kernelSourceHash } = await import(
      pathToFileURL(resolve(root, 'packages/physics/scripts/build-kernel.mjs')).href
    );
    const blueprints = staleStamps(
      kernelSourceHash(),
      BLUEPRINTS.map(([path, fix]) => [path, readFileSync(resolve(root, path), 'utf8'), fix]),
    );
    kernel = blueprints.length > 0;
    problems.push(...blueprints);
  }
  const build = `node scripts/build-modern.js --precompiled --only=${dirs.join(',')}`;
  return { problems, fix: kernel ? `npm run build:physics-kernel, then ${build}` : build };
}

/** Throws an Error with code {@link STALE_DIST} unless the dists of `dirs` under `root` are the build of their sources. */
export async function assertMeasuredDists(root, dirs) {
  const { problems, fix } = await staleMeasuredDists(root, dirs);
  if (!problems.length) return;
  const error = new Error(
    `Refusing to measure: ${problems.join('; ')}. A measurement on it would not measure the sources. Fix: ${fix}.`,
  );
  error.code = STALE_DIST;
  throw error;
}

/** Name of the file a frozen copy carries beside its dist: the checkout it was built in and the stamp of that build. */
export const FROZEN_FILE = 'frozen-from.json';

/** The folder of the package whose dist holds the file `path`, or undefined when no `dist` folder encloses it. */
function packageFolder(path) {
  for (let folder = dirname(path); dirname(folder) !== folder; folder = dirname(folder))
    if (basename(folder) === 'dist') return dirname(folder);
  return undefined;
}

function frozenFrom(folder) {
  try {
    return JSON.parse(readFileSync(resolve(folder, FROZEN_FILE), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Why the dists the files `locations` (file URLs or paths, what the loader resolved) are not the build of the sources
 * they claim, with `fixes`, the commands that put them right; `problems` is empty when every one is current.
 */
export async function staleLoadedDists(locations) {
  const problems = [],
    fixes = [],
    repository = new Map();
  for (const location of locations) {
    const path = String(location).startsWith('file:') ? fileURLToPath(location) : resolve(String(location)),
      folder = packageFolder(path);
    if (folder === undefined) {
      problems.push(`${path} is not inside a dist folder, so no build of any sources made it`);
      continue;
    }
    const frozen = frozenFrom(folder),
      dir = frozen?.dir ?? basename(folder);
    if (frozen) {
      if (!existsSync(resolve(frozen.root, 'package.json'))) {
        problems.push(`${folder} is a frozen copy of ${frozen.root}, which is gone, so nothing says what it was built from`);
        continue;
      }
      const found = await staleMeasuredDists(frozen.root, [dir], () => frozen.stamp);
      problems.push(...found.problems.map((problem) => problem.replace(`packages/${dir}/dist`, `the frozen copy ${folder}`)));
      if (found.problems.length) fixes.push(`${found.fix}, then node scripts/freeze-dist.mjs ${dir} ${folder}`);
      continue;
    }
    const root = resolve(folder, '..', '..');
    if (resolve(folder, '..') === resolve(root, 'packages') && existsSync(resolve(root, 'package.json'))) {
      repository.set(root, [...(repository.get(root) ?? []), dir]);
      continue;
    }
    problems.push(
      `${folder} carries no ${FROZEN_FILE}, so nothing says what it was built from (a copied dist is made by node scripts/freeze-dist.mjs ${dir} <folder>)`,
    );
    fixes.push(`node scripts/freeze-dist.mjs ${dir} ${folder}`);
  }
  for (const [root, dirs] of repository) {
    const found = await staleMeasuredDists(root, [...new Set(dirs)]);
    problems.push(...found.problems);
    if (found.problems.length) fixes.push(found.fix);
  }
  return { problems, fixes };
}

/**
 * Throws an Error with code {@link STALE_DIST} unless every dist the files `locations` belong to is the build of its
 * sources. A loader calls it with what its imports resolve to (`import.meta.resolve('@margoengine/physics')`), before it
 * imports them.
 */
export async function assertLoadedDists(locations) {
  const { problems, fixes } = await staleLoadedDists(locations);
  if (!problems.length) return;
  const error = new Error(
    `Refusing to measure: ${problems.join('; ')}. A measurement on it would not measure the sources. Fix: ${fixes.join('; ')}.`,
  );
  error.code = STALE_DIST;
  throw error;
}
