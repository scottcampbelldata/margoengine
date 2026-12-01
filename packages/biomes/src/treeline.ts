import { rangeError } from '../../shared/errors.js';
import { definePlacementGraph, type GraphNode, type PlacementGraph } from './graph.js';

/** Species selectors and local elevation for a patchy subalpine transition. */
export interface AlpineTreelineOptions {
  /** Nominal treeline in metres above sea level, from -500 to 9,000. */
  readonly elevation: number;
  /** Selectors for upright mature trees, in the same format as PlacementGraph.outputs. */
  readonly mature: readonly string[];
  /** Selectors for younger upright trees. Default none. */
  readonly young?: readonly string[];
  /** Selectors for low, wind-stunted trees. */
  readonly stunted: readonly string[];
  /** Vertical size of the transition, 12 to 400 m. Default 140. */
  readonly width?: number;
  /** Size of the world-anchored shelter patches, 20 to 2,000 m. Default 160. */
  readonly patchSize?: number;
  /** Seed for the shelter patches, as a signed 32-bit integer. Default 0. */
  readonly seed?: number;
}

/**
 * An alpine forest placement graph with separate mature, young and stunted cohorts. Low mature forest stays dense,
 * exposed ground thins sooner, and sheltered pockets support islands of young and wind-stunted trees higher up.
 * The profile is a density multiplier. Species ranges and their biome's climate envelope also need to cover it.
 * @example
 * const graph = alpineTreelineGraph({ elevation: 3450, mature: ['fir'], stunted: ['krummholz'] });
 */
export function alpineTreelineGraph(options: AlpineTreelineOptions): PlacementGraph {
  const { elevation, width = 140, patchSize = 160, seed = 0, mature, young = [], stunted } = options;
  if (
    !Number.isFinite(elevation) ||
    elevation < -500 ||
    elevation > 9000 ||
    !Number.isFinite(width) ||
    width < 12 ||
    width > 400 ||
    !Number.isInteger(patchSize) ||
    patchSize < 20 ||
    patchSize > 2000 ||
    !Number.isInteger(seed) ||
    seed < -2147483648 ||
    seed > 2147483647
  )
    throw rangeError('Set a valid treeline elevation, width 12..400 m, patchSize 20..2000 m and int32 seed', 'biomes');
  const outputs: Record<string, string> = Object.create(null);
  for (const [cohort, selectors] of [
    ['mature', mature],
    ['young', young],
    ['stunted', stunted],
  ] as const) {
    if (!Array.isArray(selectors) || (cohort !== 'young' && !selectors.length))
      throw rangeError('Provide at least one selector for both mature and stunted trees', 'biomes');
    for (const selector of selectors) {
      if (typeof selector !== 'string' || !selector || Object.hasOwn(outputs, selector))
        throw rangeError('Treeline cohorts require distinct, nonempty species selectors', 'biomes');
      outputs[selector] = cohort;
    }
  }
  // An open height range has a 50 m feather at blend 0.15. Vary the effective upper slope of each cohort with shelter.
  const below = (id: string, top: number, feather: number): GraphNode => ({
    id,
    op: 'range',
    field: 'height',
    range: [null, elevation + width * top],
    blend: (0.15 * width * feather) / 50,
  });
  return definePlacementGraph({
    nodes: [
      { id: 'patch', op: 'noise', scale: patchSize, seed },
      {
        id: 'pockets',
        op: 'curve',
        input: 'patch',
        points: [
          [0.25, 0.04],
          [0.52, 0.36],
          [0.75, 1],
        ],
      },
      { id: 'hollow', op: 'range', field: 'curvature', range: [null, -0.003], blend: 0.25 },
      { id: 'exposed', op: 'range', field: 'exposure', range: [0.52, null], blend: 0.8 },
      { id: 'leeward', op: 'invert', input: 'exposed' },
      { id: 'contour', op: 'multiply', inputs: ['hollow', 'leeward'] },
      {
        id: 'boost',
        op: 'curve',
        input: 'contour',
        points: [
          [0, 0.12],
          [1, 0.67],
        ],
      },
      { id: 'shelter', op: 'multiply', inputs: ['pockets', 'leeward'] },
      { id: 'pocket-shelter', op: 'max', inputs: ['shelter', 'boost'] },
      below('mature-exposed', -0.48, 0.48),
      below('mature-sheltered', 0.18, 0.55),
      { id: 'mature', op: 'blend', inputs: ['mature-exposed', 'mature-sheltered'], by: 'pocket-shelter' },
      below('young-exposed', -0.18, 0.58),
      below('young-sheltered', 0.4, 0.5),
      { id: 'young', op: 'blend', inputs: ['young-exposed', 'young-sheltered'], by: 'pocket-shelter' },
      {
        id: 'stunted-band',
        op: 'range',
        field: 'height',
        range: [elevation - 0.65 * width, elevation + 0.57 * width],
        blend: 0.36,
      },
      { id: 'stunted', op: 'multiply', inputs: ['stunted-band', 'pocket-shelter'] },
    ],
    outputs,
  });
}

/** Options of {@link alpsSubalpineGraph}. */
export interface AlpsSubalpineOptions {
  /** Tree line in metres above sea level, 1,200 to 3,200. Default 2,250 (the inner Central Alps). */
  readonly treeline?: number;
  /** The biome whose species the graph selects. Default 'alps-subalpine'. */
  readonly biome?: string;
  /** Size of the world-anchored clumps and gaps, 20 to 2,000 m. Default 90. */
  readonly patchSize?: number;
  /** Seed for the clumps, as a signed 32-bit integer. Default 0. */
  readonly seed?: number;
}

/**
 * The Central Alps' subalpine forest as a placement graph over the `alps-subalpine` preset's species: montane Norway
 * spruce below, its narrow high form, European larch and Swiss stone pine up to the tree line, mountain pine krummholz
 * at and above it and in avalanche tracks, which carry no upright trees. Species stand by elevation (`height`) and by
 * the thermal tree line (Korner's margin, which the climate model raises on sunny slopes by their heat load): larch
 * more where it is warmer and stone pine where it is cooler at the same height. Every tree stands in world-anchored
 * clumps with glades between.
 *
 * Bands for a tree line T (Ott, Frehner, Frey and Luscher 1997, "Gebirgsnadelwalder"; Frehner, Wasser and Schwitter
 * 2005, "Nachhaltigkeit und Erfolgskontrolle im Schutzwald" (NaiS), BAFU; Holtmeier 2009, "Mountain Timberlines";
 * European Atlas of Forest Tree Species 2016): Norway spruce to T - 300 m; its high form T - 700 to T - 50; larch
 * T - 900 to T + 30; Swiss stone pine T - 500 to T + 80; mountain pine T - 500 to T + 350, in avalanche tracks and from
 * T - 50 up. Avalanche tracks are the steep (28 to 55 degrees, where avalanches start and run) concave gullies
 * (curvature under -0.004 per metre). The numbers inside the bands are ours.
 * @example
 * const graph = alpsSubalpineGraph({ treeline: 2300 });
 * console.log(graph.outputs['alps-subalpine/swiss-stone-pine']); // stone-pine
 */
export function alpsSubalpineGraph(options: AlpsSubalpineOptions = {}): PlacementGraph {
  const { treeline: t = 2250, biome = 'alps-subalpine', patchSize = 90, seed = 0 } = options;
  if (
    !Number.isFinite(t) ||
    t < 1200 ||
    t > 3200 ||
    !Number.isInteger(patchSize) ||
    patchSize < 20 ||
    patchSize > 2000 ||
    !Number.isInteger(seed) ||
    seed < -2147483648 ||
    seed > 2147483647 ||
    typeof biome !== 'string' ||
    !/^[a-z0-9-]+$/.test(biome)
  )
    throw rangeError('Set a tree line of 1200..3200 m, patchSize 20..2000 m, an int32 seed and a biome id', 'biomes');
  const band = (id: string, lo: number | null, hi: number | null): GraphNode => ({
    id,
    op: 'range',
    field: 'height',
    range: [lo === null ? null : t + lo, hi === null ? null : t + hi],
    // A 100 m feather each side: an open range's blend is 0.15 a 50 m feather, a closed one's a share of its width.
    blend: lo === null || hi === null ? 0.3 : 100 / (hi - lo),
  });
  return definePlacementGraph({
    nodes: [
      // Clumps and glades: noise under 0.3 is a glade, over 0.55 a full group.
      { id: 'noise', op: 'noise', scale: patchSize, seed },
      {
        id: 'clumps',
        op: 'curve',
        input: 'noise',
        points: [
          [0.3, 0],
          [0.55, 0.85],
          [0.7, 1],
        ],
      },
      // Avalanche tracks: steep, concave gullies; no upright tree stands in them.
      { id: 'steep', op: 'range', field: 'slope', range: [28, 55], blend: 0.2 },
      { id: 'gully', op: 'range', field: 'curvature', range: [null, -0.004], blend: 0.5 },
      { id: 'track', op: 'multiply', inputs: ['steep', 'gully'] },
      { id: 'open', op: 'invert', input: 'track' },
      // The thermal tree line, aspect included: trees need a margin of 0 K or more; warm is 3 K or more.
      { id: 'thermal', op: 'range', field: 'treeline', range: [0, null], blend: 0.5 },
      { id: 'warm', op: 'range', field: 'treeline', range: [3, null], blend: 0.5 },
      {
        id: 'warm-weight',
        op: 'curve',
        input: 'warm',
        points: [
          [0, 0.55],
          [1, 1],
        ],
      },
      {
        id: 'cool-weight',
        op: 'curve',
        input: 'warm',
        points: [
          [0, 1],
          [1, 0.55],
        ],
      },
      { id: 'stand', op: 'multiply', inputs: ['clumps', 'open', 'thermal'] },
      band('spruce-band', null, -300),
      { id: 'spruce', op: 'multiply', inputs: ['spruce-band', 'stand'] },
      band('high-band', -700, -50),
      { id: 'high-spruce', op: 'multiply', inputs: ['high-band', 'stand'] },
      band('larch-band', -900, 30),
      { id: 'larch', op: 'multiply', inputs: ['larch-band', 'stand', 'warm-weight'] },
      band('pine-band', -500, 80),
      { id: 'stone-pine', op: 'multiply', inputs: ['pine-band', 'stand', 'cool-weight'] },
      band('mugo-band', -500, 350),
      band('above', -50, null),
      { id: 'mugo-ground', op: 'max', inputs: ['track', 'above'] },
      { id: 'mountain-pine', op: 'multiply', inputs: ['mugo-band', 'mugo-ground'] },
    ],
    outputs: {
      [`${biome}/norway-spruce`]: 'spruce',
      [`${biome}/norway-spruce-high`]: 'high-spruce',
      [`${biome}/european-larch`]: 'larch',
      [`${biome}/swiss-stone-pine`]: 'stone-pine',
      [`${biome}/mountain-pine`]: 'mountain-pine',
    },
  });
}
