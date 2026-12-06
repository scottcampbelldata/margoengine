/// <reference lib="esnext.disposable" preserve="true" />
// Fauld, Staffordshire, the ground shared by `@margoengine/scenes/fauld-countryside` and `/fauld-crater`: the real hills
// from Ordnance Survey OS Terrain 50 (tiles SK12, SK13, SK22, SK23; Open Government Licence v3.0, "Contains OS data
// (c) Crown copyright and database right"), resampled to 5 m, with the 1944 or today crater stamped in from its own
// model; the English lowland farm quilt of @margoengine/biomes/farmland over it (hedged fields, hedge trees, lanes ending
// at junctions, the edge or gates); hedgerows, hedge trees and woods grown by the biome view from library models
// (Blender, Sapling Tree Gen) with Poly Haven bark maps (CC0); fields, lanes, mud and woodland floor from Poly Haven
// ground scans (CC0) at their own repeats; an overcast late-November sky, clouds and weather calibrated to photographs
// of the area; slots for the buildings and cattle that come later (Tripo), drawn as nothing until they exist.
// Layout: x east, z south, y up, metres; the origin is the crater's centre, OS grid SK 18225 27725 (E 418225,
// N 327725). Places from the Fauld reference bible (channel-films Docs/fauld-reference-bible.md): Hanbury's church on its
// hill about 1.2 km west, the crater where Upper Castle Hayes Farm stood, Ford's works and its reservoir down the slope
// to the north, the Dove valley beyond.
import type { EngineKernel, Mesh, Vec3 } from '@margoengine/core';
import { BiomeWorld, defineBiome } from '@margoengine/biomes';
import { BiomeEditor } from '@margoengine/biomes/editor';
import type { Exclusion } from '@margoengine/biomes/placement';
import '@margoengine/biomes/splines';
import {
  FARMLAND_MATERIALS,
  FARMLAND_PAINT,
  farmlandEdits,
  layoutFarmland,
  lowlandFarmWorld,
  type Farmland,
} from '@margoengine/biomes/farmland';
import { BiomeView, type BiomeViewOptions, type GroundImage, type MaterialLook } from '@margoengine/biomes/view';
import { SURFACES } from '@margoengine/materials/presets';
import { DAY_PRESETS } from '@margoengine/sky/day-presets';
import { PresetScene, SCENE_PRESETS } from '@margoengine/sky/scenes';
import { degrees, sunPath } from '@margoengine/sky/sun';
import { VolumetricClouds } from '@margoengine/sky/volumetric-clouds';
import { WeatherMachine, WEATHER_PRESETS, type WeatherState } from '@margoengine/weather';
import { WeatherDrive } from '@margoengine/weather/drive';
import { loadGLTF, type Model } from '@margoengine/gltf';
import { textured } from '@margoengine/gltf/textured';
import { Shadows } from '@margoengine/shadows';
import { GTAO } from '@margoengine/post/gtao';
import { ContactShadows } from '@margoengine/post/contact-shadows';
import { DOF } from '@margoengine/dof';
import {
  FAULD_BEDS,
  FAULD_BLASTS,
  FAULD_STRATA,
  fauldDig,
  fauldFelledPoses,
  fauldGypsum,
  fauldSlumps,
  fauldTreeFate,
} from './fauld-dig.js';
import { libraryMesh } from './library-mesh.js';
import { libraryParts } from './library-parts.js';

/** World size, metres. */
export const FAULD_SIZE = 6400;
/** The world's centre (the crater) on the OS grid, metres. */
export const FAULD_CENTRE = Object.freeze({ easting: 418225, northing: 327725 });
/** Height samples, metres apart. */
export const FAULD_STEP = 5;

/** Places on the ground, `[x, z]` metres from the crater. */
export const FAULD_PLACES = Object.freeze({
  crater: [0, 0] as const,
  farm: [0, 10] as const,
  hanbury: [-1225, -175] as const,
  church: [-1190, -190] as const,
  inn: [-1120, -120] as const,
  // Ford's plaster works and the reservoir above them, from the OS six-inch map (c.1888-1913 survey, georeferenced by the
  // National Library of Scotland), against the crater's centre measured on the post-war 1:10,560 map (E418277 N327762):
  // the works' main block about E418320 N328344, 582 m north; the reservoir's centre about E418216 N328040, 284 m NNW.
  works: [43, -582] as const,
  reservoir: [-61, -278] as const,
  dove: [-300, -2600] as const,
  tutbury: [3100, -1300] as const,
});

/**
 * The buildings, vehicles and cattle (Tripo models by Scott, 2026-11-24, decimated in Blender to real size): where each
 * stands, its turn about the vertical in fractions of a full turn, the library model under
 * `margo-library/fauld/buildings/` and the eras it stands in. Shots keep buildings at 150 m or more and under a quarter
 * of the frame height (channel-films fauld-recut-plan section 4). The farmhouse slot has no model yet (drawn as nothing).
 */
export const FAULD_SLOTS = Object.freeze({
  church: { at: FAULD_PLACES.church, turn: 0, model: 'church_st_werburgh', eras: ['before', '1944', 'today'] },
  inn: { at: FAULD_PLACES.inn, turn: 0.3, model: 'cock_inn', eras: ['before', '1944', 'today'] },
  cottages: { at: [-1260, -90] as const, turn: 0.1, model: 'cottage_row', eras: ['before', '1944', 'today'] },
  farmhouse: { at: FAULD_PLACES.farm, turn: 0.2, model: undefined, eras: ['before'] },
  kilnWorks: { at: FAULD_PLACES.works, turn: -0.4, model: 'kiln_works', eras: ['before', '1944'] },
  guardHut: { at: [150, 120] as const, turn: 0, model: 'guard_hut', eras: ['before', '1944'] },
  nfsTender: { at: [205, 150] as const, turn: 0.15, model: 'nfs_tender', eras: ['1944'] },
  wvsVan: { at: [222, 162] as const, turn: 0.4, model: 'wvs_van', eras: ['1944'] },
  cattle: { at: [-160, 220] as const, turn: 0, model: 'cattle', eras: ['before', 'today'] },
} satisfies Record<
  string,
  { at: readonly [number, number]; turn: number; model: string | undefined; eras: readonly string[] }
>);

/** The era of the ground: the farm before the explosion, the fresh 1944 crater, or the wooded crater today. */
export type FauldEra = 'before' | '1944' | 'today';
/** Sky and weather of a shot. */
export type FauldSky = 'dawn' | 'lowSun' | 'overcast' | 'grey' | 'dusk' | 'night' | 'snow' | 'rain' | 'mist';

/** Settings shared by both places. */
export interface FauldWorldSettings {
  readonly era?: FauldEra;
  /**
   * The felled trees of 1944: `'baked'` lie as the scene's baked poses (`FAULD_FELLED`, made by
   * tools/shot/fauld-felled.mjs), any it lacks dropped through the physics at load; `'settle'` drops every one through
   * the physics at load (about 12 minutes), for the bake. Default `'baked'`.
   */
  readonly felled?: 'baked' | 'settle';
  readonly sky?: FauldSky;
  /** Local solar time, hours. Default by `sky`. */
  readonly hour?: number;
  /** The shot's subject, `[x, z]` metres (kept for the shot files; the view draws round the camera). Default the crater. */
  readonly focus?: readonly [number, number];
  /** How far round the camera the view grows plants (hedges, trees, woods), metres, 200 to 3,000. Default 2,500. */
  readonly radius?: number;
  /** URL of the height grid (`fauld_sk12_sk23.f32` with its `.json` beside it). Default under `library`. */
  readonly dem?: string;
  /** URL of the asset library root. Default `/asset-library/`. */
  readonly library?: string;
  /** Whether the buildings, vehicles and cattle of `FAULD_SLOTS` are drawn. Default true. */
  readonly buildings?: boolean;
  /** The lens: an f-number (`stop`) and a focus distance in metres, drawn by `DOF` of @margoengine/dof on a Super 35
   * sensor (24.89 mm across), so the focal length follows the camera's field of view. Default f/8 focused at 1,000 m
   * (a landscape lens: the blur at f/8 on a 24 mm lens is under a pixel from about 12 m out). */
  readonly lens?: { readonly stop?: number; readonly focusDistance?: number };
  readonly seed?: number;
  readonly signal?: AbortSignal;
}

/** The world handle. */
export interface FauldWorld extends Disposable {
  readonly era: FauldEra;
  readonly world: BiomeWorld;
  readonly farm: Farmland;
  readonly view: BiomeView;
  readonly preset: PresetScene;
  readonly clouds: VolumetricClouds;
  readonly weather: WeatherMachine;
  readonly shadows: Shadows;
  /** The lens's depth of field (`settings.lens`). */
  readonly dof: DOF;
  readonly meshes: readonly Mesh[];
  /** The slot models drawn, by slot name (cattle are one model per animal). */
  readonly buildings: Readonly<Record<string, readonly Model[]>>;
  height(x: number, z: number): number;
  /** Puts the camera at a position looking at a target (field of view in degrees); the spoil clods are drawn for it. */
  look(position: Vec3, target: Vec3, fov?: number): void;
  advanceTime(seconds: number): void;
  settle(): Promise<void>;
  dispose(): void;
}

// Late November at Fauld (52.84 N), calibrated to photographs of the area (channel-films References/fauld/places):
// mostly overcast, cool grey-green, low contrast, visibility about 8 to 15 km, morning mist in the Dove valley. Fog is
// the weather's thickness (0.0002 x 100^fog per metre): 0.12 is about 11 km, 0.25 about 6 km, 0.4 about 3 km.
const SKY: Readonly<
  Record<
    FauldSky,
    {
      hour: number;
      weather: Partial<WeatherState>;
      preset: 'dawn' | 'goldenHour' | 'noon' | 'overcast';
      clouds: 'stratus' | 'cumulus';
    }
  >
> = {
  dawn: {
    hour: 8.7,
    weather: { cloud: 0.85, fog: 0.25, humidity: 0.92, temperature: -1, wind: 1.5 },
    preset: 'overcast',
    clouds: 'stratus',
  },
  lowSun: {
    hour: 11.5,
    weather: { cloud: 0.6, fog: 0.12, humidity: 0.75, temperature: 4, wind: 3 },
    preset: 'noon',
    clouds: 'cumulus',
  },
  overcast: {
    hour: 11.2,
    weather: { ...WEATHER_PRESETS.overcast, cloud: 0.9, fog: 0.14, temperature: 5 },
    preset: 'overcast',
    clouds: 'stratus',
  },
  grey: {
    hour: 12.5,
    weather: { ...WEATHER_PRESETS.overcast, cloud: 0.95, fog: 0.22, temperature: 4 },
    preset: 'overcast',
    clouds: 'stratus',
  },
  dusk: {
    hour: 15.9,
    weather: { cloud: 0.7, fog: 0.18, humidity: 0.85, temperature: 1, wind: 2 },
    preset: 'goldenHour',
    clouds: 'stratus',
  },
  night: {
    hour: 19,
    weather: { cloud: 0.8, fog: 0.2, humidity: 0.9, temperature: 0, wind: 1 },
    preset: 'overcast',
    clouds: 'stratus',
  },
  snow: { hour: 12, weather: { ...WEATHER_PRESETS.snow }, preset: 'overcast', clouds: 'stratus' },
  rain: { hour: 12, weather: { ...WEATHER_PRESETS.rain, wind: 5 }, preset: 'overcast', clouds: 'stratus' },
  mist: { hour: 8.6, weather: { ...WEATHER_PRESETS.fog, fog: 0.4 }, preset: 'overcast', clouds: 'stratus' },
};

/** How fast the winter haze thins with height over the Fauld ground, metres per e-fold (the sky fog's `scaleHeight`). */
export const FAULD_HAZE_SCALE_HEIGHT = 500;
/**
 * The overcast deck of a grey November day, metres above the ground: a stratocumulus sheet, the common winter overcast
 * over the English Midlands, with its base at 1,000 m and tops at 1,600 m (WMO International Cloud Atlas 2017,
 * stratocumulus: base usually 500 to 2,000 m, https://cloudatlas.wmo.int/en/stratocumulus.html). The volumetric
 * stratus default (300 to 900 m) put the film's 400 to 700 m drone cameras inside the cloud, so every aerial shot read
 * as thick haze; a drone films under the deck, so its base stays above the highest camera plus the highest ground.
 */
export const FAULD_CLOUD_DECK = Object.freeze({ bottom: 1000, top: 1600 });

/**
 * The hedge shrubs and trees by plant mesh name (`library:<key>`): their model files under `margo-library/fauld/`,
 * without `.gltf`.
 */
export const FAULD_PLANT_MODELS: Readonly<Record<string, string>> = Object.freeze({
  oak: 'trees/oak',
  ash: 'trees/ash',
  birch: 'trees/birch',
  holly: 'trees/holly',
  hazel: 'hedges/hawthorn_b',
  hawthorn: 'hedges/hawthorn_a',
  blackthorn: 'hedges/blackthorn_a',
});

/** Ground scans (Poly Haven, CC0) under `margo-library/fauld/ground/`, the repeat in metres and the winter colour. */
/**
 * November ground at field capacity (English soils return to it in autumn and hold it to spring) keeps 0.62 of its dry
 * albedo: wet grains lose albedo by internal reflection in the water film (Lekner and Dorf 1988; Twomey, Bohren and
 * Mergenthaler 1986), most of the drop coming with the first moisture (Lobell and Asner 2002): the terrain's share
 * (1 - e^-3m) / (1 - e^-3) of its 0.6 at saturation, at m = 0.75.
 */
export const FAULD_WET_SOIL = 1 - (0.4 * (1 - Math.exp(-3 * 0.75))) / (1 - Math.exp(-3));
const wet = (c: readonly number[]) => [c[0]! * FAULD_WET_SOIL, c[1]! * FAULD_WET_SOIL, c[2]! * FAULD_WET_SOIL] as const;
/** The earth a blast throws over the fields, linear RGB: the Mercia Mudstone's reddish soil (red sand), wet. */
export const FAULD_THROWN_SOIL = wet(SURFACES.redSand.color);
const mix = (a: readonly number[], b: readonly number[]) =>
  [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2, (a[2]! + b[2]!) / 2] as const;

/**
 * The fields' looks: each scan's mean brought to a measured albedo (@margoengine/materials' ECOSTRESS surfaces, linear
 * RGB): the pasture green grass, the stubble dry grass, the rough meadow half each (a model choice: its share of dead
 * stems was not measured), the plough and the mud the reddish soil of the Mercia Mudstone (red sand) wetted to
 * FAULD_WET_SOIL. They were set by eye at about twice the measured albedo, so the ground at eye height read pale.
 */
export const FAULD_GROUND_LOOKS: Readonly<
  Record<string, { file: string; repeat: number; color: readonly [number, number, number]; bump?: number }>
> = {
  'winter-pasture': { file: 'grass_ground', repeat: 3, color: SURFACES.grass.color },
  'rough-meadow': { file: 'sparse_grass', repeat: 3, color: mix(SURFACES.grass.color, SURFACES.dryGrass.color) },
  // November plough: wet red-brown clay laid in furrows (the raked soil scan's parallel lines), its relief from the scan
  // and half the farmland's bump (at 0.7 over the pale dry-mud scan the field read as wind-rippled desert sand, fr064).
  plough: { file: 'raked_dirt', repeat: 2.5, color: wet(SURFACES.redSand.color), bump: 0.35 },
  stubble: { file: 'withered_grass', repeat: 2.5, color: SURFACES.dryGrass.color },
  'lane-gravel': { file: 'gravel_road', repeat: 3, color: [0.42, 0.37, 0.31] },
  mud: { file: 'mud_forest', repeat: 2.5, color: wet(SURFACES.redSand.color) },
  'leaf-litter': { file: 'leaves_forest_ground', repeat: 2.5, color: [0.34, 0.26, 0.18] },
  moss: { file: 'forest_leaves_02', repeat: 2.5, color: [0.27, 0.29, 0.16] },
  // The crater's spoil is the Mercia Mudstone the store lay in, red-brown: the measured reddish brown soils of
  // @margoengine/materials (ECOSTRESS 87P1087 and 87P473, linear 0.27, 0.17, 0.11). It was a pale grey-white 0.55, 0.5,
  // 0.44 (luminance 0.5), which drew the 1944 floor near white (fr005, KB-SCENES-FAULDSTILLS1). Gypsum shows in the rocks.
  'crater-marl': { file: 'brown_mud_dry', repeat: 3, color: SURFACES.redSand.color },
};

/** A ground scan decoded to 1,024 texels a side (the view's layer size). */
async function groundImage(url: string, signal?: AbortSignal): Promise<GroundImage> {
  const blob = await (await fetch(url, signal ? { signal } : {})).blob(),
    size = 1024,
    bitmap = await createImageBitmap(blob, { resizeWidth: size, resizeHeight: size, resizeQuality: 'high' }),
    canvas = new OffscreenCanvas(size, size),
    context = canvas.getContext('2d');
  if (!context)
    throw new TypeError(
      'fauld: no 2D canvas to decode the ground scans; run the scene in a browser with OffscreenCanvas 2D.',
    );
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { width: size, height: size, data: context.getImageData(0, 0, size, size).data };
}

const join = (root: string, path: string) => (root.endsWith('/') ? root : root + '/') + path;

/** The size and corner of a height grid, as the `.json` beside it says. */
export interface FauldDemMeta {
  readonly width: number;
  readonly depth: number;
  readonly cellsize_m: number;
  readonly xll_easting: number;
  readonly ytop_northing: number;
}

/**
 * The OS Terrain 50 grid (float32 metres, row 0 the northmost) as the height at OS (easting, northing), bilinear between
 * sample centres.
 * @throws RangeError for a grid whose length is not width x depth.
 * @example
 * const meta = await (await fetch('/dem/fauld.json')).json();
 * const dem = fauldDem(meta, new Float32Array(await (await fetch('/dem/fauld.f32')).arrayBuffer()));
 * const metres = dem(FAULD_CENTRE.easting, FAULD_CENTRE.northing);
 */
export function fauldDem(meta: FauldDemMeta, data: Float32Array): (easting: number, northing: number) => number {
  if (data.length !== meta.width * meta.depth)
    throw new RangeError(
      `fauld: the height grid holds ${data.length} heights, not ${meta.width} x ${meta.depth}; regenerate the grid and its .json together.`,
    );
  return (e, n) => {
    const fx = (e - meta.xll_easting - meta.cellsize_m / 2) / meta.cellsize_m,
      fz = (meta.ytop_northing - meta.cellsize_m / 2 - n) / meta.cellsize_m,
      i = Math.max(0, Math.min(meta.width - 2, Math.floor(fx))),
      j = Math.max(0, Math.min(meta.depth - 2, Math.floor(fz))),
      u = Math.max(0, Math.min(1, fx - i)),
      v = Math.max(0, Math.min(1, fz - j)),
      at = (a: number, b: number) => data[b * meta.width + a];
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
  };
}

async function loadDem(url: string, signal?: AbortSignal) {
  const init = signal ? { signal } : {},
    meta = (await (await fetch(url.replace(/\.f32$/, '.json'), init)).json()) as FauldDemMeta;
  return fauldDem(meta, new Float32Array(await (await fetch(url, init)).arrayBuffer()));
}

/** A crater model's heights binned on a 2 m grid (the highest vertex in each bin), centred on the origin. */
function craterHeights(part: { readonly geometry: { readonly positions: ArrayLike<number> } }): {
  at(x: number, z: number): number | undefined;
  half: number;
} {
  const p = part.geometry.positions,
    half = 260,
    bin = 2,
    n = (2 * half) / bin + 1,
    grid = new Float32Array(n * n).fill(Number.NaN);
  for (let i = 0; i < p.length; i += 3) {
    const a = Math.round((p[i] + half) / bin),
      b = Math.round((p[i + 2] + half) / bin);
    if (a < 0 || b < 0 || a >= n || b >= n) continue;
    const k = b * n + a;
    if (!(grid[k] >= p[i + 1])) grid[k] = p[i + 1];
  }
  return {
    half,
    at(x, z) {
      const a = Math.round((x + half) / bin),
        b = Math.round((z + half) / bin);
      if (a < 0 || b < 0 || a >= n || b >= n) return undefined;
      const v = grid[b * n + a];
      return Number.isNaN(v) ? undefined : v;
    },
  };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The 1944 crater's bare marl and gypsum (painted over the bowl and its lip; no plants). */
const CRATER_SPOIL = defineBiome({
  id: 'crater-spoil',
  climate: { height: [100000, null] },
  ground: [{ material: 'crater-marl' }, { material: 'mud', moisture: [0.85, null] }],
});

/** What {@link layFauldGround} builds from. */
export interface FauldGroundOptions {
  /** Default `'before'`. */
  readonly era?: FauldEra;
  /** Default 1944. */
  readonly seed?: number;
  /** Height at OS (easting, northing): {@link fauldDem} of the OS Terrain 50 grid. */
  readonly dem: (easting: number, northing: number) => number;
  /** The era's crater model, of which only the heights are read. Default none (the ground before 1944). */
  readonly crater?: { readonly geometry: { readonly positions: ArrayLike<number> } };
  readonly signal?: AbortSignal;
}

/** The place without an engine: its biome world, farm, planting exclusions and ground height. */
export interface FauldGround extends Disposable {
  readonly world: BiomeWorld;
  readonly farm: Farmland;
  /** Where nothing is planted: what the view and `BiomePlacement` take, so both place the same trees and hedges. */
  readonly exclusions: readonly Exclusion[];
  height(x: number, z: number): number;
  dispose(): void;
}

const ring = (c: readonly [number, number], r: number, k = 24) =>
  Array.from(
    { length: k },
    (_, i) =>
      [c[0] + r * Math.cos((i / k) * 2 * Math.PI), c[1] + r * Math.sin((i / k) * 2 * Math.PI)] as [number, number],
  );

/**
 * Each representative parcel's footprint on the dustfall grid: a Gaussian of one cell (its weights 1, 4, 6, 4, 1 over 16
 * along each axis, renormalised at the edges), so the sand of a parcel lies as the cloud of grains it stands for rather
 * than on its vertex alone; mass is kept (a model choice, as ATMO-06's spray footprint is).
 */
function dustFootprint(mass: readonly number[], columns: number, rows: number): number[] {
  const w = [1, 4, 6, 4, 1],
    pass = (src: number[], along: 'r' | 'c') => {
      const out = new Array<number>(src.length).fill(0);
      for (let c = 0; c < columns; c++)
        for (let r = 0; r < rows; r++) {
          const m = src[r + rows * c]!;
          if (!m) continue;
          let total = 0;
          for (let k = -2; k <= 2; k++) {
            const rr = along === 'r' ? r + k : r,
              cc = along === 'c' ? c + k : c;
            if (rr >= 0 && rr < rows && cc >= 0 && cc < columns) total += w[k + 2]!;
          }
          for (let k = -2; k <= 2; k++) {
            const rr = along === 'r' ? r + k : r,
              cc = along === 'c' ? c + k : c;
            if (rr >= 0 && rr < rows && cc >= 0 && cc < columns) out[rr + rows * cc]! += (m * w[k + 2]!) / total;
          }
        }
      return out;
    };
  return pass(pass([...mass], 'r'), 'c');
}

/** Film seconds after the blast at which the 1944 crater is shown: long settled (an hour). */
/**
 * The models the 1944 places draw the blast's rock with, under the asset library: the thrown mudstone (rock_07's rough
 * variant, examples/assets/blender-library/fauld/rough_rock.py), the store's gypsum (bake_gypsum.py) and the spoil's clods
 * of broken marl (bake_marl.py). Each is a textured mesh with a normal map; `fauldRequireTextured` refuses one that is not.
 */
export const FAULD_ROCK_MODELS = Object.freeze({
  mudstone: 'big-burn-1910/rocks/rock_07/rock_07_mudstone.gltf',
  gypsum: Object.freeze([1, 2, 3, 4].map((n) => `margo-library/fauld/crater/crater_gypsum_${n}_textured.gltf`)),
  clods: Object.freeze(Array.from({ length: 12 }, (_, i) => `margo-library/fauld/marl/marl_${i + 1}.gltf`)),
});

/**
 * Throws unless every primitive of the loaded model `model` (from `file`) has a base colour map and a normal map: a
 * block or clod drawn without them reads as a flat-shaded slab at film distance.
 */
export function fauldRequireTextured(model: object, file: string): void {
  const primitives = (model as { primitives?: { material?: { maps?: readonly unknown[] } }[] }).primitives ?? [];
  if (!primitives.length || primitives.some((p) => !p.material?.maps?.[0] || !p.material.maps[2]))
    throw new TypeError(
      `fauld: ${file} has a primitive without a base colour map or a normal map; draw the blast's rock with a textured model (FAULD_ROCK_MODELS).`,
    );
}

/**
 * Clods the 1944 crater's spoil is drawn with at most: its fragments from 0.25 m, broken in half, each drawn when it is
 * at least the detail that fits this many of its distance from the camera across (drawSpoil's level of detail).
 */
const FAULD_SPOIL_CLODS = 60000;
const FAULD_SETTLED = 3600;

/** The modern hollow's fill before the blast: its radius and where it eases back into the survey, m, and edge samples. */
const HOLLOW = { radius: 200, blend: 160, edge: 128 };

/**
 * The harmonic surface inside a disc of `radius` m at (x, z) from its centre, from `edge` equally spaced heights round its
 * rim (the first at +x, turning toward +z, which is south): the Poisson integral, a sum over the samples.
 */
function harmonicFill(edge: readonly number[], x: number, z: number, radius: number): number {
  const r2 = x * x + z * z,
    R2 = radius * radius,
    n = edge.length;
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * 2 * Math.PI,
      ex = radius * Math.cos(a),
      ez = radius * Math.sin(a),
      d2 = (x - ex) * (x - ex) + (z - ez) * (z - ez);
    sum += ((R2 - r2) / d2) * edge[k]!;
  }
  return sum / n;
}

/**
 * The ground of {@link attachFauldWorld} on the CPU alone, for tools that must know where the hills, hedges and trees
 * stand without rendering them (such as keeping shot cameras clear with `@margoengine/cameras/clearance`).
 * @throws RangeError for an unknown era; rejects with the signal's reason when aborted.
 * @example
 * using ground = await layFauldGround({ dem, era: 'before' });
 * const placement = BiomePlacement.attach(ground.world, { exclusions: ground.exclusions });
 * const trees = await placement.tile(12, 12);
 */
export async function layFauldGround(options: FauldGroundOptions): Promise<FauldGround> {
  const era = options.era ?? 'before',
    seed = options.seed ?? 1944,
    signal = options.signal,
    demAt = options.dem,
    bowl = options.crater ? craterHeights(options.crater) : undefined;
  if (!['before', '1944', 'today'].includes(era))
    throw new RangeError(`fauld: unknown era ${era}; pass 'before', '1944' or 'today'.`);
  // The rim height the crater model's edge meets: the ground's mean round a 250 m circle.
  let rim = 0;
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * 2 * Math.PI;
    rim += demAt(FAULD_CENTRE.easting + 250 * Math.cos(a), FAULD_CENTRE.northing - 250 * Math.sin(a)) / 32;
  }
  const lift = bowl ? rim - 44.9 : 0,
    n = FAULD_SIZE / FAULD_STEP + 1,
    samples = new Float32Array(n * n),
    // Before the blast there was no crater, but OS Terrain 50 is a modern survey and holds today's hollow, about 30 m
    // deep within 100 m of the centre (1944's crater is dug into the filled ground by physics). Before today, the disc out to HOLLOW.radius is filled with the harmonic surface its
    // edge sets (the Poisson integral for a disc, HOLLOW.edge samples of the ground round it), eased back into the survey
    // from HOLLOW.blend: the ridge as the ground about it has it, with no farm-sized pit.
    edge =
      era !== 'today'
        ? Array.from({ length: HOLLOW.edge }, (_, k) => {
            const a = (k / HOLLOW.edge) * 2 * Math.PI;
            return demAt(
              FAULD_CENTRE.easting + HOLLOW.radius * Math.cos(a),
              FAULD_CENTRE.northing - HOLLOW.radius * Math.sin(a),
            );
          })
        : undefined;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = -FAULD_SIZE / 2 + i * FAULD_STEP,
        z = -FAULD_SIZE / 2 + j * FAULD_STEP;
      let h = demAt(FAULD_CENTRE.easting + x, FAULD_CENTRE.northing - z);
      const r = Math.hypot(x, z);
      if (edge && r < HOLLOW.radius)
        h = h + (harmonicFill(edge, x, z, HOLLOW.radius) - h) * (1 - smooth(HOLLOW.blend, HOLLOW.radius, r));
      if (bowl) {
        const c = bowl.at(x, z),
          w = 1 - smooth(150, 200, Math.hypot(x, z));
        // The crater's own heights inside, easing into the real ground from 150 to 200 m out (no mesh edge, no band).
        if (c !== undefined) h = h * (1 - w) + (c + lift) * w;
      }
      samples[j * n + i] = h;
    }
  const world = await BiomeWorld.create({
    seed,
    origin: [-FAULD_SIZE / 2, -FAULD_SIZE / 2],
    size: [FAULD_SIZE, FAULD_SIZE],
    climate: lowlandFarmWorld.climate,
    height: { samples, width: n, depth: n, unit: 'm' },
    biomes: [...lowlandFarmWorld.biomes, CRATER_SPOIL],
    paint: [...FARMLAND_PAINT, { biome: CRATER_SPOIL.id }],
    ...(signal ? { signal } : {}),
  });
  const keep = [
      ring(FAULD_PLACES.hanbury, 260),
      ring(FAULD_PLACES.works, 110),
      ring(FAULD_PLACES.reservoir, 70),
      era === 'before' ? ring(FAULD_PLACES.farm, 45) : ring(FAULD_PLACES.crater, 230),
    ],
    E = FAULD_SIZE / 2,
    farm = layoutFarmland(world, {
      seed,
      fieldSize: 42000,
      keep,
      connect: [
        [-E, 260],
        FAULD_PLACES.hanbury,
        era === 'before' ? FAULD_PLACES.farm : [0, 260],
        FAULD_PLACES.works,
        [E, -900],
        [-420, -E],
        [-900, E],
      ],
    }),
    editor = BiomeEditor.attach(world);
  for (const edit of farmlandEdits(farm, {}, [
    ring([380, -620], 230),
    ...(era === 'today' ? [ring(FAULD_PLACES.crater, 200)] : []),
  ]))
    editor.apply(edit);
  // The fresh crater: bare marl and gypsum thrown out over its bowl and lip (about 230 m across in the RAF survey).
  if (era === '1944') editor.polygon(CRATER_SPOIL.id, ring(FAULD_PLACES.crater, 175, 48));
  const height = (x: number, z: number) => {
    const g = world.heightAt(x, z),
      c = bowl && Math.hypot(x, z) < 150 ? bowl.at(x, z) : undefined;
    // Inside the crater the model's finer heights (a camera or prop never sits under a slump the terrain smooths).
    return c === undefined ? g : Math.max(g, c + lift);
  };
  const dispose = () => world.dispose();
  return {
    world,
    farm,
    exclusions: [
      ...farm.exclusions,
      ...(era === '1944' ? [{ kind: 'polygon' as const, points: ring(FAULD_PLACES.crater, 205) }] : []),
    ],
    height,
    dispose,
    [Symbol.dispose]: dispose,
  };
}

/** Builds the shared Fauld ground, farmland, sky and weather into `engine`. */
export async function attachFauldWorld(engine: EngineKernel, settings: FauldWorldSettings = {}): Promise<FauldWorld> {
  const era = settings.era ?? 'before',
    skyName = settings.sky ?? 'lowSun',
    sky = SKY[skyName],
    seed = settings.seed ?? 1944,
    library = settings.library ?? '/asset-library/',
    radius = settings.radius ?? 2500,
    signal = settings.signal,
    disposers: (() => void)[] = [],
    meshes: Mesh[] = [];
  // The spoil's clods, redrawn for a camera (drawSpoil's level of detail), and where they were last drawn from.
  let spoilFor: ((eye: readonly [number, number, number]) => void) | undefined,
    spoilEye: readonly number[] | undefined;
  if (!SKY[skyName]) throw new RangeError(`fauld: unknown sky ${skyName}; pass one of ${Object.keys(SKY).join(', ')}.`);
  if (!['before', '1944', 'today'].includes(era))
    throw new RangeError(`fauld: unknown era ${era}; pass 'before', '1944' or 'today'.`);
  if (!(radius >= 200 && radius <= 3000))
    throw new RangeError(`fauld: radius ${radius} is outside 200 to 3,000 metres; pass a radius in that range.`);
  try {
    const demAt = await loadDem(settings.dem ?? join(library, 'dem/os-terrain-50/fauld_sk12_sk23.f32'), signal),
      // Today's wooded hollow from its model's heights (the terrain draws it, textured like the ground round it). The
      // 1944 crater is physics instead: dug below, after the view.
      crater =
        era !== 'today'
          ? undefined
          : await libraryMesh(join(library, 'margo-library/fauld/crater/crater_inner_today.gltf'), {
              kind: 'stone',
              color: [0.5, 0.5, 0.5],
              maxTriangles: 600000,
              ...(signal ? { signal } : {}),
            });
    const ground = await layFauldGround({
      era,
      seed,
      dem: demAt,
      ...(crater ? { crater } : {}),
      ...(signal ? { signal } : {}),
    });
    disposers.push(() => ground.dispose());
    const { world, farm } = ground;
    let height = ground.height;
    const sun = sunPath({ latitude: degrees(52.84), dayOfYear: 332, hour: settings.hour ?? sky.hour }),
      // The sun is the date's and hour's, not the preset's, so the scene meters its own light (KB-SKY-AGXSAND1): a
      // November sun 14 degrees up under the overcast lights the ground about 1.7 stops less than the preset's 45.
      preset = PresetScene.attach(
        engine,
        {
          ...SCENE_PRESETS[sky.preset],
          day: {
            ...DAY_PRESETS[sky.preset === 'dawn' ? 'overcast' : sky.preset],
            azimuth: sun.azimuth.degrees,
            elevation: Math.max(skyName === 'night' ? -12 : 1, sun.elevation.degrees),
          },
          fog:
            3.912 /
            (skyName === 'mist' ? 2500 : skyName === 'grey' || skyName === 'rain' || skyName === 'snow' ? 6000 : 16000),
        },
        { meter: true },
      );
    disposers.push(() => preset.dispose());
    preset.post.addEffect(new GTAO({ radius: 2, slices: 3, steps: 8 }), 0);
    // Contact shadows: the shadow map's first cascade reaches about 61 m in texels of about 3 cm and its receivers sit
    // a few texels toward the light, so the last centimetres under a block or clod lie lit; a short screen-space march
    // toward the sun (half a metre, the clods' height) closes them, so thrown rock sits on the ground, not above it.
    // A contact takes away only the sun's direct share of a pixel, so it is given the sky's diffuse light on the ground
    // (Sky.irradiance, read back in the background, the last value used): under a grey deck it hardly shows.
    let skyAmbient: number | undefined,
      reading = false;
    const ambient = () => {
      const sky = preset.sky as { irradiance?: () => Promise<readonly number[] | undefined> };
      if (!reading && typeof sky.irradiance === 'function') {
        reading = true;
        sky
          .irradiance()
          .then((e) => {
            if (e) skyAmbient = 0.2126 * e[0]! + 0.7152 * e[1]! + 0.0722 * e[2]!;
          })
          .finally(() => (reading = false));
      }
      return skyAmbient;
    };
    preset.post.addEffect(new ContactShadows({ distance: 0.5, thickness: 0.3, strength: 0.6, ambient }), 1);
    // A real lens, never a pinhole: the film's f-stop and focus on the film pipeline's Super 35 filmback.
    const stop = settings.lens?.stop ?? 8,
      focusDistance = settings.lens?.focusDistance ?? 1000;
    if (!(stop > 0) || !(focusDistance > 0))
      throw new RangeError(`Fauld lens needs a stop and focus distance over 0 (got f/${stop} at ${focusDistance} m)`);
    const dof = new DOF({ aperture: stop, focalDistance: focusDistance, filmGauge: 24.89, sensorFit: 'horizontal' });
    preset.post.addEffect(dof, 1);
    const shadows = Shadows.attach(engine, {
      resolution: 4096,
      distance: 1200,
      lambda: 0.8,
      lightSize: 0.02,
      normalBias: 0.2,
      casterMargin: 300,
    });
    disposers.push(() => shadows.dispose());
    // Woods, hedgerows and hedge trees: the biomes' species from the library models with their bark maps.
    const registry: Record<string, NonNullable<BiomeViewOptions['meshes']>[string]> = {};
    for (const [key, file] of Object.entries(FAULD_PLANT_MODELS))
      registry[`library:${key}`] = await libraryParts(join(library, `margo-library/fauld/${file}.gltf`), {
        maxTriangles: 250000,
        kind: 'bark',
        ...(signal ? { signal } : {}),
      });
    // Bracken dead and brown by late November (the fern's own colour only, never its green summer fronds).
    registry['library:fern'] = [
      {
        geometry: (
          await libraryMesh(join(library, 'big-burn-1910/plants/fern_02/fern_02_2k.gltf'), {
            kind: 'foliage',
            color: [0.2, 0.12, 0.06],
            maxTriangles: 60000,
            ...(signal ? { signal } : {}),
          })
        ).geometry,
        color: [0.2, 0.12, 0.06],
        kind: 'foliage',
      },
    ];
    const materials: Record<string, MaterialLook> = { ...FARMLAND_MATERIALS };
    for (const [key, g] of Object.entries(FAULD_GROUND_LOOKS))
      materials[key] = {
        ...(FARMLAND_MATERIALS[key] ?? { detail: 0.4, bump: 0.4, macro: 0.35 }),
        color: g.color,
        ...(g.bump !== undefined ? { bump: g.bump } : {}),
        image: await groundImage(join(library, `margo-library/fauld/ground/${g.file}_diff_2k.jpg`), signal),
        repeat: g.repeat,
      };
    const view = await BiomeView.attach(engine, world, {
      sky: preset.sky,
      shadows,
      materials,
      exclusions: ground.exclusions,
      radius,
      meshes: registry,
      // In 1944 the crater's rim stands against the sky from the bowl: twice the clipmap's vertices put a vertex every
      // 4 m on it from 200 m off (the heightmap's 5 m texels below that), where the default 8 m drew it as straight cuts.
      ...(era === '1944' ? { clipmap: { resolution: 128 } } : {}),
      ...(signal ? { signal } : {}),
    });
    disposers.push(() => view.dispose());
    // The fields worked as they were in November: the ploughed ones in furrows of a plough's turned slice (about 0.35 m)
    // and the stubble in its drill rows (about 0.18 m), each along the field's longest side (farmland's `furrow`), so a
    // field seen from a drone reads as worked ground and not one flat patch (spacings a model choice).
    const { FieldFurrows } = await import('@margoengine/terrain/furrows'),
      furrows = FieldFurrows.attach(engine, view.terrain, {
        fields: farm.fields.flatMap((f) =>
          f.use === 'plough'
            ? [{ outline: f.outline, furrow: f.furrow, spacing: 0.35, depth: 0.22 }]
            : f.use === 'stubble'
              ? [{ outline: f.outline, furrow: f.furrow, spacing: 0.18, depth: 0.12 }]
              : [],
        ),
        origin: [-FAULD_SIZE / 2, -FAULD_SIZE / 2],
        size: [FAULD_SIZE, FAULD_SIZE],
      });
    disposers.push(() => furrows.dispose());
    // The fresh crater of 1944, dug by physics into the filled ground and settled: EARTH-06's crater, its blocks landed
    // on the ground and their secondaries, and the blanket's rays from the landed mass (./fauld-dig.ts). Cameras and
    // props stand on the changed ground.
    if (era === '1944') {
      const base = height,
        [dig, { GroundChange, strataShares }, { FAULD_DUSTFALL_GRID: sand }, { FAULD_DUSTFALL_FINES_GRID: silt }] = await Promise.all(
          [
            fauldDig(FAULD_BLASTS, 9.80665, { height: base }),
            import('@margoengine/terrain/ground-change'),
            import('./fauld-dustfall-grid.js'),
            import('./fauld-dustfall-fines-grid.js'),
          ],
        ),
        // The column's sand and silt on the fields (tools/shot/fauld-dustfall.mjs: FIRE-05's crater dust up FIRE-03's
        // column and down through ATMO-06's deposit field), each laid over the minutes it fell, the crater's fresh earth
        // where it lies thick (not ash: it drew the fields white-grey, KB-SCENES-FAULDSTILLS1): the sand within twenty
        // minutes, the silt as it lay an hour after the blast.
        falls = [sand, silt].map((fallen) => ({
          kind: 'fall' as const,
          cover: 'soil' as const,
          grid: {
            columns: fallen.columns,
            rows: fallen.rows,
            width: fallen.width,
            depth: fallen.depth,
            centre: [fallen.centre[0], fallen.centre[1]] as [number, number],
          },
          mass: dustFootprint(
            Array.from(atob(fallen.data), (ch) => {
              const b = ch.charCodeAt(0);
              return b === 0 ? 0 : 10 ** (fallen.low + (fallen.decades * (b - 1)) / 254);
            }),
            fallen.columns + 1,
            fallen.rows + 1,
          ),
          start: 0,
          duration: fallen.minutes * 60,
        })),
        // The walls slumped at once in the wet mudstone: scars round the rim, their lobes on the benches and floor.
        slumps = fauldSlumps(dig),
        change = GroundChange.attach(engine, view.terrain, {
          events: [dig.event, ...(dig.secondaries ? [dig.secondaries] : []), ...slumps, ...falls],
          clock: () => FAULD_SETTLED,
          shadows,
          // The spoil thrown over the fields is the same wet red marl as the plough, not the terrain's default dry soil.
          soil: FAULD_THROWN_SOIL,
          // Its cut walls show the ground the store lay in, bed by bed, the beds dipping gently south and wandering.
          strata: FAULD_STRATA,
          ...FAULD_BEDS,
          bedDatum: [dig.event.center[0], dig.event.center[1]],
        });
      disposers.push(() => change.dispose());
      // The plants keep their roots where they grew: the blanket and spoil bury them by their depth.
      view.setObjectGround(change.rootGround().heightmap);
      // And the blast's wind fells the trees it can (blastFate of @margoengine/biomes on the ground load, open field):
      // oak by its stem breaking, ash by its root plate or stem, whichever first; other species, with no open data, stand.
      // Each uprooted tree tore its root plate out of the wet clay: a pit of the plate's size where it stood
      // (rootPlateSize, waterlogged), added to the ground as the trees are placed, a batch at a time.
      {
        const fate = await fauldTreeFate(base),
          { rootPlateSize } = await import('@margoengine/biomes/view'),
          pits = new Map<string, { center: [number, number]; start: number; radius: number; depth: number }>(),
          pending: { center: [number, number]; start: number; radius: number; depth: number }[] = [];
        await view.setBlastFate(
          (x, z, species, scale) => {
            const got = fate(x, z, species, scale),
              key = `${x.toFixed(2)},${z.toFixed(2)}`;
            if (got.fate === 'uprooted' && got.dbh > 0 && !pits.has(key)) {
              const plate = rootPlateSize(got.dbh, 'waterlogged'),
                pit = { center: [x, z] as [number, number], start: 1, radius: plate.radius, depth: plate.thickness };
              pits.set(key, pit);
              if (!pending.length)
                queueMicrotask(() => {
                  const batch = pending.splice(0);
                  if (batch.length) change.add({ kind: 'craters', craters: batch, ejecta: 0 });
                });
              pending.push(pit);
            }
            return got;
          },
          {
            soil: 'waterlogged',
            // Every felled tree within the ground load's grid drops through the physics onto the ground as it stood
            // and the trees beside it (they fall within seconds; the ejecta lands on them after, and its blanket buries
            // them by its depth), and is drawn where it came to rest (baked once, so a shot seeks to it exactly).
            settle: {
              bounds: [-1500, -1500, 1500, 1500],
              height: base,
              ...(settings.felled === 'settle'
                ? {}
                : { baked: fauldFelledPoses((await import('./fauld-felled-data.js')).FAULD_FELLED) }),
            },
          },
        );
      }
      disposers.push(() => view.setBlastFate());
      // And the plough's furrows lie under the blanket: they keep only what its cover leaves showing.
      furrows.setCover((x: number, z: number) => {
        const g = change.sample(x, z, FAULD_SETTLED);
        return Math.max(g.soil, g.mud, g.ash);
      });
      disposers.push(() => view.setObjectGround());
      height = (x: number, z: number) => base(x, z) + change.sample(x, z, FAULD_SETTLED).change;
      // The thrown blocks where they came to rest (fauldDig's `landed`), half buried as Fielder and Guest found them: a
      // fifth of them the white gypsum of the store's beds (fauldGypsum), as the library's four gypsum blocks
      // (margo-library/fauld/crater/crater_gypsum_1 to 4, about 1.25 m wide, scaled to each block's width, with the
      // white alabaster and thin marl partings examples/assets/blender-library/fauld/bake_gypsum.py bakes onto them), the rest
      // red-brown mudstone, as Poly Haven's rock_07 (CC0, about 0.25 m across, scaled to each block). A colour factor
      // cannot lighten rock_07's dark scan to white, so the gypsum has its own models.
      const [{ loadGLTF: loadPBR }, { PBRInstances }] = await Promise.all([
          import('@margoengine/gltf/pbr'),
          import('@margoengine/gltf/pbr-instancing'),
        ]),
        open = async (file: string) => {
          const model = await loadPBR(engine, join(library, file), signal ? { signal } : {});
          fauldRequireTextured(model, file);
          return model;
        },
        [rock, ...gypsums] = await Promise.all([
          open(FAULD_ROCK_MODELS.mudstone),
          ...FAULD_ROCK_MODELS.gypsum.map(open),
        ]),
        white = dig.landed.flatMap((block, i) => (fauldGypsum(i) ? [{ block, i }] : [])),
        brown = dig.landed.flatMap((block, i) => (fauldGypsum(i) ? [] : [{ block, i }])),
        sets = [
          { model: rock, blocks: brown },
          ...gypsums.map((model, g) => ({ model, blocks: white.filter((_, k) => k % gypsums.length === g) })),
        ],
        matrix = new Float32Array(16);
      for (const { model, blocks } of sets) {
        const instances = new PBRInstances(Math.max(1, blocks.length));
        for (const p of (model as unknown as { primitives: { instances?: unknown }[] }).primitives)
          p.instances = instances;
        disposers.push(() => (model as unknown as { dispose(): void }).dispose());
        instances.count = blocks.length;
        const gypsum = model !== rock;
        for (const [k, { block, i }] of blocks.entries()) {
          const turn = i * 2.399963,
            c = Math.cos(turn),
            sn = Math.sin(turn),
            // rock_07 about its centre, 0.25 m across; a gypsum block from its base, 1.25 m wide and 0.85 m high.
            scale = gypsum ? block.diameter / 1.25 : 4 * block.diameter,
            sink = gypsum ? 0.5 * 0.85 * scale : 0.35 * block.diameter;
          matrix.fill(0);
          matrix[0] = scale * c;
          matrix[2] = -scale * sn;
          matrix[5] = scale;
          matrix[8] = scale * sn;
          matrix[10] = scale * c;
          matrix[12] = block.at[0];
          matrix[13] = height(block.at[0], block.at[1]) - sink;
          matrix[14] = block.at[1];
          matrix[15] = 1;
          instances.setMatrixAt(k, matrix);
          instances.setColorAt(k, gypsum ? [1, 1, 1, 1] : [0.36, 0.2, 0.14, 1]);
        }
      }
      // The broken ejecta lying as clods round the crater (fauldDig's `spoil`, EARTH-06's `ejectaSpoil`), drawn by
      // @margoengine/vfx/debris's `drawSpoil` within FAULD_SPOIL_CLODS: from the whole size range by their size on screen
      // once a camera looks (the small ones near it, the largest far out), by size alone before.
      if (dig.spoil) {
        // The clods are the ground they were thrown from: its cover's colour where each cell's spoil left it (the cut
        // soil the crater event lays over its bowl, GroundChange's `soil`), the red-brown mudstone where it has none.
        // The clods are twelve baked angular lumps of broken marl (bake_marl.py), light and nearly neutral so the tint
        // reads true (their base colour's mean, `albedo` below, is divided back out), dealt round in turn.
        const [{ drawSpoil, spoilHeaps }, ...variants] = await Promise.all([
            import('@margoengine/vfx/debris'),
            ...FAULD_ROCK_MODELS.clods.map(open),
          ]),
          per = Math.ceil(FAULD_SPOIL_CLODS / variants.length),
          sets = variants.map((model) => {
            const set = new PBRInstances(per);
            for (const p of (model as unknown as { primitives: { instances?: unknown }[] }).primitives)
              p.instances = set;
            disposers.push(() => (model as unknown as { dispose(): void }).dispose());
            return set;
          }),
          k = sets.length,
          clods = {
            capacity: per * k,
            get count() {
              return sets.reduce((sum, set) => sum + set.count, 0);
            },
            set count(n: number) {
              sets.forEach((set, j) => (set.count = Math.max(0, Math.ceil((n - j) / k))));
            },
            setMatrixAt: (i: number, m: ArrayLike<number>) =>
              sets[i % k]!.setMatrixAt(Math.floor(i / k), m as Float32Array),
            setColorAt: (i: number, c: ArrayLike<number>) =>
              sets[i % k]!.setColorAt(Math.floor(i / k), Array.from(c) as never),
          },
          // The marl's base colour, measured over its maps' painted texels: 0.855 in sRGB, 0.70 linear.
          albedo = 0.7,
          // Each clod is the bed it came from: the cut soil, the red mudstone, the green-grey band, the gypsum's pale
          // nodules, each by its share of the bowl the blast dug (strataShares), its colour over the marl's albedo.
          sources = strataShares(FAULD_STRATA, change.look.soil, dig.event.depth!).map(({ color, share }) => ({
            color: color.map((c) => Math.min(1, c / albedo)),
            share,
          }));
        // The spoil settled on the crater as it stands: what landed on its walls steeper than wet clay's repose
        // (LOW_SPEED_GROUNDS.wetClay, 25.5 degrees, Pre-Gondola I Bravo's final wall) slid to the benches and the floor.
        const { largestRemnant, settleSpoil, LOW_SPEED_GROUNDS } = await import('@margoengine/physics/crater'),
          // Settled, it heaps at repose: the talus of clods and rubble at each wall's foot. The crater's own profile is
          // the apparent crater, after its fallback came down, so the settled spoil is drawn on it, not laid again as
          // ground (that counted the fallback twice and filled the bowl).
          spoil = settleSpoil(dig.spoil, height, LOW_SPEED_GROUNDS.wetClay.repose),
          // A fragment that strikes fast enough to break into debris (its largest piece under the eighth that the
          // halved clods stand for: largestRemnant, Benz and Asphaug 1999) lies as a heap of it at wet clay's repose,
          // not as clods: far out, the large fragments; near the rim, where they land slowly, they stay whole.
          shatter = { shatters: (size: number, speed: number) => largestRemnant(size, speed) < 0.125, least: 1 },
          heaps = spoilHeaps(spoil, shatter, 1944);
        if (heaps.length)
          change.add({ kind: 'heaps', heaps, repose: LOW_SPEED_GROUNDS.wetClay.repose, roughness: 0.6 });
        // The clods under the instances' cut lie on the ground as fine rubble (GroundChange.setRubble), so the ground
        // between the drawn clods reads as broken spoil, not smooth soil.
        const draw = (camera?: readonly [number, number, number]) => {
            const drawn = drawSpoil(clods, spoil, {
              height,
              // A clod on a bench riser steeper than wet clay's repose rolls off it, as the field's spoil did.
              repose: LOW_SPEED_GROUNDS.wetClay.repose,
              // The camera stands on clear ground: no clod within 3 m of it fills the lens.
              clear: 3,
              meshSize: 1,
              sources,
              seed: 1944,
              shatter,
              ...(camera ? { camera } : {}),
            });
            change.setRubble({
              origin: spoil.origin,
              cell: spoil.cell,
              columns: spoil.columns,
              rows: spoil.rows,
              coverage: drawn.ground,
            });
            return drawn;
          };
        draw();
        spoilFor = draw;
      }
    }
    // The winter haze lies in the boundary layer, not at every height: the sky fog thins by e every 500 m above the
    // ground round the subject (a stable November boundary layer is 100 to 500 m deep; Stull, "An Introduction to
    // Boundary Layer Meteorology", 1988, ch. 12), so the drone shots look down through thin air onto the fields instead
    // of through ground-level haze over their whole path (they read as grey fields of fog with a uniform density).
    const fogOptions = (preset.sky.options as { fog?: { scaleHeight?: number; base?: number } }).fog;
    if (fogOptions) {
      fogOptions.scaleHeight = FAULD_HAZE_SCALE_HEIGHT;
      const [fx, fz] = settings.focus ?? FAULD_PLACES.crater;
      fogOptions.base = height(fx, fz);
    }
    const clouds = VolumetricClouds.attach(engine, {
      sky: preset.sky as never,
      type: sky.clouds,
      coverage: Math.min(0.95, (sky.weather.cloud ?? 0.4) + 0.05),
      // The grey deck is a stratocumulus sheet over the film's highest drone camera (FAULD_CLOUD_DECK), never round it.
      ...(sky.clouds === 'stratus' ? FAULD_CLOUD_DECK : {}),
    });
    disposers.push(() => clouds.dispose());
    const weather = new WeatherMachine(
      { ...WEATHER_PRESETS.clear, ...sky.weather, windDirection: 0.6 } as WeatherState,
      { seed },
    );
    disposers.push(() => weather.dispose());
    const drive = WeatherDrive.attach(engine, { weather, listener: engine.camera, clouds });
    disposers.push(() => drive.dispose?.());
    // The slot models: core meshes with their base colour maps, stood on the ground at their slot, turned about the
    // vertical. The cattle are a small herd grazing one field, both breeds, each turned its own way.
    const buildings: Record<string, Model[]> = {};
    if (settings.buildings ?? true)
      for (const [name, slot] of Object.entries(FAULD_SLOTS)) {
        if (!slot.model || !(slot.eras as readonly string[]).includes(era)) continue;
        const herd =
          slot.model === 'cattle'
            ? Array.from({ length: 14 }, (_, i) => {
                const a = i * 2.399963, // golden angle: the herd spread over the field without a grid
                  r = 9 * Math.sqrt(i + 0.5);
                return {
                  file: i % 3 === 2 ? 'cow_friesian' : 'cow_shorthorn',
                  at: [slot.at[0] + r * Math.cos(a), slot.at[1] + r * Math.sin(a)] as const,
                  turn: (i * 0.618034) % 1,
                };
              })
            : [{ file: slot.model, at: slot.at, turn: slot.turn }];
        buildings[name] = [];
        for (const one of herd) {
          const model = await loadGLTF(
            engine,
            join(library, `margo-library/fauld/buildings/${one.file}/${one.file}.gltf`),
            {
              extensions: [textured],
              ...(signal ? { signal } : {}),
            },
          );
          disposers.push(() => model.dispose());
          // Stood on the lowest ground under its footprint's centre, so no corner floats on a slope.
          model.root.setPosition([one.at[0], height(one.at[0], one.at[1]) - 0.15, one.at[1]]);
          model.root.setRotation([0, one.turn * 2 * Math.PI, 0]);
          buildings[name].push(model);
        }
      }
    const handle: FauldWorld = {
      era,
      world,
      farm,
      view,
      preset,
      clouds,
      weather,
      shadows,
      dof,
      meshes,
      buildings,
      height,
      look(position, target, fov = 45) {
        // The clods by their size from this camera, redrawn once it has moved a metre (a dolly's frames keep them).
        if (spoilFor && !(spoilEye && Math.hypot(...position.map((v, k) => v - spoilEye![k]!)) < 1)) {
          spoilFor([position[0], position[1], position[2]]);
          spoilEye = [...position];
        }
        engine.camera.position = [...position] as Vec3;
        engine.camera.target = [...target] as Vec3;
        engine.camera.fov = fov;
      },
      advanceTime(seconds) {
        drive.advanceTime(seconds);
        preset.sky.advanceTime?.(seconds);
      },
      settle: () => view.whenIdle(),
      dispose() {
        for (const d of disposers.reverse()) d();
        disposers.length = 0;
        for (const m of meshes) m.dispose?.();
      },
      [Symbol.dispose]() {
        this.dispose();
      },
    };
    return handle;
  } catch (error) {
    for (const d of disposers.reverse()) d();
    throw error;
  }
}
