// What each package's dist was built from. scripts/build-modern.js writes one stamp per package it builds, to
// test-results/package-stamps/<dir>.json: a hash of the package's sources (package.json, tsconfig.json and every
// tsconfig.json it extends, src/, its scripts/), the shared code its bundles take (packages/shared), the build tools
// (scripts/build-modern.js and every module it imports, followed transitively), the scripts its own build command runs
// with the modules they import, the lock file, the workspace list and the stamps of the packages it builds after. A dist
// whose stamp no longer matches was built from other sources.
//
// Why (bug, 2026-11-10): after `git rebase origin/main` brought in new entries of packages a lane never touched, the API
// report read those packages' old dist, found no .d.ts for the new entries (or old declarations for changed ones) and
// failed until someone ran build:packages again. scripts/api-report.js now rebuilds only the packages whose stamp is
// stale before it reads any declaration, so unchanged packages keep their build.
//
// Second bug, same day: the stamp hashed a hand-kept list of build tools (it missed compact-internals.js, core-budget.js,
// errors/entries.js, static-embind.js and support/llms-corpus.mjs) and only each package's own tsconfig.json, while 92
// packages extend packages/gltf/tsconfig.json. A change to any of those left an old dist looking current. The tools and
// the tsconfig chain are now found by following the imports and `extends` links, so a new helper is covered by itself.
//
// The stamp covers what decides a package's code and declarations. It does not cover data a build step reads from the
// rest of the repository with readFile (the mcp corpus reads docs/), which the API report never looks at.
//
// Every function that reads sources takes `root`: a checkout's folder, or a tree from `commitTree`, the files of one
// commit as git stores them, read from its blobs (KB-RAGDOLL-STALEDIST1, ruling R11: a frozen copy of a dist is checked
// against the commit it was frozen from, not against a checkout that a rebase has since moved). The same walk and the
// same hash run on either.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { packageClosure, packageDependencies, packageOrder } from './package-order.js';

/** Stamp folder, relative to the repository root (test-results/ is ignored by git). */
export const STAMP_DIR = 'test-results/package-stamps';

/** Where every package build starts: build:packages runs build-modern, which imports the rest of the shared pipeline. */
const BUILD_ENTRY = 'scripts/build-modern.js';
/** Folders under a package that its build reads; `native` and `kernel` hold the Rust crates compiled to Wasm. */
const PACKAGE_INPUTS = ['package.json', 'tsconfig.json', 'src', 'scripts', 'native', 'kernel'];
// __pycache__: Python writes compiled bytecode beside a script it imports (lightmap's Cycles test imports
// scripts/cornell-cycles.py), so a test run made lightmap and every package built after it look stale (KB-RM4).
const SKIP = new Set(['node_modules', 'dist', 'test-results', 'target', '__pycache__']);
// Relative module specifiers after `from`, `import` or `import(` (static, side-effect and dynamic imports, re-exports).
// A specifier built in a template literal names no fixed file, so one holding `$` is left out.
const RELATIVE_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"\n$]+)['"]/g;

/**
 * The files of the checkout at `root` as they are on disk, as a tree: `kind(path)` is 'file', 'dir', 'other' or undefined
 * when nothing is there (following links, as statSync does), `list(path)` the entries of a folder with their kinds (not
 * following links, as a directory read does), `read(path)` a file's bytes. Paths are repository-relative with forward
 * slashes.
 */
export function diskTree(root) {
  const full = (path) => join(root, path);
  const kindOf = (entry) => (entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other');
  return {
    root,
    commit: undefined,
    kind: (path) => (existsSync(full(path)) ? kindOf(statSync(full(path))) : undefined),
    list: (path) =>
      readdirSync(full(path), { withFileTypes: true }).map((entry) => ({ name: entry.name, kind: kindOf(entry) })),
    read: (path) => readFileSync(full(path)),
    prefetch() {},
  };
}

const git = (root, args, input) =>
  execFileSync('git', ['-C', root, ...args], { input, maxBuffer: 2 ** 31 - 1, stdio: ['pipe', 'pipe', 'pipe'] });

/**
 * The files of `commit` in the git repository at `root` as git stores them (the blobs, no checkout filter), as a tree like
 * {@link diskTree}'s, with `blob(path)`, a file's blob id. `commit` must name a commit; the tree's `commit` is its full
 * id. Blobs are read in batches (`git cat-file --batch`): those a stamp hashes, and a file's folder with it.
 */
export function commitTree(root, commit) {
  const id = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{commit}`])
    .toString('utf8')
    .trim();
  const blobs = new Map(),
    folders = new Map([['', new Map()]]),
    cache = new Map();
  for (const record of git(root, ['ls-tree', '-r', '-z', '--full-tree', id]).toString('utf8').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t'),
      [mode, type, oid] = record.slice(0, tab).split(' '),
      path = record.slice(tab + 1);
    // A link (120000) or a submodule (160000) is no regular file, as a directory read does not call one a file.
    const kind = type === 'blob' && mode !== '120000' ? 'file' : 'other';
    if (type === 'blob') blobs.set(path, oid);
    for (let child = path, childKind = kind; ; childKind = 'dir') {
      const slash = child.lastIndexOf('/'),
        parent = slash < 0 ? '' : child.slice(0, slash),
        known = folders.has(parent);
      if (!known) folders.set(parent, new Map());
      folders.get(parent).set(child.slice(slash + 1), childKind);
      if (known || parent === '') break;
      child = parent;
    }
  }
  const kind = (path) => {
    const slash = path.lastIndexOf('/');
    return folders.get(slash < 0 ? '' : path.slice(0, slash))?.get(path.slice(slash + 1));
  };
  const prefetch = (paths) => {
    const wanted = [...new Set(paths)].filter((path) => blobs.has(path) && !cache.has(path));
    if (!wanted.length) return;
    const out = git(root, ['cat-file', '--batch'], `${wanted.map((path) => blobs.get(path)).join('\n')}\n`);
    let at = 0;
    for (const path of wanted) {
      const end = out.indexOf(10, at),
        [oid, type, size] = out.toString('latin1', at, end).split(' ');
      if (type !== 'blob') throw new Error(`git cat-file read ${oid} (${path}) as ${type}`);
      cache.set(path, out.subarray(end + 1, end + 1 + Number(size)));
      at = end + 1 + Number(size) + 1;
    }
  };
  return {
    root,
    commit: id,
    blob: (path) => blobs.get(path),
    kind,
    list: (path) => [...(folders.get(path) ?? [])].map(([name, entry]) => ({ name, kind: entry })),
    read(path) {
      if (!blobs.has(path)) {
        const error = new Error(`commit ${id} holds no file ${path}`);
        error.code = kind(path) === undefined ? 'ENOENT' : 'EISDIR';
        throw error;
      }
      if (!cache.has(path)) {
        const slash = path.lastIndexOf('/'),
          folder = slash < 0 ? '' : path.slice(0, slash);
        prefetch([path, ...[...(folders.get(folder) ?? [])].map(([name]) => (folder ? `${folder}/${name}` : name))]);
      }
      return cache.get(path);
    },
    prefetch,
  };
}

/** The tree `root` names: a tree as it is, a checkout's folder as {@link diskTree}. */
export const treeOf = (root) => (typeof root === 'string' ? diskTree(root) : root);

/** Map of package directory name -> parsed package.json, in workspace order (what build-modern reads). */
export function workspaceManifests(root) {
  const tree = treeOf(root),
    manifests = new Map();
  const dirs = JSON.parse(tree.read('package.json').toString('utf8')).workspaces.filter((dir) =>
    dir.startsWith('packages/'),
  );
  tree.prefetch(dirs.map((dir) => `${dir}/package.json`));
  for (const dir of dirs)
    manifests.set(dir.slice('packages/'.length), JSON.parse(tree.read(`${dir}/package.json`).toString('utf8')));
  return manifests;
}

/** Every file under the folder `path` of `root` (a folder or a tree), as sorted repository-relative paths. */
export function files(root, path, out = []) {
  const tree = treeOf(root);
  if (tree.kind(path) === undefined) return out;
  const entries = tree.list(path);
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (SKIP.has(entry.name)) continue;
    const child = `${path}/${entry.name}`;
    if (entry.kind === 'dir') files(tree, child, out);
    else if (entry.kind === 'file') out.push(child);
  }
  return out;
}

function hashFiles(tree, paths) {
  const hash = createHash('sha256');
  tree.prefetch(paths);
  for (const path of paths) {
    if (tree.kind(path) === undefined) {
      hash.update(`${path}\0missing\0`);
      continue;
    }
    hash.update(`${path}\0`);
    hash.update(tree.read(path));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const isFile = (tree, path) => tree.kind(path) === 'file';
// The repository-relative path, or undefined when it leaves the repository or lands in build output or node_modules.
const inRepository = (path) =>
  path.startsWith('../') || path.split('/').some((part) => SKIP.has(part)) ? undefined : path;

/**
 * Repository files the scripts `starts` load: themselves and every relative module they import, followed transitively,
 * sorted. A start that is missing is kept (hashed as missing); an import of a file that does not exist is left out (it
 * is a comment's example: a real one fails the build).
 */
export function moduleClosure(root, starts) {
  const tree = treeOf(root),
    seen = new Set(),
    queue = [...starts];
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    if (!/\.[cm]?[jt]s$/.test(path) || !isFile(tree, path)) continue;
    for (const [, specifier] of tree.read(path).toString('utf8').matchAll(RELATIVE_IMPORT)) {
      const next = inRepository(posix.normalize(posix.join(posix.dirname(path), specifier)));
      if (next && isFile(tree, next)) queue.push(next);
    }
  }
  return [...seen].sort();
}

// packages/<dir>/tsconfig.json and the tsconfig.json files it extends, nearest first (relative `extends` only: a
// published base config lives in node_modules, which the lock file covers).
function tsconfigChain(tree, dir) {
  const chain = [];
  for (let path = `packages/${dir}/tsconfig.json`; isFile(tree, path) && !chain.includes(path); ) {
    chain.push(path);
    const extended = tree
      .read(path)
      .toString('utf8')
      .match(/"extends"\s*:\s*"(\.{1,2}\/[^"]+)"/)?.[1];
    const next = extended && inRepository(posix.normalize(posix.join(posix.dirname(path), extended)));
    if (!next) break;
    path = next.endsWith('.json') ? next : `${next}.json`;
  }
  return chain;
}

// The scripts a package's own `build` command runs with node (`node ../../scripts/build-optional.js x`), from the root.
function buildCommandScripts(dir, manifest) {
  const scripts = [];
  for (const [, script] of (manifest?.scripts?.build ?? '').matchAll(/\bnode\s+([^\s&|;]+)/g)) {
    const path = inRepository(posix.normalize(posix.join('packages', dir, script.split('\\').join('/'))));
    if (path) scripts.push(path);
  }
  return scripts;
}

/** Every file a package's build reads besides the build tools and packages/shared, sorted within each group. */
export function packageInputs(root, dir, manifest) {
  const tree = treeOf(root),
    paths = [];
  for (const input of PACKAGE_INPUTS) {
    const path = `packages/${dir}/${input}`,
      kind = tree.kind(path);
    if (kind === undefined) continue;
    if (kind === 'dir') files(tree, path, paths);
    else paths.push(path);
  }
  const own = new Set(paths),
    outside = new Set([...tsconfigChain(tree, dir), ...moduleClosure(tree, buildCommandScripts(dir, manifest))]);
  return [...paths, ...[...outside].filter((path) => !own.has(path)).sort()];
}

/** Repository files every package build reads: the lock file, build-modern and every module it imports. */
export function buildTools(root) {
  return ['package-lock.json', ...moduleClosure(root, [BUILD_ENTRY])];
}

/**
 * Map of package directory name -> the stamp its dist must carry to match the checked-out sources. With `only` (a set of
 * directories) it stamps just those and the packages they build after, whose stamps theirs include: the same values
 * the full map holds, without hashing the other packages' sources (KB-TOOL-APISCOPE1).
 */
export function packageStamps(root, manifests = workspaceManifests(root), only) {
  const tree = treeOf(root);
  const workspaces = JSON.parse(tree.read('package.json').toString('utf8')).workspaces;
  const tools = buildTools(tree);
  const common = createHash('sha256')
    .update(JSON.stringify(workspaces))
    .update(hashFiles(tree, tools))
    .update(hashFiles(tree, files(tree, 'packages/shared')))
    .digest('hex');
  const dependencies = packageDependencies(manifests),
    stamps = new Map();
  const needed = only && new Set([...only].flatMap((dir) => [dir, ...packageClosure(dir, dependencies)]));
  for (const dir of packageOrder(manifests)) {
    if (needed && !needed.has(dir)) continue;
    const hash = createHash('sha256')
      .update(common)
      .update(hashFiles(tree, packageInputs(tree, dir, manifests.get(dir))));
    for (const dep of [...dependencies.get(dir)].sort()) hash.update(`${dep}\0${stamps.get(dep)}\0`);
    stamps.set(dir, hash.digest('hex'));
  }
  return stamps;
}

const stampFile = (root, dir) => join(root, STAMP_DIR, `${dir}.json`);

/** The stamp recorded for a package's dist, or undefined when none was written. */
export function readStamp(root, dir) {
  try {
    return JSON.parse(readFileSync(stampFile(root, dir), 'utf8')).stamp;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Records that a package's dist was built from the sources `stamp` names. */
export function writeStamp(root, dir, stamp) {
  mkdirSync(join(root, STAMP_DIR), { recursive: true });
  writeFileSync(stampFile(root, dir), `${JSON.stringify({ stamp })}\n`);
}

/** Forgets a package's stamp, so a build that fails part way leaves its dist stale. */
export function clearStamp(root, dir) {
  rmSync(stampFile(root, dir), { force: true });
}

/**
 * Package directories, in build order, whose dist does not match the checked-out sources (or has no stamp); with `only`
 * (a set of directories), just those of them.
 */
export function stalePackages(root, manifests = workspaceManifests(root), only) {
  const stamps = packageStamps(root, manifests, only);
  return [...stamps]
    .filter(([dir, stamp]) => (!only || only.has(dir)) && readStamp(root, dir) !== stamp)
    .map(([dir]) => dir);
}
