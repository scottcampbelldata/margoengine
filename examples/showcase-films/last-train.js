// Last Train: a classic metre-gauge train in the Swiss Alps on a clear late-winter afternoon (examples/showcase-films/
// last-tram-2-plan.md). The valley is real measured elevation (swisstopo swissALTI3D and swissALTIRegio, SWISSIMAGE
// colour); the line, the village, the station and the train are original (asset library last-tram-2/, the Train and
// Valley lanes' Blender exports). Every picture is Margo's.
import { Geometry, PbrMaterial } from '@margoengine/core';
import { VehicleRide } from '@margoengine/cinematic/ride';
import { GaitCamera } from '@margoengine/cinematic/gait';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { instancing } from '@margoengine/gltf/pbr-instancing';
import { getSceneBounds } from '@margoengine/gltf/scene';
import { applyLightmap, decodeLightmap } from '@margoengine/lightmap/apply';
import { HangingStraps } from '@margoengine/physics/straps';
import { GTAO } from '@margoengine/post/gtao';
import { generateTreeMesh } from '@margoengine/procedural';
import { generateTreeStandIn } from '@margoengine/procedural/standin';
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
import { asset as libraryAsset } from './assets.js';

export const DURATION = 180;
// Two tiers from one film (Scott, 2026-12-01): `?tier=film` loads the lanes' full-detail assets (train-film/,
// valley-film/) at the engine's highest settings for the YouTube master; the default `web` tier (train-web/,
// valley-web/: budgets, KTX2, LODs) is the 60 fps live player. Until a lane writes its tier folders, both read the
// lane's first export (train/, valley/).
export const TIER = new URLSearchParams(globalThis.location?.search ?? '').get('tier') === 'film' ? 'film' : 'web';
const QUALITY =
  TIER === 'film'
    ? { trees: 900000, treeRings: [90, 420, 4500], grass: 420000, stones: 3000, gtaoSteps: 10, cloudSteps: 96, cloudLight: 8 }
    : { trees: 420000, treeRings: [55, 260, 3200], grass: 160000, stones: 1400, gtaoSteps: 6, cloudSteps: 48, cloudLight: 5 };
/** The shadows of each tier: more cascades' resolution and reach for the master. */
export const SHADOWS =
  TIER === 'film'
    ? { resolution: 4096, distance: 600, cascades: 4, normalBias: 0.02 }
    : { resolution: 2048, distance: 320, cascades: 4, normalBias: 0.03 };
const folders = new Map();
/** The lane folder for this tier (`train-film`), or the lane's first export (`train`) while that is missing. */
async function laneFolder(lane, signal) {
  if (!folders.has(lane))
    folders.set(
      lane,
      fetch(libraryAsset(`last-tram-2/${lane}-${TIER}/LABEL.md`), { method: 'HEAD', signal })
        .then((response) => (response.ok ? `${lane}-${TIER}` : lane))
        .catch(() => lane),
    );
  return folders.get(lane);
}
let laneFolders = { train: 'train', valley: 'valley' };
const asset = (path) => {
  const [lane, ...rest] = path.split('/');
  return libraryAsset(`last-tram-2/${laneFolders[lane] ?? lane}/${rest.join('/')}`);
};

// ------------------------------------------------------------------------------------------------ sun and air
// 46.4 N, about 14:30 on 1 March: the sun 28 degrees up at azimuth 205 (south-south-west). Azimuth from north towards
// east; glTF x east, z south.
const SUN_ELEVATION = (28 * Math.PI) / 180,
  SUN_AZIMUTH = (205 * Math.PI) / 180;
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
  const [near, mid, far, orthoNear, orthoMid, textures] = await Promise.all([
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
        const response = await fetch(asset('valley/textures/' + file), { signal });
        if (!response.ok) throw new Error('Cannot load ' + file);
        return createImageBitmap(await response.blob());
      }),
    ),
  ]);
  const height = (x, z) => (near.inside(x, z) ? near.sample(x, z) : mid.inside(x, z) ? mid.sample(x, z) : far.sample(x, z));
  const photoNear = draped(orthoNear, info.orthophoto.near), photoMid = draped(orthoMid, info.orthophoto.mid);
  const tile = (size, texels, origin, x, z) => {
    const spacing = size / texels, heights = new Float32Array(texels * texels), tint = new Uint8Array(texels * texels * 4);
    const colour = [0, 0, 0];
    for (let j = 0; j < texels; j++)
      for (let i = 0; i < texels; i++) {
        const wx = origin[0] + x * size + i * spacing, wz = origin[1] + z * size + j * spacing, k = j * texels + i;
        heights[k] = height(wx, wz);
        // The summer orthophoto gives the ground its colour from afar; its real buildings and roads are not the
        // film's village, so it is laid at most 60 percent over the layers (terrain.json's note).
        if (photoNear(wx, wz, colour) || photoMid(wx, wz, colour)) tint.set([colour[0], colour[1], colour[2], 150], k * 4);
      }
    return { heights, weights: [groundWeights(heights, texels, spacing)], tint };
  };
  const origin = info.grids.near.origin;
  const farRing = terrainFar({
    scale: 8,
    window: 12,
    load: async (x, z) => tile(512 * 8, 256, origin, x, z),
  });
  const stream = TerrainStream.attach(engine, {
    tileSize: 512,
    tileTexels: 256,
    window: 4,
    origin,
    heightScale: 1,
    weights: 1,
    tint: true,
    far: farRing,
    budget: 4 * 65536,
    layers: LAYERS,
    patches: { size: 9, contrast: 0.55, warp: 0.6 },
    rock: { strata: 9, facets: 14, ledges: 0.5, relief: 0.45, slope: [32, 48] },
    roughness: 0.92,
    colors: (device) => layerArray(device, [...textures, snowCanvas()]),
    load: async (x, z) => {
      // Inside the near survey square the 2 m grid; elsewhere the far ring's coarser ground shows.
      const x0 = origin[0] + x * 512, z0 = origin[1] + z * 512;
      if (!near.inside(x0, z0) || !near.inside(x0 + 510, z0 + 510)) return null;
      return tile(512, 256, origin, x, z);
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
    fog: { density: 0.000033, start: 400, falloff: 'exp' },
  });
  // Fair-weather cumulus over the peaks, about 1,600 to 2,800 m above the valley floor, drifting from the west.
  const clouds = VolumetricClouds.attach(engine, {
    sky,
    coverage: 0.36,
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
  return { sky, clouds, shadows: { effects: [volumetricCloudShadows(clouds, { strength: 0.85 })] } };
}

export async function buildTrain(engine, shop, clustered, shadows, { sky, clouds }) {
  const signal = AbortSignal.timeout(180000);
  laneFolders = { train: await laneFolder('train', signal), valley: await laneFolder('valley', signal) };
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

  const [terrain, valley, trainNear, trainFar] = await Promise.all([
    buildTerrain(engine, terrainInfo, signal),
    loadGLTF(engine, asset('valley/glb/valley.glb'), { decoders: { instancing }, signal }),
    loadGLTF(engine, asset('train/train-lod0.glb'), { decoders: { instancing }, signal }),
    loadGLTF(engine, asset('train/train-lod1.glb'), { decoders: { instancing }, signal }),
  ]);
  const { stream, height } = terrain;

  // ---- valley models: each `_lod0` / `_lod1` pair switches at 60 m (valley-manifest.json)
  const lods = [];
  for (const node of valley.nodes) {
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
  const trains = [trainNear, trainFar].map((model) => ({ model, nodes: named(model) }));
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
  for (const model of [trainNear, trainFar])
    for (const primitive of model.primitives ?? [])
      if (/lamp_(glass|bulb)/.test(primitive.material?.name ?? '')) lampMaterials.push(primitive.material);
  const lampPoints = [];
  for (const car of [1, 2]) for (let z = -6; z <= 6.01; z += 2.4) lampPoints.push([car, [0.45, 2.75, z]]);

  // ---- forest from the survey's mask: Margo's procedural spruces, three rings and a 14-triangle stand-in beyond
  const forestInfo = terrainInfo.forest.near;
  const forestBounds = [
    forestInfo.origin[0],
    forestInfo.origin[1],
    forestInfo.origin[0] + forestInfo.size[0],
    forestInfo.origin[1] + forestInfo.size[1],
  ];
  const mask = await pixels(asset('valley/terrain/' + forestInfo.file), signal);
  const forestDensity = new Uint8Array(mask.width * mask.height);
  for (let i = 0; i < forestDensity.length; i++) forestDensity[i] = mask.data[i * 4];
  const gpu = engine.gpu;
  const densityTexture = gpu.createTexture({
    size: [mask.width, mask.height],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  gpu.queue.writeTexture({ texture: densityTexture }, forestDensity, { bytesPerRow: mask.width }, [mask.width, mask.height]);
  const forestGround = TerrainHeightmap.attach(engine, (x, z) => height(x, z), {
    size: [forestBounds[2] - forestBounds[0], forestBounds[3] - forestBounds[1]],
    origin: [forestBounds[0], forestBounds[1]],
    resolution: 1024,
  });
  const levels = [1, 0].map((detail) => generateTreeMesh('conifer', { detail }));
  const standIn = generateTreeStandIn('conifer');
  const geometryOf = (g) => new Geometry(g.positions, g.normals, g.indices);
  const trunks = [geometryOf(levels[0].trunk), geometryOf(levels[1].trunk), geometryOf(standIn)];
  const crowns = [geometryOf(levels[0].canopy), geometryOf(levels[1].canopy), geometryOf(standIn)];
  const forestOptions = {
    // Candidates over the whole mask (area around centre); bounds is what the heightmap and density map cover.
    center: [(forestBounds[0] + forestBounds[2]) / 2, 0, (forestBounds[1] + forestBounds[3]) / 2],
    area: [forestBounds[2] - forestBounds[0], forestBounds[3] - forestBounds[1]],
    bounds: forestBounds,
    heightmap: () => forestGround.texture,
    densityMap: () => densityTexture,
    // No tree where a camera stands: shot 1's hillside, the forest-edge camera's footing and shot 7's lookout.
    clearings: [
      { center: [-1302, 2116], radius: 14, falloff: 10 },
      { center: [forestCamera[0], forestCamera[2]], radius: 4, falloff: 6 },
    ],
    count: QUALITY.trees,
    seed: 4471,
    lod: QUALITY.treeRings,
    lodFade: 4,
    scale: [0.75, 1.7],
    maxSlope: 48,
    sink: 0.15,
    wind: [0.6, 0.2, 0.25, 6.5],
    variation: { hue: 0.03, value: 0.22 },
  };
  Scatter.attach(engine, trunks, { ...forestOptions, material: new PbrMaterial({ color: [0.2, 0.14, 0.1], roughness: 0.9 }) });
  Scatter.attach(engine, crowns, {
    ...forestOptions,
    material: new PbrMaterial({ color: [0.06, 0.09, 0.045], roughness: 0.8 }),
  });

  // ---- near ground: grass and stones where the camera stands (the forest edge, the station walk)
  const grassSpots = [
    { center: [forestCamera[0], 0, forestCamera[2]], area: [70, 70] },
    { center: [-20, 0, -30], area: [90, 90] },
  ];
  const nearGround = grassSpots.map(({ center, area }) =>
    TerrainHeightmap.attach(engine, (x, z) => height(x, z), {
      size: area,
      origin: [center[0] - area[0] / 2, center[2] - area[1] / 2],
      resolution: 256,
    }),
  );
  grassSpots.forEach(({ center, area }, i) => {
    // Late-winter turf: last year's cured grass, flattened by the snow, green only at the base.
    GrassScatter.attach(engine, {
      center,
      area,
      count: QUALITY.grass,
      seed: 61 + i,
      heightmap: () => nearGround[i].texture,
      lod: [9, 22, 45],
      lodFade: 2,
      edgeShrink: 5,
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
        count: QUALITY.stones,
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
  const EYE = 1.64; // standing eye above the floor (stature 1.75)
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
  const walks = [
    new GaitCamera({ path: [[-0.62, 0.62], [0.2, 0.5], [0.9, 0.45], [0.9, -6.8], [0.3, -8.0], [0.0, -9.2]], ground: () => FLOOR, speed: 1.05, seed: 3 }),
    new GaitCamera({ path: [[0.0, -9.2], [0.0, -15.0], [0.0, -20.5], [0.55, -21.6]], ground: () => FLOOR, speed: 1.0, seed: 5 }),
  ];
  const WALK_STARTS = [48, 63];
  const seatB = [0.72, FLOOR + SEATED, -21.6];
  const firstPerson = (t, frames) => {
    if (t < 46) {
      // Seated by the open window of compartment 4, looking out and forward.
      const look = ramp(t, 38, 45);
      return { position: carPoint(frames, [-0.62, FLOOR + SEATED, 0.62]), target: carPoint(frames, lerp3([0.4, FLOOR + 1.0, 2.2], [-3, FLOOR + 0.9, 3.5], look)), fov: 50 };
    }
    if (t < 48) {
      // Standing up.
      const up = ease((t - 46) / 2);
      return { position: carPoint(frames, [-0.62 + 0.3 * up, FLOOR + mix(SEATED, EYE, up), 0.62]), target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]), fov: 50 };
    }
    const k = t < WALK_STARTS[1] ? 0 : 1, walk = walks[k], local = t - WALK_STARTS[k];
    if (k === 1 && local > walk.duration + 0.2) {
      // Sitting down in car B's saloon and turning to the window.
      const down = ease((local - walk.duration - 0.2) / 2.2), out = ease((local - walk.duration - 1.5) / 4);
      const from = Array.from(walk.at(walk.duration).position);
      return {
        position: carPoint(frames, lerp3(from, seatB, down)),
        target: carPoint(frames, lerp3([0.55, FLOOR + 1.4, -24], [6, FLOOR + 0.2, -19.5], out)),
        fov: 50,
      };
    }
    const sample = walk.at(Math.max(0, local));
    return { position: carPoint(frames, Array.from(sample.position)), target: carPoint(frames, Array.from(sample.target)), fov: 50 };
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
    const inCar = [[-0.62, 0.62], [0.2, 0.5], [0.9, 0.45], [0.9, 7.2], [1.05, 7.9], [1.9, 7.9]].map(([x, z]) => {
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
    stationWalk = new GaitCamera({ path: [...inCar, ...outside], ground, speed: 1.15, seed: 11 });
  };
  const SHOT6_START = 119;
  const station = (t, frames) => {
    prepareStation(frames);
    if (t < SHOT6_START) {
      const up = ease((t - 116) / 2.5);
      const seat = carPoint(frames, [-0.62 + 0.3 * up, FLOOR + mix(SEATED, EYE, up), 0.62]);
      return { position: seat, target: carPoint(frames, [0.9, FLOOR + 1.5, 0.4]), fov: 52 };
    }
    const sample = stationWalk.at(t - SHOT6_START);
    const position = Array.from(sample.position);
    // Near the end: turn to watch the train standing, then leaving.
    const turn = ease((t - 148) / 3);
    const train = frames[1].ride.origin;
    const target = lerp3(Array.from(sample.target), [train[0], train[1] + 2.4, train[2]], turn);
    return { position, target, fov: 52 };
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
      const look = ramp(t, 100, 104), toCup = ramp(t, 104, 107) * (1 - ramp(t, 111, 113));
      const target = lerp3(lerp3([-3, FLOOR + 0.9, 3.5], [-1.07, FLOOR + 0.6, 0.6], toCup), [1.4, FLOOR + 1.2, 1.0], ramp(t, 112.5, 115));
      return { position: carPoint(frames, [-0.62, FLOOR + SEATED, 0.0 + 0.62 * look * 0 + 0.62 * 0]), target: carPoint(frames, target), fov: 52 };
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
  const bakeModels = { valley, train: trainNear };
  const bakeFolder = `bakes/${TIER}/`;
  const bakeManifest = baking ? null : await fetch(libraryAsset(`last-tram-2/${bakeFolder}manifest.json`), { signal }).then((r) => (r.ok ? r.json() : null), () => null);
  const lit = [];
  if (bakeManifest)
    await Promise.all(
      bakeManifest.entries.map(async ({ model, file, primitives }) => {
        const response = await fetch(libraryAsset(`last-tram-2/${bakeFolder}${file}`), { signal });
        if (!response.ok) throw new Error('Cannot load the bake ' + file);
        lit.push(applyLightmap(bakeModels[model], decodeLightmap(await response.arrayBuffer()), { primitives }));
      }),
    );
  /** Bakes the station, village, viaduct and tunnel structures and the carriage bodies; returns the files to keep. */
  const bake = async ({ passes = TIER === 'film' ? 1024 : 256, only } = {}) => {
    const [{ modelLightmapMeshes }, { GPULightmapBaker }, { denoiseMeshLightmap }, { encodeLightmap }] = await Promise.all([
      import('@margoengine/lightmap/mesh'),
      import('@margoengine/lightmap/gpu'),
      import('@margoengine/lightmap/denoise'),
      import('@margoengine/lightmap/apply'),
    ]);
    const density = TIER === 'film' ? 2 : 1;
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
      ['valley', /^(station_(building|platform)|chalet_\d+_body|chapel_body|viaduct_\d_piers|tunnel_0_(lining|portals))$/, { lights: [sunLight], direct: false }],
      ['train', /^Car[AB]_Body$/, {}],
    ];
    const files = {}, entries = [];
    for (const [key, pattern, extra] of jobs) {
      const model = bakeModels[key], meshes = modelLightmapMeshes(model, (name) => pattern.test(name) && (!only || only.test(name)));
      const all = modelLightmapMeshes(model, (name) => pattern.test(name));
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
        const occluders = all
          .filter((o) => o !== target && !o.instances)
          .map((o) => ({ positions: o.mesh.positions, indices: o.mesh.indices, albedo: [0.45, 0.42, 0.38] }));
        // The valley's structures stand on the measured ground; a carriage stands on ballast 1 m under its floor.
        if (key === 'valley') occluders.push(ground(cx, cz, Math.min(half, 260), half > 120 ? 8 : 4));
        else occluders.push({ positions: new Float32Array([-3, -0.1, -60, 3, -0.1, -60, 3, -0.1, 30, -3, -0.1, 30]), indices: new Uint32Array([0, 2, 1, 0, 3, 2]), albedo: [0.25, 0.24, 0.22] });
        const width = sizeOf(model, target.node, target.mesh);
        const baker = await GPULightmapBaker.create(engine, target.mesh, {
          width,
          radiometry: 'physical',
          bounces: 2,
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
    return { files, manifest: { tier: TIER, made: 'last-train.js bake (GPULightmapBaker, sky, 2 bounces, denoised)', entries } };
  };

  const occlusion = new GTAO({ radius: 0.6, slices: TIER === 'film' ? 4 : 2, steps: QUALITY.gtaoSteps });
  for (const model of [trainNear, trainFar, valley]) occlusion.add(model);
  let aerial = null;

  const interior = (t) => t >= 28 && t < 170;
  const cues = [];
  return {
    models: [valley, trainNear, trainFar],
    effects: [occlusion],
    cues,
    post(stack) {
      aerial = AerialPerspective.attach(engine, { sky, depth: () => stack.depthTexture, maxDistance: 60000 });
      clouds.options.depth = () => stack.depthTexture;
    },
    ready: stream.ready(),
    apply(time) {
      const near = interior(time);
      trainNear.root.visible = near;
      trainFar.root.visible = !near;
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
      densityTexture.destroy();
    },
  };
}
