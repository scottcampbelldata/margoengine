// Copies the Last Train assets from the dev PC's asset library into this machine's (the folder the Vite server serves
// at /asset-library/), so the film loads the Blender lanes' latest exports. Re-run whenever a lane updates them.
// Usage: node examples/showcase-films/sync-last-train-assets.mjs [--host=dev]
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { assetLibraryRoot } from '../../vite.config.mjs';

const host = process.argv.find((a) => a.startsWith('--host='))?.slice(7) ?? 'dev';
// The dev PC keeps its asset library where this machine does (MARGO_DEV_ASSET_LIBRARY names another place).
const remote = `${(process.env.MARGO_DEV_ASSET_LIBRARY ?? assetLibraryRoot()).replaceAll('\\', '/')}/showcase-films/last-tram-2`;
const local = join(assetLibraryRoot(), 'showcase-films', 'last-tram-2');
// What the film loads, plus each lane's label and build script; never the sources, previews or work files.
const files = {
  train: ['train-lod0.glb', 'train-lod1.glb', 'LABEL.md', 'build_train.py', 'stats.json'],
  valley: ['glb', 'terrain', 'textures', 'track-centreline.json', 'lights.json', 'valley-manifest.json', 'LABEL.md', 'build_valley.py'],
};
// Each lane also writes a tier pair (Scott, 2026-12-01): <lane>-film/ for the YouTube master and <lane>-web/ for the
// 60 fps player, with the same file names. Copy whichever exist.
const exists = (path) => {
  try {
    execFileSync('ssh', [host, `if (Test-Path '${path}') { exit 0 } else { exit 1 }`], { stdio: 'ignore', timeout: 60000 });
    return true;
  } catch {
    return false;
  }
};
for (const lane of ['train', 'valley'])
  for (const tier of ['film', 'web'])
    if (exists(`${remote}/${lane}-${tier}`)) files[`${lane}-${tier}`] = files[lane];
for (const [folder, names] of Object.entries(files)) {
  mkdirSync(join(local, folder), { recursive: true });
  for (const name of names) {
    if (folder.includes('-') && !exists(`${remote}/${folder}/${name}`)) continue;
    execFileSync('scp', ['-q', '-r', `${host}:${remote}/${folder}/${name}`, join(local, folder) + '/'], {
      stdio: 'inherit',
      timeout: 15 * 60 * 1000,
    });
    console.log(`${folder}/${name}`);
  }
}
