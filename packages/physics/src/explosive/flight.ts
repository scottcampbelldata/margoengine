// Fragment flight (FIRE-05): the TypeScript twin of the explosive kernel's `fly` (explosive-kernel/src/lib.rs). The same
// operations in the same order, so the kernel and this give the same bits: a waiting fragment whose launch time is before
// the step's end starts flying; a flying one loses speed s to s / (1 + k s dt) along its velocity, with k its drag at its
// Mach number at the step's start (quadratic drag alone, exactly over the step for that k; drag.ts), gains gravity and
// moves. It lands where its path over the step first passes below the ground or the terrain bed: the path is swept, so a
// fast fragment cannot pass through a ridge thinner than one step's travel. The bed is flat on each of its triangles, so
// along the path its height is linear between the places the path crosses a grid line or a triangle's diagonal; the walk
// visits those crossings in order and solves the first piece where the path goes under for the point where it does.
import { DRAG_WORDS, MACH_STEPS, machDragRise, machDragTable, SOUND_SPEED } from './drag.js';

/** A bed's grid for landing: its f32 vertex elevations (columns + 1 by rows + 1, row-major down each column) and shape. */
export interface FlightBed {
  readonly elevations: Float32Array;
  readonly columns: number;
  readonly rows: number;
  readonly width: number;
  readonly depth: number;
  readonly centre: readonly [number, number];
}

const WORDS = 8;
const WAITING = 0;
const FLYING = 1;
const LANDED = 2;
const FLAT: readonly [number, number, number] = [0, 1, 0];

/** The bed's elevation at (x, z), as `BedSurface.sample` computes it. */
export function bedHeight(bed: FlightBed, x: number, z: number): number {
  const { columns, rows, width, depth, centre } = bed,
    h = bed.elevations,
    u = Math.min(columns, Math.max(0, ((x - centre[0]) / width + 0.5) * columns)),
    v = Math.min(rows, Math.max(0, ((z - centre[1]) / depth + 0.5) * rows)),
    c = Math.min(columns - 1, Math.floor(u)),
    r = Math.min(rows - 1, Math.floor(v)),
    s = u - c,
    t = v - r,
    stride = rows + 1,
    a = h[r + stride * c]!,
    b = h[r + 1 + stride * c]!,
    d = h[r + stride * (c + 1)]!,
    e = h[r + 1 + stride * (c + 1)]!;
  return s + t <= 1 ? a + s * (d - a) + t * (b - a) : e + (1 - s) * (b - e) + (1 - t) * (d - e);
}

/**
 * The bed's upward unit normal at (x, z) on the triangle `bedHeight` samples there (flat beyond the grid's border):
 * [nx, ny, nz].
 */
export function bedNormal(bed: FlightBed, x: number, z: number): [number, number, number] {
  const { columns, rows, width, depth, centre } = bed,
    h = bed.elevations,
    ru = ((x - centre[0]) / width + 0.5) * columns,
    rv = ((z - centre[1]) / depth + 0.5) * rows,
    u = Math.min(columns, Math.max(0, ru)),
    v = Math.min(rows, Math.max(0, rv)),
    c = Math.min(columns - 1, Math.floor(u)),
    r = Math.min(rows - 1, Math.floor(v)),
    s = u - c,
    t = v - r,
    stride = rows + 1,
    a = h[r + stride * c]!,
    b = h[r + 1 + stride * c]!,
    d = h[r + stride * (c + 1)]!,
    e = h[r + 1 + stride * (c + 1)]!;
  let du = s + t <= 1 ? d - a : e - b,
    dv = s + t <= 1 ? b - a : e - d;
  if (ru < 0 || ru > columns) du = 0;
  if (rv < 0 || rv > rows) dv = 0;
  const hx = (du * columns) / width,
    hz = (dv * rows) / depth;
  const n = Math.sqrt(hx * hx + 1 + hz * hz);
  return [-hx / n, 1 / n, -hz / n];
}

/**
 * Rock's rebound from rock and concrete (Y. Wang, W. Jiang, S. Cheng, P. Song and C. Mao, "Effects of the impact angle on
 * the coefficient of restitution in rockfall analysis based on a medium-scale laboratory test", Nat. Hazards Earth Syst.
 * Sci. 18, 2018, 3045-3061, Table 1): the normal coefficient Rn = k / (sin a + s0) and the tangential Rt = c + d sin a of
 * the impact angle a to the surface, fitted on their 10 cm limestone blocks' twelve conditions and held on their 20 cm
 * blocks' twelve within the tests' own scatter. A rebound rising less than `rest` metres ends the flight.
 */
export const BOUNCE = {
  k: 0.3893,
  s0: 0.115,
  c: 0.4789,
  d: 0.4803,
  rest: 0.01,
  soil: 0.315,
  soilTangential: 0.712,
} as const;

/**
 * What the fragments land on: rock (Wang et al.'s rebound, above) or soil and loose debris, whose normal and tangential
 * coefficients are BOUNCE.soil 0.315 and BOUNCE.soilTangential 0.712, the means M. E. Robotham, H. Wang and G. Walton
 * measured on an uncovered limestone blast pile in an English quarry ("Assessment of risk from rockfall from active and
 * abandoned quarry slopes", Trans. Instn Min. Metall. A 104, 1995, A25-A33; standard deviations 0.064 and 0.116), and
 * held on T. J. Pfeiffer and T. D. Bowen's soft soil slopes (Bull. Assoc. Eng. Geol. 26(1), 1989, 135-146: 0.28 to 0.32
 * and 0.80 to 0.83), both as Rocscience's coefficient of restitution table restates them.
 */
export type LandingSurface = 'rock' | 'soil';

/**
 * The rebound of velocity `v` off a surface of unit normal `n` (pointing out of it), by the landing law of
 * {@link flyFragments}: null where it would rise less than BOUNCE.rest under gravity of magnitude `g` (it stops there).
 */
export function rebound(
  v: readonly [number, number, number],
  n: readonly [number, number, number],
  surface: LandingSurface,
  g: number,
): [number, number, number] | null {
  const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  const speed = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  const sine = vn < 0 && speed > 0 ? -vn / speed : 0;
  const up = surface === 'soil' ? BOUNCE.soil * -vn : (BOUNCE.k * -vn) / (sine + BOUNCE.s0);
  if (!(up > Math.sqrt(2 * g * BOUNCE.rest))) return null;
  const rt = surface === 'soil' ? BOUNCE.soilTangential : BOUNCE.c + BOUNCE.d * sine;
  let rx = (v[0] - vn * n[0]) * rt + up * n[0],
    ry = (v[1] - vn * n[1]) * rt + up * n[1],
    rz = (v[2] - vn * n[2]) * rt + up * n[2];
  const out = rx * rx + ry * ry + rz * rz;
  if (out > speed * speed) {
    const cut = speed / Math.sqrt(out);
    rx *= cut;
    ry *= cut;
    rz *= cut;
  }
  return [rx, ry, rz];
}

/** The bed's highest vertex: no path above it can meet the bed. */
export function bedTop(bed: FlightBed): number {
  let top = -Infinity;
  const h = bed.elevations;
  for (let i = 0; i < h.length; i++) top = Math.max(top, h[i]!);
  return top;
}

/** The first grid line k from lo to hi that p0 + t dp crosses for t > 0 (dp not 0), or a k past the range. */
function firstLine(p0: number, dp: number, lo: number, hi: number): number {
  if (dp > 0) return Math.max(lo, Math.floor(p0) + 1);
  return Math.min(hi, -Math.floor(-p0) - 1);
}

/** Where along the path (0 to 1 over the step) the line k is crossed; infinity once k leaves lo to hi or dp is 0. */
function lineAt(k: number, p0: number, dp: number, lo: number, hi: number): number {
  if (dp === 0 || k < lo || k > hi) return Infinity;
  return (k - p0) / dp;
}

/**
 * The first point along the path from (x0, y0, z0) to (x1, y1, z1), as a share of it from 0 to 1, where it goes from on or
 * above the bed to below it; 1 when it starts and ends below without coming up; -1 when it does not go below.
 */
export function sweepBed(
  bed: FlightBed,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): number {
  const { columns, rows, width, depth, centre } = bed;
  const u0 = ((x0 - centre[0]) / width + 0.5) * columns,
    u1 = ((x1 - centre[0]) / width + 0.5) * columns,
    v0 = ((z0 - centre[1]) / depth + 0.5) * rows,
    v1 = ((z1 - centre[1]) / depth + 0.5) * rows;
  const du = u1 - u0,
    dv = v1 - v0,
    w0 = u0 + v0,
    dw = du + dv,
    diagonals = columns + rows;
  const su = du > 0 ? 1 : -1,
    sv = dv > 0 ? 1 : -1,
    sw = dw > 0 ? 1 : -1;
  let ku = firstLine(u0, du, 0, columns),
    kv = firstLine(v0, dv, 0, rows),
    kw = firstLine(w0, dw, 0, diagonals);
  let tu = lineAt(ku, u0, du, 0, columns),
    tv = lineAt(kv, v0, dv, 0, rows),
    tw = lineAt(kw, w0, dw, 0, diagonals);
  let ta = 0,
    fa = y0 - bedHeight(bed, x0, z0);
  for (;;) {
    const tb = Math.min(1, Math.min(tu, Math.min(tv, tw)));
    const fb = y0 + tb * (y1 - y0) - bedHeight(bed, x0 + tb * (x1 - x0), z0 + tb * (z1 - z0));
    if (fb < 0 && fa >= 0) return ta + (tb - ta) * (fa / (fa - fb));
    if (!(tb < 1)) return fb < 0 ? 1 : -1;
    if (tu === tb) {
      ku += su;
      tu = lineAt(ku, u0, du, 0, columns);
    }
    if (tv === tb) {
      kv += sv;
      tv = lineAt(kv, v0, dv, 0, rows);
    }
    if (tw === tb) {
      kw += sw;
      tw = lineAt(kw, w0, dw, 0, diagonals);
    }
    ta = tb;
    fa = fb;
  }
}

/** Words of a fragment's first ground contact: time (s, negative before it lands), x, y, z (m) and kinetic energy (J). */
export const LANDING_WORDS = 5;

/**
 * Steps the fragments; returns [flying after the step, fragment steps taken]. `drag` holds `DRAG_WORDS` a fragment (k0, a,
 * b; drag.ts), `mach` the drag-rise table (default `machDragTable()`) and `scale` its steps per m/s (default sea-level air).
 */
export function flyFragments(
  f: Float64Array,
  drag: Float64Array,
  launch: Float64Array,
  count: number,
  dt: number,
  end: number,
  g: readonly [number, number, number],
  ground: number,
  bed: FlightBed | null,
  mach: Float64Array = machDragTable(),
  scale: number = MACH_STEPS / SOUND_SPEED,
  surface: LandingSurface = 'soil',
  landings: Float64Array | null = null,
): [number, number] {
  const soil = surface === 'soil' ? 1 : 0;
  let flying = 0,
    steps = 0;
  const gx = g[0] * dt,
    gy = g[1] * dt,
    gzdt = g[2] * dt;
  const top = bed ? bedTop(bed) : ground;
  // A rebound slower than this along the surface's normal rises less than BOUNCE.rest: the fragment comes to rest.
  const still = Math.sqrt(2 * Math.sqrt(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]) * BOUNCE.rest);
  for (let i = 0; i < count; i++) {
    const o = i * WORDS;
    let state = f[o + 7]!;
    if (state === WAITING && launch[i]! < end) state = FLYING;
    if (state !== FLYING) {
      f[o + 7] = state;
      continue;
    }
    const vx = f[o + 3]!,
      vy = f[o + 4]!,
      vz = f[o + 5]!;
    const s = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const d = i * DRAG_WORDS;
    const k = drag[d]! * machDragRise(mach, s, scale, drag[d + 1]!, drag[d + 2]!);
    const keep = 1 / (1 + k * s * dt);
    const nx = vx * keep + gx,
      ny = vy * keep + gy,
      nz = vz * keep + gzdt;
    const x0 = f[o]!,
      y0 = f[o + 1]!,
      z0 = f[o + 2]!;
    const x = x0 + nx * dt,
      y = y0 + ny * dt,
      z = z0 + nz * dt;
    steps++;
    let at = -1;
    if (Math.min(y0, y) < top) {
      if (bed) at = sweepBed(bed, x0, y0, z0, x, y, z);
      else if (y < ground) at = y0 >= ground ? (y0 - ground) / (y0 - y) : 1;
    }
    if (at >= 0) {
      const lx = x0 + at * (x - x0),
        lz = z0 + at * (z - z0);
      f[o] = lx;
      f[o + 1] = bed ? bedHeight(bed, lx, lz) : ground;
      f[o + 2] = lz;
      // The first ground contact: when within the step, where, and the kinetic energy it came down with.
      if (landings) {
        const l = i * LANDING_WORDS;
        if (landings[l]! < 0) {
          landings[l] = end - dt + at * dt;
          landings[l + 1] = lx;
          landings[l + 2] = f[o + 1]!;
          landings[l + 3] = lz;
          landings[l + 4] = 0.5 * f[o + 6]! * (nx * nx + ny * ny + nz * nz);
        }
      }
      // The rebound: the normal part of the velocity turned back to Rn of itself, the tangential part kept at Rt, no faster
      // than it came; a rebound too slow to rise BOUNCE.rest ends the flight there.
      const normal = bed ? bedNormal(bed, lx, lz) : FLAT;
      const vn = nx * normal[0] + ny * normal[1] + nz * normal[2];
      const speed = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const sine = vn < 0 && speed > 0 ? -vn / speed : 0;
      const up = soil === 1 ? BOUNCE.soil * -vn : (BOUNCE.k * -vn) / (sine + BOUNCE.s0);
      if (!(up > still)) {
        f[o + 3] = f[o + 4] = f[o + 5] = 0;
        f[o + 7] = LANDED;
      } else {
        const rt = soil === 1 ? BOUNCE.soilTangential : BOUNCE.c + BOUNCE.d * sine;
        let rx = (nx - vn * normal[0]) * rt + up * normal[0],
          ry = (ny - vn * normal[1]) * rt + up * normal[1],
          rz = (nz - vn * normal[2]) * rt + up * normal[2];
        const out = rx * rx + ry * ry + rz * rz;
        if (out > speed * speed) {
          const cut = speed / Math.sqrt(out);
          rx *= cut;
          ry *= cut;
          rz *= cut;
        }
        f[o + 3] = rx;
        f[o + 4] = ry;
        f[o + 5] = rz;
        f[o + 7] = FLYING;
        flying++;
      }
    } else {
      f[o] = x;
      f[o + 1] = y;
      f[o + 2] = z;
      f[o + 3] = nx;
      f[o + 4] = ny;
      f[o + 5] = nz;
      f[o + 7] = FLYING;
      flying++;
    }
  }
  return [flying, steps];
}
