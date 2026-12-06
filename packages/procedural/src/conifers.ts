// Conifer meshes (`@margoengine/procedural/conifers`): the northern Rockies' western white pine, western larch, western
// red cedar, Douglas-fir and grand fir, and the Central Alps' Norway spruce (and its narrow high-elevation form),
// European larch (by season), Swiss stone pine, mountain pine (krummholz) and silver fir, at any age, standing live, as
// snags or fire-killed and burnt, each at three detail levels plus an imposter (crossed cards with a baked cut-out
// image) for the far ring. Sizes and crowns come from `@margoengine/procedural/conifer-species` (Wykoff 1982
// height-diameter, Crookston 2003 or Buchacher and Ledermann 2020 crown width, crown ratio by shade tolerance); the
// sources are listed there and in docs/clean-room.md.
//
// How the tree is built (our own construction, from the growth descriptions only):
// - Stem: a tapered column, radius (dbh / 2) ((H - z) / (H - 1.37))^0.75 above breast height (between the paraboloid
//   and the cone of stem form; Kozak 1988, "A variable-exponent taper equation", Canadian Journal of Forest Research
//   18(11)), with the species' butt flare below breast height, and its bark as ridges round the stem whose depth is the
//   bark's thickness from the Wykoff bark ratio (thick plated larch and furrowed Douglas-fir, thin checked white pine).
// - Crown: one growth unit a year from the leader, a whorl of branches at the top of each (Hallé, Oldeman and Tomlinson
//   1978); whorl heights are the species' height growth curve, so lower whorls sit wide apart (fast youth) and the top
//   whorls of an old tree close together. Whorls below the crown base (crown ratio) have shed their branches. Branch
//   length follows the crown profile, conic when young and blunter with age (oldTop), the widest crown the Crookston
//   width. Cedar branches spiral, one or two a year, and sweep down and up (a J); its leader nods.
// - Foliage: each branch carries a cupped spray (a band of needles along it, widest past its middle) and a narrower
//   upright band across it so a branch has volume from the side; both faces are built so a branch seen from below shows.
//   Normals blend the spray's own with the crown's radial direction (a crown-volume normal).
// - Needles drawn: a spray's triangles are its outline; `coniferLevels` maps them onto a needle-shoot cut-out beside
//   the imposter in its image (conifer-cutout.ts), so a branch close to the camera shows shoots and the sky between
//   them, not a solid blade.
// - Imposter: three vertical cards at 60 degrees, each the near mesh's silhouette baked orthographically into an RGBA
//   image (needles and bark albedo, a depth-based occlusion term, alpha the coverage), the billboard-cloud level of
//   aggregate geometry (Décoret, Durand, Sillion and Dorsey 2003, "Billboard clouds for extreme model simplification",
//   ACM TOG 22(3); Lacewell, Edwards, Shirley and Thompson 2006, "Stochastic billboard clouds").
import { computeVertexNormals, geometryData, type GeometryData } from '@margoengine/geometry/utils';
import {
  CONIFER_SPECIES,
  coniferBranchesPerUnit,
  coniferForm,
  coniferHeightAt,
  coniferSeasonLeaf,
  type ConiferForm,
  type ConiferFormOptions,
  type ConiferSpecies,
} from './conifer-species.js';
import {
  FROND_BASE,
  SPRAY_HALF,
  SPRAY_TILE,
  sprayAcross,
  sprayDensityCap,
  sprayNeedleReach,
  sprayOutline,
  sprayImage,
  sprayProfile,
  sprayShootGap,
  sprayShootScale,
} from './conifer-cutout.js';
import { crownGap, GAP_BANDS, type CrownGap, type GapCone } from './conifer-gap.js';
import { COLUMN_PASSES, columnKeys, type ColumnSaturation } from './conifer-column.js';

// The column round the stem the near fronds are solved in, its half width over the crown cone's base radius
// (KB-LOOK-TV-SPECKLE, KB-PROCEDURAL-ALPSCROWN1).
const COLUMN = 0.1;
import { coniferNeedleArea } from './conifer-foliage.js';

export * from './conifer-species.js';
export { coniferFoliageWeight, coniferNeedleArea, coniferNeedleSurface } from './conifer-foliage.js';
export * from './stand-openness.js';

/** What stands: a live tree, a snag (dead, bark sloughing, top broken, branch stubs) or a fire-killed burnt tree. */
export type ConiferCondition = 'live' | 'snag' | 'burnt';

/** Options of {@link generateConiferMesh}. */
export interface ConiferMeshOptions extends ConiferFormOptions {
  /** 2 near (limbs, sprays and cross bands), 1 middle (sprays only, fewer whorls), 0 far (crown tiers). Default 2. */
  readonly detail?: 0 | 1 | 2;
  /** Live, snag or burnt. Default 'live'. */
  readonly condition?: ConiferCondition;
  /** Unsigned 32-bit seed for branch phase, jitter and the snag's break. Default 1. */
  readonly seed?: number;
}

/** A conifer mesh in metres, standing on y = 0 at the origin. */
export interface ConiferMesh {
  /** Stem (and limbs at detail 2, bare limbs or stubs on dead trees). */
  readonly trunk: GeometryData;
  /** Needles; empty (no indices) on snags and burnt trees. */
  readonly canopy: GeometryData;
  /** The size and crown it was built from. */
  readonly form: ConiferForm;
  /** Heights of the whorls built, bottom to top (merged at lower detail). */
  readonly whorls: readonly number[];
  /** The crown's cone envelope and the sun's extinction in it (see {@link ConiferCrownLight}); undefined unless live. */
  readonly crown?: ConiferCrownLight;
  /** The needles' albedo in its season, linear RGB, on a deciduous species (`coniferSeasonLeaf`); the imposter takes it. */
  readonly needles?: readonly [number, number, number];
}

/**
 * A live conifer's crown as `ScatterOptions.crownLight` of `@margoengine/scatter` takes it: a cone about the tree's
 * axis and how fast the sun's beam dies in it. Metres at the mesh's own size.
 */
export interface ConiferCrownLight {
  /** Height of the cone's middle above the tree's foot. */
  readonly height: number;
  /** The cone's radius at its base and half its height. */
  readonly radius: readonly [number, number];
  /** Its radius at the top over the base's: a blunt old crown is a frustum. */
  readonly tip: number;
  /** Extinction per metre of path inside the cone: STAR x the needle area density. */
  readonly extinction: number;
  /**
   * Total (all-sided) needle area per cubic metre of the cone: the tree's needle area ({@link coniferNeedleArea}, from
   * its species and size) over the cone's volume.
   */
  readonly density: number;
  readonly shape: 'cone';
  /** The size of the crown's sunflecks: the whorl spacing, a conifer's foliage lying in its annual whorls' tiers. */
  readonly clump: number;
}

/**
 * The crown's cone and extinction. The beam dies by Beer-Lambert's law in a crown of shoots placed at random (the
 * shoot-level grouping of P. Oker-Blom and S. Kellomaki, "Effect of grouping of foliage on the within-stand and
 * within-crown light regime: comparison of random and grouping canopy models", Agricultural Meteorology 28(2), 1983,
 * 143-155, https://doi.org/10.1016/0002-1571(83)90004-3): per metre STAR x the total needle area density, STAR =
 * 0.25 / gamma E being the shoot's mean silhouette over its needle area (Stenberg 1996). The cone (Kuuluvainen and
 * Pukkala 1987, "Effect of crown shape and tree distribution on the spatial distribution of shade", Agricultural and
 * Forest Meteorology 40(3), 215-231, https://doi.org/10.1016/0168-1923(87)90060-8) runs from the canopy's lowest point
 * to the tree's top; its base radius is the lowest branches' real reach and its radius up the crown the least-squares
 * line through the branches' reach from that base, so a young crown is a pointed cone and an old blunt one a frustum. The density is
 * the tree's own needle area (Brown 1978's foliage weight of its species and size, Berner and Law 2016's needle area per
 * weight; conifer-foliage.ts) over the cone's volume.
 */
function crownLightOf(
  form: ConiferForm,
  canopy: GeometryData,
  height: number,
  halfWidth: number,
  reach: (z: number) => number,
  clumping: number,
  spacing: number,
  // The lowest point of the near ring's spray outlines, which its fronds stand inside (KB-PROCEDURAL-SHOOTSCALE1).
  low = Infinity,
): ConiferCrownLight | undefined {
  const p = canopy.positions;
  if (!(p.length && halfWidth > 0)) return undefined;
  let bottom = low;
  for (let k = 1; k < p.length; k += 3) bottom = Math.min(bottom, p[k]);
  // The cone's base is the real reach of the branches in its lowest band (`GAP_BANDS`), which a frond in that band
  // can stand in: each branch reaches BRANCH_REACH of the crown profile on the mean. Its taper is the least-squares line
  // r(z) = a + b z through the branches' real reach at 64 even heights of the crown with that base held. The line's own
  // intercept stood for the base: 1.01 to 1.15 of the widest reach for a concave profile, past every branch, so the
  // cone's lowest band held cells no branch reached: an old Norway spruce's 0.29 to 0.31 open with every frond built
  // against Beer's 0.046, which the whole-crown fit made up by closing the bands above past their own Beer. The lowest
  // band reaches above an old crown's largest crown width (its shade crown below it, whose lowest branches reach 0.70 to
  // 0.82 of it: D. D. Marshall, G. P. Johnson and D. W. Hann, "Crown profile equations for stand-grown western hemlock
  // trees in northwestern Oregon", Canadian Journal of Forest Research 33(11), 2059-2066, 2003,
  // https://doi.org/10.1139/x03-126, after D. W. Hann, Forest Science 45(2), 217-225, 1999), so the base takes that
  // width's reach: a frustum based at the lowest whorl's reach left up to 0.65 of an old crown's sprays outside it
  // with the line's own slope, or blunted its top to 0.6 to 0.9 of its base, past the top branches, with the slope
  // fitted through that base (KB-PROCEDURAL-ALPSCROWN1).
  const length = Math.max(1e-6, form.crownLength),
    band = ((height - bottom) / GAP_BANDS - (form.crownBase - bottom)) / length;
  let a = 0;
  for (let k = 0; k <= 64; k++)
    a = Math.max(a, BRANCH_REACH * Math.min(1, reach((k / 64) * Math.max(0, Math.min(1, band)))));
  let sz = 0,
    szz = 0,
    szr = 0;
  for (let k = 0; k < 64; k++) {
    const z = (k + 0.5) / 64;
    sz += z;
    szz += z * z;
    szr += z * BRANCH_REACH * reach(z);
  }
  const b = (szr - a * sz) / szz,
    half = (height - bottom) / 2;
  if (!(half > 0 && a > 0)) return undefined;
  const rb = halfWidth * a,
    tip = Math.min(1, Math.max(0, (a + b) / a)),
    density = coniferNeedleArea(form) / (((2 * Math.PI * half) / 3) * rb * rb * (1 + tip + tip * tip));
  return {
    height: bottom + half,
    radius: [rb, half],
    tip,
    extinction: (0.25 / clumping) * density,
    density,
    shape: 'cone',
    clump: Math.max(0.05, spacing),
  };
}

const BREAST = 1.37;

// A branch's horizontal reach over the crown profile's, on the mean: each reaches 0.85 to 1.0 of it, uniform.
const BRANCH_REACH = 0.925;

// Each live mesh's sprays as built, [length, widest half width] in metres: the scale its cut-out's shoots draw at.
const spraysOf = new WeakMap<ConiferMesh, [number, number][]>();

function random(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

class Mesh {
  p: number[] = [];
  uv: number[] = [];
  i: number[] = [];
  /** Optional per-vertex normal override (blended with the computed one when given). */
  bend: number[] = [];
  /** The lowest point of spray outlines the mesh stands fronds in instead of drawing (KB-PROCEDURAL-SHOOTSCALE1). */
  low = Infinity;
  /** The highest point of those outlines: no frond stands above it (KB-PROCEDURAL-ALPSCROWN1). */
  high = -Infinity;
  /**
   * The ground under a krummholz shrub (0; -Infinity for a tree): its limbs lie on it, so no outline row and no frond
   * reaches below it (KB-PROCEDURAL-ALPSCROWN1).
   */
  floor = -Infinity;
  /**
   * The middle ring's boughs (KB-PROCEDURAL-SHOOTSCALE3): 1 for a bough's vertex, 0 for every other (the whorls' hubs);
   * and each bough's growth over the near frond on its branch, along and across.
   */
  boughs?: number[];
  grow: [number, number][] = [];
  /** A ring that stands fronds: its whorls' hub vertices (`hubsOf`). */
  hubs: number[] = [];
  vertex(x: number, y: number, z: number, u: number, v: number, bx = 0, by = 0, bz = 0): number {
    this.p.push(x, y, z);
    this.uv.push(u, v);
    this.boughs?.push(0);
    this.bend.push(bx, by, bz);
    return this.p.length / 3 - 1;
  }
  finish(blend = 0): GeometryData {
    const g = computeVertexNormals(geometryData(this.p, new Array<number>(this.p.length).fill(0), this.uv, this.i));
    if (blend > 0)
      for (let k = 0; k < g.normals.length; k += 3) {
        const bx = this.bend[k],
          by = this.bend[k + 1],
          bz = this.bend[k + 2],
          bl = Math.hypot(bx, by, bz);
        if (bl < 1e-9) continue;
        // Back faces keep their flipped normal: blend toward the crown normal on the side the face looks to.
        const side = g.normals[k] * bx + g.normals[k + 1] * by + g.normals[k + 2] * bz < -0.2 * bl ? -1 : 1,
          nx = g.normals[k] * (1 - blend) + (side * blend * bx) / bl,
          ny = g.normals[k + 1] * (1 - blend) + (side * blend * by) / bl,
          nz = g.normals[k + 2] * (1 - blend) + (side * blend * bz) / bl,
          l = Math.hypot(nx, ny, nz) || 1;
        g.normals[k] = nx / l;
        g.normals[k + 1] = ny / l;
        g.normals[k + 2] = nz / l;
      }
    return g;
  }
}

// The unit face of triangle a, b, c (cross(b - a, c - a)) turned toward +z, the bake's viewer.
function faceToward(P: ArrayLike<number>, a: number, b: number, c: number): [number, number, number] {
  const e = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]],
    f = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]],
    x = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]],
    l = Math.hypot(x[0], x[1], x[2]) * (x[2] < 0 ? -1 : 1) || 1;
  return [x[0] / l, x[1] / l, x[2] / l];
}

/** Stem radius at height z of a tree `height` tall with breast-height diameter `dbh` and butt `flare`. */
export function coniferStemRadius(z: number, height: number, dbh: number, flare: number): number {
  const r = dbh / 2;
  if (z >= BREAST) return Math.max(0.004, r * Math.max(0, (height - z) / (height - BREAST)) ** 0.75);
  const fade = Math.exp(-BREAST / 0.35),
    a = (flare - 1) / (1 - fade);
  return r * (1 + a * (Math.exp(-z / 0.35) - fade));
}

// A closed tapered tube along a polyline (limbs and stubs), `sides` faces.
function tube(
  m: Mesh,
  path: readonly (readonly [number, number, number])[],
  r0: number,
  r1: number,
  sides: number,
): void {
  const first = m.p.length / 3;
  for (let k = 0; k < path.length; k++) {
    const a = path[Math.max(0, k - 1)],
      b = path[Math.min(path.length - 1, k + 1)];
    let dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    // e1 horizontal across the limb, e2 = d x e1.
    let ex = -dz,
      ez = dx;
    const el = Math.hypot(ex, ez) || 1;
    ex /= el;
    ez /= el;
    const fx = dy * ez,
      fy = dz * ex - dx * ez,
      fz = -dy * ex,
      r = r0 + ((r1 - r0) * k) / (path.length - 1);
    for (let j = 0; j < sides; j++) {
      const t = (j / sides) * Math.PI * 2,
        c = Math.cos(t) * r,
        s = Math.sin(t) * r;
      m.vertex(
        path[k][0] + ex * c + fx * s,
        path[k][1] + fy * s,
        path[k][2] + ez * c + fz * s,
        j / sides,
        k / (path.length - 1),
      );
    }
  }
  for (let k = 0; k + 1 < path.length; k++)
    for (let j = 0; j < sides; j++) {
      const a = first + k * sides + j,
        b = first + k * sides + ((j + 1) % sides),
        c = a + sides,
        d = b + sides;
      m.i.push(a, c, b, b, c, d);
    }
  const tip = m.vertex(path[path.length - 1][0], path[path.length - 1][1], path[path.length - 1][2], 0.5, 1),
    last = first + (path.length - 1) * sides;
  for (let j = 0; j < sides; j++) m.i.push(last + j, tip, last + ((j + 1) % sides));
}

// The stem: rings from the ground to `top`, bark ridges, flare, a broken top for a snag and a fire scar for a burnt tree.
function stem(
  m: Mesh,
  s: (typeof CONIFER_SPECIES)[ConiferSpecies],
  form: ConiferForm,
  detail: 0 | 1 | 2,
  condition: ConiferCondition,
  rand: () => number,
): number {
  const H = form.height,
    radial = [6, 10, 16][detail],
    top = condition === 'snag' ? H * (0.5 + 0.3 * rand()) : H,
    count = [5, 10, 24][detail],
    rings = [0, 0.1, 0.25, 0.5, 0.8, BREAST].filter((z) => z < top * 0.5);
  for (let k = 1; k <= count; k++) rings.push(BREAST + ((top - BREAST) * k) / count);
  rings.sort((a, b) => a - b);
  const amp = detail ? (1 - s.barkRatio) * 0.9 : 0,
    scarAt = rand() * Math.PI * 2,
    scarTop = Math.min(3, H * 0.25),
    first = m.p.length / 3;
  for (let k = 0; k < rings.length; k++) {
    const z = rings[k],
      base = coniferStemRadius(z, H, form.dbh, s.flare),
      fade = Math.min(1, (H - z) / (0.6 * H)),
      flute = s.ridges > 18 ? 1 + 2 * Math.exp(-z / 1.2) : 1,
      jag = condition === 'snag' && k === rings.length - 1;
    for (let j = 0; j <= radial; j++) {
      const t = (j / radial) * Math.PI * 2,
        ridge = Math.abs(Math.cos((s.ridges / 2) * (t + s.twist * z))) ** 0.6 - 0.6;
      let r = base * (1 + amp * fade * flute * ridge);
      if (condition === 'burnt' && z < scarTop) {
        // A catface: the fire scar on one side of the butt, deepest at the ground, about a third of the way round.
        const off = Math.abs(Math.atan2(Math.sin(t - scarAt), Math.cos(t - scarAt)));
        if (off < 1) r *= 1 - 0.35 * (1 - z / scarTop) * Math.cos((off * Math.PI) / 2);
      }
      const y = jag ? z - (0.2 + 0.8 * Math.abs(Math.sin(t * 2.5 + scarAt))) * base * 3 : z;
      m.vertex(Math.sin(t) * r, y, Math.cos(t) * r, j / radial, z / H);
    }
  }
  for (let k = 0; k + 1 < rings.length; k++)
    for (let j = 0; j < radial; j++) {
      const a = first + k * (radial + 1) + j,
        c = a + radial + 1;
      m.i.push(a, a + 1, c, a + 1, c + 1, c);
    }
  const last = first + (rings.length - 1) * (radial + 1),
    zTop = rings[rings.length - 1],
    cap = m.vertex(
      0,
      condition === 'snag' ? zTop - coniferStemRadius(zTop, H, form.dbh, s.flare) * 2 : zTop,
      0,
      0.5,
      1,
    );
  for (let j = 0; j < radial; j++) m.i.push(cap, last + j, last + j + 1);
  return top;
}

/**
 * The self-pruning ratio by shade tolerance rank (1 very intolerant to 5 very tolerant): the height of the lowest dead
 * whorl over the crown base's, H. Makinen, R. Ojansuu, P. Sairanen and H. Yli-Kojola's measure ("Predicting branch
 * characteristics of Norway spruce (Picea abies (L.) Karst.) from simple stand and tree measurements", Forestry 76(5),
 * 525-546, 2003, https://doi.org/10.1093/forestry/76.5.525). A light-demanding pine or larch sheds its dead branches
 * within a few years and its bole stands clear (H. Makinen and F. Colin, "Predicting the number, death, and
 * self-pruning of branches in Scots pine", Canadian Journal of Forest Research 29(8), 1225-1236, 1999); a
 * shade-tolerant spruce or fir keeps them for decades, dry and twiggy far down the stem. Ours, inside those
 * descriptions.
 */
const SELF_PRUNING = [0.7, 0.55, 0.35, 0.2, 0.1] as const;

/**
 * A live tree's dead branches between the self-pruning height and the crown base (KB-LOOK-FLAGPOLE1): a stand-grown
 * stem's bare lower bole read as a flagpole with no branch on it (Last Train full draft 01, 2026-12-02). Each shaded
 * whorl's branches died at the length they had then, shorter further down, lowest the most broken off to stubs; they
 * stand out and a little down, thin and tapering, and at the near ring each long one keeps a dry side twig. Their own
 * random stream, so the live crown is unchanged. The near ring takes up to 24 of the whorls, the middle ring 8, by an
 * even pick by index.
 */
function deadLimbs(
  m: Mesh,
  s: (typeof CONIFER_SPECIES)[ConiferSpecies],
  form: ConiferForm,
  detail: 1 | 2,
  shed: readonly number[],
  lowest: number,
  seed: number,
): void {
  const ratio = SELF_PRUNING[Math.min(5, Math.max(1, Math.round(s.tolerance))) - 1],
    from = Math.max(0.4, form.crownBase * ratio),
    whorls = shed.filter((h) => h >= from),
    most = detail === 2 ? 24 : 8,
    picks =
      whorls.length <= most
        ? whorls
        : Array.from({ length: most }, (_, k) => whorls[Math.round((k * (whorls.length - 1)) / (most - 1))]),
    rand = random(seed * 2654435761 + 7919),
    per = s.whorled ? s.branchesPerWhorl : 3,
    span = Math.max(1e-6, form.crownBase - from);
  for (const h of picks) {
    const u = (h - from) / span,
      phase = rand() * Math.PI * 2,
      r0 = coniferStemRadius(h, form.height, form.dbh, s.flare);
    for (let b = 0; b < per; b++) {
      const yaw = phase + (b / per) * Math.PI * 2 + (rand() - 0.5) * 0.5,
        dx = Math.cos(yaw),
        dz = Math.sin(yaw),
        // Out and 5 to 25 degrees down; broken off to a stub more often low on the stem.
        down = ((5 + 20 * rand()) * Math.PI) / 180,
        stub = rand() < 0.55 * (1 - u),
        reach = lowest * (0.3 + 0.5 * u) * (0.7 + 0.3 * rand()) * (stub ? 0.15 + 0.25 * rand() : 1),
        length = Math.max(0.08, reach / Math.cos(down)),
        at = (t: number): [number, number, number] => [
          dx * (r0 + length * t * Math.cos(down)),
          h - length * t * Math.sin(down) - 0.08 * length * t * t,
          dz * (r0 + length * t * Math.cos(down)),
        ],
        rb = Math.max(0.005, Math.min(r0 * 0.3, 0.008 + length * 0.008)),
        steps = detail === 2 ? 2 : 1;
      tube(
        m,
        Array.from({ length: steps + 1 }, (_, i) => at(i / steps)),
        rb,
        stub ? rb * 0.7 : rb * 0.2,
        3,
      );
      if (detail === 2 && !stub && length > 0.6) {
        // A dry side twig from the branch's middle, forward and to one side.
        const [x, y, z] = at(0.5),
          side = rand() < 0.5 ? 1 : -1,
          l = length * (0.2 + 0.15 * rand());
        tube(
          m,
          [
            [x, y, z],
            [x + (dx * 0.6 - dz * side * 0.8) * l, y - 0.1 * l, z + (dz * 0.6 + dx * side * 0.8) * l],
          ],
          rb * 0.45,
          rb * 0.1,
          3,
        );
      }
    }
  }
}

// The crown profile: the branch reach at relative crown height z (0 the crown base, 1 the top) over the widest reach.
function profile(s: (typeof CONIFER_SPECIES)[ConiferSpecies], age: number): (z: number) => number {
  const old = Math.min(1, Math.max(0, (age - 40) / 160)),
    q = 1 + (s.oldTop - 1) * old,
    raw = (z: number) =>
      (1 - Math.min(1, z) ** q) ** s.profile * (old > 0 ? 1 - 0.3 * old * Math.max(0, 1 - z / 0.15) : 1);
  let max = 0;
  for (let k = 0; k <= 64; k++) max = Math.max(max, raw(k / 64));
  return (z) => raw(z) / max;
}

// One branch's foliage: a cupped band along the branch path and (detail 2) a narrower upright band across it. With
// `around` sprays sharing the whorl (whorled species), the cupped band starts at the stem and its inner rows are at least as wide as the
// angle to the next spray (a straight band of half width r tan(a) covers a = pi / around + 0.2 each side, half the
// spacing plus the 0.2 radian yaw jitter, at most 1.4; r the first row's distance from the stem's axis), from a hub row
// on the axis, so a whorl's sprays meet round
// the stem and no sky shows between their bases (KB-LOOK-TV-SPECKLE); a spray alone (around 0) starts 12 percent out.
function spray(
  m: Mesh,
  at: (t: number) => readonly [number, number, number],
  dx: number,
  dz: number,
  length: number,
  half: number,
  detail: 0 | 1 | 2,
  cx: number,
  cy: number,
  cz: number,
  around = 0,
  // Which side of the upright band is its front: the band stands along the branch, so its normal is tangential to the
  // crown and neither side faces out. One fixed side made every band's front face the branch's clockwise side, so seen
  // from one direction the left of the crown showed fronts and the right backs, whose flipped normals turn inward
  // (KB-PROCEDURAL-SPRAYFACING1); callers alternate it from spray to spray.
  flip = false,
  upright = 0.45,
  // The internodes below and above the whorl (0 for none), and whether the near ring stands the inner crown's fronds
  // in them (`FrondJob.interior`).
  gap: readonly [number, number] = [0, 0],
  interior = false,
  // The near ring's fronds (KB-PROCEDURAL-SHOOTSCALE1): the bands keep only their hub rows, and the rest of each band's
  // outline is a job its fronds are stood in once the crown's count is known (`fronds`).
  jobs?: FrondJob[],
): void {
  const rows = detail === 2 ? 4 : 3,
    band = (upright: boolean, width: number) => {
      const cols = detail === 2 && !upright ? 2 : 1,
        hub = !upright && around > 0,
        inner = Math.hypot(at(0.12)[0], at(0.12)[2]);
      const first = m.p.length / 3;
      for (let i = hub ? -1 : 0; i <= rows; i++) {
        const t = i < 0 ? 0 : 0.12 + (0.88 * i) / rows,
          [ax, py, az] = at(t),
          // The hub row stands on the stem's axis, inside the trunk, so the band is a strip round the stem's surface.
          px = i < 0 ? 0 : ax,
          pz = i < 0 ? 0 : az,
          closing = hub && !upright && i <= 0 ? 1.05 * Math.tan(Math.min(1.4, Math.PI / around + 0.2)) * inner : 0,
          own = width * sprayProfile(t),
          w = Math.max(closing, own);
        for (let j = 0; j <= cols; j++) {
          const u = (j / cols) * 2 - 1,
            l = u * w,
            x = upright ? px : px - dz * l,
            // A ground-lying limb's outline stops at the ground.
            y = Math.max(m.floor, upright ? py + l * 0.8 : py - 0.3 * Math.min(w, own) * u * u),
            z = upright ? pz : pz + dx * l;
          // The outline's rows the fronds replace: their lowest point still bounds the crown's cone.
          if (jobs && i > 0) {
            m.low = Math.min(m.low, y);
            m.high = Math.max(m.high, y);
            continue;
          }
          const v = m.vertex(x, y, z, t, j / cols, x - cx, y - cy, z - cz);
          if (jobs) m.hubs.push(v);
        }
      }
      for (let i = 0; i < (jobs ? 0 : rows) + (hub ? 1 : 0); i++)
        for (let j = 0; j < cols; j++) {
          const a = first + i * (cols + 1) + j,
            c = a + cols + 1;
          // One winding, its front up: a double-sided draw shows the underside with the normal flipped.
          if (upright && flip) m.i.push(a, c, a + 1, c, c + 1, a + 1);
          else m.i.push(a, a + 1, c, c, a + 1, c + 1);
        }
    };
  band(false, half);
  if (detail >= 1) band(true, half * upright);
  jobs?.push({ at, dx, dz, length, half, upright, flip, centre: [cx, cy, cz] });
  if (jobs && interior && gap[0] + gap[1] > 0) {
    // The inner crown between whorls (KB-LOOK-TV-SPECKLE): an upright outline in the branch's plane from the stem's
    // surface out to the hub's end, half the internode below the whorl and half above (see `FrondJob.interior`).
    const [x0, h, z0] = at(0),
      r0 = Math.hypot(x0, z0),
      r1 = Math.max(r0, Math.hypot(at(0.12)[0], at(0.12)[2]));
    let outer = 0;
    for (let k = 0; k <= 16; k++) {
      const t = 0.12 + (0.88 * k) / 16,
        [x, , z] = at(t);
      outer = Math.max(outer, Math.hypot(Math.hypot(x, z), half * sprayProfile(t)));
    }
    jobs.push({
      at: (t) => [dx * (r0 + t * (r1 - r0)), h, dz * (r0 + t * (r1 - r0))],
      dx,
      dz,
      length,
      half,
      upright,
      flip,
      centre: [cx, cy, cz],
      interior: { span: r1 - r0, below: gap[0] / 2, above: gap[1] / 2, outer },
    });
  }
}

/** One near spray's outline, its fronds stood in once the crown's count is known (KB-PROCEDURAL-SHOOTSCALE1). */
interface FrondJob {
  readonly at: (t: number) => readonly [number, number, number];
  readonly dx: number;
  readonly dz: number;
  readonly length: number;
  readonly half: number;
  readonly upright: number;
  readonly flip: boolean;
  readonly centre: readonly [number, number, number];
  /**
   * The inner crown's foliage between whorls (KB-LOOK-TV-SPECKLE, KB-PROCEDURAL-ALPSCROWN1): fronds on the internodal
   * and epicormic shoots near the stem (H. Ishii and E. D. Ford, "The role of epicormic shoot production in maintaining
   * foliage in old Pseudotsuga menziesii trees", Canadian Journal of Botany 79(3), 251-264, 2001) stand upright in the
   * branch's plane over `at`'s line, `span` metres out from the stem, from `below` under it to `above` over it, inside
   * `outer` from the axis. Their keys are solved with the rest, so the column round the stem holds Beer-Lambert's gap.
   */
  readonly interior?: { readonly span: number; readonly below: number; readonly above: number; readonly outer: number };
}

// A 32-bit integer hash to [0, 1) (M. Jarzynski and M. Olano, "Hash functions for GPU rendering", JCGT 9(3), 2020: PCG).
function unit(n: number): number {
  let x = (Math.imul(n >>> 0, 747796405) + 2891336453) >>> 0;
  x = Math.imul((x >>> ((x >>> 28) + 4)) ^ x, 277803737) >>> 0;
  return (((x >>> 22) ^ x) >>> 0) / 4294967296;
}
// The plastic number's R2 sequence (M. Roberts, "The unreasonable effectiveness of quasirandom sequences", 2018): every
// prefix of it lies evenly over the unit square.
const R2 = [0.7548776662466927, 0.5698402909980532] as const;

/**
 * Stands each job's fronds (KB-PROCEDURAL-SHOOTSCALE1): flat triangles `size` long (at most their branch outline's
 * length) from a base `SPRAY_HALF size` wide
 * each side, at an even density over each spray's outline, the cupped band's and the upright band's alike. Candidate i
 * of a band sits at point i of an R2 sequence over the band's rectangle and takes the key (i + offset) / area, so the
 * fronds of key at most `key` stand `key` to a square metre of rectangle, and every smaller key is an even thinning of
 * them (the stochastic simplification of R. L. Cook, J. Halstead, M. Planck and D. Ryu, "Stochastic simplification of
 * aggregate detail", ACM TOG 26(3), 2007, https://doi.org/10.1145/1276377.1276476). A frond leaves its twig 34 to 57
 * degrees forward towards its own side, as a branch's laterals do (the cut-out's shoots leave at 52), rolled
 * up to 45 degrees about its axis (the inner crown's, `FrondJob.interior`, any way about it), as STAR's
 * shoots at random take them (KB-PROCEDURAL-ALPSCROWN1; a middle-ring bough, which stands for many fronds in its
 * branch's spray plane, up to 17). Fronds reaching below `bottom` or above `top`, out past the outline's reach from the
 * stem's axis or in past the stem's surface are left out, so the crown's cone, height and width stay the outlines'.
 * Returns each frond's key.
 */
function fronds(
  m: Mesh,
  jobs: readonly FrondJob[],
  size: number,
  key: number,
  bottom: number,
  top: number,
  seed: number,
  lengths: [number, number][],
  base = Infinity,
  // The near ring's median frond, length and side in metres (`FrondPlan.near`).
  near?: readonly [number, number],
): number[] {
  const keys: number[] = [],
    mid = (FROND_BASE + 1) / 2,
    // The base corners' mesh across: `sprayAcross` takes them to the cut-out's two edges.
    edge = 0.5 / sprayProfile(FROND_BASE),
    uv = [
      [FROND_BASE, 0.5 + edge],
      [FROND_BASE, 0.5 - edge],
      [1, 0.5],
    ];
  jobs.forEach((job, n) => {
    const inside = job.interior;
    for (const up of inside ? [true] : [false, true]) {
      const reach = up ? job.half * job.upright * 0.8 : job.half,
        area = inside ? inside.span * (inside.below + inside.above) : 0.88 * job.length * 2 * reach;
      if (!(area > 0)) continue;
      // The outline's reach from the stem's axis, outermost and innermost: fronds stand inside it.
      let outer = inside?.outer ?? 0;
      for (let k = 0; !inside && k <= 16; k++) {
        const t = 0.12 + (0.88 * k) / 16,
          [x, , z] = job.at(t);
        outer = Math.max(outer, Math.hypot(Math.hypot(x, z), job.half * sprayProfile(t)));
      }
      // Inside, the stem's surface (the branch's base); a frond is no longer than its branch's outline.
      const inner = Math.hypot(job.at(0)[0], job.at(0)[2]),
        length = Math.min(size, 0.88 * job.length),
        // A bough grown past the species' frond and its branch widens to keep its area (KB-PROCEDURAL-MIDPLATES1).
        side = SPRAY_HALF * length * Math.max(1, size / Math.max(length, base)),
        salt = (Math.imul(seed + 1, 40503) + n * 2 + (up ? 1 : 0)) >>> 0,
        offset = unit(salt),
        h0 = unit(salt ^ 0x9e3779b9),
        h1 = unit(salt ^ 0x7f4a7c15);
      for (let i = 0; ; i++) {
        const k = (i + offset) / area;
        if (k > key) break;
        const t = inside ? (h0 + i * R2[0]) % 1 : 0.12 + 0.88 * ((h0 + i * R2[0]) % 1),
          s = 2 * ((h1 + i * R2[1]) % 1) - 1,
          wide = sprayProfile(t);
        if (!inside && Math.abs(s) > wide) continue;
        const y = inside ? ((s + 1) / 2) * (inside.below + inside.above) - inside.below : s * reach,
          p = job.at(t),
          q = job.at(Math.min(1, t + 1e-3)),
          r = job.at(Math.max(0, t - 1e-3)),
          ey = up ? [0, 1, 0] : [-job.dz, 0, job.dx],
          sag = up ? 0 : (-0.3 * y * y) / Math.max(1e-6, reach * wide),
          raw = [q[0] - r[0], q[1] - r[1], q[2] - r[2]],
          dot = raw[0] * ey[0] + raw[1] * ey[1] + raw[2] * ey[2],
          flat = [raw[0] - dot * ey[0], raw[1] - dot * ey[1], raw[2] - dot * ey[2]],
          el = Math.hypot(flat[0], flat[1], flat[2]) || 1,
          ea = flat.map((c) => c / el),
          nrm = [ey[1] * ea[2] - ey[2] * ea[1], ey[2] * ea[0] - ey[0] * ea[2], ey[0] * ea[1] - ey[1] * ea[0]],
          salt2 = (Math.imul(salt, 7919) + i) >>> 0,
          angle = (s < 0 ? -1 : 1) * (0.6 + 0.4 * unit(salt2)),
          roll = (unit(salt2 ^ 0x5bd1e995) - 0.5) * (base < Infinity ? 0.6 : Math.PI),
          ca = Math.cos(angle),
          sa = Math.sin(angle),
          cr = Math.cos(roll),
          sr = Math.sin(roll),
          dir = [0, 1, 2].map((c) => ca * ea[c] + sa * ey[c]),
          wing = [0, 1, 2].map((c) => (cr * (-sa * ea[c] + ca * ey[c]) + sr * nrm[c]) * side),
          centre = [p[0] + ey[0] * y, p[1] + ey[1] * y + sag, p[2] + ey[2] * y],
          corner = (a: number, w: number) =>
            [0, 1, 2].map((c) => centre[c] + dir[c] * length * (a - mid) + wing[c] * w),
          corners = [corner(FROND_BASE, 1), corner(FROND_BASE, -1), corner(1, 0)],
          // A frond on a ground-lying limb rests on the ground rather than passing under it: a krummholz limb's foliage
          // is ascending shoots above the prostrate stem (KB-PROCEDURAL-ALPSCROWN1).
          lift = m.floor - Math.min(corners[0][1], corners[1][1], corners[2][1]);
        if (lift > 0) for (const c of corners) c[1] += lift;
        if (
          Math.min(corners[0][1], corners[1][1], corners[2][1]) < bottom ||
          Math.max(corners[0][1], corners[1][1], corners[2][1]) > top
        )
          continue;
        if (corners.some(([x, , z]) => Math.hypot(x, z) > outer || Math.hypot(x, z) < inner)) continue;
        const [cx, cy, cz] = job.centre,
          first = m.p.length / 3;
        corners.forEach(([x, cy2, z], c) => m.vertex(x, cy2, z, uv[c][0], uv[c][1], x - cx, cy2 - cy, z - cz));
        // A bough (KB-PROCEDURAL-SHOOTSCALE3): its growth over the near ring's median frond (`near`; without it the near
        // frond on its branch, the species' frond or the branch's outline where that is shorter), along and across, for
        // the ring's copy count (`boughTiles`).
        if (m.boughs && base < Infinity) {
          const frond = Math.min(base, 0.88 * job.length);
          m.boughs.fill(1, m.boughs.length - 3);
          m.grow.push(near ? [length / near[0], side / near[1]] : [length / frond, side / (SPRAY_HALF * frond)]);
        }
        // Front up on the cupped band; the upright band's fronts alternate sides (KB-PROCEDURAL-SPRAYFACING1).
        if (up && job.flip !== ((i & 1) === 1)) m.i.push(first, first + 1, first + 2);
        else m.i.push(first, first + 2, first + 1);
        keys.push(k);
        lengths.push([length, side]);
      }
    }
  });
  return keys;
}

/**
 * A northern Rockies conifer at an age or height: stem with flare and bark ridges, annual whorls of branches through
 * the live crown with needle sprays, and for dead trees bare limbs (burnt) or stubs and a broken top (snag).
 * @throws RangeError for an unknown species or an option out of range.
 * @example
 * const fir = generateConiferMesh('douglas-fir', { age: 'mature', detail: 2 });
 * fir.form.height; // about 30 m
 */
export function generateConiferMesh(species: ConiferSpecies, options: ConiferMeshOptions = {}): ConiferMesh {
  return conifer(species, options, 1);
}

/**
 * How the near ring's fronds are stood (KB-PROCEDURAL-SHOOTSCALE1): the cut-out's shoot `density` they draw at, and
 * either their `key` (fronds a square metre of spray outline, `fronds`) or `over` times the count Beer-Lambert
 * asks for when the fronds lie at random.
 */
interface FrondPlan {
  readonly density: number;
  readonly key?: number;
  readonly over?: number;
  /** The fronds' length in metres, at least the species' (`frondSize`) when given. */
  readonly size?: number;
  /**
   * The middle ring's boughs (KB-PROCEDURAL-MIDPLATES1): at detail 1, the near ring's outlines on 24 whorls stand fronds
   * grown to the ring's triangles, through the needle cut-out, in place of whole sprays.
   */
  readonly boughs?: boolean;
  /**
   * The near ring's median frond, length and side in metres (KB-PROCEDURAL-ALPSCROWN1): the middle ring's tile copies
   * are its boughs' growth over it, so its shoots draw at the near ring's median scale. Over each bough's own branch's
   * frond instead, a sapling whose short branches cut its near fronds to 0.24 to 0.57 m (a European larch's) weighted
   * the near ring's scale by fronds and the middle ring's by boughs, and its shoots drew at 1.25 of the near ring's.
   */
  readonly near?: readonly [number, number];
  /**
   * A krummholz shrub's frame, the lowest and highest point of its stem, limbs, hubs, leader and spray outlines before
   * its fit, given the near ring's (KB-PROCEDURAL-ALPSCROWN1): the middle ring's wider sprays reach further, so fitted
   * to its own frame its boughs took another vertical scale than the near fronds.
   */
  readonly frame?: readonly [number, number];
  /**
   * The near fronds band by band (KB-PROCEDURAL-ALPSCROWN1): the crown's cone from `bottom` to `top` in
   * {@link GAP_BANDS} equal bands, top first, each split into its outer fronds and its inner ones (the frond's centre
   * nearer the axis than the column's `half` width plus half the frond's length, so it can cover the column round the
   * stem), each class with its own key, `keys[2 b]` and `keys[2 b + 1]`. A frond stands in the band of its centre's
   * height as built (a krummholz shrub's after its fit) when its key is at most `over` times its class's, and keeps its
   * key over its class's, so one cut at 1 is every class's own.
   */
  readonly bands?: {
    readonly top: number;
    readonly bottom: number;
    readonly half: number;
    readonly keys: readonly number[];
    readonly over: number;
  };
}

/**
 * The middle ring's boughs in copies of the cut-out's repeating tile (KB-PROCEDURAL-SHOOTSCALE3): `uv`, two a vertex,
 * across and along, a bough's cut-out place times `copies`, the ring-wide count of tiles across and along the whole
 * cut-out, so each bough is whole copies and its place over `copies` is its place on the cut-out once (scatter
 * `textures.outline`). The hubs' vertices all take one point on the tile's twig axis inside the cut-out's hub.
 */
export interface BoughTiles {
  readonly uv: Float32Array;
  readonly copies: readonly [number, number];
}
const tilesOf = new WeakMap<ConiferMesh, BoughTiles>();
// A frond ring's whorl hub vertices, drawn solid (`coniferLevels`).
const hubsOf = new WeakMap<ConiferMesh, Uint32Array>();
// A krummholz shrub's frame before its fit (`FrondPlan.frame`).
const frameOf = new WeakMap<ConiferMesh, readonly [number, number]>();

// A bough ring's tiles (`BoughTiles`) from its canopy: the copies the median bough's growth over its near frond takes
// (the tile at the near frond's size), at least one.
function boughTiles(canopy: GeometryData, boughs: readonly number[], grow: readonly [number, number][]): BoughTiles {
  const median = (k: 0 | 1) => {
      const g = grow.map((r) => r[k]).sort((a, b) => a - b);
      return g.length ? g[g.length >> 1] : 1;
    },
    copies: [number, number] = [
      Math.max(1, Math.round(median(1) / (SPRAY_TILE[2] - SPRAY_TILE[0]))),
      Math.max(1, Math.round(median(0) / (SPRAY_TILE[3] - SPRAY_TILE[1]))),
    ],
    // A half copy is the tile's twig axis, needles at every density: the hubs take it at the cut-out's middle across
    // and in its hub along (under FROND_BASE), solid there too, one point so solid at every distance.
    hub = [Math.floor(0.5 * copies[0]) + 0.5, Math.floor((FROND_BASE / 2) * copies[1]) + 0.5],
    U = canopy.uvs,
    uv = new Float32Array(U.length);
  for (let k = 0; k < U.length; k += 2)
    if (boughs[k / 2]) {
      uv[k] = sprayAcross(U[k], U[k + 1]) * copies[0];
      uv[k + 1] = U[k] * copies[1];
    } else {
      uv[k] = hub[0];
      uv[k + 1] = hub[1];
    }
  return { uv, copies };
}

// Each near mesh's fronds: every canopy triangle's key (0 for the hub and leader), the key they were cut at, the
// fronds' count, and solved band by band each triangle's class (1 for an inner frond, `FrondPlan.bands`).
interface FrondCut {
  keys: Float64Array;
  key: number;
  count: number;
  size: number;
  solid: number;
  inner?: Uint8Array;
}
const frondsOf = new WeakMap<ConiferMesh, FrondCut>();

/**
 * A frond's length in metres (KB-PROCEDURAL-SHOOTSCALE1): the measured mean spray of a scale-leaved species, else the
 * length at which the cut-out's needles, at shoot `density`, reach the species' mean needle length to a side.
 */
function frondSize(s: (typeof CONIFER_SPECIES)[ConiferSpecies], density: number): number {
  const [lo, hi] = s.sprayLength ?? s.needleLength ?? [0.02, 0.03];
  return s.sprayLength ? (lo + hi) / 2 : (lo + hi) / 2 / sprayNeedleReach(density);
}

// The most whorls a live near ring keeps (KB-PROCEDURAL-SHOOTSCALE2): enough branch outlines that Beer-Lambert's count
// of life-size fronds covers the crown, 0.9 to 1.7 times it on a mature or old tree (96 adds nothing: an old cedar's
// 62,630 fronds become 63,867).
const NEAR_WHORLS = 48;

// The share of an outline's rectangle (0.12 to 1 along, the widest half width across) inside the outline.
const OUTLINE_SHARE = (() => {
  let sum = 0;
  for (let k = 0; k < 880; k++) sum += sprayProfile(0.12 + (0.88 * (k + 0.5)) / 880);
  return sum / 880;
})();

// The mesh, its branch sprays `breadth` times as wide as the species' (coniferLevels solves it per ring); at detail 2 a
// live tree's sprays stand fronds (`plan`, by default the imposter cut-out's density cap and Beer-Lambert's count).
function conifer(species: ConiferSpecies, options: ConiferMeshOptions, breadth: number, plan?: FrondPlan): ConiferMesh {
  const s = CONIFER_SPECIES[species];
  if (!s || !Object.hasOwn(CONIFER_SPECIES, species))
    throw new RangeError(`Unknown conifer species '${String(species)}'; pass one of CONIFER_SPECIES_IDS.`);
  const detail = options.detail ?? 2,
    condition = options.condition ?? 'live',
    seed = options.seed ?? 1;
  if (detail !== 0 && detail !== 1 && detail !== 2) throw new RangeError('detail must be 0, 1 or 2.');
  if (condition !== 'live' && condition !== 'snag' && condition !== 'burnt')
    throw new RangeError("condition must be 'live', 'snag' or 'burnt'.");
  if (!(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff))
    throw new RangeError('seed must be an unsigned 32-bit integer.');
  const form = coniferForm(species, options),
    rand = random(seed * 2654435761 + 97),
    trunk = new Mesh(),
    canopy = Object.assign(new Mesh(), plan?.boughs ? { boughs: [] as number[] } : {}, s.krummholz ? { floor: 0 } : {}),
    top = stem(trunk, s, form, detail, condition, rand),
    H = form.height,
    reach = profile(s, form.age),
    // Annual growth units: whorl heights on the growth curve, scaled so the last is the tree's height.
    years = Math.max(2, Math.round(form.age)),
    scale = H / coniferHeightAt(species, form.age),
    annual: number[] = [],
    // The growth curve holds a tree's height from breast height up (h(0) = 1.37 m), so it put no growth unit below
    // 1.37 m: a slow mountain sapling 2.3 m tall stood its crown base at 0.18 m and every other whorl bunched from 1.37
    // m up, its lower crown empty, and its fronds could not close a cone that reached the ground (KB-PROCEDURAL-
    // ALPSCROWN1). The years before breast height grow at the curve's mean rate of its first ten years.
    juvenile = Math.max(0.05, (coniferHeightAt(species, 10) - BREAST) / 10) * scale,
    // The whorls below the live crown, whose branches died in the shade (`deadLimbs`).
    shed: number[] = [];
  for (let h = juvenile; h < BREAST * scale - 0.5 * juvenile; h += juvenile)
    if (h >= form.crownBase && h < H - 0.05) annual.push(h);
    else if (h < form.crownBase) shed.push(h);
  for (let t = 1; t < years; t++) {
    const h = coniferHeightAt(species, (t * form.age) / years) * scale;
    if (h >= form.crownBase && h < H - 0.05) annual.push(h);
    else if (h < form.crownBase) shed.push(h);
  }
  // The crown base is the lowest live branch: a whorl stands there (the shaded whorls below it have been shed).
  if (!annual.length || annual[0] - form.crownBase > 0.02) annual.unshift(form.crownBase);
  // Fewer whorls at lower detail: an even pick by index keeps the pattern of growth (wide low, close at the top).
  // A live near ring keeps up to 48 whorls: at 24 an old cedar's 144 branch outlines could not cover its crown, so its
  // life-size fronds stacked about ten deep in them, 611,667 against Beer-Lambert's 51,615 (KB-PROCEDURAL-SHOOTSCALE2).
  const most = plan?.boughs ? 24 : detail === 2 && condition === 'live' ? NEAR_WHORLS : [6, 12, 24][detail],
    picks =
      annual.length <= most
        ? annual.map((_, k) => k)
        : Array.from({ length: most }, (_, k) => Math.round((k * (annual.length - 1)) / (most - 1))),
    whorls = picks.map((i) => annual[i]),
    merged = annual.length / Math.max(1, whorls.length),
    // The near ring's merge, against which a lower detail's sprays widen (KB-PROCEDURAL-CROWNGAP1).
    nearMerged = annual.length / Math.max(1, Math.min(annual.length, condition === 'live' ? NEAR_WHORLS : 24)),
    golden = Math.PI * (3 - Math.sqrt(5)),
    halfWidth = form.crownWidth / 2,
    live = condition === 'live',
    built: [number, number][] = [],
    jobs: FrondJob[] | undefined = live && (detail === 2 || (detail === 1 && plan?.boughs)) ? [] : undefined;
  if (detail === 0 && live) {
    // Far trees: a cone skirt per whorl tier from the next tier's height down to its own reach.
    const sides = 7;
    for (let k = 0; k < whorls.length; k++) {
      const h = whorls[k],
        next = k + 1 < whorls.length ? whorls[k + 1] : H,
        z = (h - form.crownBase) / form.crownLength,
        r = halfWidth * reach(z),
        drop = r * Math.cos((s.branchAngle * Math.PI) / 180) * -1 + r * s.droop,
        apex = canopy.vertex(0, Math.min(H, next + (next - h) * 0.6), 0, 0.5, 0, 0, 1, 0),
        first = canopy.p.length / 3;
      for (let j = 0; j <= sides; j++) {
        const a = (j / sides) * Math.PI * 2 + k * golden;
        canopy.vertex(Math.cos(a) * r, h - drop, Math.sin(a) * r, j / sides, 1, Math.cos(a), 0.4, Math.sin(a));
      }
      for (let j = 0; j < sides; j++) canopy.i.push(apex, first + j + 1, first + j);
    }
  } else if (live || detail === 2 || condition === 'burnt') {
    for (let k = 0; k < whorls.length; k++) {
      if (whorls[k] > top) break;
      // A merged whorl's sprays stand at its own height. Spread over the annual whorls it replaced, each at a random one's
      // height, they left single-pixel sky between them near the horizon: speckle 36.3 / 24.2 ppm on the rail stills
      // against 29.0 / 10.2 standing together (KB-PROCEDURAL-CROWNGAP1).
      const perWhorl = (m: number) =>
          s.whorled ? s.branchesPerWhorl : Math.min(6, Math.max(1, Math.round(s.branchesPerWhorl * m))),
        // A growth unit standing alone (no merge) takes its species' measured young branches a metre of its internode,
        // the whorl's at its top and the rest between (KB-PROCEDURAL-SAPLINGFILL1); a merged one keeps its whorl's.
        internode = (k + 1 < whorls.length ? whorls[k + 1] : H) - whorls[k],
        unit = (m: number) =>
          m <= 1 && s.whorled ? coniferBranchesPerUnit(species, form.age, internode) : perWhorl(m),
        ring = perWhorl(merged),
        count = unit(merged),
        // A lower detail's sprays widen by the foliage its merge and count leave out against the near ring's.
        widen = (merged * unit(nearMerged)) / (nearMerged * count),
        phase = s.whorled ? k * golden + rand() * 0.6 : 0;
      for (let b = 0; b < count; b++) {
        // How ragged the crown is here: an irregular species' old crown, most in its upper half.
        const ragged =
          (s.irregular ?? 0) *
          Math.min(1, Math.max(0, (form.age - 60) / 140)) *
          (0.5 + 0.5 * Math.min(1, ((whorls[k] - form.crownBase) / form.crownLength) * 2));
        // Interwhorl branches stand evenly up the internode, on the golden angle from the whorl's.
        const between = b >= ring,
          h = between ? whorls[k] + ((b - ring + 1) / (count - ring + 1)) * internode : whorls[k],
          z = (h - form.crownBase) / form.crownLength,
          yaw = s.whorled
            ? between
              ? phase + (b - ring + 0.5) * golden + (rand() - 0.5) * 0.4
              : phase + (b / ring) * Math.PI * 2 + (rand() - 0.5) * 0.4
            : (k * count + b) * golden + rand() * 0.3,
          dx = Math.cos(yaw),
          dz = Math.sin(yaw),
          // Upper branches angle up, lower ones out and down.
          angle = ((s.branchAngle - 22 * Math.max(0, z - 0.5) * 2 + 8 * Math.max(0, 0.3 - z)) * Math.PI) / 180,
          horizontal =
            halfWidth * reach(z) * (BRANCH_REACH - 0.075 + 0.15 * rand()) * (ragged > 0 ? 1 - ragged * rand() : 1),
          length = Math.max(0.15, horizontal / Math.max(0.3, Math.sin(angle))),
          r0 = coniferStemRadius(h, H, form.dbh, s.flare),
          cedar = !s.whorled,
          at = (t: number): [number, number, number] => {
            const out = r0 + length * t * Math.sin(angle),
              sag = s.droop * length * (cedar ? 2.2 * t * t - 1.6 * t * t * t : t * t),
              y = h + length * t * Math.cos(angle) - sag;
            // Krummholz limbs lie along the ground and turn up (the whole shrub is fitted between the ground and its
            // height once built).
            return [dx * out, s.krummholz ? Math.max(y, 0.03 + 0.04 * t) : y, dz * out];
          };
        // An irregular old crown (Swiss stone pine) has lost some branches.
        if (ragged > 0 && rand() < 0.6 * ragged) continue;
        if (live) {
          const half =
            length *
            0.34 *
            s.fill *
            Math.sqrt(form.foliage ?? 1) *
            Math.min(2.2, Math.sqrt(nearMerged)) *
            widen *
            breadth;
          if (!jobs) built.push([length, half]);
          spray(
            canopy,
            at,
            dx,
            dz,
            length,
            half,
            detail,
            0,
            h - halfWidth * 0.35,
            0,
            s.whorled && !between ? ring : 0,
            ((k + b) & 1) === 1,
            s.upright,
            [k > 0 ? h - whorls[k - 1] : 0, (k + 1 < whorls.length ? whorls[k + 1] : H) - h],
            // The near ring only: the middle ring keeps its third of the near ring's triangles.
            detail === 2,
            jobs,
          );
        }
        if (detail === 2 || condition === 'burnt') {
          // Limbs: full and thinning outward (live, burnt with its fine twigs gone), or stubs on a snag.
          const reachOf =
              condition === 'snag' ? Math.min(0.8, 0.2 + rand() * 0.6) / length : condition === 'burnt' ? 0.6 : 0.85,
            steps = 2,
            path = Array.from({ length: steps + 1 }, (_, i) => at((reachOf * i) / steps)),
            rb = Math.max(0.006, Math.min(r0 * 0.35, 0.012 + length * 0.012));
          tube(trunk, path, rb, condition === 'snag' ? rb * 0.8 : rb * 0.2, 3);
        }
      }
    }
    if (live) {
      // The leader: this year's shoot above the top whorl, two crossed upright blades; a cedar's nods over.
      const h0 = whorls.length ? whorls[whorls.length - 1] : form.crownBase,
        len = Math.max(0.2, H - h0),
        nod = s.noddingLeader ? 0.35 : 0;
      for (const yaw of [0, Math.PI / 2]) {
        const dx = Math.cos(yaw),
          dz = Math.sin(yaw);
        spray(
          canopy,
          (t) => [nod * len * t * t, h0 + len * t, 0],
          dx,
          dz,
          len,
          Math.min(0.25, len * 0.12) + 0.04,
          // Two crossed blades: no upright band of their own (detail 0 draws a spray as detail 1 without it).
          0,
          0,
          h0,
          0,
          0,
          yaw > 0,
        );
      }
    }
  }
  if (live && detail !== 0) deadLimbs(trunk, s, form, detail, shed, halfWidth * reach(0), seed);
  let cut: FrondCut | undefined;
  const lengths: [number, number][] = [],
    // A krummholz shrub's frame as built, before its fit: the lowest and highest of its stem, limbs, hubs, leader and
    // spray outlines, its fronds standing between them; the middle ring takes the near ring's (`FrondPlan.frame`).
    moves = (m: Mesh, k: number) => m === canopy || m.p[k] !== 0,
    frame: readonly [number, number] | undefined =
      s.krummholz && live
        ? (plan?.frame ??
          (() => {
            let low = canopy.low,
              high = canopy.high;
            // Every vertex but the stem's ring on the ground (y exactly 0).
            for (const m of [canopy, trunk])
              for (let k = 1; k < m.p.length; k += 3)
                if (moves(m, k)) {
                  low = Math.min(low, m.p[k]);
                  high = Math.max(high, m.p[k]);
                }
            return [low, high] as const;
          })())
        : undefined;
  if (jobs?.length) {
    const density = plan?.density ?? coniferDensityCap(),
      size = Math.max(frondSize(s, density), plan?.size ?? 0),
      solid = canopy.i.length / 3,
      shape = { positions: canopy.p } as unknown as GeometryData,
      light = crownLightOf(form, shape, H, halfWidth, reach, s.shootClumping, form.whorlSpacing, canopy.low);
    let bottom = canopy.low,
      top = canopy.high;
    for (let k = 1; k < canopy.p.length; k += 3) {
      bottom = Math.min(bottom, canopy.p[k]);
      top = Math.max(top, canopy.p[k]);
    }
    if (frame) [bottom, top] = frame;
    let key = plan?.bands ? plan.bands.over * Math.max(...plan.bands.keys) : plan?.key;
    if (key === undefined) {
      // Beer-Lambert's count: N fronds lying at random, each a triangle of its cut-out's outline (about 0.645 of it
      // needles at the cap, seen at half its area on the mean over directions), give the crown's extinction over its
      // cone's volume.
      // A frond is no longer than its branch's outline (`fronds`): Beer's count takes the mean kite of the fronds as
      // they stand, by outline area. With the species' full size it asked a Swiss stone pine sapling, whose branches
      // are shorter than its 5 to 9 cm needles' fronds, for a fraction of the fronds its crown needs, and 81 times that
      // still left it 0.60 open against Beer's 0.57 (KB-PROCEDURAL-ALPSCROWN1).
      let outline = 0,
        kites = 0;
      for (const j of jobs) {
        const a = 0.88 * j.length * 2 * j.half * (1 + j.upright * 0.8),
          l = Math.min(size, 0.88 * j.length);
        outline += a;
        kites += a * l * l;
      }
      const kite = 0.5 * (1 - FROND_BASE) * SPRAY_HALF * (outline > 0 ? kites / outline : size * size),
        volume = light
          ? ((2 * Math.PI * light.radius[1]) / 3) * light.radius[0] ** 2 * (1 + light.tip + light.tip ** 2)
          : 0,
        count = light ? (2 * light.extinction * volume) / (kite * 0.645) : 0;
      key = ((plan?.over ?? 1) * count) / Math.max(1e-9, outline * OUTLINE_SHARE);
    }
    const keys = fronds(
        canopy,
        jobs,
        size,
        key,
        bottom,
        top,
        seed,
        lengths,
        plan?.boughs ? frondSize(s, density) : Infinity,
        plan?.near,
      ),
      all = new Float64Array(solid + keys.length);
    all.set(keys, solid);
    cut = { keys: all, key, count: keys.length, size, solid };
  }
  // A krummholz shrub rests on the ground and stands its height: its limbs lie on the ground, their outlines and fronds
  // stopping there (`Mesh.floor`), and its upturned tips rise past the stem, so the built shrub is fitted between 2 cm
  // and its height by one vertical scale (the stem's ground ring stays put), which keeps every triangle's winding. With
  // the outlines' sagging edges hanging 0.72 m under the limbs, the fit scaled a mature mountain pine by 0.73 and lifted
  // its limbs 0.55 m off the ground, its lowest frond 0.22 m above its cone's base (KB-PROCEDURAL-ALPSCROWN1). A clamp of the built vertices
  // folded the cards that crossed it. The fit is the shrub's frame's (stem, limbs, hubs, leader and spray outlines),
  // whose fronds stand inside its height: fitted to its fronds too, each ring took its own scale, the middle ring's
  // grown boughs reaching further than the near fronds, and its shoots drew at 0.77 of the near ring's metres an image
  // unit (KB-PROCEDURAL-ALPSCROWN1).
  if (frame) {
    const [low, high] = frame;
    if (high > low) {
      const b = (H - 0.02) / (high - low),
        a = 0.02 - b * low;
      for (const m of [canopy, trunk]) for (let k = 1; k < m.p.length; k += 3) if (moves(m, k)) m.p[k] = a + b * m.p[k];
      // The outline rows the fronds replace bound the crown's cone too (`canopy.low`), at the ground at the lowest.
      canopy.low = Math.max(0.02, a + b * canopy.low);
    }
  }
  if (cut && plan?.bands) cut = bandFronds(canopy, cut, lengths, plan.bands);
  for (const l of lengths) built.push(l);
  const needles = canopy.finish(0.5),
    crown = live
      ? crownLightOf(form, needles, H, halfWidth, reach, s.shootClumping, form.whorlSpacing, canopy.low)
      : undefined;
  const mesh: ConiferMesh = {
    trunk: trunk.finish(),
    canopy: needles,
    form,
    whorls: Object.freeze([...whorls]),
    ...(crown ? { crown } : {}),
    ...(s.deciduous ? { needles: coniferSeasonLeaf(species, form.season).albedo } : {}),
  };
  if (built.length) spraysOf.set(mesh, built);
  if (cut) frondsOf.set(mesh, cut);
  if (canopy.hubs.length) hubsOf.set(mesh, Uint32Array.from(canopy.hubs));
  if (frame) frameOf.set(mesh, frame);
  if (canopy.boughs && canopy.grow.length) tilesOf.set(mesh, boughTiles(needles, canopy.boughs, canopy.grow));
  return mesh;
}

/**
 * Keeps each frond whose key is at most `over` times its class's (`FrondPlan.bands`): the band of its centre's height,
 * and inner or outer by its centre's distance from the axis; its key over its class's (KB-PROCEDURAL-ALPSCROWN1).
 * Every frond is one triangle on three vertices of its own after the rest of the canopy (`fronds`), so the dropped
 * fronds' vertices go with them; `lengths` keeps the fronds kept.
 */
function bandFronds(
  canopy: Mesh,
  cut: FrondCut,
  lengths: [number, number][],
  bands: NonNullable<FrondPlan['bands']>,
): FrondCut {
  const { top, bottom, half, keys: unit, over } = bands,
    I = canopy.i,
    P = canopy.p,
    first = cut.count ? Math.min(I[cut.solid * 3], I[cut.solid * 3 + 1], I[cut.solid * 3 + 2]) : P.length / 3,
    keys: number[] = [],
    inner: number[] = [],
    kept: [number, number][] = [];
  let v = first,
    t = cut.solid * 3;
  for (let f = 0; f < cut.count; f++) {
    const tri = I.slice((cut.solid + f) * 3, (cut.solid + f) * 3 + 3),
      centre = [0, 1, 2].map((c) => (P[tri[0] * 3 + c] + P[tri[1] * 3 + c] + P[tri[2] * 3 + c]) / 3),
      band = Math.min(GAP_BANDS - 1, Math.max(0, Math.floor(((top - centre[1]) / (top - bottom)) * GAP_BANDS))),
      within = Math.hypot(centre[0], centre[2]) < half + 0.5 * lengths[f][0] ? 1 : 0,
      own = unit[2 * band + within],
      k = cut.keys[cut.solid + f];
    if (!(own > 0 && k <= over * own)) continue;
    const base = Math.min(...tri);
    for (let c = 0; c < 3; c++) {
      P.copyWithin((v + c) * 3, (base + c) * 3, (base + c) * 3 + 3);
      canopy.uv.copyWithin((v + c) * 2, (base + c) * 2, (base + c) * 2 + 2);
      canopy.bend.copyWithin((v + c) * 3, (base + c) * 3, (base + c) * 3 + 3);
    }
    for (let c = 0; c < 3; c++) I[t++] = v + tri[c] - base;
    v += 3;
    keys.push(k / own);
    inner.push(within);
    kept.push(lengths[f]);
  }
  I.length = t;
  P.length = v * 3;
  canopy.uv.length = v * 2;
  canopy.bend.length = v * 3;
  lengths.length = 0;
  for (const l of kept) lengths.push(l);
  const all = new Float64Array(cut.solid + keys.length),
    classes = new Uint8Array(cut.solid + keys.length);
  all.set(keys, cut.solid);
  classes.set(inner, cut.solid);
  return { ...cut, keys: all, key: over, count: keys.length, inner: classes };
}

/** An RGBA8 image, rows top to bottom. */
export interface ConiferImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** Options of {@link generateConiferImposter}. */
export interface ConiferImposterOptions {
  /** Image side in pixels, a power of two from 32 to 1024. The cut-out takes the left half. Default 256. */
  readonly size?: number;
  /** Needle albedo, linear RGB. Default the species' needles when made from a species, else a mid conifer green. */
  readonly needles?: readonly [number, number, number];
  /** Bark albedo, linear RGB. Default a grey brown. */
  readonly bark?: readonly [number, number, number];
  /** Vertical cards, 2 to 6, evenly turned. Default 3. */
  readonly cards?: number;
  /**
   * Bake a tangent-space normal map of the near tree's shading normals as seen side on (glTF: red along the card's u,
   * green up, blue out of the card's front), flat over the right half. Each texel's length is the mean resultant length
   * of the unit normals it averages (1 where they agree), read by Scatter `textures.bakedNormals`. Default true.
   */
  readonly normals?: boolean;
  /**
   * Cut the sprays into needle shoots: the right half of the image holds the cut-out (`sprayRegion`) above a solid
   * strip (`solidUv`), and the imposter's silhouette is baked through the same cut-out, so every level shows the same
   * crown. The mesh's canopy uvs must be `generateConiferMesh`'s (along the spray, across it). Default true for a
   * `generateConiferMesh` result (a mesh with a `form`), else false: solid sprays and a solid right half.
   */
  readonly cutout?: boolean;
  /**
   * With `cutout`: the shoots' density (`sprayThreshold` of the cut-out; 1 the reference layout, higher longer and fuller
   * shoots). `coniferLevels` derives it per tree from the crown's gap. Default 1.
   */
  readonly density?: number;
  /**
   * Draw the whole crown on every card, for cards drawn view-blended (Scatter `textures.blendCards`, Jakulin 2000):
   * each card then shows the crown as seen across it, and the draw weights each card by how squarely the eye sees it.
   * Without it each card holds only the needles within pi / (2 cards) of its plane (a billboard cloud's wedge), and a
   * card seen edge on draws the needles along the line of sight as a line (KB-PROCEDURAL-CONIFERDENSE1). Default false.
   */
  readonly whole?: boolean;
}

/** The far level of a conifer: crossed cards, their uvs and the cut-out image they sample. */
export interface ConiferImposter {
  /**
   * The cards standing on y = 0, one winding each, its front toward the card's normal: draw them double sided, and the
   * back face shades with the flipped normal (core's double-sided draw).
   */
  readonly geometry: GeometryData;
  /**
   * sRGB colour with alpha coverage: the tree's silhouette in the left half; in the right, the needle colour, as the
   * spray cut-out above a solid strip (`cutout`) or solid throughout.
   */
  readonly image: ConiferImage;
  /** The cards' normal map (`normals`, default on): the crown's shading normals in the left half, flat in the right. */
  readonly normal?: ConiferImage;
  /** The uv of the solid needle colour: give it to every vertex of a part that shares this image and draws whole. */
  readonly solidUv: readonly [number, number];
  /**
   * With `cutout`: where the spray cut-out lies, [u0, v0, u1, v1], the spray flat in it (along it downward from the
   * stem, across it from edge to edge at its widest). `coniferLevels` maps the nearer rings' uvs into it.
   */
  readonly sprayRegion?: readonly [number, number, number, number];
  /** Share of the cut-out's pixels the tree covers. */
  readonly coverage: number;
}

const toSrgb = (c: number) => {
  const v = Math.min(1, Math.max(0, c));
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
};

/**
 * Bakes a conifer mesh into an imposter: its silhouette seen side on, drawn into the left half of an RGBA image with
 * a z-buffer (needle and bark albedo, darkened with depth into the crown as an occlusion term), and `cards` vertical
 * quads through the trunk axis that sample it. The right half holds the needle colour solid, so nearer levels drawn
 * with the same image (scatter `textures`) point every vertex at {@link ConiferImposter.solidUv}.
 * @throws RangeError for a bad size or card count, or a mesh with no triangles.
 */
export function generateConiferImposter(
  mesh: {
    readonly trunk: GeometryData;
    readonly canopy: GeometryData;
    readonly form?: ConiferForm;
    readonly needles?: readonly [number, number, number];
  },
  options: ConiferImposterOptions = {},
): ConiferImposter {
  const size = options.size ?? 256,
    cards = options.cards ?? 3,
    baked = options.normals ?? true,
    cut = options.cutout ?? mesh.form !== undefined,
    whole = options.whole ?? false;
  if (!(Number.isInteger(Math.log2(size)) && size >= 32 && size <= 1024))
    throw new RangeError('size must be a power of two from 32 to 1024.');
  if (!(Number.isInteger(cards) && cards >= 2 && cards <= 6)) throw new RangeError('cards must be 2 to 6.');
  if (!(options.density === undefined || options.density > 0)) throw new RangeError('density must be above 0.');
  const species = mesh.form ? CONIFER_SPECIES[mesh.form.species] : undefined,
    needles = options.needles ?? mesh.needles ?? species?.needles ?? [0.04, 0.13, 0.06],
    bark = options.bark ?? species?.bark ?? [0.2, 0.15, 0.1];
  let R = 0,
    top = 0;
  for (const g of [mesh.trunk, mesh.canopy])
    for (let k = 0; k < g.positions.length; k += 3) {
      R = Math.max(R, Math.hypot(g.positions[k], g.positions[k + 2]));
      top = Math.max(top, g.positions[k + 1]);
    }
  if (!(R > 0 && top > 0) || mesh.trunk.indices.length + mesh.canopy.indices.length === 0)
    throw new RangeError('The imposter needs a mesh with triangles.');
  const W = size / 2,
    Hh = size,
    // With the cut-out the right half's rows hold the sprays (along them downward, across them rightward), then an
    // empty sixteenth, so no mip joins the sprays' tips to the solid strip below it.
    sprayRows = Math.floor((size * 13) / 16),
    solidRow = (size * 14) / 16,
    spray = cut ? sprayImage(W, sprayRows, options.density ?? 1) : undefined,
    // Samples a texel's side: through the cut-out a texel is covered by the majority of 2 x 2 samples, so the strokes
    // finer than a texel leave their share of it and no speckle.
    S = cut ? 2 : 1,
    SW = W * S,
    SH = Hh * S,
    depth = new Float32Array(SW * SH).fill(-Infinity),
    color = new Float32Array(SW * SH * 3),
    // Each sample's shading normal as the near tree shows it to a viewer on +z (the bake's u is +x, up +y, front +z).
    shading = new Float32Array(SW * SH * 3),
    toX = (x: number) => ((x + R) / (2 * R)) * SW,
    toY = (y: number) => (1 - y / top) * SH,
    wedge = Math.sin(Math.PI / (2 * cards)) + 1e-9;
  for (const [g, albedo] of [
    [mesh.trunk, bark],
    [mesh.canopy, needles],
  ] as const) {
    const P = g.positions,
      I = g.indices,
      N = g.normals,
      U = spray && g === mesh.canopy ? g.uvs : undefined;
    for (let t = 0; t < I.length; t += 3) {
      const ax = toX(P[I[t] * 3]),
        ay = toY(P[I[t] * 3 + 1]),
        az = P[I[t] * 3 + 2],
        bx = toX(P[I[t + 1] * 3]),
        by = toY(P[I[t + 1] * 3 + 1]),
        bz = P[I[t + 1] * 3 + 2],
        cx = toX(P[I[t + 2] * 3]),
        cy = toY(P[I[t + 2] * 3 + 1]),
        cz = P[I[t + 2] * 3 + 2],
        area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-12) continue;
      // A billboard cloud draws each element on one card (Decoret, Durand, Sillion and Dorsey, "Billboard Clouds for
      // Extreme Model Simplification", SIGGRAPH 2003; Fuhrmann, Mantler and Umlauf, "Extreme Model Simplification for
      // Forest Rendering", NPH 2005): the cards share one image, so it holds the needles within pi / (2 cards) of the
      // card's plane about the axis, the wedge that card stands for. Each card then carries a third of the crown's
      // optical depth, and drawn as coverage the cards pass light independently, so together they keep the crown's
      // gap, 1 - e^-t from three of 1 - e^-t/3 (Beer). With the whole crown on every card a far crown drew three
      // (KB-PROCEDURAL-CONIFERDENSE1). The trunk, on the axis, stays whole.
      // With `whole` every card shows every needle: the draw blends the cards by view (Scatter `textures.blendCards`).
      if (g === mesh.canopy && !whole) {
        const mx = P[I[t] * 3] + P[I[t + 1] * 3] + P[I[t + 2] * 3],
          mz = az + bz + cz;
        if (Math.abs(mz) > Math.hypot(mx, mz) * wedge) continue;
      }
      // Seen from +z, a back face shades with its normal flipped, as a double-sided draw does: its front is where
      // cross(b - a, c - a) points. Image rows run down, so a front face toward +z has a negative area here.
      const facing = area < 0 ? 1 : -1,
        // A needle shades as Scatter's crownLight shows it from either side (`scatterCrownSide`): its stored normal is
        // the blend of its face and the way out of its mass, and it shades with the face it shows (`seen`, toward +z)
        // blended with that way out, the stored normal mirrored about the face, as the broadleaf bake does
        // (KB-PROCEDURAL-BAKEBACK1). Flipping the stored normal leaned every needle seen from behind into its mass:
        // the far cards' n . l fell to 0.41 where the near ring's is 0.61 (KB-PROCEDURAL-CONIFERBAKEBACK1).
        seen = g === mesh.canopy ? faceToward(P, I[t], I[t + 1], I[t + 2]) : undefined,
        x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
        x1 = Math.min(SW - 1, Math.ceil(Math.max(ax, bx, cx))),
        y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))),
        y1 = Math.min(SH - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5,
            py = y + 0.5,
            w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area,
            w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area,
            w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const z = w0 * az + w1 * bz + w2 * cz,
            o = y * SW + x;
          if (z <= depth[o]) continue;
          if (U) {
            // The drawn cut-out's nearest texel under this sample, by the uvs the nearer rings take.
            let along = 0,
              across = 0;
            for (let j = 0; j < 3; j++) {
              const v = I[t + j],
                w = j === 0 ? w0 : j === 1 ? w1 : w2;
              along += w * U[v * 2];
              across += w * sprayAcross(U[v * 2], U[v * 2 + 1]);
            }
            const sx = Math.round(Math.min(1, Math.max(0, across)) * (W - 1)),
              sy = Math.round(Math.min(1, Math.max(0, along)) * (sprayRows - 1));
            if (spray![sy * W + sx] < 128) continue;
          }
          depth[o] = z;
          // Occlusion: the front of the crown full, the far side seen through gaps darker.
          const shade = 0.45 + 0.55 * Math.min(1, Math.max(0, (z + R) / (2 * R)) * 1.3);
          color[o * 3] = albedo[0] * shade;
          color[o * 3 + 1] = albedo[1] * shade;
          color[o * 3 + 2] = albedo[2] * shade;
          // A unit normal per sample: the texel's mean of them keeps their spread as its length (below).
          let len = 0;
          for (let j = 0; j < 3; j++) {
            shading[o * 3 + j] = w0 * N[I[t] * 3 + j] + w1 * N[I[t + 1] * 3 + j] + w2 * N[I[t + 2] * 3 + j];
            len += shading[o * 3 + j] ** 2;
          }
          if (seen && len > 0) {
            const m = [shading[o * 3], shading[o * 3 + 1], shading[o * 3 + 2]],
              ms = m[0] * seen[0] + m[1] * seen[1] + m[2] * seen[2],
              side = ms >= 0 ? 1 : -1,
              d = (2 * side * ms) / len;
            len = 0;
            for (let j = 0; j < 3; j++) {
              shading[o * 3 + j] = seen[j] + d * m[j] - side * seen[j];
              len += shading[o * 3 + j] ** 2;
            }
            if (len <= 1e-6) for (let j = 0; j < 3; j++) shading[o * 3 + j] = seen[j];
            len = len > 1e-6 ? 1 / Math.sqrt(len) : 1;
          } else len = len > 0 ? facing / Math.sqrt(len) : 0;
          for (let j = 0; j < 3; j++) shading[o * 3 + j] *= len;
        }
    }
  }
  const share = S > 1 ? resolveSamples(S, W, Hh, depth, color, shading) : undefined;
  const data = new Uint8Array(size * size * 4),
    nd = baked ? new Uint8Array(size * size * 4) : undefined,
    mean = [0, 0, 0];
  let all = 0;
  for (let k = 0; k < W * Hh; k++)
    if (depth[k] > -Infinity) {
      all++;
      for (let j = 0; j < 3; j++) mean[j] += shading[k * 3 + j];
    }
  let covered = 0;
  for (let y = 0; y < Hh; y++)
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      // The normal map: flat on the solid half; a texel off the silhouette takes the crown's mean, so mips blend no
      // foreign normal into its edge. Green is up (glTF): image rows run down. The stored length is the mean resultant
      // length r of the unit normals the texel averages (1 where they agree), as the broadleaf bake keeps it, so the
      // spread reaches the draw as roughness (Scatter `textures.bakedNormals`; Toksvig 2005).
      if (nd) {
        const k = y * W + x,
          hit = x < W && depth[k] > -Infinity,
          w = x >= W ? [0, 0, 1] : hit ? [shading[k * 3], shading[k * 3 + 1], shading[k * 3 + 2]] : mean,
          r = Math.min(1, Math.hypot(w[0], w[1], w[2]) / (x >= W || hit ? 1 : Math.max(1, all))),
          z = Math.max(0, w[2]),
          l = Math.hypot(w[0], w[1], z),
          n = l > 0 ? [(w[0] / l) * r, (w[1] / l) * r, (z / l) * r] : [0, 0, 1];
        nd[o] = Math.round((n[0] * 0.5 + 0.5) * 255);
        nd[o + 1] = Math.round((n[1] * 0.5 + 0.5) * 255);
        nd[o + 2] = Math.round((n[2] * 0.5 + 0.5) * 255);
        nd[o + 3] = 255;
      }
      if (x >= W) {
        data[o] = toSrgb(needles[0]);
        data[o + 1] = toSrgb(needles[1]);
        data[o + 2] = toSrgb(needles[2]);
        data[o + 3] = !spray || y >= solidRow ? 255 : y < sprayRows ? spray[y * W + x - W] : 0;
        continue;
      }
      const k = y * W + x;
      if (depth[k] > -Infinity) {
        const a = share ? share[k] : 1;
        covered += a;
        data[o] = toSrgb(color[k * 3]);
        data[o + 1] = toSrgb(color[k * 3 + 1]);
        data[o + 2] = toSrgb(color[k * 3 + 2]);
        data[o + 3] = Math.round(a * 255);
      } else {
        // Uncovered texels take the needle colour, so mip levels blend no dark fringe into the cut-out's edge.
        data[o] = toSrgb(needles[0] * 0.7);
        data[o + 1] = toSrgb(needles[1] * 0.7);
        data[o + 2] = toSrgb(needles[2] * 0.7);
      }
    }
  const p: number[] = [],
    uv: number[] = [],
    idx: number[] = [],
    normals: number[] = [],
    rows = 6,
    inset = 0.5 / size;
  for (let c = 0; c < cards; c++) {
    const a = (c / cards) * Math.PI,
      ux = Math.cos(a),
      uz = Math.sin(a),
      first = p.length / 3;
    for (let r = 0; r <= rows; r++)
      for (const side of [-1, 1]) {
        const y = (top * r) / rows;
        p.push(ux * R * side, y, uz * R * side);
        uv.push(side < 0 ? inset : 0.5 - inset, 1 - r / rows);
      }
    // One winding, its front u x up = (-sin a, 0, cos a), the card's normal: (a0 b0 a1) and (a1 b0 b1) turn
    // counter-clockwise seen from there. Until 2026-11-29 each card carried both windings with normals out from the
    // axis, in the card's own plane: no winding's front faced them, and a double-sided draw lit one side of every card
    // with them turned inward (KB-PROCEDURAL-WINDING2). The crown's own shading comes from the normal map, which a
    // tangent frame turns the same way in the world from either side.
    for (let r = 0; r < rows; r++) {
      const a0 = first + r * 2,
        b0 = a0 + 1,
        a1 = a0 + 2,
        b1 = a0 + 3;
      idx.push(a0, b0, a1, a1, b0, b1);
    }
    for (let r = 0; r <= rows * 2 + 1; r++) normals.push(-uz, 0, ux);
  }
  return {
    geometry: geometryData(p, normals, uv, idx),
    image: { width: size, height: size, data },
    ...(nd ? { normal: { width: size, height: size, data: nd } } : {}),
    solidUv: [0.75, cut ? 15 / 16 : 0.5],
    ...(cut
      ? { sprayRegion: [0.5 + inset, inset, 1 - inset, sprayRows / size - inset] as [number, number, number, number] }
      : {}),
    coverage: covered / (W * Hh),
  };
}

// Brings the bake's S x S samples a texel down to the first W x H entries, in place: a texel any sample covers takes
// their nearest depth and mean colour and normal, and its share of covered samples is its alpha (returned), so the far
// cards keep the partial coverage of shoots finer than a texel (KB-PROCEDURAL-CONIFERDENSE1). A texel held when most
// of its samples were covered drew the crown's inside solid: three spray layers cover a sample nine times in ten.
// Texel (x, y) is written at y W + x, never past the first sample read for it or for any later texel.
function resolveSamples(
  S: number,
  W: number,
  H: number,
  depth: Float32Array,
  color: Float32Array,
  shading: Float32Array,
): Float32Array {
  const sum = [0, 0, 0, 0, 0, 0],
    share = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let n = 0,
        z = -Infinity;
      sum.fill(0);
      for (let j = 0; j < S; j++)
        for (let i = 0; i < S; i++) {
          const k = (y * S + j) * W * S + x * S + i;
          if (depth[k] === -Infinity) continue;
          n++;
          z = Math.max(z, depth[k]);
          for (let c = 0; c < 3; c++) {
            sum[c] += color[k * 3 + c];
            sum[c + 3] += shading[k * 3 + c];
          }
        }
      const o = y * W + x,
        held = n > 0;
      share[o] = n / (S * S);
      depth[o] = held ? z : -Infinity;
      for (let c = 0; c < 3; c++) {
        color[o * 3 + c] = held ? sum[c] / n : 0;
        shading[o * 3 + c] = held ? sum[c + 3] / n : 0;
      }
    }
  return share;
}

/** Options of {@link coniferLevels}. */
export interface ConiferLevelsOptions extends Omit<ConiferMeshOptions, 'detail'> {
  /** Imposter image side. Default 256. */
  readonly imposterSize?: number;
  /**
   * Needle-shoot cut-out on the near and middle sprays and in the imposter (see
   * {@link ConiferImposterOptions.cutout}). Default true; false draws solid sprays.
   */
  readonly cutout?: boolean;
}

/**
 * How a live tree's sprays meet its crown (KB-PROCEDURAL-CROWNGAP1): the side gap of its cone, seen level, against the gap
 * Beer-Lambert gives with its STAR and needle density (`crown.extinction`).
 */
export interface ConiferSprays {
  /** Beer-Lambert's gap through the crown's cone. */
  readonly beer: number;
  /** The near ring's gap as drawn, and the middle ring's. */
  readonly gap: readonly [number, number];
  /**
   * The cut-out's shoot density: its cap for the imposter's size (`coniferDensityCap`), where the sky between shoots
   * narrows to a texel (1 is the layout drawn before densities were solved).
   */
  readonly density: number;
  /**
   * The middle ring's copies of the cut-out's repeating tile across and along the whole cut-out (scatter
   * `textures.outline`, KB-PROCEDURAL-SHOOTSCALE3): the median bough's growth over its near frond in tiles, so the
   * boughs draw their shoots at the near ring's scale inside the cut-out's outline read once.
   */
  readonly copies: readonly [number, number];
  /** The near and middle sprays' width over the species': both 1, their fronds and boughs counted instead. */
  readonly breadth: readonly [number, number];
  /**
   * The middle ring's boughs (KB-PROCEDURAL-MIDPLATES1): the near ring's fronds grown to the ring's triangles and drawn
   * through the same needle cut-out (never solid), as many as leave its cone the near ring's gap, the middle ring under 2,000 triangles and a third of the near's.
   */
  readonly boughs: number;
  /**
   * The near ring's fronds (KB-PROCEDURAL-SHOOTSCALE1): flat second-order shoots of the species' size in metres, as many
   * as leave its cone Beer-Lambert's gap.
   */
  readonly fronds: number;
}

/** The three LOD rings of a conifer for scatter: near and middle meshes and the imposter (live trees). */
export interface ConiferLevels {
  readonly form: ConiferForm;
  /** Stem per ring: near, middle, far (a live tree's far stem is in the imposter: one degenerate triangle). */
  readonly trunk: readonly [GeometryData, GeometryData, GeometryData];
  /** Needles per ring: near, middle, imposter cards; empty on dead trees. */
  readonly canopy: readonly [GeometryData, GeometryData, GeometryData];
  /** Scatter `crownLight` of the canopy rings, the near mesh's (see {@link ConiferCrownLight}); undefined on dead trees. */
  readonly crown?: ConiferCrownLight;
  /** Scatter `textures` of the canopy rings: uvs per ring and the imposter image (undefined on dead trees). */
  readonly textures?: {
    readonly uvs: readonly [Float32Array, Float32Array, Float32Array];
    readonly baseColor: ConiferImage;
    /** The imposter cards' normal map, flat where the nearer rings sample it. */
    readonly normal?: ConiferImage;
    readonly alphaCutoff: number;
    /**
     * With the cut-out, scatter's `textures.alphaCoverage` per ring: the near and middle sprays draw the cut-out's alpha
     * as coverage (alpha to coverage, a hashed test on one sample, box-filtered mips), so the gaps between shoots fade
     * into partial coverage with distance instead of breaking into single pixels; the imposter's cards draw theirs as
     * coverage too, each texel's alpha its share of covered samples, so three wedges of a third of the optical depth
     * pass light as the crown does (KB-PROCEDURAL-CONIFERDENSE1). [true, true, true].
     */
    readonly alphaCoverage?: readonly [boolean, boolean, boolean];
    /**
     * With the cut-out on a live tree, scatter's `textures.repeat`: the middle ring's boughs repeat a seamless tile of
     * the spray cut-out (its twig axis and two ranks of shoots, inside `sprayRegion`), their uvs in copies of it, so a
     * bough grown g times the species' frond draws its shoots life size instead of g times, with no empty corners
     * between copies (KB-PROCEDURAL-SHOOTSCALE3).
     */
    readonly repeat?: readonly [undefined, readonly [number, number, number, number], undefined];
    /**
     * With `repeat`, scatter's `textures.outline`: the cut-out's outline (`sprayOutline`) in a second square below the
     * imposter's, read once over each bough's `copies` of the tile, so a bough keeps its spray's ragged outline while
     * its shoots repeat life size (KB-PROCEDURAL-SHOOTSCALE3). The image and normal map are then twice as tall.
     */
    readonly outline?: readonly [
      undefined,
      { readonly region: readonly [number, number, number, number]; readonly copies: readonly [number, number] },
      undefined,
    ];
    /**
     * With the imposter's normal map: [false, false, true], the far cards' map holds the near tree's shading normals
     * baked about each card's plane (scatter's `textures.bakedNormals`), so with the crown light they bend the face as
     * drawn. Bent through the crown blend the near sprays take, 55 percent of a far Douglas-fir's pixels shaded facing
     * away (n . v -0.06 against the near ring's 0.56; KB-PROCEDURAL-BOARDSPEC1).
     */
    readonly bakedNormals?: readonly [boolean, boolean, boolean];
    /**
     * [0, 0, 4] on a live tree: scatter's `textures.blendCards`, the far ring's four cards each carrying the whole
     * crown (`generateConiferImposter`'s `whole`), blended by view (Jakulin 2000), so the far crown keeps the near
     * crown's cover from every side: 0.96 to 1.08 of it at views 0 to 60 degrees about the axis, where three wedge cards
     * held 0.71 to 0.98 and drew the edge-on card's needles as a line (KB-PROCEDURAL-CONIFERDENSE1).
     */
    readonly blendCards?: readonly [number, number, number];
  };
  /** A live tree's crown gap and the spray density and width solved for it. */
  readonly sprays?: ConiferSprays;
  /**
   * A live tree's shoots as its near ring draws them, in metres: the sky between neighbouring shoots (`sprayShootGap`
   * at the cut-out's density, on each frond's own scale), the median over the near fronds by area. Its
   * shoots show as shoots only while this holds a pixel, so it is the near ring's end in scatter's screen-space rings
   * (`lodSize[0]` with `lodPixels` 1: past it a spray's cut-out is finer than a pixel and draws as an even veil, the
   * crown's gap spread over the spray instead of between its branches). Undefined on dead trees and without the cut-out.
   */
  readonly shoot?: number;
}

/**
 * A conifer's three scatter LOD rings: near (detail 2), middle (detail 1) and, for a live tree, the imposter of the
 * near mesh with the canopy's maps (its needle colour comes from the image, so draw the canopy part white). Dead trees
 * draw their stem at detail 0 in the far ring.
 */
export function coniferLevels(species: ConiferSpecies, options: ConiferLevelsOptions = {}): ConiferLevels {
  const { imposterSize, cutout, ...rest } = options;
  let near = generateConiferMesh(species, { ...rest, detail: 2 }),
    middle = generateConiferMesh(species, { ...rest, detail: 1 });
  if (near.canopy.indices.length === 0) {
    const far = generateConiferMesh(species, { ...rest, detail: 0 });
    return {
      form: near.form,
      trunk: [near.trunk, middle.trunk, far.trunk],
      canopy: [near.canopy, middle.canopy, far.canopy],
    };
  }
  const size = imposterSize ?? 256,
    cut = cutout ?? true,
    // The crown the sprays are solved in: the species mesh's own cone, kept as the widened sprays' crown.
    crown = near.crown,
    fit = crown && fitSprays(species, rest, near, size, cut);
  if (fit) [near, middle] = [fit.near, fit.middle];
  const imp = generateConiferImposter(near, {
      ...(imposterSize === undefined ? {} : { size: imposterSize }),
      ...(cutout === undefined ? {} : { cutout }),
      ...(fit ? { density: fit.sprays.density } : {}),
      // Four whole-crown cards, view-blended: the far crown's cover over the near crown's at views 0 to 60 degrees about
      // the axis is 0.96 to 1.08 (Douglas and grand fir, white pine, larch); three cards dip to 0.87 midway between two,
      // where both show cos 30 of the crown's width (.lane measurement, KB-PROCEDURAL-CONIFERDENSE1).
      cards: 4,
      whole: true,
    }),
    // The middle ring's boughs repeat the cut-out's tile inside its outline (KB-PROCEDURAL-SHOOTSCALE3): the image
    // grows a second square below, the outline in its right half's rows where the cut-out sits in the first, so every
    // v of the first halves.
    tiles = fit && imp.sprayRegion ? tilesOf.get(fit.middle) : undefined,
    grown = tiles && fit ? outlinedImage(imp, size, fit.sprays.density) : undefined,
    k = grown ? 0.5 : 1,
    halve = (r: readonly [number, number, number, number]): [number, number, number, number] => [
      r[0],
      r[1] * k,
      r[2],
      r[3] * k,
    ],
    region = imp.sprayRegion && halve(imp.sprayRegion),
    // A nearer ring's uvs in the shared image: its mesh uvs (along, across) on the spray cut-out (solid without one).
    sprays = (g: GeometryData) => {
      if (tiles && g === middle.canopy) return Float32Array.from(tiles.uv);
      const u = new Float32Array((g.positions.length / 3) * 2);
      for (let k2 = 0; k2 < u.length; k2 += 2) {
        const across = sprayAcross(g.uvs[k2], g.uvs[k2 + 1]);
        u[k2] = region ? region[0] + across * (region[2] - region[0]) : imp.solidUv[0];
        u[k2 + 1] = region ? region[1] + g.uvs[k2] * (region[3] - region[1]) : imp.solidUv[1] * k;
      }
      // The near ring draws its whorls' hubs solid, one point in the cut-out's hub (as the middle ring's, `boughTiles`):
      // they show no shoots, so they have no shoot scale. Mapped at their own size they drew the solid hub at up to 1.8
      // times the fronds' metres an image unit, and in a sparse sapling, whose hub triangles outnumber its fronds, the
      // near ring's median scale was a hub's (KB-PROCEDURAL-ALPSCROWN1).
      const hubs = g === near.canopy && region ? hubsOf.get(near) : undefined;
      if (hubs && region)
        for (const v of hubs) {
          u[v * 2] = region[0] + 0.5 * (region[2] - region[0]);
          u[v * 2 + 1] = region[1] + (FROND_BASE / 2) * (region[3] - region[1]);
        }
      return u;
    },
    far = grown ? imp.geometry.uvs.map((v, i) => (i & 1 ? v * k : v)) : imp.geometry.uvs,
    none = geometryData(
      [0, 0, 0, 0, 0.001, 0, 0.001, 0, 0],
      [0, 1, 0, 0, 1, 0, 0, 1, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 1, 2],
    );
  return {
    form: near.form,
    trunk: [near.trunk, middle.trunk, none],
    canopy: [near.canopy, middle.canopy, imp.geometry],
    ...(crown ? { crown } : {}),
    textures: {
      uvs: [sprays(near.canopy), sprays(middle.canopy), far],
      baseColor: grown?.image ?? imp.image,
      ...(imp.normal ? { normal: grown?.normal ?? imp.normal, bakedNormals: [false, false, true] as const } : {}),
      alphaCutoff: 0.5,
      blendCards: [0, 0, 4] as const,
      ...(region
        ? {
            alphaCoverage: [true, true, true] as const,
            ...(tiles && grown
              ? {
                  repeat: [undefined, tileRegion(region), undefined] as const,
                  outline: [undefined, { region: grown.outline, copies: tiles.copies }, undefined] as const,
                }
              : {}),
          }
        : {}),
    },
    ...(fit ? { sprays: fit.sprays } : {}),
    ...(fit && imp.sprayRegion ? { shoot: shootSize(near, fit.sprays.density) } : {}),
  };
}

// The imposter's image and normal map with a second square below (KB-PROCEDURAL-SHOOTSCALE3): its right half's rows
// hold the cut-out's outline at `density` (`sprayOutline`, alpha only, the needle colour of the cut-out texel above
// it), the rest empty and flat, so scatter's `textures.outline` reads a bough's ragged outline once over its repeat.
function outlinedImage(
  imp: ConiferImposter,
  size: number,
  density: number,
): { image: ConiferImage; normal?: ConiferImage; outline: [number, number, number, number] } {
  const W = size / 2,
    rows = Math.floor((size * 13) / 16),
    mask = sprayOutline(W, rows, density),
    data = new Uint8Array(size * size * 8);
  data.set(imp.image.data);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const o = ((size + y) * size + x) * 4,
        from = (Math.min(y, rows - 1) * size + Math.max(x, W)) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = imp.image.data[from + c];
      data[o + 3] = x >= W && y < rows ? mask[y * W + x - W] : 0;
    }
  let normal: ConiferImage | undefined;
  if (imp.normal) {
    const nd = new Uint8Array(size * size * 8);
    nd.set(imp.normal.data);
    for (let o = size * size * 4; o < nd.length; o += 4) nd.set([128, 128, 255, 255], o);
    normal = { width: size, height: size * 2, data: nd };
  }
  const iu = 0.5 / size,
    iv = 0.5 / (2 * size);
  return {
    image: { width: size, height: size * 2, data },
    ...(normal ? { normal } : {}),
    outline: [0.5 + iu, 0.5 + iv, 1 - iu, (size + rows) / (2 * size) - iv],
  };
}

// The cut-out's repeating tile (`SPRAY_TILE`) in the image, from the cut-out's region there.
const tileRegion = (r: readonly [number, number, number, number]): [number, number, number, number] => [
  r[0] + SPRAY_TILE[0] * (r[2] - r[0]),
  r[1] + SPRAY_TILE[1] * (r[3] - r[1]),
  r[0] + SPRAY_TILE[2] * (r[2] - r[0]),
  r[1] + SPRAY_TILE[3] * (r[3] - r[1]),
];

// The near ring's shoot gap in metres (ConiferLevels.shoot): each frond's cut-out gap on its own scale, the median by
// frond area (length x widest half width), so half the crown's needles still show their shoots where it holds a pixel.
function shootSize(mesh: ConiferMesh, density: number): number {
  const gap = Math.max(0, sprayShootGap(density)),
    rows = (spraysOf.get(mesh) ?? []).map(([length, half]) => [gap * sprayShootScale(length, half), length * half]);
  rows.sort((a, b) => a[0] - b[0]);
  const total = rows.reduce((sum, r) => sum + r[1], 0);
  let sum = 0;
  for (const [size, area] of rows) if ((sum += area) >= total / 2) return size;
  return 0;
}

/**
 * The most shoot density a conifer's needle cut-out draws in an imposter image `size` texels square (default 256): where
 * the sky between neighbouring shoots narrows to one texel's extent across it, so denser shoots would close into a filled
 * leaf (KB-PROCEDURAL-CROWNGAP1). 1.068 at 256, 0.93 at 128, 1.13 at 512 in the near fronds' triangle outline
 * (KB-PROCEDURAL-SHOOTSCALE1). The near ring's fronds draw at it; their count meets the crown's gap.
 * @throws RangeError for a size that is not a power of two from 32 to 1024.
 */
export function coniferDensityCap(size = 256): number {
  if (!(Number.isInteger(Math.log2(size)) && size >= 32 && size <= 1024))
    throw new RangeError('size must be a power of two from 32 to 1024.');
  return sprayDensityCap(size / 2, Math.floor((size * 13) / 16));
}

// The near ring's fronds stay life size: no triangle budget grows them (KB-PROCEDURAL-SHOOTSCALE2). Derived in
// docs/limits.md: life-size fronds cost 2,620 to 68,482 triangles a tree, and the ring ends where its shoots' sky
// falls under a pixel, so a frame's near ring is at most about 288,000 triangles on a 2160-row 45 degree frame.
const NEAR_TRIANGLES = Infinity,
  // The most fronds a near ring builds while it looks for its gap: a crown its outlines cannot close stops there
  // (KB-PROCEDURAL-FRONDSATURATE1; docs/limits.md).
  MOST_FRONDS = 300_000,
  // The middle ring's, stem and boughs (docs/limits.md: about 1,000 to 2,000).
  MIDDLE_TRIANGLES = 2000;

// Solves a ring's fronds against a gap (KB-PROCEDURAL-SHOOTSCALE1): `over` times Beer-Lambert's count of randomly lying
// fronds, more while even all of them leave the crown too open, cut at the least key whose gap is `target`. Where that
// count passes `budget` triangles (with the ring's stem and hub) the fronds grow, their count falling about as their
// area grows, until it fits; with no budget the first pass stands.
function fitFronds(
  build: (plan: FrondPlan) => ConiferMesh,
  gapOf: (mesh: ConiferMesh) => CrownGap,
  target: (gap: CrownGap) => number,
  budget: number,
  density: number,
  start = 0,
  // The near ring's cone, its fronds then solved band by band (`fitBands`).
  cone?: GapCone,
): { mesh: ConiferMesh; gap: CrownGap; key: number; size: number } {
  let size = start,
    last: [number, number] | undefined,
    all: ConiferMesh,
    gap: CrownGap,
    key: number,
    // The pass within budget, or cut to it, whose gap came closest: the passes need not close in on the target when
    // grown boughs no longer cover more (a mature Norway spruce's middle ring grew them to 41 m and ended on a pass
    // that left 0.47 open against a target of 0.15; KB-PROCEDURAL-FRONDSATURATE1).
    best: { key: number; size: number; gap: CrownGap; open: number } | undefined,
    spent = false;
  for (let pass = 0; ; pass++) {
    let over = 3,
      reached = Infinity;
    all = build({ density, over, size });
    gap = gapOf(all);
    while (gap.densityFor(target(gap)) === Infinity && over < 81) {
      // A crown denser than its spray outlines can close (an old Norway spruce: Beer's gap 0.08, the outlines' 0.12)
      // stops once three times the fronds close under 1 percent more of it: it tripled to 81 times Beer's count
      // and kept them all, 2.4 million fronds and a minute a tree (KB-PROCEDURAL-FRONDSATURATE1). Nor does it triple past
      // MOST_FRONDS.
      const now = gap.at(frondsOf.get(all)!.key);
      if (reached - now < 0.01 || frondsOf.get(all)!.count * 3 > MOST_FRONDS) break;
      reached = now;
      over *= 3;
      all = build({ density, over, size });
      gap = gapOf(all);
    }
    const cut = frondsOf.get(all)!;
    let want = gap.densityFor(target(gap));
    const beyond = want === Infinity;
    if (beyond) {
      // Out of reach: the fewest fronds whose gap is within 1 percent of all of them.
      const floor = gap.at(cut.key) + 0.01;
      let lo = 0,
        hi = cut.key;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (gap.at(mid) <= floor) hi = mid;
        else lo = mid;
      }
      want = hi;
    }
    key = Math.min(cut.key, want);
    if (!beyond) {
      // The least key that closes the crown to the target overshoots it by up to one frond: with few, large boughs (a
      // mountain pine sapling's middle ring, 108 of them) one bough is half a percent of its crown. The key one frond
      // short of it stands when that lands nearer the target (KB-PROCEDURAL-ALPSCROWN1).
      let below = -Infinity;
      for (let k = cut.solid; k < cut.keys.length; k++)
        if (cut.keys[k] < key && cut.keys[k] > below) below = cut.keys[k];
      const aim = target(gap);
      if (below > -Infinity && Math.abs(gap.at(below) - aim) < Math.abs(gap.at(key) - aim)) key = below;
    }
    const room = budget - cut.solid - all.trunk.indices.length / 3;
    let count = 0;
    for (let k = cut.solid; k < cut.keys.length; k++) if (cut.keys[k] <= key) count++;
    const open = gap.at(key);
    spent = count > room;
    if (!spent && count > 0 && (!best || open < best.open)) best = { key, size, gap, open };
    else if (spent && room >= 1) {
      // Over budget, the pass's lowest keys (Beer's order) up to the budget, should no pass fit.
      const capped = Array.from(cut.keys.subarray(cut.solid)).sort((p, q) => p - q)[Math.floor(room) - 1],
        shut = gap.at(capped);
      if (!best || shut < best.open) best = { key: capped, size, gap, open: shut };
    }
    if ((count <= room && (pass === 0 || count > 0.9 * room)) || pass === 5) break;
    // The count falls about as the fronds' area grows; the slope measured between passes once there are two.
    // Fronds grown so big that none is kept (a mature Norway spruce's middle ring at 41 m, whose gap it cannot reach) halve
    // back: the log of a zero count made the next size NaN and the build overflowed its arrays
    // (KB-PROCEDURAL-FRONDSATURATE1).
    if (count === 0) {
      size = cut.size / 2;
      continue;
    }
    const slope = last && last[1] > 0 ? Math.log(count / last[1]) / Math.log(cut.size / last[0]) : -2;
    last = [cut.size, count];
    size = cut.size * (count / (0.95 * room)) ** (1 / -Math.min(-0.5, Number.isFinite(slope) ? slope : -2));
  }
  // The last pass stands unless it is over budget or missed its target that a kept pass came closer to.
  if (best && (spent || (gap.at(key) > target(gap) + 0.01 && best.open < gap.at(key)))) ({ key, size, gap } = best);
  if (cone && budget === Infinity) return fitColumn(build, gapOf, key, density, size, cone);
  return { mesh: build({ density, key, size }), gap, key, size };
}

/**
 * The near fronds with the column round the stem solved band by band (KB-PROCEDURAL-ALPSCROWN1, KB-LOOK-TV-SPECKLE).
 * One key for the whole crown met the crown's gap on the mean and missed the column: in a slow old tree the whorls
 * crowd at the top, whose narrow cone the column covers whole (a mature Douglas-fir's fronds 2.0 m2 a m3 of cone at the
 * base to 6.3 near the top), and a sparse crown's few long fronds (a mature Swiss stone pine's 1.9 m) stand across it,
 * so those columns closed 0.10 and 0.23 past Beer-Lambert, while a spruce's and a cedar's, whose fronds stand in the
 * upright planes of their branches (seen edge on along the line through the stem), stayed 0.11 to 0.12 open without
 * solid strips at the stem that closed the others further. Beer-Lambert holds in every part of a crown of shoots placed
 * at random (T. Nilson, "A theoretical analysis of the frequency of gaps in plant stands", Agricultural Meteorology 8,
 * 25-38, 1971; by layers, M. Monsi and T. Saeki, "On the factor light in plant communities and its importance for
 * matter production", 1953, translated in Annals of Botany 95(3), 549-567, 2005, https://doi.org/10.1093/aob/mci052),
 * and a crown's projection through its axis is fixed by its shells from the inside out (onion peeling: C. J. Dasch,
 * "One-dimensional tomography: a comparison of Abel, onion-peeling, and filtered backprojection methods", Applied
 * Optics 31(8), 1146-1152, 1992, https://doi.org/10.1364/AO.31.001146). So the fronds that can stand in front of the
 * column (`FrondPlan.bands`' inner fronds, the inner crown's between whorls among them, `FrondJob.interior`) take a key
 * of their own in each of the cone's `GAP_BANDS` bands, the one that leaves that band's column its Beer-Lambert gap,
 * and the rest one key that leaves the whole cone its gap; the fronds' keys are an even thinning, so each is a quantile.
 * Fronds standing across a band's edge or the column's cover cells of the next, so the keys are solved four times over
 * on the fronds as they then stand, starting from `key`, the whole crown's.
 */
function fitColumn(
  build: (plan: FrondPlan) => ConiferMesh,
  gapOf: (mesh: ConiferMesh) => CrownGap,
  key: number,
  density: number,
  size: number,
  cone: GapCone,
): { mesh: ConiferMesh; gap: CrownGap; key: number; size: number } {
  const top = cone.height + cone.radius[1],
    bottom = cone.height - cone.radius[1],
    half = COLUMN * cone.radius[0],
    over = 2;
  let keys = new Array<number>(2 * GAP_BANDS).fill(key),
    saturation: ColumnSaturation | undefined;
  for (let pass = 0; pass < COLUMN_PASSES; pass++) {
    const solvedMesh = build({ density, size, bands: { top, bottom, half, keys, over } }),
      solved = gapOf(solvedMesh),
      fit = columnKeys(solved, over, pass === COLUMN_PASSES - 1, saturation);
    saturation = fit.saturation;
    keys = keys.map((k, c) => k * (c & 1 ? fit.inner[c >> 1] : fit.outer));
  }
  const mesh = build({ density, size, bands: { top, bottom, half, keys, over: 1 } });
  return { mesh, gap: gapOf(mesh), key: 1, size };
}

// Solves a live tree's rings against its crown's gap (KB-PROCEDURAL-CROWNGAP1). The near ring's fronds stand at the
// cut-out's density cap, life size in metres from the species' needles, as many as leave the near ring's cone the gap
// its needles give (KB-PROCEDURAL-SHOOTSCALE1). The middle ring's boughs are the same fronds grown to fit its triangles,
// alpha-tested through the same cut-out at its cap (solid boughs drew opaque shards from 5 to 30 m),
// as many as leave its cone the near ring's gap, under 2,000 triangles and a third of the near ring's
// (KB-PROCEDURAL-MIDPLATES1). Far off, box-filtered mips keep each spray's level-0 share, and a pixel's coverage passes
// light independently from layer to layer (alpha to coverage, hashed test), so a far crown keeps the gap its rings draw
// near: no far share of its own.
function fitSprays(
  species: ConiferSpecies,
  options: Omit<ConiferMeshOptions, 'detail'>,
  first: ConiferMesh,
  size: number,
  cut: boolean,
): { near: ConiferMesh; middle: ConiferMesh; sprays: ConiferSprays } {
  const cone = first.crown!,
    rows = Math.floor((size * 13) / 16),
    texels = cut ? size / 2 : 0,
    density = coniferDensityCap(size),
    near = fitFronds(
      (plan) => conifer(species, { ...options, detail: 2 }, 1, plan),
      (mesh) => {
        const cut = frondsOf.get(mesh);
        return crownGap(
          mesh.canopy,
          cone,
          texels,
          rows,
          cut?.keys,
          density,
          undefined,
          cut?.inner && {
            inner: cut.inner,
            half: COLUMN * cone.radius[0],
            trunk: mesh.trunk,
          },
        );
      },
      (gap) => gap.beer,
      NEAR_TRIANGLES,
      density,
      0,
      cone,
    ),
    beer = near.gap.beer,
    nearGap = near.gap.at(near.key),
    nearCut = frondsOf.get(near.mesh)!,
    nearTriangles = nearCut.keys.length + near.mesh.trunk.indices.length / 3,
    // The near ring's median frond, length and side (`FrondPlan.near`).
    built = spraysOf.get(near.mesh) ?? [],
    middleOf = (k: 0 | 1) => built.map((f) => f[k]).sort((a, b) => a - b)[built.length >> 1],
    median: readonly [number, number] | undefined = built.length ? [middleOf(0), middleOf(1)] : undefined,
    // Boughs through the cut-out, their size starting where the near fronds' needle area (0.645 of each at the cap) fits the
    // middle ring's triangles.
    room = Math.min(MIDDLE_TRIANGLES, Math.floor(nearTriangles / 3) - 1),
    // The boughs repeat the cut-out's tile at the near fronds' scale inside the cut-out's outline read once
    // (KB-PROCEDURAL-SHOOTSCALE3): a texel is drawn where both are.
    middle = fitFronds(
      (plan) =>
        conifer(species, { ...options, detail: 1 }, 1, {
          ...plan,
          boughs: true,
          frame: frameOf.get(near.mesh),
          near: median,
        }),
      (mesh) => crownGap(mesh.canopy, cone, texels, rows, frondsOf.get(mesh)?.keys, density, tilesOf.get(mesh)),
      () => nearGap,
      room,
      density,
      nearCut.size * Math.sqrt(Math.max(1, (0.645 * nearCut.count) / room)),
    );
  const midGap = middle.gap.at(middle.key);
  return {
    near: near.mesh,
    middle: middle.mesh,
    sprays: {
      beer,
      gap: [nearGap, midGap],
      density,
      breadth: [1, 1],
      fronds: nearCut.count,
      boughs: frondsOf.get(middle.mesh)?.count ?? 0,
      copies: tilesOf.get(middle.mesh)?.copies ?? [1, 1],
    },
  };
}
