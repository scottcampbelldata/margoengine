// Writes library.json at the root of an asset library folder, the index @margoengine/scenes/library reads:
//   node tools/library-index.mjs ../../Assets/blender-library   (the folder that holds the library, relative or absolute)
// Layout it reads: <subject>/<kind>/<id>/<id>_2k.gltf (a model), <subject>/hdri/<id>_2k.hdr (a sky), and any folder at
// any depth holding an asset.json manifest (an asset exported in parts: @margoengine/scenes/library parseAssetManifest).
// Textures sit beside their model and are not listed. The library folder is never in the repository; only this tool is.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ASSET_MANIFEST, parseAssetManifest } from '@margoengine/scenes/library';

/**
 * The asset folders of `folders` (paths under `root`, the library, each `<lane>/<id>/`) a loader cannot load, each with
 * `why`: no asset.json manifest (an asset kept in another layout), a manifest the engine refuses, or a part or data
 * file it names that is not there. Empty when every one resolves: run it on what a film references before rendering.
 * @param {string} root
 * @param {readonly string[]} folders
 * @returns {{ folder: string, why: string }[]}
 */
export function unresolvedAssetFolders(root, folders) {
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
      if (missing.length)
        out.push({ folder, why: `the manifest names files that are not there: ${missing.join(', ')}` });
    } catch (error) {
      out.push({ folder, why: error.message });
    }
  }
  return out;
}

/** The index of the library at `root`: every glTF model and HDR sky, ids unique (a repeat keeps the first and is reported). */
export function indexLibrary(root) {
  const assets = [],
    seen = new Set(),
    repeats = [];
  const add = (asset) => {
    if (seen.has(asset.id)) repeats.push(asset.id);
    else {
      seen.add(asset.id);
      assets.push(asset);
    }
  };
  const dirs = (path) =>
    readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  // Asset folders with a manifest, anywhere: each one asset of its parts.
  const manifests = (folder, rel) => {
    if (existsSync(join(folder, 'asset.json'))) {
      const m = JSON.parse(readFileSync(join(folder, 'asset.json'), 'utf8'));
      if (
        m?.format !== 'margo-asset' ||
        m.version !== 1 ||
        typeof m.id !== 'string' ||
        !Array.isArray(m.parts) ||
        !m.parts.length
      )
        throw new RangeError(
          `${rel}/asset.json is not an asset manifest; write { format: 'margo-asset', version: 1, id, parts }`,
        );
      const [subject = '', kind = ''] = rel.split('/');
      const parts = m.parts.map((p) => `${rel}/${p}`);
      add({
        id: m.id,
        subject,
        kind,
        type: 'model',
        file: parts[0],
        bytes: m.parts.reduce((n, p) => n + (existsSync(join(folder, p)) ? statSync(join(folder, p)).size : 0), 0),
        parts,
        ...(m.data ? { data: `${rel}/${m.data}` } : {}),
      });
      return true;
    }
    let found = false;
    for (const d of dirs(folder)) found = manifests(join(folder, d), rel ? `${rel}/${d}` : d) || found;
    return found;
  };
  manifests(root, '');
  for (const subject of dirs(root))
    for (const kind of dirs(join(root, subject))) {
      const base = join(root, subject, kind);
      if (kind === 'hdri') {
        for (const f of readdirSync(base).sort()) {
          const m = /^(.+?)(_[0-9]k)?\.hdr$/.exec(f);
          if (m)
            add({
              id: m[1],
              subject,
              kind,
              type: 'sky',
              file: `${subject}/${kind}/${f}`,
              bytes: statSync(join(base, f)).size,
            });
        }
        continue;
      }
      for (const id of dirs(base)) {
        if (existsSync(join(base, id, 'asset.json'))) continue; // indexed from its manifest
        const file = readdirSync(join(base, id))
          .filter((f) => f.endsWith('.gltf'))
          .sort()[0];
        if (file)
          add({
            id,
            subject,
            kind,
            type: 'model',
            file: `${subject}/${kind}/${id}/${file}`,
            bytes: statSync(join(base, id, file)).size,
          });
      }
    }
  return { index: { version: 1, assets }, repeats };
}

if (
  import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}` ||
  process.argv[1]?.endsWith('library-index.mjs')
) {
  const root = process.argv[2] && resolve(process.argv[2]);
  if (!root) {
    console.error('Usage: node tools/library-index.mjs <library folder>');
    process.exitCode = 2;
  } else {
    const { index, repeats } = indexLibrary(root);
    writeFileSync(join(root, 'library.json'), JSON.stringify(index));
    console.log(
      `${index.assets.length} assets written to ${join(root, 'library.json')}${repeats.length ? `; repeated ids kept once: ${repeats.join(', ')}` : ''}`,
    );
  }
}
