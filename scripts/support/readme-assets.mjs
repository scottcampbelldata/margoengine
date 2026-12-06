// Explicit, format-aware aliases. They prove runnable API examples, not the fictional asset's identity.
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, resolve } from 'node:path';
import { requiredFixture } from './required-fixture.mjs';
import { readmeCache, readmeExternalFiles } from '../fetch-readme-assets.mjs';
import { externalAssets, externalAssetRoot, requireExternalAssets } from './external-test-assets.mjs';

/** Node examples request the published URL unchanged; serve its exact pinned bytes as the page harness does. */
export function readmeNodeFetch(request = globalThis.fetch, root = externalAssetRoot()) {
  const sources = new Map(externalAssets.map((asset) => [asset.url, asset.file]));
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const file = sources.get(url);
    if (!file) return request(input, init);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    signal?.throwIfAborted();
    const path = requireExternalAssets(file, { root });
    return new Response(readFileSync(path), {
      headers: { 'content-type': file.endsWith('.gltf') ? 'model/gltf+json' : 'application/octet-stream' },
    });
  };
}

const decoder = 'packages/decoders/tests/fixtures/';
export const README_FILES = {
  '/sketches/ribbon.tilt': 'packages/loaders/tests/fixtures/tilt/ribbon.tilt',
  '/xr-pointer-box.glb': 'packages/exporters/tests/fixtures/Box.glb',
  // Two posts of one mesh through EXT_mesh_gpu_instancing, with lightmap UVs (lightmap's per-instance example).
  '/tram-car.glb': 'packages/lightmap/tests/fixtures/readme/instanced-posts.glb',
  '/models/robot.qb': 'packages/voxel-edit/tests/fixtures/readme/robot.qb',
  '/toy_car.usdz': 'packages/usdz/tests/fixtures/real/animated/BoxAnimated.usdz',
  '/model.usd': 'packages/usdz/tests/fixtures/readme/model.usda',
  '/teapot/teapot.usd': 'packages/usdz/tests/fixtures/real/usd-wg/intent-vfx/assets/teapot/teapot.usd',
  '/teapot/payload.usd': 'packages/usdz/tests/fixtures/real/usd-wg/intent-vfx/assets/teapot/payload.usd',
  '/teapot/mtl.usd': 'packages/usdz/tests/fixtures/real/usd-wg/intent-vfx/assets/teapot/mtl.usd',
  '/teapot/geo.usd': 'packages/usdz/tests/fixtures/real/usd-wg/intent-vfx/assets/teapot/geo.usd',
  '/teapot/geo/UtahTeapot.usd': 'packages/usdz/tests/fixtures/real/usd-wg/intent-vfx/assets/teapot/geo/UtahTeapot.usd',
  '/mesh.drc': decoder + 'readme/avocado.drc',
  '/meshopt.bin': decoder + 'readme/cube-positions.bin',
  '/capture.splat': 'packages/splats/test/fixtures/raccoon-v2.splat',
  '/capture.ply': 'packages/splats/test/fixtures/raccoon-v2.ply',
  '/capture.spz': 'packages/splats/test/fixtures/raccoon-v2.spz',
  '/capture.sog': 'packages/splats/test/fixtures/raccoon.sog',
  '/downlight.ies': 'packages/gltf/test/fixtures/lights/LightProfile.ies',
  // A sheet with two sparse morph targets, made by packages/gltf/test/fixtures/readme/make-face.mjs.
  '/models/face.glb': 'packages/gltf/test/fixtures/readme/face.glb',
  '/textures/albedo.ktx2': decoder + 'ktx2-gpu/alpha-uastc-zstd.ktx2',
  '/textures/sky-cube.ktx2': decoder + 'ktx2-layers/cube-uastc-zstd.ktx2',
  '/albedo.ktx2': decoder + 'ktx2-gpu/alpha-etc1s.ktx2',
  '/texture.ktx2': decoder + 'ktx2-gpu/alpha-uastc-zstd.ktx2',
  '/rock.ktx2': decoder + 'ktx2-gpu/alpha-uastc-zstd.ktx2',
  '/environment.ktx2': decoder + 'ktx2-hdr/odd-uastc-hdr.ktx2',
  '/sky.ktx2': decoder + 'ktx2-layers/cube-uastc-zstd.ktx2',
  '/terrain.ktx2': decoder + 'ktx2-layers/array-uastc.ktx2',
  '/texture.jxl': decoder + 'jxl/alpha_triangles.jxl',
  '/texture.pvr': decoder + 'pvr/test_image_pvrtc4bpp_v3.pvr',
  '/points.drc': decoder + 'draco-points/pc_color.drc',
  '/image.tga': 'examples/assets/texture-formats/checker.tga',
  '/image.tiff': 'examples/assets/texture-formats/checker-lzw.tif',
  '/texture.dds': 'examples/assets/texture-formats/checker-rgba.dds',
  '/studio.exr': 'packages/environment/tests/fixtures/BrightRings.exr',
  '/assembly.step': 'packages/cad/test/fixtures/bracket-assembly.step',
  // The ifc README loads a model and serves web-ifc's own runtime files from /ifc/ (the app hosts them).
  '/building.ifc': 'packages/ifc/tests/fixtures/wall.ifc',
  '/ifc/web-ifc.wasm': 'node_modules/web-ifc/web-ifc.wasm',
  '/ifc/web-ifc-api-iife.js': 'node_modules/web-ifc/web-ifc-api-iife.js',
  '/bracket.step': 'packages/cad/test/fixtures/bracket-assembly.step',
  '/parts/bracket.3mf': 'packages/loaders/tests/fixtures/gears.3mf',
  '/prints/multiprop-opaque.3mf': 'packages/loaders/tests/fixtures/3mf-samples/multiprop-opaque.3mf',
  '/prints/lattice-slices.3mf': 'packages/loaders/tests/fixtures/lattice-slices.3mf',
  '/scans/part.ply': 'packages/loaders/tests/fixtures/torus_colored.ply',
  '/fonts/Inter.ttf': 'packages/text/tests/fixtures/fonts/SourceSans3-Regular.ttf',
  '/fonts/InterVariable.ttf': 'packages/text/tests/fixtures/fonts/SourceSans3VF-Upright.ttf',
  '/fonts/SourceSans3-Regular.otf': 'packages/text/tests/fixtures/fonts/SourceSans3-Regular.otf',
  '/fonts/SourceSans3.woff2': 'site/fonts/SourceSans3-latin.woff2',
  '/fonts/source-sans.json': 'packages/text/tests/fixtures/fonts/readme/source-sans.json',
  '/fonts/source-sans.png': 'packages/text/tests/fixtures/fonts/readme/source-sans.png',
  '/scans/site.las': 'packages/points/tests/fixtures/laz/point-time-color.las',
  '/scans/site.laz': 'packages/points/tests/fixtures/laz/point-time-color.laz',
  '/surveys/quarry.laz': 'packages/points/tests/fixtures/laz/point-time-color.laz',
  '/scan.copc.laz': 'packages/points/tests/fixtures/laz/simple.copc.laz',
  '/assets/shot.fbx': 'packages/fbx/test/fixtures/blender-shot.fbx',
  '/assets/room.fbx': 'packages/fbx/test/fixtures/blender-layers.fbx',
  '/assets/character.fbx': 'packages/fbx/test/fixtures/blender-rig.fbx',
  '/assets/character.json': 'packages/fbx/test/fixtures/character-creator.json',
  '/assets/maya-rig.fbx': 'packages/fbx/test/fixtures/real/maya_mixed_inherit_mode_7700_ascii.fbx',
  '/assets/take.fbx': 'packages/fbx/test/fixtures/real/maya_anim_layers_7500_ascii.fbx',
  '/assets/crate.fbx': 'packages/fbx/test/fixtures/real/max_pbr_metal_rough_material_7700_ascii.fbx',
  '/assets/nurbs-plane.fbx': 'packages/fbx/test/fixtures/real/maya_nurbs_surface_plane_7500_ascii.fbx',
  '/assets/route.fbx': 'packages/fbx/test/fixtures/real/max_nurbs_curve_rational_7500_binary.fbx',
  '/assets/hero.fbx': 'packages/fbx/test/fixtures/real/maya_dq_weights_7500_binary.fbx',
  // The made-up destroyer of scenes' loadShip and loadFleet (packages/scenes/test/fixtures/made-up-ship/make.mjs).
  '/asset-library/ships/made-up-destroyer/asset.json': 'packages/scenes/test/fixtures/made-up-ship/asset.json',
  '/asset-library/ships/made-up-destroyer/made-up-ship.gltf': 'packages/scenes/test/fixtures/made-up-ship/made-up-ship.gltf',
  '/asset-library/ships/made-up-destroyer/ship-spec.json': 'packages/scenes/test/fixtures/made-up-ship/ship-spec.json',
};
export const README_DOWNLOADS = {
  '/scans/plant-room.e57': 'e57-room/room-scan-two-stations.e57',
  '/models/teapot.3ds': '3ds-nasa/Shuttle Carrier - SLIC.3ds',
  '/models/ship.lwo': 'lwo-nasa/TOPEX-Poseidon.lwo',
  '/prints/bracket.amf': 'amf-rook/Rook.amf',
  '/models/knight.md2': 'md2-dolphin/dolphin.md2',
  '/models/tank.md2': 'md2-dolphin/dolphin.md2',
  '/molecules/1crn.pdb': 'pdb-crambin/1CRN.pdb',
  '/maps/tower.kmz': 'kmz-macky/MackyBldg.kmz',
  '/motion/logo.json': 'lottie-twitterheart/TwitterHeart.json',
  '/sims/smoke.vdb': 'smoke.vdb',
  '/parts/bracket.stl': 'stl-binary-3dsmax/3DSMaxExport.STL',
  '/logo.svg': 'svg-inkscape/Example.svg',
  '/prints/lithophane.3mf': '3mf-textures/multipletextures.3mf',
  '/text.txt': 'dae-maya-skin/library_controllers_skin.dae',
  '/map.tmx': 'tmx-objects/sandbox.tmx',
  '/objs.tsx': 'tmx-objects/objs.tsx',
  '/models/crate.obj': 'obj-mtl-doorman/doorman.obj',
  '/models/doorman.mtl': 'obj-mtl-doorman/doorman.mtl',
  '/crate.mtl': 'obj-mtl-doorman/doorman.mtl',
  '/scans/fullwave.laz': 'laz-format10/fullwave.laz',
  '/scans/fullwave.wdp': 'laz-format10/fullwave.wdp',
  '/skin.pcx': 'pcx-pil184/pil184.pcx',
  '/node.br': 'brotli/alice29.txt.compressed',
};
for (const { file } of JSON.parse(readFileSync(new URL('./readme-companions.json', import.meta.url), 'utf8'))) {
  README_DOWNLOADS[`/models/${file}`] = `obj-mtl-doorman/${file}`;
}

/** A selected required alias fails on absence/LFS; it never falls through to unrelated bytes or HTML. */
export function readmeFixture(
  pathname,
  base = resolve(import.meta.dirname, '../..'),
  cache = readmeCache(),
  externalRoot = externalAssetRoot(),
) {
  const external = readmeExternalFiles[pathname];
  if (external) return { path: requireExternalAssets(external, { root: externalRoot }) };
  const tracked = README_FILES[pathname],
    downloaded = README_DOWNLOADS[pathname];
  if (!tracked && !downloaded) return undefined;
  const path = tracked ? resolve(base, tracked) : resolve(cache, downloaded);
  requiredFixture(
    path,
    tracked
      ? `git lfs pull; restore ${tracked} or run its documented fixture fetch command`
      : 'node scripts/fetch-readme-assets.mjs',
  );
  return { path };
}

/** A caller-selected tool enters only the example child PATH. The runner environment stays intact. */
export function readmeNodeEnv(env = process.env) {
  const file = env.MARGO_README_FFMPEG;
  if (!file) return env;
  requiredFixture(file, 'node scripts/fetch-readme-assets.mjs --ffmpeg (after npm run build:packages)');
  return { ...env, PATH: `${dirname(file)}${delimiter}${env.PATH ?? ''}` };
}

/** Single byte range, including open and suffix ranges. Null means HTTP 416. */
export function sampleRange(range, size) {
  if (!range) return undefined;
  const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!parts || (!parts[1] && !parts[2]) || size === 0) return null;
  const suffix = parts[1] === '';
  const start = suffix ? Math.max(0, size - Number(parts[2])) : Number(parts[1]);
  const end = suffix || parts[2] === '' ? size - 1 : Math.min(size - 1, Number(parts[2]));
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    start <= end &&
    start < size &&
    (!suffix || Number(parts[2]) > 0)
    ? { start, end }
    : null;
}

/** Serve the real file, preserving Range semantics for streaming texture and point-cloud readers. */
/** Media types a page needs to run a served file: a worker's importScripts refuses a script sent as octet-stream. */
const SAMPLE_TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };

export function serveSample(request, response, path) {
  const size = statSync(path).size,
    range = sampleRange(request.headers.range, size);
  response.setHeader('accept-ranges', 'bytes');
  response.setHeader('content-type', SAMPLE_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
  if (range === null) {
    response.statusCode = 416;
    response.setHeader('content-range', `bytes */${size}`);
    return response.end();
  }
  response.statusCode = range ? 206 : 200;
  response.setHeader('content-length', range ? range.end - range.start + 1 : size);
  if (range) response.setHeader('content-range', `bytes ${range.start}-${range.end}/${size}`);
  if (request.method === 'HEAD') return response.end();
  return createReadStream(path, range ?? {}).pipe(response);
}
