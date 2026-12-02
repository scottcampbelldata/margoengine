// Last Train: a classic metre-gauge train in the Swiss Alps on a clear late-winter afternoon (examples/showcase-films/
// last-tram-2-plan.md). The valley is real measured elevation (swisstopo swissALTI3D and swissALTIRegio, SWISSIMAGE
// colour); the line, the village, the station and the train are original (asset library last-tram-2/, the Train and
// Valley lanes' Blender exports). Every picture is Margo's.
import { Geometry, PbrMaterial } from '@margoengine/core';
import { RailConsist, RailTrack } from '@margoengine/cinematic/rail';
import { GaitCamera, postureEye, walkableGround, wallsFromTriangles } from '@margoengine/cinematic/gait';
import { modelLightmapMeshes } from '@margoengine/lightmap/mesh';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { expandInstances, instancing } from '@margoengine/gltf/pbr-instancing';
import { getSceneBounds, nodeBounds } from '@margoengine/gltf/scene';
import { applyLightmap, decodeLightmap } from '@margoengine/lightmap/apply';
import { HangingStraps } from '@margoengine/physics/straps';
import { GTAO } from '@margoengine/post/gtao';
import { Scatter } from '@margoengine/scatter';
import { GrassScatter } from '@margoengine/scatter/grass';
import { Sky, sunlight } from '@margoengine/sky';
import { AerialPerspective } from '@margoengine/sky/aerial';
import { volumetricCloudShadows } from '@margoengine/sky/cloud-shadows';
import { VolumetricClouds } from '@margoengine/sky/volumetric-clouds';
import { TerrainHeightmap } from '@margoengine/terrain';
import { terrainFar } from '@margoengine/terrain/far';
import { buildBoulder } from '@margoengine/terrain/rocks';
import { TerrainStream } from '@margoengine/terrain/stream';
import { clamp, ease, mix, ramp } from './film.js';
import { EXPLAINER, EXPLAINERS, mountExplainer } from './last-train-explainers.js';
import { fullCuts } from './last-train-full.js';

/**
 * The shot library: named, independently renderable shots, each a span of the film's story clock (the train's runs and
 * the walk), its own camera inside `shot()`. `?shot=<name>` renders that shot alone, from 0 to its length; without it
 * the page plays them in this order. The History-channel cut (its shot list from the script lane) picks and orders
 * these and adds its own.
 */
export const SHOT_LIBRARY = [
  { name: 'viaduct-wide', from: 0, to: 16 },
  { name: 'forest-edge-pass', from: 16, to: 28 },
  { name: 'into-the-window', from: 28, to: 38 },
  { name: 'compartment-to-saloon', from: 38, to: 100 },
  { name: 'braking-cup', from: 100, to: 116 },
  { name: 'platform-walk', from: 116, to: 170 },
  { name: 'valley-departure', from: 170, to: 180 },
];
/**
 * Cuts: an edit as spans of the story clock, played back to back (`?cut=<name>`), each `[from, to]` seen through the
 * story's own camera or `[from, to, camera]` through a named camera of the History cut (shots.md ids, `CAMERAS` in
 * buildTrain). preview-01 is the first rough look Scott asked for (2026-12-01): the cold open's pictures as far as the
 * scene goes, cuts every 6 to 12 s. preview-02 is the cold open and chapter one timed to narration N001 to N014
 * (last-train-preview-02.edit.json lays the voice and the cards): a cut every 4 to 8 s, every shot moving. The full
 * cut's chapters are `full-0` (the cold open) to `full-8` (last-train-full.js: all 69 paragraphs, about 19.5 minutes).
 */
const FULL = fullCuts();
export const CUTS = {
  ...FULL.cuts,
  'preview-01': [
    [0, 12], // A1: the train crossing the gorge viaduct, wide
    [18, 26], // A3: low at the forest edge, the locomotive, then the wheels and bogies passing
    [49, 57], // A8: the corridor walk
    [64, 71], // A13: the tunnel, the lamps on
    [92, 100], // A14 / B3: the window seat over the valley
    [131, 139], // A16: the platform, the train standing
  ],
  // The film's own pictures of preview-02 (121 s): last-train-preview-02.edit.json splices the explainer graphics
  // (C1, C2, C3) between them and lays narration N001 to N014 over the whole (225 s).
  'preview-02': [
    // Cold open: onto the viaduct, the arches, the drone rising; the title over it.
    [3, 8.5, 'B3'], [6, 11, 'A1'], [8, 14, 'B2'], [1, 6, 'A2'], [6, 11, 'A2b'], [11, 15, 'A2'], [0, 9, 'B1'], [9, 16, 'B1'],
    // Chapter one, its card over the first broadside, the lower third over the next.
    [17, 22.5, 'A4'], [22.5, 28, 'A4'], [40, 46, 'A5'], [46, 52, 'A4w'], [52, 56, 'A5'],
    [19, 24, 'A3'], [24, 28, 'A3'], [30, 36, 'A6'],
    // (C1) the wheel again, (C3) the saloon, (C3, C2, C1) the window over the valley, (C1).
    [36, 39, 'A6'], [40, 47, 'A10'], [47, 53, 'A10'], [40, 46, 'A14'], [46, 52, 'A14'], [52, 56.5, 'A14'],
  ],
};
/** The house cards over a cut's own pictures (last-train-graphics.js houseCards), at the cut's seconds. */
export const CUT_CARDS = {
  ...FULL.cards,
  'preview-02': [
    { card: 'title', from: 42.5, to: 47.5 },
    { card: 'chapter', number: 1, from: 48, to: 52 },
    { card: 'lower-third', text: 'A fictional train on a real landscape', from: 54, to: 60 },
  ],
};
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
  { points: [[-1306.68, 2118.65], [-1146.07, 1889.28]], width: 20 },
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
  if (!cut) return { time: local, camera: null, u: local };
  let t = local;
  for (const [a, b, camera = null] of cut) {
    if (t < b - a) return { time: a + t, camera, u: t };
    t -= b - a;
  }
  const [a, b, camera = null] = cut.at(-1);
  return { time: b, camera, u: b - a };
}
/** Seconds of story clock before the picked shot (0 for the whole sequence). */
export const SHOT_START = cut?.[0][0] ?? 0;
/** Whether the page renders one shot or a cut (no end card). */
/** An asset explainer that plays in the valley (?explainer=<id>, last-train-explainers.js), or null. */
const VALLEY_EXPLAINER = EXPLAINERS[EXPLAINER]?.where === 'valley' ? EXPLAINER : null;
export const SINGLE_SHOT = !!cut || !!VALLEY_EXPLAINER;
export const DURATION = VALLEY_EXPLAINER ? EXPLAINERS[VALLEY_EXPLAINER].seconds : cut ? cut.reduce((sum, [a, b]) => sum + b - a, 0) : SHOT_LIBRARY.at(-1).to;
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
// lives in the reusable alpine-railway library; the train moves there when its lane has finished the consist.
const FOLDERS = {
  train: 'showcase-films/last-tram-2/train/train-film',
  valley: 'alpine-railway/valley/valley-film',
  layers: 'alpine-railway/valley/textures',
};
const LIBRARY = new URL('/asset-library/', globalThis.location?.href ?? 'http://localhost/');
// The film's own bakes, in its cache folder (MARGO_FILM_CACHE, served at /film-cache/; last-train-bake.mjs writes them).
const CACHE = new URL('/film-cache/bakes/film/', globalThis.location?.href ?? 'http://localhost/');
const asset = (path) => {
  const [lane, ...rest] = path.split('/');
  if (!FOLDERS[lane] || rest.some((part) => part === '..')) throw new RangeError(`not a Last Train asset path: ${path}`);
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
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => scale(a, 1 / (Math.hypot(...a) || 1));
const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

const axisQuaternion = (axis, angle) => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qrotate = (q, v) => {
  const u = [q[0], q[1], q[2]], w = q[3];
  const t = scale(cross(u, v), 2);
  return addv(addv(v, scale(t, w)), cross(u, t));
};

/** Catmull-Rom keys `[time, value[]]` at `t`, held at the ends. */
function spline(keys, t) {
  if (t <= keys[0][0]) return keys[0][1].slice();
  if (t >= keys.at(-1)[0]) return keys.at(-1)[1].slice();
  let i = 0;
  while (keys[i + 1][0] < t) i++;
  const [t1, b] = keys[i], [t2, c] = keys[i + 1];
  const a = keys[Math.max(0, i - 1)], d = keys[Math.min(keys.length - 1, i + 2)];
  const h = t2 - t1, s = (t - t1) / h, s2 = s * s, s3 = s2 * s;
  return b.map((v, k) => {
    const m1 = ((c[k] - a[1][k]) / Math.max(t2 - a[0], 1e-6)) * h;
    const m2 = ((d[1][k] - v) / Math.max(d[0] - t1, 1e-6)) * h;
    return (2 * s3 - 3 * s2 + 1) * v + (s3 - 2 * s2 + s) * m1 + (-2 * s3 + 3 * s2) * c[k] + (s3 - s2) * m2;
  });
}

// ------------------------------------------------------------------------------------------------ the line
/** The track centreline (top of rail every 2 m) as a C1 curve of chainage: point and unit tangent. */
export function railway(data) {
  const points = data.centreline, spacing = data.spacing, last = points.length - 1;
  const at = (c) => {
    const f = Math.min(Math.max(c / spacing, 0), last - 1e-9), i = Math.floor(f), s = f - i;
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(last, i + 2)];
    const s2 = s * s, s3 = s2 * s, out = [0, 0, 0], tangent = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const m1 = (p2[k] - p0[k]) / 2, m2 = (p3[k] - p1[k]) / 2;
      out[k] = (2 * s3 - 3 * s2 + 1) * p1[k] + (s3 - 2 * s2 + s) * m1 + (-2 * s3 + 3 * s2) * p2[k] + (s3 - s2) * m2;
      tangent[k] = (6 * s2 - 6 * s) * p1[k] + (3 * s2 - 4 * s + 1) * m1 + (-6 * s2 + 6 * s) * p2[k] + (3 * s2 - 2 * s) * m2;
    }
    return { position: out, tangent: norm(tangent) };
  };
  /** The chainage nearest a world point (x, z). */
  const nearest = (x, z) => {
    let best = 0, d = Infinity;
    for (let i = 0; i <= last; i++) {
      const e = (points[i][0] - x) ** 2 + (points[i][2] - z) ** 2;
      if (e < d) (d = e), (best = i);
    }
    return best * spacing;
  };
  return { at, nearest, length: data.length };
}

// ------------------------------------------------------------------------------------------------ the timetable
// The film cuts between four runs of the train; inside a run it moves smoothly (velocity ramps by smoothstep, so the
// riding car's springs feel a jerk-limited brake). Each run gives the locomotive's front buffer chainage at local time.
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? x - 0.5 : x * x * x - (x * x * x * x) / 2);
function run(start, c0, v0, ramps = []) {
  return {
    start,
    front(local) {
      let c = c0 + v0 * local;
      for (const [at, seconds, dv] of ramps) c += dv * seconds * smooth((local - (at - start)) / seconds);
      return c;
    },
    speed(local) {
      let v = v0;
      for (const [at, seconds, dv] of ramps) v += dv * ease((local - (at - start)) / seconds);
      return v;
    },
  };
}
const STOP = 3462;
// Shot 5 to 7: 12 m/s, braking from 102 s over 10 s (60 m) to the stop at 112 s, standing, away from 158 s.
const ARRIVAL = run(100, STOP - 84, 12, [
  [102, 10, -12],
  [158, 22, 11],
]);
// The runs' reference point: car A's centre stands 6.53 + 15.41 m behind it. The film's runs, cameras, light and the
// station stop are keyed to car A (the compartment carriage with compartment 4), so it keeps that place in any
// consist and the other vehicles stand where the Train lane's consist.json puts them around it.
const FRONT_BUFFER = 6.53;
// The full cut's continuous sequences (last-train-full.js WINDOWS crossing and line), on their own stretch of the story
// clock so every cut of one takes up where the last ended. The cold open: car A's centre (21.94 m behind the run's
// reference) rolls onto the gorge viaduct (chainage 849) at 200 s and the last carriage's tail (101.86 m behind it)
// reaches the tunnel's lower portal (1070) at 253 s, 5.4 m/s (about 19 km/h, a curved viaduct's walking pace).
// Chapter one (buildTrain RUNS): from the forest edge as shot 2 sees the train pass it (its 20 s at 300 s), then at
// 6 m/s out onto the gorge viaduct, where the broadsides stand clear of the forest; car B is still on it at 361 s.
const CROSSING = run(200, 884, 5.4);
// Chapter four (story 600 to 680 s): the cars just inside the lower portal (chainage 1070) at 600 s, through the
// tunnel at 6.3 m/s, the locomotive out of the upper portal (1555) at about 670 s. Chapters two and seven (700 to
// 840 s): daylight from beyond the upper portal over the second and third viaducts. From 1000 s (the free window) the
// train stands hidden at the far end of the line: those shots show no story.
const FREE = 1000;
const CHAPTER_RUNS = [run(600, 1098, 6.3), run(700, 1600, 12), run(FREE, 4000, 0)];
const CAR_A_OFFSET = -15.41;
const TWO_CARRIAGES = {
  vehicles: [
    { node: 'Loco', centre_z: 0, bogie_centres_z: [3.6, -3.6] },
    { node: 'CarA', centre_z: -15.41, bogie_centres_z: [-9.41, -21.41] },
    { node: 'CarB', centre_z: -33.17, bogie_centres_z: [-27.17, -39.17] },
  ],
};

// ------------------------------------------------------------------------------------------------ terrain
async function grid(info, name, signal) {
  const g = info.grids[name];
  const response = await fetch(asset('valley/terrain/' + g.file), { signal });
  if (!response.ok) throw new Error('Cannot load terrain grid ' + g.file);
  const raw = new Uint16Array(await response.arrayBuffer());
  if (raw.length !== g.width * g.height) throw new Error(`${g.file} is not ${g.width} x ${g.height}`);
  const heights = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) heights[i] = 500 + raw[i] / 16;
  const { width, height, spacing, origin } = g;
  return {
    width,
    height,
    spacing,
    origin,
    heights,
    inside: (x, z) =>
      x >= origin[0] && z >= origin[1] && x <= origin[0] + (width - 1) * spacing && z <= origin[1] + (height - 1) * spacing,
    sample(x, z) {
      const fx = Math.min(Math.max((x - origin[0]) / spacing, 0), width - 1.000001);
      const fz = Math.min(Math.max((z - origin[1]) / spacing, 0), height - 1.000001);
      const i = Math.floor(fx), j = Math.floor(fz), s = fx - i, t = fz - j, k = j * width + i;
      return (
        (heights[k] * (1 - s) + heights[k + 1] * s) * (1 - t) + (heights[k + width] * (1 - s) + heights[k + width + 1] * s) * t
      );
    },
  };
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

/** A photograph over the ground: `sample(x, z, out)` writes its sRGB bytes at a world point; false outside. */
function draped(image, info) {
  const { width, height, data } = image, { origin, spacing } = info;
  return (x, z, out) => {
    const fx = (x - origin[0]) / spacing, fz = (z - origin[1]) / spacing;
    if (fx < 0 || fz < 0 || fx > width - 1 || fz > height - 1) return false;
    const i = Math.min(width - 2, Math.floor(fx)), j = Math.min(height - 2, Math.floor(fz)), s = fx - i, t = fz - j;
    for (let c = 0; c < 3; c++) {
      const k = (j * width + i) * 4 + c;
      out[c] = (data[k] * (1 - s) + data[k + 4] * s) * (1 - t) + (data[k + width * 4] * (1 - s) + data[k + width * 4 + 4] * s) * t;
    }
    return true;
  };
}

/** Layer colours for the terrain: a texture array with a full mip chain, drawn from photographs and a snow pack. */
function layerArray(device, images) {
  const size = 1024, levels = Math.log2(size) + 1;
  const texture = device.createTexture({
    size: [size, size, images.length],
    format: 'rgba8unorm-srgb',
    mipLevelCount: levels,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  images.forEach((source, layer) => {
    for (let level = 0; level < levels; level++) {
      const side = size >> level;
      const canvas = new OffscreenCanvas(side, side);
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, side, side);
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture, mipLevel: level, origin: [0, 0, layer] }, [
        side,
        side,
      ]);
    }
  });
  return texture;
}

function snowCanvas() {
  const canvas = new OffscreenCanvas(512, 512), context = canvas.getContext('2d');
  const image = context.createImageData(512, 512);
  let seed = 9127;
  for (let i = 0; i < 512 * 512; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const x = i % 512, y = (i / 512) | 0;
    // Wind-packed late-winter snow: about 0.8 albedo, faint drift ripples and grain.
    const v = 214 + 9 * Math.sin(x * 0.045 + Math.sin(y * 0.03) * 2.1) + (seed / 4294967296 - 0.5) * 10;
    image.data.set([v - 3, v, v + 6, 255], i * 4);
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

// Layer order: 0 thawing meadow, 1 gravel and bare soil, 2 rock, 3 snow.
const LAYERS = [
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.25, bump: 0.35, macro: 0.4, tint: true },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.4, bump: 0.4, macro: 0.3, tint: true },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.12, bump: 0.5, macro: 0.55 },
  { height: [-1e4, 1e4], slope: [0, 1], scale: 0.2, bump: 0.15, macro: 0.3 },
];
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Ground weights for a tile of heights: snow by height and aspect, rock on the steep, meadow and gravel below. */
function groundWeights(heights, n, spacing) {
  const out = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const dx = (heights[j * n + Math.min(n - 1, i + 1)] - heights[j * n + Math.max(0, i - 1)]) / (2 * spacing);
      const dz = (heights[Math.min(n - 1, j + 1) * n + i] - heights[Math.max(0, j - 1) * n + i]) / (2 * spacing);
      const ny = 1 / Math.hypot(dx, 1, dz), slope = 1 - ny;
      // Northness: the slope's fall line toward -z (north) holds snow lower down; south faces thaw first.
      const north = (dz * ny) / Math.max(1e-6, Math.hypot(dx, dz) * ny + 1e-6);
      const h = heights[k] + 260 * north * Math.min(1, Math.hypot(dx, dz) * 3);
      const rock = smoothstep(0.32, 0.5, slope);
      const snow = (1 - smoothstep(0.42, 0.62, slope)) * smoothstep(1520, 1780, h);
      const gravel = 0.12 * (1 - rock);
      const meadow = Math.max(0, 1 - rock - snow - gravel);
      const sum = meadow + gravel + rock + snow || 1;
      out[k * 4] = Math.round((255 * meadow) / sum);
      out[k * 4 + 1] = Math.round((255 * gravel) / sum);
      out[k * 4 + 2] = Math.round((255 * rock) / sum);
      out[k * 4 + 3] = 255 - out[k * 4] - out[k * 4 + 1] - out[k * 4 + 2];
    }
  return out;
}

async function buildTerrain(engine, info, signal) {
  const [corridor, near, mid, far, orthoNear, orthoMid, textures] = await Promise.all([
    info.grids.corridor ? grid(info, 'corridor', signal) : null,
    grid(info, 'near', signal),
    grid(info, 'mid', signal),
    grid(info, 'far', signal),
    pixels(asset('valley/terrain/' + info.orthophoto.near.file), signal),
    pixels(asset('valley/terrain/' + info.orthophoto.mid.file), signal),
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
  const height = (x, z) =>
    corridor?.inside(x, z)
      ? corridor.sample(x, z)
      : near.inside(x, z)
        ? near.sample(x, z)
        : mid.inside(x, z)
          ? mid.sample(x, z)
          : far.sample(x, z);
  // The tunnel's mouths, cut out of the ground so the bore opens (terrain.json holes, even-odd by cell centre).
  const holePolygons = info.holes?.polygons ?? [];
  const inPolygon = (poly, x, z) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };
  const photoNear = draped(orthoNear, info.orthophoto.near), photoMid = draped(orthoMid, info.orthophoto.mid);
  const tile = (size, texels, origin, x, z, cut = false) => {
    const spacing = size / texels, heights = new Float32Array(texels * texels), tint = new Uint8Array(texels * texels * 4);
    const x0 = origin[0] + x * size, z0 = origin[1] + z * size;
    const cuts = cut
      ? holePolygons.filter((poly) => poly.some(([px, pz]) => px >= x0 - 20 && px <= x0 + size + 20 && pz >= z0 - 20 && pz <= z0 + size + 20))
      : [];
    const holes = cuts.length ? new Uint8Array(texels * texels * 4).fill(255) : undefined;
    const colour = [0, 0, 0];
    for (let j = 0; j < texels; j++)
      for (let i = 0; i < texels; i++) {
        const wx = origin[0] + x * size + i * spacing, wz = origin[1] + z * size + j * spacing, k = j * texels + i;
        heights[k] = height(wx, wz);
        // The summer orthophoto gives the far ground its colour; near the camera its 2 m pixels smear, and its real
        // buildings and roads are not the film's village, so the 2 m square takes 35 percent of it and the layers'
        // own detail shows; the coarser ground beyond takes 70 percent.
        if (photoNear(wx, wz, colour)) tint.set([colour[0], colour[1], colour[2], 90], k * 4);
        else if (photoMid(wx, wz, colour)) tint.set([colour[0], colour[1], colour[2], 180], k * 4);
        if (holes && cuts.some((poly) => inPolygon(poly, wx + spacing / 2, wz + spacing / 2))) holes[k * 4] = 0;
      }
    return { heights, weights: [groundWeights(heights, texels, spacing)], tint, ...(holes ? { holes } : {}) };
  };
  const origin = info.grids.near.origin;
  const farRing = terrainFar({
    scale: 8,
    tileTexels: 256,
    window: 12,
    load: async (x, z) => tile(512 * 8, 256, origin, x, z),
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
    weights: 1,
    tint: true,
    far: farRing,
    budget: 4 * 1024 * 1024,
    layers: LAYERS,
    patches: { size: 9, contrast: 0.55, warp: 0.6 },
    rock: { strata: 9, facets: 14, ledges: 0.5, relief: 0.45, slope: [32, 48] },
    roughness: 0.92,
    colors: (device) => layerArray(device, [...textures, snowCanvas()]),
    load: async (x, z) => {
      // Inside the near survey square the 2 m grid; elsewhere the far ring's coarser ground shows.
      const x0 = origin[0] + x * 512, z0 = origin[1] + z * 512;
      if (!near.inside(x0, z0) || !near.inside(x0 + 510, z0 + 510)) return null;
      return tile(512, NEAR_TEXELS, origin, x, z, true);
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
  const [trackData, terrainInfo, consist] = await Promise.all([
    json('valley/track-centreline.json'),
    json('valley/terrain/terrain.json'),
    // The Train lane's consist (vehicles, centres, bogies); a train copy from before it carries the first two-carriage
    // train, whose layout this is.
    fetch(asset('train/consist.json'), { method: 'HEAD', signal }).then((r) => (r.ok ? json('train/consist.json') : TWO_CARRIAGES)),
  ]);
  const centreA = consist.vehicles?.find((v) => v.node === 'CarA')?.centre_z;
  if (centreA === undefined) throw new Error('The train consist names no CarA');
  const VEHICLES = consist.vehicles.map((v) => ({
    name: v.node,
    offset: v.centre_z - centreA + CAR_A_OFFSET,
    half: v.bogie_centres_z[0] - v.centre_z,
    wheel: v.node === 'Loco' ? 0.47 : 0.35,
  }));
  const role = (name) => {
    const k = VEHICLES.findIndex((v) => v.name === name);
    if (k < 0) throw new Error(`The train consist names no ${name}`);
    return k;
  };
  // Car A, the carriages behind it to car B's saloon (car A's model space carries on through each gangway), car B.
  const A = role('CarA'), B = role('CarB');
  const walkCars = VEHICLES.slice(A, B + 1).map((v, i) => ({ k: A + i, name: v.name, z: v.offset - CAR_A_OFFSET }));
  const track = railway(trackData);
  for (let i = 0; i < 3; i++) engine.lighting.radiance[i] = sunColor[i];
  engine.lighting.direction.set([...sun, 3.4]);

  const [terrain, train, ...valleyModels] = await Promise.all([
    buildTerrain(engine, terrainInfo, signal),
    // The full Blender outputs: a 507 MB train with 71 maps up to 4K, so the download budget (and the decoded-images
    // budget, four times it) is raised for them.
    loadGLTF(engine, asset('train/train-lod0.glb'), { decoders: { instancing }, signal, maxDownloadBytes: 2 ** 31 }),
    ...VALLEY_FILES.map((name) =>
      loadGLTF(engine, asset(`valley/gltf/${name}.gltf`), { decoders: { instancing }, signal, maxDownloadBytes: 2 ** 31 }),
    ),
  ]);
  const valleyByName = Object.fromEntries(VALLEY_FILES.map((name, i) => [name, valleyModels[i]]));
  const { stream, height } = terrain;

  // ---- valley models: each `_lod0` / `_lod1` pair switches at 60 m (valley-manifest.json)
  const lods = [];
  for (const valley of valleyModels) for (const node of valley.nodes) {
    if (!node.name?.endsWith('_lod0')) continue;
    const base = node.name.slice(0, -5);
    const far = valley.nodes.find((n) => n.name === base + '_lod1');
    if (!far) continue;
    const b = getSceneBounds(engine, [node], { visibleOnly: false });
    lods.push({ near: node, far, min: b.min ?? [b[0], b[1], b[2]], max: b.max ?? [b[3], b[4], b[5]] });
  }
  const switchLods = (eye) => {
    for (const lod of lods) {
      let d = 0;
      for (let k = 0; k < 3; k++) d += Math.max(lod.min[k] - eye[k], 0, eye[k] - lod.max[k]) ** 2;
      const close = d < 60 * 60;
      lod.near.visible = close;
      lod.far.visible = !close;
    }
  };

  // ---- the train: three vehicles on their bogies, riding on their springs
  const named = (model) => new Map(model.nodes.filter((n) => n.name).map((n) => [n.name, n]));
  const trains = [train].map((model) => ({ model, nodes: named(model) }));
  const rest = new Map();
  // Each node's rest pose from the file (glTF translation and rotation), which the moving parts turn and slide from.
  for (const { model } of trains)
    for (const node of model.asset.doc.nodes ?? [])
      if (node.name && !rest.has(node.name))
        rest.set(node.name, { q: [...(node.rotation ?? [0, 0, 0, 1])], p: [...(node.translation ?? [0, 0, 0])] });
  const nodeRest = (name) => rest.get(name) ?? { q: [0, 0, 0, 1], p: [0, 0, 0] };

  // The track and consist for @margoengine/cinematic/rail: wheelsets on the rail heads, bogies on the wheelsets, bodies
  // riding on the bogies. Its distance is the curve's own length; the centreline's chainage (2 m a point) runs short
  // where survey pieces meet, so each run's chainages are read as distances once.
  const rails = new RailTrack({ points: trackData.centreline });
  const distanceOf = (chainage) => {
    const f = Math.min(Math.max(chainage / trackData.spacing, 0), rails.distances.length - 1.000001), i = Math.floor(f);
    return rails.distances[i] + (rails.distances[i + 1] - rails.distances[i]) * (f - i);
  };
  const railVehicles = VEHICLES.map((vehicle) => {
    // Axles and wheel radius from the model's wheelset nodes (bogie space: y on the axle, z along the bogie).
    const w1 = nodeRest(`${vehicle.name}_Bogie_F_Wheelset1`).p, w2 = nodeRest(`${vehicle.name}_Bogie_F_Wheelset2`).p;
    const centre = vehicle.offset - FRONT_BUFFER;
    return {
      bogies: [centre + vehicle.half, centre - vehicle.half],
      axles: w1[2] > w2[2] ? [w1[2], w2[2]] : [1.2, -1.2],
      wheelRadius: w1[1] > 0 ? w1[1] : vehicle.wheel,
      origin: centre,
    };
  });
  // The film's runs: shot 1 over the gorge viaduct, shot 2 past the forest edge, shots 3 and 4 into the train and
  // through the tunnel, shots 5 to 7 into the station and away. Built once the camera positions are known.
  const forestCamera = [-1087.39, 1311.83, 2091.69];
  const forestChainage = track.nearest(forestCamera[0], forestCamera[2]);
  const RUNS = [
    run(0, 830, 12),
    run(16, forestChainage - 12 * 4.6 + FRONT_BUFFER * 0, 12),
    run(28, 1070 - 17 * 34, 17),
    ARRIVAL,
    CROSSING,
    run(300, forestChainage - 7.2, 6),
    ...CHAPTER_RUNS,
  ];
  const runAt = (t) => RUNS.findLast((r) => t >= r.start) ?? RUNS[0];
  const consists = RUNS.map((r, i) => {
    const start = r.front(0), from = distanceOf(start);
    return new RailConsist({
      track: rails,
      vehicles: railVehicles,
      distance: (local) => from + r.front(local) - start,
      ride: { seed: 31 * i, rider: 'seated', ratedSpeed: 15 },
    });
  });

  const left = [0, 0, 0];
  const placeTrain = (t) => {
    const index = RUNS.indexOf(runAt(t)), consist = consists[index].at(t - RUNS[index].start);
    const frames = VEHICLES.map((vehicle, k) => {
      const ride = consist.vehicles[k].ride;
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
          placed.wheelsets[i].forEach((w, j) => set(nodes.get(`${vehicle.name}_Bogie_${end}_Wheelset${j + 1}`), w.local));
        });
      });
    }
    left[0] = frames[A].x[0];
    return frames;
  };

  // ---- moving parts: doors, a lowered drop window, curtains on the felt gravity, the sliding cup
  const turnAbout = (name, axis, angle, hinge) => {
    for (const { nodes } of trains) {
      const node = nodes.get(name);
      if (!node) continue;
      const { q, p } = nodeRest(name), r = axisQuaternion(axis, angle);
      node.setQuaternion(qmul(r, q));
      if (hinge) node.setPosition(addv(hinge, qrotate(r, sub(p, hinge))));
    }
  };
  const slide = (name, offset) => {
    for (const { nodes } of trains) {
      const node = nodes.get(name);
      if (node) node.setPosition(addv(nodeRest(name).p, offset));
    }
  };
  const curtainNames = [...rest.keys()].filter((n) => walkCars.some((c) => n.startsWith(c.name + '_Curtain_')) && /_Curtain_[LR]\d[ab]$/.test(n));
  // A curtain is a uniform drop swinging from its rod: a physical pendulum of equivalent length 2L/3. The drop is the
  // curtain mesh's height in the file (rod to hem), so a re-exported carriage cannot leave a stale number here.
  const curtainBox = curtainNames.length ? nodeBounds(train.asset.doc, curtainNames[0]) : null;
  const curtainLength = curtainBox ? (2 * (curtainBox.max[1] - curtainBox.min[1])) / 3 : 1;
  const curtains = new HangingStraps({ lengths: curtainLength, count: curtainNames.length, damping: 0.08 });
  curtains.settle([0, -9.80665, 0]);
  let lastStep = -1, cupSlide = 0, cupSpeed = 0;
  const swing = (t, ride) => {
    const dt = lastStep < 0 || t < lastStep || t - lastStep > 0.25 ? 0 : t - lastStep;
    if (dt > 0) {
      curtains.step(dt, Array.from(ride.gravity));
      // The cup on the folding table: it slides once the felt pull along the car beats porcelain on varnish
      // (static friction about 0.15, kinetic 0.12), and stops against the table's raised edge 9 cm on.
      const along = ride.gravity[2];
      if (cupSpeed !== 0 || Math.abs(along) > 0.15 * 9.80665) {
        const friction = -Math.sign(cupSpeed || along) * 0.12 * 9.80665;
        cupSpeed += (along + friction) * dt;
        if (Math.sign(cupSpeed) !== Math.sign(along) && Math.abs(along) < 0.15 * 9.80665) cupSpeed = 0;
        cupSlide = Math.min(0.09, Math.max(-0.02, cupSlide + cupSpeed * dt));
        if (cupSlide === 0.09 || cupSlide === -0.02) cupSpeed = 0;
      }
    } else if (t < lastStep || lastStep < 0) {
      curtains.settle(Array.from(ride.gravity));
      cupSlide = 0;
      cupSpeed = 0;
    }
    lastStep = t;
    curtainNames.forEach((name, i) => {
      const toward = curtains.angles[i * 2], side = curtains.angles[i * 2 + 1];
      const r = qmul(axisQuaternion([0, 0, 1], side), axisQuaternion([1, 0, 0], -toward));
      for (const { nodes } of trains) nodes.get(name)?.setQuaternion(qmul(r, nodeRest(name).q));
    });
    slide('CarA_TeaCup', [0, 0, cupSlide]);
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
  const [nearForest, farForest] = await Promise.all([densityMap(terrainInfo.forest.near), densityMap(terrainInfo.forest.mid)]);
  const groundOver = (bounds, resolution) =>
    TerrainHeightmap.attach(engine, (x, z) => height(x, z), {
      size: [bounds[2] - bounds[0], bounds[3] - bounds[1]],
      origin: [bounds[0], bounds[1]],
      resolution,
    });
  const forestGround = groundOver(nearForest.bounds, 1024), farGround = groundOver(farForest.bounds, 1024);
  const { coniferLevels, coniferSeasonLeaf, CONIFER_SPECIES, opennessBands, standOpenness } = await import('@margoengine/procedural/conifers');
  const geometryOf = (g) => new Geometry(g.positions, g.normals, g.indices);
  // The season: 1 March, so the larches stand bare (procedural/conifers coniferSeasonLeaf).
  const SEASON = 'winter';
  const treeParts = (species, age, seed, open = 0) => {
    const levels = coniferLevels(species, { age, seed, season: SEASON, open });
    const trunk = levels.trunk.map(geometryOf), canopy = levels.canopy.map(geometryOf);
    let reach = 0, top = 0, crown = Infinity, spread = 0;
    for (const g of [...levels.trunk, ...levels.canopy])
      for (let i = 0; i < g.positions.length; i += 3) reach = Math.max(reach, Math.hypot(g.positions[i], g.positions[i + 1], g.positions[i + 2]));
    for (const g of levels.canopy.slice(0, 1))
      for (let i = 0; i < g.positions.length; i += 3) {
        top = Math.max(top, g.positions[i + 1]);
        crown = Math.min(crown, g.positions[i + 1]);
        spread = Math.max(spread, Math.hypot(g.positions[i], g.positions[i + 2]));
      }
    const leaf = coniferSeasonLeaf(species, SEASON);
    // What the camera checks see of it: the stem, and the crown as a cylinder that stops most of the light through it
    // (a bare larch's twigs much less).
    const shape = { top, crown: Number.isFinite(crown) ? crown : top * 0.3, spread, opacity: leaf.foliage > 0.5 ? 0.85 : 0.35 };
    return { levels, trunk, canopy, reach, bark: CONIFER_SPECIES[species].bark, through: leaf.transmittance, shape };
  };
  const scatters = [];
  const plant = (parts, options) => {
    const { levels, trunk, canopy, reach, bark, through, shape } = parts;
    const stems = Scatter.attach(engine, trunk, { ...options, reach, material: new PbrMaterial({ color: [...bark], roughness: 0.92 }) });
    scatters.push({ scatter: stems, shape });
    if (levels.textures)
      Scatter.attach(engine, canopy, {
        ...options,
        reach,
        material: new PbrMaterial({ color: [1, 1, 1], roughness: 0.8, doubleSided: true }),
        textures: levels.textures,
        ...(through ? { leafTransmission: through } : {}),
        ...(levels.crown ? { crownLight: levels.crown } : {}),
      });
  };
  // The Central Alps' subalpine forest (@margoengine/biomes: the alps-subalpine preset's world and its placement graph,
  // alpsSubalpineGraph): montane Norway spruce on the valley sides, its narrow high form higher up, silver fir with it
  // on the shady slopes, European larch on the warm ones, Swiss stone pine towards the tree line and mountain pine in
  // the avalanche gullies. The survey's forest mask says where forest stands and how dense (measured, it holds the
  // clearings and the real tree line); the graph's elevation bands and aspect weights say which species make it up.
  // (The graph's own thermal gate is left out: the preset world's climate puts the tree line near 1,550 m on this
  // terrain, KB-BIOMES-ALPSTREELINE1, which would strip the measured forest above it.)
  const [{ BiomeWorld }, { alpsWorld }, { alpsSubalpineGraph }, { evaluateGraph }] = await Promise.all([
    import('@margoengine/biomes'),
    import('@margoengine/biomes/presets'),
    import('@margoengine/biomes/treeline'),
    import('@margoengine/biomes/graph'),
  ]);
  const TILE = 512, CELL = 4, SIDE = TILE / CELL;
  const forestWorld = await BiomeWorld.create({
    height: { field: (x, z) => height(x, z) },
    origin: nearForest.bounds.slice(0, 2),
    size: [4096, 4096],
    climate: alpsWorld.climate,
    biomes: alpsWorld.biomes,
    tileSize: TILE,
    resolution: CELL,
    regionResolution: 64,
    backend: 'cpu',
    workers: false,
    signal,
  });
  const graph = alpsSubalpineGraph({ seed: 46 });
  const OUTPUTS = ['spruce-band', 'high-band', 'larch-band', 'pine-band', 'warm-weight', 'cool-weight', 'mountain-pine'];
  const weights = Object.fromEntries(OUTPUTS.map((n) => [n, new Uint8Array(nearForest.width * nearForest.height)]));
  for (let tz = 0; tz < 4096 / TILE; tz++)
    for (let tx = 0; tx < 4096 / TILE; tx++) {
      const tile = await forestWorld.tile(tx, tz, { layers: ['height', 'slope', 'curvature', 'treeline'], signal });
      for (const name of OUTPUTS) {
        const mask = evaluateGraph(graph, name, tile), out = weights[name];
        // The survey mask's 4 m cells line up with the world's.
        for (let j = 0; j < SIDE; j++)
          for (let i = 0; i < SIDE; i++) {
            const x = tx * SIDE + i, z = tz * SIDE + j;
            if (x < nearForest.width && z < nearForest.height) out[z * nearForest.width + x] = mask[j * SIDE + i];
          }
      }
    }
  forestWorld[Symbol.dispose]?.();
  // Each species' share of a cell: its band, larch more on warm ground and stone pine on cool, mountain pine in the
  // gullies and over the tree line; silver fir takes up to 45 percent of the montane spruce's place on cool slopes.
  const w = (name, k) => weights[name][k] / 255;
  const cool = (k) => Math.max(0, (w('cool-weight', k) - 0.55) / 0.45);
  const RAW = {
    'norway-spruce': (k) => w('spruce-band', k) * (1 - 0.45 * cool(k)),
    'silver-fir': (k) => w('spruce-band', k) * 0.45 * cool(k),
    'norway-spruce-high': (k) => w('high-band', k),
    'european-larch': (k) => w('larch-band', k) * w('warm-weight', k),
    'swiss-stone-pine': (k) => w('pine-band', k) * w('cool-weight', k),
    'mountain-pine': (k) => w('mountain-pine', k),
  };
  const SPECIES = Object.fromEntries(
    Object.keys(RAW).map((name) => [
      name,
      (k) => {
        let sum = 0;
        for (const f of Object.values(RAW)) sum += f(k);
        return sum > 0 ? (255 * RAW[name](k)) / sum : 0;
      },
    ]),
  );
  // Each species' density map (the survey mask times its share), scaled so its densest cell is full.
  const speciesMap = (species) => {
    const weigh = SPECIES[species], data = new Uint8Array(nearForest.density.length);
    let sum = 0, peak = 1;
    const raw = new Float32Array(data.length);
    for (let k = 0; k < data.length; k++) {
      raw[k] = (nearForest.density[k] * weigh(k)) / 255;
      sum += raw[k];
      peak = Math.max(peak, raw[k]);
    }
    for (let k = 0; k < data.length; k++) data[k] = Math.round((raw[k] * 255) / peak);
    // Split by how open each tree grew (procedural/conifers standOpenness over the survey's whole forest cover): the
    // trees at the stand edges, the clearings and along the line keep their crowns down the stem, the interior's are
    // stand-grown; each band is planted with the tree built at its `open` (KB-LOOK-FLAGPOLE1).
    const textures = opennessBands(data, openness, OPEN_LEVELS).maps.map((band) => {
      const texture = gpu.createTexture({ size: [nearForest.width, nearForest.height], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      gpu.queue.writeTexture({ texture }, band, { bytesPerRow: nearForest.width }, [nearForest.width, nearForest.height]);
      speciesTextures.push(texture);
      return texture;
    });
    // Its stems: the candidates over the square times the map's mean, so all species together stand as the survey's.
    return { textures, candidates: (QUALITY.trees * peak) / 255, stems: sum };
  };
  const OPEN_LEVELS = [0, 0.5, 1];
  const openness = standOpenness(nearForest.density, nearForest.width, nearForest.height, {
    cell: (nearForest.bounds[2] - nearForest.bounds[0]) / nearForest.width,
  });
  const speciesTextures = [];
  // Ages inside each species: mature groups, old trees scattered, poles and saplings in the gaps and along the edges.
  const STANDS = [
    ['norway-spruce', [['mature', 0.55, { size: 38, cover: 0.72 }, [0.85, 1.2]], ['old', 0.15, { size: 70, cover: 0.45 }, [0.9, 1.15]], ['pole', 0.3, { size: 22, cover: 0.55 }, [0.8, 1.25]]]],
    ['silver-fir', [['mature', 0.7, { size: 30, cover: 0.5 }, [0.85, 1.2]], ['pole', 0.3, { size: 18, cover: 0.45 }, [0.7, 1.3]]]],
    ['norway-spruce-high', [['mature', 1, { size: 30, cover: 0.6 }, [0.85, 1.2]]]],
    ['european-larch', [['mature', 0.7, { size: 40, cover: 0.55 }, [0.85, 1.2]], ['sapling', 0.3, { size: 14, cover: 0.4 }, [0.6, 1.4]]]],
    ['swiss-stone-pine', [['mature', 1, { size: 26, cover: 0.5 }, [0.8, 1.2]]]],
    ['mountain-pine', [['mature', 1, { size: 12, cover: 0.6 }, [0.7, 1.3]]]],
  ];
  const nearCenter = [(nearForest.bounds[0] + nearForest.bounds[2]) / 2, 0, (nearForest.bounds[1] + nearForest.bounds[3]) / 2];
  const nearArea = [nearForest.bounds[2] - nearForest.bounds[0], nearForest.bounds[3] - nearForest.bounds[1]];
  STANDS.forEach(([species, ages], k) => {
    const { textures, candidates } = speciesMap(species);
    ages.forEach(([age, share, clumps, scale], a) => textures.forEach((texture, b) => {
      const count = Math.round(candidates * share);
      if (count < 1) return;
      plant(treeParts(species, age, 300 + k * 7 + a, OPEN_LEVELS[b]), {
        center: nearCenter,
        area: nearArea,
        bounds: nearForest.bounds,
        heightmap: () => forestGround.texture,
        densityMap: () => texture,
        // No tree where a camera stands: shot 1's hillside and the forest-edge camera's footing.
        clearings: [
          { center: [-1302, 2116], radius: 14, falloff: 10 },
          { center: [forestCamera[0], forestCamera[2]], radius: 4, falloff: 6 },
        ],
        ...(SIGHT_CORRIDORS.length ? { paths: SIGHT_CORRIDORS } : {}),
        count,
        seed: 4471 + k * 131 + a * 17 + b * 7919,
        clumps,
        lod: QUALITY.treeRings,
        lodFade: 4,
        scale,
        maxSlope: 44,
        sink: 0.12,
        wind: [0.6, 0.2, 0.2, 6.5],
        variation: { hue: 0.04, value: 0.25 },
      });
    }));
  });
  // Past the 4 km survey square the forests of the 8 m mask, as the imposters a far ring draws, out to 9 km: montane
  // spruce, the forest that holds those slopes.
  const farParts = treeParts('norway-spruce', 'mature', 977);
  plant(farParts, {
    center: [(farForest.bounds[0] + farForest.bounds[2]) / 2, 0, (farForest.bounds[1] + farForest.bounds[3]) / 2],
    area: [farForest.bounds[2] - farForest.bounds[0], farForest.bounds[3] - farForest.bounds[1]],
    bounds: farForest.bounds,
    heightmap: () => farGround.texture,
    densityMap: () => farForest.texture,
    exclusions: [nearForest.bounds],
    count: 1000000,
    seed: 9001,
    clumps: { size: 60, cover: 0.7 },
    lod: [1, 2, 9000],
    lodFade: 0,
    scale: [0.8, 1.3],
    maxSlope: 44,
    variation: { hue: 0.04, value: 0.25 },
  });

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
    // Late-winter turf: last year's cured grass, flattened by the snow, green only at the base.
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
      grass: { height: 0.22, width: 0.01, radius: 0.1, blades: 12, dry: 0.75, lean: 0.75, heightVariance: 0.5, segments: [5, 3, 1], tipBrown: 0.3, yellow: 0.25 },
    });
    Scatter.attach(
      engine,
      buildBoulder({ kind: 'boulder', position: [0, 0, 0], radius: 0.16, cliff: 0 }, { seed: 77 + i, cell: 0.05, embed: 0.3 }).geometry,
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
    );
  });

  // ---- the station frame (build_valley.py s2w): u along the track at chainage 3450, v to its left
  const stationAt = track.at(3450);
  const stationLeft = [stationAt.tangent[2], 0, -stationAt.tangent[0]];
  const s2w = (u, v, h) => {
    const p = addv(stationAt.position, addv(scale(norm([stationAt.tangent[0], 0, stationAt.tangent[2]]), u), scale(norm(stationLeft), v)));
    p[1] = h === undefined ? height(p[0], p[2]) : stationAt.position[1] + h;
    return p;
  };

  // ---- cameras
  // The passenger's eye from measured anthropometry (@margoengine/cinematic postureEye): a 1.72 m adult standing, 0.936
  // of stature (Drillis and Contini); seated on the carriages' benches, whose cushions are 0.38 m over the floor
  // (train-lod0.glb benchC and benchS), the seat plus 0.458 of stature (ANSUR II sitting eye height).
  const STATURE = 1.72, BENCH = 0.38;
  const EYE = postureEye({ stature: STATURE }); // standing eye above the floor, 1.61
  const CORRIDOR = 0.9; // the corridor's middle, car A's x
  const SEATED = postureEye({ posture: 'seated', stature: STATURE, seat: BENCH }); // seated eye above the floor, 1.17
  // A first-person lens: about a 32 mm on full frame (40 degrees high); the wider 55 degrees made the compartments look
  // small and the eye look down on them from high. A walk keeps a little more (45) for the corridor's sides.
  const SEEN = 40, WALKING = 45;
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
      for (let v = 0; v < positions.length; v += 3) positions.set(move([positions[v], positions[v + 1], positions[v + 2]]), v);
      return { positions, indices };
    });
  const wallsOf = (model, filter, floor, move) => {
    const out = [];
    for (const { positions, indices } of trianglesOf(model, filter, move)) for (const v of wallsFromTriangles(positions, indices, { floor })) out.push(v);
    return out;
  };
  // The walk's carriages in car A's model space (the model stands them in a straight line, as the consist).
  const carWalls = wallsOf(train, (n) => walkCars.some((c) => n.startsWith(c.name + '_')) && !MOVING.test(n), FLOOR, ([x, y, z]) => [x, y, z - centreA]);
  // Every walk must reach its end: a path planned into a wall, or through a gap narrower than the body, fails here.
  const reaches = (walk, end, what) => {
    const s = walk.at(walk.duration + 5), x = s.position[0] - s.bob[0], z = s.position[2] - s.bob[2];
    if (Math.hypot(x - end[0], z - end[1]) > 0.05) throw new RangeError(`The ${what} walk stops at ${x.toFixed(2)}, ${z.toFixed(2)}, short of ${end}`);
  };
  // A walker 1.72 m tall (eye 1.61 m over the floor) with 0.22 m of body round the eye, down the middle of the
  // corridor and the saloon's aisle.
  const WALKER = { stature: 1.72, radius: 0.22, walls: carWalls };
  const WALK_STARTS = [48, 63];
  // Walk 2: from the gangway behind car A through each compartment carriage between (its vestibule, its corridor at
  // x 0.9, its rear gangway), then down car B's aisle to a seat at the window end of a bench.
  const BZ = walkCars.at(-1).z;
  const walkTwo = [[0.0, -9.2]];
  for (const { z } of walkCars.slice(1, -1)) walkTwo.push([0.0, z + 7.86], [CORRIDOR, z + 6.96], [CORRIDOR, z - 6.8], [0.3, z - 8.0], [0.0, z - 9.2]);
  walkTwo.push([0.0, BZ + 2.76], [0.0, BZ - 2.74], [0.4, BZ - 3.84]);
  const walks = [
    new GaitCamera({ path: [[-0.62, 0.62], [0.2, 0.5], [CORRIDOR, 0.45], [CORRIDOR, -6.8], [0.3, -8.0], [0.0, -9.2]], ground: () => FLOOR, speed: 1.05, seed: 3, ...WALKER }),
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
    const zs = bodyZ[walks.indexOf(walk)], i = zs.findIndex((bz) => bz <= z + before);
    return start + (i < 0 ? walk.duration : i * 0.05);
  };
  // Each door on the walks: fully open half a second before the body is 1.2 m from it, shut 3 s after it is through.
  const doorOpen = (k, z) => {
    const open = reachesZ(walks[k], WALK_STARTS[k], z, 1.2), through = reachesZ(walks[k], WALK_STARTS[k], z, -0.6);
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
      return { position: carPoint(frames, [-0.62, FLOOR + SEATED, 0.62]), target: carPoint(frames, lerp3([0.4, FLOOR + 1.0, 2.2], [-3, FLOOR + 0.9, 3.5], look)), fov: SEEN };
    }
    if (t < 48) {
      // Standing up.
      const up = ease((t - 46) / 2);
      return { position: carPoint(frames, [-0.62 + 0.3 * up, FLOOR + mix(SEATED, EYE, up), 0.62]), target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]), fov: SEEN };
    }
    const k = t < WALK_STARTS[1] ? 0 : 1, walk = walks[k], local = t - WALK_STARTS[k];
    if (k === 1 && local > walk.duration + 0.2) {
      // Sitting down in car B's saloon and turning to the window.
      const down = ease((local - walk.duration - 0.2) / 2.2), out = ease((local - walk.duration - 1.5) / 4);
      const from = Array.from(walk.at(walk.duration).position);
      return {
        position: carPoint(frames, lerp3(from, seatB, down)),
        target: carPoint(frames, lerp3([0.55, FLOOR + 1.4, BZ - 6.24], [8, FLOOR - 0.6, BZ - 5.24], out)),
        fov: SEEN,
      };
    }
    const sample = walk.at(Math.max(0, local));
    return { position: carPoint(frames, Array.from(sample.position)), target: carPoint(frames, Array.from(sample.target)), fov: WALKING };
  };
  // Shot 5: in compartment 4 again, by the window, the cup on the table as the train brakes into the station.
  // Shot 6: up, out of the compartment, along the corridor to the front vestibule, down the steps onto the platform,
  // then the station, the fountain, the village path; the train leaves behind.
  const platformY = track.at(STOP - 22).position[1] + 0.35;
  let stationWalk = null;
  const prepareStation = (frames) => {
    if (stationWalk) return;
    const a = frames[A].ride;
    const toWorld = (p) => Array.from(a.toWorld(p));
    const inCar = [[-0.62, 0.62], [0.2, 0.5], [CORRIDOR, 0.45], [CORRIDOR, 7.2], [1.05, 7.9], [1.9, 7.9]].map(([x, z]) => {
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
        ...trianglesOf(train, (n) => n.startsWith('CarA_') && !MOVING.test(n), ([x, y, z]) => toWorld([x, y, z - centreA])),
        ...trianglesOf(valleyByName.station, () => true),
      ],
      { start: floorY, fallback: (x, z) => height(x, z) },
    );
    // On the platform the body meets car A where it stands (car B lies behind the walk) and the station.
    const world = [];
    for (let k = 0; k < carWalls.length; k += 4) {
      if (carWalls[k + 1] < -8.6 && carWalls[k + 3] < -8.6) continue;
      const w0 = toWorld([carWalls[k], FLOOR, carWalls[k + 1]]), w1 = toWorld([carWalls[k + 2], FLOOR, carWalls[k + 3]]);
      world.push(w0[0], w0[2], w1[0], w1[2]);
    }
    for (const v of wallsOf(valleyByName.station, () => true, platformY)) world.push(v);
    stationWalk = new GaitCamera({ path: [...inCar, ...outside], ground, speed: 1.15, seed: 11, stature: 1.72, radius: 0.22, walls: world });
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
      const [, position, target] = [0, spline(SHOT3.map(([k, p]) => [k, p]), t), spline(SHOT3.map(([k, , q]) => [k, q]), t)];
      return { position: carPoint(frames, position), target: carPoint(frames, target), fov: mix(42, 50, ramp(t, 34, 38)) };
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
    const from = s2w(-70, 60, 24), towards = s2w(160, -40, 6);
    return { position: from, target: lerp3(towards, Array.from(loco), 0.35), fov: 38 };
  };

  // ---- the History cut's named cameras (shots.md ids): each a moving shot at story time `t`, `u` seconds into its span
  // of the cut; `reach` is the sun shadows' distance it needs.
  const above = (p, clear) => [p[0], Math.max(p[1], height(p[0], p[2]) + clear), p[2]];
  // +1 when the ground falls away on a vehicle's +x side (its model space), else -1: the valley side.
  const valleySide = (ride) => {
    const a = ride.toWorld([30, 0, 0]), b = ride.toWorld([-30, 0, 0]);
    return height(a[0], a[2]) < height(b[0], b[2]) ? 1 : -1;
  };
  // Mid-viaduct: where the locomotive is at story 8 s, the track's level direction and the gorge's lower side.
  const VIADUCT = (() => {
    const run = runAt(8), at = track.at(run.front(8 - run.start));
    const p = Array.from(at.position), along = norm([at.tangent[0], 0, at.tangent[2]]), side = [-along[2], 0, along[0]];
    const low = (k) => height(p[0] + side[0] * 150 * k, p[2] + side[2] * 150 * k);
    return { p, along, side: low(1) < low(-1) ? side : scale(side, -1) };
  })();
  const onViaduct = (out, ahead, rise) =>
    addv(VIADUCT.p, addv(scale(VIADUCT.side, out), addv(scale(VIADUCT.along, ahead), [0, rise, 0])));
  // A point `out` metres off the line at chainage `c`, on its lower (valley) side, on the ground.
  const trackSide = (c, out) => {
    const at = track.at(c), p = Array.from(at.position), side = norm([-at.tangent[2], 0, at.tangent[0]]);
    const a = addv(p, scale(side, out)), b = addv(p, scale(side, -out)), q = height(a[0], a[2]) < height(b[0], b[2]) ? a : b;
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
    const c = centreOf(pattern), from = norm(sub(s2w(0, 0), c)), d = Math.max(distance * 0.6, distance - 0.6 * u);
    const p = addv(c, scale([from[0], 0, from[2]], d));
    // Aimed `lift` over the ground at the building, not at its bounds' centre, which a foundation can sink underground.
    return { position: [p[0], height(p[0], p[2]) + 1.6, p[2]], target: [c[0], Math.max(c[1] + lift - 2, height(c[0], c[2]) + lift), c[2]], fov: 45, reach: 200 };
  };
  const CAMERAS = {
    // Wide over the gorge (shot 1's push in).
    // In the cold open's crossing (story 200 to 253 s) the same push in, spread over the whole crossing.
    A1: (t, frames) => shot(Math.min(t >= 200 ? ((t - 200) * 16) / 53 : t, 15.99), frames),
    // Close along the arches: beside the viaduct below the deck, sliding by the span's own seconds.
    A2: (t, frames, u) => ({ position: above(onViaduct(45, -40 + 3 * u, -4), 3), target: onViaduct(0, -22 + 3 * u, -12), fov: 45, reach: 300 }),
    A2b: (t, frames, u) => ({ position: above(onViaduct(-30, 40 - 3 * u, -8), 3), target: onViaduct(0, 22 - 3 * u, -12), fov: 45, reach: 300 }),
    // Low at the forest edge (shot 2); chapter one's run (story 300 s on) opens on shot 2's 20th second, the train passing.
    A3: (t, frames) => shot(clamp(t >= 300 ? t - 280 : t, 16, 27.99), frames),
    // Broadside of car A from the valley side, tracking with it and drifting along the train.
    A4: (t, frames, u) => {
      const ride = frames[A].ride, s = valleySide(ride);
      return { position: above(Array.from(ride.toWorld([s * 32, 3.5, -2 + 0.8 * u])), 2), target: Array.from(ride.toWorld([0, 2.2, 0])), fov: 38, reach: 300 };
    },
    A4w: (t, frames, u) => {
      const ride = frames[A].ride, s = valleySide(ride);
      return { position: above(Array.from(ride.toWorld([s * 80, 18 - u, -10])), 5), target: Array.from(ride.toWorld([0, 2, 0])), fov: 32, reach: 600 };
    },
    // The locomotive's side close, its name plate, sliding back along it.
    A5: (t, frames, u) => {
      const ride = frames[0].ride, s = valleySide(ride);
      return { position: above(Array.from(ride.toWorld([s * 3.4, 2.6, 2.4 - 0.35 * u])), 0.8), target: Array.from(ride.toWorld([s * 1.4, 2.2, 0.4 - 0.35 * u])), fov: 34, reach: 60 };
    },
    // Car A's front bogie and wheel on the rail, low beside the track, tracking.
    A6: (t, frames, u) => {
      const ride = frames[A].ride, s = valleySide(ride);
      return { position: above(Array.from(ride.toWorld([s * 1.9, 0.6, 8.6 - 0.12 * u])), 0.25), target: Array.from(ride.toWorld([s * 0.75, 0.38, 6.9])), fov: 40, reach: 40 };
    },
    // A slow push down car B's front saloon (stopping short of its closed saloon door).
    A10: (t, frames, u) => ({ position: carPoint(frames, [0, FLOOR + EYE, BZ + 6.56 - 0.4 * u]), target: carPoint(frames, [0.1, FLOOR + 1.45, BZ - 8.24]), fov: SEEN, reach: 25 }),
    // Car B's rear saloon, a window seat on the valley side, looking out and ahead.
    A14: (t, frames, u) => {
      const s = valleySide(frames[B].ride);
      return { position: carPoint(frames, [s * 0.9, FLOOR + SEATED, BZ - 3.84]), target: carPoint(frames, [s * 6, FLOOR - 0.8, BZ + 1.16 + 0.15 * u]), fov: WALKING, reach: 25 };
    },
    // The valley from above the village, the train climbing away (shot 7).
    A22: (t, frames) => shot(Math.max(t, 170), frames),
    // Drone: rises out of the gorge as the whole train crosses the viaduct, on to the far hillside.
    B1: (t, frames) => {
      const k = clamp(t >= 200 ? (t - 200) / 53 : t / 16), loco = Array.from(frames[0].ride.origin);
      return { position: above(onViaduct(170 - 40 * k, -90 + 60 * k, -35 + 110 * k), 10), target: lerp3(addv(VIADUCT.p, [0, 5, 0]), loco, 0.6), fov: 42, reach: 800 };
    },
    // Low under an arch, looking up the pier to the deck, a slow tilt.
    B2: (t, frames, u) => {
      const q = onViaduct(16, 6, 0), base = [VIADUCT.p[0], height(VIADUCT.p[0], VIADUCT.p[2]) + 8, VIADUCT.p[2]];
      return { position: [q[0], height(q[0], q[2]) + 1.6, q[2]], target: lerp3(base, addv(VIADUCT.p, [0, 2, 0]), ease(u / 6)), fov: 55, reach: 300 };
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
      return { position, target: lerp3(addv(ahead, [0, -5 - 0.2 * u, 0]), carPoint(frames, [16, FLOOR - 9, 45]), 0.4), fov: 52, reach: 300 };
    },
    // High over the valley, the whole line, the train small.
    B10: (t, frames, u) => {
      const ride = frames[0].ride, s = valleySide(ride);
      return { position: above(Array.from(ride.toWorld([s * 260, 380, -350 + 4 * u])), 60), target: Array.from(ride.toWorld([0, 0, 60])), fov: 40, reach: 1500 };
    },
    // ---- the full cut's cameras (last-train-full.js CAMERA_WINDOWS): each moves by `u`, so any story moment of its
    // window serves; not yet seen on a render (the dev PC), so each needs its first look before the cut is judged.
    // The viaduct wide from down the gorge, a slow push and drift along the deck.
    A1b: (t, frames, u) => ({ position: above(onViaduct(200 - 2 * u, -40 + 1.5 * u, 30), 8), target: onViaduct(0, -10 + u, -18), fov: 32, reach: 800 }),
    // Close along the arches, sliding (A2's move by the span's own seconds).
    A2c: (t, frames, u) => ({ position: above(onViaduct(52, -55 + 3 * u, 2), 3), target: onViaduct(0, -37 + 3 * u, -12), fov: 45, reach: 300 }),
    // The drone rising out of the gorge over the viaduct (B1's rise by the span's own seconds, no train needed).
    B1b: (t, frames, u) => {
      const k = clamp(u / 12);
      return { position: above(onViaduct(150 - 30 * k, -70 + 40 * k, 15 + 35 * k), 70), target: addv(VIADUCT.p, [0, -20 + 15 * k, 0]), fov: 42, reach: 800 };
    },
    // Car A's corridor (x 0.9), a slow walk-pace push towards the vestibule.
    A8c: (t, frames, u) => ({ position: carPoint(frames, [CORRIDOR, FLOOR + EYE, 0.2 - 0.45 * u]), target: carPoint(frames, [CORRIDOR - 0.1, FLOOR + 1.45, -7.4]), fov: SEEN, reach: 25 }),
    // Compartment 4, seated across from the window (the braking shot's seat), the gaze drifting from the table out.
    A9: (t, frames, u) => ({
      position: carPoint(frames, [0.05 + 0.02 * u, FLOOR + SEATED, 0.15]),
      target: carPoint(frames, lerp3([-1.3, FLOOR + 0.95, 0.62], [-1.3, FLOOR + 1.3, 1.4], ease(u / 8))),
      fov: SEEN,
      reach: 25,
    }),
    // Car B's rear saloon, looking forward to its saloon door, a slow push.
    A10r: (t, frames, u) => ({ position: carPoint(frames, [0, FLOOR + EYE, BZ - 7.2 + 0.35 * u]), target: carPoint(frames, [-0.1, FLOOR + 1.4, BZ + 0.5]), fov: SEEN, reach: 25 }),
    // Compartment 4's window curtain, close, the cloth swaying with the ride.
    A11: (t, frames, u) => ({ position: carPoint(frames, [-0.55, FLOOR + 1.55, 0.2]), target: carPoint(frames, [-1.28, FLOOR + 1.7, 1.0 + 0.03 * u]), fov: 38, reach: 25 }),
    // The moquette of compartment 4's window seat, a macro creeping back along it.
    A12: (t, frames, u) => ({ position: carPoint(frames, [-0.2, FLOOR + 0.85, 1.3 - 0.03 * u]), target: carPoint(frames, [-0.62, FLOOR + 0.48, 0.62 - 0.02 * u]), fov: 35, reach: 25 }),
    // The table under compartment 4's window: the cup, the newspaper, the window bright.
    B13: (t, frames, u) => ({ position: carPoint(frames, [-0.45, FLOOR + 1.25, 0.3 + 0.03 * u]), target: carPoint(frames, [-1.25, FLOOR + 0.85, 0.62]), fov: 40, reach: 25 }),
    // By the line below the tunnel's lower portal (chainage 1070), the train coming on into it.
    B4: (t, frames, u) => {
      const by = trackSide(1070 - 45 + 0.5 * u, 9), portal = Array.from(track.at(1070).position), loco = Array.from(frames[0].ride.origin);
      return { position: above(addv(by, [0, 2, 0]), 2.5), target: lerp3(addv(portal, [0, 3, 0]), addv(loco, [0, 2, 0]), 0.5), fov: 40, reach: 300 };
    },
    // Beyond the upper portal (chainage 1555), looking back as the train bursts out into the light.
    B4x: (t, frames, u) => {
      const by = trackSide(1555 + 50 + 0.5 * u, 8), portal = Array.from(track.at(1555).position), loco = Array.from(frames[0].ride.origin);
      return { position: above(addv(by, [0, 2, 0]), 2.5), target: lerp3(addv(portal, [0, 3, 0]), addv(loco, [0, 2, 0]), 0.5), fov: 40, reach: 300 };
    },
    // Alongside the locomotive's roof: the pantograph on the contact wire, tracking.
    B5: (t, frames, u) => {
      const ride = frames[0].ride, s = valleySide(ride);
      return { position: Array.from(ride.toWorld([s * 2.6, 5.4, 3 - 0.3 * u])), target: Array.from(ride.toWorld([0, 4.7, 0.5])), fov: 38, reach: 60 };
    },
    // Low on the uphill side of the line, the slope and its retaining wall, the carriages running past.
    B7: (t, frames, u) => {
      const ride = frames[A].ride, s = -valleySide(ride);
      return { position: above(Array.from(ride.toWorld([s * 5.5, 2.2, 14 - 1.2 * u])), 1.6), target: Array.from(ride.toWorld([s * 9, 4.5, -22])), fov: 40, reach: 200 };
    },
    // A long lens on the snow of the peaks behind the gorge, a slow pan.
    B11: (t, frames, u) => {
      const along = norm(sub(SHOT1.target, SHOT1.position)), a = 0.004 * u, c = Math.cos(a), s = Math.sin(a);
      const d = [along[0] * c - along[2] * s, 0, along[0] * s + along[2] * c];
      return { position: SHOT1.position, target: addv(SHOT1.position, addv(scale(norm(d), 4000), [0, 900, 0])), fov: 12, reach: 1500 };
    },
    // On the platform ahead of the stop, the train drawing in.
    B12: (t, frames, u) => {
      const loco = Array.from(frames[0].ride.origin);
      return { position: s2w(30 - 0.3 * u, 3.6, 1.95), target: lerp3(s2w(-60, 0.5, 2), addv(loco, [0, 2, 0]), 0.5), fov: 40, reach: 300 };
    },
    // The chapel, the walk up to it.
    A18: (t, frames, u) => approach(/^chapel$/, 30, u, 4),
    // A chalet close.
    A19: (t, frames, u) => approach(/^chalet_14$/, 16, u, 2.5),
    // The platform's catenary masts and the line falling away down the valley.
    A20: (t, frames, u) => ({ position: s2w(-15 + 0.4 * u, 3.2, 1.95), target: addv(Array.from(track.at(STOP - 400).position), [0, -30, 0]), fov: 45, reach: 600 }),
  };
  for (const [name, list] of Object.entries(CUTS))
    for (const [, , camera] of list)
      if (camera && !CAMERAS[camera]) throw new RangeError(`The cut ${name} names a camera ${camera} the film does not have`);

  const cards = cutCards ? await (await import('./last-train-graphics.js')).houseCards(engine, cutCards, { signal }) : null;

  // ---- light: baked with Margo's solver (sky with its visibility and bounce light; the sun stays live with its
  // shadows), kept in files beside the assets (bakes/<tier>/) so the player decodes them and bakes nothing.
  const baking = new URLSearchParams(globalThis.location?.search ?? '').has('bake');
  const bakeModels = { ...valleyByName, train };
  const bakeManifest = baking ? null : await fetch(new URL('manifest.json', CACHE), { signal }).then((r) => (r.ok ? r.json() : null), () => null);
  const lit = [], carLight = [];
  if (bakeManifest)
    await Promise.all(
      bakeManifest.entries.map(async ({ model, file, primitives }) => {
        const response = await fetch(new URL(file, CACHE), { signal });
        if (!response.ok) throw new Error('Cannot load the bake ' + file);
        // The bake holds the bounce light; the live sky reaches each texel through what it sees (its sky visibility).
        const app = applyLightmap(bakeModels[model], decodeLightmap(await response.arrayBuffer()), { primitives, ambient: 'occlude' });
        lit.push(app);
        if (model === 'train') carLight.push(app);
      }),
    );
  /** Bakes the station, village, viaduct and tunnel structures and the carriage bodies; returns the files to keep. */
  const bake = async ({ passes = 1024, only } = {}) => {
    const [{ modelLightmapMeshes }, { GPULightmapBaker }, { denoiseMeshLightmap }, { encodeLightmap, lightmapFingerprint }] = await Promise.all([
      import('@margoengine/lightmap/mesh'),
      import('@margoengine/lightmap/gpu'),
      import('@margoengine/lightmap/denoise'),
      import('@margoengine/lightmap/apply'),
    ]);
    const density = 2;
    // The lane's hint (margo:lightmapSize), else about 2 texels a metre (4 on the film tier) over the mesh's area.
    const sizeOf = (model, node, mesh) => {
      const hint = model.asset.doc.nodes[node]?.extras?.['margo:lightmapSize'];
      if (hint) return Math.min(2048, hint * density);
      const p = mesh.positions, ix = mesh.indices;
      let area = 0;
      for (let t = 0; t < ix.length; t += 3) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        area += Math.hypot(...cross([p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]])) / 2;
      }
      return Math.min(2048, Math.max(128, 2 ** Math.ceil(Math.log2(Math.sqrt(area) * 2 * density))));
    };
    // The sky of a clear late-winter afternoon at 1.4 km as radiance in the engine light's units (zenith deep blue,
    // a paler horizon, snow and meadow below), and the sun whose bounce the bake keeps.
    const sky = { zenith: [0.1, 0.17, 0.32], horizon: [0.28, 0.31, 0.36], ground: [0.12, 0.12, 0.11] };
    const sunLight = { type: 'directional', direction: sun, color: sunColor, intensity: 3.4 };
    const ground = (cx, cz, half, step) => {
      const n = Math.round((2 * half) / step) + 1, positions = new Float32Array(n * n * 3), indices = new Uint32Array((n - 1) * (n - 1) * 6);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const x = cx - half + i * step, z = cz - half + j * step;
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
    const files = {}, entries = [];
    for (const [key, pattern, extra] of jobs) {
      const model = bakeModels[key], meshes = modelLightmapMeshes(model, (name) => pattern.test(name) && (!only || only.test(name)));
      for (const target of meshes) {
        if (target.instances) continue;
        const box = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = 0; i < target.mesh.positions.length; i += 3) {
          box[0] = Math.min(box[0], target.mesh.positions[i]);
          box[1] = Math.min(box[1], target.mesh.positions[i + 2]);
          box[2] = Math.max(box[2], target.mesh.positions[i]);
          box[3] = Math.max(box[3], target.mesh.positions[i + 2]);
        }
        const cx = (box[0] + box[2]) / 2, cz = (box[1] + box[3]) / 2, half = Math.max(box[2] - box[0], box[3] - box[1]) / 2 + 60;
        // Everything else of the model shades the target (of the train: the target's own vehicle, its fittings
        // instanced too: seats, racks, tables), each copy where it stands, so the floor darkens under the benches and
        // the walls round the racks. The other six vehicles of the consist would only shade it through its end doors.
        const everything = modelLightmapMeshes(model, (name) => name !== target.name && (key === 'train' ? name.startsWith(target.name.split('_')[0] + '_') : true));
        // Near the target only (300 m round it): the rest of the valley is too far to shade or bounce onto it.
        const near = (o) => {
          const p = o.instances ?? o.mesh.positions, step = o.instances ? 16 : 3, at = o.instances ? 12 : 0;
          for (let i = at; i < p.length; i += step) if (Math.abs(p[i] - cx) < half + 300 && Math.abs(p[i + 2] - cz) < half + 300) return true;
          return false;
        };
        const occluders = [];
        for (const o of everything.filter((o) => key === 'train' || near(o))) {
          if (!o.instances) {
            occluders.push({ positions: o.mesh.positions, indices: o.mesh.indices, albedo: [0.45, 0.42, 0.38] });
            continue;
          }
          occluders.push({ ...expandInstances(o.mesh.positions, o.mesh.indices, o.instances), albedo: [0.4, 0.36, 0.32] });
        }
        // The valley's structures stand on the measured ground; a carriage stands on ballast 1 m under its floor.
        if (key !== 'train') occluders.push(ground(cx, cz, Math.min(half, 260), half > 120 ? 8 : 4));
        else occluders.push({ positions: new Float32Array([-3, -0.1, -60, 3, -0.1, -60, 3, -0.1, 30, -3, -0.1, 30]), indices: new Uint32Array([0, 2, 1, 0, 3, 2]), albedo: [0.25, 0.24, 0.22] });
        const width = sizeOf(model, target.node, target.mesh);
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
    return { files, manifest: { tier: TIER, made: 'last-train.js bake (GPULightmapBaker: bounce light of the sun and sky, 3 bounces, sky visibility over 60 m, denoised)', entries } };
  };

  // An asset explainer in the valley: its assets placed on our viaduct, line or slopes, its own camera; the train only
  // when it has a story time for it (C20), else kept away.
  const explainer = VALLEY_EXPLAINER ? await mountExplainer(engine, VALLEY_EXPLAINER, { height, track, s2w, onViaduct, valleyByName }, { signal }) : null;
  const trainShown = (time) => !(explainer && !explainer.story) && time < FREE;
  train.root.visible = trainShown(explainer?.story?.(0) ?? 0);
  const occlusion = new GTAO({ radius: 0.6, slices: 4, steps: QUALITY.gtaoSteps });
  for (const model of [train, ...valleyModels, ...(explainer?.models ?? [])]) occlusion.add(model);
  let aerial = null;

  // ---- the camera QA (?qa=1): each frame, the view of the frame before it against the trees that frame culled (the
  // stems' instances read back, each a trunk and a crown cylinder) and the measured ground, by sightClearance of
  // @margoengine/cameras. The subject: the vehicle the camera looks at (within 15 m of its aim), else what it aims at.
  const INSIDE_CAMERAS = new Set(['A7', 'A8', 'A8c', 'A9', 'A9s', 'A10', 'A10r', 'A11', 'A12', 'A13', 'A14', 'A14s', 'A15', 'B13']);
  const qaResults = [];
  let qaLast = null;
  const { sightClearance, thinFromMesh } = QA ? await import('@margoengine/cameras/clearance') : {};
  const { readScatter } = QA ? await import('@margoengine/scatter/read') : {};
  // The line's catenary masts and poles as thin occluders: each instance's post from its foot to its top, and its boom
  // from the top out to its farthest point.
  const thinAll = [];
  if (QA)
    for (const { mesh, instances } of modelLightmapMeshes(valleyByName.line, (n) => /_(masts|poles)$/.test(n))) {
      const { positions } = expandInstances(mesh.positions, mesh.indices, instances), size = mesh.positions.length;
      for (let at = 0; at < positions.length; at += size) {
        const p = positions.subarray(at, at + size);
        let low = Infinity, high = -Infinity;
        for (let v = 1; v < p.length; v += 3) (low = Math.min(low, p[v])), (high = Math.max(high, p[v]));
        let bx = 0, bz = 0, n = 0;
        for (let v = 0; v < p.length; v += 3) if (p[v + 1] < low + 0.5) (bx += p[v]), (bz += p[v + 2]), n++;
        if (!n || high - low < 1) continue;
        (bx /= n), (bz /= n);
        thinAll.push({ a: [bx, low, bz], b: [bx, high, bz], radius: 0.15 });
        let far = null, reachOut = 0.5;
        for (let v = 0; v < p.length; v += 3)
          if (p[v + 1] > high - 1.5) {
            const out = Math.hypot(p[v] - bx, p[v + 2] - bz);
            if (out > reachOut) (reachOut = out), (far = [p[v], p[v + 1], p[v + 2]]);
          }
        if (far) thinAll.push({ a: [bx, high - 0.3, bz], b: far, radius: 0.08 });
      }
    }
  // And the whole catenary's wires (contact and messenger wires, droppers, span wires) from their own meshes.
  if (QA)
    for (const { mesh, instances } of modelLightmapMeshes(valleyByName.line, (n) => /_wires$/.test(n))) {
      const { positions, indices } = expandInstances(mesh.positions, mesh.indices, instances);
      for (const c of thinFromMesh(positions, indices, { maxRadius: 0.1 })) thinAll.push(c);
    }
  const measure = async ({ local, time, camera, tunnel, view, frames, live }, reads) => {
    const target = view.target, eye = view.position;
    let subject = null, best = 8;
    for (const f of frames) {
      const o = Array.from(f.ride.origin), d = Math.hypot(o[0] - target[0], o[1] + 2 - target[1], o[2] - target[2]);
      if (d < best && Math.hypot(o[0] - eye[0], o[2] - eye[2]) > 20) (best = d), (subject = { centre: o, width: 14, height: 4.2, what: f.vehicle.name });
    }
    // What it aims at: a box about the aim itself, as big as a third of the distance (at most 10 m by 4 m), so a close
    // detail is a small box the frame holds.
    const reach = 0.3 * Math.hypot(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]), tall = Math.min(4, reach);
    subject ??= { centre: [target[0], target[1] - tall / 2, target[2]], width: Math.min(10, reach), height: tall, what: 'aim' };
    const occluders = [];
    for (const [i, { shape }] of scatters.entries()) {
      const { rings } = await reads[i];
      for (const ring of rings.slice(0, 2))
        for (let k = 0; k < ring.transforms.length; k += 16) {
          const m = ring.transforms, x = m[k + 12], y = m[k + 13], z = m[k + 14], sc = Math.hypot(m[k], m[k + 1], m[k + 2]);
          if (Math.hypot(x - eye[0], z - eye[2]) > 700) continue;
          occluders.push({ x, z, bottom: y - 0.5, top: y + shape.top * sc, radius: Math.max(0.12, 0.012 * shape.top * sc) });
          occluders.push({ x, z, bottom: y + shape.crown * sc, top: y + shape.top * sc, radius: Math.max(0.3, 0.75 * shape.spread * sc), opacity: shape.opacity });
        }
    }
    const inside = (camera ?? STORY_INSIDE(time)) && INSIDE_CAMERAS.has(camera ?? STORY_INSIDE(time));
    const c = sightClearance(
      { position: eye, target, fov: view.fov, aspect: 16 / 9, subject: { centre: subject.centre, width: subject.width, height: subject.height } },
      inside ? {} : { ground: height, occluders, thin: thinAll.filter((c) => Math.min(Math.hypot(c.a[0] - eye[0], c.a[2] - eye[2]), Math.hypot(c.b[0] - eye[0], c.b[2] - eye[2])) < 80) },
      inside ? { onScreen: 0, height: -Infinity } : { onScreen: 0.6 },
    );
    const r = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v === Infinity ? null : v);
    return { local: r(local), time: r(time), camera: camera ?? 'story', aim: subject.what, eye: eye.map(r), target: target.map(r), drawnEye: Array.from(live.position, r),
      // The lighting the shot means (frameTone's intent): the tunnel lit by the carriage lamps, else the afternoon.
      intent: tunnel > 0.5 ? 'interior-lit' : inside ? null : 'day', inside: !!inside, trees: occluders.length / 2, ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === 'number' ? r(v) : v])) };
  };
  // The story's own camera inside the train: compartment, corridor, saloon and the braking seat.
  const STORY_INSIDE = (t) => (t >= 28 && t < 38 ? 'A7' : t >= 38 && t < 116 ? 'A8' : null);
  const cues = [];
  return {
    models: [...valleyModels, train, ...(explainer?.models ?? [])],
    effects: [occlusion],
    cues,
    post(stack) {
      aerial = AerialPerspective.attach(engine, { sky, depth: () => stack.depthTexture, maxDistance: 60000 });
      clouds.options.depth = () => stack.depthTexture;
    },
    ready: stream.ready(),
    apply(local) {
      const { time, camera, u } = explainer ? { time: explainer.story?.(local) ?? 8, camera: null, u: local } : spanAt(local);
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
      // The tunnel (chainage 1070 to 1555) on whichever run the train is on; the lamps come on as it closes over.
      const on = runAt(time), front = on.front(time - on.start);
      const tunnel = smoothstep(1060, 1085, front) * (1 - smoothstep(1560, 1600, front - 47));
      // The carriage's baked sky bounce and its live sky go dark as the tunnel closes over it.
      for (const app of carLight) app.intensity = app.ambient = 1 - tunnel;
      // Sun shadows reach as far as each shot needs: inside the car the four cascades share 25 m, so the window patches
      // on the seats and the runner are sharp; on the platform 120 m; the wide shots 800 m.
      const view = explainer ? explainer.apply(local, frames) : camera ? CAMERAS[camera](time, frames, u) : shot(time, frames);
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
              intensity: 2.2 * tunnel,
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
          qaResults.push(measure(qaLast, scatters.map(({ scatter }) => readScatter(engine, scatter, { rings: [0, 1] }))));
        qaLast = QA.has(Math.round(local * 1000) / 1000)
          ? { local, time, camera, tunnel, view: { ...view, position: [...view.position], target: [...view.target] }, live: view, frames: frames.map((f) => ({ vehicle: f.vehicle, ride: { origin: Float64Array.from(f.ride.origin) } })) }
          : null;
      }
      return view;
    },
    inspection: { qaReport: () => Promise.all(qaResults), track, runs: RUNS, frontAt: (t) => runAt(t).front(t - runAt(t).start), s2w, height, bake, baked: lit.length },
    dispose() {
      for (const app of lit) app.dispose();
      nearForest.texture.destroy();
      farForest.texture.destroy();
      for (const texture of speciesTextures) texture.destroy();
    },
  };
}
