// Biome definitions as plain JSON data (spec 3.2), validated and frozen by defineBiome, and quantised to the integer
// envelopes the classifier uses.
import { rangeError, typeError } from '../../shared/errors.js';
import { clampInt, degreesToAngle, qdiv, sincos } from './fixed.js';
import { LAYERS } from './layers.js';

/** A value range `[min, max]`; `null` leaves that side open. */
export type Range = readonly [min: number | null, max: number | null];

/**
 * Where a biome lives: ranges on climate and terrain fields, in plain units. A cell's membership is 1 well inside every
 * range, falls smoothly (a Wendland kernel) across a blend band centred on each bound, and is exactly 0 beyond it.
 */
export interface ClimateEnvelope {
  /** Mean annual temperature, C. */
  readonly temperature?: Range;
  /** Mean temperature of the coldest and of the warmest month, C (the plant functional type limits of BIOME1). */
  readonly coldest?: Range;
  readonly warmest?: Range;
  /** Growing degree days above 5 C. */
  readonly gdd5?: Range;
  /** Days with a mean above 0.9 C. */
  readonly season?: Range;
  /** Korner thermal treeline margin, K: `[0, null]` below the treeline, `[null, 0]` above it. */
  readonly treeline?: Range;
  /** Annual rainfall, mm. */
  readonly rainfall?: Range;
  /** Moisture index AET / PET, 0..1. */
  readonly moistureIndex?: Range;
  /** Soil moisture, 0..1. */
  readonly moisture?: Range;
  /** Height, m. */
  readonly height?: Range;
  /** Slope, degrees. */
  readonly slope?: Range;
  /** Wind exposure, 0..1 (0.5 on flat ground). */
  readonly exposure?: Range;
  /** Soil depth, m. */
  readonly soil?: Range;
  /** Distance to water, m. */
  readonly waterDistance?: Range;
  /** Ranges on other layers in their own units (any `LAYERS` name), or on a user mask `'mask/<name>'` (0..1). */
  readonly custom?: Readonly<Record<string, Range>>;
  /** Blend band as a fraction of each closed range's width (open ranges use a per-field width). Default 0.15. */
  readonly blend?: number;
}

/**
 * A ground material and where it shows inside the biome (ranges as in {@link ClimateEnvelope}, plus curvature). Every
 * range given must hold: a layer with `height` and `temperature` shows where both do.
 */
export interface GroundLayer {
  /** Material key, such as `'grass'`, resolved by the view's material table. */
  readonly material: string;
  readonly slope?: Range;
  readonly height?: Range;
  readonly moisture?: Range;
  /** General curvature, 1/m (positive on convex ground, negative in hollows). */
  readonly curvature?: Range;
  /** Wind exposure 0..1 (Winstral Sx): 0.5 on flat ground, lower in the lee of ridges, higher on windward crests. */
  readonly exposure?: Range;
  /**
   * Snow shelter 0..1, where late-lying snow survives the summer: the mean of three terms, each 0.5 on flat open
   * ground. Facing away from the sun (1 on slopes of 30 degrees or more turned from the warmest aspect, SW in the north,
   * 0 facing it), the lee (1 - `exposure`) and hollows (1 at a curvature of -0.02 per m, 0 at +0.02). For example
   * `{ material: 'firn', height: [3200, null], shelter: [0.6, null] }` lays July snowfields on north-facing benches,
   * lee slopes and gullies and leaves sunny, wind-scoured ridges bare.
   */
  readonly shelter?: Range;
  /** Mean annual, coldest-month and warmest-month temperature, C (snow where it is cold, for example). */
  readonly temperature?: Range;
  readonly coldest?: Range;
  readonly warmest?: Range;
  /** Relative weight where it shows. Default 1. */
  readonly weight?: number;
}

/**
 * Stem size distribution of a species, relative to its reference size (1): `'reverse-j'` (uneven-aged: frequencies
 * fall by `q` per 0.1 of a reference size, de Liocourt; `max` is the largest crown as a multiple of the reference
 * crown) or `'weibull'` (even-aged, `shape` and `scale` in reference sizes). Crowns grow as size^0.75.
 */
export type SizeDistribution =
  | { readonly kind: 'reverse-j'; readonly q: number; readonly max: number }
  | { readonly kind: 'weibull'; readonly shape: number; readonly scale: number };

/**
 * Clustering of a species around hashed parent points: `'thomas'` (Gaussian offspring, sigma = spread), `'matern'`
 * (uniform discs of radius spread) or `'2dt'` (Clark's fat-tailed 2Dt seed kernel, scale spread, shape `tail`: clusters
 * with scattered outliers). `parents * offspring` plants per hectare are clustered; the rest of the species' density is
 * spread at random.
 */
export interface ClusterRule {
  readonly kind: 'thomas' | 'matern' | '2dt';
  /** Parents per hectare. */
  readonly parents: number;
  /** Kernel scale in metres. */
  readonly spread: number;
  /** Mean offspring per parent. Default: density / parents (every plant clustered). */
  readonly offspring?: number;
  /** 2Dt shape p, 0.5..8 (smaller is fatter-tailed). Default 1. */
  readonly tail?: number;
}

/**
 * Stands and clearings of a species: `cover` of the ground, in patches about `scale` metres across, holds the species'
 * whole density, and the rest holds none, with a soft edge. The mean density over a large area stays the species'
 * `density`, so inside a stand it is `density / cover`. Species of one world with the same `scale` share their stands and
 * clearings; a different `scale` gives independent ones.
 */
export interface StandRule {
  /** Size of the patches in metres, 50..2000. */
  readonly scale: number;
  /** Share of the ground in stands, 0.1..1. 1 gives the same objects as no rule. */
  readonly cover: number;
}

/** Colour variation: hue and value jitter 0..1, and whether it follows the seasons. */
export interface ColorVariation {
  readonly hue?: number;
  readonly value?: number;
  /**
   * Follow the seasons: with a `BiomeSeasons` (`@margoengine/biomes/seasons`) given to `BiomeView` or `BiomeObjects`,
   * the colour goes through `seasonalColor` (green-up, autumn colour, bare winter, snow and wet ground). On a species'
   * `color` it tints that species' foliage; on a biome's `tint` it tints every species and detail of the biome and its
   * plant cover ground. Placement is unchanged. Default false.
   */
  readonly seasonal?: boolean;
}

/** A stored species (tree, shrub, rock or prop), placed from B5 on. */
export interface SpeciesRule {
  readonly id: string;
  /** Asset key, such as `'procedural:conifer'`. */
  readonly mesh: string;
  /** Canopy silhouette for a custom tree asset. Built-in tree meshes already name their canopy kind. */
  readonly canopyKind?: 'broadleaf' | 'conifer' | 'palm';
  /** Plants per hectare at full suitability. */
  readonly density: number;
  /** Crown or footprint radius in metres at reference size (scale 1). */
  readonly radius: number;
  readonly size?: SizeDistribution;
  readonly cluster?: ClusterRule;
  /** Stands and clearings at a larger scale than `cluster`. Default none: an even density. */
  readonly stands?: StandRule;
  /** Shade tolerance 0 (needs sun) to 1 (deep shade). Default 0.5. */
  readonly shade?: number;
  readonly suitability?: Partial<
    Record<'temperature' | 'rainfall' | 'moisture' | 'slope' | 'height' | 'waterDistance', Range>
  >;
  /**
   * How far each object's up axis tilts from upright toward the ground normal, 0-1 (default 0). 1 lays stones and
   * debris along the slope; trees usually stay upright. Drawn by `BiomeObjects` (`ScatterOptions.alignToGround`).
   */
  readonly alignToGround?: number;
  /**
   * Metres at scale 1 each object stands below the ground (default 0), more on slopes (`ScatterOptions.sink`:
   * `sink * scale * (1 + tan(slope))`), so stones bed into the hill and trunks stay rooted on its downhill side.
   */
  readonly sink?: number;
  /**
   * The distances in metres where this species' objects hand over from the near mesh to the middle one, from it to the
   * far level (a tree's imposter) and where they stop drawing (`ScatterOptions.lod` of `BiomeObjects`' scatters).
   * Ascending, above 0. Each is capped at the objects' draw radius (`radius`, or `nearRadius` for small plants, rocks
   * and props). Default `[0.15, 0.4, 1] * radius`.
   */
  readonly lod?: readonly [near: number, mid: number, far: number];
  readonly color?: ColorVariation;
  readonly tags?: readonly string[];
  /**
   * The surface fuel model under this species' crowns, by name (`'FM8'` is Anderson 1982's closed timber litter), read by
   * `fuelMap` of `@margoengine/biomes/fuel`. Default none: the species adds no fuel to the map.
   */
  readonly fuel?: string;
}

/** A per-frame detail species (grass, flowers, pebbles), drawn from a density map. */
export interface DetailRule {
  readonly id: string;
  readonly mesh: string;
  /** Instances per square metre at full suitability. */
  readonly density: number;
  readonly suitability?: SpeciesRule['suitability'];
  /** Canopy light range 0..1 where it grows. */
  readonly light?: Range;
  readonly blades?: boolean;
  /**
   * The blades of a `procedural:grass` detail drawn as GrassScatter clumps (@margoengine/scatter/grass): any of its
   * `GrassShape` numbers, such as a field's cut straw stubble (short, stiff, every blade cured). Default GrassScatter's
   * own meadow tussock. A detail id that several biomes share takes the first biome's.
   */
  readonly grass?: DetailGrass;
}

/** A blade detail's clump shape: the plain-number fields of GrassScatter's `GrassShape`, each as it documents. */
export interface DetailGrass {
  readonly height?: number;
  readonly heightVariance?: number;
  readonly width?: number;
  readonly blades?: number;
  readonly radius?: number;
  readonly lean?: number;
  readonly round?: number;
  readonly tussock?: number;
  readonly dry?: number;
  readonly dryColor?: readonly [number, number, number];
  readonly tone?: number;
  readonly hue?: number;
  readonly yellow?: number;
}

const DETAIL_GRASS = [
  'height',
  'heightVariance',
  'width',
  'blades',
  'radius',
  'lean',
  'round',
  'tussock',
  'dry',
  'tone',
  'hue',
  'yellow',
];

/** A biome as plain, JSON-serialisable data. */
export interface BiomeDefinition {
  /** Unique id, `[a-z0-9-]`, such as `'temperate'`. */
  readonly id: string;
  readonly climate: ClimateEnvelope;
  /** Up to 4 ground materials, blended by their rules. */
  readonly ground: readonly GroundLayer[];
  readonly plants?: readonly SpeciesRule[];
  readonly rocks?: readonly SpeciesRule[];
  readonly props?: readonly SpeciesRule[];
  readonly details?: readonly DetailRule[];
  /** Wind strength and detail 0..1. Default 0.4 and 0.3. */
  readonly wind?: { readonly strength: number; readonly detail?: number };
  readonly tint?: ColorVariation;
  /** Breaks equal weights (higher wins). Default 0. */
  readonly priority?: number;
  /**
   * How strongly this biome claims a cell it shares with others, 0.1 to 10. Default 1. A cell's membership in this
   * biome (envelope or zone) is multiplied by it before the top 4 are chosen and their shares computed, so a biome
   * with weight 3 stores three times the share of a weight 1 biome on a cell both cover equally. `priority` still
   * only breaks ties.
   */
  readonly weight?: number;
  /** Whittaker biome classes or Holdridge life zones this biome stands for (the `'whittaker'` and `'holdridge'`
   * classifiers weight biomes by them; see `WHITTAKER` and `holdridgeZone`). */
  readonly zones?: readonly string[];
  /**
   * The fuel model of the open ground between this biome's crowns, by name (`'FM1'` is Anderson 1982's short grass,
   * `'FM5'` green brush), read by `fuelMap` of `@margoengine/biomes/fuel`. Default none: open ground carries no fuel.
   */
  readonly openFuel?: string;
}

/** Envelope fields: layer, conversion from plain units to stored units, and the blend width of an open range. */
const FIELDS: Readonly<Record<string, readonly [layer: string, toStored: number | 'slope', open: number]>> = {
  temperature: ['temperature', 100, 1.5],
  coldest: ['coldest', 100, 2],
  warmest: ['warmest', 100, 1.5],
  gdd5: ['gdd5', 1, 150],
  season: ['season', 1, 10],
  treeline: ['treeline', 100, 0.5],
  rainfall: ['rainfall', 1, 100],
  moistureIndex: ['alpha', 255, 0.06],
  moisture: ['moisture', 255, 0.06],
  height: ['height', 1000, 50],
  slope: ['slope', 'slope', 3],
  exposure: ['exposure', 255, 0.06],
  soil: ['soil', 100, 0.1],
  waterDistance: ['waterDistance', 10, 20],
  curvature: ['curvature', 10000, 0.01],
  // Ground rules only: the view derives it per cell from slope, aspect, exposure and curvature (no tile layer).
  shelter: ['shelter', 255, 0.06],
};

/** One quantised envelope dimension: stored-unit bounds (open sides are +-2^31) and blend width (at least 1). */
export interface Dimension {
  readonly layer: string;
  readonly lo: number;
  readonly hi: number;
  readonly width: number;
}

/** Slope degrees to Q8.8 tan by CORDIC (deterministic), capped at 128. */
function slopeTan(degrees: number): number {
  if (degrees >= 89.5) return 32767;
  const sc = sincos(degreesToAngle(Math.max(0, degrees)), [0, 0]);
  return clampInt(qdiv(sc[1], sc[0]) >> 8, 0, 32767);
}

const isRange = (r: unknown): r is Range =>
  Array.isArray(r) &&
  r.length === 2 &&
  r.every((v) => v === null || (typeof v === 'number' && Number.isFinite(v))) &&
  !(r[0] !== null && r[1] !== null && r[0] > r[1]);

/** Quantises one range on a field (plain units) to a stored-unit dimension. */
export function dimension(field: string, range: Range, blend: number): Dimension {
  if (field in FIELDS) return quantize(FIELDS[field], range, blend);
  if (field.startsWith('mask/')) return quantize([field, 255, 0.06], range, blend);
  if (field in LAYERS) return quantize([field, 1 / LAYERS[field].scale, 3 * LAYERS[field].scale], range, blend); // float division: option units
  throw rangeError('Unknown envelope field; use a ClimateEnvelope field, a LAYERS name or mask/<name>', 'biomes');
}

/** A dimension on one of the envelope fields (no layer table: for ground rules and species suitability). */
export const fieldDimension = (field: string, range: Range, blend = 0.15): Dimension =>
  quantize(FIELDS[field], range, blend);

function quantize(
  [layer, toStored, open]: readonly [layer: string, toStored: number | 'slope', open: number],
  range: Range,
  blend: number,
): Dimension {
  const store = (v: number) =>
    toStored === 'slope' ? slopeTan(v) : clampInt(Math.round(v * toStored), -2147483647, 2147483647);
  const [min, max] = range,
    lo = min === null ? -2147483648 : store(min),
    hi = max === null ? 2147483647 : store(max),
    plain = min !== null && max !== null ? (max - min) * blend : open * (blend / 0.15),
    width = Math.max(1, toStored === 'slope' ? slopeTan(plain) || 1 : Math.round(plain * toStored));
  return { layer, lo, hi, width };
}

/** The quantised envelope of a definition. */
export function envelopeOf(definition: BiomeDefinition): readonly Dimension[] {
  const c = definition.climate,
    blend = c.blend ?? 0.15,
    dims: Dimension[] = [];
  for (const field of Object.keys(FIELDS))
    if (field !== 'curvature' && field !== 'shelter' && c[field as keyof ClimateEnvelope] !== undefined)
      dims.push(dimension(field, c[field as keyof ClimateEnvelope] as Range, blend));
  for (const [field, range] of Object.entries(c.custom ?? {})) dims.push(dimension(field, range, blend));
  return dims;
}

const ID = /^[a-z0-9][a-z0-9-]*$/;
const FUEL = /^[A-Za-z][\w-]{0,31}$/;

/** The range fields of a {@link GroundLayer}, in the order views read them. */
const GROUND_FIELDS = Object.freeze([
  'slope',
  'height',
  'moisture',
  'curvature',
  'temperature',
  'coldest',
  'warmest',
  'exposure',
  'shelter',
] as const);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

function species(list: unknown, what: string): void {
  if (list === undefined) return;
  if (!Array.isArray(list)) throw typeError(`Biome ${what} must be an array of species rules`, 'biomes');
  for (const s of list as SpeciesRule[]) {
    if (!s || typeof s.id !== 'string' || typeof s.mesh !== 'string')
      throw typeError('A species rule needs a string id and mesh', 'biomes');
    if (s.canopyKind !== undefined && !['broadleaf', 'conifer', 'palm'].includes(s.canopyKind))
      throw rangeError('A species canopyKind must be broadleaf, conifer or palm', 'biomes');
    if (!(s.density >= 0) || !(s.radius > 0) || (s.shade !== undefined && !(s.shade >= 0 && s.shade <= 1)))
      throw rangeError('A species rule needs density 0 or more, radius above 0 and shade 0..1', 'biomes');
    if (
      s.stands !== undefined &&
      !(s.stands?.scale >= 50 && s.stands.scale <= 2000 && s.stands.cover >= 0.1 && s.stands.cover <= 1)
    )
      throw rangeError('A species stands rule needs scale 50..2000 metres and cover 0.1..1', 'biomes');
    if (
      s.lod !== undefined &&
      !(
        Array.isArray(s.lod) &&
        s.lod.length === 3 &&
        s.lod[0] > 0 &&
        s.lod[1] > s.lod[0] &&
        s.lod[2] > s.lod[1] &&
        Number.isFinite(s.lod[2])
      )
    )
      throw rangeError('A species lod is three ascending distances in metres above 0: [near, mid, far]', 'biomes');
    if (s.fuel !== undefined && !(typeof s.fuel === 'string' && FUEL.test(s.fuel)))
      throw typeError('A species fuel is a fuel model name such as "FM8"', 'biomes');
  }
}

/**
 * Validates a biome definition and returns a deep-frozen copy (JSON round trip, so it can be saved and shared).
 * @throws TypeError for a wrong shape; RangeError for a value out of range.
 * @example
 * const heath = defineBiome({ id: 'heath', climate: { moistureIndex: [0.4, 0.8] }, ground: [{ material: 'heather' }] });
 */
export function defineBiome(definition: BiomeDefinition): BiomeDefinition {
  if (!definition || typeof definition !== 'object')
    throw typeError('defineBiome takes a biome definition object', 'biomes');
  const d = JSON.parse(JSON.stringify(definition)) as BiomeDefinition;
  if (typeof d.id !== 'string' || !ID.test(d.id))
    throw typeError('A biome id must be a string of a-z, 0-9 and -, such as "temperate"', 'biomes');
  if (!d.climate || typeof d.climate !== 'object') throw typeError('A biome needs a climate envelope object', 'biomes');
  const blend = d.climate.blend ?? 0.15;
  if (!(blend > 0 && blend <= 1)) throw rangeError('A biome envelope blend must be in 0..1 (above 0)', 'biomes');
  for (const [field, range] of Object.entries(d.climate)) {
    if (field === 'blend') continue;
    if (field === 'custom') {
      for (const [name, r] of Object.entries(range as Record<string, unknown>))
        if (!isRange(r))
          throw rangeError('A biome envelope range is [min, max] with min <= max (null leaves a side open)', 'biomes');
        else dimension(name, r, blend);
      continue;
    }
    if (!(field in FIELDS) || field === 'curvature')
      throw rangeError('Unknown envelope field; use a ClimateEnvelope field, a LAYERS name or mask/<name>', 'biomes');
    if (!isRange(range))
      throw rangeError('A biome envelope range is [min, max] with min <= max (null leaves a side open)', 'biomes');
  }
  if (!Array.isArray(d.ground) || d.ground.length < 1 || d.ground.length > 4)
    throw rangeError('A biome needs 1 to 4 ground layers', 'biomes');
  for (const g of d.ground) {
    if (!g || typeof g.material !== 'string') throw typeError('A ground layer needs a string material', 'biomes');
    for (const key of Object.keys(g))
      if (key !== 'material' && key !== 'weight' && !(GROUND_FIELDS as readonly string[]).includes(key))
        throw rangeError(
          `Unknown ground layer field "${key}"; use material, weight or a range on ${GROUND_FIELDS.join(', ')}`,
          'biomes',
        );
    for (const key of GROUND_FIELDS)
      if (g[key] !== undefined && !isRange(g[key]))
        throw rangeError('A biome envelope range is [min, max] with min <= max (null leaves a side open)', 'biomes');
    if (g.weight !== undefined && !(g.weight >= 0))
      throw rangeError('A ground layer weight must be 0 or more', 'biomes');
  }
  species(d.plants, 'plants');
  species(d.rocks, 'rocks');
  species(d.props, 'props');
  if (d.details !== undefined && !Array.isArray(d.details))
    throw typeError('Biome details must be an array of detail rules', 'biomes');
  for (const rule of d.details ?? []) {
    const g = rule?.grass as Record<string, unknown> | undefined;
    if (g === undefined) continue;
    // The ranges are GrassScatter's, checked when it draws; here only the kind of each field.
    if (typeof g !== 'object' || g === null || Array.isArray(g))
      throw typeError(`Biome detail ${rule.id} grass must be an object of GrassShape numbers`, 'biomes');
    for (const [k, v] of Object.entries(g))
      if (
        k === 'dryColor'
          ? !(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
          : !DETAIL_GRASS.includes(k) || !Number.isFinite(v)
      )
        throw typeError(`Biome detail ${rule.id} grass.${k} is not a GrassShape number (or dryColor, three)`, 'biomes');
  }
  if (d.openFuel !== undefined && !(typeof d.openFuel === 'string' && FUEL.test(d.openFuel)))
    throw typeError('A biome openFuel is a fuel model name such as "FM1"', 'biomes');
  if (d.priority !== undefined && !Number.isFinite(d.priority))
    throw rangeError('A biome priority must be a finite number', 'biomes');
  if (d.weight !== undefined && !(Number.isFinite(d.weight) && d.weight >= 0.1 && d.weight <= 10))
    throw rangeError('A biome weight is a number from 0.1 to 10 (1 leaves the classification as it is)', 'biomes');
  if (d.zones !== undefined && (!Array.isArray(d.zones) || !d.zones.every((z) => typeof z === 'string')))
    throw typeError('Biome zones must be an array of class or life-zone names', 'biomes');
  return deepFreeze(d);
}
