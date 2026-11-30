// Shielding and channelling of a blast by buildings and terrain (FIRE-04). A body or face the charge cannot see takes the
// wave diffracted over the obstacle's nearest edge or crest: the blast at the bent path's length, its strength the larger of
// Whitham's geometrical shock dynamics for the edge's turning (Whitham 1957; the area-Mach relation of Chester, Chisnell and
// Whitham) and half the incident, the linear diffraction value at the shadow boundary that weak shocks keep deep in the
// shadow, where shock dynamics loses them (Ridoux et al. 2019). Checked against Gajewski and Sielicki's field trials behind a
// building corner and Gabriel et al.'s two lab scales of them (2023). A wall that faces the charge reflects a second wave to
// what stands in front of it (channelling), from the charge's image in the wall's plane.
import type { Vec3 } from '@margoengine/math';
import { atan2, hypot } from '@margoengine/math/pinned';
import { type BlastPoint, dynamicPressure, reflectedOverpressure } from './blast.js';

const GAMMA = 1.4;

/** Chester-Chisnell-Whitham's K(M), the area-Mach relation's factor: (1/A) dA/dM = -2 M / ((M^2 - 1) K). */
function chisnellK(M: number): number {
  const m2 = M * M;
  const mu = Math.sqrt(((GAMMA - 1) * m2 + 2) / (2 * GAMMA * m2 - (GAMMA - 1)));
  return 2 / ((1 + (2 * (1 - mu * mu)) / ((GAMMA + 1) * mu)) * (2 * mu + 1 + 1 / m2));
}

/** dw/dM of shock dynamics' Riemann invariant w(M) (theta + w and theta - w run along the characteristics). */
function omegaSlope(M: number): number {
  return Math.sqrt(2 / ((M * M - 1) * chisnellK(M)));
}

/** w(M) from 1 to `M`, by the midpoint rule in u with M = 1 + u^2 (its slope's 1/sqrt(M - 1) is then smooth). */
let OMEGA: Float64Array | null = null;
const OMEGA_STEP = 0.01,
  OMEGA_TOP = 12;
function omegaTable(): Float64Array {
  if (OMEGA) return OMEGA;
  const n = Math.round((OMEGA_TOP - 1) / OMEGA_STEP);
  const table = new Float64Array(n + 1);
  // Accumulate over M in steps, each step integrated in u.
  let prev = 0;
  for (let i = 1; i <= n; i++) {
    const a = Math.sqrt((i - 1) * OMEGA_STEP),
      b = Math.sqrt(i * OMEGA_STEP);
    const k = 16;
    let s = 0;
    for (let j = 0; j < k; j++) {
      const u = a + ((j + 0.5) * (b - a)) / k;
      s += omegaSlope(1 + u * u) * 2 * u;
    }
    prev += (s * (b - a)) / k;
    table[i] = prev;
  }
  OMEGA = table;
  return table;
}

/** w(M), radians. */
export function shockDynamicsOmega(M: number): number {
  const table = omegaTable();
  const x = (Math.min(Math.max(M, 1), OMEGA_TOP) - 1) / OMEGA_STEP;
  const i = Math.min(Math.floor(x), table.length - 2);
  return table[i]! + (table[i + 1]! - table[i]!) * (x - i);
}

/** The Mach number whose w is `w` (1 at or below 0). */
function machOfOmega(w: number): number {
  if (!(w > 0)) return 1;
  const table = omegaTable();
  let lo = 0,
    hi = table.length - 1;
  if (w >= table[hi]!) return OMEGA_TOP;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table[mid]! < w) lo = mid;
    else hi = mid;
  }
  return 1 + (lo + (w - table[lo]!) / (table[hi]! - table[lo]!)) * OMEGA_STEP;
}

/**
 * The share of its side-on overpressure `p` (Pa, in air at `ambient` Pa) a shock keeps after turning `turn` radians round a
 * convex edge into its shadow: Whitham's wall shock, w(Ms) - w(Mw) = turn, or half, whichever is more.
 */
export function shadowFactor(p: number, turn: number, ambient = 101325): number {
  if (!(turn > 0) || !(p > 0)) return 1;
  const Ms = Math.sqrt(1 + ((GAMMA + 1) / (2 * GAMMA)) * (p / ambient));
  const Mw = machOfOmega(shockDynamicsOmega(Ms) - turn);
  const pw = ((2 * GAMMA) / (GAMMA + 1)) * (Mw * Mw - 1) * ambient;
  return Math.min(1, Math.max(pw / p, 0.5));
}

/** An axis-aligned box an obstacle fills. */
export interface Obstacle {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Whether the segment from `a` to `b` passes through the inside of `box` (touching its surface does not count). */
export function segmentHitsBox(a: Vec3, b: Vec3, box: Obstacle, margin = 1e-6): boolean {
  let t0 = 0,
    t1 = 1;
  for (let k = 0; k < 3; k++) {
    const d = b[k]! - a[k]!;
    const lo = box.min[k]! + margin,
      hi = box.max[k]! - margin;
    if (!(hi > lo)) return false;
    if (Math.abs(d) < 1e-15) {
      if (a[k]! <= lo || a[k]! >= hi) return false;
      continue;
    }
    let u = (lo - a[k]!) / d,
      v = (hi - a[k]!) / d;
    if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u);
    t1 = Math.min(t1, v);
    if (t0 >= t1) return false;
  }
  return true;
}

/** A path bent round one edge or crest: its length, m, the point it bends at, and how far it turns there, radians. */
export interface BentPath {
  readonly length: number;
  readonly via: Vec3;
  readonly turn: number;
}

function bend(a: Vec3, p: Vec3, b: Vec3): BentPath {
  const u: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]],
    v: Vec3 = [b[0] - p[0], b[1] - p[1], b[2] - p[2]];
  const lu = hypot(u[0], u[1], u[2]),
    lv = hypot(v[0], v[1], v[2]);
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const cx = u[1] * v[2] - u[2] * v[1],
    cy = u[2] * v[0] - u[0] * v[2],
    cz = u[0] * v[1] - u[1] * v[0];
  return { length: lu + lv, via: p, turn: atan2(hypot(cx, cy, cz), dot) };
}

/** The shortest path from `a` to `b` through a point of the segment from `p` to `q` (golden section: the length is convex). */
function overEdge(a: Vec3, b: Vec3, p: Vec3, q: Vec3): BentPath {
  const at = (s: number): Vec3 => [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s];
  const len = (s: number) => {
    const x = at(s);
    return hypot(x[0] - a[0], x[1] - a[1], x[2] - a[2]) + hypot(b[0] - x[0], b[1] - x[1], b[2] - x[2]);
  };
  const g = 0.6180339887498949;
  let lo = 0,
    hi = 1,
    x1 = hi - g * (hi - lo),
    x2 = lo + g * (hi - lo),
    f1 = len(x1),
    f2 = len(x2);
  for (let i = 0; i < 60; i++) {
    if (f1 < f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - g * (hi - lo);
      f1 = len(x1);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + g * (hi - lo);
      f2 = len(x2);
    }
  }
  return bend(a, at((lo + hi) / 2), b);
}

/**
 * The path from `a` to `b` round `box` if the box blocks the straight one (null if it does not): the shortest over its top
 * edges and round its upright edges (the ground under it is not a way round).
 */
export function pathRoundBox(a: Vec3, b: Vec3, box: Obstacle): BentPath | null {
  if (!segmentHitsBox(a, b, box)) return null;
  const { min, max } = box;
  const corners: [number, number][] = [
    [min[0], min[2]],
    [max[0], min[2]],
    [max[0], max[2]],
    [min[0], max[2]],
  ];
  let best: BentPath | null = null;
  for (let i = 0; i < 4; i++) {
    const [x, z] = corners[i]!;
    const [nx, nz] = corners[(i + 1) % 4]!;
    for (const path of [
      overEdge(a, b, [x, min[1], z], [x, max[1], z]),
      overEdge(a, b, [x, max[1], z], [nx, max[1], nz]),
    ])
      if (!best || path.length < best.length) best = path;
  }
  return best;
}

/**
 * The path from `a` to `b` over the terrain `ground(x, z)` if a crest blocks the straight one (null if not): bent at the
 * highest point above the line among `samples` along it.
 */
export function pathOverGround(
  a: Vec3,
  b: Vec3,
  ground: (x: number, z: number) => number,
  samples = 32,
): BentPath | null {
  let worst = 0,
    crest: Vec3 | null = null;
  for (let i = 1; i < samples; i++) {
    const s = i / samples;
    const x = a[0] + (b[0] - a[0]) * s,
      z = a[2] + (b[2] - a[2]) * s;
    const h = ground(x, z);
    const above = h - (a[1] + (b[1] - a[1]) * s);
    if (above > worst) {
      worst = above;
      crest = [x, h, z];
    }
  }
  return crest ? bend(a, crest, b) : null;
}

/** A blast point with its overpressures, impulses and dynamic pressure scaled by `k` (its timing unchanged). */
export function scaleBlast(point: BlastPoint, k: number, ambient = 101325): BlastPoint {
  if (k === 1) return point;
  const ps = point.overpressure * k;
  return {
    ...point,
    overpressure: ps,
    impulse: point.impulse * k,
    reflected: ps > 0 ? reflectedOverpressure(ps, ambient) : 0,
    // The reflected pulse keeps its shape: its impulse scales with its peak.
    reflectedImpulse:
      ps > 0 && point.reflected > 0
        ? (point.reflectedImpulse * reflectedOverpressure(ps, ambient)) / point.reflected
        : 0,
    dynamic: dynamicPressure(ps, ambient),
    negativeImpulse: point.negativeImpulse * k,
    underpressure: point.underpressure * k,
    reflectedNegativeImpulse: point.reflectedNegativeImpulse * k,
    reflectedUnderpressure: point.reflectedUnderpressure * k,
  };
}

/** A wall a blast can reflect off: its centre, outward unit normal, and half its width and height in its plane. */
export interface Wall {
  readonly centre: Vec3;
  readonly normal: Vec3;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

/**
 * The wave an upright wall reflects from a charge at `src` to `target` (both in front of it), as the charge's image in its plane: the
 * image's distance, the point it reflects at, and the cosine of the angle of incidence there; null where the reflection
 * point falls off the wall or either is behind it.
 */
export function wallImage(src: Vec3, target: Vec3, wall: Wall): { distance: number; at: Vec3; cos: number } | null {
  const n = wall.normal,
    c = wall.centre;
  const ds = (src[0] - c[0]) * n[0] + (src[1] - c[1]) * n[1] + (src[2] - c[2]) * n[2];
  const dt = (target[0] - c[0]) * n[0] + (target[1] - c[1]) * n[1] + (target[2] - c[2]) * n[2];
  if (!(ds > 0 && dt > 0)) return null;
  const image: Vec3 = [src[0] - 2 * ds * n[0], src[1] - 2 * ds * n[1], src[2] - 2 * ds * n[2]];
  // Where the image's ray to the target crosses the plane.
  const s = ds / (ds + dt);
  const at: Vec3 = [
    image[0] + (target[0] - image[0]) * s,
    image[1] + (target[1] - image[1]) * s,
    image[2] + (target[2] - image[2]) * s,
  ];
  // In the wall (an upright one): within half its height of its centre, within half its width along it.
  const off: Vec3 = [at[0] - c[0], at[1] - c[1], at[2] - c[2]];
  if (Math.abs(off[1]) > wall.halfHeight + 1e-9 || hypot(off[0], 0, off[2]) > wall.halfWidth + 1e-9) return null;
  const distance = hypot(target[0] - image[0], target[1] - image[1], target[2] - image[2]);
  const toAt = hypot(at[0] - src[0], at[1] - src[1], at[2] - src[2]);
  return { distance, at, cos: toAt > 0 ? ds / toAt : 1 };
}

/**
 * A Mach reflection's reflected wave carries this share of a rigid wall's image (the regular reflection's excess): its
 * incident wave mostly runs on along the wall as the stem. Calibrated on gauge A's second peak beside Gajewski and
 * Sielicki's building corner: the middle of the span all three measured sets share (90 to 102 kPa; field mean 106, lab
 * means 125 and 97, Gabriel et al. 2023).
 */
export const MACH_ECHO = 0.35;

/**
 * When a wall's reflected wave reaches `target`, s after the detonation: the incident reaches the reflection point `at`
 * (`toWall`, s), and the reflected wave, weak, runs on at the sound speed of the air the incident shock has heated and set
 * moving (Rankine-Hugoniot behind a shock of side-on overpressure `p`, the incident's at the target), plus that air's
 * speed along its way. `incident` is the unit direction the incident wave travels at the target.
 */
export function echoArrival(
  toWall: number,
  at: Vec3,
  target: Vec3,
  incident: Vec3,
  p: number,
  ambient: number,
  c0: number,
): number {
  const d: Vec3 = [target[0] - at[0], target[1] - at[1], target[2] - at[2]];
  const L = hypot(d[0], d[1], d[2]);
  if (!(L > 0)) return toWall;
  const m2 = 1 + ((GAMMA + 1) / (2 * GAMMA)) * (Math.max(p, 0) / ambient);
  const Ms = Math.sqrt(m2);
  const u1 = ((2 * c0) / (GAMMA + 1)) * (Ms - 1 / Ms);
  const c1 =
    c0 * Math.sqrt(((2 * GAMMA * m2 - (GAMMA - 1)) * ((GAMMA - 1) * m2 + 2)) / ((GAMMA + 1) * (GAMMA + 1) * m2));
  const along = (d[0] * incident[0] + d[1] * incident[1] + d[2] * incident[2]) / L;
  return toWall + L / Math.max(c1 + u1 * along, c0 * 0.1);
}
