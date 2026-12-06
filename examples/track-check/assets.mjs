// Fetches the CC0 Poly Haven scans the track's materials name (TRACK_SCANS) into the asset library's track/textures
// folder, where examples/track-check reads them (polyHavenScans): colour, OpenGL normal and height at 1k, md5-checked.
// Run once on the machine whose library the page server serves: node examples/track-check/assets.mjs
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assetLibraryRoot } from '../../vite.config.mjs';

const folder = join(resolve(assetLibraryRoot()), 'track', 'textures');
const cdn = 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/';
// [id, diff md5, nor_gl md5, disp md5] from https://api.polyhaven.com/files/<id>.
const scans = [
  ['rust_coarse_01', 'c2d2facc7184f216d15a8f9957d3aa4c', '77f701cbbf5042f6531e7a5af3a4d171', 'eed00d5421d1dcd0cbbb5b7b1f1c3244'],
  ['rough_wood', '92d4b3dd46bab95248f5a7680b7882e7', '1c9829c9023f74c74eaeba28e56e5144', '761ebb34418e43b3a91ede31461c1ffc'],
  ['weathered_brown_planks', 'e2fbdf7ed402e272e33e3f7ba707cf69', '1180a2ce3566529b25128252e02bd049', '63aa40e247c2a0098ad43ed81904261f'],
  ['concrete_floor_worn_001', 'e35597cca586150b1ab2aa9a331a39c5', '9de6626758f8793b71182b892c110827', '0b32e6d3d15e8414c9a92a463e367599'],
  ['brown_mud_dry', '0c0ad82fec60f091690c69c23657cb74', 'a842517bea5187ccbceb69fd26629d1e', 'df23614707acdfece0d89aa7299e1fa3'],
  ['gravel_floor', '4f055e1545dcf41f347600fbb01d9ac2', '2377939c71250cf32f8b842bc4f3fe82', '5e616ed00b443bc3741d4aa219bc9319'],
  ['gravel_floor_02', '9e420814367b8ee7a25bcfea10ff4b08', 'ed3da750848a3e05faff98bc5b08c491', '1ba47d543943b4d855d169603f4c579e'],
  ['rocky_gravel', 'a1d5a23e5df0f2a43ec69d9a1b1c3f92', '9951d3f40a0ea515d799ef2aa271534d', 'c139e789639e1a90329a17d4ee891aee'],
];
const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');
for (const [id, ...sums] of scans) {
  await mkdir(join(folder, id), { recursive: true });
  for (const [kind, sum] of [['diff', sums[0]], ['nor_gl', sums[1]], ['disp', sums[2]]]) {
    const name = `${id}_${kind}_1k.jpg`,
      target = join(folder, id, name);
    const cached = await readFile(target).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (cached && md5(cached) === sum) continue;
    const response = await fetch(`${cdn}${id}/${name}`, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (md5(bytes) !== sum) throw new Error(`${name}: checksum mismatch`);
    await writeFile(target, bytes);
    console.log(name);
  }
}
