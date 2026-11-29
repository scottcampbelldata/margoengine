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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { STAMPED, staleStamps } from './check-kernel-stamps.mjs';
import { packageStamps, readStamp, STAMP_DIR, workspaceManifests } from './package-stamps.mjs';
import { kernelSourceHash } from '../packages/physics/scripts/build-kernel.mjs';

/** The error code of a measurement refused for a stale or unstamped dist. */
export const STALE_DIST = 'MARGO_DIST_STALE';

/** The kernel blueprints a measurement loads (the replay fixture is a test's, not the package's). */
const BLUEPRINTS = STAMPED.filter(([path]) => path.startsWith('packages/physics/src/'));

/**
 * Why the dists of the packages `dirs` (directory names under packages/) are not the build of the sources under `root`
 * now, with `fix`, the command that rebuilds them; `problems` is empty when every one is current.
 */
export function staleMeasuredDists(root, dirs) {
  const problems = [],
    stamps = packageStamps(root, workspaceManifests(root), new Set(dirs));
  for (const dir of dirs) {
    const recorded = readStamp(root, dir),
      now = stamps.get(dir);
    if (recorded === undefined) problems.push(`packages/${dir}/dist has no build stamp (${STAMP_DIR}/${dir}.json)`);
    else if (recorded !== now)
      problems.push(
        `packages/${dir}/dist was built from other sources (stamp ${recorded.slice(0, 12)}, the sources now ${now.slice(0, 12)})`,
      );
  }
  let kernel = false;
  if (dirs.includes('physics')) {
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
export function assertMeasuredDists(root, dirs) {
  const { problems, fix } = staleMeasuredDists(root, dirs);
  if (!problems.length) return;
  const error = new Error(
    `Refusing to measure: ${problems.join('; ')}. A measurement on it would not measure the sources. Fix: ${fix}.`,
  );
  error.code = STALE_DIST;
  throw error;
}
