// Where the Fauld tools find the files the repository does not hold: the shot list, the asset library and its OS
// Terrain 50 grid. Each is the command line's value when given; else its environment variable (FAULD_SHOT_LIST,
// FAULD_LIBRARY, FAULD_DEM); else the first that exists of this checkout's private/ folder, the main checkout's
// private/ folder (a worktree's tools find the files kept once beside the main checkout) and the older place beside
// the Projects folder. When none exists the error names every place it looked and how to give one.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The checkouts to look in: this one, then the main one when this is a worktree. */
export function fauldRoots(from = here) {
  const own = resolve(from, '../..'),
    roots = [own];
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: from,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const main = dirname(common);
    if (main !== own) roots.push(main);
  } catch {
    // Not in a git checkout (a copied tools folder): this checkout alone.
  }
  return roots;
}

const KINDS = {
  csv: {
    env: 'FAULD_SHOT_LIST',
    flag: '--csv=<path>',
    places: (root) => [join(root, 'private/channel-films/fauld-shot-list-recut.csv')],
    old: (root) => join(root, '../channel-films/Docs/fauld-shot-list-recut.csv'),
  },
  library: {
    env: 'FAULD_LIBRARY',
    flag: '--library=<folder>',
    places: (root) => [join(root, 'private/fauld-library')],
    old: (root) => join(root, '../../Assets/blender-library'),
  },
  dem: {
    env: 'FAULD_DEM',
    flag: '--dem=<grid .f32>',
    places: (root) => [join(root, 'private/fauld-library/dem/os-terrain-50/fauld_sk12_sk23.f32')],
    old: (root) => join(root, '../../Assets/blender-library/dem/os-terrain-50/fauld_sk12_sk23.f32'),
  },
};

/**
 * The path of the Fauld file `kind` ('csv', 'library' or 'dem'): `given` (the command line's value) when set, else the
 * kind's environment variable, else the first that exists of each checkout's private/ place and the old place beside
 * the Projects folder.
 * @throws Error naming every place looked in, the flag and the environment variable, when none exists.
 */
export function fauldPath(kind, given, { env = process.env, roots = fauldRoots() } = {}) {
  const k = KINDS[kind];
  if (!k) throw new TypeError(`Unknown Fauld file '${kind}'; use csv, library or dem.`);
  if (given) {
    if (!existsSync(given)) throw new Error(`Fauld ${kind}: ${given} (given as ${k.flag}) does not exist.`);
    return given;
  }
  if (env[k.env]) {
    if (!existsSync(env[k.env])) throw new Error(`Fauld ${kind}: ${env[k.env]} (from ${k.env}) does not exist.`);
    return env[k.env];
  }
  const tried = [...roots.flatMap((r) => k.places(r)), k.old(roots[0])];
  const found = tried.find((p) => existsSync(p));
  if (found) return found;
  throw new Error(
    `Fauld ${kind} not found. Looked in:\n  ${tried.join('\n  ')}\nGive it with ${k.flag} or set ${k.env}.`,
  );
}
