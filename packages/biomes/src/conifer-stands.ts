// Conifer stands from a measured forest cover map (`@margoengine/biomes/conifer-stands`): the forest a film or a world draws
// from a survey's forest mask, its species shares and its ages, each species' trees as GPU scatters of
// `@margoengine/procedural/conifers` meshes, and the trees a lens passes as their hero level (KB-LOOK-HEROTREE1).
// Moved out of Last Train (engine first, AGENTS.md), where it was written for one film.
//
// - Shares (`alpsStandShares`): which of the Central Alps' species stands in each cell, from the alps-subalpine graph
//   (`alpsSubalpineGraph`) evaluated over a BiomeWorld: its elevation bands and aspect weights (Ott et al. 1997; NaiS,
//   Frehner et al. 2005; Holtmeier 2009); silver fir takes up to 45 percent of the montane spruce's place on cool
//   slopes (Abies alba's shade tolerance and its montane mixed stands, European Atlas of Forest Tree Species 2016; the
//   45 percent is ours). The graph's thermal gate is left out: the cover map already holds the real tree line.
// - Stands (`plantConiferStands`): per species its density map is the cover times its share, scaled so its densest
//   cell is full; it is split by each cell's openness (`standOpenness`, `opennessBands`), and each band is planted per
//   age with the tree built at that `open`, so edge and clearing trees keep their crowns down the stem.
// - Heroes (`ConiferStands.heroes`): from a camera path, the trees it passes (`heroStand` over `scatterPlacements`, the
//   CPU placement of each stand's scatter, so no frame is drawn or read back) leave their stand through a clearing and
//   stand again as one-tree scatters, their cards near the lens replaced by twigs and needles (`coniferHero`).
import type { EngineKernel, Geometry } from '@margoengine/core';
import type { Scatter, ScatterOptions } from '@margoengine/scatter';
import type {
  ConiferAge,
  ConiferLevels,
  ConiferSeason,
  ConiferSpecies,
  opennessBands as OpennessBands,
  standOpenness as StandOpenness,
} from '@margoengine/procedural/conifers';
import { evaluateGraph } from './graph.js';
import { setGroundClaim } from '../../shared/ground-claim.js';
import type { BiomeWorld } from './world.js';
import type { PlacementGraph } from './graph.js';

declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number };

/** The species `alpsStandShares` gives shares for. */
export const ALPS_STAND_SPECIES = [
  'norway-spruce',
  'silver-fir',
  'norway-spruce-high',
  'european-larch',
  'swiss-stone-pine',
  'mountain-pine',
] as const satisfies readonly ConiferSpecies[];

/**
 * Each Central Alps species' share of every cell, 0 to 255 summing to 255 where any stands (the scale of a cover map): the alps-subalpine `graph`
 * (`alpsSubalpineGraph` of `@margoengine/biomes/treeline`) evaluated over `world`'s tiles. Cell (i, j) is the world's
 * cell at its own resolution from its origin; the grid is `width` x `height` cells, row-major.
 * @example
 * const shares = await alpsStandShares(world, alpsSubalpineGraph({ seed: 46 }), { width: 1024, height: 1024 });
 */
export async function alpsStandShares(
  world: BiomeWorld,
  graph: PlacementGraph,
  grid: { readonly width: number; readonly height: number },
  options: { readonly signal?: AbortSignal } = {},
): Promise<Record<(typeof ALPS_STAND_SPECIES)[number], Float64Array>> {
  const { width, height } = grid;
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0))
    throw new RangeError('alpsStandShares: the grid needs a whole width and height of cells.');
  const side = Math.round(world.tileSize / world.resolution),
    names = ['spruce-band', 'high-band', 'larch-band', 'pine-band', 'warm-weight', 'cool-weight', 'mountain-pine'] as const,
    w = Object.fromEntries(names.map((n) => [n, new Uint8Array(width * height)])) as Record<(typeof names)[number], Uint8Array>;
  for (let tz = 0; tz * side < height && tz < world.tilesZ; tz++)
    for (let tx = 0; tx * side < width && tx < world.tilesX; tx++) {
      const tile = await world.tile(tx, tz, { layers: ['height', 'slope', 'curvature', 'treeline'], signal: options.signal });
      for (const name of names) {
        const mask = evaluateGraph(graph, name, tile),
          out = w[name];
        for (let j = 0; j < side; j++)
          for (let i = 0; i < side; i++) {
            const x = tx * side + i,
              z = tz * side + j;
            if (x < width && z < height) out[z * width + x] = mask[j * side + i];
          }
      }
    }
  const shares = Object.fromEntries(ALPS_STAND_SPECIES.map((s) => [s, new Float64Array(width * height)])) as Record<
    (typeof ALPS_STAND_SPECIES)[number],
    Float64Array
  >;
  for (let k = 0; k < width * height; k++) {
    const v = (name: (typeof names)[number]) => w[name][k] / 255,
      cool = Math.max(0, (v('cool-weight') - 0.55) / 0.45),
      raw = [
        v('spruce-band') * (1 - 0.45 * cool),
        v('spruce-band') * 0.45 * cool,
        v('high-band'),
        v('larch-band') * v('warm-weight'),
        v('pine-band') * v('cool-weight'),
        v('mountain-pine'),
      ];
    let sum = 0;
    for (const r of raw) sum += r;
    if (sum > 0) ALPS_STAND_SPECIES.forEach((s, i) => (shares[s][k] = (255 * raw[i]) / sum));
  }
  return shares;
}

/** One age of a species' stand. */
export interface ConiferStandAge {
  readonly age: ConiferAge;
  /** Share of the species' trees at this age, 0 to 1. */
  readonly share: number;
  readonly clumps?: ScatterOptions['clumps'];
  /** Scale range of the trees. Default [0.85, 1.2]. */
  readonly scale?: readonly [number, number];
}

/** Options of {@link plantConiferStands}. */
export interface ConiferStandsOptions {
  /** The forest's measured cover: 0 to 255 a cell, row-major, over `bounds` `[minX, minZ, maxX, maxZ]` metres. */
  readonly cover: {
    readonly data: Uint8Array;
    readonly width: number;
    readonly height: number;
    readonly bounds: readonly [number, number, number, number];
  };
  /** The ground: its height function and the heightmap texture made from it over `cover.bounds`. */
  readonly height: (x: number, z: number) => number;
  readonly heightmap: () => GPUTexture;
  /** Each species' share of every cover cell, 0 to 255 (`alpsStandShares`). */
  readonly shares: Readonly<Partial<Record<ConiferSpecies, ArrayLike<number>>>>;
  /** The stands: a species and its ages. */
  readonly stands: readonly { readonly species: ConiferSpecies; readonly ages: readonly ConiferStandAge[] }[];
  /** Scatter candidates over the cover square at full cover. Required. */
  readonly candidates: number;
  /** Scatter LOD distances. Default [90, 420, 4500]. */
  readonly lod?: readonly [number, number, number];
  /** Season of the meshes. Default 'summer'. */
  readonly season?: ConiferSeason;
  /** Openness levels the stands are split into (`opennessBands`). Default [0, 0.5, 1]. */
  readonly open?: readonly number[];
  /** Seeds of the meshes and the scatters. Default { mesh: 300, scatter: 4471 }. */
  readonly seed?: { readonly mesh?: number; readonly scatter?: number };
  /** Scatter options every stand takes (clearings, paths, maxSlope, sink, wind, variation, lodFade). */
  readonly scatter?: Partial<ScatterOptions>;
}

/** A planted stand: one species, age and openness band. */
export interface ConiferStand {
  readonly species: ConiferSpecies;
  readonly age: ConiferAge;
  readonly open: number;
  readonly levels: ConiferLevels;
  /** Its stems' scatter (the one a camera check reads) and its canopy's. */
  stems: Scatter;
  canopy?: Scatter;
  /**
   * What a camera check sees of one tree at scale 1: the stem up to `top`, and the crown as a cylinder of `spread`
   * from `crown` to `top` passing `1 - opacity` of the light (a bare larch's twigs much more).
   */
  readonly shape: { readonly top: number; readonly crown: number; readonly spread: number; readonly opacity: number };
}

/** What {@link plantConiferStands} gives. */
export interface ConiferStands {
  /** Every stand, and after `heroes` the hero trees too (each a stand of one). */
  readonly stands: ConiferStand[];
  /**
   * Gives the trees a camera `path` (world points) passes within `radius` metres (default 2.5) their hero level: each
   * leaves its stand through a clearing and stands again with twigs and needles near the lens. Call once, before the
   * first frame. The trees the lens passes nearest become heroes first, across every stand, while their geometry stays
   * within `bytes` (default {@link HERO_BYTES}, 1 GiB as core keeps it) and their count within `max` (default no limit);
   * a hero that would pass the budget is left in its stand as it was (KB-LOOK-HEROBUDGET1). `heroSearch` says how many
   * the path passed and how many were made. Returns how many trees became heroes.
   */
  heroes(
    path: readonly (readonly [number, number, number])[],
    options?: { readonly radius?: number; readonly max?: number; readonly bytes?: number },
  ): number;
  /**
   * What the last `heroes` call found: the trees standing within 16 m cells of the path, and the nearest a path point
   * came to one of their trunks across the ground, metres (Infinity with none); null before `heroes`. A path that makes
   * no hero says here whether it passes no tree or passes them farther than their crowns and `radius`.
   */
  readonly heroSearch: {
    readonly trees: number;
    readonly nearest: number;
    /** Trees the path passes within their crowns and `radius`: the heroes before the budget. */
    readonly found: number;
    /** Heroes made, and their geometry's bytes as core keeps it (24 a vertex, 4 an index). */
    readonly heroes: number;
    readonly bytes: number;
  } | null;
  /** Frees the textures and scatters it made. */
  dispose(): void;
}

/** One scatter of {@link coniferStandPlans}: a species, age and openness band, and what its scatter takes. */
export interface ConiferStandPlan {
  readonly species: ConiferSpecies;
  readonly age: ConiferAge;
  /** The band's openness, the trees' `open`. */
  readonly open: number;
  /** The band's density map, 0 to 255 a cover cell. */
  readonly density: Uint8Array;
  /** Scatter candidates over the cover square. */
  readonly count: number;
  /** The tree mesh's seed and the scatter's. */
  readonly meshSeed: number;
  readonly scatterSeed: number;
  readonly clumps?: ScatterOptions['clumps'];
  readonly scale: readonly [number, number];
}

/**
 * The scatters a forest's stands plant, on the CPU ({@link plantConiferStands} attaches them): per species its density
 * map, the cover times its share scaled so its densest cell is full, split by openness into bands, and per age and
 * band the candidates and seeds. With `scatterPlacements` of `@margoengine/scatter/place` they give every tree before
 * anything draws.
 * @throws RangeError for a cover or share map whose size does not match, or no candidates.
 * @example
 * const plans = await coniferStandPlans(cover, { 'norway-spruce': new Float64Array(64 * 64).fill(255) },
 *   [{ species: 'norway-spruce', ages: [{ age: 'mature', share: 1 }] }], { candidates: 20000 });
 */
export async function coniferStandPlans(
  cover: ConiferStandsOptions['cover'],
  shares: ConiferStandsOptions['shares'],
  stands: ConiferStandsOptions['stands'],
  options: Pick<ConiferStandsOptions, 'candidates' | 'open' | 'seed'>,
): Promise<ConiferStandPlan[]> {
  const { opennessBands, standOpenness } = (await import('@margoengine/procedural/conifers')) as {
    opennessBands: typeof OpennessBands;
    standOpenness: typeof StandOpenness;
  };
  const cells = cover.width * cover.height,
    levelsOpen = options.open ?? [0, 0.5, 1],
    meshSeed = options.seed?.mesh ?? 300,
    scatterSeed = options.seed?.scatter ?? 4471,
    candidates = options.candidates;
  if (!(cover.data.length === cells && cells > 0))
    throw new RangeError('coniferStandPlans: cover data must hold width x height cells.');
  if (!(candidates > 0)) throw new RangeError('coniferStandPlans: give the scatter candidates over the cover square.');
  const openness = standOpenness(cover.data, cover.width, cover.height, {
      cell: (cover.bounds[2] - cover.bounds[0]) / cover.width,
    }),
    plans: ConiferStandPlan[] = [];
  stands.forEach(({ species, ages }, k) => {
    const share = shares[species];
    if (!share) return;
    if (share.length !== cells)
      throw new RangeError(`coniferStandPlans: the ${species} share map must hold the cover's cells.`);
    const raw = new Float32Array(cells);
    let peak = 1;
    for (let c = 0; c < cells; c++) {
      raw[c] = (cover.data[c] * share[c]) / 255;
      peak = Math.max(peak, raw[c]);
    }
    const data = new Uint8Array(cells);
    for (let c = 0; c < cells; c++) data[c] = Math.round((raw[c] * 255) / peak);
    const bands = opennessBands(data, openness, levelsOpen).maps,
      perSpecies = (candidates * peak) / 255;
    ages.forEach(({ age, share: ageShare, clumps, scale = [0.85, 1.2] }, a) =>
      bands.forEach((density, b) => {
        const count = Math.round(perSpecies * ageShare);
        if (count < 1) return;
        plans.push({
          species,
          age,
          open: levelsOpen[b],
          density,
          count,
          meshSeed: meshSeed + k * 7 + a,
          scatterSeed: scatterSeed + k * 131 + a * 17 + b * 7919,
          ...(clumps ? { clumps } : {}),
          scale,
        });
      }),
    );
  });
  return plans;
}


/**
 * Plants conifer stands over a measured cover map (see the module header).
 * @throws RangeError for a cover whose size does not match, no candidates, or a share map of the wrong size.
 * @example
 * const forest = await plantConiferStands(engine, { cover, height, heightmap: () => ground.texture, shares, candidates: 900000,
 *   stands: [{ species: 'norway-spruce', ages: [{ age: 'mature', share: 1 }] }] });
 * forest.heroes(cameraPath);
 */
/**
 * The placement options of one stand, the same for the GPU scatter that draws it and the CPU placement that finds its
 * heroes: the stand's scatter options with its meshes' `reach` (the farthest vertex from a root), which a scatter with
 * exclusions or paths needs to keep every tree's crown off them. The CPU placement once took the options without the
 * reach and threw "exclusions and paths need the Scatter reach" on every stand near the line (KB-BIOMES-HEROREACH1).
 */
export function standPlacementOptions<T extends object>(options: T, reach: number): T & { reach: number } {
  if (!(Number.isFinite(reach) && reach > 0)) throw new RangeError(`standPlacementOptions: reach must be above 0, not ${reach}`);
  return { ...options, reach };
}

/**
 * The default geometry budget of `ConiferStands.heroes`: 1 GiB of hero geometry as core keeps it. Measured on the render
 * PC (examples/showcase-films/last-train-hero-cost.mjs, 2026-12-02): a hero whose crown a lens walks through at eye
 * height is up to 2.1 million triangles and 150 MB kept (a mountain pine; a high-montane spruce 1.5 million and 104 MB),
 * one whose crown edge it passes 0.5 to 0.6 million and 35 to 43 MB; a film page already holds 2.6 GB of JS heap at
 * load, and draft 02's chapter 6 page ran out of memory making every hero its lenses passed, unbudgeted. So about 7
 * crown-through heroes or 25 edge passes, nearest the lens first.
 */
export const HERO_BYTES = 1024 ** 3;

/** The bytes core keeps for a geometry: its interleaved vertices (24 a vertex) and its indices (4 each). */
export const heroGeometryBytes = (g: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> }): number =>
  (g.positions.length / 3) * 24 + g.indices.length * 4;

/** The rotation of a column-major 4 x 4 transform with uniform scale `scale`, as a quaternion [x, y, z, w]. */
export function matrixQuaternion(m: ArrayLike<number>, scale: number): [number, number, number, number] {
  const r = (row: number, column: number) => m[column * 4 + row] / scale,
    trace = r(0, 0) + r(1, 1) + r(2, 2);
  if (trace > 0) {
    const t = Math.sqrt(trace + 1) * 2;
    return [(r(2, 1) - r(1, 2)) / t, (r(0, 2) - r(2, 0)) / t, (r(1, 0) - r(0, 1)) / t, t / 4];
  }
  if (r(0, 0) > r(1, 1) && r(0, 0) > r(2, 2)) {
    const t = Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2)) * 2;
    return [t / 4, (r(0, 1) + r(1, 0)) / t, (r(0, 2) + r(2, 0)) / t, (r(2, 1) - r(1, 2)) / t];
  }
  if (r(1, 1) > r(2, 2)) {
    const t = Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2)) * 2;
    return [(r(0, 1) + r(1, 0)) / t, t / 4, (r(1, 2) + r(2, 1)) / t, (r(0, 2) - r(2, 0)) / t];
  }
  const t = Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1)) * 2;
  return [(r(0, 2) + r(2, 0)) / t, (r(1, 2) + r(2, 1)) / t, t / 4, (r(1, 0) - r(0, 1)) / t];
}

/**
 * Where a hero tree's meshes meet the ground, for the per-frame contact check (film contact coverage, section 5): a
 * hero hangs on the stem its stand of one planted at instance transform `placed` (column-major, uniform scale), rooted
 * where that placement put it. The ground line is `ground`, the ground height the placement sampled (the instance sits
 * the scatter's `sink` below it, so `embed` is that depth, at least 5 mm); the ring is 8 points at `butt`, the stem's
 * radius at the ground before scale, on that line in the mesh's own coordinates.
 */
export function heroGroundClaim(placed: ArrayLike<number>, ground: number, butt: number): { ring: number[]; embed: number } {
  const sc = Math.hypot(placed[0], placed[1], placed[2]),
    embed = Math.max(ground - placed[13], 0.005);
  if (!(sc > 0) || !Number.isFinite(embed) || !(butt > 0))
    throw new RangeError('heroGroundClaim: pass a scaled instance transform, a finite ground height and a butt radius above 0.');
  const ring = Array.from({ length: 8 }, (_, k) => [butt * Math.cos((k * Math.PI) / 4), embed / sc, butt * Math.sin((k * Math.PI) / 4)]).flat();
  return { ring, embed };
}

/**
 * Spends a budget on candidates nearest first: each is costed (built) in order of `nearest` and kept while the kept
 * costs stay within `budget` and their count within `max`; one that would pass the budget is dropped and the next,
 * smaller one may still fit. Returns the
 * kept candidates with their costs, nearest first. The kept costs never sum past `budget` (KB-LOOK-HEROBUDGET1).
 * @throws RangeError for a budget that is negative or not a number.
 * @example
 * const kept = spendNearestFirst([{ nearest: 3, id: 'a' }, { nearest: 1, id: 'b' }], 10, (c) => (c.id === 'a' ? 4 : 8));
 * // [{ item: b, cost: 8 }]: b is nearest and costs 8; a would make 12
 */
export function spendNearestFirst<T extends { readonly nearest: number }, R extends { readonly cost: number }>(
  candidates: readonly T[],
  budget: number,
  cost: (candidate: T) => R,
  max = Infinity,
): (R & { readonly item: T })[] {
  if (!(budget >= 0)) throw new RangeError(`spendNearestFirst: budget must be 0 or more, not ${budget}`);
  const kept: (R & { readonly item: T })[] = [];
  let spent = 0;
  for (const item of [...candidates].sort((a, b) => a.nearest - b.nearest)) {
    if (kept.length >= max) break;
    const built = cost(item);
    if (!(built.cost >= 0)) throw new RangeError(`spendNearestFirst: a cost must be 0 or more, not ${built.cost}`);
    if (spent + built.cost > budget) continue;
    spent += built.cost;
    kept.push({ ...built, item });
  }
  return kept;
}

export async function plantConiferStands(engine: EngineKernel, options: ConiferStandsOptions): Promise<ConiferStands> {
  const [{ Geometry, PbrMaterial }, { Scatter }, { scatterPlacements }, conifers, hero] = await Promise.all([
      import('@margoengine/core'),
      import('@margoengine/scatter'),
      import('@margoengine/scatter/place'),
      import('@margoengine/procedural/conifers'),
      import('@margoengine/procedural/conifer-hero'),
    ]),
    { coniferLevels, coniferSeasonLeaf, coniferStemRadius, CONIFER_SPECIES } = conifers,
    { coniferHero, heroFocus, heroStand } = hero,
    geometryOf = (g: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }) =>
      new Geometry(g.positions, g.normals, g.indices);
  const { cover, height, heightmap, shares, stands } = options,
    lod = options.lod ?? [90, 420, 4500],
    season = options.season ?? 'summer';
  const gpu = (engine as unknown as { gpu: GPUDevice }).gpu,
    textures: GPUTexture[] = [],
    out: ConiferStand[] = [],
    planted: { stand: ConiferStand; options: ScatterOptions; band: Uint8Array; parts: Parts }[] = [],
    bounds = cover.bounds,
    area: [number, number] = [bounds[2] - bounds[0], bounds[3] - bounds[1]],
    center: [number, number, number] = [(bounds[0] + bounds[2]) / 2, 0, (bounds[1] + bounds[3]) / 2],
    texture = (data: Uint8Array) => {
      const t = gpu.createTexture({
        size: [cover.width, cover.height],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      gpu.queue.writeTexture({ texture: t }, data, { bytesPerRow: cover.width }, [cover.width, cover.height]);
      textures.push(t);
      return t;
    };
  type Parts = ReturnType<typeof parts>;
  const parts = (species: ConiferSpecies, age: ConiferAge, seed: number, open: number) => {
    const levels = coniferLevels(species, { age, seed, season, open }),
      leaf = coniferSeasonLeaf(species, season);
    let reach = 0,
      top = 0,
      crown = Infinity,
      spread = 0;
    for (const g of [...levels.trunk, ...levels.canopy])
      for (let i = 0; i < g.positions.length; i += 3)
        reach = Math.max(reach, Math.hypot(g.positions[i], g.positions[i + 1], g.positions[i + 2]));
    const near = levels.canopy[0];
    for (let i = 0; i < near.positions.length; i += 3) {
      top = Math.max(top, near.positions[i + 1]);
      crown = Math.min(crown, near.positions[i + 1]);
      spread = Math.max(spread, Math.hypot(near.positions[i], near.positions[i + 2]));
    }
    return {
      levels,
      reach,
      leaf,
      shape: { top, crown: Number.isFinite(crown) ? crown : top * 0.3, spread, opacity: leaf.foliage > 0.5 ? 0.85 : 0.35 },
    };
  };
  const attach = (p: Parts, o: ScatterOptions, canopyRings?: Geometry[]) => {
    const { levels, reach, leaf } = p,
      s = CONIFER_SPECIES[levels.form.species],
      stems = Scatter.attach(engine, levels.trunk.map(geometryOf) as unknown as [Geometry, Geometry, Geometry], {
        ...standPlacementOptions(o, reach),
        material: new PbrMaterial({ color: [...s.bark], roughness: 0.92 }),
      }),
      canopy = levels.textures
        ? Scatter.attach(engine, (canopyRings ?? levels.canopy.map(geometryOf)) as unknown as [Geometry, Geometry, Geometry], {
            ...standPlacementOptions(o, reach),
            material: new PbrMaterial({ color: [1, 1, 1], roughness: 0.8, doubleSided: true }),
            textures: levels.textures,
            ...(leaf.transmittance ? { leafTransmission: leaf.transmittance } : {}),
            ...(levels.crown ? { crownLight: levels.crown } : {}),
          } as ScatterOptions)
        : undefined;
    return { stems, canopy };
  };
  for (const plan of await coniferStandPlans(cover, shares, stands, options)) {
    const p = parts(plan.species, plan.age, plan.meshSeed, plan.open),
      bandTexture = texture(plan.density),
      o = {
        maxSlope: 44,
        sink: 0.12,
        lodFade: 4,
        ...options.scatter,
        center,
        area,
        bounds,
        heightmap,
        densityMap: () => bandTexture,
        count: plan.count,
        seed: plan.scatterSeed,
        ...(plan.clumps ? { clumps: plan.clumps } : {}),
        lod,
        scale: plan.scale,
      } as ScatterOptions,
      { stems, canopy } = attach(p, o),
      stand: ConiferStand = {
        species: plan.species,
        age: plan.age,
        open: plan.open,
        levels: p.levels,
        stems,
        ...(canopy ? { canopy } : {}),
        shape: p.shape,
      };
    out.push(stand);
    planted.push({ stand, options: o, band: plan.density, parts: p });
  }
  return {
    stands: out,
    heroSearch: null,
    heroes(path, heroOptions = {}) {
      const radius = heroOptions.radius ?? 2.5,
        max = heroOptions.max ?? Infinity,
        budget = heroOptions.bytes ?? HERO_BYTES,
        CELL = 16,
        grid = new Set<string>();
      if (!(budget >= 0)) throw new RangeError(`ConiferStands.heroes: bytes must be 0 or more, not ${budget}`);
      for (const q of path) grid.add(`${Math.floor(q[0] / CELL)},${Math.floor(q[2] / CELL)}`);
      let trees = 0,
        nearest = Infinity;
      // Every stand's trees the path passes, from the stands' own CPU placement, each with how near the lens comes.
      const found: { entry: (typeof planted)[number]; hero: { matrix: Float32Array }; clearing: { center: [number, number]; radius: number; falloff: number }; nearest: number; index: number }[] = [];
      for (const entry of planted) {
        const { options: o, band, parts: p } = entry,
          form = p.levels.form,
          scaleMax = (o.scale ?? [1, 1])[1],
          r = (form.crownWidth / 2) * scaleMax + radius,
          span = Math.ceil(r / CELL),
          within = (x: number, z: number) => {
            const gx = Math.floor(x / CELL),
              gz = Math.floor(z / CELL);
            for (let i = -span; i <= span; i++) for (let j = -span; j <= span; j++) if (grid.has(`${gx + i},${gz + j}`)) return true;
            return false;
          },
          { transforms } = scatterPlacements(standPlacementOptions(o, p.reach) as never, { height, densityMap: { data: band, width: cover.width, height: cover.height }, within }),
          { heroes, clearings } = heroStand(transforms, path, { reach: form.crownWidth / 2, height: form.height, radius });
        for (let k = 0; k < transforms.length; k += 16) {
          trees++;
          for (const q of path) nearest = Math.min(nearest, Math.hypot(q[0] - transforms[k + 12], q[2] - transforms[k + 14]));
        }
        heroes.forEach((hero, i) => {
          let near = Infinity;
          for (const q of path) near = Math.min(near, Math.hypot(q[0] - hero.matrix[12], q[2] - hero.matrix[14]));
          found.push({ entry, hero, clearing: clearings[i], nearest: near, index: found.length });
        });
      }
      // Built nearest the lens first while the heroes' geometry stays within `bytes` (and their count within `max`).
      const kept = spendNearestFirst(found, budget, ({ entry, hero, index }) => {
        const { options: o, parts: p } = entry,
          form = p.levels.form,
          x = hero.matrix[12],
          z = hero.matrix[14],
          sc = Math.hypot(hero.matrix[4], hero.matrix[5], hero.matrix[6]),
          one = {
            ...o,
            clearings: undefined,
            paths: undefined,
            exclusions: undefined,
            densityMap: undefined,
            clumps: undefined,
            center: [x, 0, z],
            area: [0.01, 0.01],
            count: 1,
            // The order the stands found it in, as before the budget: the same hero where every one fits.
            seed: (o.seed ?? 1) + 1 + index,
            scale: [sc, sc],
            maxSlope: 90,
          } as ScatterOptions,
          placed = scatterPlacements(one as never, { height }).transforms;
        if (placed.length !== 16) return { cost: Infinity, h: null, placed: null, one };
        const near = path.filter((q) => Math.hypot(q[0] - x, q[2] - z) <= (form.crownWidth / 2) * sc + radius),
          h = coniferHero(p.levels, { focus: heroFocus(near, placed), radius }),
          cost = [h.twigs, ...h.needles].reduce((sum, g) => sum + heroGeometryBytes(g), 0);
        return { cost, h, placed, one };
      }, max);
      (this as { heroSearch: ConiferStands['heroSearch'] }).heroSearch = {
        trees,
        nearest,
        found: found.length,
        heroes: kept.length,
        bytes: kept.reduce((sum, k) => sum + k.cost, 0),
      };
      // Each stand again, without its heroes; then each hero, a stand of one with its hero level.
      for (const entry of new Set(kept.map((k) => k.item.entry))) {
        const { stand, options: o, parts: p } = entry;
        stand.stems.dispose();
        stand.canopy?.dispose();
        entry.options = { ...o, clearings: [...(o.clearings ?? []), ...kept.filter((k) => k.item.entry === entry).map((k) => k.item.clearing)] } as ScatterOptions;
        Object.assign(stand, attach(p, entry.options));
      }
      for (const { item, h, placed, one } of kept) {
        const { stand, parts: p } = item.entry,
          form = p.levels.form,
          canopy0 = new Geometry(p.levels.canopy[0].positions, p.levels.canopy[0].normals, h!.canopyIndices),
          rings = [canopy0, ...p.levels.canopy.slice(1).map(geometryOf)],
          { stems, canopy } = attach(p, one!, rings),
          s = CONIFER_SPECIES[form.species],
          // The hero's parts stand where its instance does, by the mesh's own transform: no world-space copy.
          m = placed!,
          sc = Math.hypot(m[0], m[1], m[2]),
          claim = heroGroundClaim(m, height(m[12], m[14]), coniferStemRadius(0, form.height, form.dbh, s.flare)),
          place = (mesh: ReturnType<EngineKernel['createMesh']>) => {
            mesh.setPosition([m[12], m[13], m[14]]).setScale([sc, sc, sc]).setQuaternion(matrixQuaternion(m, sc));
            setGroundClaim(mesh, '@margoengine/biomes/conifer-stands', claim.ring, claim.embed);
          };
        place(engine.createMesh().setGeometry(geometryOf(h!.twigs)).setMaterial(new PbrMaterial({ color: [...s.bark], roughness: 0.9 })));
        for (const g of h!.needles)
          place(engine.createMesh().setGeometry(geometryOf(g)).setMaterial(new PbrMaterial({ color: [...p.leaf.albedo], roughness: 0.6, doubleSided: true })));
        out.push({ species: form.species, age: stand.age, open: stand.open, levels: p.levels, stems, ...(canopy ? { canopy } : {}), shape: p.shape });
      }
      return kept.length;
    },
    dispose() {
      for (const t of textures) t.destroy();
      textures.length = 0;
    },
  };
}
