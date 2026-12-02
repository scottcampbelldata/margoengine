// Copies the Last Train assets from the dev PC's asset library into this machine's (the folder the Vite server serves
// at /asset-library/), so the film loads the Blender lanes' latest exports. Re-run whenever a lane updates them.
// Usage: node examples/showcase-films/sync-last-train-assets.mjs [--host=dev]
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkModel } from '../../tools/shot/interior-heights.mjs';
import { assetLibraryRoot } from '../../vite.config.mjs';

const host = process.argv.find((a) => a.startsWith('--host='))?.slice(7) ?? 'dev';
// The dev PC keeps its asset library where this machine does (MARGO_DEV_ASSET_LIBRARY names another place).
const remote = (process.env.MARGO_DEV_ASSET_LIBRARY ?? assetLibraryRoot()).replaceAll('\\', '/');
const local = assetLibraryRoot();
// What the film loads: the lanes' YouTube sets (train/train-film, valley/valley-film: the full Blender outputs), with
// each lane's label, stats and previews; never the .blend files, the source tiles or work files.
// The film's FOLDERS (last-train.js), inside the asset library.
const files = {
  'showcase-films/last-tram-2/train/train-film': ['train-lod0.glb', 'stats.json', 'LABEL.md', 'consist.json'],
  'alpine-railway/valley/valley-film': [
    'gltf',
    'terrain',
    'track-centreline.json',
    'lights.json',
    'valley-manifest.json',
  ],
  'alpine-railway/valley/textures': ['withered_grass', 'gravel_floor', 'models'],
};
const exists = (path) => {
  try {
    execFileSync('ssh', [host, `if (Test-Path '${path}') { exit 0 } else { exit 1 }`], {
      stdio: 'ignore',
      timeout: 60000,
    });
    return true;
  } catch {
    return false;
  }
};
for (const [folder, names] of Object.entries(files)) {
  mkdirSync(join(local, folder), { recursive: true });
  for (const name of names) {
    if (!exists(`${remote}/${folder}/${name}`)) continue;
    execFileSync('scp', ['-q', '-r', `${host}:${remote}/${folder}/${name}`, join(local, folder) + '/'], {
      stdio: 'inherit',
      timeout: 15 * 60 * 1000,
    });
    console.log(`${folder}/${name}`);
  }
}
// The train's doors and racks against each carriage's floor (KB-TRAIN-DOORHEIGHT1): a door a walker's eye looks over
// stops the sync here, before a render takes it.
const train = join(local, 'showcase-films/last-tram-2/train/train-film');
const { faults, lowest } = checkModel(join(train, 'train-lod0.glb'), join(train, 'consist.json'));
for (const h of lowest) console.log(`${h.vehicle} lowest ${h.kind} ${h.height.toFixed(3)} m over the floor`);
if (faults.length) throw new Error(`the train's interior is too low:\n${faults.join('\n')}`);
