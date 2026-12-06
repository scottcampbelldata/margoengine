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
// copy made by `node scripts/freeze-dist.mjs <package> <folder>` carries frozen-from.json and is checked against the
// commit it was frozen from, read from git (ruling R11, 2026-11-30: checked against the checkout as it is now, every
// frozen copy was refused once a rebase moved the checkout, though it was still the build of its commit). Any other
// dist, a copied folder with no frozen-from.json, is refused.
//
// What a frozen copy records and what the check asks of it:
//   commit   the full id of the commit it was frozen from. freeze-dist refuses unless every file the package's stamp
//            reads (and, for physics, every module the kernel hash runs) is that commit's file: none changed, added or
//            removed. A copy that records no commit is refused.
//   sources  the stamp of that commit's sources, computed from its blobs (package-stamps.mjs `commitTree`): the same
//            walk and hash as a build stamp, over the bytes git stores. The check computes it again from the commit and
//            refuses a copy whose recorded value differs; for physics it also checks the commit's kernel blueprints
//            against the hash of the commit's kernel sources. Blobs and not the checkout's bytes, because git holds a
//            file's line endings as LF while a Windows checkout may hold either: git calls both the same file, a byte
//            hash does not.
//   stamp    the stamp build-modern recorded for the build, which freeze-dist checked equals the stamp of the
//            checkout's sources as they stood (assertMeasuredDists).
//   files    a hash of the copy's dist and package.json as frozen; a copy changed since is refused.
// packages/ragdoll/scripts/push-sweep.mjs is the loader harnesses copy or import.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STAMPED, staleStamps } from './check-kernel-stamps.mjs';
import {
  commitTree,
  diskTree,
  moduleClosure,
  packageStamps,
  readStamp,
  STAMP_DIR,
  treeOf,
  workspaceManifests,
} from './package-stamps.mjs';

/** The error code of a measurement refused for a stale or unstamped dist. */
export const STALE_DIST = 'MARGO_DIST_STALE';

/** The error code of a freeze refused because the sources it would be checked against are not all committed. */
export const UNCOMMITTED_DIST = 'MARGO_DIST_UNCOMMITTED';

/** The kernel blueprints a measurement loads (the replay fixture is a test's, not the package's). */
const BLUEPRINTS = STAMPED.filter(([path]) => path.startsWith('packages/physics/src/'));

/** The module whose `kernelSourceHash` the blueprints record. */
const BUILD_KERNEL = 'packages/physics/scripts/build-kernel.mjs';

/**
 * The hash of the kernel sources of `tree`, by the build-kernel that tree holds. A checkout other than the one this script
 * sits in has its own kernel, and a commit's is run from a temporary folder holding that commit's build-kernel, the
 * modules it imports and the kernel's files.
 */
async function kernelHash(tree) {
  if (tree.commit === undefined)
    return (await import(pathToFileURL(resolve(tree.root, BUILD_KERNEL)).href)).kernelSourceHash();
  const folder = mkdtempSync(join(tmpdir(), 'margo-kernel-hash-'));
  try {
    for (const path of [...moduleClosure(tree, [BUILD_KERNEL]), ...kernelFiles(tree)]) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), tree.read(path));
    }
    return (await import(pathToFileURL(join(folder, BUILD_KERNEL)).href)).kernelSourceHash();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The kernel's files in a commit (no build output is committed). */
function kernelFiles(tree) {
  const out = [],
    walk = (path) => {
      for (const { name, kind } of tree.list(path))
        if (kind === 'dir') walk(`${path}/${name}`);
        else if (kind === 'file') out.push(`${path}/${name}`);
    };
  if (tree.kind('packages/physics/kernel') === 'dir') walk('packages/physics/kernel');
  return out;
}

/**
 * Why the dists of the packages `dirs` (directory names under packages/) are not the build of the sources under `root`
 * (a checkout's folder, or a commit's tree from `commitTree`), with `fix`, the command that rebuilds them; `problems` is
 * empty when every one is current. `recordedStamp(dir)` is the stamp to compare with, by default what the checkout's
 * last build recorded.
 */
export async function staleMeasuredDists(root, dirs, recordedStamp = (dir) => readStamp(root, dir)) {
  const tree = treeOf(root),
    sources = tree.commit === undefined ? 'the sources now' : `the sources of ${tree.commit.slice(0, 12)}`;
  const problems = [],
    stamps = packageStamps(tree, workspaceManifests(tree), new Set(dirs));
  for (const dir of dirs) {
    const recorded = recordedStamp(dir),
      now = stamps.get(dir);
    if (recorded === undefined) problems.push(`packages/${dir}/dist has no build stamp (${STAMP_DIR}/${dir}.json)`);
    else if (recorded !== now)
      problems.push(
        `packages/${dir}/dist was built from other sources (stamp ${recorded.slice(0, 12)}, ${sources} ${now.slice(0, 12)})`,
      );
  }
  let kernel = false;
  if (dirs.includes('physics')) {
    const blueprints = staleStamps(
      await kernelHash(tree),
      BLUEPRINTS.map(([path, fix]) => [path, tree.read(path).toString('utf8'), fix]),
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

// A tree that notes every file read from it: what a stamp, and the kernel hash, depend on.
function noting(tree) {
  const reads = new Set();
  return {
    reads,
    tree: {
      ...tree,
      read(path) {
        reads.add(path);
        return tree.read(path);
      },
    },
  };
}

/**
 * The commit `freeze-dist` records for the package `dir` of the checkout at `root`: HEAD's full id, and `sources`, the
 * stamp of HEAD's sources from its blobs. Throws an Error with code {@link UNCOMMITTED_DIST} naming each file the stamp
 * reads (with, for physics, the modules the kernel hash runs) that the checkout holds otherwise than HEAD: changed,
 * not committed, or committed and not in the checkout. A file whose bytes differ from the blob only as git's line-ending
 * conversion makes them differ is the same file, as `git status` says (`git hash-object` applies the conversion).
 */
export function committedSources(root, dir) {
  const head = commitTree(root, 'HEAD'),
    disk = noting(diskTree(root)),
    committed = noting(head);
  packageStamps(disk.tree, workspaceManifests(disk.tree), new Set([dir]));
  const sources = packageStamps(committed.tree, workspaceManifests(committed.tree), new Set([dir])).get(dir);
  if (dir === 'physics') {
    moduleClosure(disk.tree, [BUILD_KERNEL]);
    moduleClosure(committed.tree, [BUILD_KERNEL]);
  }
  const differ = [],
    both = [];
  for (const path of [...new Set([...disk.reads, ...committed.reads])].sort())
    if (!committed.reads.has(path)) differ.push(`${path} (not committed)`);
    else if (!disk.reads.has(path)) differ.push(`${path} (committed, not in the checkout)`);
    else both.push(path);
  const blobs = both.length
    ? execFileSync('git', ['-C', root, 'hash-object', '--stdin-paths'], {
        input: `${both.join('\n')}\n`,
        maxBuffer: 2 ** 28,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
        .toString('utf8')
        .trim()
        .split(/\r?\n/)
    : [];
  both.forEach((path, i) => {
    if (blobs[i] !== head.blob(path)) differ.push(`${path} (changed)`);
  });
  if (differ.length) {
    const error = new Error(
      `Refusing to freeze packages/${dir}/dist: a frozen copy is checked against the commit it was frozen from, and the ` +
        `checkout's sources are not ${head.commit.slice(0, 12)}'s: ${differ.join(', ')}. Fix: commit them (or set them ` +
        `aside), build again (node scripts/build-modern.js --precompiled --only=${dir}) and freeze again.`,
    );
    error.code = UNCOMMITTED_DIST;
    throw error;
  }
  return { commit: head.commit, sources };
}

/** Name of the file a frozen copy carries beside its dist: what it was frozen from (see the head of this file). */
export const FROZEN_FILE = 'frozen-from.json';

/** A hash of the frozen copy at `folder`: its package.json and every file of its dist, by path. */
export function frozenFilesHash(folder) {
  const hash = createHash('sha256'),
    paths = ['package.json'];
  const walk = (path) => {
    for (const entry of readdirSync(join(folder, path), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    ))
      if (entry.isDirectory()) walk(`${path}/${entry.name}`);
      else paths.push(`${path}/${entry.name}`);
  };
  walk('dist');
  for (const path of paths)
    hash
      .update(`${path}\0`)
      .update(readFileSync(join(folder, path)))
      .update('\0');
  return hash.digest('hex');
}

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

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Why the frozen copy at `folder`, which carries `frozen` (its frozen-from.json), is not the build of its commit. */
async function staleFrozenCopy(folder, frozen) {
  const dir = frozen.dir ?? basename(folder),
    copy = `the frozen copy ${folder}`,
    refreeze = `node scripts/freeze-dist.mjs ${dir} ${folder}`;
  const refused = (problem, fix = refreeze) => ({ problems: [problem], fixes: [fix] });
  if (typeof frozen.commit !== 'string' || !COMMIT_ID.test(frozen.commit))
    return refused(
      `${copy} records no commit (${FROZEN_FILE} commit: ${JSON.stringify(frozen.commit ?? null)}), so nothing says which sources it was built from`,
      `${refreeze}, from a checkout whose sources are committed`,
    );
  if (typeof frozen.root !== 'string' || !existsSync(resolve(frozen.root, 'package.json')))
    return refused(
      `${folder} is a frozen copy of ${frozen.root}, which is gone, so nothing says what it was built from`,
    );
  const files = frozenFilesHash(folder);
  if (files !== frozen.files)
    return refused(
      `${copy} was changed after it was frozen (its files hash to ${files.slice(0, 12)}, frozen as ${String(frozen.files).slice(0, 12)})`,
    );
  let tree;
  try {
    tree = commitTree(frozen.root, frozen.commit);
  } catch (error) {
    return refused(
      `${copy} names commit ${frozen.commit}, which git in ${frozen.root} cannot read (${String(error.stderr ?? error.message).trim()})`,
    );
  }
  if (tree.commit !== frozen.commit)
    return refused(`${copy} names commit ${frozen.commit}, which git reads as ${tree.commit}`);
  const found = await staleMeasuredDists(tree, [dir], () => frozen.sources);
  return {
    problems: found.problems.map((problem) => problem.replace(`packages/${dir}/dist`, copy)),
    fixes: found.problems.length ? [`${found.fix}, then ${refreeze}`] : [],
  };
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
      dir = basename(folder);
    if (frozen) {
      const found = await staleFrozenCopy(folder, frozen);
      problems.push(...found.problems);
      fixes.push(...found.fixes);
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

/** Why the frozen copy at `folder` is not the build of the commit it records (empty `problems` when it is). */
export async function staleFrozenDist(folder) {
  const frozen = frozenFrom(folder);
  if (!frozen)
    return {
      problems: [`${folder} carries no ${FROZEN_FILE}`],
      fixes: [`node scripts/freeze-dist.mjs ${basename(folder)} ${folder}`],
    };
  return staleFrozenCopy(folder, frozen);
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
