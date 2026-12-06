// A conifer's hero level (`@margoengine/procedural/conifer-hero`): within reach of a lens the near ring's needle-shoot
// cards become what they draw, twigs and needles in three dimensions (KB-LOOK-HEROTREE1). A card is one triangle with
// the shoot cut-out on it; seen from a metre or two it reads as a flat leaf (Last Train full draft 01). Each card near
// the focus is replaced by its own shoots: the twig axis and the laterals exactly where the cut-out draws them
// (`sprayShoots`), as thin tubes, each set with needles.
//
// - Needles keep the card's coverage: a card's needles have, between them, the area its cut-out covers at the ring's
//   shoot density, so the crown's gap and Beer-Lambert's extinction are the same through the hero and the near ring.
//   The count follows from the species' needle length and width (C. J. Earle, The Gymnosperm Database,
//   https://www.conifers.org: Picea abies 1 mm wide, Abies alba 2 to 3, Larix decidua about 1, Pinus cembra 1 to 1.5,
//   Pinus mugo 1.5 to 2, Pseudotsuga menziesii 1 to 1.5, Abies grandis 2 to 3, Pinus monticola about 1, Larix
//   occidentalis about 1).
// - Arrangement: spirally on the shoot at the golden angle (Fibonacci phyllotaxis of conifer shoots; R. V. Jean,
//   Phyllotaxis: A Systemic Study in Plant Morphogenesis, Cambridge University Press, 1994), leaving it 40 to 70 degrees
//   forward; all round the shoot for a spruce or larch (`upright` 1), pressed towards the spray's plane for a fir or
//   Douglas-fir, less so higher in the crown, where light shoots are rounder and shade shoots flatter (P. Stenberg,
//   H. Smolander, D. Sprugel and S. Smolander, "Shoot structure, canopy openness, and light interception in Norway
//   spruce", Plant, Cell and Environment 21(1), 1998). Pines bear needles in fascicles of 2 (mountain pine) or 5
//   (stone and white pine), larches in tufts of 20 to 40 on spur shoots (Earle); a larch out of leaf keeps only its
//   spur shoots, short knobs on the twigs.
// - A needle is two thin triangles crossed along it, so it shows from every side; its normal is its direction out from
//   the shoot, as a thin cylinder's mean.
// The species with scale leaves (western red cedar) keeps its flat sprays: there the card is what stands.
import { type GeometryData, geometryData } from '@margoengine/geometry/utils';
import { CONIFER_SPECIES, type ConiferForm } from './conifer-species.js';
import { FROND_BASE, SPRAY_HALF, sprayShoots, sprayThreshold } from './conifer-cutout.js';

/** What {@link coniferHero} reads of a conifer's levels (`coniferLevels`): its form, near canopy and shoot density. */
export interface ConiferHeroSource {
  readonly form: ConiferForm;
  readonly canopy: readonly [GeometryData, ...GeometryData[]];
  readonly sprays?: { readonly density: number };
}

/** Options of {@link coniferHero}. */
export interface ConiferHeroOptions {
  /**
   * Points in the tree's own frame (metres, the tree standing on y = 0 at the origin) a lens passes: a camera path,
   * taken into the tree's frame with {@link heroFocus}. Required, at least one.
   */
  readonly focus: readonly (readonly [number, number, number])[];
  /** Cards whose centre lies within this many metres of a focus point become twigs and needles. Default 2.5. */
  readonly radius?: number;
  /** Seed of the needles' lengths and angles. Default 1. */
  readonly seed?: number;
}

/** A conifer's hero level: draw `canopyIndices` with the near canopy, `twigs` in bark and `needles` in needle colour. */
export interface ConiferHero {
  /** The near canopy's indices without the cards replaced: draw the near canopy (its uvs and image) with these. */
  readonly canopyIndices: Uint32Array;
  /** The replaced cards' twig axes and laterals as tubes. */
  readonly twigs: GeometryData;
  /** The needles, in parts of at most 1,000,000 needles (5 vertices each) so each fits one core `Geometry`. */
  readonly needles: readonly GeometryData[];
  /** Cards replaced. */
  readonly cards: number;
  /** Needles built (spur shoots for a larch out of leaf). */
  readonly needleCount: number;
  /** Needles a centimetre of shoot, on the mean. */
  readonly perCentimetre: number;
}

// Needle width in metres and needles a fascicle, by species (Earle; see the header).
const NEEDLE: Readonly<Record<string, readonly [number, number]>> = {
  'western-white-pine': [0.001, 5],
  'western-larch': [0.001, 30],
  'douglas-fir': [0.0013, 1],
  'grand-fir': [0.0025, 1],
  'norway-spruce': [0.001, 1],
  'norway-spruce-high': [0.001, 1],
  'european-larch': [0.001, 30],
  'swiss-stone-pine': [0.0012, 5],
  'mountain-pine': [0.0017, 2],
  'silver-fir': [0.0025, 1],
};
const MOST = 1_000_000,
  GOLDEN = Math.PI * (3 - Math.sqrt(5));

// The share of a card's kite (t from FROND_BASE to 1, |y| under SPRAY_HALF (1 - t) / (1 - FROND_BASE)) its cut-out
// covers at a density, sampled on a 96 x 96 grid.
const covered = new Map<number, number>();
function coverage(density: number): number {
  const got = covered.get(density);
  if (got !== undefined) return got;
  let hit = 0,
    all = 0;
  for (let i = 0; i < 96; i++)
    for (let j = 0; j < 96; j++) {
      const t = FROND_BASE + ((1 - FROND_BASE) * (i + 0.5)) / 96,
        y = (2 * (j + 0.5)) / 96 - 1;
      if (Math.abs(y) > (1 - t) / (1 - FROND_BASE)) continue;
      all++;
      if (sprayThreshold(t, (y * SPRAY_HALF) / (2 * 0.34) + 0.5) <= density) hit++;
    }
  const share = all ? hit / all : 0;
  covered.set(density, share);
  return share;
}

/**
 * Points in the world (a camera path) taken into a tree instance's own frame, from its column-major 4 x 4 world
 * transform (`readScatter`'s `transforms`, 16 floats an instance, at `offset`): the `focus` of {@link coniferHero}.
 * @example
 * const focus = heroFocus(cameraPath, ring.transforms, 16 * instance);
 */
export function heroFocus(
  points: readonly (readonly [number, number, number])[],
  matrix: ArrayLike<number>,
  offset = 0,
): [number, number, number][] {
  const m = (r: number, c: number) => matrix[offset + c * 4 + r],
    a = m(0, 0),
    b = m(0, 1),
    c = m(0, 2),
    d = m(1, 0),
    e = m(1, 1),
    f = m(1, 2),
    g = m(2, 0),
    h = m(2, 1),
    k = m(2, 2),
    det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
  if (!(Math.abs(det) > 1e-12)) throw new RangeError('heroFocus: the transform has no inverse.');
  const inv = [
    (e * k - f * h) / det,
    (c * h - b * k) / det,
    (b * f - c * e) / det,
    (f * g - d * k) / det,
    (a * k - c * g) / det,
    (c * d - a * f) / det,
    (d * h - e * g) / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
  return points.map(([x, y, z]) => {
    const px = x - m(0, 3),
      py = y - m(1, 3),
      pz = z - m(2, 3);
    return [
      inv[0] * px + inv[1] * py + inv[2] * pz,
      inv[3] * px + inv[4] * py + inv[5] * pz,
      inv[6] * px + inv[7] * py + inv[8] * pz,
    ];
  });
}

/** Options of {@link heroStand}. */
export interface HeroStandOptions {
  /** The tree's crown radius at scale 1, metres (half its `form.crownWidth`). Required. */
  readonly reach: number;
  /** The tree's height at scale 1, metres (`form.height`). Required. */
  readonly height: number;
  /** As {@link ConiferHeroOptions.radius}: how near a lens a card must come to become twigs and needles. Default 2.5. */
  readonly radius?: number;
  /** The bare radius of the clearing each hero leaves in its scatter, metres. Default 0.25. */
  readonly clearing?: number;
  /**
   * At most this many heroes, the trees the lens passes nearest first (a hero is 1 to 8 million triangles and seconds
   * of CPU to build, so an unbounded set can stall a page's load). Default: no limit.
   */
  readonly max?: number;
}

/** One tree a lens passes, from {@link heroStand}. */
export interface HeroTree {
  /** Its column-major 4 x 4 world transform, as read. */
  readonly matrix: Float32Array;
  /** The path points that pass it, in its own frame: the `focus` of {@link coniferHero}. */
  readonly focus: [number, number, number][];
}

/**
 * The trees of a stand a lens passes close enough to need their hero level (KB-LOOK-HEROTREE1): every instance whose
 * crown (a cylinder `reach` times its scale round its axis, from its foot to `height` times its scale) comes within
 * `radius` of a point of a camera path. `transforms` are instance transforms as `readScatter` of
 * `@margoengine/scatter/read` gives them, 16 floats each, from one read or several put together (an instance read
 * twice, within a centimetre, counts once). Returns each such tree with the path points near it in its own frame, and
 * one clearing per tree for the stand's scatter (`ScatterOptions.clearings`), so the scatter draws every tree but these
 * and the heroes stand in their place.
 * @throws RangeError for transforms not a multiple of 16 floats or a reach or height that is not positive.
 * @example
 * const { heroes, clearings } = heroStand(ring.transforms, cameraPath, { reach: form.crownWidth / 2, height: form.height });
 */
export function heroStand(
  transforms: ArrayLike<number>,
  path: readonly (readonly [number, number, number])[],
  options: HeroStandOptions,
): { heroes: HeroTree[]; clearings: { center: [number, number]; radius: number; falloff: number }[] } {
  const { reach, height } = options ?? ({} as HeroStandOptions),
    radius = options?.radius ?? 2.5,
    bare = options?.clearing ?? 0.25;
  if (!(transforms && transforms.length % 16 === 0)) throw new RangeError('heroStand: transforms are 16 floats each.');
  for (const [name, v] of [
    ['reach', reach],
    ['height', height],
    ['radius', radius],
    ['clearing', bare],
  ] as const)
    if (!(typeof v === 'number' && v > 0 && Number.isFinite(v)))
      throw new RangeError(`heroStand: ${name} must be positive.`);
  const max = options?.max;
  if (max !== undefined && !(Number.isInteger(max) && max >= 0))
    throw new RangeError('heroStand: max must be a whole number, 0 or more.');
  const heroes: HeroTree[] = [],
    clearings: { center: [number, number]; radius: number; falloff: number }[] = [],
    picked: {
      nearest: number;
      hero: HeroTree;
      clearing: { center: [number, number]; radius: number; falloff: number };
    }[] = [],
    seen = new Set<string>(),
    // The path's points in a 16 m grid: an instance reads only the cells its reach covers.
    CELL = 16,
    grid = new Map<string, (readonly [number, number, number])[]>();
  for (const p of path) {
    const key = `${Math.floor(p[0] / CELL)},${Math.floor(p[2] / CELL)}`;
    let list = grid.get(key);
    if (!list) grid.set(key, (list = []));
    list.push(p);
  }
  for (let o = 0; o < transforms.length; o += 16) {
    const x = transforms[o + 12],
      y = transforms[o + 13],
      z = transforms[o + 14],
      scale = Math.hypot(transforms[o + 4], transforms[o + 5], transforms[o + 6]);
    const id = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const r = reach * scale + radius,
      near: (readonly [number, number, number])[] = [];
    for (let gx = Math.floor((x - r) / CELL); gx <= Math.floor((x + r) / CELL); gx++)
      for (let gz = Math.floor((z - r) / CELL); gz <= Math.floor((z + r) / CELL); gz++)
        for (const p of grid.get(`${gx},${gz}`) ?? [])
          if (Math.hypot(p[0] - x, p[2] - z) <= r && p[1] >= y - radius && p[1] <= y + height * scale + radius)
            near.push(p);
    if (!near.length) continue;
    const matrix = Float32Array.from({ length: 16 }, (_, k) => transforms[o + k]);
    let nearest = Infinity;
    for (const p of near) nearest = Math.min(nearest, Math.hypot(p[0] - x, p[2] - z));
    picked.push({
      nearest,
      hero: { matrix, focus: heroFocus(near, matrix) },
      clearing: { center: [x, z], radius: bare, falloff: 0 },
    });
  }
  if (max !== undefined && picked.length > max) {
    picked.sort((a, b) => a.nearest - b.nearest);
    picked.length = max;
  }
  for (const p of picked) {
    heroes.push(p.hero);
    clearings.push(p.clearing);
  }
  return { heroes, clearings };
}

/**
 * The hero level of a conifer built by `coniferLevels`: every near-ring card within `radius` of a focus point becomes
 * its twigs and needles (see the module header). Draw it in place of the near ring for the few trees a lens passes.
 * @throws RangeError for no focus, a radius that is not positive or levels without a near canopy.
 * @example
 * const levels = coniferLevels('norway-spruce', { age: 'mature' });
 * const hero = coniferHero(levels, { focus: [[2, 6, 0]], radius: 2 });
 * hero.needles.length; // parts of needles to draw in the needle colour
 */
export function coniferHero(levels: ConiferHeroSource, options: ConiferHeroOptions): ConiferHero {
  const focus = options?.focus,
    radius = options?.radius ?? 2.5,
    near = levels?.canopy?.[0];
  if (!Array.isArray(focus) || focus.length === 0) throw new RangeError('coniferHero: give at least one focus point.');
  if (!(typeof radius === 'number' && radius > 0 && Number.isFinite(radius)))
    throw new RangeError('coniferHero: radius must be a positive number of metres.');
  if (!near?.positions || !near.uvs || !near.indices) throw new RangeError('coniferHero: levels need a near canopy.');
  const species = levels.form.species,
    s = CONIFER_SPECIES[species],
    [width, fascicle] = NEEDLE[species] ?? [0, 0],
    bare = !!s.deciduous && levels.form.season === 'winter',
    [lo, hi] = s.needleLength ?? [0, 0],
    density = levels.sprays?.density ?? 1,
    upright = s.upright ?? 0.45,
    H = levels.form.height,
    P = near.positions,
    U = near.uvs,
    I = near.indices,
    r2 = radius * radius,
    keep: number[] = [],
    shoots = sprayShoots(density),
    cover = coverage(density),
    tw = { p: [] as number[], n: [] as number[], i: [] as number[] },
    parts: GeometryData[] = [];
  let np: Float32Array | undefined,
    nn: Float32Array | undefined,
    count = 0,
    total = 0,
    cards = 0,
    shootLength = 0,
    seed = ((options.seed ?? 1) * 2654435761) >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const flush = () => {
    if (!np || !nn || count === 0) return;
    const v = count * 5,
      idx = new Uint32Array(count * 6);
    for (let q = 0; q < count; q++) idx.set([q * 5, q * 5 + 1, q * 5 + 4, q * 5 + 2, q * 5 + 3, q * 5 + 4], q * 6);
    parts.push(geometryData(np.subarray(0, v * 3), nn.subarray(0, v * 3), new Float32Array(v * 2), idx));
    count = 0;
  };
  const needle = (b: number[], dir: number[], out: number[], length: number, w: number) => {
    if (!np || count === MOST) {
      flush();
      np = new Float32Array(MOST * 15);
      nn = new Float32Array(MOST * 15);
    }
    // Two blades crossed along the needle: across it in the plane of its direction and the way out, and across that.
    let s1 = [dir[1] * out[2] - dir[2] * out[1], dir[2] * out[0] - dir[0] * out[2], dir[0] * out[1] - dir[1] * out[0]];
    const l1 = Math.hypot(s1[0], s1[1], s1[2]) || 1;
    s1 = s1.map((c) => c / l1);
    const s2 = [dir[1] * s1[2] - dir[2] * s1[1], dir[2] * s1[0] - dir[0] * s1[2], dir[0] * s1[1] - dir[1] * s1[0]],
      o = count * 15,
      put = (k: number, x: number, y: number, z: number) => {
        np!.set([x, y, z], o + k * 3);
        nn!.set(out, o + k * 3);
      };
    put(0, b[0] + s1[0] * w * 0.5, b[1] + s1[1] * w * 0.5, b[2] + s1[2] * w * 0.5);
    put(1, b[0] - s1[0] * w * 0.5, b[1] - s1[1] * w * 0.5, b[2] - s1[2] * w * 0.5);
    put(2, b[0] + s2[0] * w * 0.5, b[1] + s2[1] * w * 0.5, b[2] + s2[2] * w * 0.5);
    put(3, b[0] - s2[0] * w * 0.5, b[1] - s2[1] * w * 0.5, b[2] - s2[2] * w * 0.5);
    put(4, b[0] + dir[0] * length, b[1] + dir[1] * length, b[2] + dir[2] * length);
    count++;
    total++;
  };
  const tube = (a: number[], b: number[], r: number) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      dl = Math.hypot(d[0], d[1], d[2]) || 1;
    let e = Math.abs(d[1]) < 0.9 * dl ? [-d[2], 0, d[0]] : [1, 0, 0];
    const el = Math.hypot(e[0], e[1], e[2]) || 1;
    e = e.map((c) => c / el);
    const f = [(d[1] * e[2] - d[2] * e[1]) / dl, (d[2] * e[0] - d[0] * e[2]) / dl, (d[0] * e[1] - d[1] * e[0]) / dl],
      first = tw.p.length / 3;
    for (const [end, rr] of [
      [a, r],
      [b, r * 0.6],
    ] as const)
      for (let j = 0; j < 3; j++) {
        const t = (j / 3) * Math.PI * 2,
          n = [0, 1, 2].map((c) => Math.cos(t) * e[c] + Math.sin(t) * f[c]);
        tw.p.push(end[0] + n[0] * rr, end[1] + n[1] * rr, end[2] + n[2] * rr);
        tw.n.push(...n);
      }
    for (let j = 0; j < 3; j++) {
      const j1 = (j + 1) % 3;
      tw.i.push(first + j, first + 3 + j, first + j1, first + j1, first + 3 + j, first + 3 + j1);
    }
  };
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]],
      tip = v.findIndex((k) => Math.abs(U[k * 2] - 1) < 1e-6 && Math.abs(U[k * 2 + 1] - 0.5) < 1e-6),
      base = v.filter((_, j) => j !== tip);
    const card =
      fascicle > 0 &&
      tip >= 0 &&
      base.every((k) => Math.abs(U[k * 2] - FROND_BASE) < 1e-6) &&
      U[base[0] * 2 + 1] !== U[base[1] * 2 + 1];
    if (!card) {
      keep.push(v[0], v[1], v[2]);
      continue;
    }
    const at = (k: number) => [P[k * 3], P[k * 3 + 1], P[k * 3 + 2]],
      T = at(v[tip]),
      [b1, b2] = U[base[0] * 2 + 1] > U[base[1] * 2 + 1] ? [at(base[0]), at(base[1])] : [at(base[1]), at(base[0])],
      M = [0, 1, 2].map((c) => (b1[c] + b2[c]) / 2),
      C = [0, 1, 2].map((c) => (b1[c] + b2[c] + T[c]) / 3);
    if (!focus.some((f) => (f[0] - C[0]) ** 2 + (f[1] - C[1]) ** 2 + (f[2] - C[2]) ** 2 <= r2)) {
      keep.push(v[0], v[1], v[2]);
      continue;
    }
    cards++;
    // The card is the affine image of the cut-out's kite: (FROND_BASE, +SPRAY_HALF) to b1, (FROND_BASE, -) to b2 and
    // (1, 0) to the tip, in branch lengths of the cut-out.
    const ax = [0, 1, 2].map((c) => T[c] - M[c]),
      wing = [0, 1, 2].map((c) => b1[c] - M[c]),
      L = Math.hypot(ax[0], ax[1], ax[2]) / (1 - FROND_BASE),
      map = (tt: number, y: number) =>
        [0, 1, 2].map((c) => M[c] + (ax[c] * (tt - FROND_BASE)) / (1 - FROND_BASE) + (wing[c] * y) / SPRAY_HALF),
      normal = (() => {
        const n = [
            ax[1] * wing[2] - ax[2] * wing[1],
            ax[2] * wing[0] - ax[0] * wing[2],
            ax[0] * wing[1] - ax[1] * wing[0],
          ],
          l = Math.hypot(n[0], n[1], n[2]) || 1;
        return n.map((c) => c / l);
      })(),
      // Rounder shoots higher in the crown (light), flatter low (shade).
      round = Math.min(1, upright + (1 - upright) * 0.6 * Math.min(1, Math.max(0, C[1] / H))),
      kite = (1 - FROND_BASE) * SPRAY_HALF * L * L,
      mean = (lo + hi) / 2;
    // The card's shoots, clipped to the kite.
    const segs: [number[], number[]][] = [];
    let length = 0;
    for (const [t0, y0, t1, y1] of shoots) {
      let a0 = t0,
        c0 = y0;
      if (t1 <= FROND_BASE) continue;
      if (a0 < FROND_BASE) {
        const q = (FROND_BASE - t0) / (t1 - t0);
        a0 = FROND_BASE;
        c0 = y0 + (y1 - y0) * q;
      }
      const p0 = map(a0, c0),
        p1 = map(Math.min(t1, 0.97), t1 > 0.97 ? c0 + ((y1 - c0) * (0.97 - a0)) / (t1 - a0) : y1);
      const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      if (l < 1e-4) continue;
      segs.push([p0, p1]);
      length += l;
    }
    shootLength += length;
    for (const [n, [p0, p1]] of segs.entries()) tube(p0, p1, n === 0 ? 0.0012 + 0.003 * L : 0.0008 + 0.0015 * L);
    // Needles enough to cover what the card's cut-out covered; a bare larch keeps one spur shoot a tuft.
    const per = bare ? 1 : fascicle,
      wanted = (cover * kite) / (mean * width),
      bundles = Math.max(1, Math.round(wanted / per)),
      step = length / bundles;
    let walked = rand() * step,
      i = 0;
    for (const [p0, p1] of segs) {
      const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]],
        dl = Math.hypot(d[0], d[1], d[2]),
        dn = d.map((c) => c / dl),
        across = [
          dn[1] * normal[2] - dn[2] * normal[1],
          dn[2] * normal[0] - dn[0] * normal[2],
          dn[0] * normal[1] - dn[1] * normal[0],
        ];
      for (; walked < dl; walked += step, i++) {
        const b = [0, 1, 2].map((c) => p0[c] + dn[c] * walked),
          roll = i * GOLDEN + rand() * 0.3;
        for (let q = 0; q < per; q++) {
          // Round a fascicle or tuft: its needles fan about the bundle's own roll.
          const spin = roll + (q * 2 * Math.PI) / per,
            rc = Math.cos(spin),
            rs = Math.sin(spin) * round,
            outv = [0, 1, 2].map((c) => rc * across[c] + rs * normal[c]),
            ol = Math.hypot(outv[0], outv[1], outv[2]) || 1,
            out = outv.map((c) => c / ol),
            forward = ((per > 5 ? 20 + 50 * rand() : per > 1 ? 15 + 15 * rand() : 40 + 30 * rand()) * Math.PI) / 180,
            dir = [0, 1, 2].map((c) => Math.cos(forward) * dn[c] + Math.sin(forward) * out[c]);
          if (bare) needle(b, dir, out, 0.004, 0.0025);
          else needle(b, dir, out, lo + (hi - lo) * rand(), width);
        }
      }
      walked -= dl;
    }
  }
  flush();
  return {
    canopyIndices: Uint32Array.from(keep),
    twigs: geometryData(tw.p, tw.n, new Array<number>((tw.p.length / 3) * 2).fill(0), tw.i),
    needles: parts,
    cards,
    needleCount: total,
    perCentimetre: shootLength > 0 ? total / (shootLength * 100) : 0,
  };
}
