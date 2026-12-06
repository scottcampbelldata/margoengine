/// <reference lib="esnext.disposable" preserve="true" />
// BiomeObjects (B6): a placement's stored objects and detail densities drawn through scatter. Each species mesh is a
// `ScatterTiles` (decision D3) fed with the tiles' 8-byte records as they stream around the camera; dead trees draw as
// snags; every detail species (grass, ferns, reeds) is a camera-following `Scatter` whose density map is the
// placement's detail map, so grass is drawn per frame and never stored. Meshes come from `@margoengine/procedural`
// (the `procedural:<name>` keys of the presets). Scatter, its tiles entry, procedural and core are loaded on attach.
import type * as ContactCheckModule from '@margoengine/scatter/contact-check';
import { rootPlateSize, type RootSoil } from './blast-damage.js';
import type { EngineKernel, Geometry, PbrMaterial } from '@margoengine/core';
import type { Scatter } from '@margoengine/scatter';
import type { ScatterTiles } from '@margoengine/scatter/tiles';
import type {
  ScatterBase,
  ScatterCrownLight,
  ScatterSkyOcclusion,
  ScatterStateSource,
  ScatterTextures,
} from '@margoengine/scatter';
import { fault, rangeError, typeError } from '../../shared/errors.js';
import type { BiomePlacement, PlacedSpecies, PlacedTile } from './placement.js';
import { captureScene } from '../../shared/scene-scope.js';
import { drawCapture, shareCapture } from '../../shared/capture.js';
import type { ScatterCapture } from '@margoengine/scatter';
import type { PassContext } from '@margoengine/core/extension';
import type { BiomeSeasons } from './seasons.js';
import type { ClearingMap, ClearingMapLook, ScatterClearingMap } from '@margoengine/scatter/clearing-map';
import type { BiomeWorld } from './world.js';

/** Settings of {@link BiomeObjects.attach}. */
export interface BiomeObjectsOptions {
  /**
   * u32 seed of the procedural trees' own meshes (a conifer's branch yaw, lengths and fronds), with the placement's
   * `seed` restocking a stand (KB-BIOMES-STANDSEED1). Default 1.
   */
  readonly meshSeed?: number;
  /** Height texture over `bounds` (r32float, texel centres on the rectangle's grid), read every frame. */
  readonly heightmap: () => GPUTexture | undefined;
  /** World rectangle the heightmap covers, `[minX, minZ, maxX, maxZ]`. */
  readonly bounds: readonly [number, number, number, number];
  /** Stored objects are drawn within this distance of the camera. Default 1,000 m. */
  readonly radius?: number;
  /**
   * Species off the canopy layer (shrubs, hedge shrubs, rocks, props) are drawn within this distance, at most `radius`.
   * A hedged countryside seen from a hill or a drone needs its hedge shrubs out to the view's reach: at 300 m a 2 m hedge
   * is about 26 pixels high through a 50 mm lens on a 1,920 pixel Super 35 frame (24.89 mm wide), and 5 pixels at 1,500 m.
   * Default 300 m.
   */
  readonly nearRadius?: number;
  /** Detail (grass, ferns) is drawn within this distance. Default 120 m. */
  readonly detailRadius?: number;
  /**
   * Screen-space tree LOD (KB-BIOMES-SCREENLOD1): a tree with detail levels hands its near and middle foliage to the
   * next ring once its sprays (the finest tenth of the foliage's area, see {@link foliageWidth}) would project under
   * this many viewport pixels through the camera's field of view, or at its ring distance, whichever comes first, so no
   * spray draws thinner than this before the imposter takes over (scatter `lodSize`). Default none: rings by distance
   * alone. On the timber-valley blowup (2160 rendered rows, 45 degrees) 1 px moved few rings and raised speckle in the
   * smoke band from 19.8 to 25.1 ppm early (47.4 to 48.4 mid), so it is not on by default. A conifer of
   * `@margoengine/procedural/conifers` always ends its near ring where the sky between its shoots (`ConiferLevels.shoot`)
   * projects under this many pixels, default 1: past that its cut-out draws an even veil (KB-PROCEDURAL-CROWNGAP1).
   */
  readonly lodPixels?: number;
  /** Metres per detail density texel. Default 2. */
  readonly detailResolution?: number;
  /**
   * Most bytes the detail density maps may take over all detail species (each map is one byte per texel over `bounds`,
   * kept on this thread and as a GPU texture). Default 128 MiB.
   */
  readonly detailBudget?: number;
  /**
   * How a grown broadleaf tree (`procedural:broadleaf`, the oak, beech and alder keys) draws in its far ring:
   * `'boards'` (default) the crossed boards of the species' far mesh; `'imposter'` bakes each tree form once into
   * octahedral imposters (`@margoengine/lod` `Imposter.bake` with `foliage`, drawn by scatter's `ImposterTiles`), on
   * WebGPU and the WebGL2 layer, closer to the near mesh in shape and colour. The imposter takes the light a mesh
   * takes (received shadows, haze, cloud shadows, and under `Shadows` the sunlight through its leaves). Boards stay the
   * default: under `Shadows` they read closer to the meshes on a sunlit crown, and the imposter needs
   * `@margoengine/lod` and about 45 MB of atlas a tree form. A tree also keeps its boards when it is seasonal, has a
   * `states` response, comes from the `meshes` registry or draws a part whose image is not pixel data, or when the
   * engine has no GPU device. Shadows are cast by the far mesh either way.
   */
  readonly farRing?: 'imposter' | 'boards';
  /**
   * Trees beyond `radius`, out to `far.radius` metres: a 12-triangle stand-in per tree over the world's `canopyCover`, up
   * to `far.count` of them (default 300,000), lit by the engine light, no shadows. Default none.
   */
  readonly far?: {
    readonly radius: number;
    readonly count?: number;
    readonly world: BiomeWorld;
    /** Drawn surface heights for the distant forest. Defaults to the objects' heightmap. */
    readonly heightmap?: () => GPUTexture | undefined;
    /** Density rules shared with the placed forest. */
    readonly graph?: import('./graph.js').PlacementGraph;
  };
  /**
   * Seasons from `@margoengine/biomes/seasons` over the placement's world: the foliage of species with `color.seasonal`
   * (and of every species and detail of a biome with `tint.seasonal`) takes `seasonalColor` of its base colour under the
   * state at the centre of `bounds`, and follows each `seasons.set`. Placement and instances are unchanged; only colour
   * moves. Default none: the colours stay as they are.
   */
  readonly seasons?: BiomeSeasons;
  /**
   * Meshes by key, drawn in place of the procedural mesh of the same key: a species or detail whose `mesh` is a key here
   * draws these parts (a model from an asset library, such as a scanned fir or a boulder, by its own key or over a
   * `procedural:<name>` one), and `procedural:snag` replaces the dead-tree mesh. Placement, density and records do not
   * change; only what each record draws. See {@link BiomeMeshPart}. Default none: every key draws its procedural mesh.
   */
  readonly meshes?: Readonly<Record<string, readonly BiomeMeshPart[]>>;
  /**
   * Burnt and flooded plants: the plant state response of each part (`PlantStates.plant()` from
   * `@margoengine/scatter/states`), by mesh key and part kind, or undefined to leave that part as it is (stone, say).
   * Asked once per part at attach; species and details alike. Default none.
   * @example states: (key, kind) => (kind === 'stone' ? undefined : kind === 'bark' ? trunks : crowns)
   */
  readonly states?: (key: string, kind: 'bark' | 'foliage' | 'stone') => ScatterStateSource | undefined;
  /**
   * What a blast left of each object (`blastFate` of ./blast-damage.ts read from a ground load): given the object's world
   * x and z, its species key (`'<biome>/<species>'`) and scale, `'broken'` draws it as a snag (its stem snapped, the
   * crown gone), `'uprooted'` leaves it out, `'standing'` draws it as it was. Read when a tile goes onto the GPU. Default
   * none: every object stands.
   */
  readonly fate?: (x: number, z: number, species: string, scale: number) => ObjectFate;
  /**
   * Objects meet the ground they stand on: stones darken and, on damp ground, mossen at the foot, trunks take soil on
   * theirs (`ScatterOptions.base`), trees keep exp(-0.5 x stand cover) of the sky's light at the ground line, all
   * of it from half their height up (`ScatterOptions.skyOcclusion`), and their foliage keeps exp(-1.2) of it at the
   * crown's axis, all of it at the outer tips (`skyOcclusion.crown`). Default true. A species' `sink` and `alignToGround` apply either
   * way.
   */
  readonly contact?: boolean;
  /**
   * Binds every scatter the objects draw for the per-frame contact check (`bindScatterContacts` of
   * `@margoengine/scatter/contact-check`): trunks, stones and plants on the ground, a tree's other parts hung on its
   * trunk, detail plants and far stand-ins on the ground. The engine needs a contact terrain (`BiomeView` binds its own).
   * Default false.
   */
  readonly bindContacts?: boolean;
  /**
   * Takes the footprints of each held tile's stones and trunks as tiles come and go: `set(key, [x, z, radius, kind,
   * ...])`, world metres, kind 0 a trunk and 1 a stone, and `remove(key)`. A `TerrainGroundContact` of
   * `@margoengine/terrain/ground-contact` takes them and draws the soil and contact shade there. Default none.
   */
  readonly ground?: {
    set(key: string, footprints: ArrayLike<number>): void;
    remove(key: string): void;
    /** The baked contact mask, when the ground has one: detail opens around the feet it holds (`groundCover`). */
    mask?(): ClearingMap | undefined;
  };
  /**
   * How detail (grass, ferns) answers `ground`'s mask: it thins out and stands shorter in the soil ring around every
   * trunk and stone, so the ring shows (`clearingMap` of `@margoengine/scatter/clearing-map`, whose defaults it takes).
   * False leaves the detail as it is. Needs a `ground` with a `mask()`. Default on.
   */
  readonly groundCover?: false | ClearingMapLook;
  /**
   * Blade grass (`procedural:grass` details drawn as `@margoengine/scatter/grass` tussocks): `cured`, the share of
   * cured (dead, straw coloured) blades, 0 to 1. Grass cures as it dries: `herbaceousCuring` of
   * `@margoengine/biomes/fuel` gives the share for a live herbaceous fuel moisture. Default GrassScatter's own 0.2, a
   * living sward in the growing season.
   */
  readonly grass?: { readonly cured?: number };
}

/** Vertex data of a registry mesh: positions and normals (xyz per vertex, metres, y up, the base at y = 0) and triangles. */
export interface BiomeMeshData {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/**
 * One part of a registry mesh (`BiomeObjectsOptions.meshes`): one colour and one look, drawn as one scatter of the
 * species' records. A tree is usually two parts (bark and foliage); a rock one.
 */
export interface BiomeMeshPart {
  /** The part's vertices, or one set per LOD ring (near, middle, far), finest first. */
  readonly geometry: BiomeMeshData | readonly [BiomeMeshData, BiomeMeshData, BiomeMeshData];
  /** Albedo, linear RGB 0..1 (a textured model's mean texture colour). Per-object tint follows `kind`. */
  readonly color: readonly [number, number, number];
  /** `'bark'`, `'foliage'` (sways, shades as clusters, follows the seasons) or `'stone'` (does not sway). */
  readonly kind: 'bark' | 'foliage' | 'stone';
  /**
   * The part's texture maps, as its glTF material holds them (a scanned fir's bark or needle cards): `uvs` per vertex of
   * each geometry and the base colour (with an alpha cut-out that also shapes the shadows), normal and
   * occlusion-roughness-metal maps. See `ScatterTextures` in `@margoengine/scatter`. With maps, `color` multiplies the
   * base colour map (the glTF factor): `[1, 1, 1]` draws it as authored. Default none: `color` alone.
   */
  readonly textures?: ScatterTextures;
  /**
   * Sunlight through thin leaves, as `ScatterOptions.leafTransmission` of `@margoengine/scatter`: set it `true` for a
   * foliage part of single leaves or fronds without a cut-out texture. Default: scatter's own, on for a part whose
   * textures cut its leaf cards out.
   */
  readonly leafTransmission?: boolean | readonly [number, number, number];
  /**
   * The sun's beam a foliage part's leaves lose to their own crown before it shines through them, as
   * `ScatterOptions.crownLight` of `@margoengine/scatter`: the crown's envelope about the tree's axis and its
   * extinction. Only for cards that fill a crown, never single leaves or fronds; needs the leaf light on. Default none
   * (the procedural broadleaves give their own, from `BroadleafLevels.crown`).
   */
  readonly crownLight?: ScatterCrownLight;
}

/**
 * Checks a registry of {@link BiomeMeshPart} by key.
 * @throws TypeError for a malformed registry or part; RangeError for a colour outside 0..1, vertex data whose lengths
 *   are not whole vertices and triangles, or an index past the last vertex.
 */
export function checkBiomeMeshes(
  meshes: unknown,
): asserts meshes is Readonly<Record<string, readonly BiomeMeshPart[]>> {
  if (typeof meshes !== 'object' || meshes === null || Array.isArray(meshes))
    throw typeError('BiomeObjects meshes must be an object of mesh parts by key', 'biomes');
  for (const [key, parts] of Object.entries(meshes as Record<string, unknown>)) {
    if (!Array.isArray(parts) || parts.length === 0)
      throw typeError(`BiomeObjects meshes.${key} must be a non-empty array of parts`, 'biomes');
    for (const part of parts as BiomeMeshPart[]) {
      if (typeof part !== 'object' || part === null || !(part.kind in OBJECT_LOOKS))
        throw typeError(`BiomeObjects meshes.${key}: each part needs a kind of bark, foliage or stone`, 'biomes');
      const c = part.color as unknown as ArrayLike<unknown>;
      if (!c || c.length !== 3 || !Array.from(c).every((v) => typeof v === 'number' && v >= 0 && v <= 1))
        throw rangeError(`BiomeObjects meshes.${key}: color must be three linear RGB values 0 to 1`, 'biomes');
      const rings = Array.isArray(part.geometry)
        ? (part.geometry as readonly BiomeMeshData[])
        : [part.geometry as BiomeMeshData];
      if (rings.length !== 1 && rings.length !== 3)
        throw typeError(`BiomeObjects meshes.${key}: geometry is one mesh or three (near, middle, far)`, 'biomes');
      if (
        part.textures !== undefined &&
        (typeof part.textures !== 'object' || part.textures === null || typeof part.textures.uvs !== 'object')
      )
        throw typeError(`BiomeObjects meshes.${key}: textures need uvs and maps (ScatterTextures)`, 'biomes');
      for (const d of rings) {
        if (
          !d ||
          typeof d.positions?.length !== 'number' ||
          typeof d.normals?.length !== 'number' ||
          typeof d.indices?.length !== 'number'
        )
          throw typeError(`BiomeObjects meshes.${key}: geometry needs positions, normals and indices`, 'biomes');
        const n = d.positions.length / 3;
        if (
          !Number.isInteger(n) ||
          n === 0 ||
          d.normals.length !== d.positions.length ||
          d.indices.length % 3 ||
          !d.indices.length
        )
          throw rangeError(
            `BiomeObjects meshes.${key}: positions and normals must be equal whole vertices and indices whole triangles`,
            'biomes',
          );
        for (let i = 0; i < d.indices.length; i++)
          if (!(d.indices[i] >= 0 && d.indices[i] < n && Number.isInteger(d.indices[i])))
            throw rangeError(
              `BiomeObjects meshes.${key}: index ${d.indices[i]} is past the last vertex ${n - 1}`,
              'biomes',
            );
      }
    }
  }
}

/** Default {@link BiomeObjectsOptions.detailBudget}: 128 MiB of detail maps. */
export const DETAIL_BUDGET = 134_217_728;

/**
 * Whether the detail maps of `species` detail species over `bounds`, one texel every `resolution` metres, fit `budget`
 * bytes and textures of at most `limit` texels a side (the device's largest 2D texture).
 */
export function detailFits(
  bounds: readonly [number, number, number, number],
  resolution: number,
  species: number,
  limit: number,
  budget = DETAIL_BUDGET,
): boolean {
  const width = Math.ceil((bounds[2] - bounds[0]) / resolution), // float division: view only
    depth = Math.ceil((bounds[3] - bounds[1]) / resolution); // float division: view only
  return width <= limit && depth <= limit && width * depth * species <= budget;
}

/**
 * Colours (linear RGB) of the procedural meshes' parts. Each canopy tree has its own green: broadleaf a mid green,
 * birch a lighter yellow green, palm a fresh green, conifer a darker blue green (needles).
 */
const BARK = [0.22, 0.14, 0.08] as const,
  // A root plate's soil, freshly torn and wet: GroundChange's freshly cut soil (@margoengine/terrain/ground-change
  // `soil`, [0.3, 0.21, 0.13]) at its fully wet albedo (`wetDarkening`, 0.55).
  ROOT_PLATE = [0.165, 0.1155, 0.0715] as const,
  LEAF = [0.14, 0.3, 0.05] as const,
  BIRCH = [0.26, 0.36, 0.07] as const,
  PALM = [0.1, 0.32, 0.07] as const,
  NEEDLE = [0.04, 0.17, 0.07] as const,
  // Granite: ECOSTRESS Spectral Library 1.0 samples Granite_H2, H3 and H5 (JHU, directional hemispherical), the mean of
  // @margoengine/materials measured `granite`. Until 2026-11-28 it was (0.4, 0.37, 0.33), half again too bright.
  STONE = [0.2709, 0.224, 0.1869] as const,
  GREEN_GRASS = [0.1617, 0.2024, 0.0917] as const,
  // A living grass blade's upper surface, as a Cook-Torrance fit of its measured BRDF: the cuticle's refractive index and
  // the RMS slope of its facets. Wheat (Triticum durum) measured by conoscope: n 1.32, slope 0.46 across the veins and
  // 0.18 along them (A. Comar, F. Baret, G. Obein, L. Simonot, D. Meneveaux, F. Vienot and B. de Solan, "ACT: A leaf BRDF
  // model taking into account the azimuthal anisotropy of monocotyledonous leaf surface", Remote Sensing of Environment
  // 143, 2014, 112-121, https://doi.org/10.1016/j.rse.2013.12.006); an isotropic surface of the same mean square slope
  // per axis, sqrt((0.46^2 + 0.18^2) / 2) = 0.349. The renderer's surface is isotropic.
  BLADE_SURFACE = [1.32, 0.3493] as const,
  // glTF roughness of a living grass blade: GGX alpha about Beckmann's RMS slope, roughness its square root.
  BLADE_ROUGHNESS = Math.sqrt(BLADE_SURFACE[1]),
  DRY = [0.45, 0.33, 0.11] as const,
  // A green leaf reflects about a tenth of green light and half that of blue and red (PROSPECT, Jacquemoud and Baret
  // 1990; LOPEX93 leaf spectra, Hosgood et al. 1995).
  SHRUB = [0.065, 0.11, 0.035] as const,
  // Dwarf birch: copper-red twigs and small leaves, darker green above (Betula nana L.).
  TWIG = [0.11, 0.045, 0.028] as const,
  DWARF_BIRCH = [0.07, 0.105, 0.025] as const;

/**
 * Per-instance tint and leaf-cluster shading of each kind of part (scatter's `variation` and `clusters`): leaves vary
 * most and shade as clumps about 0.6 m across; bark and stone vary a little and stay smooth.
 */
const OBJECT_LOOKS = {
  foliage: { variation: { hue: 0.06, value: 0.15 }, clusters: 0.6 },
  bark: { variation: { hue: 0.02, value: 0.1 } },
  stone: { variation: { hue: 0.02, value: 0.1 } },
} as const;

// How objects meet the ground (`contact`). Sky light falls off with the leaves above, exponentially (Monsi and Saeki
// 1953; English translation 2005, Annals of Botany 95:549, https://doi.org/10.1093/aob/mci052). A crown's outer
// needles also see the sky from the side, so only a tree's lower half is shaded, to an optical depth of 0.7 at the
// ground, scaled by the share of its stand the species closes. Inside the crown the foliage shades itself
// (`skyOcclusion.crown`): that darkens each crown's middle against its tips, so overlapping crowns stand apart. All
// three numbers are chosen on rendered stands: the depth of 2 of a closed canopy seen from straight above, over whole
// trees, turned the crowns black and merged them.
const CANOPY_DEPTH = 0.5,
  CROWN_DEPTH = 1.2,
  // A species without a `stands` rule counts as half closed (chosen).
  OPEN_COVER = 0.5,
  // Linear albedo: forest soil and litter splashed on a trunk's foot (inside CLM5's dry soil range 0.08 to 0.36 in the
  // near infrared; the value is chosen), and the damp moss of RockSurface (@margoengine/terrain/rock-surface).
  SOIL = [0.1, 0.08, 0.055] as const,
  MOSS = [0.07, 0.1, 0.03] as const,
  // Ground materials under which stones grow moss at their foot; stones of a desert or a bare field only darken.
  DAMP_GROUND: readonly string[] = ['grass', 'meadow', 'moss', 'needles', 'leaf-litter', 'tundra', 'mud'];

/**
 * The width of a mesh's finest foliage: the area-weighted tenth percentile, over its triangles, of each triangle's
 * narrowest width (twice its area over its longest edge), in mesh units. A leaf spray or needle band is a strip of
 * triangles, so this is about the strip's width at its thin end; nine tenths of the area is at least this wide.
 * Screen-space LOD switches when this projects under a pixel (Luebke, Reddy, Cohen, Varshney, Watson and Huebner 2003,
 * Level of Detail for 3D Graphics, ch. 4: the projected size of a level's geometric error picks the level).
 */
export function foliageWidth(geometry: {
  readonly vertices: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}): number {
  const v = geometry.vertices,
    ix = geometry.indices,
    rows: [number, number][] = [];
  let total = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) {
    const a = ix[t] * 6,
      b = ix[t + 1] * 6,
      c = ix[t + 2] * 6,
      ux = v[b] - v[a],
      uy = v[b + 1] - v[a + 1],
      uz = v[b + 2] - v[a + 2],
      wx = v[c] - v[a],
      wy = v[c + 1] - v[a + 1],
      wz = v[c + 2] - v[a + 2],
      area = 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx),
      longest = Math.max(
        Math.hypot(ux, uy, uz),
        Math.hypot(wx, wy, wz),
        Math.hypot(v[c] - v[b], v[c + 1] - v[b + 1], v[c + 2] - v[b + 2]),
      );
    if (area > 0 && longest > 0) {
      rows.push([(2 * area) / longest, area]); // float division: view only
      total += area;
    }
  }
  rows.sort((x, y) => x[0] - y[0]);
  let sum = 0;
  for (const [width, area] of rows) if ((sum += area) >= 0.1 * total) return width;
  return 0;
}

/** Scatter `lodSize` of a form whose foliage has detail levels: its near and middle foliage widths, or none. */
function screenLod(form: readonly Part[]): [number, number] | undefined {
  const foliage = form.find((part) => part.kind === 'foliage' && Array.isArray(part.geometry));
  if (!foliage) return undefined;
  const [near, middle] = foliage.geometry as readonly [Geometry, Geometry, Geometry],
    a = foliageWidth(near),
    b = foliageWidth(middle);
  return a > 0 && b > 0 ? [Math.min(a, b), b] : undefined;
}

/** The foot and sky options of one part of a species whose mesh stands `height` metres at scale 1. */
function standingLooks(
  kind: Kind,
  tree: boolean,
  height: number,
  cover: number | undefined,
  damp: boolean,
  crown: number,
): { base?: ScatterBase; skyOcclusion?: ScatterSkyOcclusion } {
  if (!(height > 0)) return {};
  if (kind === 'stone')
    return {
      base: { height: Math.min(0.25, height / 3), shade: 0.5, ...(damp ? { tint: MOSS, amount: 0.65 } : {}) },
    };
  return {
    ...(kind === 'bark' ? { base: { height: Math.min(0.35, height / 4), shade: 0.4, tint: SOIL, amount: 0.6 } } : {}),
    ...(tree
      ? {
          skyOcclusion: {
            depth: CANOPY_DEPTH * (cover ?? OPEN_COVER),
            height: height / 2,
            ...(kind === 'foliage' && crown > 0 ? { crown: { depth: CROWN_DEPTH, radius: crown, top: height } } : {}),
          },
        }
      : {}),
  };
}

/** The widest reach across the ground of a part's near mesh, over the vertices below `under` metres. */
function reachOf(geometry: Part['geometry'], under = Infinity): number {
  const near = (Array.isArray(geometry) ? geometry[0] : geometry) as { readonly vertices?: ArrayLike<number> };
  let reach = 0;
  for (let i = 0; i < (near.vertices?.length ?? 0); i += 6)
    if (near.vertices![i + 1] < under) reach = Math.max(reach, Math.hypot(near.vertices![i], near.vertices![i + 2]));
  return reach;
}

// The share of a crown's radius that a tree's litter apron takes as its footprint radius: with TerrainGroundContact's
// trunk profile (soil exp(-s / 1.1 r) to 3 r past it) the soil then fades out about at the crown's edge. Litter and duff
// under pines and western mixed conifers are greater inside the crown than outside it (Prichard et al. 2025, "Forest
// floor properties in pine forests of the southeastern and western United States", Fire Ecology 21:85,
// https://doi.org/10.1186/s42408-025-00429-5).
// The share is chosen on rendered stands.
const LITTER_REACH = 0.3;

/**
 * A part's colour jitter under its species' `color`: the hue and value the rule gives, else the part kind's own. A hue
 * past half a turn either way covers the circle already.
 */
const jitterOf = (
  own: { readonly hue: number; readonly value: number },
  color: { readonly hue?: number; readonly value?: number },
): { hue: number; value: number } => ({ hue: Math.min(0.5, color.hue ?? own.hue), value: color.value ?? own.value });

/** The widest reach across the ground of a form's foliage, 0 for a form without any. */
const crownOf = (form: readonly Part[]): number =>
  Math.max(0, ...form.map((part) => (part.kind === 'foliage' ? reachOf(part.geometry) : 0)));

/**
 * A form's footprint at scale 1: a stone's from its widest reach across the ground; a tree's from its bark's widest
 * reach below 0.3 m, or `LITTER_REACH` of its crown's reach where that is wider. Plants of other layers leave none.
 */
function footOf(form: readonly Part[], tree: boolean): Foot | undefined {
  for (const part of form) {
    const stone = part.kind === 'stone';
    if (!stone && !(tree && part.kind === 'bark')) continue;
    const reach = reachOf(part.geometry, stone ? Infinity : 0.3);
    if (!(reach > 0)) continue;
    // A stone's widest corner reaches past its mean outline.
    if (stone) return { radius: reach * 0.8, kind: 1 };
    return { radius: Math.max(reach, LITTER_REACH * crownOf(form)), kind: 0 };
  }
  return undefined;
}

/** The top of a part's mesh above its origin at scale 1 (its near ring), 0 for one without vertices. */
function meshTop(geometry: Part['geometry']): number {
  const near = (Array.isArray(geometry) ? geometry[0] : geometry) as { readonly vertices?: ArrayLike<number> };
  let top = 0;
  for (let i = 1; i < (near.vertices?.length ?? 0); i += 6) top = Math.max(top, near.vertices![i]);
  return top;
}

/** The mesh detail level of each LOD ring (near, middle, far) of stored objects: `@margoengine/procedural`'s `detail`. */
const OBJECT_LOD_DETAIL = [2, 1, 0] as const;

type Procedural = typeof import('@margoengine/procedural');
type Conifers = typeof import('@margoengine/procedural/conifers');
type Broadleaves = typeof import('@margoengine/procedural/broadleaves');
/** The optional tree generators a key may need, loaded only when one names them. */
type Trees = { conifers?: Conifers; broadleaves?: Broadleaves };
type Data = { positions: ArrayLike<number>; normals: ArrayLike<number>; indices: ArrayLike<number> };
type Kind = keyof typeof OBJECT_LOOKS;
/** The options with no default value. */
type Optional =
  | 'heightmap'
  | 'bounds'
  | 'far'
  | 'seasons'
  | 'meshes'
  | 'states'
  | 'fate'
  | 'contact'
  | 'bindContacts'
  | 'ground'
  | 'groundCover'
  | 'grass'
  | 'lodPixels'
  | 'farRing'
  | 'meshSeed';
/** What one form of a species presses into the ground: its radius at scale 1, and 0 a trunk or 1 a stone. */
type Foot = { readonly radius: number; readonly kind: 0 | 1 };
/** A mesh part: one geometry, or one per LOD ring (near, middle, far) for meshes with detail levels. */
type Part = {
  geometry: Geometry | readonly [Geometry, Geometry, Geometry];
  color: readonly [number, number, number];
  kind: Kind;
  blades?: boolean;
  textures?: ScatterTextures;
  /** Scatter's `leafTransmission`: set for thin leaves without a cut-out texture, else scatter's default. */
  leafTransmission?: BiomeMeshPart['leafTransmission'];
  /** Scatter's `crownLight`: a crown's own leaves between the sun and a leaf (the procedural broadleaves' cards). */
  crownLight?: ScatterCrownLight;
  /**
   * The mean linear colour a textured part's image carries under its white `color` (a broadleaf's leaf atlas): the
   * seasons tint such a part by the ratio of the tinted mean to the mean, which is exact at the mean.
   */
  mean?: readonly [number, number, number];
  /**
   * The part's measured surface roughness (glTF, the square root of GGX alpha), where its leaf has a measured BRDF: a
   * broadleaf's canopy takes its species' fitted cuticle slope, a living grass or reed blade the wheat leaf's. Unset keeps
   * the rough default 0.85.
   */
  roughness?: number;
  /**
   * Scatter `lodSize` the form's rings take whatever `lodPixels` says: a conifer's near ring ends where its shoots no
   * longer hold a pixel (`ConiferLevels.shoot`), its middle ring at its distance.
   */
  lodSize?: readonly [number, number];
};
type Modules = {
  tiles: typeof import('@margoengine/scatter/tiles');
  scatter: typeof import('@margoengine/scatter');
  /** Loaded only when a detail draws `procedural:grass` and the `meshes` registry does not replace it. */
  grass?: typeof import('@margoengine/scatter/grass');
  procedural: Procedural;
  core: typeof import('@margoengine/core');
  /** Loaded only when a species, detail or snag key names a conifer of `@margoengine/procedural/conifers`. */
  conifers?: Conifers;
  /** Loaded only when a species or detail key names a broadleaf of `@margoengine/procedural/broadleaves`. */
  broadleaves?: Broadleaves;
  /** Loaded only when the placement has detail and `ground` has a mask for it to open around. */
  clearing?: typeof import('@margoengine/scatter/clearing-map');
  /** Loaded only when a broadleaf may draw its far ring as imposters (`farRing`). */
  imposters?: {
    lod: typeof import('@margoengine/lod');
    scatter: typeof import('@margoengine/scatter/imposter');
  };
  /** Loaded only with `bindContacts`. */
  contacts?: typeof ContactCheckModule;
};

/** Whether a detail key draws as GrassScatter blades: `procedural:grass` that the `meshes` registry leaves alone. */
const isBladeGrass = (key: string, own: Readonly<Record<string, unknown>>): boolean =>
  key === 'procedural:grass' && !Object.hasOwn(own, key);

/**
 * Baked broadleaf levels by `species/age/condition`, the arguments {@link partsOf} passes. `broadleafLevels` is a pure
 * function of them and every consumer copies what it reads (core's Geometry, scatter's textures, lod's imposter), so
 * one bake serves every placement species and every attach. A mature oak's far ring solve takes seconds
 * (KB-PROCEDURAL-OAKBLOB1); before this cache each attach baked it once per species that used it
 * (KB-BIOMES-BROADLEAFREBAKE1). The key space is closed (3 species, 4 ages, bare); 8 entries of about 5 MiB each.
 */
const BROADLEAF_LEVELS = new Map<string, ReturnType<Broadleaves['broadleafLevels']>>();
const BROADLEAF_LEVELS_KEPT = 8;

/** The baked levels of a broadleaf, from {@link BROADLEAF_LEVELS} or baked now and kept (least recently used first out). */
function broadleafLevelsOf(
  broadleaves: Broadleaves,
  species: Parameters<Broadleaves['broadleafLevels']>[0],
  age: NonNullable<Parameters<Broadleaves['broadleafLevels']>[1]>['age'],
  condition: NonNullable<Parameters<Broadleaves['broadleafLevels']>[1]>['condition'],
): ReturnType<Broadleaves['broadleafLevels']> {
  const key = `${species}/${age}/${condition}`,
    kept = BROADLEAF_LEVELS.get(key);
  if (kept) {
    BROADLEAF_LEVELS.delete(key);
    BROADLEAF_LEVELS.set(key, kept);
    return kept;
  }
  // Kept only once the bake returns: it is synchronous and takes no signal, so an abort never leaves a partial entry.
  const levels = broadleaves.broadleafLevels(species, { age, condition });
  BROADLEAF_LEVELS.set(key, levels);
  if (BROADLEAF_LEVELS.size > BROADLEAF_LEVELS_KEPT) BROADLEAF_LEVELS.delete(BROADLEAF_LEVELS.keys().next().value!);
  return levels;
}

/** Charred bark, linear RGB: a burnt conifer's stem. */
const CHAR = [0.035, 0.03, 0.028] as const;

/**
 * The parts of a mesh key: trees are wood and foliage, the rest one mesh. Unknown keys draw as a shrub. Meshes with
 * detail levels (trees, palms, birch, acacia, shrubs) give each part the {@link OBJECT_LOD_DETAIL} chain, one geometry
 * per LOD ring, as do rocks (finer subdivision near); the others (cacti, snags, ground cover) one geometry for every ring.
 */
function partsOf(
  key: string,
  p: Procedural,
  make: (data: Data) => Geometry,
  meshes?: Readonly<Record<string, readonly BiomeMeshPart[]>>,
  trees: Trees = {},
  seed = 1,
  meshSeed = 1,
): Part[] {
  const { conifers, broadleaves } = trees;
  const own = meshes && Object.hasOwn(meshes, key) ? meshes[key] : undefined;
  if (own)
    return own.map((part) => ({
      geometry: Array.isArray(part.geometry)
        ? ((part.geometry as readonly Data[]).map(make) as unknown as [Geometry, Geometry, Geometry])
        : make(part.geometry as Data),
      color: part.color,
      kind: part.kind,
      ...(part.textures ? { textures: part.textures } : {}),
      ...(part.leafTransmission !== undefined ? { leafTransmission: part.leafTransmission } : {}),
      ...(part.crownLight ? { crownLight: part.crownLight } : {}),
    }));
  const name = key.startsWith('procedural:') ? key.slice(11) : key,
    chain = <T>(level: (detail: 0 | 1 | 2) => T) => OBJECT_LOD_DETAIL.map(level) as [T, T, T],
    rings = (list: readonly [Data, Data, Data]) => list.map(make) as unknown as [Geometry, Geometry, Geometry],
    tree = (
      levels: [{ trunk: Data; canopy: Data }, ...{ trunk: Data; canopy: Data }[]],
      leaf: readonly [number, number, number],
      // Thin leaves pass sunlight (the palm's fronds); closed lobes and skirts stand for whole leaf masses and do not.
      thin = false,
    ) => {
      const many = levels.length === 3,
        pick = (part: 'trunk' | 'canopy') =>
          many ? rings(levels.map((t) => t[part]) as unknown as [Data, Data, Data]) : make(levels[0][part]);
      return [
        { geometry: pick('trunk'), color: BARK, kind: 'bark' as const },
        ...(levels[0].canopy.indices.length
          ? [
              {
                geometry: pick('canopy'),
                color: leaf,
                kind: 'foliage' as const,
                ...(thin ? { leafTransmission: true } : {}),
              },
            ]
          : []),
      ];
    };
  /** A shrub's wood and leaves. */
  const shrubParts = (
    stems: readonly [Data, Data, Data],
    leaves: readonly [Data, Data, Data],
    wood: readonly [number, number, number],
    leaf: readonly [number, number, number],
  ): Part[] => [
    { geometry: rings(stems), color: wood, kind: 'bark' },
    { geometry: rings(leaves), color: leaf, kind: 'foliage', leafTransmission: true },
  ];
  const conifer = conifers?.parseConiferKey(name);
  if (conifers && conifer) {
    // A northern Rockies conifer: near and middle meshes and, for a live tree, the imposter in the far ring. The canopy
    // draws white: its needle colour is in its image (solid for the nearer rings, the baked cut-out for the cards).
    const levels = conifers.coniferLevels(conifer.species, {
        age: conifer.age,
        condition: conifer.condition,
        seed: meshSeed,
      }),
      bark = conifer.condition === 'burnt' ? CHAR : conifers.CONIFER_SPECIES[conifer.species].bark,
      // Sunlight through its needles: its genus's measured value, else scatter's broad-leaf default (the cedar).
      through = conifers.CONIFER_SPECIES[conifer.species].transmittance,
      all = (list: readonly [Data, Data, Data]) => list.map(make) as unknown as [Geometry, Geometry, Geometry];
    return [
      { geometry: all(levels.trunk), color: bark, kind: 'bark' },
      ...(levels.textures
        ? [
            {
              geometry: all(levels.canopy),
              color: [1, 1, 1] as const,
              kind: 'foliage' as const,
              textures: levels.textures,
              ...(through ? { leafTransmission: through } : {}),
              // The crown's own shoots between the sun and a spray: without them every backlit spray glowed and the
              // crown flattened (KB-SCATTER-CONIFERBACKLIT1).
              ...(levels.crown ? { crownLight: levels.crown } : {}),
              // Its near ring hands over where the sky between its shoots falls under a pixel: nearer, the cut-out
              // draws shoots; past it, an even veil of partial coverage the middle ring's whole sprays draw better
              // (KB-PROCEDURAL-CROWNGAP1). Scatter's limit on a ring size is 1,000 m: the middle ring ends at its distance.
              ...(levels.shoot ? { lodSize: [levels.shoot, 1000] as const } : {}),
            },
          ]
        : []),
    ];
  }
  const broadleaf = broadleaves?.parseBroadleafKey(name);
  if (broadleaves && broadleaf) {
    // An oak, beech or alder grown with limbs and leaf-spray cards (KB-PROCEDURAL-OAKBLOB1): near and middle meshes and,
    // for a leafed tree, the imposter in the far ring. The canopy draws white: its leaf colour is in the atlas image.
    const levels = broadleafLevelsOf(broadleaves, broadleaf.species, broadleaf.age, broadleaf.condition),
      all = (list: readonly [Data, Data, Data]) => list.map(make) as unknown as [Geometry, Geometry, Geometry];
    return [
      { geometry: all(levels.trunk), color: broadleaves.BROADLEAF_SPECIES[broadleaf.species].bark, kind: 'bark' },
      ...(levels.textures
        ? [
            {
              geometry: all(levels.canopy),
              color: [1, 1, 1] as const,
              kind: 'foliage' as const,
              textures: levels.textures,
              mean: broadleaves.BROADLEAF_SPECIES[broadleaf.species].leaves,
              // The leaf's measured upper surface: GGX alpha about Beckmann's RMS slope, roughness its square root.
              roughness: Math.sqrt(broadleaves.BROADLEAF_SPECIES[broadleaf.species].surface[1]),
              // The crown's own leaves between the sun and a card: the shadow map's texels are wider than a crown
              // (KB-SCATTER-LEAFBACKLIT1).
              ...(levels.crown ? { crownLight: levels.crown } : {}),
            },
          ]
        : []),
    ];
  }
  switch (name) {
    case 'broadleaf':
      return tree(
        chain((detail) => p.generateTreeMesh('broadleaf', { detail })),
        LEAF,
      );
    case 'conifer':
      return tree(
        chain((detail) => p.generateTreeMesh('conifer', { detail })),
        NEEDLE,
      );
    case 'palm':
      return tree(
        chain((detail) => p.generatePalmMesh({ detail })),
        PALM,
        true,
      );
    case 'birch':
      return tree(
        chain((detail) => p.generateBirchMesh({ detail })),
        BIRCH,
      );
    case 'acacia':
      return tree(
        chain((detail) => p.generateAcaciaMesh({ detail })),
        DRY,
      );
    case 'snag':
      return tree([p.generateSnagMesh()], LEAF);
    // The stump a snapped stem leaves (BiomeObjects' fate; the stem itself is the species' own mesh laid down).
    case 'stump':
      return tree([p.generateStumpMesh()], LEAF);
    case 'rock':
      // Subdivided finer up close (2,880, 720 and 180 triangles), so a stone a metre or two from the lens shows no facets.
      return [
        {
          geometry: rings(chain((detail) => p.generateRockMesh(seed, undefined, { detail }))),
          color: STONE,
          kind: 'stone',
        },
      ];
    case 'cactus':
      return [{ geometry: make(p.generateCactusMesh()), color: [0.13, 0.3, 0.1], kind: 'bark' }];
    case 'tundra-shrub':
      return shrubParts(
        chain((detail) => p.generateTundraShrubStemsMesh({ detail })),
        chain((detail) => p.generateTundraShrubMesh({ detail })),
        TWIG,
        DWARF_BIRCH,
      );
    case 'grass':
      // Green grass leaves: ripgut brome and wild oat, ECOSTRESS Spectral Library 1.0 samples VH350 and VH352, the
      // path of looks.ts. Until 2026-11-28 it was (0.2, 0.4, 0.06), twice the measured green and half the blue.
      return [
        {
          geometry: make(p.generateGrassMesh(3)),
          color: GREEN_GRASS,
          kind: 'foliage',
          blades: true,
          roughness: BLADE_ROUGHNESS,
        },
      ];
    case 'fern':
      return [
        { geometry: make(p.generateFernMesh()), color: [0.08, 0.28, 0.07], kind: 'foliage', leafTransmission: true },
      ];
    case 'sedge':
      // Cured grass leaves: wild oat litter, ECOSTRESS Spectral Library 1.0 samples VH354 and VH355 (looks.ts).
      return [{ geometry: make(p.generateSedgeMesh()), color: [0.35, 0.24, 0.1], kind: 'foliage', blades: true }];
    case 'lichen':
      // Pale and without green vegetation's peak at 0.55 um (Petzold and Goward, "Reflectance spectra of subarctic
      // lichens", Remote Sensing of Environment 24(3), 1988, https://doi.org/10.1016/0034-4257(88)90020-X); the value
      // itself is chosen.
      return [{ geometry: make(p.generateLichenMesh()), color: [0.27, 0.26, 0.19], kind: 'foliage' }];
    case 'reeds':
      // Living reed leaves (Poaceae) take the measured blade surface; the cured sedge above keeps the rough default.
      return [
        {
          geometry: make(p.generateReedMesh()),
          color: [0.36, 0.34, 0.11],
          kind: 'foliage',
          blades: true,
          roughness: BLADE_ROUGHNESS,
        },
      ];
    default:
      return shrubParts(
        chain((detail) => p.generateShrubStemsMesh({ detail })),
        chain((detail) => p.generateShrubMesh({ detail })),
        BARK,
        SHRUB,
      );
  }
}

/**
 * Seeded stones a `procedural:rock` species draws (KB-BIOMES-ROCKSEED1): seeds 1 to 8 cycle the five forms of
 * `generateRockMesh` (block, slab, wedge, shard, pebble) with their own proportions and joint planes, and each record
 * draws the form its variant nibble picks, so a talus field holds eight silhouettes and no stone is a turned copy of
 * its neighbour. Before 2026-11-28 every stone of every species was seed 1.
 */
const ROCK_FORM_COUNT = 8;

/**
 * The forms a species key draws, each a list of parts: eight seeded stones for `procedural:rock` (unless `meshes`
 * replaces it), one form for every other key.
 */
/** Height of the stump a snapped stem leaves, m (`generateStumpMesh`): the stem lies from there. */
const STUMP_HEIGHT = 0.8;

/**
 * A standing geometry laid down along +X: a quarter turn about +Z (its height runs along +X, its +X points down; the
 * turn keeps the triangles' winding and turns the normals with it), lifted `lift` m so the stem lies on the ground and
 * moved `along` m along +X. What would reach under the ground (a branch or a crown's underside) is folded up over it,
 * broken and lying on its side.
 */
function laidGeometry(g: Geometry, lift: number, along: number, make: (data: Data) => Geometry): Geometry {
  const v = g.vertices,
    n = v.length / 6,
    positions = new Float32Array(n * 3),
    normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let y = lift - v[i * 6]!,
      ny = -v[i * 6 + 3]!;
    if (y < 0.05) {
      y = 0.05 + (0.05 - y) * 0.3;
      ny = -ny;
    }
    positions[i * 3] = v[i * 6 + 1]! + along;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = v[i * 6 + 2]!;
    normals[i * 3] = v[i * 6 + 4]!;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = v[i * 6 + 5]!;
  }
  return make({ positions, normals, uvs: new Float32Array(n * 2), indices: g.indices } as unknown as Data);
}

/**
 * A species' form laid down as a felled tree: every part turned to lie along +X on its trunk's own base radius (the
 * bark's widest point in its lowest 3 % of height), from the stump for a snapped stem, from its foot with its root plate
 * for an uprooted one: `generateRootPlateMesh` sized by `rootPlateSize` of the stem's diameter at breast height (the
 * bark's width 1.2 to 1.4 m up) in `soil`, wet soil coloured.
 */
function laidForm(
  form: Part[],
  lay: 'stem' | 'uprooted',
  p: Procedural,
  make: (data: Data) => Geometry,
  soil: RootSoil,
): Part[] {
  const first = (g: Part['geometry']) => (Array.isArray(g) ? (g as readonly Geometry[])[0]! : (g as Geometry)),
    height = Math.max(0, ...form.map((part) => meshTop(part.geometry))),
    bark = form.find((part) => part.kind === 'bark') ?? form[0],
    lift = (() => {
      if (!bark) return 0.2;
      const v = first(bark.geometry).vertices;
      let r = 0;
      for (let i = 0; i < v.length; i += 6)
        if (v[i + 1]! < 0.03 * height) r = Math.max(r, Math.hypot(v[i]!, v[i + 2]!));
      return Math.min(2, Math.max(0.05, r));
    })(),
    along = lay === 'stem' ? STUMP_HEIGHT : 0,
    laid: Part[] = form.map((part) => ({
      ...part,
      geometry: Array.isArray(part.geometry)
        ? ((part.geometry as readonly Geometry[]).map((g) => laidGeometry(g, lift, along, make)) as unknown as [
            Geometry,
            Geometry,
            Geometry,
          ])
        : laidGeometry(part.geometry as Geometry, lift, along, make),
    }));
  if (lay === 'uprooted') {
    // The stem's diameter at breast height: the bark's widest at 1.2 to 1.4 m (a tenth of its height for a small mesh).
    const v = bark ? first(bark.geometry).vertices : new Float32Array(0),
      [lo, hi] = height > 3 ? [1.2, 1.4] : [0.09 * height, 0.11 * height];
    let r = 0;
    for (let i = 0; i < v.length; i += 6)
      if (v[i + 1]! >= lo && v[i + 1]! <= hi) r = Math.max(r, Math.hypot(v[i]!, v[i + 2]!));
    const plate = rootPlateSize(Math.max(0.05, 2 * Math.min(r, 2 * lift)), soil);
    laid.push({
      geometry: make(p.generateRootPlateMesh(plate.radius, plate.thickness)),
      color: ROOT_PLATE,
      kind: 'stone',
    });
  }
  return laid;
}

/**
 * An uprooted tree's root plate in the standing tree's frame: `generateRootPlateMesh` (on edge at the foot of a stem
 * lying along +X) turned back up, its centre under the foot, sized by `rootPlateSize` of the stem's diameter at breast
 * height measured on the form, in `soil`. Undefined for a form with no bark.
 */
function standingPlate(form: Part[], p: Procedural, make: (data: Data) => Geometry, soil: RootSoil): Part | undefined {
  const bark = form.find((part) => part.kind === 'bark');
  if (!bark) return undefined;
  const first = (g: Part['geometry']) => (Array.isArray(g) ? (g as readonly Geometry[])[0]! : (g as Geometry)),
    v = first(bark.geometry).vertices,
    height = Math.max(0, ...form.map((part) => meshTop(part.geometry))),
    [lo, hi] = height > 3 ? [1.2, 1.4] : [0.09 * height, 0.11 * height];
  let r = 0;
  for (let i = 0; i < v.length; i += 6)
    if (v[i + 1]! >= lo && v[i + 1]! <= hi) r = Math.max(r, Math.hypot(v[i]!, v[i + 2]!));
  const plate = rootPlateSize(Math.max(0.05, 2 * r), soil),
    data = p.generateRootPlateMesh(plate.radius, plate.thickness),
    n = data.positions.length / 3,
    positions = new Float32Array(n * 3),
    normals = new Float32Array(n * 3);
  // Laid frame to standing: up was +X, so (x, y) -> (-(y - 0.8 radius), x): the plate's centre (0.8 radius up) under the foot.
  for (let i = 0; i < n; i++) {
    positions.set(
      [-(data.positions[i * 3 + 1]! - 0.8 * plate.radius), data.positions[i * 3]!, data.positions[i * 3 + 2]!],
      i * 3,
    );
    normals.set([-data.normals[i * 3 + 1]!, data.normals[i * 3]!, data.normals[i * 3 + 2]!], i * 3);
  }
  const indices = data.indices.length ? data.indices : Uint32Array.from({ length: n }, (_, i) => i);
  return { geometry: make({ positions, normals, indices }), color: ROOT_PLATE, kind: 'stone' };
}

/** A geometry less its triangles wholly under `cut` m, its vertices (and so a part's uvs) kept as they are. */
function cutGeometry(g: Geometry, cut: number, make: (data: Data) => Geometry): Geometry {
  const v = g.vertices,
    n = v.length / 6,
    positions = new Float32Array(n * 3),
    normals = new Float32Array(n * 3),
    kept: number[] = [];
  for (let i = 0; i < n; i++) {
    positions.set([v[i * 6]!, v[i * 6 + 1]!, v[i * 6 + 2]!], i * 3);
    normals.set([v[i * 6 + 3]!, v[i * 6 + 4]!, v[i * 6 + 5]!], i * 3);
  }
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [g.indices[t]!, g.indices[t + 1]!, g.indices[t + 2]!];
    if (Math.max(v[a * 6 + 1]!, v[b * 6 + 1]!, v[c * 6 + 1]!) > cut) kept.push(a, b, c);
  }
  return make({ positions, normals, indices: Uint32Array.from(kept) });
}

/**
 * A species' form as a felled tree lies posed (`BiomeObjects.setFelled`), still in its standing frame: a snapped stem
 * less what stands under the break (the stump the tiles draw), an uprooted tree with its root plate under its foot.
 * Every part keeps its maps, cut-out and rings.
 */
function felledForm(
  form: Part[],
  fate: 'broken' | 'uprooted',
  p: Procedural,
  make: (data: Data) => Geometry,
  soil: RootSoil,
): Part[] {
  if (fate === 'uprooted') {
    const plate = standingPlate(form, p, make, soil);
    return plate ? [...form, plate] : form;
  }
  return form.map((part) => ({
    ...part,
    geometry: Array.isArray(part.geometry)
      ? ((part.geometry as readonly Geometry[]).map((g) => cutGeometry(g, STUMP_HEIGHT, make)) as unknown as [
          Geometry,
          Geometry,
          Geometry,
        ])
      : cutGeometry(part.geometry as Geometry, STUMP_HEIGHT, make),
  }));
}

/** A posed entry's fate and size (`BiomeObjects.setFelled`): one tile slot per cell its feet lie in. */
type PosedEntry = { readonly fate: 'broken' | 'uprooted'; readonly slots: number; readonly slotSize: number };

/**
 * A felled tree's turn (a unit quaternion x, y, z, w) as scatter poses a record: the up its +Y turns to, and the yaw
 * byte of the turn about +Y before that swing (scatter turns by the yaw, then swings +Y to the up about (up.z, 0,
 * -up.x)). The swing is the shortest arc from +Y to the up, (Y x up, 1 + Y . up) normalised; the twist left, q_swing^-1
 * q, turns about +Y alone by 2 atan2(y, w), and scatter's yaw a turns +X to (cos a, -sin a) as a turn about +Y by a
 * does. Upside down (up.y = -1) the swing is a half turn about +X.
 */
export function felledTurn(rotation: readonly [number, number, number, number]): {
  up: [number, number, number];
  yaw: number;
} {
  const [x, y, z, w] = rotation,
    up: [number, number, number] = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    len = Math.hypot(up[2], up[0], 1 + up[1]),
    // The swing, and its inverse applied to q: (-sx, 0, -sz, sw) q.
    [sx, sz, sw] = len > 1e-9 ? [up[2] / len, -up[0] / len, (1 + up[1]) / len] : [1, 0, 0], // float division: view only
    ty = sw * y + sx * z - sz * x,
    tw = sw * w + sx * x + sz * z,
    // The twist's angle 2 atan2(y, w) in whole turns: atan2(y, w) / pi.
    turns = Math.atan2(ty, tw) / Math.PI; // float division: view only
  return { up, yaw: ((Math.round(turns * 256) % 256) + 256) % 256 };
}

function formsOf(
  key: string,
  p: Procedural,
  make: (data: Data) => Geometry,
  meshes?: Readonly<Record<string, readonly BiomeMeshPart[]>>,
  trees: Trees = {},
  meshSeed = 1,
): Part[][] {
  if (key !== 'procedural:rock' || (meshes && Object.hasOwn(meshes, key)))
    return [partsOf(key, p, make, meshes, trees, 1, meshSeed)];
  return Array.from({ length: ROCK_FORM_COUNT }, (_, i) => partsOf(key, p, make, meshes, trees, i + 1));
}

/**
 * One species' 8-byte records split among its forms (a power of two up to 16) by each record's variant (the low four
 * bits of byte 7, a hash drawn at placement), each list in stored order.
 */
function splitForms(records: Uint8Array, forms: number): Uint8Array[] {
  if (forms === 1) return [records];
  const n = records.length >> 3,
    counts = new Int32Array(forms);
  for (let k = 0; k < n; k++) counts[records[k * 8 + 7] & (forms - 1)]++;
  const out = Array.from(counts, (c) => new Uint8Array(c * 8)),
    at = new Int32Array(forms);
  for (let k = 0; k < n; k++) {
    const f = records[k * 8 + 7] & (forms - 1);
    out[f].set(records.subarray(k * 8, k * 8 + 8), at[f]++ * 8);
  }
  return out;
}

/** A species' scatters: every part of every form (`tiles`) and the first part of each form, which holds its records. */
type SpeciesEntry = { tiles: ScatterTiles[]; heads: ScatterTiles[]; radius: number; feet: (Foot | undefined)[] };

type ObjectsPassContext = Extract<PassContext, { backend: 'webgpu' }>;
/**
 * One detail kind: its scatter (and, for blade grass, the dense layer near the camera), its density map's CPU copy and
 * the texture of the device it was last made on.
 */
type Detail = {
  id: string;
  scatter: Scatter;
  near?: Scatter;
  texture?: GPUTexture;
  device?: GPUDevice;
  data: Uint8Array;
};

/**
 * Blade grass's dense near layer: metres around the camera, clumps a square metre per unit of density, and the share of
 * its radius over which it thins out to the field (`edgeThin`).
 */
const NEAR_GRASS = { radius: 40, perDensity: 3, thin: 0.8, field: 0.45 } as const;

/**
 * The stored objects and detail of a biome placement, drawn through scatter around the camera. WebGPU only.
 * `BiomeView` attaches one by default; use it directly to draw a placement over your own terrain.
 * @example
 * const objects = await BiomeObjects.attach(engine, placement, { heightmap: () => heights, bounds: world.bounds });
 * await objects.stream([-500, -500, 500, 500]);
 */
/**
 * What a blast left of an object: standing, its stem snapped or uprooted, alone or with `toward`, the way it fell
 * (radians from +X toward +Z; default the object's own turn).
 */
export type ObjectFate =
  | 'standing'
  | 'broken'
  | 'uprooted'
  | {
      readonly fate: 'standing' | 'broken' | 'uprooted';
      readonly toward?: number;
      /**
       * For a felled tree dropped through the physics (`BiomeView.setBlastFate`'s `settle`): its height and stem
       * diameter, m, its green wood's modulus of rupture, Pa, and the blast's drag impulse beyond what it resisted, Pa s
       * (`excessImpulse` of @margoengine/biomes/felled).
       */
      readonly settle?: {
        readonly height: number;
        readonly dbh: number;
        readonly mor: number;
        readonly impulse?: number;
      };
    };

/** A felled tree where it came to rest (`BiomeObjects.setFelled`): its record's key, its species and scale, and its pose. */
export interface FelledInstance {
  /** Where it stood, `${x.toFixed(2)},${z.toFixed(2)}` (world metres): its record's key. */
  readonly key: string;
  readonly species: string;
  readonly scale: number;
  readonly fate: 'broken' | 'uprooted';
  /** Its stem's foot, world m, and its turn from standing (quaternion x, y, z, w), as `settleFelled` gives them. */
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
}

/** A felled record's key: where it stood, to the centimetre. */
export const felledKey = (x: number, z: number): string => `${x.toFixed(2)},${z.toFixed(2)}`;

/** A turn about +Y, radians from +X toward +Z, as a record's yaw byte (scatter turns +X to (cos a, -sin a) by a). */
const yawByte = (toward: number): number =>
  Math.round(((((-toward % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI)) * 256) & 255; // float: view only

export class BiomeObjects implements Disposable {
  /** What a blast left of each object (`fate`, `setFate`). */
  #fate?: (x: number, z: number, species: string, scale: number) => ObjectFate;
  /**
   * Sets what a blast left of each object, as the `fate` option (undefined: every object stands); tiles added from then
   * on take it, so re-add the held ones (`BiomeView.setBlastFate` does).
   */
  setFate(
    fate?: (x: number, z: number, species: string, scale: number) => ObjectFate,
    options: { readonly soil?: RootSoil } = {},
  ): void {
    if (fate !== undefined && typeof fate !== 'function')
      throw typeError('BiomeObjects setFate takes a function (x, z, species, scale) or nothing', 'biomes');
    this.#fate = fate;
    if (options.soil !== undefined && options.soil !== 'waterlogged' && options.soil !== 'well-drained')
      throw typeError("BiomeObjects setFate's soil is 'waterlogged' or 'well-drained'", 'biomes');
    this.#rootSoil = options.soil ?? 'well-drained';
    // The stump a snapped stem leaves, made once a blast first fells anything; each species' lying tree when it does.
    if (fate && !this.#stumps && this.#entry) this.#stumps = this.#entry('procedural:stump', false);
  }
  /**
   * Draws felled trees where they came to rest (`settleFelled` of @margoengine/biomes/felled): each one its species'
   * own form, every part with its maps, cut-out leaf and twig cards, rings, shadows and coverage as a standing tree
   * draws them, posed (scatter's `posed` tiles) at its foot and turned as it lies; an uprooted tree's root plate with
   * it; a snapped stem from its break. The record's own laid tree is left undrawn (a snapped one keeps its stump).
   * Every pose at once, held until the next call; none clears them.
   */
  setFelled(felled?: readonly FelledInstance[]): void {
    for (const entry of this.#posed) this.#drop(entry);
    this.#posed = [];
    this.#felledKeys = new Set((felled ?? []).map((f) => f.key));
    if (!felled?.length || !this.#entry) return;
    const groups = new Map<string, FelledInstance[]>();
    for (const f of felled) {
      const key = `${f.species}|${f.fate}`;
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push(f);
    }
    const size = this.#placement.tileSize;
    for (const [key, list] of groups) {
      const [speciesKey, fate] = key.split('|') as [string, 'broken' | 'uprooted'],
        species = this.#placement.species.find((s) => s.key === speciesKey);
      if (!species) continue;
      // A snapped stem's mesh starts at its break, STUMP_HEIGHT up its own +Y: its foot lies that far back along its up.
      const cut = fate === 'broken' ? STUMP_HEIGHT : 0,
        cells = new Map<string, { origin: [number, number]; records: number[]; poses: number[] }>();
      for (const f of list) {
        const { up, yaw } = felledTurn(f.rotation),
          foot = [0, 1, 2].map((k) => f.position[k]! - up[k]! * cut * f.scale),
          cx = Math.floor(foot[0]! / size), // float division: view only
          cz = Math.floor(foot[2]! / size), // float division: view only
          id = `${cx},${cz}`,
          unit = (v: number, o: number) => Math.min(65535, Math.max(0, Math.round(((v - o) / size) * 65536))); // float division: view only
        let cell = cells.get(id);
        if (!cell) cells.set(id, (cell = { origin: [cx * size, cz * size], records: [], poses: [] }));
        const ux = unit(foot[0]!, cell.origin[0]),
          uz = unit(foot[2]!, cell.origin[1]),
          scale = Math.min(255, Math.max(0, Math.round(128 + 32 * Math.log2(f.scale)))); // float: view only
        cell.records.push(ux & 255, ux >> 8, uz & 255, uz >> 8, 0, scale, yaw, 0);
        cell.poses.push(foot[1]!, up[0]!, up[1]!, up[2]!);
      }
      const entry = this.#entry(species.mesh, species.layer !== 1, species, undefined, {
        fate,
        slots: Math.min(4096, cells.size),
        slotSize: Math.min(65536, Math.max(...[...cells.values()].map((c) => c.records.length / 8))),
      });
      for (const [id, cell] of cells)
        entry.heads[0]!.setTile(`felled:${id}`, cell.origin, size, Uint8Array.from(cell.records), cell.poses);
      this.#posed.push(entry);
    }
  }
  /** The posed felled trees' entries, one per species and fate (`setFelled`). */
  #posed: SpeciesEntry[] = [];
  #felledKeys = new Set<string>();
  /** Takes an entry's casters out of every `addCasters` hook and frees its scatters, sharing parts first. */
  #drop(entry: SpeciesEntry): void {
    for (const t of entry.tiles)
      for (const offs of this.#casterOffs.values()) {
        offs.get(t)?.();
        offs.delete(t);
      }
    for (const t of [...entry.tiles].reverse()) t.dispose();
  }
  /** Per `addCasters` hook, the remover of each caster it was given. */
  readonly #casterOffs = new Map<(caster: ScatterTiles) => () => void, Map<ScatterTiles, () => void>>();
  /** Gives new casters (stumps, fallen and posed trees, made after attach) to every `addCasters` hook. */
  #cast(tiles: readonly ScatterTiles[]): void {
    for (const [add, offs] of this.#casterOffs) for (const t of tiles) if (!offs.has(t)) offs.set(t, add(t));
  }
  /**
   * Gives every caster (`casters`) to `add`, such as `(caster) => shadows.add(caster)`, and each one made later as
   * well: the stumps and fallen trees a blast's fate makes and the posed felled trees (`setFelled`), which a list read
   * once at attach would miss. Returns a remover, which takes them all out again.
   * @example
   * const off = objects.addCasters((caster) => shadows.add(caster));
   */
  addCasters(add: (caster: ScatterTiles) => () => void): () => void {
    if (typeof add !== 'function')
      throw typeError('BiomeObjects addCasters takes a function (caster) => remover', 'biomes');
    const offs = new Map<ScatterTiles, () => void>();
    this.#casterOffs.set(add, offs);
    this.#cast(this.casters);
    return () => {
      for (const off of offs.values()) off();
      this.#casterOffs.delete(add);
    };
  }
  /** Makes an entry for a mesh key, laid down for a felled tree (kept from the build, for the fallen pieces). */
  #entry?: (
    key: string,
    near: boolean,
    species?: PlacedSpecies,
    lay?: 'stem' | 'uprooted',
    posed?: PosedEntry,
  ) => SpeciesEntry;
  /** The ground an uprooted tree's root plate came out of (`setFate`'s `soil`). */
  #rootSoil: RootSoil = 'well-drained';
  /** The stumps snapped stems leave. */
  #stumps?: SpeciesEntry;
  /** Per species key: its trees lying, snapped (`stem`) and uprooted with their root plates (`uprooted`). */
  readonly #laid = new Map<string, { stem: SpeciesEntry; uprooted: SpeciesEntry }>();
  /** A species' lying trees, made the first time one of it falls. */
  #laidOf(key: string): { stem: SpeciesEntry; uprooted: SpeciesEntry } | undefined {
    let laid = this.#laid.get(key);
    const species = this.#placement.species.find((s) => s.key === key);
    if (!laid && species && this.#entry) {
      const near = species.layer !== 1;
      laid = {
        stem: this.#entry(species.mesh, near, species, 'stem'),
        uprooted: this.#entry(species.mesh, near, species, 'uprooted'),
      };
      this.#laid.set(key, laid);
    }
    return laid;
  }
  /** Every entry: the species', the snags', the stumps' and the lying trees'. */
  #entries(): SpeciesEntry[] {
    return [
      ...this.#species.values(),
      ...(this.#snags ? [this.#snags] : []),
      ...(this.#stumps ? [this.#stumps] : []),
      ...[...this.#laid.values()].flatMap((l) => [l.stem, l.uprooted]),
    ];
  }
  readonly #engine: EngineKernel;
  readonly #placement: BiomePlacement;
  readonly #options: Required<Omit<BiomeObjectsOptions, Optional>> & Pick<BiomeObjectsOptions, Optional>;
  /** Foliage materials that follow the seasons, with their base colours, and the seasons listener's remover. */
  readonly #seasonal: {
    material: PbrMaterial;
    base: readonly [number, number, number];
    mean?: readonly [number, number, number];
  }[] = [];
  #offSeasons?: () => void;
  readonly #modules: Modules;
  /** The baked far imposters, one per tree mesh key and form (`farRing`). */
  readonly #imposters = new Map<string, import('@margoengine/lod').Imposter>();
  /** Per species key: its ScatterTiles (one per mesh part of each form) and the distance it is drawn within. */
  readonly #species = new Map<string, SpeciesEntry>();
  #snags?: SpeciesEntry;
  readonly #details: Detail[] = [];
  /** What opens the detail around the ground's feet (`groundCover`). */
  #cover?: ScatterClearingMap;
  /** Held tiles and their object counts. */
  readonly #held = new Map<string, number>();
  #far?: import('@margoengine/biomes/far').FarForest;
  #disposed = false;
  /** `setCapture`'s hook, each child scatter's share of it, and the dispose listeners. */
  #capture?: ScatterCapture;
  readonly #shared = new Map<Scatter, () => void>();
  readonly #disposers = new Set<() => void>();

  private constructor(engine: EngineKernel, placement: BiomePlacement, options: BiomeObjectsOptions, modules: Modules) {
    this.#engine = engine;
    this.#placement = placement;
    this.#options = {
      radius: 1000,
      nearRadius: 300,
      detailRadius: 120,
      detailResolution: 2,
      detailBudget: DETAIL_BUDGET,
      ...options,
    };
    if (options.fate !== undefined) this.setFate(options.fate);
    this.#modules = modules;
  }

  /**
   * Draws a placement's objects. Loads scatter, its tiles entry, procedural and core on first use.
   * @throws TypeError for bad arguments; RangeError for bad options.
   */
  static async attach(
    engine: EngineKernel,
    placement: BiomePlacement,
    options: BiomeObjectsOptions,
  ): Promise<BiomeObjects> {
    if (!engine || !placement || typeof placement.tile !== 'function')
      throw typeError('BiomeObjects.attach takes an engine and a BiomePlacement', 'biomes');
    const b = options?.bounds;
    if (typeof options?.heightmap !== 'function' || !Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite))
      throw typeError(
        'BiomeObjects needs a heightmap function and the bounds [minX, minZ, maxX, maxZ] it covers',
        'biomes',
      );
    for (const key of [
      'radius',
      'nearRadius',
      'detailRadius',
      'detailResolution',
      'detailBudget',
      'lodPixels',
    ] as const)
      if (options[key] !== undefined && !(options[key]! > 0))
        throw rangeError(`BiomeObjects ${key} must be above 0`, 'biomes');
    if (!(b[2] > b[0] && b[3] > b[1]))
      throw rangeError('BiomeObjects bounds must be [minX, minZ, maxX, maxZ] with max above min', 'biomes');
    if (options.meshes !== undefined) checkBiomeMeshes(options.meshes);
    if (options.farRing !== undefined && options.farRing !== 'imposter' && options.farRing !== 'boards')
      throw rangeError("BiomeObjects farRing must be 'imposter' or 'boards'", 'biomes');
    const cured = options.grass?.cured;
    if (cured !== undefined && !(typeof cured === 'number' && cured >= 0 && cured <= 1))
      throw rangeError('BiomeObjects grass.cured must be a number from 0 to 1', 'biomes');
    if (options.states !== undefined && typeof options.states !== 'function')
      throw typeError(
        'BiomeObjects states must be a function (key, kind) returning a PlantStates.plant() response or undefined',
        'biomes',
      );
    if (options.seasons !== undefined && typeof options.seasons?.colorAt !== 'function')
      throw typeError('BiomeObjects seasons must be a BiomeSeasons from @margoengine/biomes/seasons', 'biomes');
    if (options.seasons !== undefined && options.seasons.world !== placement.world)
      throw typeError("BiomeObjects seasons must be a BiomeSeasons attached to the placement's world", 'biomes');
    // Checked before anything is allocated: a huge world or a fine resolution must not ask for gigabytes of maps.
    const limit = (engine as unknown as { gpu?: GPUDevice }).gpu?.limits.maxTextureDimension2D ?? 8192;
    if (!detailFits(b, options.detailResolution ?? 2, placement.details.length, limit, options.detailBudget))
      throw fault(
        'unsupported',
        "BiomeObjects detail maps exceed detailBudget or the device's largest texture; raise detailResolution or detailBudget, or shrink bounds",
        'biomes',
      );
    // The scene attached from: the scatter parts register there, whichever scene is active once the imports are in.
    const held = captureScene(engine);
    const [tiles, scatter, procedural, core, { parseConiferKey }, { parseBroadleafKey }] = await Promise.all([
      import('@margoengine/scatter/tiles'),
      import('@margoengine/scatter'),
      import('@margoengine/procedural'),
      import('@margoengine/core'),
      import('@margoengine/procedural/conifer-species'),
      import('@margoengine/procedural/broadleaf-species'),
    ]);
    // The conifer meshes load only when a key names one that the registry does not replace.
    const own = options.meshes ?? {},
      keys = [...placement.species.map((s) => s.mesh), ...placement.details.map((d) => d.mesh)],
      conifers = keys.some((k) => !Object.hasOwn(own, k) && parseConiferKey(k))
        ? await import('@margoengine/procedural/conifers')
        : undefined,
      // So do the broadleaf meshes (an oak, beech or alder key, `procedural:broadleaf` among them).
      broadleaves = keys.some((k) => !Object.hasOwn(own, k) && parseBroadleafKey(k))
        ? await import('@margoengine/procedural/broadleaves')
        : undefined,
      grass = placement.details.some((d) => isBladeGrass(d.mesh, own))
        ? await import('@margoengine/scatter/grass')
        : undefined,
      clearing =
        placement.details.length && options.groundCover !== false && typeof options.ground?.mask === 'function'
          ? await import('@margoengine/scatter/clearing-map')
          : undefined,
      // An imposter bakes on the engine's device, so an engine without one keeps the boards.
      imposters =
        broadleaves && options.farRing === 'imposter' && (engine as unknown as { gpu?: GPUDevice }).gpu
          ? await Promise.all([import('@margoengine/lod'), import('@margoengine/scatter/imposter')]).then(
              ([lod, drawing]) => ({ lod, scatter: drawing }),
            )
          : undefined,
      contacts = options.bindContacts ? await import('@margoengine/scatter/contact-check') : undefined;
    const objects = new BiomeObjects(engine, placement, options, {
      tiles,
      scatter,
      procedural,
      core,
      ...(conifers ? { conifers } : {}),
      ...(broadleaves ? { broadleaves } : {}),
      ...(grass ? { grass } : {}),
      ...(clearing ? { clearing } : {}),
      ...(imposters ? { imposters } : {}),
      ...(contacts ? { contacts } : {}),
    });
    held.run(() => objects.#build());
    if (objects.#seasonal.length) {
      // Each `seasons.set` and each change of the placement's world (climate, heights, biomes) re-tints the foliage.
      const retint = () => {
          for (const { material, base, mean } of objects.#seasonal) material.set({ color: objects.#tint(base, mean) });
        },
        offSet = options.seasons!.onChange(retint),
        offWorld = placement.onChange(retint);
      objects.#offSeasons = () => {
        offSet();
        offWorld();
      };
    }
    if (options.far) {
      const { FarForest } = await import('@margoengine/biomes/far'),
        far = options.far,
        r = objects.#options.radius,
        side = placement.tileSize;
      // Stand-ins come in over the last tile of the stored trees.
      objects.#far = await held.run(() =>
        FarForest.attach(
          engine,
          { scatter, core, ...(contacts ? { contacts } : {}) },
          {
            ...far,
            heightmap: far.heightmap ?? options.heightmap,
            bounds: b,
            inner: Math.max(0, r - side),
            fade: side,
          },
        ),
      );
    }
    return objects;
  }

  /** Records left out because a tile held more than its slot (0 unless a stand is denser than expected). */
  dropped = 0;

  /**
   * GPU bytes held for stored objects (goal G2): per species, its held records (8 bytes each) and its LOD rings (32
   * bytes per instance they can draw), both sized from the held tiles with headroom; a tree's canopy shares its trunk's.
   */
  get gpuBytes(): number {
    let n = 0;
    for (const entry of this.#entries()) for (const t of entry.tiles) n += t.gpuBytes;
    return n;
  }

  /** Far stand-ins drawn at most (`far`), 0 without them. */
  get farCount(): number {
    return this.#far?.count ?? 0;
  }

  /** Objects drawn now (stored records held on the GPU). */
  get count(): number {
    let n = 0;
    for (const c of this.#held.values()) n += c;
    return n;
  }

  /** The `states` option of one part, as a spread: none when no response is given. */
  #states(key: string, kind: 'bark' | 'foliage' | 'stone'): { states?: ScatterStateSource } {
    const states = this.#options.states?.(key, kind);
    return states ? { states } : {};
  }

  #make = (d: Data): Geometry => new this.#modules.core.Geometry(d.positions, d.normals, d.indices);

  /**
   * The far imposter of one form of a grown broadleaf, baked on first use from its near meshes (leaf cards cut by their
   * atlas); undefined where the form keeps its boards (see `farRing`).
   */
  #imposter(key: string, index: number, form: readonly Part[]): import('@margoengine/lod').Imposter | undefined {
    const { imposters, broadleaves, core } = this.#modules;
    if (!imposters || Object.hasOwn(this.#options.meshes ?? {}, key) || !broadleaves?.parseBroadleafKey(key)) return;
    const id = `${key}/${index}`,
      held = this.#imposters.get(id);
    if (held) return held;
    const parts: import('@margoengine/lod').ImposterPart[] = [];
    for (const { geometry, color, textures, kind, leafTransmission } of form) {
      const near = (Array.isArray(geometry) ? geometry[0] : geometry) as Geometry,
        image = textures?.baseColor as { width: number; height: number; data?: ArrayLike<number> } | undefined,
        uvs = textures?.uvs as ArrayLike<number> | readonly ArrayLike<number>[] | undefined;
      // The bake takes pixels: a part whose image is a bitmap keeps the boards.
      if (image && !image.data) return;
      parts.push({
        geometry: near,
        material: new core.PbrMaterial({ color, roughness: 0.85 }),
        // The leaves that take light through them on the near mesh (scatter's leafTransmission, on by default for cut
        // leaf cards) keep their faces in the atlas, so the far ring takes it too.
        leafTransmission:
          leafTransmission !== undefined ? !!leafTransmission : kind === 'foliage' && (textures?.alphaCutoff ?? 0) > 0,
        ...(image && uvs
          ? {
              uvs: (typeof uvs[0] === 'number' ? uvs : uvs[0]) as ArrayLike<number>,
              baseColor: { width: image.width, height: image.height, data: image.data! },
              alphaCutoff: textures!.alphaCutoff ?? 0.5,
            }
          : {}),
      });
    }
    const imposter = imposters.lod.Imposter.bake(this.#engine, parts, { foliage: true });
    this.#imposters.set(id, imposter);
    return imposter;
  }

  #build(): void {
    const { radius, nearRadius, detailRadius, detailResolution, bounds, heightmap } = this.#options,
      contact = this.#options.contact ?? true,
      side = this.#placement.tileSize,
      // Canopy trees are drawn within the full radius, smaller plants, rocks and props within `nearRadius`.
      seasons = this.#options.seasons,
      tiles = (
        key: string,
        near: boolean,
        seasonal = false,
        species?: PlacedSpecies,
        lay?: 'stem' | 'uprooted',
        posed?: PosedEntry,
      ): SpeciesEntry => {
        const r = near ? Math.min(radius, nearRadius) : radius,
          // Room for every tile within the draw distance plus a tile: a view keeps a tile's objects until it is a whole
          // tile beyond (sized for the distance alone, a view with tiles queued ran out of slots in a frame).
          // A posed entry holds the cells its felled trees lie in.
          slots = posed?.slots ?? (Math.ceil((2 * (r + side)) / side) + 2) ** 2, // float division: view only
          // Memory follows the held records, so a tile may hold up to scatter's per-tile limit (no stand is dropped).
          slotSize = posed?.slotSize ?? Math.min(65536, Math.floor(16777216 / slots)), // float division: view only
          all: ScatterTiles[] = [],
          heads: ScatterTiles[] = [],
          feet: (Foot | undefined)[] = [];
        let formIndex = 0;
        const forms = formsOf(
          key,
          this.#modules.procedural,
          this.#make,
          this.#options.meshes,
          this.#modules,
          this.#options.meshSeed,
        );
        for (const form of lay
          ? forms.map((f) => laidForm(f, lay, this.#modules.procedural, this.#make, this.#rootSoil))
          : posed
            ? forms.map((f) => felledForm(f, posed.fate, this.#modules.procedural, this.#make, this.#rootSoil))
            : forms) {
          const own = form.find((part) => part.lodSize)?.lodSize,
            measured = this.#options.lodPixels ? screenLod(form) : undefined,
            // The form's own ring sizes (a conifer's shoots) and, with `lodPixels`, its finest foliage: the smaller binds.
            screen: readonly [number, number] | undefined =
              own && measured ? [Math.min(own[0], measured[0]), Math.min(own[1], measured[1])] : (own ?? measured),
            list: ScatterTiles[] = [],
            // The form's height at scale 1, over all its parts, so a trunk and its crown shade as one tree.
            height = Math.max(0, ...form.map((part) => meshTop(part.geometry))),
            crown = crownOf(form),
            // Canopy and understory trees (layers 1 and 2) stand under their stand's crowns.
            tree = species?.layer === 1 || species?.layer === 2,
            damp = !!this.#placement.world?.biomes
              .find((b) => b.id === species?.biome)
              ?.ground?.some((g) => DAMP_GROUND.includes(g.material));
          // One imposter of the whole tree, drawn by its first part; the sharing parts then draw no far mesh either.
          const states = form.map((part) => this.#states(key, part.kind)),
            imposter =
              lay || posed || seasonal || states.some((s) => s.states)
                ? undefined
                : this.#imposter(key, formIndex, form);
          formIndex++;
          for (const [partIndex, part] of form.entries()) {
            const look: import('@margoengine/scatter/tiles').ScatterTilesOptions = {
              bounds,
              heightmap,
              slots,
              slotSize,
              // The species' own rings where its rule gives them (KB-BIOMES-DEADFIELDS1: main read radius alone),
              // capped at the draw distance its tiles are held for.
              lod: species?.lod
                ? [Math.min(species.lod[0], r), Math.min(species.lod[1], r), Math.min(species.lod[2], r)]
                : [r * 0.15, r * 0.4, r],
              // Each ring cross-fades into the next over scatter's default band (KB-BIOMES-RINGPOP1: a hard switch
              // changed a near tree's mesh in one frame). Scatter draws only the band's instances with the dither.
              // Foliage with detail levels switches ring by its sprays' projected width as well (KB-BIOMES-SCREENLOD1).
              ...(screen ? { lodSize: screen, lodPixels: this.#options.lodPixels ?? 1 } : {}),
              // Lit by the engine's sun and sky and shadowed by an attached Shadows, like the terrain under it.
              material: this.#material(part.color, seasonal && part.kind === 'foliage', part.mean, part.roughness),
              // Each object its own tint; leaves shade as clusters (a few vertex operations, shadows unchanged).
              ...OBJECT_LOOKS[part.kind],
              maxSlope: 90,
              // The species' own bedding: sunk into the hill and tilted with it.
              // A posed tree lies at its pose's foot and up (scatter's `posed`), not sunk into the ground.
              // (The parts that share its records draw its poses.)
              ...(posed && !list.length ? { posed: true } : {}),
              ...(!posed && species?.sink !== undefined ? { sink: species.sink } : {}),
              ...(!posed && species?.alignToGround !== undefined ? { alignToGround: species.alignToGround } : {}),
              // A contact foot (soil or moss, less sky) and the sky light a crown loses lower down.
              // A posed tree has none: the foot's tint follows the mesh's own height, which is not the ground's once
              // the mesh is turned (a root plate, flat in its standing frame, took the moss all over).
              ...(contact && !posed ? standingLooks(part.kind, tree, height, species?.cover, damp, crown) : {}),
              // The species' own colour jitter where its rule gives one: leaves and stone, never bark.
              ...(part.kind !== 'bark' && species?.color
                ? { variation: jitterOf(OBJECT_LOOKS[part.kind].variation, species.color) }
                : {}),
              // Plants sway with a light breeze; stone does not.
              // Plants sway with a light breeze; stone does not, nor a felled tree lying on the ground.
              ...(part.kind === 'stone' || posed ? {} : { wind: [1, 0, 0.25] as const }),
              // A scanned part draws its own maps (base colour with a cut-out, normal, occlusion-roughness-metal).
              ...(part.textures ? { textures: part.textures } : {}),
              ...(part.leafTransmission !== undefined ? { leafTransmission: part.leafTransmission } : {}),
              ...(part.crownLight ? { crownLight: part.crownLight } : {}),
              ...states[partIndex],
              // A tree's canopy draws the trunk's objects: one set of records, culling and rings for both.
              ...(list.length ? { share: list[0] } : {}),
            };
            list.push(
              imposter && !list.length
                ? this.#modules.imposters!.scatter.ImposterTiles.attach(this.#engine, part.geometry, {
                    ...look,
                    imposter,
                  })
                : this.#modules.tiles.ScatterTiles.attach(this.#engine, part.geometry, look),
            );
          }
          // The trunk (or the one part) stands on the ground; the crown and every other part hang on it.
          const bind = this.#modules.contacts?.bindScatterContacts;
          if (bind) list.forEach((t, k) => bind(this.#engine, t, k ? { on: list[0] } : {}));
          heads.push(list[0]);
          feet.push(footOf(form, tree));
          all.push(...list);
        }
        // Made after attach (stumps, fallen and posed trees): to every addCasters hook.
        this.#cast(all);
        return { radius: r, tiles: all, heads, feet };
      };
    for (const s of this.#placement.species)
      this.#species.set(s.key, tiles(s.mesh, s.layer !== 1, !!seasons?.isSeasonal(s.biome, s.id), s));
    this.#snags = tiles('procedural:snag', false);
    this.#entry = (key, near, species, lay, posed) => tiles(key, near, false, species, lay, posed);
    // A fate given at attach makes the fallen pieces now.
    if (this.#fate) this.setFate(this.#fate);
    const { ground, groundCover } = this.#options;
    this.#cover = this.#modules.clearing?.clearingMap(() => ground!.mask!(), groundCover || {});
    const [x0, z0, x1, z1] = bounds,
      width = Math.ceil((x1 - x0) / detailResolution), // float division: view only
      depth = Math.ceil((z1 - z0) / detailResolution); // float division
    for (const d of this.#placement.details) {
      const blades = this.#modules.grass && isBladeGrass(d.mesh, this.#options.meshes ?? {}),
        parts: Part[] = blades
          ? []
          : partsOf(d.mesh, this.#modules.procedural, this.#make, this.#options.meshes, this.#modules),
        area = 2 * detailRadius,
        entry = {
          id: d.id,
          data: new Uint8Array(width * depth),
          texture: undefined as GPUTexture | undefined,
          device: undefined as GPUDevice | undefined,
          scatter: undefined as unknown as Scatter,
          near: undefined as Scatter | undefined,
        };
      const seasonal = !!seasons?.world.biomes.some((b) => b.tint?.seasonal && b.details?.some((r) => r.id === d.id)),
        shared = {
          area: [area, area] as [number, number],
          follow: true,
          bounds,
          heightmap,
          densityMap: () => this.#detail(entry, width, depth),
          // Grass and ferns open around the feet of trunks and stones, so the ground's soil ring shows.
          ...(this.#cover ? { thinning: this.#cover } : {}),
          lod: [detailRadius * 0.3, detailRadius * 0.6, detailRadius] as [number, number, number],
          lodFade: 0,
          edgeShrink: detailRadius * 0.2,
          maxSlope: 60,
          wind: [1, 0, 0.5] as [number, number, number],
        };
      // Meadow grass is GrassScatter's GPU-built tussocks (KB-BIOMES-SPARSEGRASS1): eight blades a clump with cured
      // leaves and a brightness spread. The three-blade clump mesh at the old 400,000 cap left about 20 blades a square
      // metre, a field of tufts on bare ground. A dense layer of NEAR_GRASS.perDensity clumps a square metre per unit of
      // density lies over the field, which keeps scatter's million candidates across `detailRadius`. The near layer is
      // whole within a fifth of NEAR_GRASS.radius and thins out one clump at a time across the rest (`edgeThin`, the
      // thinning of Cook, Halstead, Planck and Ryu 2007), so the sum falls smoothly to the field's own density by its
      // edge (KB-BIOMES-GRASSRING1). Before, the near layer ended at 20 m, shrinking over its last 4 m as the field faded
      // in under it: the density fell about twelve times within 4 m, a band across the frame from a few metres up.
      const material = blades
          ? this.#material(GREEN_GRASS, seasonal, undefined, BLADE_ROUGHNESS)
          : this.#material(parts[0].color, seasonal, undefined, parts[0].roughness),
        nearR = Math.min(NEAR_GRASS.radius, detailRadius / 2);
      // The detail's own clump shape (a field's stubble), its cured share before the view's season-wide `grass.cured`.
      const own = (d as { grass?: import('./define.js').DetailGrass }).grass,
        cured = this.#options.grass?.cured,
        grass =
          own || cured !== undefined
            ? {
                grass: {
                  ...(cured !== undefined ? { dry: cured } : {}),
                  ...own,
                } as import('@margoengine/scatter/grass').GrassShape,
              }
            : {};
      entry.scatter = blades
        ? this.#modules.grass!.GrassScatter.attach(this.#engine, {
            ...shared,
            ...grass,
            count: Math.min(1_000_000, Math.max(1000, Math.round(d.density * area * area * NEAR_GRASS.field))),
            material,
            ...this.#states(d.mesh, 'foliage'),
          })
        : this.#modules.scatter.Scatter.attach(this.#engine, parts[0].geometry, {
            ...shared,
            count: Math.min(400000, Math.max(1000, Math.round(d.density * area * area * 0.25))),
            material,
            ...(parts[0].blades ? { blades: {} } : {}),
            ...(parts[0].leafTransmission !== undefined ? { leafTransmission: parts[0].leafTransmission } : {}),
            ...this.#states(d.mesh, parts[0].kind),
          });
      if (blades)
        entry.near = this.#modules.grass!.GrassScatter.attach(this.#engine, {
          ...shared,
          area: [2 * nearR, 2 * nearR],
          count: Math.min(1_000_000, Math.max(1000, Math.round(d.density * NEAR_GRASS.perDensity * 4 * nearR * nearR))),
          lod: [nearR * 0.3, nearR * 0.6, nearR],
          edgeShrink: 0,
          edgeThin: nearR * NEAR_GRASS.thin,
          seed: 2,
          ...grass,
          material,
          ...this.#states(d.mesh, 'foliage'),
        });
      for (const s of [entry.scatter, entry.near]) if (s) this.#modules.contacts?.bindScatterContacts(this.#engine, s);
      this.#details.push(entry);
    }
  }

  /**
   * A double-sided PBR material of a part's colour (linear RGB), rough (0.85) unless the part carries a measured
   * `roughness`; a `seasonal` one takes the seasons' tint and is kept to follow them.
   */
  #material(
    color: readonly [number, number, number],
    seasonal = false,
    mean?: readonly [number, number, number],
    roughness = 0.85,
  ) {
    if (!seasonal) return new this.#modules.core.PbrMaterial({ color, roughness });
    const material = new this.#modules.core.PbrMaterial({ color: this.#tint(color, mean), roughness });
    this.#seasonal.push({ material, base: color, mean });
    return material;
  }

  /**
   * A base colour under the season state at the centre of `bounds`; with the `mean` colour of a part's image, the base
   * scaled by the tinted mean over the mean, so a textured canopy turns as a leaf of its mean colour would.
   */
  #tint(base: readonly [number, number, number], mean?: readonly [number, number, number]): [number, number, number] {
    const [x0, z0, x1, z1] = this.#options.bounds,
      x = (x0 + x1) / 2,
      z = (z0 + z1) / 2;
    if (!mean) return this.#options.seasons!.colorAt(base, x, z);
    const tinted = this.#options.seasons!.colorAt(mean, x, z);
    // A material factor is at most 1, so a tint brighter than the mean in some channel (autumn yellow) keeps its hue
    // at the largest factor that fits: the canopy turns the right colour, at most as bright as its summer atlas.
    const ratio = tinted.map((c, i) => (mean[i] > 0 ? c / mean[i] : 1)), // float division: a colour, mean[i] > 0
      fit = Math.max(1, ...ratio.map((r, i) => r * base[i]));
    return base.map((c, i) => (c * ratio[i]) / fit) as [number, number, number]; // float division: fit >= 1
  }

  /**
   * What thins and shortens the detail around the ground's feet (`groundCover`; change it with `set`); undefined
   * without it.
   */
  get groundCover(): ScatterClearingMap | undefined {
    return this.#cover;
  }

  /** Foliage materials that follow the seasons (with `seasons` set): one per seasonal species part and detail. */
  get seasonalMaterials(): readonly PbrMaterial[] {
    return this.#seasonal.map((entry) => entry.material);
  }

  /**
   * Lets a capture hook (`@margoengine/post` SSR, SceneTargets, LightBounce: `targets.add(objects, {ground: false})`)
   * draw every scattered object with its own material: the species parts, snags, detail (grass, ferns) and the far
   * stand-ins, each through `Scatter.setCapture`. Parts made later (tiles streamed in) join at their first capture.
   * Returns a remover. Without a hook nothing changes.
   * @throws TypeError for a bad hook or disposed objects.
   */
  setCapture(hook: ScatterCapture): () => void {
    if (
      this.#disposed ||
      !hook ||
      typeof hook.declarations !== 'function' ||
      typeof hook.begin !== 'function' ||
      !Array.isArray(hook.targets)
    )
      throw typeError(
        'Invalid biome objects capture hook; pass an object with declarations() and begin() functions and a targets array to live BiomeObjects.',
        'biomes',
      );
    this.#release();
    this.#capture = hook;
    return () => {
      if (this.#capture !== hook) return;
      this.#release();
      this.#capture = undefined;
    };
  }

  /** Calls `callback` once when the objects are disposed; returns a remover. */
  onDispose(callback: () => void): () => void {
    if (typeof callback !== 'function') throw typeError('BiomeObjects onDispose needs a function', 'biomes');
    this.#disposers.add(callback);
    return () => this.#disposers.delete(callback);
  }

  /**
   * `mode` 'capture': draws every lit scattered object into the capture hook's pass (`setCapture`); `color` and `depth`
   * are unused. Does nothing without a hook or after disposal.
   */
  draw(c: ObjectsPassContext, mode: 'capture', color?: GPUTextureView, depth?: GPUTextureView): void {
    const hook = this.#capture;
    if (mode !== 'capture' || !hook || this.#disposed) return;
    void color;
    void depth;
    // Tiles streamed out dispose their scatters: their shares go, so the map holds only live parts.
    for (const [scatter, restore] of this.#shared)
      if (scatter.disposed) {
        restore();
        this.#shared.delete(scatter);
      }
    for (const scatter of this.#scatters()) {
      if (scatter.disposed || !scatter.options.material) continue;
      if (!this.#shared.has(scatter)) this.#shared.set(scatter, shareCapture(scatter, hook));
      drawCapture(scatter, hook, c);
    }
  }

  /** Every scatter this draws: species parts, snags, detail and far stand-ins. */
  #scatters(): Scatter[] {
    return [
      ...this.casters,
      ...this.#details.flatMap((d) => (d.near ? [d.scatter, d.near] : [d.scatter])),
      ...(this.#far?.scatters ?? []),
    ];
  }

  /** Gives the children's hooks back. */
  #release(): void {
    for (const restore of this.#shared.values()) restore();
    this.#shared.clear();
  }

  /**
   * Every stored-object mesh: each species' parts (trunk and canopy) and the snags. `BiomeView`'s `shadows` option adds
   * them to a `Shadows` as casters; detail (grass, ferns) receives shadows but does not cast.
   */
  get casters(): readonly ScatterTiles[] {
    return [...this.#entries(), ...this.#posed].flatMap((entry) => entry.tiles);
  }

  /**
   * Every scatter this draws that sways in the wind (species parts but stone, snags, detail and far stand-ins with a
   * `wind`), for the passes that need their own motion: give each to TAA as `taa.add(new ScatterVelocity(scatter))`
   * (`@margoengine/scatter/velocity`), so it keeps history on swaying leaves instead of reprojecting them by the camera
   * alone. Built at attach; empty after `dispose()`.
   */
  get swaying(): readonly Scatter[] {
    return this.#scatters().filter((scatter) => !scatter.disposed && !!scatter.options.wind);
  }

  /**
   * A detail map's texture on the device drawing now, made from its CPU copy on first use and again on a restored
   * device: WebGPU objects are valid only with the device that made them, and a lost device's are unusable (W3C
   * WebGPU, sections 3.2.1 and 3.5.2), so the scatter must never bind the old one (KB-OWN-BIOMES3).
   */
  #detail(entry: Detail, width: number, depth: number): GPUTexture | undefined {
    const device = (this.#engine as unknown as { gpu?: GPUDevice }).gpu;
    if (!device) return undefined;
    if (entry.texture && entry.device === device) return entry.texture;
    entry.texture?.destroy();
    const texture = device.createTexture({ size: [width, depth], format: 'r8unorm', usage: 4 | 2 }); // TEXTURE_BINDING | COPY_DST
    device.queue.writeTexture({ texture }, entry.data as Uint8Array<ArrayBuffer>, { bytesPerRow: width }, [
      width,
      depth,
    ]);
    entry.device = device;
    return (entry.texture = texture);
  }

  /** Streams the tiles of a world rectangle (metres) in, nearest the camera first, and drops held tiles beyond the radius. */
  async stream(
    rect: readonly [number, number, number, number],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<void> {
    const eye = this.#engine.camera.position,
      r = this.#options.radius;
    for await (const tile of this.#placement.tiles(rect, { focus: [eye[0], eye[2]], signal: options.signal })) {
      if (this.#disposed) return;
      const dx = Math.max(0, Math.abs(tile.origin[0] + tile.size / 2 - eye[0]) - tile.size / 2),
        dz = Math.max(0, Math.abs(tile.origin[1] + tile.size / 2 - eye[2]) - tile.size / 2);
      if (Math.hypot(dx, dz) <= r) this.add(tile, Math.hypot(dx, dz));
      await new Promise((done) => setTimeout(done, 0));
    }
    // Free the slots of tiles now out of range.
    for (const key of [...this.#held.keys()]) {
      const [x, z] = key.split(',').map(Number),
        side = this.#placement.tileSize,
        cx = this.#options.bounds[0] + (x + 0.5) * side,
        cz = this.#options.bounds[1] + (z + 0.5) * side;
      if (Math.hypot(cx - eye[0], cz - eye[2]) > r + side) this.remove(key);
    }
  }

  /**
   * Puts one placed tile on the GPU (its objects by species, dead trees as snags, each species only within its draw
   * distance of the tile's nearest point, `distance`) and, within 300 m or a tile beyond the detail radius, its detail
   * densities.
   */
  add(tile: PlacedTile, distance = 0): void {
    const key = `${tile.x},${tile.z}`,
      bySpecies = new Map<number, number[]>(),
      dead: number[] = [],
      // A felled tree's pieces, each a record and the yaw it lies at (-1: its own); the lying trees by species.
      stumps: [number, number][] = [],
      stems = new Map<number, [number, number][]>(),
      thrown = new Map<number, [number, number][]>(),
      felled = (lists: Map<number, [number, number][]>, s: number, entry: [number, number]) => {
        let list = lists.get(s);
        if (!list) lists.set(s, (list = []));
        list.push(entry);
      };
    // A worker's groups go up in steps; with a blast's fate each object is sorted here instead.
    if (tile.groups && !this.#fate) {
      for (const step of this.steps(tile, distance)) step();
      return;
    }
    const fate = this.#fate,
      side = tile.size / 65536; // float division: metres per record unit
    for (let k = 0; k < tile.count; k++) {
      const age = tile.instances[k * 8 + 7] >> 4,
        s = tile.instances[k * 8 + 4];
      // The blast's fate (fate): a snapped tree leaves its stump and lays its stem down the way it fell, an uprooted
      // one lies with its root plate lifted; none vanishes.
      const got: ObjectFate =
          fate && age < 2
            ? fate(
                tile.origin[0] + (tile.instances[k * 8] | (tile.instances[k * 8 + 1] << 8)) * side,
                tile.origin[1] + (tile.instances[k * 8 + 2] | (tile.instances[k * 8 + 3] << 8)) * side,
                tile.species[s]!,
                2 ** ((tile.instances[k * 8 + 5] - 128) / 32), // float: view only
              )
            : 'standing',
        left = typeof got === 'string' ? got : got.fate,
        toward = typeof got === 'string' ? undefined : got.toward,
        yaw = toward !== undefined && Number.isFinite(toward) ? yawByte(toward) : -1;
      // A felled tree that came to rest by the physics (setFelled) is drawn posed; the tiles draw only its stump.
      const posed =
        left !== 'standing' &&
        this.#felledKeys.has(
          felledKey(
            tile.origin[0] + (tile.instances[k * 8] | (tile.instances[k * 8 + 1] << 8)) * side,
            tile.origin[1] + (tile.instances[k * 8 + 2] | (tile.instances[k * 8 + 3] << 8)) * side,
          ),
        );
      if (left === 'uprooted') {
        if (!posed) felled(thrown, s, [k, yaw]);
      } else if (left === 'broken') {
        stumps.push([k, -1]);
        if (!posed) felled(stems, s, [k, yaw]);
      } else if (age >= 2) dead.push(k);
      else {
        let list = bySpecies.get(s);
        if (!list) bySpecies.set(s, (list = []));
        list.push(k);
      }
    }
    const gather = (list: number[]) => {
      const out = new Uint8Array(list.length * 8);
      list.forEach((k, i) => out.set(tile.instances.subarray(k * 8, k * 8 + 8), i * 8));
      return out;
    };
    this.remove(key);
    const feet: number[] = [];
    const put = (entry: SpeciesEntry | undefined, list: number[]) => {
      if (!entry || distance > entry.radius) return;
      // The first part of each form holds its records; the others share them.
      for (const [f, records] of splitForms(gather(list), entry.heads.length).entries()) {
        const held = this.#cap(records, entry.heads[f].slotSize);
        entry.heads[f].setTile(key, tile.origin, tile.size, held);
        this.#press(feet, tile, held, entry.feet[f]);
      }
    };
    for (const [s, list] of bySpecies) put(this.#species.get(tile.species[s]), list);
    put(this.#snags, dead);
    // The fallen pieces, each record turned the way its tree fell.
    const lay = (entry: SpeciesEntry | undefined, list: [number, number][]) => {
      if (!entry || distance > entry.radius || !list.length) return;
      const records = gather(list.map(([k]) => k));
      list.forEach(([, yaw], i) => {
        if (yaw >= 0) records[i * 8 + 6] = yaw;
      });
      for (const [f, part] of splitForms(records, entry.heads.length).entries()) {
        const held = this.#cap(part, entry.heads[f].slotSize);
        entry.heads[f].setTile(key, tile.origin, tile.size, held);
        this.#press(feet, tile, held, entry.feet[f]);
      }
    };
    lay(this.#stumps, stumps);
    for (const [s, list] of stems) lay(this.#laidOf(tile.species[s]!)?.stem, list);
    for (const [s, list] of thrown) lay(this.#laidOf(tile.species[s]!)?.uprooted, list);
    this.#options.ground?.set(key, feet);
    this.#held.set(key, tile.count);
    if (distance <= this.#detailReach) for (const d of tile.density) this.#density(tile, d);
  }

  /** Adds the footprints of one form's records to `out`: each record's place, and its scale times the form's radius. */
  #press(out: number[], tile: PlacedTile, records: Uint8Array, foot: Foot | undefined): void {
    if (!foot || !this.#options.ground) return;
    const side = tile.size / 65536; // float division: metres per record unit
    for (let at = 0; at < records.length; at += 8) {
      const x = tile.origin[0] + (records[at] | (records[at + 1] << 8)) * side,
        z = tile.origin[1] + (records[at + 2] | (records[at + 3] << 8)) * side;
      out.push(x, z, Math.min(100, foot.radius * 2 ** ((records[at + 5] - 128) / 32)), foot.kind); // float: view only
    }
  }

  /** A tile denser than its slot keeps the first records (recorded in `dropped`). */
  #cap(records: Uint8Array, slotSize: number): Uint8Array {
    const n = records.length >> 3;
    if (n <= slotSize) return records;
    this.dropped += n - slotSize;
    return records.subarray(0, slotSize * 8);
  }

  /** Tiles within this distance of the camera write their detail densities (detail is drawn much closer). */
  get #detailReach(): number {
    return Math.max(Math.min(this.#options.radius, 300), this.#options.detailRadius + this.#placement.tileSize);
  }

  /**
   * The work of `add` as small steps (one species' records, one detail map, each well under a tenth of a millisecond),
   * for a caller that spreads a tile over frames: run them in order. Each species is replaced in one step, so the
   * tile's old objects stay drawn until their new ones are in. Detail densities are written for tiles within 300 m
   * (or a tile beyond the detail radius); add the tile again when it comes closer.
   */
  steps(tile: PlacedTile, distance = 0): (() => void)[] {
    if (!tile.groups || this.#fate) return [() => this.add(tile, distance)];
    const key = `${tile.x},${tile.z}`,
      records = new Map<ScatterTiles, Uint8Array>(),
      pressed: [Uint8Array, Foot | undefined][] = [],
      out: (() => void)[] = [];
    for (const g of tile.groups) {
      const entry = g.dead ? this.#snags : this.#species.get(tile.species[g.species]);
      if (!entry || distance > entry.radius) continue;
      for (const [f, list] of splitForms(g.records, entry.heads.length).entries()) {
        const held = this.#cap(list, entry.heads[f].slotSize);
        records.set(entry.heads[f], held);
        pressed.push([held, entry.feet[f]]);
      }
    }
    const held = this.#held.has(key);
    for (const entry of this.#entries())
      for (const t of entry.heads) {
        const r = records.get(t);
        if (r) out.push(() => t.setTile(key, tile.origin, tile.size, r));
        else if (held) out.push(() => t.removeTile(key));
      }
    if (this.#options.ground)
      out.push(() => {
        const feet: number[] = [];
        for (const [list, foot] of pressed) this.#press(feet, tile, list, foot);
        this.#options.ground!.set(key, feet);
      });
    out.push(() => this.#held.set(key, tile.count));
    if (distance <= this.#detailReach) for (const d of tile.density) out.push(() => this.#density(tile, d));
    return out;
  }

  /** One detail density map of a tile into its world-wide texture (one texel every detailResolution metres). */
  #density(tile: PlacedTile, d: PlacedTile['density'][number]): void {
    const entry = this.#details.find((e) => e.id === d.id);
    if (!entry) return;
    const res = this.#options.detailResolution,
      [x0, z0, x1] = this.#options.bounds,
      width = Math.ceil((x1 - x0) / res), // float division: view only
      depth = entry.data.length / width, // float division: exact
      cells = Math.round(Math.sqrt(d.data.length)),
      step = tile.size / cells, // float division: metres per cell
      every = Math.max(1, Math.round(res / step)), // float division: view only
      n = Math.ceil(cells / every), // float division: view only
      us = new Int32Array(n),
      vs = new Int32Array(n);
    // The texel of every sampled column and row, once.
    for (let i = 0; i < n; i++) {
      us[i] = Math.floor((tile.origin[0] + i * every * step - x0) / res); // float division: view only
      vs[i] = Math.floor((tile.origin[1] + i * every * step - z0) / res); // float division: view only
    }
    const device = (this.#engine as unknown as { gpu?: GPUDevice }).gpu,
      s = d.sampled;
    if (
      s?.every === every &&
      us[0] >= 0 &&
      vs[0] >= 0 &&
      us[n - 1] === us[0] + n - 1 &&
      vs[n - 1] === vs[0] + n - 1 &&
      us[n - 1] < width &&
      vs[n - 1] < depth
    ) {
      // Sampled by the worker for this texel grid and inside the texture: rows in, and the upload straight from it.
      for (let j = 0; j < n; j++) entry.data.set(s.data.subarray(j * n, (j + 1) * n), (vs[0] + j) * width + us[0]);
      if (entry.texture && device && entry.device === device)
        device.queue.writeTexture(
          { texture: entry.texture, origin: [us[0], vs[0]] },
          s.data as Uint8Array<ArrayBuffer>,
          { bytesPerRow: n },
          [n, n],
        );
      return;
    }
    let u0 = Infinity,
      u1 = -1,
      v0 = Infinity,
      v1 = -1;
    for (let j = 0; j < n; j++) {
      const v = vs[j];
      if (v < 0 || v >= depth) continue;
      for (let i = 0; i < n; i++) {
        const u = us[i];
        if (u < 0 || u >= width) continue;
        entry.data[v * width + u] = d.data[j * every * cells + i * every];
        if (u < u0) u0 = u;
        if (u > u1) u1 = u;
      }
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    // Upload the texels the tile covers from a compact copy (the texture is made on the first frame that reads it).
    if (!entry.texture || !device || entry.device !== device || u1 < u0 || v1 < v0) return;
    const w = u1 - u0 + 1,
      h = v1 - v0 + 1,
      block = new Uint8Array(w * h);
    for (let v = 0; v < h; v++) block.set(entry.data.subarray((v0 + v) * width + u0, (v0 + v) * width + u0 + w), v * w);
    device.queue.writeTexture({ texture: entry.texture, origin: [u0, v0] }, block, { bytesPerRow: w }, [w, h]);
  }

  /** Takes one tile's objects off the GPU, also those of a tile whose `steps` only ran in part. */
  remove(key: string): void {
    this.#held.delete(key);
    this.#options.ground?.remove(key);
    for (const entry of this.#entries()) for (const t of entry.heads) t.removeTile(key);
  }

  /** Frees every scatter and texture. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const entry of this.#posed) this.#drop(entry);
    this.#posed = [];
    for (const offs of this.#casterOffs.values()) {
      for (const off of offs.values()) off();
      offs.clear();
    }
    this.#casterOffs.clear();
    this.#release();
    this.#capture = undefined;
    this.#offSeasons?.();
    this.#far?.dispose();
    // Sharing parts first, then the part whose buffers they read.
    for (const entry of this.#entries()) for (const t of [...entry.tiles].reverse()) t.dispose();
    for (const imposter of this.#imposters.values()) imposter.dispose();
    this.#imposters.clear();
    for (const d of this.#details) {
      d.scatter.dispose();
      d.near?.dispose();
      d.texture?.destroy();
    }
    this.#cover?.dispose();
    const listeners = [...this.#disposers];
    this.#disposers.clear();
    for (const listener of listeners) listener();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
