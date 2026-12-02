// Checks that the asset library holds every input the films load, before a render starts. The films name their
// library files through `libraryAsset('<path>')` (assets.js); this scans the film sources for those paths, checks
// each one under the library's showcase-films folder (library.mjs) and, for a missing one, looks one folder down for
// it, the misplacement that once kept seven films from rendering (the inputs copied under `inputs/`).
//   node examples/showcase-films/check-inputs.mjs     exits 1 and lists what is missing
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSET_MANIFEST, parseAssetManifest } from '@margoengine/scenes/library';
import { libraryRoot } from './library.mjs';

const call = /\blibraryAsset\(\s*(['`])([^'`]*)\1?/g;

/**
 * The library paths one film source names: whole files (`north-yard/a.glb`), folders (`technical-films/`) and the
 * folder before a computed part (`showcase-12-15-inputs/${name}` and `'technical-films/wood-floor-' + x` give the
 * folder). Sorted, without repeats.
 * @param {string} source
 * @returns {{ path: string, folder: boolean }[]}
 */
export function libraryPaths(source) {
  const found = new Map();
  for (const [, quote, text] of source.matchAll(call)) {
    const literal = quote === '`' ? text.split('${')[0] : text,
      whole = !(quote === '`' && text.includes('${')) && !literal.endsWith('/') && !literal.endsWith('-'),
      path = whole ? literal : literal.slice(0, literal.lastIndexOf('/') + 1);
    if (!path) continue;
    found.set(path, { path, folder: !whole });
  }
  return [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The paths of `paths` missing under `root`, each with `elsewhere`: the subfolder of `root` that holds it instead,
 * if one does (one level down).
 * @param {string} root
 * @param {{ path: string, folder: boolean }[]} paths
 */
export function missingInputs(root, paths) {
  const subfolders = existsSync(root)
    ? readdirSync(root).filter((name) => statSync(join(root, name)).isDirectory())
    : [];
  const holds = (base, { path, folder }) => {
    const full = join(base, path);
    return existsSync(full) && statSync(full).isDirectory() === folder;
  };
  return paths
    .filter((p) => !holds(root, p))
    .map((p) => ({ ...p, elsewhere: subfolders.find((name) => holds(join(root, name), p)) ?? null }));
}

/**
 * The asset folders of `folders` (paths under `root`, the asset library, each `<lane>/<id>/`) a film cannot load, each
 * with `why`: no asset.json manifest (an asset kept in another layout), a manifest the engine refuses, or a part or data
 * file it names that is not there. Empty when every one resolves.
 * @param {string} root
 * @param {string[]} folders
 * @returns {{ folder: string, why: string }[]}
 */
export function unresolvedAssets(root, folders) {
  const out = [];
  for (const folder of folders) {
    const at = join(root, folder),
      file = join(at, ASSET_MANIFEST);
    if (!existsSync(file)) {
      out.push({ folder, why: `no ${ASSET_MANIFEST}: export the asset to its own folder with a manifest` });
      continue;
    }
    try {
      const manifest = parseAssetManifest(JSON.parse(readFileSync(file, 'utf8')), at);
      const missing = [...manifest.parts, ...(manifest.data ? [manifest.data] : [])].filter((p) => !existsSync(p));
      if (missing.length) out.push({ folder, why: `the manifest names files that are not there: ${missing.join(', ')}` });
    } catch (error) {
      out.push({ folder, why: error.message });
    }
  }
  return out;
}

/** Every film source's library paths, keyed by path, with the films that name each. */
export function filmInputs(folder = dirname(fileURLToPath(import.meta.url))) {
  const all = new Map();
  for (const name of readdirSync(folder).filter((n) => n.endsWith('.js')).sort())
    for (const p of libraryPaths(readFileSync(join(folder, name), 'utf8'))) {
      const entry = all.get(p.path) ?? { ...p, films: [] };
      entry.films.push(name);
      all.set(p.path, entry);
    }
  return [...all.values()];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = libraryRoot(),
    paths = filmInputs(),
    missing = missingInputs(root, paths);
  for (const m of missing)
    console.error(
      `missing ${m.path} (${m.films.join(', ')})` +
        (m.elsewhere ? `: it is under ${m.elsewhere}/; move or link it to the library's showcase-films folder` : ''),
    );
  console.log(`${paths.length - missing.length} of ${paths.length} film inputs present in ${root}`);
  // Last Train's explainers load their assets by folder and manifest, from the library's root.
  const { explainerAssetFolders } = await import('./last-train-explainers.js');
  const library = dirname(root),
    folders = explainerAssetFolders(),
    unresolved = unresolvedAssets(library, folders);
  for (const u of unresolved) console.error(`cannot load ${u.folder}: ${u.why}`);
  console.log(`${folders.length - unresolved.length} of ${folders.length} explainer assets resolve in ${library}`);
  process.exitCode = missing.length || unresolved.length ? 1 : 0;
}
