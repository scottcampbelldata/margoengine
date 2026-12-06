// Imperfections for library assets: WHERE wear goes comes from physical causes on the asset's actual geometry; WHAT it
// looks like comes from real scanned material (CC0 Poly Haven sets in the asset library), blended by the masks this
// module writes. Nothing is placed by hand and nothing is grime made of noise: each mask term is one cause.
//
// - Grime (red): accessibility (Miller 1994: a probe of radius R cannot reach into creases and under ledges, so dirt
//   stays there), runoff streaks below ledges and sills (Dorsey, Pedersen and Hanrahan 1996: rain collects on exposed
//   ledges, flows to their edges and runs down the faces below, depositing as it goes; drips start at a few points
//   along each ledge and widen as they fall), and wheel spray and brake dust thrown up around each wheel and trailed
//   along the direction of travel.
// - Wear (green): paint lost on convex edges (exposure and curvature as the tendency, Wong, Ng and Heng 1997), more of
//   it low on the body where ballast and road stones strike, polish and bare metal or wood where hands and feet touch
//   (steps, grab irons, door handles, declared by the parts), and rust for metal from the ISO 9223 / 9224
//   atmospheric loss of `@margoengine/physics/ageing` for the declared climate and years since the last shopping.
// - Soot (blue): the buoyant plume of each stack or smokejack (`@margoengine/materials/soot`, Morton, Taylor and Turner
//   1956), carried back along the roof by the apparent wind of travel.
// - Fade (alpha): sun and weather on sky-exposed paint, strongest on upward faces (the gamma-ton idea of Chen et al.
//   2005: the agent arrives from the open sky, so what the sky sees ages first).
//
// How much of each comes from a small preset table per class and maintenance level, not from a fitted model. A few
// seeded patched panels stand for the service history. Every random choice is seeded by the asset id plus its livery
// (road number included), so no two instances of one design match.
//
// Sources (cited in docs/vehicle-library.md, "Imperfections"):
// - G. Miller, "Efficient algorithms for local and global accessibility shading", SIGGRAPH 1994, 319-326.
// - J. Dorsey, H. K. Pedersen, P. Hanrahan, "Flow and changes in appearance", SIGGRAPH 1996, 411-420.
// - T.-T. Wong, W.-Y. Ng, P.-A. Heng, "A geometry dependent texture generation framework for simulating surface
//   imperfections", Eurographics Rendering Workshop 1997, https://doi.org/10.1007/978-3-7091-6858-5_13.
// - Y. Chen, L. Xia, T.-T. Wong, X. Tong, H. Bao, B. Guo, H.-Y. Shum, "Visual simulation of weathering by gamma-ton
//   tracing", ACM TOG 24(3), 2005.
// - ISO 9223:2012 and ISO 9224:2012 (corrosivity of atmospheres), as implemented by @margoengine/physics/ageing.
import { MargoError } from '@margoengine/math/errors';
import { atmosphericMetalLoss, type AtmosphericExposure } from '@margoengine/physics/ageing';
import { sootDensity } from '@margoengine/materials/soot';

type Vec3 = readonly [number, number, number];
const HELP = 'See https://margoengine.com/errors#vehicle-wear';
const wearError = (message: string) => new MargoError('unsupported', `${message} ${HELP}`);

/** What a surface is made of: it picks the scanned set that shows through and whether rust can form. */
export type WearSubstrate = 'painted-wood' | 'painted-steel' | 'bare-iron' | 'canvas' | 'glass' | 'brass' | 'rubber';
/** Upkeep: freshly shopped and wiped, in normal service, or late in its paint cycle. */
export type Maintenance = 'well-kept' | 'average' | 'worn';
/** The preset rows: rail before and after the end of steam, ships, road vehicles, aircraft and structures. */
export type WearClass = 'rail-steam' | 'rail-modern' | 'ship' | 'road' | 'air' | 'site';
/** How much of each imperfection a class carries at one upkeep level. Amounts are 0 to 1 mask strengths. */
export interface WearPreset {
  /** Dirt held in creases and under ledges (accessibility). */
  readonly grime: number;
  /** Rain streaks below ledges and sills. */
  readonly streaks: number;
  /** Spray and brake dust around the wheels. */
  readonly spray: number;
  /** Paint lost on edges and low panels. */
  readonly chips: number;
  /** Polish and bare patches where hands and feet touch. */
  readonly touch: number;
  /** Rust on metal at full corrosion (scaled by the ISO 9224 loss). */
  readonly rust: number;
  /** Soot from stacks and smokejacks. */
  readonly soot: number;
  /** Sun fade and chalking of exposed paint. */
  readonly fade: number;
  /** Years since the last shopping, for the corrosion loss. */
  readonly years: number;
  /** Patched or replaced panels in mismatched paint. */
  readonly patches: number;
  /** Dents in sheet metal. */
  readonly dents: number;
  /** Mid-span sag of a long body, metres. */
  readonly sag: number;
  /** Largest misalignment of a fitted part, degrees. */
  readonly misalign: number;
}
const row = (
  grime: number,
  streaks: number,
  spray: number,
  chips: number,
  touch: number,
  rust: number,
  soot: number,
  fade: number,
  years: number,
  patches: number,
  dents: number,
  sag: number,
  misalign: number,
): WearPreset =>
  Object.freeze({ grime, streaks, spray, chips, touch, rust, soot, fade, years, patches, dents, sag, misalign });
/**
 * The preset table. Rail steam rows follow period painting practice for American rolling stock 1870-1930: coaches
 * re-varnished every 12 to 18 months and repainted every 4 to 5 years, head-end and freight cars on longer cycles,
 * cast-iron brake-shoe dust on trucks, coal soot on roofs and the leading ends (summarised for this lane from the
 * Master Car and Locomotive Painters' Association proceedings and railroad shop practice; the summary's own
 * citations are still to be checked, see docs/vehicle-library.md). Other classes are first settings, tuned on frames.
 */
export const WEAR_PRESETS: Readonly<Record<WearClass, Readonly<Record<Maintenance, WearPreset>>>> = Object.freeze({
  'rail-steam': Object.freeze({
    'well-kept': row(0.35, 0.2, 0.45, 0.12, 0.5, 0.15, 0.25, 0.1, 1, 0, 0, 0.004, 0.2),
    average: row(0.6, 0.5, 0.75, 0.3, 0.75, 0.4, 0.6, 0.35, 3, 2, 1, 0.012, 0.6),
    worn: row(0.85, 0.8, 0.95, 0.6, 0.9, 0.75, 0.9, 0.7, 8, 4, 3, 0.025, 1.2),
  }),
  'rail-modern': Object.freeze({
    'well-kept': row(0.25, 0.15, 0.4, 0.08, 0.4, 0.1, 0.03, 0.08, 1, 0, 0, 0.002, 0.15),
    average: row(0.5, 0.4, 0.7, 0.2, 0.6, 0.3, 0.08, 0.3, 4, 1, 2, 0.006, 0.4),
    worn: row(0.8, 0.7, 0.9, 0.45, 0.85, 0.65, 0.12, 0.6, 10, 3, 5, 0.012, 0.9),
  }),
  ship: Object.freeze({
    'well-kept': row(0.25, 0.35, 0.2, 0.15, 0.4, 0.3, 0.2, 0.15, 1, 0, 0, 0, 0.2),
    average: row(0.45, 0.65, 0.4, 0.35, 0.6, 0.6, 0.4, 0.35, 3, 2, 2, 0, 0.5),
    worn: row(0.7, 0.9, 0.6, 0.6, 0.8, 0.9, 0.6, 0.6, 8, 5, 5, 0, 1),
  }),
  road: Object.freeze({
    'well-kept': row(0.2, 0.1, 0.4, 0.06, 0.3, 0.05, 0, 0.05, 1, 0, 0, 0, 0.1),
    average: row(0.45, 0.3, 0.7, 0.2, 0.5, 0.25, 0.02, 0.25, 5, 1, 2, 0, 0.4),
    worn: row(0.7, 0.6, 0.9, 0.45, 0.75, 0.6, 0.05, 0.55, 15, 2, 5, 0, 1),
  }),
  air: Object.freeze({
    'well-kept': row(0.15, 0.15, 0.2, 0.08, 0.3, 0.05, 0.15, 0.08, 1, 0, 0, 0, 0.1),
    average: row(0.3, 0.35, 0.35, 0.2, 0.5, 0.2, 0.35, 0.25, 3, 1, 1, 0, 0.3),
    worn: row(0.55, 0.6, 0.55, 0.4, 0.7, 0.5, 0.55, 0.5, 8, 3, 3, 0, 0.6),
  }),
  site: Object.freeze({
    'well-kept': row(0.3, 0.3, 0, 0.1, 0.4, 0.1, 0.05, 0.15, 2, 0, 0, 0.003, 0.3),
    average: row(0.55, 0.6, 0, 0.3, 0.6, 0.35, 0.15, 0.4, 8, 2, 0, 0.01, 0.8),
    worn: row(0.8, 0.85, 0, 0.55, 0.8, 0.7, 0.3, 0.7, 25, 4, 0, 0.03, 1.5),
  }),
});

/** One mesh to weather, in the asset's model space (metres, the asset's up). */
export interface WearMesh {
  readonly name: string;
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly substrate: WearSubstrate;
  /** Blocks the sky and the probe for other surfaces. Default true; small trim such as lettering passes false. */
  readonly occluder?: boolean;
}
/** The physical causes on the asset, in model space. */
export interface WearCauses {
  /** Up. Default [0, 1, 0]. */
  readonly up?: Vec3;
  /** The axis of travel: spray trails both ways along it and soot trails back along it. Default [1, 0, 0]. */
  readonly forward?: Vec3;
  /** Each wheel: its centre and radius. */
  readonly wheels?: readonly { readonly at: Vec3; readonly radius: number }[];
  /** Each stack or smokejack: the top of its opening and its width. */
  readonly stacks?: readonly { readonly at: Vec3; readonly width: number; readonly strength?: number }[];
  /** Each place hands or feet touch: a centre and a radius. */
  readonly touch?: readonly { readonly at: Vec3; readonly radius: number }[];
  /** Typical speed in service, m/s, for the plume's lean. Default 12. */
  readonly speed?: number;
}
/** Options of {@link solveWear}. */
export interface WearOptions {
  readonly preset: WearPreset;
  readonly causes?: WearCauses;
  /** The seed, from {@link wearSeed}. */
  readonly seed: number;
  /** The climate for the corrosion loss (ISO 9223 inputs). Default the ISO defaults (20 C, 70 % RH). */
  readonly climate?: AtmosphericExposure;
  /** Voxel size of the occlusion grid, metres. Default 0.05. */
  readonly voxel?: number;
  /** Reach of the accessibility probe, metres. Default 0.6. */
  readonly reach?: number;
  readonly signal?: AbortSignal;
}
/** Per-vertex masks, RGBA (grime, wear, soot, fade), 0 to 1, one array per mesh in input order. */
export interface WearResult {
  readonly masks: readonly Float32Array[];
  /** Corrosion loss used for rust, micrometres (ISO 9224 from the climate and years). */
  readonly corrosion: number;
  readonly stats: WearStats;
}
/** Measured spread of the masks: one number per channel (grime, wear, soot, fade). */
export interface WearStats {
  readonly vertices: number;
  readonly mean: readonly [number, number, number, number];
  readonly std: readonly [number, number, number, number];
  /** Fraction of vertices where the channel is above 0.15. */
  readonly coverage: readonly [number, number, number, number];
  /** FNV-1a of the masks quantised to 1/64. */
  readonly fingerprint: string;
}

/** A 32-bit seed from the asset id and its livery (road number included): one per instance. */
export function wearSeed(assetId: string, livery = ''): number {
  if (typeof assetId !== 'string' || !assetId) throw new TypeError('wearSeed needs the asset id; pass a string');
  let h = 0x811c9dc5;
  for (const ch of `${assetId}|${livery}`) {
    h ^= ch.codePointAt(0) as number;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
/** A seeded generator, uniform in [0, 1) (mulberry32). */
export function wearRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash2 = (seed: number, a: number, b: number) => {
  let h = Math.imul(seed ^ Math.imul(a | 0, 0x27d4eb2d), 0x165667b1) ^ Math.imul(b | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > 0)) throw new RangeError('A wear direction must not be zero; pass a vector');
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
// Fixed probe directions: a Fibonacci sphere, the same for every asset so results are reproducible.
const DIRS: Vec3[] = Array.from({ length: 48 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 48,
    r = Math.sqrt(1 - y * y),
    a = i * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(a), y, r * Math.sin(a)] as Vec3;
});

class Grid {
  readonly lo: Vec3;
  readonly n: [number, number, number];
  readonly bits: Uint8Array;
  constructor(
    lo: Vec3,
    hi: Vec3,
    readonly v: number,
  ) {
    this.lo = lo;
    this.n = [0, 1, 2].map((c) => Math.max(1, Math.ceil((hi[c] - lo[c]) / v))) as [number, number, number];
    this.bits = new Uint8Array(this.n[0] * this.n[1] * this.n[2]);
  }
  index(x: number, y: number, z: number): number {
    const i = Math.floor((x - this.lo[0]) / this.v),
      j = Math.floor((y - this.lo[1]) / this.v),
      k = Math.floor((z - this.lo[2]) / this.v);
    if (i < 0 || j < 0 || k < 0 || i >= this.n[0] || j >= this.n[1] || k >= this.n[2]) return -1;
    return (k * this.n[1] + j) * this.n[0] + i;
  }
  mark(x: number, y: number, z: number): void {
    const i = this.index(x, y, z);
    if (i >= 0) this.bits[i] = 1;
  }
  /** Distance to the first filled voxel along d from p, or Infinity when the ray leaves the grid or passes `far`. */
  march(p: Vec3, d: Vec3, far: number): number {
    const step = this.v * 0.75;
    for (let t = step; t <= far; t += step) {
      const i = this.index(p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t);
      if (i < 0) return Infinity;
      if (this.bits[i]) return t;
    }
    return Infinity;
  }
}

function voxelize(meshes: readonly WearMesh[], v: number): Grid {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes)
    for (let i = 0; i < m.positions.length; i += 3)
      for (let c = 0; c < 3; c++) {
        lo[c] = Math.min(lo[c], m.positions[i + c]);
        hi[c] = Math.max(hi[c], m.positions[i + c]);
      }
  const pad = 4 * v;
  // ponytail: the grid caps at 2^24 voxels by growing the voxel; a 30 m ship at 5 cm would need a sparse grid.
  let size = v;
  while (((hi[0] - lo[0] + 2 * pad) * (hi[1] - lo[1] + 2 * pad) * (hi[2] - lo[2] + 2 * pad)) / size ** 3 > 2 ** 24)
    size *= 1.25;
  const grid = new Grid([lo[0] - pad, lo[1] - pad, lo[2] - pad], [hi[0] + pad, hi[1] + pad, hi[2] + pad], size);
  for (const m of meshes) {
    if (m.occluder === false) continue;
    const p = m.positions,
      ix = m.indices;
    for (let t = 0; t + 2 < ix.length; t += 3) {
      const a = ix[t] * 3,
        b = ix[t + 1] * 3,
        c = ix[t + 2] * 3;
      const e = Math.max(
        Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]),
        Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]),
        Math.hypot(p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]),
      );
      const n = Math.max(1, Math.ceil(e / (size * 0.5)));
      for (let i = 0; i <= n; i++)
        for (let j = 0; j <= n - i; j++) {
          const u = i / n,
            w = j / n,
            s = 1 - u - w;
          grid.mark(
            p[a] * s + p[b] * u + p[c] * w,
            p[a + 1] * s + p[b + 1] * u + p[c + 1] * w,
            p[a + 2] * s + p[b + 2] * u + p[c + 2] * w,
          );
        }
    }
  }
  return grid;
}

/**
 * Splits triangles so no edge is longer than `maxEdge` metres: wear masks live on vertices, so a panel needs vertices
 * across it for streaks and chips to have room. Longest-edge bisection (Rivara, "Algorithms for refining triangular
 * grids suitable for adaptive and multigrid techniques", IJNME 20(4), 1984, doi:10.1002/nme.1620200412): a triangle
 * is halved across its longest edge until every edge fits, and angles stay bounded. Each edge's midpoint is made once and
 * shared by both triangles on it, so the result has no T-junctions. Two coplanar triangles that make a convex quad
 * whose rim edges no other triangle shares (every face of a box, a panel, a strip) are gridded instead, with as many
 * columns and rows as each side needs, so a 9 m by 7 cm strip gets a 160 by 2 grid rather than a fan of splits across
 * its diagonal. Positions on a split edge lie exactly on the original edge.
 */
export function refineForWear(
  mesh: {
    positions: ArrayLike<number>;
    normals: ArrayLike<number>;
    uvs?: ArrayLike<number>;
    indices: ArrayLike<number>;
  },
  maxEdge: number,
): { positions: Float32Array; normals: Float32Array; uvs?: Float32Array; indices: Uint32Array } {
  if (!(maxEdge > 0 && Number.isFinite(maxEdge)))
    throw new RangeError('refineForWear maxEdge must be above 0; pass metres');
  // A NaN or infinite coordinate never gets an edge under the limit, so halving would never end.
  for (let i = 0; i < mesh.positions.length; i++)
    if (!Number.isFinite(mesh.positions[i]))
      throw new RangeError(
        `refineForWear position ${Math.floor(i / 3)} is not finite; fix the geometry before weathering it`,
      );
  const U = mesh.uvs,
    pos = Array.from(mesh.positions),
    nor = Array.from(mesh.normals),
    uv = U ? Array.from(U) : [],
    idx: number[] = [],
    mids = new Map<string, number>(),
    limit = maxEdge * maxEdge;
  const len2 = (a: number, b: number) =>
    (pos[b * 3] - pos[a * 3]) ** 2 + (pos[b * 3 + 1] - pos[a * 3 + 1]) ** 2 + (pos[b * 3 + 2] - pos[a * 3 + 2]) ** 2;
  const mid = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    let m = mids.get(key);
    if (m === undefined) {
      m = pos.length / 3;
      for (let c = 0; c < 3; c++)
        pos.push((pos[a * 3 + c] + pos[b * 3 + c]) / 2), nor.push((nor[a * 3 + c] + nor[b * 3 + c]) / 2);
      if (U) for (let c = 0; c < 2; c++) uv.push((uv[a * 2 + c] + uv[b * 2 + c]) / 2);
      mids.set(key, m);
    }
    return m;
  };
  // Quads: pair two triangles across a shared diagonal when they are coplanar, convex together and alone on their rims.
  const I = mesh.indices,
    triangles = I.length / 3,
    edgeUse = new Map<string, number[]>(),
    ek = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < triangles; t++)
    for (let k = 0; k < 3; k++) {
      const key = ek(I[t * 3 + k], I[t * 3 + ((k + 1) % 3)]);
      const list = edgeUse.get(key);
      if (list) list.push(t);
      else edgeUse.set(key, [t]);
    }
  const sub = (a: number, b: number) => [
      pos[a * 3] - pos[b * 3],
      pos[a * 3 + 1] - pos[b * 3 + 1],
      pos[a * 3 + 2] - pos[b * 3 + 2],
    ],
    cross = (u: number[], v: number[]) => [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ],
    dot3 = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const paired = new Uint8Array(triangles),
    quads: number[][] = [];
  for (let t = 0; t < triangles && quads.length < triangles; t++) {
    if (paired[t]) continue;
    for (let k = 0; k < 3 && !paired[t]; k++) {
      const a = I[t * 3 + k],
        b = I[t * 3 + ((k + 1) % 3)],
        ot = I[t * 3 + ((k + 2) % 3)],
        users = edgeUse.get(ek(a, b)) as number[];
      if (users.length !== 2) continue;
      const u = users[0] === t ? users[1] : users[0];
      if (paired[u]) continue;
      let ou = -1;
      for (let j = 0; j < 3; j++)
        if (I[u * 3 + j] === b && I[u * 3 + ((j + 1) % 3)] === a) ou = I[u * 3 + ((j + 2) % 3)];
      if (ou < 0) continue; // the neighbour runs the other way round: not one surface
      const nt = cross(sub(b, a), sub(ot, a)),
        nu = cross(sub(a, b), sub(ou, b)),
        lt = Math.hypot(...nt),
        lu = Math.hypot(...nu);
      if (!(lt > 0 && lu > 0) || dot3(nt, nu) / (lt * lu) < 0.99999) continue;
      // Convex: a and b lie on opposite sides of the other diagonal (ou, ot).
      const d = sub(ot, ou);
      if (dot3(nt, cross(d, sub(a, ou))) * dot3(nt, cross(d, sub(b, ou))) >= 0) continue;
      const q = [a, ou, b, ot];
      if ([0, 1, 2, 3].some((i) => (edgeUse.get(ek(q[i], q[(i + 1) % 4])) as number[]).length !== 1)) continue;
      paired[t] = paired[u] = 1;
      quads.push(q);
    }
  }
  const step = maxEdge / Math.SQRT2; // a cell's diagonal is an edge too
  for (const [q0, q1, q2, q3] of quads) {
    const side = (x: number, y: number) => Math.hypot(...sub(x, y));
    const nu = Math.max(1, Math.ceil(Math.max(side(q0, q1), side(q3, q2)) / step)),
      nv = Math.max(1, Math.ceil(Math.max(side(q1, q2), side(q0, q3)) / step)),
      grid: number[] = [];
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) {
        const corner =
          i === 0 && j === 0
            ? q0
            : i === nu && j === 0
              ? q1
              : i === nu && j === nv
                ? q2
                : i === 0 && j === nv
                  ? q3
                  : -1;
        if (corner >= 0) {
          grid.push(corner);
          continue;
        }
        const s1 = i / nu,
          t1 = j / nv,
          w = [(1 - s1) * (1 - t1), s1 * (1 - t1), s1 * t1, (1 - s1) * t1],
          c4 = [q0, q1, q2, q3];
        grid.push(pos.length / 3);
        for (let c = 0; c < 3; c++) {
          pos.push(c4.reduce((sum, v, n) => sum + w[n] * pos[v * 3 + c], 0));
          nor.push(c4.reduce((sum, v, n) => sum + w[n] * nor[v * 3 + c], 0));
        }
        if (U) for (let c = 0; c < 2; c++) uv.push(c4.reduce((sum, v, n) => sum + w[n] * uv[v * 2 + c], 0));
      }
    const g = (i: number, j: number) => grid[j * (nu + 1) + i];
    // Each cell splits across its shorter diagonal. Its sides are at most `step`, and the diagonals of any quadrilateral
    // satisfy d1^2 + d2^2 <= the sum of its squared sides (Euler's quadrilateral theorem) <= 4 step^2 = 2 maxEdge^2, so
    // the shorter is at most maxEdge. A fixed diagonal kept the long one of a skewed cell (a 20 degree rhombus: 1.4x).
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const a = g(i, j),
          b = g(i + 1, j),
          c = g(i + 1, j + 1),
          d = g(i, j + 1);
        if (len2(a, c) <= len2(b, d)) idx.push(a, b, c, a, c, d);
        else idx.push(a, b, d, b, c, d);
      }
  }
  const stack: number[] = [];
  for (let t = triangles - 1; t >= 0; t--) if (!paired[t]) stack.push(I[t * 3], I[t * 3 + 1], I[t * 3 + 2]);
  while (stack.length) {
    const c = stack.pop() as number,
      b = stack.pop() as number,
      a = stack.pop() as number;
    const e = [len2(a, b), len2(b, c), len2(c, a)],
      k = e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2;
    if (e[k] <= limit) {
      idx.push(a, b, c);
      continue;
    }
    // Rotate so the longest edge is (p, q), keep the winding, and halve it; the halves go back on the stack.
    const [p, q, r] = k === 0 ? [a, b, c] : k === 1 ? [b, c, a] : [c, a, b],
      m = mid(p, q);
    stack.push(m, q, r, p, m, r);
  }
  for (let i = 0; i < nor.length; i += 3) {
    const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1;
    nor[i] /= l;
    nor[i + 1] /= l;
    nor[i + 2] /= l;
  }
  return {
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nor),
    ...(U ? { uvs: Float32Array.from(uv) } : {}),
    indices: Uint32Array.from(idx),
  };
}

const metal = (s: WearSubstrate) => s === 'painted-steel' || s === 'bare-iron';

/**
 * Computes the wear masks of `meshes` from their geometry and the declared causes. Deterministic for a seed.
 * @throws TypeError or RangeError for a bad mesh or cause (named); a MargoError (`unsupported`) for an empty asset.
 */
export function solveWear(meshes: readonly WearMesh[], options: WearOptions): WearResult {
  if (!Array.isArray(meshes) || !meshes.length) throw wearError('solveWear needs at least one mesh.');
  const given = options?.preset;
  if (!given || typeof given !== 'object') throw new TypeError('solveWear needs a preset; pass a WEAR_PRESETS row');
  for (const [k, v] of Object.entries(given))
    if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0))
      throw new RangeError(`solveWear preset ${k} must be 0 or more`);
  if (!Number.isInteger(options.seed))
    throw new TypeError('solveWear seed must be an integer; pass wearSeed(id, livery)');
  for (const m of meshes)
    if (!m || m.positions.length % 3 || m.normals.length !== m.positions.length || m.indices.length % 3)
      throw new RangeError(
        `solveWear mesh ${m?.name ?? '?'} needs positions and normals of equal length and whole triangles`,
      );
  // Each instance has its own service history: every amount varies by up to a quarter either way, seeded.
  const history = wearRandom(options.seed ^ 0x3c6ef372),
    vary = (x: number) => x * (0.75 + 0.5 * history()),
    preset = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, vary(v as number)])) as unknown as WearPreset;
  const signal = options.signal,
    causes = options.causes ?? {},
    up = norm(causes.up ?? [0, 1, 0]),
    forward = norm(causes.forward ?? [1, 0, 0]),
    side = cross(up, forward),
    seed = options.seed >>> 0,
    reach = options.reach ?? 0.6,
    speed = causes.speed ?? 12;
  signal?.throwIfAborted();
  const grid = voxelize(meshes, options.voxel ?? 0.05),
    v = grid.v,
    far = Math.hypot(grid.n[0], grid.n[1], grid.n[2]) * v;
  // ISO 9223 first-year loss, carried over the service years by ISO 9224 (t^b with b = 0.523 for carbon steel).
  const firstYear = atmosphericMetalLoss('steel', options.climate ?? {}) * 1e6,
    corrosion = firstYear * Math.pow(Math.max(preset.years, 0), 0.523),
    rustLevel = preset.rust * (1 - Math.exp(-corrosion / 60));
  const wheels = causes.wheels ?? [],
    stacks = (causes.stacks ?? []).map((s) => ({
      fire: s.at,
      width: s.width,
      strength: s.strength ?? 0.9,
      spread: 0.12,
    })),
    touch = causes.touch ?? [],
    lean = Math.max(0.5, Math.min(6, speed / 3)); // metres back per metre of rise: travel speed over a plume rise speed (~3 m/s)
  const masks: Float32Array[] = [];
  let counted = 0;
  for (const m of meshes) {
    const out = new Float32Array((m.positions.length / 3) * 4);
    for (let i = 0, k = 0; i < m.positions.length; i += 3, k += 4) {
      if ((++counted & 4095) === 0) signal?.throwIfAborted();
      const p: Vec3 = [m.positions[i], m.positions[i + 1], m.positions[i + 2]];
      let n: Vec3 = [m.normals[i], m.normals[i + 1], m.normals[i + 2]];
      const nl = Math.hypot(n[0], n[1], n[2]) || 1;
      n = [n[0] / nl, n[1] / nl, n[2] / nl];
      const o: Vec3 = [p[0] + n[0] * 1.5 * v, p[1] + n[1] * 1.5 * v, p[2] + n[2] * 1.5 * v];
      // Accessibility (local, cosine weighted), sky view and convexity, from one set of probe rays.
      let open = 0,
        total = 0,
        sky = 0,
        skyTotal = 0,
        escape = 0,
        grazing = 0;
      for (const d of DIRS) {
        const c = dot(d, n);
        if (c > 0) {
          total += c;
          if (grid.march(o, d, reach) === Infinity) open += c;
          const u = dot(d, up);
          if (u > 0.15) {
            skyTotal += u;
            if (grid.march(o, d, far) === Infinity) sky += u;
          }
        } else if (c > -0.75) {
          grazing++;
          if (grid.march(o, d, 10 * v) === Infinity) escape++;
        }
      }
      const access = total ? open / total : 1,
        skyView = skyTotal ? sky / skyTotal : 0,
        convex = grazing ? smooth(0.15, 0.6, escape / grazing) : 0,
        height = dot(p, up),
        nu = dot(n, up);
      // Runoff: a ledge directly above (an eave, a sill, a window head) sheds water down this face.
      let streak = 0;
      if (Math.abs(nu) < 0.6) {
        const ledge = grid.march(o, up, 2.5);
        if (ledge !== Infinity) {
          const along = cross(up, n),
            al = Math.hypot(along[0], along[1], along[2]) || 1,
            t = dot(p, along) / al,
            plane = Math.round(dot(p, n) / 0.25),
            width = 1 + ledge / 0.4,
            cell = Math.floor(t / 0.035);
          let s = 0;
          for (let c = -3; c <= 3; c++) {
            const drip = hash2(seed, cell + c, plane);
            if (drip > 0.86) s += ((drip - 0.86) / 0.14) * Math.exp(-(c * c) / (width * width));
          }
          streak = clamp01(s) * Math.exp(-ledge / 1.6) * (0.4 + 0.6 * (1 - Math.abs(nu)));
        }
      }
      // Wheel spray and brake dust: strongest beside and behind each wheel, low down, trailing both ways.
      let spray = 0;
      for (const w of wheels) {
        const d: Vec3 = [p[0] - w.at[0], p[1] - w.at[1], p[2] - w.at[2]],
          a = Math.abs(dot(d, forward)),
          s = Math.abs(dot(d, side)),
          h = dot(d, up) + w.radius;
        const r = Math.hypot(a * 0.55, s * 1.4);
        spray = Math.max(spray, Math.exp(-Math.max(0, r - w.radius) / 1.1) * Math.exp(-Math.max(0, h) / 1.0));
      }
      if (nu < -0.3) spray = Math.max(spray, 0.5 * Math.exp(-Math.max(0, height) / 1.5));
      // Touch and step wear.
      let touched = 0;
      for (const z of touch) {
        const r = Math.hypot(p[0] - z.at[0], p[1] - z.at[1], p[2] - z.at[2]) / z.radius;
        touched = Math.max(touched, Math.exp(-r * r));
      }
      // Soot: the plume leans back against the direction of travel as it rises; it settles on what faces it.
      let soot = 0;
      for (const s of stacks) {
        // In the plume's frame: behind the stack the axis has risen back / lean; the deposit at p is the plume's
        // concentration at that height and p's distance from the axis (sootDensity's own width and fall-off).
        const d: Vec3 = [p[0] - s.fire[0], p[1] - s.fire[1], p[2] - s.fire[2]],
          back = -dot(d, forward),
          h = back > 0 ? back / lean : Math.max(0, dot(d, up)),
          axis: Vec3 = [
            -forward[0] * Math.max(0, back) + up[0] * h,
            -forward[1] * Math.max(0, back) + up[1] * h,
            -forward[2] * Math.max(0, back) + up[2] * h,
          ],
          off: Vec3 = [d[0] - axis[0], d[1] - axis[1], d[2] - axis[2]],
          // Behind a moving body its wake mixes the plume down onto the roof (downwash): vertical distance counts a
          // quarter, so the plume's trail reaches the roof below it.
          wake = back > 0 ? 0.2 * back : 0,
          b = s.width / 2 + 0.12 * h,
          // The wake also widens the trail (about 0.2 m per metre back): read the still-air plume at a radius scaled
          // down by its width over the wake's.
          r = (Math.hypot(dot(off, side), dot(off, forward), dot(off, up) * (back > 0 ? 0.25 : 1)) * b) / (b + wake);
        const q: Vec3 = [
          s.fire[0] + side[0] * r + up[0] * h,
          s.fire[1] + side[1] * r + up[1] * h,
          s.fire[2] + side[2] * r + up[2] * h,
        ];
        soot = Math.max(
          soot,
          sootDensity(s, q) * Math.exp(-Math.max(0, back) / 12) * (0.35 + 0.65 * clamp01(0.5 + 0.5 * nu)),
        );
      }
      const occluded = 1 - access,
        low = Math.exp(-Math.max(0, height) / 1.2),
        variation =
          0.75 +
          0.5 *
            hash2(seed ^ 0x5bd1e995, Math.floor(p[0] / 0.6) + 7919 * Math.floor(p[2] / 0.6), Math.floor(p[1] / 0.6));
      // Uneven washing: grime held over a panel-sized patch varies by instance (seeded per 0.8 m cell).
      const washed =
        0.75 +
        0.5 * hash2(seed ^ 0x27220a95, Math.floor(p[0] / 0.8) + 4099 * Math.floor(p[2] / 0.8), Math.floor(p[1] / 0.8));
      const grime = clamp01(
        (preset.grime * Math.pow(occluded, 1.3) * 1.6 + preset.streaks * streak + preset.spray * spray * 0.8) * washed,
      );
      const metalSurface = metal(m.substrate);
      const chip = preset.chips * convex * (0.55 + 0.9 * low) * variation;
      const rust = metalSurface ? rustLevel * clamp01(0.5 * convex + 0.6 * streak + 0.5 * occluded * low + 0.25) : 0;
      const wear =
        m.substrate === 'glass' || m.substrate === 'rubber' ? 0 : clamp01(chip + preset.touch * touched + rust);
      const fade =
        m.substrate === 'glass' || m.substrate === 'rubber' || m.substrate === 'bare-iron'
          ? 0
          : clamp01(preset.fade * skyView * (0.45 + 0.55 * Math.max(0, nu)) * 1.3);
      out[k] = grime;
      out[k + 1] = wear;
      out[k + 2] = clamp01(preset.soot * soot * 1.4);
      out[k + 3] = fade;
    }
    masks.push(out);
  }
  return { masks, corrosion, stats: measureWear(masks) };
}

/** The spread of a set of RGBA masks (see {@link WearStats}). The gate measures exported files with it. */
export function measureWear(masks: readonly ArrayLike<number>[]): WearStats {
  const sum = [0, 0, 0, 0],
    sq = [0, 0, 0, 0],
    over = [0, 0, 0, 0];
  let count = 0,
    h = 0x811c9dc5;
  for (const m of masks)
    for (let i = 0; i + 3 < m.length; i += 4) {
      count++;
      for (let c = 0; c < 4; c++) {
        const x = m[i + c];
        sum[c] += x;
        sq[c] += x * x;
        if (x > 0.15) over[c]++;
        h ^= Math.round(clamp01(x) * 64);
        h = Math.imul(h, 0x01000193);
      }
    }
  const mean = sum.map((s) => (count ? s / count : 0)),
    std = sq.map((s, c) => (count ? Math.sqrt(Math.max(0, s / count - mean[c] ** 2)) : 0));
  const four = (a: number[]) => [a[0], a[1], a[2], a[3]] as [number, number, number, number];
  return {
    vertices: count,
    mean: four(mean),
    std: four(std),
    coverage: four(over.map((o) => (count ? o / count : 0))),
    fingerprint: (h >>> 0).toString(16).padStart(8, '0'),
  };
}

/**
 * Sags a long body and dents its sheet metal, in place, from the preset (seeded): mid-span sag along the forward axis
 * for meshes flagged `flex`, and round dents on low steel panels. With `supports` (where the body bears, metres along
 * `forward`: the inner ends of a car's two trucks) the body sags between the outermost two, level at them,
 * none at them or beyond them, so it stays seated on its trucks; every mesh not flagged `flex` (a part on the body) then
 * moves with the body at its centre, so a grab iron mid-span keeps its mounting. Without supports the sag spans the
 * whole length and only `flex` meshes move. With `knots` the sag is sampled at `origin + k step` (metres along
 * `forward`, every integer k) and is linear between; put the knots on the supports (origin at one, the span a whole
 * number of steps) so it is still none beyond them. Meshes split at those planes (no triangle spanning one) bend by one
 * piecewise-affine map of space, so surfaces that touched still touch and none passes into another, at any tessellation
 * (KB-KIT-OVERLAP1: a coarse level of detail sagged along its own chords and its roof and trim crossed by 2 mm).
 * Returns how many dents landed on a mesh dense enough to show them, and the sag at a point (`drop`, metres along `up`,
 * negative down) for what is placed afterwards.
 */
export function deformForWear(
  meshes: readonly { positions: Float32Array; normals: ArrayLike<number>; substrate: WearSubstrate; flex?: boolean }[],
  preset: WearPreset,
  seed: number,
  causes: Pick<WearCauses, 'up' | 'forward'> & { readonly supports?: readonly number[]; readonly knots?: { readonly origin: number; readonly step: number } } = {},
): { dents: number; drop(point: Vec3): number } {
  const up = norm(causes.up ?? [0, 1, 0]),
    forward = norm(causes.forward ?? [1, 0, 0]),
    random = wearRandom(seed ^ 0x2545f491);
  let lo = Infinity,
    hi = -Infinity,
    floor = Infinity;
  for (const m of meshes)
    for (let i = 0; i < m.positions.length; i += 3) {
      const p: Vec3 = [m.positions[i], m.positions[i + 1], m.positions[i + 2]];
      lo = Math.min(lo, dot(p, forward));
      hi = Math.max(hi, dot(p, forward));
      floor = Math.min(floor, dot(p, up));
    }
  const supports = (causes.supports ?? []).filter(Number.isFinite),
    supported = supports.length >= 2 && Math.max(...supports) > Math.min(...supports),
    a = supported ? Math.min(...supports) : lo,
    b = supported ? Math.max(...supports) : hi;
  const half = (b - a) / 2,
    mid = (b + a) / 2,
    knots = causes.knots;
  if (knots !== undefined && !(knots.step > 0 && Number.isFinite(knots.step) && Number.isFinite(knots.origin)))
    throw new RangeError('deformForWear knots need a finite origin and a step above 0, metres along forward');
  const smooth = (along: number): number => {
    const x = (along - mid) / half;
    // (1 - x^2)^2: level (zero slope) where the span meets its supports, so a mesh tessellated differently on either
    // side of a support does not fold across it, and two meshes that touched still touch to well under 0.1 mm once
    // their faces are split along the span (KB-KIT-OVERLAP1: the parabola's kink at a bolster put chords of the roof
    // and the trim 0.25 mm into each other).
    return Math.abs(x) >= 1 ? 0 : -preset.sag * (1 - x * x) ** 2;
  };
  const drop = (p: Vec3): number => {
    if (!(preset.sag > 0 && half > 0)) return 0;
    const along = dot(p, forward);
    if (knots === undefined) return smooth(along);
    const u = (along - knots.origin) / knots.step, // float division: in steps
      k = Math.floor(u),
      t = u - k;
    return smooth(knots.origin + k * knots.step) * (1 - t) + smooth(knots.origin + (k + 1) * knots.step) * t;
  };
  if (preset.sag > 0 && half > 0)
    for (const m of meshes) {
      if (m.flex)
        for (let i = 0; i < m.positions.length; i += 3) {
          const dy = drop([m.positions[i], m.positions[i + 1], m.positions[i + 2]]);
          for (let c = 0; c < 3; c++) m.positions[i + c] += up[c] * dy;
        }
      else if (supported && m.positions.length) {
        const centre: [number, number, number] = [0, 0, 0],
          n = m.positions.length / 3;
        for (let i = 0; i < m.positions.length; i += 3) for (let c = 0; c < 3; c++) centre[c] += m.positions[i + c] / n;
        const dy = drop(centre);
        for (let i = 0; i < m.positions.length; i += 3) for (let c = 0; c < 3; c++) m.positions[i + c] += up[c] * dy;
      }
    }
  // Dents: on steel panels in the lower half, a smooth round depression 3 to 12 mm deep, 0.1 to 0.35 m across.
  const steel = meshes.filter((m) => m.substrate === 'painted-steel' && m.positions.length >= 3 * 64);
  let dents = 0;
  for (let d = 0; d < Math.round(preset.dents) && steel.length; d++) {
    const m = steel[Math.floor(random() * steel.length)],
      i = 3 * Math.floor(random() * (m.positions.length / 3));
    const c: Vec3 = [m.positions[i], m.positions[i + 1], m.positions[i + 2]];
    if (dot(c, up) - floor > 1.6) continue;
    const r = 0.1 + 0.25 * random(),
      depth = 0.003 + 0.009 * random();
    let moved = 0;
    for (let j = 0; j < m.positions.length; j += 3) {
      const q = Math.hypot(m.positions[j] - c[0], m.positions[j + 1] - c[1], m.positions[j + 2] - c[2]) / r;
      if (q >= 1) continue;
      const fall = depth * (1 - q * q) ** 2;
      for (let k = 0; k < 3; k++) m.positions[j + k] -= m.normals[j + k] * fall;
      moved++;
    }
    if (moved >= 4) dents++;
  }
  return { dents, drop };
}

/** The asset.json record of an asset's imperfections: what the masks mean, how they were made, and their spread. */
export interface WearRecord {
  readonly format: 'margo-wear';
  readonly version: 1;
  /** COLOR_0 of every mesh holds the masks. */
  readonly masks: 'COLOR_0';
  readonly channels: { readonly r: 'grime'; readonly g: 'wear'; readonly b: 'soot'; readonly a: 'fade' };
  readonly class: WearClass;
  readonly maintenance: Maintenance;
  readonly seed: number;
  readonly corrosion: number;
  readonly patches: number;
  readonly dents: number;
  /** The scanned sets each channel shows, by substrate: `polyhaven:<id>` (CC0), resolved in the asset library. */
  readonly scans: Readonly<Record<string, string>>;
  readonly stats: WearStats;
}
/**
 * The CC0 scanned sets the layers show (Poly Haven, https://polyhaven.com/license; in the asset library under
 * `<subject>/textures/<id>/<id>_{diff,nor_gl,arm,disp}_2k.jpg`). Grime and soot use the dirt scan's structure; wear shows
 * rust on metal and weathered bare wood on wood; canvas shows dry mud.
 */
export const WEAR_SCANS: Readonly<Record<string, string>> = Object.freeze({
  grime: 'polyhaven:dirt',
  soot: 'polyhaven:dirt',
  'wear:metal': 'polyhaven:rust_coarse_01',
  'wear:wood': 'polyhaven:wood_peeling_paint_weathered',
  'wear:canvas': 'polyhaven:brown_mud_dry',
  fade: 'polyhaven:distressed_painted_planks',
});

/** One of the scanned sets as loaded textures (any object the materials package's `layered()` takes as a map). */
export interface WearScanMaps<T> {
  readonly map?: T;
  readonly normalMap?: T;
  readonly heightMap?: T;
  readonly metalRoughnessMap?: T;
}
/** A layer of `@margoengine/materials/layered`, in its own shape so no materials import is needed. */
export interface WearLayer<T> {
  map?: T;
  normalMap?: T;
  heightMap?: T;
  metalRoughnessMap?: T;
  color: [number, number, number];
  roughness: number;
  metalness: number;
  vertexChannel: 'r' | 'g' | 'b' | 'a';
  tiling: [number, number];
  opacity: number;
  heightContrast?: number;
}
/**
 * The `layered()` layers that show an asset's wear on one material: fade, grime, wear, soot, lowest first, each
 * weighted by its mask channel and shown through its scan (the height map makes the scan's own structure decide which
 * texels go first as the mask rises). `tiling` is repeats per UV unit; the kit writes UVs in metres, so 0.5 is one
 * repeat every 2 m.
 */
export function wearLayers<T>(
  substrate: WearSubstrate,
  scans: { grime?: WearScanMaps<T>; wear?: WearScanMaps<T>; soot?: WearScanMaps<T>; fade?: WearScanMaps<T> },
  options: { tiling?: number } = {},
): WearLayer<T>[] {
  const tile = options.tiling ?? 0.5,
    tiling: [number, number] = [tile, tile],
    wood = substrate === 'painted-wood' || substrate === 'canvas';
  const layer = (s: WearScanMaps<T> | undefined, channel: WearLayer<T>['vertexChannel'], rest: Partial<WearLayer<T>>) =>
    ({
      ...s,
      vertexChannel: channel,
      tiling,
      opacity: 1,
      heightContrast: 0.08,
      roughness: 1,
      metalness: 0,
      color: [1, 1, 1],
      ...rest,
    }) as WearLayer<T>;
  const out: WearLayer<T>[] = [];
  if (substrate !== 'glass' && substrate !== 'bare-iron')
    out.push(
      layer(scans.fade, 'a', { color: [0.78, 0.74, 0.68], roughness: 0.85, opacity: 0.55, heightMap: undefined }),
    );
  out.push(layer(scans.grime, 'r', { color: [0.32, 0.27, 0.21], roughness: 0.95 }));
  if (substrate !== 'glass' && substrate !== 'rubber')
    out.push(
      layer(
        scans.wear,
        'g',
        wood ? { roughness: 0.9 } : { roughness: 0.8, metalness: substrate === 'brass' ? 1 : 0.1 },
      ),
    );
  out.push(layer(scans.soot, 'b', { color: [0.035, 0.032, 0.03], roughness: 0.95 }));
  return out;
}

/** Why an asset fails the "too clean" gate. */
export type WearFindingCode =
  | 'wear-missing'
  | 'wear-invalid'
  | 'wear-clean'
  | 'wear-uniform'
  | 'wear-identical'
  | 'wear-stale';
/** One finding of {@link wearFindings}. */
export interface WearFinding {
  readonly code: WearFindingCode;
  readonly asset: string;
  readonly message: string;
}
/** One asset for the gate: its id, its asset.json wear record, and the masks read back from its exported file. */
export interface WearGateInput {
  readonly id: string;
  readonly record?: WearRecord | undefined;
  /** COLOR_0 of each LOD0 mesh as read from the file; absent or empty when the file has none. */
  readonly masks?: readonly ArrayLike<number>[];
}
/**
 * The "too clean" gate over a set of library assets (a consist, a fleet, a library folder). Fails closed: an asset
 * without a wear record or without masks in its file fails; so does one that is perfectly clean, one with grime spread
 * evenly everywhere, one whose record no longer matches its file, and any two assets whose masks are the same.
 */
export function wearFindings(assets: readonly WearGateInput[]): WearFinding[] {
  const out: WearFinding[] = [],
    add = (code: WearFindingCode, asset: string, why: string) => out.push({ code, asset, message: `${asset}: ${why}` });
  const measured: { id: string; masks: readonly ArrayLike<number>[]; stats: WearStats }[] = [];
  for (const a of assets) {
    const vertices = a.masks?.reduce((n, m) => n + Math.floor(m.length / 4), 0) ?? 0;
    if (!a.record || a.record.format !== 'margo-wear') {
      add(
        'wear-missing',
        a.id,
        'has no imperfection record in its asset.json; weather it with @margoengine/vehicles/wear',
      );
      continue;
    }
    if (!vertices) {
      add('wear-missing', a.id, 'has no wear masks (COLOR_0) in its file; export the masks with the geometry');
      continue;
    }
    // Less-than against NaN is never true, so a NaN or out-of-range mask would pass every check below.
    const bad = (a.masks as readonly ArrayLike<number>[]).some((m) =>
      Array.prototype.some.call(m, (x: number) => !(x >= 0 && x <= 1)),
    );
    if (bad) {
      add(
        'wear-invalid',
        a.id,
        'has wear masks that are not numbers from 0 to 1 (NaN, infinite or out of range); re-export the masks',
      );
      continue;
    }
    if ((a.masks as readonly ArrayLike<number>[]).some((m) => m.length < 4)) {
      add('wear-missing', a.id, 'has a LOD0 primitive without wear masks (COLOR_0); export the masks with every piece');
      continue;
    }
    const stats = measureWear(a.masks as readonly ArrayLike<number>[]);
    measured.push({ id: a.id, masks: a.masks as readonly ArrayLike<number>[], stats });
    if (stats.fingerprint !== a.record.stats?.fingerprint)
      add(
        'wear-stale',
        a.id,
        `its masks (${stats.fingerprint}) are not the ones its record describes (${a.record.stats?.fingerprint}); re-export`,
      );
    const [g, w, s, f] = stats.mean;
    if (g < 0.04 && w < 0.03 && s < 0.03 && f < 0.03)
      add(
        'wear-clean',
        a.id,
        `is too clean (mean grime ${g.toFixed(3)}, wear ${w.toFixed(3)}); every library asset shows its service`,
      );
    const cv = stats.std[0] / Math.max(stats.mean[0], 1e-9);
    if (stats.coverage[0] > 0.85 && cv < 0.25)
      add(
        'wear-uniform',
        a.id,
        `has grime over ${(stats.coverage[0] * 100).toFixed(0)} % of it, evenly (spread ${cv.toFixed(2)}); grime follows its causes`,
      );
  }
  for (let i = 0; i < measured.length; i++)
    for (let j = i + 1; j < measured.length; j++) {
      const a = measured[i],
        b = measured[j];
      // Meshes are paired in order by equal length, so one asset's extra piece (other lettering, one more patch) or a
      // missing one does not hide a copied wear: the pair is the same when the paired meshes, at least half of the
      // smaller asset, wear the same. Comparing whole assets of equal vertex totals only let any such pair through.
      let diff = 0,
        paired = 0,
        from = 0;
      for (const x of a.masks) {
        let n = from;
        while (n < b.masks.length && b.masks[n].length !== x.length) n++;
        if (n === b.masks.length) continue;
        const y = b.masks[n];
        from = n + 1;
        paired += x.length / 4;
        for (let k = 0; k < x.length; k++) diff += Math.abs(x[k] - y[k]);
      }
      if (paired >= 0.5 * Math.min(a.stats.vertices, b.stats.vertices) && diff / (paired * 4) < 0.003)
        add(
          'wear-identical',
          `${a.id} and ${b.id}`,
          'wear the same; seed each instance by its id and livery (wearSeed)',
        );
    }
  return out;
}
