// Northern Rockies conifer meshes (`@margoengine/procedural/conifers`): western white pine, western larch, western red
// cedar, Douglas-fir and grand fir at any age, standing live, as snags or fire-killed and burnt, each at three detail
// levels plus an imposter (crossed cards with a baked cut-out image) for the far ring. Sizes and crowns come from
// `@margoengine/procedural/conifer-species` (Wykoff 1982 height-diameter, Crookston 2003 crown width, crown ratio by
// shade tolerance); the sources are listed there and in docs/clean-room.md.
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
  coniferForm,
  coniferHeightAt,
  type ConiferForm,
  type ConiferFormOptions,
  type ConiferSpecies,
} from './conifer-species.js';
import { sprayAcross, sprayImage, sprayProfile } from './conifer-cutout.js';

export * from './conifer-species.js';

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
  /** Extinction per metre of path inside the cone: STAR x the needle area density (total needle area). */
  readonly extinction: number;
  readonly shape: 'cone';
  /** The size of the crown's sunflecks: the whorl spacing, a conifer's foliage lying in its annual whorls' tiers. */
  readonly clump: number;
}

// Needle surface (total) area index over the crown's ground projection and the crown's length (tree height less the
// height at its base, metres) of eight old-growth Douglas-firs, W. J. Massman, "Foliage distribution in old-growth
// coniferous tree canopies", Canadian Journal of Forest Research 12(1), 1982, 10-17, https://doi.org/10.1139/x82-002,
// Table 1 ('Galadriel' left out: its ground projection was unusually small, the paper says). As cones over that
// projection a crown's volume is A L / 3, so its needle area density is 3 x index / L.
const MASSMAN_CROWNS: readonly (readonly [number, number])[] = [
  [8.3, 38],
  [11.7, 33],
  [14.3, 48],
  [14.8, 56],
  [16.1, 62],
  [19.2, 40],
  [18.2, 47],
  [23.3, 50],
];
/** Total needle area per cubic metre of crown: the median of Massman's crowns, about 0.98. */
export const CONIFER_NEEDLE_DENSITY = (() => {
  const d = MASSMAN_CROWNS.map(([index, length]) => (3 * index) / length).sort((a, b) => a - b);
  return (d[3] + d[4]) / 2;
})();

/**
 * The crown's cone and extinction. The beam dies by Beer-Lambert's law in a crown of shoots placed at random (the
 * shoot-level grouping of P. Oker-Blom and S. Kellomaki, "Effect of grouping of foliage on the within-stand and
 * within-crown light regime: comparison of random and grouping canopy models", Agricultural Meteorology 28(2), 1983,
 * 143-155, https://doi.org/10.1016/0002-1571(83)90004-3): per metre STAR x the total needle area density, STAR =
 * 0.25 / gamma E being the shoot's mean silhouette over its needle area (Stenberg 1996). The cone (Kuuluvainen and
 * Pukkala 1987) runs from the canopy's lowest point to the tree's top; its radius up the crown is the least-squares line
 * through the crown profile's reach, so a young crown is a pointed cone and an old blunt one a frustum.
 */
function crownLightOf(
  canopy: GeometryData,
  height: number,
  halfWidth: number,
  reach: (z: number) => number,
  clumping: number,
  spacing: number,
): ConiferCrownLight | undefined {
  const p = canopy.positions;
  if (!(p.length && halfWidth > 0)) return undefined;
  let bottom = Infinity;
  for (let k = 1; k < p.length; k += 3) bottom = Math.min(bottom, p[k]);
  // The least-squares line r(z) = a + b z through the reach at 64 even heights of the crown.
  let sz = 0,
    sr = 0,
    szz = 0,
    szr = 0;
  for (let k = 0; k < 64; k++) {
    const z = (k + 0.5) / 64,
      r = reach(z);
    sz += z;
    sr += r;
    szz += z * z;
    szr += z * r;
  }
  const b = (64 * szr - sz * sr) / (64 * szz - sz * sz),
    a = (sr - b * sz) / 64,
    half = (height - bottom) / 2;
  if (!(half > 0 && a > 0)) return undefined;
  return {
    height: bottom + half,
    radius: [halfWidth * a, half],
    tip: Math.min(1, Math.max(0, (a + b) / a)),
    extinction: (0.25 / clumping) * CONIFER_NEEDLE_DENSITY,
    shape: 'cone',
    clump: Math.max(0.05, spacing),
  };
}

const BREAST = 1.37;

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
  vertex(x: number, y: number, z: number, u: number, v: number, bx = 0, by = 0, bz = 0): number {
    this.p.push(x, y, z);
    this.uv.push(u, v);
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
          closing = hub && i <= 0 ? 1.05 * Math.tan(Math.min(1.4, Math.PI / around + 0.2)) * inner : 0,
          own = width * sprayProfile(t),
          w = Math.max(closing, own);
        for (let j = 0; j <= cols; j++) {
          const u = (j / cols) * 2 - 1,
            l = u * w,
            x = upright ? px : px - dz * l,
            y = upright ? py + l * 0.8 : py - 0.3 * Math.min(w, own) * u * u,
            z = upright ? pz : pz + dx * l;
          m.vertex(x, y, z, t, j / cols, x - cx, y - cy, z - cz);
        }
      }
      for (let i = 0; i < rows + (hub ? 1 : 0); i++)
        for (let j = 0; j < cols; j++) {
          const a = first + i * (cols + 1) + j,
            c = a + cols + 1;
          // One winding, its front up: a double-sided draw shows the underside with the normal flipped.
          if (upright && flip) m.i.push(a, c, a + 1, c, c + 1, a + 1);
          else m.i.push(a, a + 1, c, c, a + 1, c + 1);
        }
    };
  band(false, half);
  if (detail === 2) band(true, half * 0.45);
  void length;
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
    canopy = new Mesh(),
    top = stem(trunk, s, form, detail, condition, rand),
    H = form.height,
    reach = profile(s, form.age),
    // Annual growth units: whorl heights on the growth curve, scaled so the last is the tree's height.
    years = Math.max(2, Math.round(form.age)),
    scale = H / coniferHeightAt(species, form.age),
    annual: number[] = [];
  for (let t = 1; t < years; t++) {
    const h = coniferHeightAt(species, (t * form.age) / years) * scale;
    if (h >= form.crownBase && h < H - 0.05) annual.push(h);
  }
  // The crown base is the lowest live branch: a whorl stands there (the shaded whorls below it have been shed).
  if (!annual.length || annual[0] - form.crownBase > 0.02) annual.unshift(form.crownBase);
  // Fewer whorls at lower detail: an even pick by index keeps the pattern of growth (wide low, close at the top).
  const most = [6, 12, 24][detail],
    whorls =
      annual.length <= most
        ? annual
        : Array.from({ length: most }, (_, k) => annual[Math.round((k * (annual.length - 1)) / (most - 1))]),
    merged = annual.length / Math.max(1, whorls.length),
    golden = Math.PI * (3 - Math.sqrt(5)),
    halfWidth = form.crownWidth / 2,
    live = condition === 'live';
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
      const h = whorls[k];
      if (h > top) break;
      const z = (h - form.crownBase) / form.crownLength,
        count = s.whorled ? s.branchesPerWhorl : Math.min(6, Math.max(1, Math.round(s.branchesPerWhorl * merged))),
        phase = s.whorled ? k * golden + rand() * 0.6 : 0;
      for (let b = 0; b < count; b++) {
        const yaw = s.whorled
            ? phase + (b / count) * Math.PI * 2 + (rand() - 0.5) * 0.4
            : (k * count + b) * golden + rand() * 0.3,
          dx = Math.cos(yaw),
          dz = Math.sin(yaw),
          // Upper branches angle up, lower ones out and down.
          angle = ((s.branchAngle - 22 * Math.max(0, z - 0.5) * 2 + 8 * Math.max(0, 0.3 - z)) * Math.PI) / 180,
          horizontal = halfWidth * reach(z) * (0.85 + 0.15 * rand()),
          length = Math.max(0.15, horizontal / Math.max(0.3, Math.sin(angle))),
          r0 = coniferStemRadius(h, H, form.dbh, s.flare),
          cedar = !s.whorled,
          at = (t: number): [number, number, number] => {
            const out = r0 + length * t * Math.sin(angle),
              sag = s.droop * length * (cedar ? 2.2 * t * t - 1.6 * t * t * t : t * t);
            return [dx * out, h + length * t * Math.cos(angle) - sag, dz * out];
          };
        if (live) {
          const half = length * 0.34 * s.fill * Math.min(2.2, Math.sqrt(merged));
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
            s.whorled ? count : 0,
            ((k + b) & 1) === 1,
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
          detail === 2 ? 1 : detail,
          0,
          h0,
          0,
          0,
          yaw > 0,
        );
      }
    }
  }
  const needles = canopy.finish(0.5),
    crown = live ? crownLightOf(needles, H, halfWidth, reach, s.shootClumping, form.whorlSpacing) : undefined;
  return {
    trunk: trunk.finish(),
    canopy: needles,
    form,
    whorls: Object.freeze([...whorls]),
    ...(crown ? { crown } : {}),
  };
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
   * green up, blue out of the card's front), flat over the right half. Default true.
   */
  readonly normals?: boolean;
  /**
   * Cut the sprays into needle shoots: the right half of the image holds the cut-out (`sprayRegion`) above a solid
   * strip (`solidUv`), and the imposter's silhouette is baked through the same cut-out, so every level shows the same
   * crown. The mesh's canopy uvs must be `generateConiferMesh`'s (along the spray, across it). Default true for a
   * `generateConiferMesh` result (a mesh with a `form`), else false: solid sprays and a solid right half.
   */
  readonly cutout?: boolean;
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
  mesh: { readonly trunk: GeometryData; readonly canopy: GeometryData; readonly form?: ConiferForm },
  options: ConiferImposterOptions = {},
): ConiferImposter {
  const size = options.size ?? 256,
    cards = options.cards ?? 3,
    baked = options.normals ?? true,
    cut = options.cutout ?? mesh.form !== undefined;
  if (!(Number.isInteger(Math.log2(size)) && size >= 32 && size <= 1024))
    throw new RangeError('size must be a power of two from 32 to 1024.');
  if (!(Number.isInteger(cards) && cards >= 2 && cards <= 6)) throw new RangeError('cards must be 2 to 6.');
  const species = mesh.form ? CONIFER_SPECIES[mesh.form.species] : undefined,
    needles = options.needles ?? species?.needles ?? [0.04, 0.13, 0.06],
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
    spray = cut ? sprayImage(W, sprayRows) : undefined,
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
    toY = (y: number) => (1 - y / top) * SH;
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
      // Seen from +z, a back face shades with its normal flipped, as a double-sided draw does: its front is where
      // cross(b - a, c - a) points. Image rows run down, so a front face toward +z has a negative area here.
      const facing = area < 0 ? 1 : -1,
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
          for (let j = 0; j < 3; j++)
            shading[o * 3 + j] = facing * (w0 * N[I[t] * 3 + j] + w1 * N[I[t + 1] * 3 + j] + w2 * N[I[t + 2] * 3 + j]);
        }
    }
  }
  if (S > 1) resolveSamples(S, W, Hh, depth, color, shading);
  const data = new Uint8Array(size * size * 4),
    nd = baked ? new Uint8Array(size * size * 4) : undefined,
    mean = [0, 0, 0];
  for (let k = 0; k < W * Hh; k++) if (depth[k] > -Infinity) for (let j = 0; j < 3; j++) mean[j] += shading[k * 3 + j];
  let covered = 0;
  for (let y = 0; y < Hh; y++)
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      // The normal map: flat on the solid half; a texel off the silhouette takes the crown's mean, so mips blend no
      // foreign normal into its edge. Green is up (glTF): image rows run down.
      if (nd) {
        const k = y * W + x,
          w =
            x >= W ? [0, 0, 1] : depth[k] > -Infinity ? [shading[k * 3], shading[k * 3 + 1], shading[k * 3 + 2]] : mean,
          z = Math.max(0, w[2]),
          l = Math.hypot(w[0], w[1], z),
          n = l > 0 ? [w[0] / l, w[1] / l, z / l] : [0, 0, 1];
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
        covered++;
        data[o] = toSrgb(color[k * 3]);
        data[o + 1] = toSrgb(color[k * 3 + 1]);
        data[o + 2] = toSrgb(color[k * 3 + 2]);
        data[o + 3] = 255;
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

// Brings the bake's S x S samples a texel down to the first W x H entries, in place: a texel with more than half its
// samples covered takes their nearest depth and mean colour and normal, else it is empty. Exactly half goes to every
// other texel (a checkerboard), so the silhouette's covered share stays the samples' and thin shoots are not widened. Texel (x, y) is written at
// y W + x, never past the first sample read for it or for any later texel.
function resolveSamples(
  S: number,
  W: number,
  H: number,
  depth: Float32Array,
  color: Float32Array,
  shading: Float32Array,
): void {
  const sum = [0, 0, 0, 0, 0, 0];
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
        held = 2 * n > S * S || (2 * n === S * S && ((x + y) & 1) === 0);
      depth[o] = held ? z : -Infinity;
      for (let c = 0; c < 3; c++) {
        color[o * 3 + c] = held ? sum[c] / n : 0;
        shading[o * 3 + c] = held ? sum[c + 3] / n : 0;
      }
    }
}

/**
 * The share of its outline a spray covers far away (scatter `textures.coverageFar` of the near and middle rings, which
 * share the cut-out's texels). Derived from the crown, not chosen: under Poisson stacking a ring whose solid sprays
 * leave a gap g_s draws a crown gap g_s^c with share c, so the crown's Beer-Lambert gap g_B (STAR x Massman's needle
 * density through the cone) asks c = ln g_B / ln g_s. The far mips are read by the middle ring, whose solid sprays
 * already leave more open than g_B for every species and age (mature Douglas-fir 0.832 against 0.556), so c clamps to
 * 1: far sprays draw their whole outline (KB-PROCEDURAL-SPRAYBLADES1; test/conifer-cutout.test.js holds the premise).
 */
export const SPRAY_FAR_SHARE = 1;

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
     * into partial coverage with distance instead of breaking into single pixels; the imposter stays cut.
     */
    readonly alphaCoverage?: readonly [boolean, boolean, boolean];
    /** With the cut-out, scatter's `textures.coverageFar`: {@link SPRAY_FAR_SHARE} on the near and middle rings. */
    readonly coverageFar?: readonly [number | undefined, number | undefined, number | undefined];
  };
}

/**
 * A conifer's three scatter LOD rings: near (detail 2), middle (detail 1) and, for a live tree, the imposter of the
 * near mesh with the canopy's maps (its needle colour comes from the image, so draw the canopy part white). Dead trees
 * draw their stem at detail 0 in the far ring.
 */
export function coniferLevels(species: ConiferSpecies, options: ConiferLevelsOptions = {}): ConiferLevels {
  const { imposterSize, cutout, ...rest } = options,
    near = generateConiferMesh(species, { ...rest, detail: 2 }),
    middle = generateConiferMesh(species, { ...rest, detail: 1 });
  if (near.canopy.indices.length === 0) {
    const far = generateConiferMesh(species, { ...rest, detail: 0 });
    return {
      form: near.form,
      trunk: [near.trunk, middle.trunk, far.trunk],
      canopy: [near.canopy, middle.canopy, far.canopy],
    };
  }
  const imp = generateConiferImposter(near, {
      ...(imposterSize === undefined ? {} : { size: imposterSize }),
      ...(cutout === undefined ? {} : { cutout }),
    }),
    // A nearer ring's uvs in the shared image: its mesh uvs (along, across) on the spray cut-out, or all solid.
    sprays = (g: GeometryData) => {
      const u = new Float32Array((g.positions.length / 3) * 2),
        region = imp.sprayRegion;
      for (let k = 0; k < u.length; k += 2) {
        const across = sprayAcross(g.uvs[k], g.uvs[k + 1]);
        u[k] = region ? region[0] + across * (region[2] - region[0]) : imp.solidUv[0];
        u[k + 1] = region ? region[1] + g.uvs[k] * (region[3] - region[1]) : imp.solidUv[1];
      }
      return u;
    },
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
    ...(near.crown ? { crown: near.crown } : {}),
    textures: {
      uvs: [sprays(near.canopy), sprays(middle.canopy), imp.geometry.uvs],
      baseColor: imp.image,
      ...(imp.normal ? { normal: imp.normal } : {}),
      alphaCutoff: 0.5,
      ...(imp.sprayRegion
        ? {
            alphaCoverage: [true, true, false] as const,
            coverageFar: [SPRAY_FAR_SHARE, SPRAY_FAR_SHARE, undefined] as const,
          }
        : {}),
    },
  };
}
