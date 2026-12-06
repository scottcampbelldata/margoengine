// Last Train: a classic metre-gauge train in the Swiss Alps on a clear late-winter afternoon (examples/showcase-films/
// last-tram-2-plan.md). The valley is real measured elevation (swisstopo swissALTI3D and swissALTIRegio, SWISSIMAGE
// colour); the line, the village, the station and the train are original (asset library last-tram-2/, the Train and
// Valley lanes' Blender exports). Every picture is Margo's.
import { PbrMaterial } from '@margoengine/core';
import { GaitCamera, postureEye, walkableGround, wallsFromTriangles } from '@margoengine/cinematic/gait';
import { TrackCamera } from '@margoengine/cinematic/rail';
import { modelLightmapMeshes } from '@margoengine/lightmap/mesh';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { expandInstances, instancing } from '@margoengine/gltf/pbr-instancing';
import { NodeRig, getSceneBounds, lodSwitch, nodeBounds } from '@margoengine/gltf/scene';
import { bindSceneContacts, terrainContactRegion } from '@margoengine/gltf/physics';
import { applyLightmap, decodeLightmap } from '@margoengine/lightmap/apply';
import { HangingStraps, LooseObject } from '@margoengine/physics/straps';
import { loadRailBake } from '@margoengine/physics/rail';
import { GTAO } from '@margoengine/post/gtao';
import { Scatter } from '@margoengine/scatter';
import { GrassScatter } from '@margoengine/scatter/grass';
import { bindScatterContacts } from '@margoengine/scatter/contact-check';
import { Sky, sunlight } from '@margoengine/sky';
import { AerialPerspective } from '@margoengine/sky/aerial';
import { volumetricCloudShadows } from '@margoengine/sky/cloud-shadows';
import { VolumetricClouds } from '@margoengine/sky/volumetric-clouds';
import { TerrainHeightmap } from '@margoengine/terrain';
import { corridorBand } from '@margoengine/terrain/corridor';
import { terrainFar } from '@margoengine/terrain/far';
import { TerrainHoles } from '@margoengine/terrain/holes';
import { GROUND } from './last-train-ground.js';
import {
  GROUND_ALBEDO,
  alpineGroundWeights,
  gridHeightField,
  groundImage,
  layerTextures,
  matchAlbedo,
  nestedHeightField,
} from '@margoengine/terrain/height-grid';
import { buildBoulder } from '@margoengine/terrain/rocks';
import { TerrainStream } from '@margoengine/terrain/stream';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { clamp, ease, mix, ramp } from './film.js';
import { EXPLAINER, EXPLAINERS, mountExplainer } from './last-train-explainers.js';
import { CUTS, CUT_CARDS, SHOT_LIBRARY } from './last-train-cuts.js';
import {
  CAR_A_OFFSET,
  FOREST_CAMERA,
  SHOWN_AGAIN,
  STOP,
  bakedTrainState,
  carACentre,
  line,
  railBake,
  timetable,
  vehicles,
} from './last-train-line.js';
import { cutSeconds, spanAt as cutSpanAt } from '../../tools/shot/story-clock.mjs';

export { CUTS, CUT_CARDS, SHOT_LIBRARY };

const query = new URLSearchParams(globalThis.location?.search ?? '');
/**
 * Strips of ground kept clear of trees where a stand genuinely sits in a planned sight line and no camera move clears
 * it (@margoengine/cameras/clearance sightCorridor, as the forest scatters' `paths`). Empty: every camera the QA
 * flagged was moved or re-timed instead (last-train-cameras.mjs).
 */
const SIGHT_CORRIDORS = [
  // Shot 1, the cold open's wide over the gorge (A1): a stand on the hillside below the lens, 60 to 85 m off, covered
  // the middle of the frame and the camera cannot move off the only hillside that sees the whole viaduct. Its sight
  // line to the deck (sightCorridor of @margoengine/cameras), 20 m wide.
  {
    points: [
      [-1306.68, 2118.65],
      [-1146.07, 1889.28],
    ],
    width: 20,
  },
];
/**
 * `?qa=<seconds,...>`: the frames at those seconds of the page are measured, each once its frame has drawn, against the
 * trees it culled (last-train-cameras.mjs).
 */
const QA = query.has('qa') ? new Set(query.get('qa').split(',').map(Number)) : null;
const chosen = SHOT_LIBRARY.find((shot) => shot.name === query.get('shot'));
const cut = CUTS[query.get('cut')] ?? (chosen ? [[chosen.from, chosen.to]] : null);
const cutCards = CUT_CARDS[query.get('cut')] ?? null;
/** The cut's span at `local` seconds of the page: its story time, its named camera (or none) and seconds into it. */
export function spanAt(local) {
  return cutSpanAt(cut, local);
}
/** Seconds of story clock before the picked shot (0 for the whole sequence). */
export const SHOT_START = cut?.[0][0] ?? 0;
/** Whether the page renders one shot or a cut (no end card). */
/** An asset explainer that plays in the valley (?explainer=<id>, last-train-explainers.js), or null. */
const VALLEY_EXPLAINER = EXPLAINERS[EXPLAINER]?.where === 'valley' ? EXPLAINER : null;
export const SINGLE_SHOT = !!cut || !!VALLEY_EXPLAINER;
export const DURATION = VALLEY_EXPLAINER
  ? EXPLAINERS[VALLEY_EXPLAINER].seconds
  : cut
    ? cutSeconds(cut)
    : SHOT_LIBRARY.at(-1).to;
/** The story clock at `local` seconds of the page: through the cut's spans, else straight. */
export function storyTime(local) {
  return spanAt(local).time;
}
// One target (Scott, 2026-12-01): the YouTube master, rendered offline by Margo from the lanes' full Blender outputs
// (the YouTube sets train/train-film and valley/valley-film), at Margo's highest settings; frame time is no object.
export const TIER = 'film';
const QUALITY = { trees: 900000, treeRings: [90, 420, 4500], gtaoSteps: 10, cloudSteps: 96, cloudLight: 8 };
/** Sun shadows: four cascades of 4096 texels; each shot sets how far they reach. */
export const SHADOWS = { resolution: 4096, distance: 600, cascades: 4, normalBias: 0.02 };
// Every asset path of the film starts here, as folders of the asset library (served at /asset-library/): the valley
// and the train live in the reusable alpine-railway library.
const FOLDERS = {
  train: 'alpine-railway/train/train-film',
  valley: 'alpine-railway/valley/valley-film',
  layers: 'alpine-railway/valley/textures',
};
const LIBRARY = new URL('/asset-library/', globalThis.location?.href ?? 'http://localhost/');
// The film's own bakes, in its cache folder (MARGO_FILM_CACHE, served at /film-cache/; last-train-bake.mjs writes them),
// and its rail bake (last-train-rail-bake.mjs) in the cache's rail folder.
const RAIL_CACHE = new URL('/film-cache/rail/', globalThis.location?.href ?? 'http://localhost/');
const CACHE = new URL('/film-cache/bakes/film/', globalThis.location?.href ?? 'http://localhost/');
const asset = (path) => {
  const [lane, ...rest] = path.split('/');
  if (!FOLDERS[lane] || rest.some((part) => part === '..'))
    throw new RangeError(`not a Last Train asset path: ${path}`);
  return new URL(`${FOLDERS[lane]}/${rest.join('/')}`, LIBRARY).href;
};
/** The valley lane's glTF files: the line, its structures, the station, the village and the rocks. */
const VALLEY_FILES = ['line', 'structures', 'station', 'village', 'rocks'];

// ------------------------------------------------------------------------------------------------ sun and air
// 46.4 N, about 15:30 on 1 March: the sun 20 degrees up at azimuth 225 (south-west), a low afternoon light. Azimuth from north towards
// east; glTF x east, z south.
const SUN_ELEVATION = (20 * Math.PI) / 180,
  SUN_AZIMUTH = (225 * Math.PI) / 180;
export const sun = [
  Math.sin(SUN_AZIMUTH) * Math.cos(SUN_ELEVATION),
  Math.sin(SUN_ELEVATION),
  -Math.cos(SUN_AZIMUTH) * Math.cos(SUN_ELEVATION),
];
const turbidity = 2.2;
// The sun's colour through this air at the valley's 1.4 km (the sky package's transmittance), never a hand-set colour.
const sunColor = Array.from(sunlight(sun[1], 1.4, turbidity));

// ------------------------------------------------------------------------------------------------ small maths
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const _dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const _cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => scale(a, 1 / (Math.hypot(...a) || 1));
const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

/** Catmull-Rom keys `[time, value[]]` at `t`, held at the ends. */
function spline(keys, t) {
  if (t <= keys[0][0]) return keys[0][1].slice();
  if (t >= keys.at(-1)[0]) return keys.at(-1)[1].slice();
  let i = 0;
  while (keys[i + 1][0] < t) i++;
  const [t1, b] = keys[i],
    [t2, c] = keys[i + 1];
  const a = keys[Math.max(0, i - 1)],
    d = keys[Math.min(keys.length - 1, i + 2)];
  const h = t2 - t1,
    s = (t - t1) / h,
    s2 = s * s,
    s3 = s2 * s;
  return b.map((v, k) => {
    const m1 = ((c[k] - a[1][k]) / Math.max(t2 - a[0], 1e-6)) * h;
    const m2 = ((d[1][k] - v) / Math.max(d[0] - t1, 1e-6)) * h;
    return (2 * s3 - 3 * s2 + 1) * v + (s3 - 2 * s2 + s) * m1 + (-2 * s3 + 3 * s2) * c[k] + (s3 - s2) * m2;
  });
}

// ------------------------------------------------------------------------------------------------ the timetable
// The runs, the stop and the consist's reference are last-train-line.js's (the same copy the sound uses).
// From 1000 s (the free window) the train stands hidden at the far end of the line: those shots show no story.
const FREE = 1000;
const TWO_CARRIAGES = {
  vehicles: [
    { node: 'Loco', centre_z: 0, bogie_centres_z: [3.6, -3.6] },
    { node: 'CarA', centre_z: -15.41, bogie_centres_z: [-9.41, -21.41] },
    { node: 'CarB', centre_z: -33.17, bogie_centres_z: [-27.17, -39.17] },
  ],
};

// ------------------------------------------------------------------------------------------------ terrain
/** One of the valley's surveys (terrain.json `grids`: little-endian u16, metres = 500 + sample / 16) as a height field. */
async function grid(info, name, signal) {
  const g = info.grids[name];
  const response = await fetch(asset('valley/terrain/' + g.file), { signal });
  if (!response.ok) throw new Error('Cannot load terrain grid ' + g.file);
  const raw = new Uint16Array(await response.arrayBuffer());
  if (raw.length !== g.width * g.height) throw new Error(`${g.file} is not ${g.width} x ${g.height}`);
  const size = [(g.width - 1) * g.spacing, (g.height - 1) * g.spacing];
  return gridHeightField({
    width: g.width,
    height: g.height,
    heights: raw,
    exaggeration: 1 / 16,
    base: 500,
    size,
    origin: g.origin,
  });
}

async function pixels(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Cannot load ' + url);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
  bitmap.close();
  return { width: canvas.width, height: canvas.height, data };
}

/** An image over the ground (terrain.json `orthophoto` and `forest`: pixel (0, 0) centred at `origin`). */
const draped = (image, info) => groundImage({ ...image, origin: info.origin, spacing: info.spacing });

/** `source` redrawn with its mean colour brought to a measured albedo (`matchAlbedo`, terrain/height-grid). */
function calibrated(source, albedo) {
  const canvas = new OffscreenCanvas(source.width, source.height),
    context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  image.data.set(matchAlbedo(image.data, albedo));
  context.putImageData(image, 0, 0);
  return canvas;
}

function snowCanvas() {
  const canvas = new OffscreenCanvas(512, 512),
    context = canvas.getContext('2d');
  const image = context.createImageData(512, 512);
  let seed = 9127;
  for (let i = 0; i < 512 * 512; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const x = i % 512,
      y = (i / 512) | 0;
    // Wind-packed snow: faint drift ripples and grain about a mean brought to its measured albedo (GROUND_ALBEDO.snow).
    const v = 214 + 9 * Math.sin(x * 0.045 + Math.sin(y * 0.03) * 2.1) + (seed / 4294967296 - 0.5) * 10;
    image.data.set([v, v, v, 255], i * 4);
  }
  context.putImageData(image, 0, 0);
  return calibrated(canvas, GROUND_ALBEDO.snow);
}

// Layer order (alpineGroundWeights): 0 meadow, 1 scree and bare soil, 2 rock, 3 snow, 4 forest floor. Meadow and
// scree keep their photographs' detail and take the summer orthophoto's colour (tintDetail); rock, snow and the floor
// under the trees keep measured albedos (GROUND_ALBEDO: the photo there shows rock faces stretched, or the canopy).
const LAYERS = [
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.25, bump: 0.35, macro: 0.4, tint: true, tintDetail: true },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.4, bump: 0.4, macro: 0.3, tint: true, tintDetail: true },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.12, bump: 0.5, macro: 0.55 },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.2, bump: 0.15, macro: 0.3 },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.3, bump: 0.35, macro: 0.3 },
];
const _smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

async function buildTerrain(engine, info, centreline, contacts, signal) {
  const [corridor, near, mid, far, orthoNear, orthoMid, forestNear, forestMid, textures] = await Promise.all([
    info.grids.corridor ? grid(info, 'corridor', signal) : null,
    grid(info, 'near', signal),
    grid(info, 'mid', signal),
    grid(info, 'far', signal),
    pixels(asset('valley/terrain/' + info.orthophoto.near.file), signal),
    pixels(asset('valley/terrain/' + info.orthophoto.mid.file), signal),
    pixels(asset('valley/terrain/' + info.forest.near.file), signal),
    pixels(asset('valley/terrain/' + info.forest.mid.file), signal),
    Promise.all(
      [
        'withered_grass/withered_grass_diff_1k.jpg',
        'gravel_floor/gravel_floor_diff_1k.jpg',
        'models/boulder_01/textures/boulder_01_diff_1k.jpg',
      ].map(async (file) => {
        const response = await fetch(asset('layers/' + file), { signal });
        if (!response.ok) throw new Error('Cannot load ' + file);
        return createImageBitmap(await response.blob());
      }),
    ),
  ]);
  // The finest survey that covers a point: the 0.5 m corridor along the line, the 2 m square, then 8 m and 30 m.
  const height = nestedHeightField([corridor, near, mid, far].filter(Boolean));
  // The tunnel's mouths, cut out of the ground so the bore opens (terrain.json holes, even-odd by cell centre).
  const holePolygons = info.holes?.polygons ?? [];
  const photoNear = draped(orthoNear, info.orthophoto.near),
    photoMid = draped(orthoMid, info.orthophoto.mid);
  const woodNear = draped(forestNear, info.forest.near),
    woodMid = draped(forestMid, info.forest.mid);
  // A tile `size` metres square of `texels` samples from world corner [x0, z0] (the stream's `at`).
  const tile = (size, texels, [x0, z0], cut = false) => {
    const spacing = size / texels,
      heights = new Float32Array(texels * texels),
      tint = new Uint8Array(texels * texels * 4);
    const cuts = cut
      ? holePolygons.filter((poly) =>
          poly.some(([px, pz]) => px >= x0 - 20 && px <= x0 + size + 20 && pz >= z0 - 20 && pz <= z0 + size + 20),
        )
      : [];
    const holes = cuts.length ? new TerrainHoles({ origin: [x0, z0], size: [size, size] }, texels) : undefined;
    for (const poly of cuts) holes.polygon(poly);
    const colour = [0, 0, 0, 0],
      forest = new Float32Array(texels * texels);
    for (let j = 0; j < texels; j++)
      for (let i = 0; i < texels; i++) {
        const wx = x0 + i * spacing,
          wz = z0 + j * spacing,
          k = j * texels + i;
        heights[k] = height(wx, wz);
        // The summer orthophoto is the meadow's and the gravel's colour at every distance (tintDetail: the layer
        // photographs keep the close-up detail, the 2 m photo sets only their mean, so its pixels no longer smear).
        if (photoNear(wx, wz, colour)) tint.set([colour[0], colour[1], colour[2], 235], k * 4);
        else if (photoMid(wx, wz, colour)) tint.set([colour[0], colour[1], colour[2], 235], k * 4);
        if (woodNear(wx, wz, colour) || woodMid(wx, wz, colour)) forest[k] = colour[0] / 255;
      }
    const weights = alpineGroundWeights({ width: texels, height: texels, heights, spacing, forest, ...GROUND });
    return { heights, weights, tint, ...(holes ? { holes: holes.rgba() } : {}) };
  };
  // The band's source grid is the finest survey (the 0.5 m corridor); the stream places its tiles on that grid itself.
  const origin = info.grids.near.origin,
    finest = info.grids.corridor ?? info.grids.near;
  const farRing = terrainFar({
    scale: 8,
    tileTexels: 256,
    window: 12,
    load: async (x, z, signal, at) => tile(512 * 8, 256, at),
  });
  // Near tiles of 512 m at 0.5 m, the corridor survey's spacing (the 2 m square upsampled where it is the finest).
  const NEAR_TEXELS = 1024;
  const stream = TerrainStream.attach(engine, {
    tileSize: 512,
    tileTexels: NEAR_TEXELS,
    holes: true,
    window: 4,
    origin,
    heightScale: 1,
    weights: 2,
    tint: true,
    // 0.5 m cells (the stream's default, its tile spacing) on 256-cell rings: the ground within 64 m is every corridor
    // height and within 256 m every 2 m, so piers and cuttings meet the ground the valley was built on.
    resolution: 256,
    far: farRing,
    // The line's formation at the survey's 0.5 m at every distance (KB-CONTACT-FARRING1): the band follows the centreline
    // the RailTrack runs on (track-centreline.json), 8 m either side, past the line model's widest ground contact (its
    // retaining walls, 6.43 m; ballast 3.10, drains 3.16, masts 3.25, platforms 4.14).
    corridor: corridorBand({
      heights: height,
      spacing: finest.spacing,
      origin: finest.origin,
      centreline: centreline.map(([x, , z]) => [x, z]),
      halfWidth: 8,
      regions: [contacts],
    }),
    budget: 4 * 1024 * 1024,
    layers: LAYERS,
    patches: { size: 9, contrast: 0.55, warp: 0.6 },
    rock: { strata: 9, facets: 14, ledges: 0.5, relief: 0.45, slope: [32, 48] },
    roughness: 0.92,
    colors: (device) =>
      layerTextures(device, [
        textures[0],
        textures[1],
        calibrated(textures[2], GROUND_ALBEDO.granite),
        snowCanvas(),
        calibrated(textures[0], GROUND_ALBEDO.needleLitter),
      ]),
    load: async (x, z, signal, at) => {
      // Inside the near survey square the 2 m grid; elsewhere the far ring's coarser ground shows.
      const [x0, z0] = at;
      const inside = (x, z) =>
        x >= near.origin[0] &&
        z >= near.origin[1] &&
        x <= near.origin[0] + near.size[0] &&
        z <= near.origin[1] + near.size[1];
      if (!inside(x0, z0) || !inside(x0 + 510, z0 + 510)) return null;
      return tile(512, NEAR_TEXELS, at, true);
    },
  });
  return { stream, height, near, info };
}

// ------------------------------------------------------------------------------------------------ the film
export async function cloudPrelude(engine) {
  const sky = Sky.attach(engine, {
    sunDirection: sun,
    hours: 14.5,
    timeScale: 0,
    model: 'bruneton',
    turbidity,
    exposure: -0.62,
    // Clear alpine air: about 120 km visual range (extinction 3.912 / 120 km), hazing each range back a step bluer.
    fog: { density: 0.00002, start: 600, falloff: 'exp' },
  });
  // Fair-weather cumulus over the peaks, about 1,600 to 2,800 m above the valley floor, drifting from the west.
  const clouds = VolumetricClouds.attach(engine, {
    sky,
    coverage: 0.45,
    bottom: 3000,
    top: 4300,
    scale: 9000,
    density: 0.03,
    wind: [6, 1.5],
    steps: QUALITY.cloudSteps,
    lightSteps: QUALITY.cloudLight,
    maxDistance: 30000,
    groundAlbedo: 0.45,
    dimLight: false,
    temporal: false,
  });
  return { sky, clouds, shadows: { effects: [volumetricCloudShadows(clouds, { strength: 1 })] } };
}

export async function buildTrain(engine, shop, clustered, shadows, { sky, clouds }) {
  // Loading gives up after 10 minutes: the seven-vehicle train (535 MB, 4K maps) and the valley take minutes on a laptop.
  const signal = AbortSignal.timeout(600000);
  const json = async (path) => {
    const response = await fetch(asset(path), { signal });
    if (!response.ok) throw new Error('Cannot load ' + path);
    return response.json();
  };
  const [trackData, terrainInfo, consist, railSpec] = await Promise.all([
    json('valley/track-centreline.json'),
    json('valley/terrain/terrain.json'),
    // The Train lane's consist (vehicles, centres, bogies); a train copy from before it carries the first two-carriage
    // train, whose layout this is.
    fetch(asset('train/consist.json'), { method: 'HEAD', signal }).then((r) =>
      r.ok ? json('train/consist.json') : TWO_CARRIAGES,
    ),
    json('train/rail-spec.json'),
  ]);
  const VEHICLES = vehicles(consist);
  // Car A's centre: the walk's carriages and car A's own body stand from it (last-train-line.js, one source).
  const centreA = carACentre(consist);
  const role = (name) => {
    const k = VEHICLES.findIndex((v) => v.name === name);
    if (k < 0) throw new Error(`The train consist names no ${name}`);
    return k;
  };
  // Car A, the carriages behind it to car B's saloon (car A's model space carries on through each gangway), car B.
  const A = role('CarA'),
    B = role('CarB');
  const walkCars = VEHICLES.slice(A, B + 1).map((v, i) => ({ k: A + i, name: v.name, z: v.offset - CAR_A_OFFSET }));
  const track = line(trackData);
  for (let i = 0; i < 3; i++) engine.lighting.radiance[i] = sunColor[i];
  engine.lighting.direction.set([...sun, 3.4]);

  // The models first: where they meet the ground (every terrain contact of the valley's own files, a disc round each,
  // @margoengine/gltf/physics terrainContactRegion) is kept at the survey's spacing at every distance with the line.
  const [train, ...valleyModels] = await Promise.all([
    // The full Blender outputs: a 507 MB train with 71 maps up to 4K, so the download budget (and the decoded-images
    // budget, four times it) is raised for them.
    loadGLTF(engine, asset('train/train-lod0.glb'), { decoders: { instancing }, signal, maxDownloadBytes: 2 ** 31 }),
    ...VALLEY_FILES.map((name) =>
      loadGLTF(engine, asset(`valley/gltf/${name}.gltf`), {
        decoders: { instancing },
        signal,
        maxDownloadBytes: 2 ** 31,
      }),
    ),
  ]);
  const valleyByName = Object.fromEntries(VALLEY_FILES.map((name, i) => [name, valleyModels[i]]));
  // Every frame is checked by the engine (film contact coverage): the drawn terrain is the world anchor, and the train
  // and valley models stand on it through their authored collision surfaces.
  await bindSceneContacts(engine, [train, ...valleyModels]);
  const terrain = await buildTerrain(engine, terrainInfo, trackData.centreline, terrainContactRegion(engine), signal);
  const { stream, height } = terrain;
  bindTerrainContacts(engine, stream);

  // ---- valley models: each `_lod0` / `_lod1` pair switches at 60 m (valley-manifest.json), by the package's switch
  const lods = lodSwitch(engine, valleyModels, { distances: [60] });
  const switchLods = (eye) => lods.update(eye);

  // ---- the train: three vehicles on their bogies, riding on their springs
  const named = (model) => new Map(model.nodes.filter((n) => n.name).map((n) => [n.name, n]));
  const trains = [train].map((model) => ({ model, nodes: named(model) }));
  // The moving parts turn and slide from their rest poses in the file (@margoengine/gltf/scene NodeRig).
  const rig = new NodeRig(trains.map((t) => t.model));
  const _nodeRest = (name) => {
    const { position, rotation } = rig.rest(name);
    return { p: position, q: rotation };
  };

  // The film's runs (last-train-line.js): shot 1 over the gorge viaduct, shot 2 past the forest edge, shots 3 and 4
  // into the train and through the tunnel, shots 5 to 7 into the station and away, then the full cut's sequences.
  // RailConsist puts the wheelsets on the rail heads, the bogies on the wheelsets and the bodies riding on the bogies.
  const forestCamera = FOREST_CAMERA;
  const times = timetable(track),
    RUNS = times.runs;
  const _runAt = (t) => times.run(t);
  // The train poses from its rail bake (@margoengine/physics/rail, the one source of its motion), cached by the bake
  // job under the key of these same inputs and this engine's commit; a missing or stale bake fails with its key.
  const { options: railOptions, key: railKey } = await railBake({
    specFile: railSpec,
    consist,
    track,
    commit: __MARGO_ENGINE_COMMIT__,
  });
  const railFile = await fetch(new URL(railKey + '.railbake', RAIL_CACHE), { signal });
  if (!railFile.ok)
    throw new Error(
      `No rail bake ${railKey} in /film-cache/rail/: run the film's rail bake job (last-train-rail-bake.mjs) on this commit first`,
    );
  const trainNow = bakedTrainState(
    await loadRailBake({ ...railOptions, baked: new Uint8Array(await railFile.arrayBuffer()) }, signal),
  );

  const left = [0, 0, 0];
  const placeTrain = (t) => {
    const consist = trainNow.at(t);
    const frames = VEHICLES.map((vehicle, k) => {
      const ride = trainNow.frame(consist.vehicles[k]);
      return { vehicle, ride, x: [-ride.right[0], -ride.right[1], -ride.right[2]] };
    });
    const set = (node, pose) => node?.setPosition(Array.from(pose.position)).setQuaternion(Array.from(pose.quaternion));
    for (const { nodes, model } of trains) {
      if (!model.root.visible) continue;
      VEHICLES.forEach((vehicle, k) => {
        const placed = consist.vehicles[k];
        set(nodes.get(vehicle.name), placed.body);
        ['F', 'R'].forEach((end, i) => {
          // Bogies are children of the body and wheelsets of their bogie in the model: posed in their parent's frame.
          set(nodes.get(`${vehicle.name}_Bogie_${end}`), placed.bogies[i].local);
          placed.wheelsets[i].forEach((w, j) =>
            set(nodes.get(`${vehicle.name}_Bogie_${end}_Wheelset${j + 1}`), w.local),
          );
        });
      });
    }
    left[0] = frames[A].x[0];
    return frames;
  };

  // ---- moving parts: doors, a lowered drop window, curtains on the felt gravity, the sliding cup
  const turnAbout = (name, axis, angle, hinge) => rig.turn(name, axis, angle, hinge ? { hinge } : {});
  const slide = (name, offset) => rig.slide(name, offset);
  const curtainNames = rig
    .names()
    .filter((n) => walkCars.some((c) => n.startsWith(c.name + '_Curtain_')) && /_Curtain_[LR]\d[ab]$/.test(n));
  // A curtain is a uniform drop swinging from its rod: a physical pendulum of equivalent length 2L/3. The drop is the
  // curtain mesh's height in the file (rod to hem), so a re-exported carriage cannot leave a stale number here.
  const curtainBox = curtainNames.length ? nodeBounds(train.asset.doc, curtainNames[0]) : null;
  const curtainLength = curtainBox ? (2 * (curtainBox.max[1] - curtainBox.min[1])) / 3 : 1;
  // Each hangs on a rod along the car, so it turns about the rod only (a fore-aft swing lifts its top edge off the rod).
  const curtains = new HangingStraps({ lengths: curtainLength, count: curtainNames.length, damping: 0.08, hinge: 'z' });
  // The cup on the folding table: it slides once the felt pull along the car beats porcelain on varnish (static
  // friction about 0.15, kinetic 0.12), and stops against the table's raised edge 9 cm on (@margoengine/physics/straps).
  const cup = new LooseObject({ staticFriction: 0.15, kineticFriction: 0.12, stops: [-0.02, 0.09] });
  const swing = (t, ride) => {
    const gravity = Array.from(ride.gravity);
    // From one frame to the next they swing and slide; a seek (back, or on by more than a quarter second) hangs the
    // curtains at rest along the felt gravity of that moment and puts the cup back in its place.
    curtains.seek(t, gravity);
    cup.seek(t, gravity[2]);
    curtainNames.forEach((name, i) => rig.rotate(name, curtains.rotationAt(i)));
    slide('CarA_TeaCup', [0, 0, cup.position]);
  };

  // ---- interior lamps: dark by day, on in the tunnel; one warm light every 2.4 m along each car's ceiling
  const lampMaterials = [];
  for (const model of [train])
    for (const primitive of model.primitives ?? [])
      if (/lamp_(glass|bulb)/.test(primitive.material?.name ?? '')) lampMaterials.push(primitive.material);
  const lampPoints = [];
  for (const { k } of walkCars) for (let z = -6; z <= 6.01; z += 2.4) lampPoints.push([k, [0.45, 2.75, z]]);

  // ---- forest from the survey's masks: Margo's measured conifers (procedural/conifers: whorled limbs, needle-shoot
  // cut-outs solved against Beer-Lambert crown gaps, billboard-cloud imposters far off), two species standing in for
  // the Alps' spruce and silver fir at four ages, each its own clumped stand pattern, so the hillsides show groups,
  // glades and young growth at the edges instead of one stamped cone at an even spacing.
  const gpu = engine.gpu;
  const densityMap = async (info) => {
    const mask = await pixels(asset('valley/terrain/' + info.file), signal);
    const density = new Uint8Array(mask.width * mask.height);
    for (let i = 0; i < density.length; i++) density[i] = mask.data[i * 4];
    const texture = gpu.createTexture({
      size: [mask.width, mask.height],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    gpu.queue.writeTexture({ texture }, density, { bytesPerRow: mask.width }, [mask.width, mask.height]);
    const bounds = [info.origin[0], info.origin[1], info.origin[0] + info.size[0], info.origin[1] + info.size[1]];
    return { texture, bounds, density, width: mask.width, height: mask.height };
  };
  const [nearForest, farForest] = await Promise.all([
    densityMap(terrainInfo.forest.near),
    densityMap(terrainInfo.forest.mid),
  ]);
  const groundOver = (bounds, resolution) =>
    TerrainHeightmap.attach(engine, (x, z) => height(x, z), {
      size: [bounds[2] - bounds[0], bounds[3] - bounds[1]],
      origin: [bounds[0], bounds[1]],
      resolution,
    });
  const forestGround = groundOver(nearForest.bounds, 1024),
    farGround = groundOver(farForest.bounds, 1024);
  // The Central Alps' subalpine forest (@margoengine/biomes/conifer-stands): montane Norway spruce on the valley sides,
  // its narrow high form higher up, silver fir with it on the shady slopes, European larch on the warm ones, Swiss stone
  // pine towards the tree line and mountain pine in the avalanche gullies. The survey's forest mask says where forest
  // stands and how dense (measured, it holds the clearings and the real tree line); the alps-subalpine graph's elevation
  // bands and aspect weights say which species make it up (alpsStandShares; the graph's own thermal gate is left out:
  // the preset world's climate puts the tree line near 1,550 m on this terrain, KB-BIOMES-ALPSTREELINE1). Each stand is
  // split by openness, so the edge and clearing trees keep their crowns down the stem (KB-LOOK-FLAGPOLE1), and the trees
  // a lens passes get their twigs and needles below (forest.heroes, KB-LOOK-HEROTREE1).
  const [{ BiomeWorld }, { alpsWorld }, { alpsSubalpineGraph }, { alpsStandShares, plantConiferStands }] =
    await Promise.all([
      import('@margoengine/biomes'),
      import('@margoengine/biomes/presets'),
      import('@margoengine/biomes/treeline'),
      import('@margoengine/biomes/conifer-stands'),
    ]);
  const forestWorld = await BiomeWorld.create({
    height: { field: (x, z) => height(x, z) },
    origin: nearForest.bounds.slice(0, 2),
    size: [4096, 4096],
    climate: alpsWorld.climate,
    biomes: alpsWorld.biomes,
    tileSize: 512,
    resolution: 4,
    regionResolution: 64,
    backend: 'cpu',
    workers: false,
    signal,
  });
  const shares = await alpsStandShares(forestWorld, alpsSubalpineGraph({ seed: 46 }), nearForest, { signal });
  forestWorld[Symbol.dispose]?.();
  // The season: 1 March, so the larches stand bare (procedural/conifers coniferSeasonLeaf).
  const SEASON = 'winter';
  const cover = (f) => ({ data: f.density, width: f.width, height: f.height, bounds: f.bounds });
  // Ages inside each species: mature groups, old trees scattered, poles and saplings in the gaps and along the edges.
  const age = (age, share, clumps, scale) => ({ age, share, clumps, scale });
  console.info('load: forest planting');
  const forest = await plantConiferStands(engine, {
    cover: cover(nearForest),
    height,
    heightmap: () => forestGround.texture,
    shares,
    season: SEASON,
    candidates: QUALITY.trees,
    lod: QUALITY.treeRings,
    stands: [
      {
        species: 'norway-spruce',
        ages: [
          age('mature', 0.55, { size: 38, cover: 0.72 }, [0.85, 1.2]),
          age('old', 0.15, { size: 70, cover: 0.45 }, [0.9, 1.15]),
          age('pole', 0.3, { size: 22, cover: 0.55 }, [0.8, 1.25]),
        ],
      },
      {
        species: 'silver-fir',
        ages: [
          age('mature', 0.7, { size: 30, cover: 0.5 }, [0.85, 1.2]),
          age('pole', 0.3, { size: 18, cover: 0.45 }, [0.7, 1.3]),
        ],
      },
      { species: 'norway-spruce-high', ages: [age('mature', 1, { size: 30, cover: 0.6 }, [0.85, 1.2])] },
      {
        species: 'european-larch',
        ages: [
          age('mature', 0.7, { size: 40, cover: 0.55 }, [0.85, 1.2]),
          age('sapling', 0.3, { size: 14, cover: 0.4 }, [0.6, 1.4]),
        ],
      },
      { species: 'swiss-stone-pine', ages: [age('mature', 1, { size: 26, cover: 0.5 }, [0.8, 1.2])] },
      { species: 'mountain-pine', ages: [age('mature', 1, { size: 12, cover: 0.6 }, [0.7, 1.3])] },
    ],
    scatter: {
      // No tree where a camera stands: shot 1's hillside and the forest-edge camera's footing.
      clearings: [
        { center: [-1302, 2116], radius: 14, falloff: 10 },
        { center: [forestCamera[0], forestCamera[2]], radius: 4, falloff: 6 },
      ],
      ...(SIGHT_CORRIDORS.length ? { paths: SIGHT_CORRIDORS } : {}),
      wind: [0.6, 0.2, 0.2, 6.5],
      variation: { hue: 0.04, value: 0.25 },
    },
  });
  // Past the 4 km survey square the forests of the 8 m mask, as the imposters a far ring draws, out to 9 km: montane
  // spruce, the forest that holds those slopes.
  const farStands = await plantConiferStands(engine, {
    cover: cover(farForest),
    height,
    heightmap: () => farGround.texture,
    shares: { 'norway-spruce': new Float64Array(farForest.density.length).fill(255) },
    season: SEASON,
    candidates: 1000000,
    lod: [1, 2, 9000],
    open: [0],
    seed: { mesh: 977, scatter: 9001 },
    stands: [{ species: 'norway-spruce', ages: [age('mature', 1, { size: 60, cover: 0.7 }, [0.8, 1.3])] }],
    scatter: { exclusions: [nearForest.bounds], lodFade: 0, sink: 0, variation: { hue: 0.04, value: 0.25 } },
  });
  console.info(`load: forest planted (${forest.stands.length} near and ${farStands.stands.length} far stands)`);
  // What the camera check reads: every stand's stems with its tree's shape (read after forest.heroes).
  const scatters = [];
  const listStands = () =>
    scatters.splice(
      0,
      scatters.length,
      ...[...forest.stands, ...farStands.stands].map(({ stems, shape }) => ({ scatter: stems, shape })),
    );
  listStands();

  // ---- near ground: grass and stones where the camera stands (the forest edge, the station walk)
  // Every place a camera looks at the ground from near: shot 1's hillside foreground, the forest edge, the station,
  // its forecourt and the village path, and the platform end over the valley.
  const grassSpots = [
    { center: [-1290, 0, 2095], area: [120, 120] },
    { center: [forestCamera[0], 0, forestCamera[2]], area: [90, 90] },
    { center: [-30, 0, -30], area: [180, 180] },
  ];
  const nearGround = grassSpots.map(({ center, area }) =>
    TerrainHeightmap.attach(engine, (x, z) => height(x, z), {
      size: area,
      origin: [center[0] - area[0] / 2, center[2] - area[1] / 2],
      resolution: 512,
    }),
  );
  grassSpots.forEach(({ center, area }, i) => {
    // Late-winter turf: last year's cured grass, flattened by the snow, green only at the base. Each scatter stands
    // in the drawn ground, checked every frame (@margoengine/scatter/contact-check).
    bindScatterContacts(
      engine,
      GrassScatter.attach(engine, {
        center,
        area,
        // About 25 tussocks a square metre, last year's straw flattened by the snow.
        count: Math.min(1500000, Math.round(area[0] * area[1] * 25)),
        seed: 61 + i,
        heightmap: () => nearGround[i].texture,
        lod: [12, 30, 70],
        lodFade: 2,
        edgeShrink: 8,
        sink: 0.03,
        scale: [0.5, 1.0],
        wind: [0.6, 0.2, 0.4, 7],
        maxSlope: 35,
        material: new PbrMaterial({ color: '#8f7d55', roughness: 0.7, doubleSided: true }),
        blades: { rootShade: 0.5, translucency: 0.45, widen: 0.6 },
        variation: { hue: 0.03, value: 0.25 },
        grass: {
          height: 0.22,
          width: 0.01,
          radius: 0.1,
          blades: 12,
          dry: 0.75,
          lean: 0.75,
          heightVariance: 0.5,
          segments: [5, 3, 1],
          tipBrown: 0.3,
          yellow: 0.25,
        },
      }),
    );
    bindScatterContacts(
      engine,
      Scatter.attach(
        engine,
        buildBoulder(
          { kind: 'boulder', position: [0, 0, 0], radius: 0.16, cliff: 0 },
          { seed: 77 + i, cell: 0.05, embed: 0.3 },
        ).geometry,
        {
          center,
          area,
          count: Math.round(area[0] * area[1] * 0.4),
          seed: 905 + i,
          heightmap: () => nearGround[i].texture,
          lod: [12, 30, 60],
          lodFade: 2,
          scale: [0.2, 1.1],
          alignToGround: 0.85,
          sink: 0.02,
          maxSlope: 40,
          clumps: { size: 2.5, cover: 0.4 },
          material: new PbrMaterial({ color: [0.33, 0.32, 0.3], roughness: 0.88 }),
          variation: { hue: 0.03, value: 0.3 },
        },
      ),
    );
  });

  // ---- the station frame (build_valley.py s2w): u along the track at chainage 3450, v to its left
  const stationAt = track.at(track.distanceAt(3450));
  const stationLeft = [stationAt.forward[2], 0, -stationAt.forward[0]];
  const s2w = (u, v, h) => {
    const p = addv(
      stationAt.position,
      addv(scale(norm([stationAt.forward[0], 0, stationAt.forward[2]]), u), scale(norm(stationLeft), v)),
    );
    p[1] = h === undefined ? height(p[0], p[2]) : stationAt.position[1] + h;
    return p;
  };

  // ---- cameras
  // The passenger's eye from measured anthropometry (@margoengine/cinematic postureEye): a 1.72 m adult standing, 0.936
  // of stature (Drillis and Contini); seated on the carriages' benches, whose cushions are 0.38 m over the floor
  // (train-lod0.glb benchC and benchS), the seat plus 0.458 of stature (ANSUR II sitting eye height).
  const STATURE = 1.72,
    BENCH = 0.38;
  const EYE = postureEye({ stature: STATURE }); // standing eye above the floor, 1.61
  const CORRIDOR = 0.9; // the corridor's middle, car A's x
  const SEATED = postureEye({ posture: 'seated', stature: STATURE, seat: BENCH }); // seated eye above the floor, 1.17
  // A first-person lens: about a 32 mm on full frame (40 degrees high); the wider 55 degrees made the compartments look
  // small and the eye look down on them from high. A walk keeps a little more (45) for the corridor's sides.
  const SEEN = 40,
    WALKING = 45;
  const FLOOR = 1.05;
  const carPoint = (frames, local) => {
    // Car A's model space, carried on into each carriage behind it to car B: the point is in the nearest one's.
    let car = walkCars[0];
    for (const c of walkCars) if (Math.abs(local[2] - c.z) < Math.abs(local[2] - car.z)) car = c;
    return Array.from(frames[car.k].ride.toWorld([local[0], local[1], local[2] - car.z]));
  };
  // Shot 3: alongside car A, closing on the open drop window of compartment 4 and through it (car A's model space).
  const SHOT3 = [
    [28, [-9.5, 2.9, -11], [-1.3, 2.1, -2.5]],
    [33.5, [-4.2, 2.5, -1.4], [-1.285, 2.4, 0.475]],
    [36.6, [-1.55, 2.42, 0.475], [0.2, 2.35, 0.6]],
    [38, [-0.62, FLOOR + SEATED, 0.62], [0.4, FLOOR + 1.0, 2.2]],
  ];
  // Shot 4: the walk, in car A's model space (car B past z -8.6): compartment 4, its door, the corridor (x 0.9), the
  // vestibule, the gangway, car B's saloon to a window seat on the left.
  // The walker's body: the carriages' walls, partitions, seat backs and fittings cut at body height (the doors, which
  // open before the walker reaches them, the curtains and the loose things left out), so the first-person camera
  // never passes through the carriage.
  const MOVING = /Door|Curtain|Cup|Newspaper|Glove|Suitcase|Rucksack|DropWindow|Bogie|Wheelset|Pantograph/;
  // Plan walls of a model's meshes (instanced copies expanded), cut at body height over `floor`; `move` maps each
  // model-space point first.
  // A model's triangles, every instanced copy expanded (@margoengine/gltf expandInstances), each point through `move`.
  const trianglesOf = (model, filter, move = (q) => q) =>
    modelLightmapMeshes(model, filter).map(({ mesh, instances }) => {
      const { positions, indices } = expandInstances(mesh.positions, mesh.indices, instances);
      for (let v = 0; v < positions.length; v += 3)
        positions.set(move([positions[v], positions[v + 1], positions[v + 2]]), v);
      return { positions, indices };
    });
  const wallsOf = (model, filter, floor, move) => {
    const out = [];
    for (const { positions, indices } of trianglesOf(model, filter, move))
      for (const v of wallsFromTriangles(positions, indices, { floor })) out.push(v);
    return out;
  };
  // The walk's carriages in car A's model space (the model stands them in a straight line, as the consist).
  const carWalls = wallsOf(
    train,
    (n) => walkCars.some((c) => n.startsWith(c.name + '_')) && !MOVING.test(n),
    FLOOR,
    ([x, y, z]) => [x, y, z - centreA],
  );
  // Every walk must reach its end: a path planned into a wall, or through a gap narrower than the body, fails here.
  const reaches = (walk, end, what) => {
    const s = walk.at(walk.duration + 5),
      x = s.position[0] - s.bob[0],
      z = s.position[2] - s.bob[2];
    if (Math.hypot(x - end[0], z - end[1]) > 0.05)
      throw new RangeError(`The ${what} walk stops at ${x.toFixed(2)}, ${z.toFixed(2)}, short of ${end}`);
  };
  // A walker 1.72 m tall (eye 1.61 m over the floor) with 0.22 m of body round the eye, down the middle of the
  // corridor and the saloon's aisle.
  const WALKER = { stature: 1.72, radius: 0.22, walls: carWalls };
  const WALK_STARTS = [48, 63];
  // Walk 2: from the gangway behind car A through each compartment carriage between (its vestibule, its corridor at
  // x 0.9, its rear gangway), then down car B's aisle to a seat at the window end of a bench.
  const BZ = walkCars.at(-1).z;
  const walkTwo = [[0.0, -9.2]];
  for (const { z } of walkCars.slice(1, -1))
    walkTwo.push([0.0, z + 7.86], [CORRIDOR, z + 6.96], [CORRIDOR, z - 6.8], [0.3, z - 8.0], [0.0, z - 9.2]);
  walkTwo.push([0.0, BZ + 2.76], [0.0, BZ - 2.74], [0.4, BZ - 3.84]);
  const walks = [
    new GaitCamera({
      path: [
        [-0.62, 0.62],
        [0.2, 0.5],
        [CORRIDOR, 0.45],
        [CORRIDOR, -6.8],
        [0.3, -8.0],
        [0.0, -9.2],
      ],
      ground: () => FLOOR,
      speed: 1.05,
      seed: 3,
      ...WALKER,
    }),
    // Through the next compartment carriage's vestibule and corridor (x 0.9), its rear gangway, into car B.
    new GaitCamera({ path: walkTwo, ground: () => FLOOR, speed: 1.15, seed: 5, ...WALKER }),
  ];
  reaches(walks[0], [0.0, -9.2], 'corridor');
  // When the walker's body comes within `before` metres of a door across its way at car A's z (walking -z).
  // Each walk's body z every 0.05 s, read once in order (a walk replays from its start when read backwards).
  const bodyZ = walks.map((walk) => {
    const zs = [];
    for (let u = 0, end = walk.duration; u <= end; u += 0.05) {
      const s = walk.at(u);
      zs.push(s.position[2] - s.bob[2]);
    }
    return zs;
  });
  const reachesZ = (walk, start, z, before) => {
    const zs = bodyZ[walks.indexOf(walk)],
      i = zs.findIndex((bz) => bz <= z + before);
    return start + (i < 0 ? walk.duration : i * 0.05);
  };
  // Each door on the walks: fully open half a second before the body is 1.2 m from it, shut 3 s after it is through.
  const doorOpen = (k, z) => {
    const open = reachesZ(walks[k], WALK_STARTS[k], z, 1.2),
      through = reachesZ(walks[k], WALK_STARTS[k], z, -0.6);
    return (time) => ramp(time, open - 2, open - 0.5) * (1 - ramp(time, through + 3, through + 4.5));
  };
  reaches(walks[1], walkTwo.at(-1), 'saloon');
  // Car A's rear vestibule and end doors (walk 1), car B's front end, vestibule and saloon doors (walk 2; car B's own
  // z plus its pitch behind car A, 17.76 m).
  // Every door on the walks, in car A's model space (a carriage's own z less its distance behind car A).
  const doors = [
    ['CarA_VestibuleDoor_R', 0, -7.36, 1.4, [0.55, FLOOR, -7.3]],
    ['CarA_EndDoor_R', 0, -8.4, 1.4, [0.3, FLOOR, -8.43]],
    ...walkCars.slice(1, -1).flatMap(({ name, z }) => [
      [`${name}_EndDoor_F`, 1, z + 8.4, -1.4, [0.3, FLOOR, 8.43]],
      [`${name}_VestibuleDoor_F`, 1, z + 7.36, -1.4, [0.55, FLOOR, 7.3]],
      [`${name}_VestibuleDoor_R`, 1, z - 7.36, 1.4, [0.55, FLOOR, -7.3]],
      [`${name}_EndDoor_R`, 1, z - 8.4, 1.4, [0.3, FLOOR, -8.43]],
    ]),
    ['CarB_EndDoor_F', 1, BZ + 8.4, -1.4, [0.3, FLOOR, 8.43]],
    ['CarB_VestibuleDoor_F', 1, BZ + 7.36, -1.4, [0.54, FLOOR, 7.36]],
    ['CarB_SaloonDoor', 1, BZ + 0.06, -1.4, [0.54, FLOOR, 0.06]],
  ].map(([name, k, z, angle, hinge]) => ({ name, open: doorOpen(k, z), angle, hinge }));

  // In car B's saloon, on the aisle end of a bench, the window and the valley below it the subject.
  const seatB = [0.05, FLOOR + SEATED, BZ - 3.84];
  const firstPerson = (t, frames) => {
    if (t < 46) {
      // Seated by the open window of compartment 4, looking out and forward.
      const look = ramp(t, 38, 45);
      return {
        position: carPoint(frames, [-0.62, FLOOR + SEATED, 0.62]),
        target: carPoint(frames, lerp3([0.4, FLOOR + 1.0, 2.2], [-3, FLOOR + 0.9, 3.5], look)),
        fov: SEEN,
      };
    }
    if (t < 48) {
      // Standing up.
      const up = ease((t - 46) / 2);
      return {
        position: carPoint(frames, [-0.62 + 0.3 * up, FLOOR + mix(SEATED, EYE, up), 0.62]),
        target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]),
        fov: SEEN,
      };
    }
    const k = t < WALK_STARTS[1] ? 0 : 1,
      walk = walks[k],
      local = t - WALK_STARTS[k];
    if (k === 1 && local > walk.duration + 0.2) {
      // Sitting down in car B's saloon and turning to the window.
      const down = ease((local - walk.duration - 0.2) / 2.2),
        out = ease((local - walk.duration - 1.5) / 4);
      const from = Array.from(walk.at(walk.duration).position);
      return {
        position: carPoint(frames, lerp3(from, seatB, down)),
        target: carPoint(frames, lerp3([0.55, FLOOR + 1.4, BZ - 6.24], [8, FLOOR - 0.6, BZ - 5.24], out)),
        fov: SEEN,
      };
    }
    const sample = walk.at(Math.max(0, local));
    return {
      position: carPoint(frames, Array.from(sample.position)),
      target: carPoint(frames, Array.from(sample.target)),
      fov: WALKING,
    };
  };
  // Shot 5: in compartment 4 again, by the window, the cup on the table as the train brakes into the station.
  // Shot 6: up, out of the compartment, along the corridor to the front vestibule, down the steps onto the platform,
  // then the station, the fountain, the village path; the train leaves behind.
  const platformY = track.at(track.distanceAt(STOP - 22)).position[1] + 0.35;
  let stationWalk = null;
  const prepareStation = (frames) => {
    if (stationWalk) return;
    const a = frames[A].ride;
    const toWorld = (p) => Array.from(a.toWorld(p));
    const inCar = [
      [-0.62, 0.62],
      [0.2, 0.5],
      [CORRIDOR, 0.45],
      [CORRIDOR, 7.2],
      [1.05, 7.9],
      [1.9, 7.9],
    ].map(([x, z]) => {
      const w = toWorld([x, FLOOR, z]);
      return [w[0], w[2]];
    });
    const outside = [
      [-2.6, 2.8],
      [-7.5, 3.2],
      [-11.5, 3.6],
      [-15.5, 6.5],
      [-17.2, 10.5],
      [-17.6, 13.2],
      [-23, 19.5],
      [-31, 23.5],
      [-37, 24.5],
    ].map(([u, v]) => {
      const w = s2w(u, v, 0.3);
      return [w[0], w[2]];
    });
    const floorY = toWorld([0, FLOOR, 0])[1];
    // The walker's ground: car A's own floor and entrance steps where it stands, the station's platform, then the
    // measured ground (@margoengine/cinematic walkableGround over the models' triangles).
    const ground = walkableGround(
      [
        ...trianglesOf(
          train,
          (n) => n.startsWith('CarA_') && !MOVING.test(n),
          ([x, y, z]) => toWorld([x, y, z - centreA]),
        ),
        ...trianglesOf(valleyByName.station, () => true),
      ],
      { start: floorY, fallback: (x, z) => height(x, z) },
    );
    // On the platform the body meets car A where it stands (car B lies behind the walk) and the station.
    const world = [];
    for (let k = 0; k < carWalls.length; k += 4) {
      if (carWalls[k + 1] < -8.6 && carWalls[k + 3] < -8.6) continue;
      const w0 = toWorld([carWalls[k], FLOOR, carWalls[k + 1]]),
        w1 = toWorld([carWalls[k + 2], FLOOR, carWalls[k + 3]]);
      world.push(w0[0], w0[2], w1[0], w1[2]);
    }
    for (const v of wallsOf(valleyByName.station, () => true, platformY)) world.push(v);
    stationWalk = new GaitCamera({
      path: [...inCar, ...outside],
      ground,
      speed: 1.15,
      seed: 11,
      stature: 1.72,
      radius: 0.22,
      walls: world,
    });
    reaches(stationWalk, outside.at(-1), 'platform');
  };
  const SHOT6_START = 119;
  const station = (t, frames) => {
    prepareStation(frames);
    if (t < SHOT6_START) {
      const up = ease((t - 116) / 2.5);
      const seat = carPoint(frames, [-0.62 + 0.3 * up, FLOOR + mix(SEATED, EYE, up), 0.62]);
      return { position: seat, target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]), fov: SEEN };
    }
    const sample = stationWalk.at(t - SHOT6_START);
    const position = Array.from(sample.position);
    // Near the end: turn to watch the train standing, then leaving.
    const turn = ease((t - 148) / 3);
    // The rear carriage: in clear view past the station building's end as the train pulls out.
    const train = frames[B].ride.origin;
    const target = lerp3(Array.from(sample.target), [train[0], train[1] + 2.4, train[2]], turn);
    return { position, target, fov: WALKING };
  };
  const SHOT1 = { position: [-1306.68, 1309.88, 2118.65], target: [-1146.07, 1304.39, 1889.28] };
  const shot = (t, frames) => {
    if (t < 16) {
      // 1: wide over the gorge, the train crossing the viaduct, peaks behind; a steady push in (3.2 m/s, 51 m over the
      // shot) and a follow, so the picture changes from its first seconds (Scott: no static-feeling hold).
      const loco = frames[0].ride.origin;
      return {
        position: addv(SHOT1.position, addv(scale(norm(sub(SHOT1.target, SHOT1.position)), 3.2 * t), [0, 0.4 * t, 0])),
        target: lerp3(SHOT1.target, Array.from(loco), 0.55),
        fov: 36,
      };
    }
    if (t < 28) {
      // 2: low at the forest edge, the train coming on and passing, wheels and bogies close.
      const pass = ease((t - 20.2) / 3.5);
      const down = [-1087.55, 1311.87, 2136.89];
      const bogies = frames[Math.min(2, Math.floor(clamp((t - 21) / 6) * 3))].ride.origin;
      // The valley lane's forest-edge camera: 0.5 m over the ground, 2.7 m off the track.
      return { position: forestCamera, target: lerp3(down, [bogies[0], bogies[1] + 0.7, bogies[2]], pass), fov: 40 };
    }
    if (t < 38) {
      const [, position, target] = [
        0,
        spline(
          SHOT3.map(([k, p]) => [k, p]),
          t,
        ),
        spline(
          SHOT3.map(([k, , q]) => [k, q]),
          t,
        ),
      ];
      return {
        position: carPoint(frames, position),
        target: carPoint(frames, target),
        fov: mix(42, 50, ramp(t, 34, 38)),
      };
    }
    if (t < 100) return firstPerson(t, frames);
    if (t < 116) {
      // 5: seated in compartment 4, the cup and the window, braking into the station.
      // Seated across the compartment: the cup on the folding table, the window behind it, the platform sliding in;
      // the eye level, looking a little down. At the stop the gaze turns to the corridor and the door.
      const target = lerp3([-1.3, FLOOR + 0.95, 0.62], [1.4, FLOOR + 1.2, 1.0], ramp(t, 112.5, 115));
      return { position: carPoint(frames, [0.05, FLOOR + SEATED, 0.15]), target: carPoint(frames, target), fov: SEEN };
    }
    if (t < 170) return station(t, frames);
    // 7: the valley from above the village, the train climbing away.
    const loco = frames[0].ride.origin;
    const from = s2w(-70, 60, 24),
      towards = s2w(160, -40, 6);
    return { position: from, target: lerp3(towards, Array.from(loco), 0.35), fov: 38 };
  };

  // ---- the History cut's named cameras (shots.md ids): each a moving shot at story time `t`, `u` seconds into its span
  // of the cut; `reach` is the sun shadows' distance it needs.
  const above = (p, clear) => [p[0], Math.max(p[1], height(p[0], p[2]) + clear), p[2]];
  // +1 when the ground falls away on a vehicle's +x side (its model space), else -1: the valley side.
  const valleySide = (ride) => {
    const a = ride.toWorld([30, 0, 0]),
      b = ride.toWorld([-30, 0, 0]);
    return height(a[0], a[2]) < height(b[0], b[2]) ? 1 : -1;
  };
  // Mid-viaduct: where the locomotive is at story 8 s, the track's level direction and the gorge's lower side.
  const VIADUCT = (() => {
    const at = track.at(times.distance(8));
    const p = Array.from(at.position),
      along = norm([at.forward[0], 0, at.forward[2]]),
      side = [-along[2], 0, along[0]];
    const low = (k) => height(p[0] + side[0] * 150 * k, p[2] + side[2] * 150 * k);
    return { p, along, side: low(1) < low(-1) ? side : scale(side, -1) };
  })();
  const onViaduct = (out, ahead, rise) =>
    addv(VIADUCT.p, addv(scale(VIADUCT.side, out), addv(scale(VIADUCT.along, ahead), [0, rise, 0])));
  // A point `out` metres off the line at chainage `c`, on its lower (valley) side, on the ground.
  const trackSide = (c, out) => {
    const at = track.at(track.distanceAt(c)),
      p = Array.from(at.position),
      side = norm([-at.forward[2], 0, at.forward[0]]);
    const a = addv(p, scale(side, out)),
      b = addv(p, scale(side, -out)),
      q = height(a[0], a[2]) < height(b[0], b[2]) ? a : b;
    return [q[0], height(q[0], q[2]), q[2]];
  };
  // A valley node's centre (its bounds, every LOD), and a camera walking up to it from the station's side.
  const centres = new Map();
  const centreOf = (pattern) => {
    if (!centres.has(pattern)) {
      const node = valleyModels.flatMap((m) => m.nodes).find((n) => pattern.test(n.name ?? ''));
      if (!node) throw new Error(`The valley has no node ${pattern}`);
      const b = getSceneBounds(engine, [node], { visibleOnly: false });
      centres.set(pattern, lerp3(b.min ?? [b[0], b[1], b[2]], b.max ?? [b[3], b[4], b[5]], 0.5));
    }
    return centres.get(pattern);
  };
  const approach = (pattern, distance, u, lift) => {
    const c = centreOf(pattern),
      from = norm(sub(s2w(0, 0), c)),
      d = Math.max(distance * 0.6, distance - 0.6 * u);
    const p = addv(c, scale([from[0], 0, from[2]], d));
    // Aimed `lift` over the ground at the building, not at its bounds' centre, which a foundation can sink underground.
    return {
      position: [p[0], height(p[0], p[2]) + 1.6, p[2]],
      target: [c[0], Math.max(c[1] + lift - 2, height(c[0], c[2]) + lift), c[2]],
      fov: 45,
      reach: 200,
    };
  };
  // ---- the full cut's added cameras (last-train-full.js; documentary grammar: wide, medium, detail, with the lens, height
  // and side varied between neighbours). A point on the ground beside the line at chainage `c`, `out` metres from it on
  // its valley (lower) side, or on its uphill side for a negative `out`, `clear` metres above the ground.
  const lineSide = (c, out, clear) => {
    const at = track.at(track.distanceAt(c)),
      p = Array.from(at.position),
      n = norm([-at.forward[2], 0, at.forward[0]]);
    const a = addv(p, scale(n, Math.abs(out))),
      b = addv(p, scale(n, -Math.abs(out))),
      lowIsA = height(a[0], a[2]) < height(b[0], b[2]);
    const q = out >= 0 === lowIsA ? a : b;
    return [q[0], height(q[0], q[2]) + clear, q[2]];
  };
  // A camera standing still beside the line `ahead` metres past where the train's front stands as the shot begins (the
  // train comes on and passes it), turning to follow `aim`: a point of car `car`'s model space.
  const passBy = (t, frames, u, { ahead, out, clear, fov, car = 0, aim = [0, 2, 0], reach = 300 }) => ({
    position: lineSide(times.front(t - u) + ahead, out, clear),
    target: Array.from(frames[car].ride.toWorld(aim)),
    fov,
    reach,
  });
  // The viaducts the train crosses after the first: the gorge's centre, its track direction and its lower side.
  const gorgeOf = (c0, c1) => {
    const at = track.at(track.distanceAt((c0 + c1) / 2)),
      p = Array.from(at.position);
    const along = norm([at.forward[0], 0, at.forward[2]]),
      side = [-along[2], 0, along[0]];
    const low = (k) => height(p[0] + side[0] * 120 * k, p[2] + side[2] * 120 * k);
    return { p, along, side: low(1) < low(-1) ? side : scale(side, -1) };
  };
  const GORGE2 = gorgeOf(2415, 2730),
    GORGE3 = gorgeOf(2806, 3018);
  const onGorge = (g, out, ahead, rise) =>
    addv(g.p, addv(scale(g.side, out), addv(scale(g.along, ahead), [0, rise, 0])));
  // A TrackCamera for a camera of the cut, made once: on the valley (lower) side of the line where the train stands at
  // story time `t0` (`make(side)` gives its options, side +1 right of travel or -1 left), kept `clearance` over the ground.
  const rigs = new Map();
  const trackRig = (name, t0, make) => {
    if (!rigs.has(name)) {
      const d = trainNow.at(t0).vehicles[0].distance,
        f = track.at(d),
        p = f.position,
        n = norm([-f.forward[2], 0, f.forward[0]]);
      const side = height(p[0] + 30 * n[0], p[2] + 30 * n[2]) < height(p[0] - 30 * n[0], p[2] - 30 * n[2]) ? 1 : -1;
      rigs.set(name, new TrackCamera({ track, ground: height, ...make(side) }));
    }
    return rigs.get(name);
  };
  const rigView = (rig, fov, reach) => ({
    position: Array.from(rig.position),
    target: Array.from(rig.target),
    fov,
    reach,
  });
  const CAMERAS = {
    // Wide over the gorge (shot 1's push in).
    // In the cold open's crossing (story 200 to 253 s) the same push in, spread over the whole crossing.
    A1: (t, frames) => shot(Math.min(t >= 200 ? ((t - 200) * 16) / 53 : t, 15.99), frames),
    // Close along the arches: beside the viaduct below the deck, sliding by the span's own seconds.
    A2: (t, frames, u) => ({
      position: above(onViaduct(45, -40 + 3 * u, -4), 3),
      target: onViaduct(0, -22 + 3 * u, -12),
      fov: 45,
      reach: 300,
    }),
    A2b: (t, frames, u) => ({
      position: above(onViaduct(-30, 40 - 3 * u, -8), 3),
      target: onViaduct(0, 22 - 3 * u, -12),
      fov: 45,
      reach: 300,
    }),
    // Low at the forest edge (shot 2); chapter one's run (story 300 s on) opens on shot 2's 20th second, the train passing.
    A3: (t, frames) => shot(clamp(t >= 300 ? t - 280 : t, 16, 27.99), frames),
    // Broadside of car A from the valley side, tracking with it and drifting along the train.
    A4: (t, frames, u) => {
      const ride = frames[A].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 32, 3.5, -2 + 0.8 * u])), 2),
        target: Array.from(ride.toWorld([0, 2.2, 0])),
        fov: 38,
        reach: 300,
      };
    },
    A4w: (t, frames, u) => {
      const ride = frames[A].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 80, 18 - u, -10])), 5),
        target: Array.from(ride.toWorld([0, 2, 0])),
        fov: 32,
        reach: 600,
      };
    },
    // The locomotive's side close, its name plate, sliding back along it.
    A5: (t, frames, u) => {
      const ride = frames[0].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 3.4, 2.6, 2.4 - 0.35 * u])), 0.8),
        target: Array.from(ride.toWorld([s * 1.4, 2.2, 0.4 - 0.35 * u])),
        fov: 34,
        reach: 60,
      };
    },
    // Car A's front bogie and wheel on the rail, low beside the track, tracking.
    A6: (t, frames, u) => {
      const ride = frames[A].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 1.9, 0.6, 8.6 - 0.12 * u])), 0.25),
        target: Array.from(ride.toWorld([s * 0.75, 0.38, 6.9])),
        fov: 40,
        reach: 40,
      };
    },
    // A slow push down car B's front saloon (stopping short of its closed saloon door).
    A10: (t, frames, u) => ({
      position: carPoint(frames, [0, FLOOR + EYE, BZ + 6.56 - 0.4 * u]),
      target: carPoint(frames, [0.1, FLOOR + 1.45, BZ - 8.24]),
      fov: SEEN,
      reach: 25,
    }),
    // Car B's rear saloon, a window seat on the valley side, looking out and ahead.
    A14: (t, frames, u) => {
      const s = valleySide(frames[B].ride);
      return {
        position: carPoint(frames, [s * 0.9, FLOOR + SEATED, BZ - 3.84]),
        target: carPoint(frames, [s * 6, FLOOR - 0.8, BZ + 1.16 + 0.15 * u]),
        fov: WALKING,
        reach: 25,
      };
    },
    // The valley from above the village, the train climbing away (shot 7).
    A22: (t, frames) => shot(Math.max(t, 170), frames),
    // Drone: rises out of the gorge as the whole train crosses the viaduct, on to the far hillside.
    B1: (t, frames) => {
      const k = clamp(t >= 200 ? (t - 200) / 53 : t / 16),
        loco = Array.from(frames[0].ride.origin);
      return {
        position: above(onViaduct(170 - 40 * k, -90 + 60 * k, -35 + 110 * k), 10),
        target: lerp3(addv(VIADUCT.p, [0, 5, 0]), loco, 0.6),
        fov: 42,
        reach: 800,
      };
    },
    // Low under an arch, looking up the pier to the deck, a slow tilt.
    B2: (t, frames, u) => {
      const q = onViaduct(16, 6, 0),
        base = [VIADUCT.p[0], height(VIADUCT.p[0], VIADUCT.p[2]) + 8, VIADUCT.p[2]];
      return {
        position: [q[0], height(q[0], q[2]) + 1.6, q[2]],
        target: lerp3(base, addv(VIADUCT.p, [0, 2, 0]), ease(u / 6)),
        fov: 55,
        reach: 300,
      };
    },
    // At compartment 4's lowered window, looking out and down over the parapet to the river 70 m below: the opening
    // frame, so it reads at once (the sky-lit gorge fills it; the sill stays just under the frame's bottom edge).
    // Out of the lowered drop window on the car's left (+x), the side with no catenary masts (they stand 2.9 m off the
    // track on its right, one every 15 m over the viaduct) and the inside of the viaduct's left-hand curve: the head
    // out of the window, looking forward along the train as it curves onto the arches and down past the parapet to the
    // gorge floor, the far valley wall behind (the window-seat shot of a train high over a gorge).
    B3: (t, frames, u) => {
      // Leaning 0.4 m out, so the car's own side keeps to the frame's right edge; aimed at the locomotive ahead and a
      // little down, so the parapet leads in from the lower left, the gorge floor fills the middle and the far valley
      // wall stands at the top.
      const position = carPoint(frames, [1.72, FLOOR + 1.35, 1.2]);
      const ahead = Array.from(frames[0].ride.origin);
      return {
        position,
        target: lerp3(addv(ahead, [0, -5 - 0.2 * u, 0]), carPoint(frames, [16, FLOOR - 9, 45]), 0.4),
        fov: 52,
        reach: 300,
      };
    },
    // High over the valley, the whole line, the train small.
    B10: (t, frames, u) => {
      const ride = frames[0].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 260, 380, -350 + 4 * u])), 60),
        target: Array.from(ride.toWorld([0, 0, 60])),
        fov: 40,
        reach: 1500,
      };
    },
    // ---- the full cut's cameras (last-train-full.js CAMERA_WINDOWS): each moves by `u`, so any story moment of its
    // window serves; not yet seen on a render (the dev PC), so each needs its first look before the cut is judged.
    // The viaduct wide from down the gorge, a slow push and drift along the deck.
    A1b: (t, frames, u) => ({
      position: above(onViaduct(200 - 2 * u, -40 + 1.5 * u, 30), 8),
      target: onViaduct(0, -10 + u, -18),
      fov: 32,
      reach: 800,
    }),
    // Close along the arches, sliding (A2's move by the span's own seconds).
    A2c: (t, frames, u) => ({
      position: above(onViaduct(52, -55 + 3 * u, 2), 3),
      target: onViaduct(0, -37 + 3 * u, -12),
      fov: 45,
      reach: 300,
    }),
    // The drone rising out of the gorge over the viaduct (B1's rise by the span's own seconds, no train needed).
    B1b: (t, frames, u) => {
      const k = clamp(u / 12);
      return {
        position: above(onViaduct(150 - 30 * k, -70 + 40 * k, 15 + 35 * k), 70),
        target: addv(VIADUCT.p, [0, -20 + 15 * k, 0]),
        fov: 42,
        reach: 800,
      };
    },
    // Car A's corridor (x 0.9), a slow walk-pace push towards the vestibule.
    A8c: (t, frames, u) => ({
      position: carPoint(frames, [CORRIDOR, FLOOR + EYE, 0.2 - 0.45 * u]),
      target: carPoint(frames, [CORRIDOR - 0.1, FLOOR + 1.45, -7.4]),
      fov: SEEN,
      reach: 25,
    }),
    // Compartment 4, seated across from the window (the braking shot's seat), the gaze drifting from the table out.
    A9: (t, frames, u) => ({
      position: carPoint(frames, [0.05 + 0.02 * u, FLOOR + SEATED, 0.15]),
      target: carPoint(frames, lerp3([-1.3, FLOOR + 0.95, 0.62], [-1.3, FLOOR + 1.3, 1.4], ease(u / 8))),
      fov: SEEN,
      reach: 25,
    }),
    // Car B's rear saloon, looking forward to its saloon door, a slow push.
    A10r: (t, frames, u) => ({
      position: carPoint(frames, [0, FLOOR + EYE, BZ - 7.2 + 0.35 * u]),
      target: carPoint(frames, [-0.1, FLOOR + 1.4, BZ + 0.5]),
      fov: SEEN,
      reach: 25,
    }),
    // Compartment 4's window curtain, close, the cloth swaying with the ride.
    A11: (t, frames, u) => ({
      position: carPoint(frames, [-0.55, FLOOR + 1.55, 0.2]),
      target: carPoint(frames, [-1.28, FLOOR + 1.7, 1.0 + 0.03 * u]),
      fov: 38,
      reach: 25,
    }),
    // The moquette of compartment 4's window seat, a macro creeping back along it.
    A12: (t, frames, u) => ({
      position: carPoint(frames, [-0.2, FLOOR + 0.85, 1.3 - 0.03 * u]),
      target: carPoint(frames, [-0.62, FLOOR + 0.48, 0.62 - 0.02 * u]),
      fov: 35,
      reach: 25,
    }),
    // The table under compartment 4's window: the cup, the newspaper, the window bright.
    B13: (t, frames, u) => ({
      position: carPoint(frames, [-0.45, FLOOR + 1.25, 0.3 + 0.03 * u]),
      target: carPoint(frames, [-1.25, FLOOR + 0.85, 0.62]),
      fov: 40,
      reach: 25,
    }),
    // By the line below the tunnel's lower portal (chainage 1070), the train coming on into it.
    B4: (t, frames, u) => {
      const by = trackSide(1070 - 45 + 0.5 * u, 9),
        portal = Array.from(track.at(track.distanceAt(1070)).position),
        loco = Array.from(frames[0].ride.origin);
      return {
        position: above(addv(by, [0, 2, 0]), 2.5),
        target: lerp3(addv(portal, [0, 3, 0]), addv(loco, [0, 2, 0]), 0.5),
        fov: 40,
        reach: 300,
      };
    },
    // Beyond the upper portal (chainage 1555), looking back as the train bursts out into the light.
    B4x: (t, frames, u) => {
      const by = trackSide(1555 + 50 + 0.5 * u, 8),
        portal = Array.from(track.at(track.distanceAt(1555)).position),
        loco = Array.from(frames[0].ride.origin);
      return {
        position: above(addv(by, [0, 2, 0]), 2.5),
        target: lerp3(addv(portal, [0, 3, 0]), addv(loco, [0, 2, 0]), 0.5),
        fov: 40,
        reach: 300,
      };
    },
    // Alongside the locomotive's roof: the pantograph on the contact wire, tracking.
    B5: (t, frames, u) => {
      const ride = frames[0].ride,
        s = valleySide(ride);
      return {
        position: Array.from(ride.toWorld([s * 2.6, 5.4, 3 - 0.3 * u])),
        target: Array.from(ride.toWorld([0, 4.7, 0.5])),
        fov: 38,
        reach: 60,
      };
    },
    // Low on the uphill side of the line, the slope and its retaining wall, the carriages running past.
    B7: (t, frames, u) => {
      const ride = frames[A].ride,
        s = -valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 5.5, 2.2, 14 - 1.2 * u])), 1.6),
        target: Array.from(ride.toWorld([s * 9, 4.5, -22])),
        fov: 40,
        reach: 200,
      };
    },
    // A long lens on the snow of the peaks behind the gorge, a slow pan.
    B11: (t, frames, u) => {
      const along = norm(sub(SHOT1.target, SHOT1.position)),
        a = 0.004 * u,
        c = Math.cos(a),
        s = Math.sin(a);
      const d = [along[0] * c - along[2] * s, 0, along[0] * s + along[2] * c];
      return {
        position: SHOT1.position,
        target: addv(SHOT1.position, addv(scale(norm(d), 4000), [0, 900, 0])),
        fov: 12,
        reach: 1500,
      };
    },
    // On the platform ahead of the stop, the train drawing in.
    B12: (t, frames, u) => {
      const loco = Array.from(frames[0].ride.origin);
      return {
        position: s2w(30 - 0.3 * u, 3.6, 1.95),
        target: lerp3(s2w(-60, 0.5, 2), addv(loco, [0, 2, 0]), 0.5),
        fov: 40,
        reach: 300,
      };
    },
    // The chapel, the walk up to it.
    A18: (t, frames, u) => approach(/^chapel$/, 30, u, 4),
    // A chalet close.
    A19: (t, frames, u) => approach(/^chalet_14$/, 16, u, 2.5),
    // The platform's catenary masts and the line falling away down the valley.
    A20: (t, frames, u) => ({
      position: s2w(-15 + 0.4 * u, 3.2, 1.95),
      target: addv(Array.from(track.at(track.distanceAt(STOP - 400)).position), [0, -30, 0]),
      fov: 45,
      reach: 600,
    }),
    // ---- added for the documentary re-cut (a long lens, a crane, the wheels, the wire, head-on, rail level, two more gorges).
    // S1: a long lens (15 degrees) from far down the slope, the train climbing across a frame whose edges stay level, so
    // the grade reads against them (a telephoto compresses the slope's depth, the way a gradient film shows one).
    S1: (t, frames, u) => passBy(t, frames, u, { ahead: 140 - 6 * u, out: 150, clear: 3, fov: 15, car: A, reach: 800 }),
    // S2: a crane up beside the train: from 2 m to 20 m over a span, the whole train and the slope below it coming into view.
    S2: (t, frames, u) => {
      const ride = frames[A].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 28, 2 + 2.2 * u, -4])), 3),
        target: Array.from(ride.toWorld([0, 2, -8])),
        fov: 36,
        reach: 600,
      };
    },
    // W1: the locomotive's driving wheels and rods on the rail, wide and close, tracking back along them.
    W1: (t, frames, u) => {
      const ride = frames[0].ride,
        s = valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 2.1, 0.62, 5.6 - 0.25 * u])), 0.3),
        target: Array.from(ride.toWorld([s * 0.8, 0.5, 3 - 0.25 * u])),
        fov: 50,
        reach: 40,
      };
    },
    // W2: the same bogie's wheel from the uphill side, low, the rail head and the metre gauge between the wheels.
    W2: (t, frames, u) => {
      const ride = frames[A].ride,
        s = -valleySide(ride);
      return {
        position: above(Array.from(ride.toWorld([s * 2.2, 0.5, 9.6 - 0.1 * u])), 0.25),
        target: Array.from(ride.toWorld([s * 0.2, 0.3, 7.4])),
        fov: 44,
        reach: 40,
      };
    },
    // P1: low beside the line, looking up as the locomotive passes: the pantograph on the contact wire, the masts.
    P1: (t, frames, u) =>
      passBy(t, frames, u, { ahead: 24, out: -4.4, clear: 0.5, fov: 42, aim: [0, 5.2, 0], reach: 100 }),
    // H1: head-on from the line's valley side, the locomotive's face coming on and passing close by.
    H1: (t, frames, u) =>
      passBy(t, frames, u, { ahead: 56, out: 3.3, clear: 1.3, fov: 38, aim: [0, 2.2, 6.5], reach: 200 }),
    // L1: at the rail head with a wide lens (62 degrees) on the uphill side, the two rails one metre apart and the train passing.
    L1: (t, frames, u) =>
      passBy(t, frames, u, { ahead: 30, out: -3, clear: 0.35, fov: 62, aim: [0, 1.2, 2], reach: 80 }),
    // M1: high on the uphill bank above the lower portal (chainage 1070), the train running into the mountain's mouth.
    M1: (t, frames, u) => {
      const portal = Array.from(track.at(track.distanceAt(1070)).position),
        loco = Array.from(frames[0].ride.origin);
      return {
        position: lineSide(1010 + 0.4 * u, -22, 10),
        target: lerp3(addv(portal, [0, 3, 0]), addv(loco, [0, 2, 0]), 0.5),
        fov: 30,
        reach: 500,
      };
    },
    // V2w, V2u, V2c: the second viaduct, wide from down the gorge, low under an arch looking up and a crane rising out of the
    // gorge; V3w and V3c the third.
    V2w: (t, frames, u) => ({
      position: above(onGorge(GORGE2, 190 - 2 * u, -60 + 2 * u, 22), 8),
      target: onGorge(GORGE2, 0, -8 + u, -10),
      fov: 34,
      reach: 800,
    }),
    V2u: (t, frames, u) => {
      const q = onGorge(GORGE2, 14, 10 - 1.2 * u, 0),
        base = [GORGE2.p[0], height(GORGE2.p[0], GORGE2.p[2]) + 6, GORGE2.p[2]];
      return {
        position: [q[0], height(q[0], q[2]) + 1.5, q[2]],
        target: lerp3(base, addv(GORGE2.p, [0, 2, 0]), ease(u / 7)),
        fov: 55,
        reach: 300,
      };
    },
    V2c: (t, frames, u) => {
      const k = clamp(u / 9);
      return {
        position: above(onGorge(GORGE2, 130 - 25 * k, -50 + 40 * k, 6 + 38 * k), 6),
        target: addv(GORGE2.p, [0, -14 + 10 * k, 0]),
        fov: 42,
        reach: 800,
      };
    },
    V3w: (t, frames, u) => ({
      position: above(onGorge(GORGE3, 150 - 2 * u, 70 - 2.5 * u, 14), 5),
      target: onGorge(GORGE3, 0, 6 - u, -5),
      fov: 36,
      reach: 800,
    }),
    V3c: (t, frames, u) => {
      const k = clamp(u / 9);
      return {
        position: above(onGorge(GORGE3, 90 - 20 * k, -40 + 30 * k, 3 + 22 * k), 4),
        target: addv(GORGE3.p, [0, -8 + 6 * k, 0]),
        fov: 44,
        reach: 600,
      };
    },
    // The physics test clip (vehicle library milestone, cut 'physics-test'): engine camera rigs only
    // (@margoengine/cinematic/rail TrackCamera), each a function of the baked train state; no keyframes.
    // Wide: pacing the fourth vehicle 110 m out on the valley side, 25 m up, the whole consist in frame.
    PT_WIDE: (t) =>
      rigView(
        trackRig('PT_WIDE', 2300, (s) => ({
          at: (u) => trainNow.at(u).vehicles[3].distance,
          offset: [110 * s, 25, 0],
          aim: (u) => trainNow.at(u).vehicles[3].body.position,
          clearance: 8,
        })).at(t),
        30,
        1500,
      ),
    // Close: pacing the third vehicle's leading bogie round the 90 m radius curve, 3.2 m out and 0.9 m up, a little
    // behind it, so its yaw under the body shows.
    PT_BOGIE: (t) =>
      rigView(
        trackRig('PT_BOGIE', 602, (s) => ({
          at: (u) => trainNow.at(u).vehicles[2].distance + VEHICLES[2].rail.bogies[0] - VEHICLES[2].rail.origin - 2.5,
          offset: [3.2 * s, 0.9, 0],
          aim: (u) => {
            const b = trainNow.at(u).vehicles[2].bogies[0].position;
            return [b[0], b[1] + 0.45, b[2]];
          },
          clearance: 0.6,
        })).at(t),
        50,
        60,
      ),
  };
  for (const [name, list] of Object.entries(CUTS))
    for (const [, , camera] of list)
      if (camera && !CAMERAS[camera])
        throw new RangeError(`The cut ${name} names a camera ${camera} the film does not have`);

  const cards = cutCards
    ? await (await import('./last-train-graphics.js')).houseCards(engine, cutCards, { signal })
    : null;

  // ---- light: baked with Margo's solver (sky with its visibility and bounce light; the sun stays live with its
  // shadows), kept in files beside the assets (bakes/<tier>/) so the player decodes them and bakes nothing.
  const baking = new URLSearchParams(globalThis.location?.search ?? '').has('bake');
  const bakeModels = { ...valleyByName, train };
  const bakeManifest = baking
    ? null
    : await fetch(new URL('manifest.json', CACHE), { signal }).then(
        (r) => (r.ok ? r.json() : null),
        () => null,
      );
  const lit = [],
    carLight = [];
  if (bakeManifest)
    await Promise.all(
      bakeManifest.entries.map(async ({ model, file, primitives }) => {
        const response = await fetch(new URL(file, CACHE), { signal });
        if (!response.ok) throw new Error('Cannot load the bake ' + file);
        // The bake holds the bounce light; the live sky reaches each texel through what it sees (its sky visibility).
        const app = applyLightmap(bakeModels[model], decodeLightmap(await response.arrayBuffer()), {
          primitives,
          ambient: 'occlude',
        });
        lit.push(app);
        if (model === 'train') carLight.push(app);
      }),
    );
  /** Bakes the station, village, viaduct and tunnel structures and the carriage bodies; returns the files to keep. */
  const bake = async ({ passes = 1024, only } = {}) => {
    const [
      { bakeOccluders, lightmapSize, modelLightmapMeshes },
      { GPULightmapBaker },
      { denoiseMeshLightmap },
      { encodeLightmap, lightmapFingerprint },
    ] = await Promise.all([
      import('@margoengine/lightmap/mesh'),
      import('@margoengine/lightmap/gpu'),
      import('@margoengine/lightmap/denoise'),
      import('@margoengine/lightmap/apply'),
    ]);
    // The film tier bakes at twice the package's texel density (4 texels a metre) and twice an asset's own size.
    const density = 2;
    // The sky of a clear late-winter afternoon at 1.4 km as radiance in the engine light's units (zenith deep blue,
    // a paler horizon, snow and meadow below), and the sun whose bounce the bake keeps.
    const sky = { zenith: [0.1, 0.17, 0.32], horizon: [0.28, 0.31, 0.36], ground: [0.12, 0.12, 0.11] };
    const sunLight = { type: 'directional', direction: sun, color: sunColor, intensity: 3.4 };
    const ground = (cx, cz, half, step) => {
      const n = Math.round((2 * half) / step) + 1,
        positions = new Float32Array(n * n * 3),
        indices = new Uint32Array((n - 1) * (n - 1) * 6);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const x = cx - half + i * step,
            z = cz - half + j * step;
          positions.set([x, height(x, z) - 0.05, z], (j * n + i) * 3);
        }
      let k = 0;
      for (let j = 0; j < n - 1; j++)
        for (let i = 0; i < n - 1; i++) {
          const a = j * n + i;
          indices.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k);
          k += 6;
        }
      return { positions, indices, albedo: [0.32, 0.3, 0.26] };
    };
    const jobs = [
      // The valley keeps the sun's bounce (the sun itself is drawn live with its shadows); a moving carriage turns under
      // the sun, so its bake holds the sky's bounce alone, in the car's own frame.
      ...['structures', 'station', 'village'].map((name) => [name, /./, { lights: [sunLight] }]),
      ['train', /^(Car\w+|VanD)_Body$/, {}],
    ];
    const files = {},
      entries = [];
    for (const [key, pattern, extra] of jobs) {
      const model = bakeModels[key],
        meshes = modelLightmapMeshes(model, (name) => pattern.test(name) && (!only || only.test(name)));
      for (const target of meshes) {
        if (target.instances) continue;
        // Everything else of the model shades the target (of the train: the target's own vehicle, its fittings
        // instanced too: seats, racks, tables), each copy where it stands, so the floor darkens under the benches and
        // the walls round the racks. The other six vehicles of the consist would only shade it through its end doors.
        // In the valley only what stands within 300 m of the target's footprint (@margoengine/lightmap bakeOccluders).
        const everything = modelLightmapMeshes(
          model,
          (name) => name !== target.name && (key === 'train' ? name.startsWith(target.name.split('_')[0] + '_') : true),
        );
        const {
          occluders,
          centre: [cx, cz],
          half,
        } = bakeOccluders(everything, target, { near: key === 'train' ? Infinity : 300 });
        // The valley's structures stand on the measured ground; a carriage stands on ballast 1 m under its floor.
        if (key !== 'train') occluders.push(ground(cx, cz, Math.min(half, 260), half > 120 ? 8 : 4));
        else
          occluders.push({
            positions: new Float32Array([-3, -0.1, -60, 3, -0.1, -60, 3, -0.1, 30, -3, -0.1, 30]),
            indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
            albedo: [0.25, 0.24, 0.22],
          });
        const width = lightmapSize(model, target, { scale: density });
        const baker = await GPULightmapBaker.create(engine, target.mesh, {
          width,
          radiometry: 'physical',
          bounces: 3,
          direct: false,
          aoDistance: 60,
          sky,
          albedo: [0.5, 0.46, 0.4],
          occluders,
          ...extra,
        });
        for (let done = 0; done < passes; done += 32) await baker.step(Math.min(32, passes - done));
        const baked = await denoiseMeshLightmap(await baker.read(), target.mesh);
        baker[Symbol.dispose]();
        const file = `${key}-${target.name}.mglm`;
        // The geometry it was laid on: the player refuses the file once the model is re-exported (KB-LIGHTMAP-STALEBAKE1).
        files[file] = encodeLightmap({ ...baked, fingerprint: lightmapFingerprint(model, target.primitives) });
        entries.push({ model: key, name: target.name, primitives: target.primitives, file, width, passes });
      }
    }
    return {
      files,
      manifest: {
        tier: TIER,
        made: 'last-train.js bake (GPULightmapBaker: bounce light of the sun and sky, 3 bounces, sky visibility over 60 m, denoised)',
        entries,
      },
    };
  };

  // An asset explainer in the valley: its assets placed on our viaduct, line or slopes, its own camera; the train only
  // when it has a story time for it (C20), else kept away.
  const explainer = VALLEY_EXPLAINER
    ? await mountExplainer(engine, VALLEY_EXPLAINER, { height, track, s2w, onViaduct, valleyByName }, { signal })
    : null;
  const trainShown = (time) => !(explainer && !explainer.story) && (time < FREE || time >= SHOWN_AGAIN);
  train.root.visible = trainShown(explainer?.story?.(0) ?? 0);
  const occlusion = new GTAO({ radius: 0.6, slices: 4, steps: QUALITY.gtaoSteps });
  for (const model of [train, ...valleyModels, ...(explainer?.models ?? [])]) occlusion.add(model);
  let _aerial = null;

  // ---- the camera QA (?qa=1): each frame, the view of the frame before it against the trees that frame culled (the
  // stems' instances read back, each a trunk and a crown cylinder) and the measured ground, by sightClearance of
  // @margoengine/cameras. The subject: the vehicle the camera looks at (within 15 m of its aim), else what it aims at.
  // ---- hero trees (@margoengine/biomes/conifer-stands, KB-LOOK-HEROTREE1): the trees this cut's lenses pass within
  // 2.5 m stand as twigs and needles there, found from the stands' own placement on the CPU (scatter/place), not from
  // drawn frames. The lens positions every quarter second of the cut, where they stand over the near forest.
  if (!explainer) {
    const lens = [];
    for (let local = 0; local < DURATION; local += 0.25) {
      const { time, camera, u } = spanAt(local),
        frames = placeTrain(time);
      const eye = (camera ? CAMERAS[camera](time, frames, u) : shot(time, frames)).position;
      if (
        eye[0] >= nearForest.bounds[0] &&
        eye[0] <= nearForest.bounds[2] &&
        eye[2] >= nearForest.bounds[1] &&
        eye[2] <= nearForest.bounds[3]
      )
        lens.push([...eye]);
    }
    console.info('load: hero trees');
    const heroes = forest.heroes(lens, { radius: 2.5 });
    listStands();
    const { trees, nearest, found, bytes } = forest.heroSearch;
    console.info(
      `hero trees: ${heroes} of the ${found} the lens passes, ${Math.round(bytes / 1048576)} MB of geometry, over ${lens.length} lens positions (${trees} trees within 16 m cells of the path, the nearest ${nearest.toFixed(1)} m from it)`,
    );
  }
  const INSIDE_CAMERAS = new Set([
    'A7',
    'A8',
    'A8c',
    'A9',
    'A9s',
    'A10',
    'A10r',
    'A11',
    'A12',
    'A13',
    'A14',
    'A14s',
    'A15',
    'B13',
  ]);
  const qaResults = [];
  let qaLast = null;
  const { sightClearance, thinFromMesh, treeOccluders } = QA ? await import('@margoengine/cameras/clearance') : {};
  const { readScatter } = QA ? await import('@margoengine/scatter/read') : {};
  // The whole catenary (masts, their booms, poles, contact and messenger wires, droppers, span wires) as thin
  // occluders from the line's own meshes (thinFromMesh: a mast's post is a long triangle 0.3 m across).
  const thinAll = [];
  if (QA)
    for (const { mesh, instances } of modelLightmapMeshes(valleyByName.line, (n) => /_(masts|poles|wires)$/.test(n))) {
      const { positions, indices } = expandInstances(mesh.positions, mesh.indices, instances);
      for (const c of thinFromMesh(positions, indices, { maxRadius: 0.2 })) thinAll.push(c);
    }
  const measure = async ({ local, time, camera, tunnel, view, frames, live }, reads) => {
    const target = view.target,
      eye = view.position;
    let subject = null,
      best = 8;
    for (const f of frames) {
      const o = Array.from(f.ride.origin),
        d = Math.hypot(o[0] - target[0], o[1] + 2 - target[1], o[2] - target[2]);
      if (d < best && Math.hypot(o[0] - eye[0], o[2] - eye[2]) > 20)
        (best = d), (subject = { centre: o, width: 14, height: 4.2, what: f.vehicle.name });
    }
    // What it aims at: a box about the aim itself, as big as a third of the distance (at most 10 m by 4 m), so a close
    // detail is a small box the frame holds.
    const reach = 0.3 * Math.hypot(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]),
      tall = Math.min(4, reach);
    subject ??= {
      centre: [target[0], target[1] - tall / 2, target[2]],
      width: Math.min(10, reach),
      height: tall,
      what: 'aim',
    };
    const occluders = [];
    for (const [i, { shape }] of scatters.entries()) {
      const { rings } = await reads[i];
      for (const ring of rings.slice(0, 2))
        for (const o of treeOccluders(ring.transforms, shape, { centre: [eye[0], eye[2]], radius: 700 }))
          occluders.push(o);
    }
    const inside = (camera ?? STORY_INSIDE(time)) && INSIDE_CAMERAS.has(camera ?? STORY_INSIDE(time));
    const c = sightClearance(
      {
        position: eye,
        target,
        fov: view.fov,
        aspect: 16 / 9,
        subject: { centre: subject.centre, width: subject.width, height: subject.height },
      },
      inside
        ? {}
        : {
            ground: height,
            occluders,
            thin: thinAll.filter(
              (c) =>
                Math.min(Math.hypot(c.a[0] - eye[0], c.a[2] - eye[2]), Math.hypot(c.b[0] - eye[0], c.b[2] - eye[2])) <
                80,
            ),
          },
      inside ? { onScreen: 0, height: -Infinity } : { onScreen: 0.6 },
    );
    const r = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v === Infinity ? null : v);
    return {
      local: r(local),
      time: r(time),
      camera: camera ?? 'story',
      aim: subject.what,
      eye: eye.map(r),
      target: target.map(r),
      drawnEye: Array.from(live.position, r),
      // The lighting the shot means (frameTone's intent): the tunnel lit by the carriage lamps, else the afternoon.
      intent: tunnel > 0.5 ? 'interior-lit' : inside ? null : 'day',
      inside: !!inside,
      trees: occluders.length / 2,
      ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === 'number' ? r(v) : v])),
    };
  };
  // The story's own camera inside the train: compartment, corridor, saloon and the braking seat.
  const STORY_INSIDE = (t) => (t >= 28 && t < 38 ? 'A7' : t >= 38 && t < 116 ? 'A8' : null);
  const cues = [];
  return {
    models: [...valleyModels, train, ...(explainer?.models ?? [])],
    effects: [occlusion],
    cues,
    post(stack) {
      _aerial = AerialPerspective.attach(engine, { sky, depth: () => stack.depthTexture, maxDistance: 60000 });
      clouds.options.depth = () => stack.depthTexture;
    },
    ready: stream.ready(),
    // Each offline frame waits for the ground around its camera, so no tile arrives mid-shot (KB-TERRAIN-STREAMPOP1).
    prepareFrame: () => stream.settle(),
    apply(local) {
      const { time, camera, u } = explainer
        ? { time: explainer.story?.(local) ?? 8, camera: null, u: local }
        : spanAt(local);
      // Shown or hidden before it is placed: placeTrain poses only a shown train, so a train shown after a free-window
      // shot would otherwise draw where it stood hidden.
      train.root.visible = trainShown(time);
      const frames = placeTrain(time);
      // Doors and windows: compartment 4's drop window lowered from the start; its door slides open as the rider
      // leaves (47 to 48.5 s and again at 117); the platform-side entrance door folds in at the stop.
      slide('CarA_DropWindow_L4', [0, -0.42, 0]);
      const compartment = Math.max(ramp(time, 46.5, 48), ramp(time, 116.5, 118.2));
      slide('CarA_CompartmentDoor4', [0, 0, 0.62 * compartment]);
      const door = ramp(time, 113.5, 115.5) * (1 - ramp(time, 155, 157));
      turnAbout('CarA_EntranceDoor_R1', [0, 1, 0], -1.45 * door, [1.295, 0.92, 7.56]);
      for (const { name, open, angle, hinge } of doors) turnAbout(name, [0, 1, 0], angle * open(time), hinge);
      swing(time, frames[A].ride);
      // The tunnel, from the track's structures: each carriage's lamps come on as the bore closes over it (the
      // track's cover of that car's centre, faded over 12 m either side of a portal).
      const covered = VEHICLES.map((v) => track.cover(times.distance(time) + v.rail.origin, 'tunnel', 12));
      const tunnel = Math.max(...walkCars.map(({ k }) => covered[k]));
      // The carriage's baked sky bounce and its live sky go dark as the tunnel closes over it.
      for (const app of carLight) app.intensity = app.ambient = 1 - tunnel;
      // Sun shadows reach as far as each shot needs: inside the car the four cascades share 25 m, so the window patches
      // on the seats and the runner are sharp; on the platform 120 m; the wide shots 800 m.
      const view = explainer
        ? explainer.apply(local, frames)
        : camera
          ? CAMERAS[camera](time, frames, u)
          : shot(time, frames);
      shadows.options.distance = view.reach ?? (time >= 28 && time < 131 ? 25 : time >= 131 && time < 170 ? 120 : 800);
      for (const material of lampMaterials) {
        if (material.emissiveStrength !== undefined) material.emissiveStrength = 6 * tunnel;
        else if (material.emissive) material.emissive = [4 * tunnel, 3.1 * tunnel, 1.9 * tunnel];
      }
      clustered.setLights(
        tunnel > 0.01
          ? lampPoints.map(([car, p]) => ({
              position: Array.from(frames[car].ride.toWorld(p)),
              range: 4.5,
              color: [1, 0.78, 0.52],
              intensity: 2.2 * covered[car],
              radius: 0.08,
            }))
          : [],
      );
      switchLods(view.position);
      cards?.apply(view, local);
      if (QA) {
        // The frame before this one has drawn: its view against the trees it culled.
        // The stems' instances are copied now, before this frame's cull replaces them: the frame before's.
        if (qaLast && qaLast.local !== local)
          qaResults.push(
            measure(
              qaLast,
              scatters.map(({ scatter }) => readScatter(engine, scatter, { rings: [0, 1] })),
            ),
          );
        qaLast = QA.has(Math.round(local * 1000) / 1000)
          ? {
              local,
              time,
              camera,
              tunnel,
              view: { ...view, position: [...view.position], target: [...view.target] },
              live: view,
              frames: frames.map((f) => ({ vehicle: f.vehicle, ride: { origin: Float64Array.from(f.ride.origin) } })),
            }
          : null;
      }
      return view;
    },
    inspection: {
      qaReport: () => Promise.all(qaResults),
      track,
      runs: RUNS,
      frontAt: (t) => times.front(t),
      s2w,
      height,
      bake,
      baked: lit.length,
    },
    dispose() {
      for (const app of lit) app.dispose();
      nearForest.texture.destroy();
      farForest.texture.destroy();
      forest.dispose();
      farStands.dispose();
    },
  };
}
