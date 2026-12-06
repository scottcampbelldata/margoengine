// Where a GPU Scatter's instances stand, on the CPU (`@margoengine/scatter/place`): the distribute pass's placement
// rules run in JavaScript, so the same options and seed give the same instances without a GPU, a frame or a read back
// (KB-SCATTER-CPUPLACE1). A film's camera check and its hero trees (`@margoengine/procedural/conifer-hero`
// `heroStand`) learn where every tree of a stand stands before anything draws, and a test can hold a placement in Node.
//
// It mirrors the pass rule by rule, in the pass's order: the stratified candidate grid (one jittered cell per index,
// the integer hash mixed with the seed), `density`, the height and slope rules on the ground, `scale` and `sink`, the
// density map (`densityMap`, nearest texel, byte / 255 as r8unorm stores it), the rectangle exclusions and ground
// paths at the instance's bounding radius (`reach` times its scale, doubled with wind), the clearings and the clumps.
// Camera rules (the view's planes, the LOD distances, `inner`, `edgeThin`, `edgeShrink`) are left out: every instance
// the rules place is returned. Hashes and the grid run in float32 as the pass does; the ground is the height function
// itself where the pass reads a heightmap texture, so an instance on the very edge of a height or slope rule, or of
// a clearing's hash, can come out the other way (see docs/limits.md).
import { instanceMatrix } from './read.js';
import { pathSegments, validateExclusions, type GroundBounds, type GroundPath } from './placement.js';
import type { ScatterClearing, ScatterClumps } from './options.js';

/** The Scatter options the placement reads, as `Scatter.attach` takes them. */
export interface ScatterPlaceOptions {
  readonly count?: number;
  readonly area?: readonly [number, number];
  readonly center?: readonly [number, number, number];
  readonly density?: number;
  readonly minHeight?: number;
  readonly maxHeight?: number;
  readonly maxSlope?: number;
  readonly scale?: readonly [number, number];
  readonly seed?: number;
  readonly sink?: number;
  readonly alignToGround?: number;
  readonly bounds?: readonly [number, number, number, number];
  readonly exclusions?: readonly GroundBounds[];
  readonly paths?: readonly GroundPath[];
  readonly clearings?: readonly ScatterClearing[];
  readonly clumps?: ScatterClumps;
  /** As the Scatter's: the meshes' reach from their origin. Required with `exclusions` or `paths`. */
  readonly reach?: number;
  /** As the Scatter's; only whether it is set counts here (wind doubles the bounding radius). */
  readonly wind?: unknown;
  readonly follow?: unknown;
  readonly thinning?: unknown;
}

/** The ground and density map the GPU reads from textures, given on the CPU. */
export interface ScatterPlaceGround {
  /** Ground height at a world point, metres: the function the Scatter's heightmap was made from. Default 0. */
  readonly height?: (x: number, z: number) => number;
  /** The density map's red channel, row-major, 0 to 255, over `bounds` (row 0 at bounds' min z). */
  readonly densityMap?: { readonly data: ArrayLike<number>; readonly width: number; readonly height: number };
  /**
   * Only candidates whose world XZ this keeps are placed (a query of part of a large scatter, such as the trees near a
   * camera path); the others are skipped before the ground is read. Default all.
   */
  readonly within?: (x: number, z: number) => boolean;
}

/** The instances placed: what `readScatter` gives per ring, for all instances at once. */
export interface ScatterPlacement {
  /** Column-major 4 x 4 world transforms, 16 floats an instance, as `readScatter`'s `transforms`. */
  readonly transforms: Float32Array;
  /** Each instance's candidate index (its slot in the distribute pass). */
  readonly indices: Uint32Array;
}

const f32 = Math.fround;
// The pass's integer hash to [0, 1), its value mixed with the seed first (`hash` in the distribute shader).
const mixer = (value: number, seed: number) => {
  let x = (value ^ seed) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return f32(x) / 4294967296;
};

/**
 * Every instance a Scatter with these options places, on the CPU (see the module header).
 * @throws RangeError for a `follow` or `thinning` scatter (their placement moves with the camera or reads the GPU),
 * `exclusions` or `paths` without `reach`, or a density map whose size does not match its data.
 * @example
 * const { transforms } = scatterPlacements({ count: 5000, area: [200, 200], seed: 4 }, { height: (x, z) => 0.1 * x });
 * transforms.length / 16; // instances placed
 */
export function scatterPlacements(options: ScatterPlaceOptions, ground: ScatterPlaceGround = {}): ScatterPlacement {
  const {
    count = 10000,
    area = [50, 50],
    center = [0, 0, 0],
    density = 1,
    minHeight = -10000,
    maxHeight = 10000,
    maxSlope = 45,
    scale = [0.7, 1.3],
    seed = 1,
    sink = 0,
    alignToGround = 0,
  } = options;
  if (options.follow || options.thinning)
    throw new RangeError(
      'scatterPlacements: a follow or thinning scatter places from the camera or the GPU; leave them out.',
    );
  const exclusions = options.exclusions ?? [],
    segments = pathSegments(options.paths ?? []);
  validateExclusions(exclusions);
  if ((exclusions.length || segments.length) && !(Number.isFinite(options.reach) && options.reach! > 0))
    throw new RangeError('scatterPlacements: exclusions and paths need the Scatter reach.');
  const map = ground.densityMap;
  if (map && !(map.width > 0 && map.height > 0 && map.data.length === map.width * map.height))
    throw new RangeError('scatterPlacements: densityMap data must hold width x height values.');
  if (map && !options.bounds) throw new RangeError('scatterPlacements: a densityMap needs bounds.');
  const heightAt = ground.height ?? (() => 0),
    s = seed >>> 0,
    hash = (v: number) => mixer(v >>> 0, s),
    columns = Math.ceil(Math.sqrt((count * area[0]) / area[1])),
    rows = Math.floor((count + columns - 1) / columns),
    cosSlope = f32(Math.cos((maxSlope * Math.PI) / 180)),
    reach = (options.reach ?? 0) * (options.wind ? 2 : 1),
    bounds = options.bounds,
    clearings = (options.clearings ?? []).map((c) => [
      c.center[0],
      c.center[1],
      c.radius,
      c.inside ? -Math.max(c.falloff ?? 0, 1e-6) : (c.falloff ?? 0),
    ]),
    clumps = options.clumps,
    floats = new Float32Array(8),
    out: number[] = [],
    kept: number[] = [];
  for (let i = 0; i < count; i++) {
    const k = i >>> 0;
    if (hash(Math.imul(k, 7) + 1) > f32(density)) continue;
    const u = f32((f32(i % columns) + hash(Math.imul(k, 7) + 2)) / columns),
      v = f32((f32(Math.floor(i / columns)) + hash(Math.imul(k, 7) + 3)) / rows),
      x = f32((u - 0.5) * area[0] + center[0]),
      z = f32((v - 0.5) * area[1] + center[2]);
    if (ground.within && !ground.within(x, z)) continue;
    const e = 0.05,
      h = heightAt(x, z) + center[1],
      gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e),
      gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e),
      nl = Math.hypot(gx, 1, gz),
      n = [-gx / nl, 1 / nl, -gz / nl];
    if (h < minHeight || h > maxHeight || n[1] < cosSlope) continue;
    const sc = f32(scale[0] + (scale[1] - scale[0]) * hash(Math.imul(k, 7) + 4)),
      radius = reach * sc,
      y = h - sink * sc * (1 + Math.hypot(n[0], n[2]) / Math.max(n[1], 0.2));
    if (map && bounds) {
      const du = (x - bounds[0]) / (bounds[2] - bounds[0]),
        dv = (z - bounds[1]) / (bounds[3] - bounds[1]);
      if (du < 0 || dv < 0 || du >= 1 || dv >= 1) continue;
      const texel = map.data[Math.floor(dv * map.height) * map.width + Math.floor(du * map.width)];
      if (hash(Math.imul(k, 7) + 6) >= f32(texel / 255)) continue;
    }
    if (
      exclusions.some(([ax, az, bx, bz]) => {
        const ox = x - Math.min(Math.max(x, ax), bx),
          oz = z - Math.min(Math.max(z, az), bz);
        return ox * ox + oz * oz <= radius * radius;
      })
    )
      continue;
    if (
      segments.some(([ax, az, bx, bz, half]) => {
        const abx = bx - ax,
          abz = bz - az,
          t = Math.min(1, Math.max(0, ((x - ax) * abx + (z - az) * abz) / Math.max(abx * abx + abz * abz, 1e-20))),
          ox = x - ax - abx * t,
          oz = z - az - abz * t,
          keep = half + radius;
        return ox * ox + oz * oz <= keep * keep;
      })
    )
      continue;
    if (clearings.length) {
      let clear = 1;
      for (const [cx, cz, cr, cf] of clearings) {
        const r = Math.hypot(x - cx, z - cz),
          t = Math.min(1, Math.max(0, (r - cr) / Math.max(Math.abs(cf), 1e-6))),
          sm = t * t * (3 - 2 * t);
        clear *= cf < 0 ? (r <= cr ? 1 : 1 - sm) : r <= cr ? 0 : sm;
      }
      if (hash((Math.imul(k, 7) + 6) ^ 0x2d1b6d2b) >= clear) continue;
    }
    if (clumps) {
      let clump = 0;
      for (let octave = 0; octave < 2; octave++) {
        const second = octave === 1,
          qx = (x / clumps.size) * (second ? 2.17 : 1) + (second ? 19.3 : 0),
          qz = (z / clumps.size) * (second ? 2.17 : 1) + (second ? 7.1 : 0),
          cx = Math.floor(qx),
          cz = Math.floor(qz),
          fx = qx - cx,
          fz = qz - cz,
          ux = fx * fx * (3 - 2 * fx),
          uz = fz * fz * (3 - 2 * fz),
          x0 = Math.imul(cx, 0x8da6b343),
          x1 = Math.imul(cx + 1, 0x8da6b343),
          y0 = Math.imul(cz, 0xd8163841),
          y1 = Math.imul(cz + 1, 0xd8163841),
          lerp = (a: number, b: number, t: number) => a + (b - a) * t;
        clump +=
          (second ? 0.35 : 0.65) *
          lerp(lerp(hash(x0 ^ y0), hash(x1 ^ y0), ux), lerp(hash(x0 ^ y1), hash(x1 ^ y1), ux), uz);
      }
      if (
        hash((Math.imul(k, 7) + 6) ^ 0x5f356495) >=
        Math.min(1, Math.max(0, (clumps.cover - clump) / (clumps.edge ?? 0.2) + 0.5))
      )
        continue;
    }
    const qx = Math.round((n[0] * 0.5 + 0.5) * 4095),
      qz = Math.round((n[2] * 0.5 + 0.5) * 4095);
    floats.set([x, y, z, sc, hash(Math.imul(k, 7) + 5) * 6.2831853, qx + qz * 4096, 0, 0]);
    const m = new Float32Array(16);
    instanceMatrix(floats, 0, alignToGround, m, 0);
    for (const c of m) out.push(c);
    kept.push(i);
  }
  return { transforms: Float32Array.from(out), indices: Uint32Array.from(kept) };
}
