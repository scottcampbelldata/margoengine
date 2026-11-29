// Foliage shading normals (`@margoengine/procedural/foliage-normals`): turns the normals of any leaf mesh toward the
// shape of its crown, its branches and its leaf cards, and darkens the inside of the crown. Written from:
// - S. Peterson and L. Lee, "Simplified tree lighting using aggregate normals", SIGGRAPH 2006 Sketches,
//   https://doi.org/10.1145/1179849.1179908: a canopy-shape normal combined with each leaf's own before shading.
// - T. Luft, M. Balzer and O. Deussen, "Expressive illumination of foliage based on implicit surfaces", Eurographics
//   Workshop on Natural Phenomena 2007, https://doi.org/10.2312/NPH/NPH07/071-078: a density field of the leaves, the
//   normals of the surface it wraps them in, its density as the darkening inside the crown (equation 4), and a bounding
//   ellipsoid as the simpler shape.
// Margo's own: the wrapping normal is the field's gradient at the vertex itself, so no surface is extracted.
import type { GeometryData } from '@margoengine/geometry/utils';
import { rangeError, typeError } from '../../shared/errors.js';

/** A point or direction, in the mesh's units. */
export type FoliagePoint = readonly [number, number, number];

/** The crown's overall shape, whose outward normal each leaf turns toward. */
export interface FoliageCrown {
  /** Share of the crown's normal in each normal, 0..1. */
  readonly amount: number;
  /**
   * `'cone'` (a conifer), `'ellipsoid'`, `'point'` (away from one point on the stem, as a round broadleaf crown) or
   * `'surface'` (the surface wrapping the leaves themselves, which follows lobes and big branches; for imported or
   * irregular trees). Default `'surface'`.
   */
  readonly shape?: 'cone' | 'ellipsoid' | 'point' | 'surface';
  /** Bottom of the crown. Default the lowest vertex. */
  readonly base?: number;
  /** Top of the crown, above base. Default the highest vertex. */
  readonly top?: number;
  /** Widest reach from the stem, for `'cone'` and `'ellipsoid'`. Default the farthest vertex. */
  readonly radius?: number;
  /** Height of `'point'` between base (0) and top (1). Default 0.35. */
  readonly anchor?: number;
  /** How far a leaf adds to the density around it, for `'surface'`. Default a third of the radius. */
  readonly reach?: number;
}

/** Normals turned away from each branch's own anchor, so a branch shades as a clump. */
export interface FoliageBranches {
  /** Share of the branch normal, 0..1. */
  readonly amount: number;
  /** One branch number per vertex, from 0. Default one branch per leaf card. */
  readonly groups?: ArrayLike<number>;
  /** xyz of each branch's anchor, in branch order. Default the point on the stem level with the branch's middle. */
  readonly anchors?: ArrayLike<number>;
}

/** How much light the inside of the crown loses, written to the vertex colours. */
export interface FoliageInterior {
  /** The colour factor deepest inside, 0..1. */
  readonly minimum: number;
  /** The share of the densest leaves' density at which `minimum` is reached, above 0 to 1. Default 1. */
  readonly full?: number;
  /** Above 1 darkens sooner on the way in, below 1 later; above 0. Default 1. */
  readonly exponent?: number;
  /** How far a leaf adds to the density around it. Default a third of the crown radius. */
  readonly reach?: number;
}

/** What {@link shapeFoliageNormals} does, in this order. Everything left out is off. */
export interface FoliageNormalOptions {
  /** The stem stands on the vertical line through this x and z. Default [0, 0]. */
  readonly stem?: readonly [number, number];
  /** Share of the average of the faces that meet at a vertex position, 0..1. */
  readonly smooth?: number;
  readonly crown?: FoliageCrown;
  readonly branches?: FoliageBranches;
  /** Turns normals away from the middle of their own leaf card, so a flat card shades rounded; 0..1. */
  readonly puff?: number;
  /** Turns the normals of a leaf card toward their average, for one even glint per card; 0..1. */
  readonly unify?: number;
  /** Pushes every normal up, away from the stem, or round it; each -1..1. */
  readonly lean?: { readonly up?: number; readonly out?: number; readonly around?: number };
  /** Keeps every normal's elevation between these angles in degrees, each -90..90. */
  readonly elevation?: readonly [number, number];
  /** Turns every normal toward straight up, for grass and low cover; 0..1. */
  readonly up?: number;
  readonly interior?: FoliageInterior;
}

const share = (value: unknown, name: string, low = 0): number => {
  if (typeof value !== 'number' || !(value >= low && value <= 1))
    throw rangeError(`Foliage ${name} must be ${low}..1`, 'procedural');
  return value;
};

/** Writes the normalised `(x, y, z)` mixed into normal `i` by `t`; a vanishing target leaves the normal. */
function turn(normals: Float32Array, i: number, x: number, y: number, z: number, t: number): void {
  const length = Math.hypot(x, y, z);
  if (!(length > 1e-9) || t === 0) return;
  const tx = x / length,
    ty = y / length,
    tz = z / length,
    nx = normals[i] + (tx - normals[i]) * t,
    ny = normals[i + 1] + (ty - normals[i + 1]) * t,
    nz = normals[i + 2] + (tz - normals[i + 2]) * t,
    mixed = Math.hypot(nx, ny, nz);
  // Exactly opposed normals halfway between have no direction: the target takes over.
  normals[i] = mixed > 1e-6 ? nx / mixed : tx;
  normals[i + 1] = mixed > 1e-6 ? ny / mixed : ty;
  normals[i + 2] = mixed > 1e-6 ? nz / mixed : tz;
}

/** A number per vertex naming the first vertex at its position. */
function welded(positions: Float32Array): Uint32Array {
  const first = new Map<string, number>(),
    out = new Uint32Array(positions.length / 3);
  for (let v = 0; v < out.length; v++) {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`,
      seen = first.get(key);
    if (seen === undefined) first.set(key, v);
    out[v] = seen ?? v;
  }
  return out;
}

/** Leaf cards: the connected pieces of the mesh (shared vertices or positions), numbered from 0. */
function cards(weld: Uint32Array, indices: Uint32Array): Uint32Array {
  const parent = Uint32Array.from(weld);
  const root = (v: number): number => {
    while (parent[v] !== v) v = parent[v] = parent[parent[v]];
    return v;
  };
  for (let i = 0; i < indices.length; i += 3)
    for (const k of [1, 2]) {
      const a = root(indices[i]),
        b = root(indices[i + k]);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
  const names = new Map<number, number>();
  return Uint32Array.from(weld, (_, v) => {
    const r = root(v);
    if (!names.has(r)) names.set(r, names.size);
    return names.get(r)!;
  });
}

/** The mean position (or other xyz) of each group's vertices. */
function means(values: Float32Array, groups: ArrayLike<number>, count: number): Float64Array {
  const sum = new Float64Array(count * 3),
    size = new Uint32Array(count);
  for (let v = 0; v < groups.length; v++) {
    size[groups[v]]++;
    for (let k = 0; k < 3; k++) sum[groups[v] * 3 + k] += values[v * 3 + k];
  }
  for (let i = 0; i < sum.length; i++) sum[i] /= size[(i / 3) | 0] || 1;
  return sum;
}

/** At most this many leaf cards stand for the crown's density: a random part gives nearly the surface of all of them. */
const GENERATORS = 4000;

/**
 * Luft's density field of the leaf cards, D(q) = (1 - |q - p|^2 / r^2)^2 within r of a card's middle p, as the density
 * at each vertex and the direction in which it falls fastest.
 */
function density(positions: Float32Array, centres: Float64Array, reach: number) {
  const count = centres.length / 3,
    step = Math.max(1, Math.ceil(count / GENERATORS)),
    grid = new Map<string, number[]>(),
    cell = (v: number) => Math.floor(v / reach);
  for (let c = 0; c < count; c += step) {
    const key = `${cell(centres[c * 3])},${cell(centres[c * 3 + 1])},${cell(centres[c * 3 + 2])}`,
      list = grid.get(key);
    if (list) list.push(c);
    else grid.set(key, [c]);
  }
  const value = new Float64Array(positions.length / 3),
    outward = new Float64Array(positions.length);
  for (let v = 0; v < value.length; v++) {
    const x = positions[v * 3],
      y = positions[v * 3 + 1],
      z = positions[v * 3 + 2];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const c of grid.get(`${cell(x) + i},${cell(y) + j},${cell(z) + k}`) ?? []) {
            const dx = x - centres[c * 3],
              dy = y - centres[c * 3 + 1],
              dz = z - centres[c * 3 + 2],
              left = 1 - (dx * dx + dy * dy + dz * dz) / (reach * reach);
            if (left <= 0) continue;
            value[v] += left * left;
            // -grad D = 4 left (q - p) / r^2; the constant does not change its direction.
            outward[v * 3] += left * dx;
            outward[v * 3 + 1] += left * dy;
            outward[v * 3 + 2] += left * dz;
          }
  }
  return { value, outward };
}

/**
 * Reshapes the shading normals of a foliage mesh and, with `interior`, darkens the inside of its crown in the vertex
 * colours. Positions, UVs and triangles stay; the result is a new mesh and the input is unchanged. The steps run in the
 * order of {@link FoliageNormalOptions}: `smooth`, `crown`, `branches`, `puff`, `unify`, `lean`, `elevation`, `up`,
 * then `interior`. With no step set the normals come back as they were.
 *
 * @example
 * ```ts
 * import { generateFirSprayLevels } from '@margoengine/procedural/fir-sprays';
 * import { shapeFoliageNormals } from '@margoengine/procedural/foliage-normals';
 * const [near] = generateFirSprayLevels({ height: 9, crownBase: 2.1, radius: 1.72 });
 * const lit = shapeFoliageNormals(near, { crown: { amount: 0.6, shape: 'cone' }, branches: { amount: 0.2 } });
 * console.log(lit.normals.length === near.normals.length);
 * ```
 */
export function shapeFoliageNormals(geometry: GeometryData, options: FoliageNormalOptions): GeometryData {
  if (!geometry?.positions || !geometry.normals || !geometry.indices || !options || typeof options !== 'object')
    throw typeError('Foliage normals need a geometry with positions, normals and indices, and options', 'procedural');
  const { positions, indices } = geometry,
    count = positions.length / 3,
    normals = Float32Array.from(geometry.normals),
    [sx, sz] = options.stem ?? [0, 0];
  if (!Number.isFinite(sx) || !Number.isFinite(sz)) throw rangeError('Foliage stem must be two numbers', 'procedural');
  const { crown, branches, lean, elevation, interior } = options,
    smooth = share(options.smooth ?? 0, 'smooth'),
    puff = share(options.puff ?? 0, 'puff'),
    unify = share(options.unify ?? 0, 'unify'),
    up = share(options.up ?? 0, 'up'),
    leanUp = share(lean?.up ?? 0, 'lean.up', -1),
    leanOut = share(lean?.out ?? 0, 'lean.out', -1),
    leanAround = share(lean?.around ?? 0, 'lean.around', -1);
  if (
    elevation &&
    !(elevation[0] >= -90 && elevation[1] <= 90 && elevation[0] <= elevation[1] && elevation.length === 2)
  )
    throw rangeError('Foliage elevation is an ordered [low, high] pair within -90..90 degrees', 'procedural');
  let low = Infinity,
    high = -Infinity,
    wide = 0;
  for (let i = 0; i < positions.length; i += 3) {
    low = Math.min(low, positions[i + 1]);
    high = Math.max(high, positions[i + 1]);
    wide = Math.max(wide, Math.hypot(positions[i] - sx, positions[i + 2] - sz));
  }
  let weld: Uint32Array | undefined, card: Uint32Array | undefined, centres: Float64Array | undefined;
  const positionsWelded = () => (weld ??= welded(positions)),
    cardOf = () => (card ??= cards(positionsWelded(), indices)),
    cardCount = () => cardOf().reduce((most, c) => Math.max(most, c + 1), 0),
    cardCentres = () => (centres ??= means(positions, cardOf(), cardCount()));
  const field = (reach: number) => {
    if (!(reach > 0) || !Number.isFinite(reach)) throw rangeError('Foliage reach must be above 0', 'procedural');
    return density(positions, cardCentres(), reach);
  };

  if (smooth > 0) {
    const at = positionsWelded(),
      sum = new Float64Array(positions.length);
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3],
        u = [0, 1, 2].map((k) => positions[b + k] - positions[a + k]),
        w = [0, 1, 2].map((k) => positions[c + k] - positions[a + k]),
        face = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      // Each face counts on the side the vertex's normal is on, so a card wound both ways does not cancel itself.
      for (const corner of [a, b, c]) {
        const side = face[0] * normals[corner] + face[1] * normals[corner + 1] + face[2] * normals[corner + 2];
        for (let k = 0; k < 3; k++) sum[at[corner / 3] * 3 + k] += side < 0 ? -face[k] : face[k];
      }
    }
    for (let v = 0; v < count; v++) {
      const s = at[v] * 3;
      turn(normals, v * 3, sum[s], sum[s + 1], sum[s + 2], smooth);
    }
  }

  const crownRadius = crown?.radius ?? wide;
  if (crown) {
    const amount = share(crown.amount, 'crown.amount'),
      shape = crown.shape ?? 'surface',
      base = crown.base ?? low,
      top = crown.top ?? high,
      anchor = share(crown.anchor ?? 0.35, 'crown.anchor');
    if (!['cone', 'ellipsoid', 'point', 'surface'].includes(shape))
      throw rangeError("Foliage crown.shape is 'cone', 'ellipsoid', 'point' or 'surface'", 'procedural');
    if (count && !(Number.isFinite(base) && Number.isFinite(top) && top > base && crownRadius > 0))
      throw rangeError('A foliage crown needs top above base and a radius above 0', 'procedural');
    const wrap = shape === 'surface' && amount > 0 ? field(crown.reach ?? crownRadius / 3) : undefined,
      half = (top - base) / 2;
    for (let v = 0, i = 0; v < count; v++, i += 3) {
      const x = positions[i] - sx,
        y = positions[i + 1],
        z = positions[i + 2] - sz;
      if (wrap) turn(normals, i, wrap.outward[i], wrap.outward[i + 1], wrap.outward[i + 2], amount);
      else if (shape === 'point') turn(normals, i, x, y - base - anchor * (top - base), z, amount);
      else if (shape === 'ellipsoid')
        turn(normals, i, x / crownRadius ** 2, (y - base - half) / half ** 2, z / crownRadius ** 2, amount);
      else {
        // A cone's surface normal leans out by its height and up by its radius, on the vertex's side of the stem.
        const reach = Math.hypot(x, z),
          h = top - base;
        // A vertex on the stem takes the side its own normal leans to.
        const px = reach > 1e-6 ? x / reach : normals[i],
          pz = reach > 1e-6 ? z / reach : normals[i + 2],
          flat = Math.hypot(px, pz) || 1;
        turn(normals, i, (px / flat) * h, crownRadius, (pz / flat) * h, amount);
      }
    }
  }

  if (branches) {
    const amount = share(branches.amount, 'branches.amount'),
      groups = branches.groups ?? cardOf();
    let most = 0;
    if (groups.length !== count) throw rangeError('Foliage branches.groups needs one number per vertex', 'procedural');
    for (let v = 0; v < count; v++) {
      if (!Number.isInteger(groups[v]) || groups[v] < 0 || groups[v] >= count)
        throw rangeError('Foliage branch numbers are whole, from 0 and below the vertex count', 'procedural');
      most = Math.max(most, groups[v] + 1);
    }
    const anchors = branches.anchors;
    if (anchors && (anchors.length < most * 3 || !Array.prototype.every.call(anchors, Number.isFinite)))
      throw rangeError('Foliage branches.anchors needs xyz for every branch', 'procedural');
    const middle = anchors ? undefined : means(positions, groups, most);
    for (let v = 0, i = 0; v < count; v++, i += 3) {
      const a = groups[v] * 3;
      turn(
        normals,
        i,
        positions[i] - (anchors ? anchors[a] : sx),
        positions[i + 1] - (anchors ? anchors[a + 1] : middle![a + 1]),
        positions[i + 2] - (anchors ? anchors[a + 2] : sz),
        amount,
      );
    }
  }

  if (puff > 0) {
    const of = cardOf(),
      middle = cardCentres();
    for (let v = 0, i = 0; v < count; v++, i += 3) {
      const a = of[v] * 3;
      turn(
        normals,
        i,
        positions[i] - middle[a],
        positions[i + 1] - middle[a + 1],
        positions[i + 2] - middle[a + 2],
        puff,
      );
    }
  }
  if (unify > 0) {
    const of = cardOf(),
      mean = means(normals, of, cardCount());
    for (let v = 0; v < count; v++)
      turn(normals, v * 3, mean[of[v] * 3], mean[of[v] * 3 + 1], mean[of[v] * 3 + 2], unify);
  }

  if (leanUp || leanOut || leanAround || elevation || up > 0) {
    const floor = elevation ? Math.sin((elevation[0] * Math.PI) / 180) : -1,
      ceiling = elevation ? Math.sin((elevation[1] * Math.PI) / 180) : 1;
    for (let i = 0; i < normals.length; i += 3) {
      const x = positions[i] - sx,
        z = positions[i + 2] - sz,
        reach = Math.hypot(x, z) || 1,
        ox = x / reach,
        oz = z / reach;
      if (leanUp || leanOut || leanAround)
        turn(
          normals,
          i,
          normals[i] + leanOut * ox + leanAround * oz,
          normals[i + 1] + leanUp,
          normals[i + 2] + leanOut * oz - leanAround * ox,
          1,
        );
      const y = Math.min(ceiling, Math.max(floor, normals[i + 1]));
      if (y !== normals[i + 1]) {
        // The compass side stays; a normal with none (straight up or down) leans away from the stem.
        const flat = Math.hypot(normals[i], normals[i + 2]),
          side = Math.sqrt(1 - y * y);
        normals[i] = (flat > 1e-6 ? normals[i] / flat : ox) * side;
        normals[i + 2] = (flat > 1e-6 ? normals[i + 2] / flat : oz) * side;
        normals[i + 1] = y;
      }
      turn(normals, i, 0, 1, 0, up);
    }
  }

  const out: GeometryData = { ...geometry, normals };
  if (interior) {
    const minimum = share(interior.minimum, 'interior.minimum'),
      full = share(interior.full ?? 1, 'interior.full'),
      exponent = interior.exponent ?? 1;
    if (!(full > 0) || !(exponent > 0) || !Number.isFinite(exponent))
      throw rangeError('Foliage interior needs full and exponent above 0', 'procedural');
    const inside = field(interior.reach ?? (crownRadius || 1) / 3),
      densest = inside.value.reduce((most, d) => Math.max(most, d), 0) * full,
      colors = geometry.colors ? Float32Array.from(geometry.colors) : new Float32Array(count * 4).fill(1);
    for (let v = 0; v < count; v++) {
      // Luft's equation 4: 1 outside the leaves, `minimum` from the full density inward.
      const d = densest > 0 ? Math.min(1, inside.value[v] / densest) : 0,
        k = minimum + (1 - minimum) * (1 - d) ** exponent;
      for (let c = 0; c < 3; c++) colors[v * 4 + c] *= k;
    }
    out.colors = colors;
  }
  return out;
}
