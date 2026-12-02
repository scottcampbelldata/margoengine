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
   * first frame. Every tree the path passes becomes a hero by default; `max` limits them to that many, those the lens
   * passes nearest first, for a geometry and memory budget (KB-LOOK-HEROBUDGET1). A default of 12 was set when a film's
   * page stalled at load (2026-12-02); the stall was measured to be the terrain's settle (KB-TERRAIN-SETTLEWAKE1), the
   * hero search and builds under a second, so the default is no limit again. Returns how many trees became heroes.
   */
  heroes(path: readonly (readonly [number, number, number])[], options?: { readonly radius?: number; readonly max?: number }): number;
  /**
   * What the last `heroes` call found: the trees standing within 16 m cells of the path, and the nearest a path point
   * came to one of their trunks across the ground, metres (Infinity with none); null before `heroes`. A path that makes
   * no hero says here whether it passes no tree or passes them farther than their crowns and `radius`.
   */
  readonly heroSearch: { readonly trees: number; readonly nearest: number } | null;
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

export async function plantConiferStands(engine: EngineKernel, options: ConiferStandsOptions): Promise<ConiferStands> {
  const [{ Geometry, PbrMaterial }, { Scatter }, { scatterPlacements }, conifers, hero] = await Promise.all([
      import('@margoengine/core'),
      import('@margoengine/scatter'),
      import('@margoengine/scatter/place'),
      import('@margoengine/procedural/conifers'),
      import('@margoengine/procedural/conifer-hero'),
    ]),
    { coniferLevels, coniferSeasonLeaf, CONIFER_SPECIES } = conifers,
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
        CELL = 16,
        grid = new Set<string>();
      for (const q of path) grid.add(`${Math.floor(q[0] / CELL)},${Math.floor(q[2] / CELL)}`);
      let made = 0,
        trees = 0,
        nearest = Infinity;
      for (const entry of planted) {
        if (made >= max) break;
        const { stand, options: o, band, parts: p } = entry,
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
          { heroes, clearings } = heroStand(transforms, path, {
            reach: form.crownWidth / 2,
            height: form.height,
            radius,
            ...(Number.isFinite(max) ? { max: max - made } : {}),
          });
        for (let k = 0; k < transforms.length; k += 16) {
          trees++;
          for (const q of path) nearest = Math.min(nearest, Math.hypot(q[0] - transforms[k + 12], q[2] - transforms[k + 14]));
        }
        if (!heroes.length) continue;
        // The stand again, without its heroes.
        stand.stems.dispose();
        stand.canopy?.dispose();
        entry.options = { ...o, clearings: [...(o.clearings ?? []), ...clearings] } as ScatterOptions;
        Object.assign(stand, attach(p, entry.options));
        for (const hero of heroes) {
          // A stand of one at the hero's root: its matrix from the same CPU placement, the lens's points in its frame.
          const x = hero.matrix[12],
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
              seed: (o.seed ?? 1) + 1 + made,
              scale: [sc, sc],
              maxSlope: 90,
            } as ScatterOptions,
            placed = scatterPlacements(one as never, { height }).transforms;
          if (placed.length !== 16) continue;
          const near = path.filter((q) => Math.hypot(q[0] - x, q[2] - z) <= (form.crownWidth / 2) * sc + radius),
            h = coniferHero(p.levels, { focus: heroFocus(near, placed), radius }),
            canopy0 = new Geometry(p.levels.canopy[0].positions, p.levels.canopy[0].normals, h.canopyIndices),
            rings = [canopy0, ...p.levels.canopy.slice(1).map(geometryOf)],
            { stems, canopy } = attach(p, one, rings),
            world = (g: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }) => {
              const P = new Float32Array(g.positions.length),
                N = new Float32Array(g.normals.length),
                m = placed;
              for (let v = 0; v < P.length; v += 3) {
                const [a, b, c] = [g.positions[v], g.positions[v + 1], g.positions[v + 2]],
                  [u, w, t] = [g.normals[v], g.normals[v + 1], g.normals[v + 2]];
                for (let i = 0; i < 3; i++) {
                  P[v + i] = m[i] * a + m[4 + i] * b + m[8 + i] * c + m[12 + i];
                  N[v + i] = m[i] * u + m[4 + i] * w + m[8 + i] * t;
                }
                const l = Math.hypot(N[v], N[v + 1], N[v + 2]) || 1;
                N[v] /= l;
                N[v + 1] /= l;
                N[v + 2] /= l;
              }
              return new Geometry(P, N, g.indices);
            },
            s = CONIFER_SPECIES[form.species];
          engine.createMesh().setGeometry(world(h.twigs)).setMaterial(new PbrMaterial({ color: [...s.bark], roughness: 0.9 }));
          for (const g of h.needles)
            engine
              .createMesh()
              .setGeometry(world(g))
              .setMaterial(new PbrMaterial({ color: [...p.leaf.albedo], roughness: 0.6, doubleSided: true }));
          out.push({ species: form.species, age: stand.age, open: stand.open, levels: p.levels, stems, ...(canopy ? { canopy } : {}), shape: p.shape });
          made++;
        }
      }
      (this as { heroSearch: ConiferStands['heroSearch'] }).heroSearch = { trees, nearest };
      return made;
    },
    dispose() {
      for (const t of textures) t.destroy();
      textures.length = 0;
    },
  };
}
