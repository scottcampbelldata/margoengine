// Last Train: a classic metre-gauge train in the Swiss Alps on a clear late-winter afternoon (examples/showcase-films/
// last-tram-2-plan.md). The valley is real measured elevation (swisstopo swissALTI3D and swissALTIRegio, SWISSIMAGE
// colour); the line, the village, the station and the train are original (asset library last-tram-2/, the Train and
// Valley lanes' Blender exports). Every picture is Margo's.
import { Geometry, PbrMaterial } from '@margoengine/core';
import { VehicleRide } from '@margoengine/cinematic/ride';
import { GaitCamera, wallsFromTriangles } from '@margoengine/cinematic/gait';
import { modelLightmapMeshes } from '@margoengine/lightmap/mesh';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { instancing } from '@margoengine/gltf/pbr-instancing';
import { getSceneBounds } from '@margoengine/gltf/scene';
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
 * Cuts: an edit as spans of the story clock, played back to back (`?cut=<name>`). preview-01 is the first rough look
 * Scott asked for (2026-12-01): the cold open's pictures as far as the scene goes, cuts every 6 to 12 s.
 */
export const CUTS = {
  'preview-01': [
    [0, 12], // A1: the train crossing the gorge viaduct, wide
    [18, 26], // A3: low at the forest edge, the locomotive, then the wheels and bogies passing
    [49, 57], // A8: the corridor walk
    [64, 71], // A13: the tunnel, the lamps on
    [92, 100], // A14 / B3: the window seat over the valley
    [131, 139], // A16: the platform, the train standing
  ],
};
const query = new URLSearchParams(globalThis.location?.search ?? '');
const chosen = SHOT_LIBRARY.find((shot) => shot.name === query.get('shot'));
const cut = CUTS[query.get('cut')] ?? (chosen ? [[chosen.from, chosen.to]] : null);
/** Seconds of story clock before the picked shot (0 for the whole sequence). */
export const SHOT_START = cut?.[0][0] ?? 0;
/** Whether the page renders one shot or a cut (no end card). */
export const SINGLE_SHOT = !!cut;
export const DURATION = cut ? cut.reduce((sum, [a, b]) => sum + b - a, 0) : SHOT_LIBRARY.at(-1).to;
/** The story clock at `local` seconds of the page: through the cut's spans, else straight. */
export function storyTime(local) {
  if (!cut) return local;
  let t = local;
  for (const [a, b] of cut) {
    if (t < b - a) return a + t;
    t -= b - a;
  }
  return cut.at(-1)[1];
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
  bakes: 'showcase-films/last-tram-2/bakes/film',
};
const LIBRARY = new URL('/asset-library/', globalThis.location?.href ?? 'http://localhost/');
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

/** Quaternion [x, y, z, w] of the rotation whose columns are the unit axes x, y, z. */
function basisQuaternion(x, y, z) {
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    return [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  }
  if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  }
  if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
}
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
function railway(data) {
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
const FRONT_BUFFER = 6.53; // locomotive centre to its buffer head (build_train.py PITCH_LOCO_A)
const VEHICLES = [
  { name: 'Loco', offset: 0, half: 3.6, wheel: 0.47 },
  { name: 'CarA', offset: -15.41, half: 6, wheel: 0.35 },
  { name: 'CarB', offset: -33.17, half: 6, wheel: 0.35 },
];
const CAR_PITCH = 17.76; // CarA to CarB centres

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
  const signal = AbortSignal.timeout(180000);
  const json = async (path) => {
    const response = await fetch(asset(path), { signal });
    if (!response.ok) throw new Error('Cannot load ' + path);
    return response.json();
  };
  const [trackData, terrainInfo] = await Promise.all([
    json('valley/track-centreline.json'),
    json('valley/terrain/terrain.json'),
  ]);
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

  const poseOf = (vehicle, front) => {
    const c = front - FRONT_BUFFER + vehicle.offset;
    const f = track.at(c + vehicle.half).position, r = track.at(c - vehicle.half).position;
    return { position: lerp3(f, r, 0.5), forward: sub(f, r), up: [0, 1, 0] };
  };
  // The film's runs: shot 1 over the gorge viaduct, shot 2 past the forest edge, shots 3 and 4 into the train and
  // through the tunnel, shots 5 to 7 into the station and away. Built once the camera positions are known.
  const forestCamera = [-1087.39, 1311.83, 2091.69];
  const forestChainage = track.nearest(forestCamera[0], forestCamera[2]);
  const RUNS = [
    run(0, 830, 12),
    run(16, forestChainage - 12 * 4.6 + FRONT_BUFFER * 0, 12),
    run(28, 1070 - 17 * 34, 17),
    ARRIVAL,
  ];
  const runAt = (t) => RUNS.findLast((r) => t >= r.start) ?? RUNS[0];
  const rides = RUNS.map((r, i) =>
    VEHICLES.map(
      (vehicle, k) =>
        new VehicleRide({ vehicle: (local) => poseOf(vehicle, r.front(local)), seed: 31 * i + k, rider: 'seated', ratedSpeed: 15 }),
    ),
  );

  const left = [0, 0, 0];
  const placeTrain = (t) => {
    const index = RUNS.indexOf(runAt(t)), r = RUNS[index], local = t - r.start, front = r.front(local);
    const frames = VEHICLES.map((vehicle, k) => {
      const ride = rides[index][k].at(local);
      const x = [-ride.right[0], -ride.right[1], -ride.right[2]];
      const q = basisQuaternion(x, Array.from(ride.up), Array.from(ride.forward));
      const c = front - FRONT_BUFFER + vehicle.offset;
      return { vehicle, ride, q, x, c };
    });
    for (const { nodes, model } of trains) {
      if (!model.root.visible) continue;
      for (const { vehicle, ride, q, x, c } of frames) {
        const body = nodes.get(vehicle.name);
        body?.setPosition(Array.from(ride.origin)).setQuaternion(q);
        for (const end of ['F', 'R']) {
          const bogie = nodes.get(`${vehicle.name}_Bogie_${end}`);
          if (!bogie) continue;
          // The bogie turns under the body to the track's tangent at its pivot.
          const tangent = track.at(c + (end === 'F' ? vehicle.half : -vehicle.half)).tangent;
          const yaw = Math.atan2(dot(tangent, x), dot(tangent, Array.from(ride.forward)));
          bogie.setQuaternion(axisQuaternion([0, 1, 0], yaw));
          for (const w of ['1', '2']) nodes.get(`${vehicle.name}_Bogie_${end}_Wheelset${w}`)?.setQuaternion(axisQuaternion([1, 0, 0], c / vehicle.wheel));
        }
      }
    }
    left[0] = frames[1].x[0];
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
  const curtainNames = [...rest.keys()].filter((n) => /^Car[AB]_Curtain_[LR]\d[ab]$/.test(n));
  // A curtain is a uniform 0.93 m drop swinging from its rod: a physical pendulum of equivalent length 2L/3.
  const curtainLength = (2 * 0.93) / 3;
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
  for (const car of [1, 2]) for (let z = -6; z <= 6.01; z += 2.4) lampPoints.push([car, [0.45, 2.75, z]]);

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
    return { texture, bounds };
  };
  const [nearForest, farForest] = await Promise.all([densityMap(terrainInfo.forest.near), densityMap(terrainInfo.forest.mid)]);
  const groundOver = (bounds, resolution) =>
    TerrainHeightmap.attach(engine, (x, z) => height(x, z), {
      size: [bounds[2] - bounds[0], bounds[3] - bounds[1]],
      origin: [bounds[0], bounds[1]],
      resolution,
    });
  const forestGround = groundOver(nearForest.bounds, 1024), farGround = groundOver(farForest.bounds, 1024);
  const { coniferLevels, CONIFER_SPECIES } = await import('@margoengine/procedural/conifers');
  const geometryOf = (g) => new Geometry(g.positions, g.normals, g.indices);
  const treeParts = (species, age, seed) => {
    const levels = coniferLevels(species, { age, seed });
    const trunk = levels.trunk.map(geometryOf), canopy = levels.canopy.map(geometryOf);
    let reach = 0;
    for (const g of [...levels.trunk, ...levels.canopy])
      for (let i = 0; i < g.positions.length; i += 3) reach = Math.max(reach, Math.hypot(g.positions[i], g.positions[i + 1], g.positions[i + 2]));
    return { levels, trunk, canopy, reach, bark: CONIFER_SPECIES[species].bark, through: CONIFER_SPECIES[species].transmittance };
  };
  const plant = (parts, options) => {
    const { levels, trunk, canopy, reach, bark, through } = parts;
    Scatter.attach(engine, trunk, { ...options, reach, material: new PbrMaterial({ color: [...bark], roughness: 0.92 }) });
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
  // Share of the stems, ages and stand patterns: mature spruce in big groups, old ones scattered, poles and saplings
  // in the gaps and along the edges, silver fir mixed in on the shadier slopes.
  const STANDS = [
    ['douglas-fir', 'mature', 0.34, { size: 38, cover: 0.72 }, [0.85, 1.2]],
    ['douglas-fir', 'old', 0.1, { size: 70, cover: 0.45 }, [0.9, 1.15]],
    ['douglas-fir', 'pole', 0.2, { size: 22, cover: 0.55 }, [0.8, 1.25]],
    ['grand-fir', 'mature', 0.18, { size: 30, cover: 0.5 }, [0.85, 1.2]],
    ['grand-fir', 'sapling', 0.18, { size: 14, cover: 0.4 }, [0.6, 1.4]],
  ];
  const nearCenter = [(nearForest.bounds[0] + nearForest.bounds[2]) / 2, 0, (nearForest.bounds[1] + nearForest.bounds[3]) / 2];
  const nearArea = [nearForest.bounds[2] - nearForest.bounds[0], nearForest.bounds[3] - nearForest.bounds[1]];
  STANDS.forEach(([species, age, share, clumps, scale], k) =>
    plant(treeParts(species, age, 300 + k), {
      center: nearCenter,
      area: nearArea,
      bounds: nearForest.bounds,
      heightmap: () => forestGround.texture,
      densityMap: () => nearForest.texture,
      // No tree where a camera stands: shot 1's hillside and the forest-edge camera's footing.
      clearings: [
        { center: [-1302, 2116], radius: 14, falloff: 10 },
        { center: [forestCamera[0], forestCamera[2]], radius: 4, falloff: 6 },
      ],
      count: Math.round(QUALITY.trees * share),
      seed: 4471 + k * 131,
      clumps,
      lod: QUALITY.treeRings,
      lodFade: 4,
      scale,
      maxSlope: 44,
      sink: 0.12,
      wind: [0.6, 0.2, 0.2, 6.5],
      variation: { hue: 0.04, value: 0.25 },
    }),
  );
  // Past the 4 km survey square the forests of the 8 m mask, as the imposters a far ring draws, out to 9 km.
  const farParts = treeParts('douglas-fir', 'mature', 977);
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
  const EYE = 1.61; // standing eye above the floor (stature 1.72)
  const CORRIDOR = 0.9; // the corridor's middle, car A's x
  const SEATED = 1.2; // seated eye above the floor
  const FLOOR = 1.05;
  const carPoint = (frames, local) => {
    // CarA's model space, carried on into CarB past the gangway (CarB = CarA's z - 17.76).
    const into = smoothstep(-8.9, -8.3, -local[2] - 0.0) * 0;
    const inB = local[2] < -8.6;
    const ride = frames[inB ? 2 : 1].ride;
    return Array.from(ride.toWorld(inB ? [local[0], local[1], local[2] + CAR_PITCH] : local)) ?? into;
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
  const wallsOf = (model, filter, floor, move = (q) => q) => {
    const out = [];
    for (const { mesh, instances } of modelLightmapMeshes(model, filter)) {
      const { positions, indices } = mesh, copies = instances ? instances.length / 16 : 1;
      const points = new Float64Array(positions.length * copies), all = new Uint32Array(indices.length * copies);
      for (let k = 0; k < copies; k++) {
        const m = instances?.subarray(k * 16, k * 16 + 16);
        for (let v = 0; v < positions.length; v += 3) {
          const [x, y, z] = [positions[v], positions[v + 1], positions[v + 2]];
          const q = m ? [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]] : [x, y, z];
          points.set(move(q), k * positions.length + v);
        }
        for (let t = 0; t < indices.length; t++) all[k * indices.length + t] = indices[t] + (k * positions.length) / 3;
      }
      for (const v of wallsFromTriangles(points, all, { floor })) out.push(v);
    }
    return out;
  };
  // Car A stands 15.41 m behind the model's origin (the locomotive's); car B follows in the same frame.
  const carWalls = wallsOf(train, (n) => /^Car[AB]/.test(n) && !MOVING.test(n), FLOOR, ([x, y, z]) => [x, y, z + 15.41]);
  // Every walk must reach its end: a path planned into a wall, or through a gap narrower than the body, fails here.
  const reaches = (walk, end, what) => {
    const s = walk.at(walk.duration + 5), x = s.position[0] - s.bob[0], z = s.position[2] - s.bob[2];
    if (Math.hypot(x - end[0], z - end[1]) > 0.05) throw new RangeError(`The ${what} walk stops at ${x.toFixed(2)}, ${z.toFixed(2)}, short of ${end}`);
  };
  // A walker 1.72 m tall (eye 1.61 m over the floor) with 0.22 m of body round the eye, down the middle of the
  // corridor and the saloon's aisle.
  const WALKER = { stature: 1.72, radius: 0.22, walls: carWalls };
  const walks = [
    new GaitCamera({ path: [[-0.62, 0.62], [0.2, 0.5], [CORRIDOR, 0.45], [CORRIDOR, -6.8], [0.3, -8.0], [0.0, -9.2]], ground: () => FLOOR, speed: 1.05, seed: 3, ...WALKER }),
    new GaitCamera({ path: [[0.0, -9.2], [0.0, -15.0], [0.0, -20.5], [0.4, -21.6]], ground: () => FLOOR, speed: 1.0, seed: 5, ...WALKER }),
  ];
  reaches(walks[0], [0.0, -9.2], 'corridor');
  reaches(walks[1], [0.4, -21.6], 'saloon');
  const WALK_STARTS = [48, 63];
  // In car B's saloon, on the aisle end of a bench, the window and the valley below it the subject.
  const seatB = [0.05, FLOOR + SEATED, -21.6];
  const firstPerson = (t, frames) => {
    if (t < 46) {
      // Seated by the open window of compartment 4, looking out and forward.
      const look = ramp(t, 38, 45);
      return { position: carPoint(frames, [-0.62, FLOOR + SEATED, 0.62]), target: carPoint(frames, lerp3([0.4, FLOOR + 1.0, 2.2], [-3, FLOOR + 0.9, 3.5], look)), fov: 55 };
    }
    if (t < 48) {
      // Standing up.
      const up = ease((t - 46) / 2);
      return { position: carPoint(frames, [-0.62 + 0.3 * up, FLOOR + mix(SEATED, EYE, up), 0.62]), target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]), fov: 55 };
    }
    const k = t < WALK_STARTS[1] ? 0 : 1, walk = walks[k], local = t - WALK_STARTS[k];
    if (k === 1 && local > walk.duration + 0.2) {
      // Sitting down in car B's saloon and turning to the window.
      const down = ease((local - walk.duration - 0.2) / 2.2), out = ease((local - walk.duration - 1.5) / 4);
      const from = Array.from(walk.at(walk.duration).position);
      return {
        position: carPoint(frames, lerp3(from, seatB, down)),
        target: carPoint(frames, lerp3([0.55, FLOOR + 1.4, -24], [8, FLOOR - 0.6, -23], out)),
        fov: 55,
      };
    }
    const sample = walk.at(Math.max(0, local));
    return { position: carPoint(frames, Array.from(sample.position)), target: carPoint(frames, Array.from(sample.target)), fov: 55 };
  };
  // Shot 5: in compartment 4 again, by the window, the cup on the table as the train brakes into the station.
  // Shot 6: up, out of the compartment, along the corridor to the front vestibule, down the steps onto the platform,
  // then the station, the fountain, the village path; the train leaves behind.
  const platformY = track.at(STOP - 22).position[1] + 0.35;
  let stationWalk = null, carFloorTest = null;
  const prepareStation = (frames) => {
    if (stationWalk) return;
    const a = frames[1].ride;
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
    const local = (x, z) => {
      const o = Array.from(a.origin), d = [x - o[0], 0, z - o[2]];
      const left = [-a.right[0], -a.right[1], -a.right[2]];
      return [dot(d, left), dot(d, Array.from(a.forward))];
    };
    carFloorTest = (x, z) => {
      const [lx, lz] = local(x, z);
      if (Math.abs(lz) < 8.4 && lx < 1.33) return floorY;
      if (Math.abs(lz) < 8.4 && lx < 1.5) return floorY - 0.43;
      if (Math.abs(lz) < 8.4 && lx < 1.62) return floorY - 0.75;
      return null;
    };
    const ground = (x, z) => carFloorTest(x, z) ?? Math.max(height(x, z), platformY);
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
      return { position: seat, target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]), fov: 55 };
    }
    const sample = stationWalk.at(t - SHOT6_START);
    const position = Array.from(sample.position);
    // Near the end: turn to watch the train standing, then leaving.
    const turn = ease((t - 148) / 3);
    // The rear carriage: in clear view past the station building's end as the train pulls out.
    const train = frames[2].ride.origin;
    const target = lerp3(Array.from(sample.target), [train[0], train[1] + 2.4, train[2]], turn);
    return { position, target, fov: 55 };
  };
  const SHOT1 = { position: [-1306.68, 1309.88, 2118.65], target: [-1146.07, 1304.39, 1889.28] };
  const shot = (t, frames) => {
    if (t < 16) {
      // 1: wide over the gorge, the train crossing the viaduct, peaks behind; a slow drift and a follow.
      const loco = frames[0].ride.origin;
      return {
        position: addv(SHOT1.position, [12 * ramp(t, 0, 16), 4 * ramp(t, 0, 16), -6 * ramp(t, 0, 16)]),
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
      return { position: carPoint(frames, [0.05, FLOOR + SEATED, 0.15]), target: carPoint(frames, target), fov: 48 };
    }
    if (t < 170) return station(t, frames);
    // 7: the valley from above the village, the train climbing away.
    const loco = frames[0].ride.origin;
    const from = s2w(-70, 60, 24), towards = s2w(160, -40, 6);
    return { position: from, target: lerp3(towards, Array.from(loco), 0.35), fov: 38 };
  };

  // ---- light: baked with Margo's solver (sky with its visibility and bounce light; the sun stays live with its
  // shadows), kept in files beside the assets (bakes/<tier>/) so the player decodes them and bakes nothing.
  const baking = new URLSearchParams(globalThis.location?.search ?? '').has('bake');
  const bakeModels = { ...valleyByName, train };
  const bakeManifest = baking ? null : await fetch(asset('bakes/manifest.json'), { signal }).then((r) => (r.ok ? r.json() : null), () => null);
  const lit = [], carLight = [];
  if (bakeManifest)
    await Promise.all(
      bakeManifest.entries.map(async ({ model, file, primitives }) => {
        const response = await fetch(asset(`bakes/${file}`), { signal });
        if (!response.ok) throw new Error('Cannot load the bake ' + file);
        // The bake holds the bounce light; the live sky reaches each texel through what it sees (its sky visibility).
        const app = applyLightmap(bakeModels[model], decodeLightmap(await response.arrayBuffer()), { primitives, ambient: 'occlude' });
        lit.push(app);
        if (model === 'train') carLight.push(app);
      }),
    );
  /** Bakes the station, village, viaduct and tunnel structures and the carriage bodies; returns the files to keep. */
  const bake = async ({ passes = 1024, only } = {}) => {
    const [{ modelLightmapMeshes }, { GPULightmapBaker }, { denoiseMeshLightmap }, { encodeLightmap }] = await Promise.all([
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
      ['train', /^Car[AB]_Body$/, {}],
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
        // Everything else of the model shades the target, the instanced fittings too (seats, racks, tables), each
        // copy where it stands, so the floor darkens under the benches and the walls round the racks.
        const everything = modelLightmapMeshes(model, (name) => name !== target.name && (key === 'train' ? name.startsWith(target.name.slice(0, 4)) : true));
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
          const p = o.mesh.positions, count = o.instances.length / 16, out = new Float32Array(p.length * count);
          for (let k = 0; k < count; k++) {
            const m = o.instances.subarray(k * 16, k * 16 + 16);
            for (let v = 0; v < p.length; v += 3)
              for (let r = 0; r < 3; r++) out[k * p.length + v + r] = m[r] * p[v] + m[4 + r] * p[v + 1] + m[8 + r] * p[v + 2] + m[12 + r];
          }
          const ix = o.mesh.indices, indices = new Uint32Array(ix.length * count), n = p.length / 3;
          for (let k = 0; k < count; k++) for (let t = 0; t < ix.length; t++) indices[k * ix.length + t] = ix[t] + k * n;
          occluders.push({ positions: out, indices, albedo: [0.4, 0.36, 0.32] });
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
        files[file] = encodeLightmap(baked);
        entries.push({ model: key, name: target.name, primitives: target.primitives, file, width, passes });
      }
    }
    return { files, manifest: { tier: TIER, made: 'last-train.js bake (GPULightmapBaker: bounce light of the sun and sky, 3 bounces, sky visibility over 60 m, denoised)', entries } };
  };

  const occlusion = new GTAO({ radius: 0.6, slices: 4, steps: QUALITY.gtaoSteps });
  for (const model of [train, ...valleyModels]) occlusion.add(model);
  let aerial = null;

  const cues = [];
  return {
    models: [...valleyModels, train],
    effects: [occlusion],
    cues,
    post(stack) {
      aerial = AerialPerspective.attach(engine, { sky, depth: () => stack.depthTexture, maxDistance: 60000 });
      clouds.options.depth = () => stack.depthTexture;
    },
    ready: stream.ready(),
    apply(local) {
      const time = storyTime(local);
      const frames = placeTrain(time);
      // Doors and windows: compartment 4's drop window lowered from the start; its door slides open as the rider
      // leaves (47 to 48.5 s and again at 117); the platform-side entrance door folds in at the stop.
      slide('CarA_DropWindow_L4', [0, -0.42, 0]);
      const compartment = Math.max(ramp(time, 46.5, 48), ramp(time, 116.5, 118.2));
      slide('CarA_CompartmentDoor4', [0, 0, 0.62 * compartment]);
      const door = ramp(time, 113.5, 115.5) * (1 - ramp(time, 155, 157));
      turnAbout('CarA_EntranceDoor_R1', [0, 1, 0], -1.45 * door, [1.295, 0.92, 7.56]);
      const endDoors = ramp(time, 61, 62.5) * (1 - ramp(time, 70, 72));
      turnAbout('CarA_EndDoor_R', [0, 1, 0], 1.4 * endDoors, [0.3, FLOOR, -8.43]);
      turnAbout('CarB_EndDoor_F', [0, 1, 0], -1.4 * endDoors, [0.3, FLOOR, 8.43]);
      turnAbout('CarA_VestibuleDoor_R', [0, 1, 0], 1.4 * ramp(time, 58, 59.5) * (1 - ramp(time, 66, 68)), [0.55, FLOOR, -7.3]);
      swing(time, frames[1].ride);
      // The tunnel: chainage 1070 to 1555 on the third run (62 to 90.5 s); lamps come on as it closes over.
      const run3 = RUNS[2].front(time - RUNS[2].start);
      const tunnel = time >= 28 && time < 100 ? smoothstep(1060, 1085, run3) * (1 - smoothstep(1560, 1600, run3 - 47)) : 0;
      // The carriage's baked sky bounce and its live sky go dark as the tunnel closes over it.
      for (const app of carLight) app.intensity = app.ambient = 1 - tunnel;
      // Sun shadows reach as far as each shot needs: inside the car the four cascades share 25 m, so the window patches
      // on the seats and the runner are sharp; on the platform 120 m; the wide shots 800 m.
      shadows.options.distance = time >= 28 && time < 131 ? 25 : time >= 131 && time < 170 ? 120 : 800;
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
      const view = shot(time, frames);
      switchLods(view.position);
      return view;
    },
    inspection: { track, runs: RUNS, frontAt: (t) => runAt(t).front(t - runAt(t).start), s2w, height, bake, baked: lit.length },
    dispose() {
      for (const app of lit) app.dispose();
      nearForest.texture.destroy();
      farForest.texture.destroy();
    },
  };
}
