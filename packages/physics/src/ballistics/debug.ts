// The ballistics debug source (BREAK-04, BREAK-05): line segments for `@margoengine/physics/debug-view`'s `add(source)`
// or `@margoengine/lines`. Each shot's trail as it flies, each recorded strike (its path through or along what it
// struck, coloured by kind, the line it came in on and the way it left), the holes' mouths and exits, and the cone a
// gun's dispersion throws its rounds into. Our own design.
import { cos, sin } from '@margoengine/math/pinned';
import type { DebugColor, DebugLines } from '../debug.js';
import type { Dispersion } from './dispersion.js';
import { ballisticsError } from './errors.js';
import { SHOT_WORDS, STRIKE_WORDS } from './solver.js';

type Vec3 = readonly [number, number, number];

/** What {@link BallisticsDebug} reads: a `BallisticsSolver`, or anything with its rows. */
export interface BallisticsDebugSolver {
  shotRows(): Float64Array;
  strikeRecords(): Float64Array;
  readonly strikesRecorded: number;
}

/** A gun's dispersion cone: the launch lines its rounds' jump spreads them over, out to `range` along the line of fire. */
export interface DispersionCone {
  /** The muzzle, m. */
  readonly muzzle: Vec3;
  /** The aimed launch velocity or any vector along the line of fire (an `aim()` result's velocity, say). */
  readonly direction: Vec3;
  /** The gun's spreads as `disperse` takes them (`M855_M4`, say); only the jump spreads open the cone. */
  readonly dispersion: Dispersion;
  /** How far along the line of fire it is drawn, m, above 0 up to 1e5. */
  readonly range: number;
  /** Standard deviations of jump at its rim, above 0 up to 10 (default 2: about 86% of rounds inside). */
  readonly sigmas?: number;
}

/** Colours of {@link BallisticsDebugOptions.style}. */
export interface BallisticsDebugStyle {
  /** A flying shot's trail (default `[0.95, 0.95, 0.9, 0.9]`). */
  trail?: DebugColor;
  /** A shot that ended or lodged (default `[0.55, 0.55, 0.55, 0.6]`). */
  ended?: DebugColor;
  /** Strikes by the strikes ring's kind 1 to 6: through, lodged, bounded off a body, bounded off the ground, stayed in
   * the ground, a tracked body's collision (default red, orange, yellow, cyan, blue, magenta). */
  kinds?: readonly DebugColor[];
  /** Holes' mouths and exits (default `[0.3, 1, 0.45, 1]`). */
  hole?: DebugColor;
  /** Dispersion cones (default `[1, 0.85, 0.2, 0.8]`). */
  cone?: DebugColor;
}

/** Options of {@link BallisticsDebug}; every field has a default. */
export interface BallisticsDebugOptions {
  /** Points kept of each shot's trail, 2 to 4,096, or false for no trails (default 128: one a frame). */
  trails?: number | false;
  /** The strikes ring's records: path, the line in and the way out (default true; drawn only when the solver keeps one). */
  strikes?: boolean;
  /** The holes' mouths and exits, as circles square to the line struck (default true). */
  holes?: boolean;
  /** Dispersion cones to draw (default none). Also a live field of the source. */
  cones?: readonly DispersionCone[];
  /** Length of the strike's in and out ticks, m, above 0 up to 100 (default 0.25). */
  marker?: number;
  /** Colours. */
  style?: BallisticsDebugStyle;
}

const KINDS: readonly DebugColor[] = [
  [1, 0.25, 0.2, 1],
  [1, 0.55, 0.15, 1],
  [1, 0.9, 0.2, 1],
  [0.3, 0.9, 1, 1],
  [0.3, 0.45, 1, 1],
  [1, 0.35, 0.9, 1],
];
const RIM = 32;

const finite3 = (v: ArrayLike<number> | undefined): boolean =>
  !!v && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);

function checkCone(cone: DispersionCone): void {
  const d = cone?.direction,
    s = cone?.sigmas ?? 2,
    h = cone?.dispersion?.horizontal ?? 0,
    v = cone?.dispersion?.vertical ?? 0;
  if (!finite3(cone?.muzzle) || !finite3(d) || !(Math.hypot(d![0], d![1], d![2]) > 0))
    throw ballisticsError('A dispersion cone needs a finite muzzle and a direction with a length.');
  if (!(cone.range > 0 && cone.range <= 1e5))
    throw ballisticsError(`A dispersion cone's range is ${cone.range} m; pass above 0 up to 100000.`);
  if (!(s > 0 && s <= 10))
    throw ballisticsError(`A dispersion cone's sigmas is ${s}; pass above 0 up to 10 (2 by default).`);
  if (!(h >= 0 && h <= 0.1 && v >= 0 && v <= 0.1))
    throw ballisticsError(`A dispersion cone's jump spreads are ${h} and ${v} rad; pass 0 to 0.1 each.`);
}

/**
 * Debug lines of a `BallisticsSolver`'s shots and strikes, for `PhysicsDebugView.add(source)`: each frame's
 * `debugRender()` reads the shots' rows (adding their places to the trails it keeps) and the strikes ring.
 * @example view.add(new BallisticsDebug(shots, { cones: [{ muzzle, direction, dispersion: M855_M4, range: 100 }] }));
 */
export class BallisticsDebug {
  /** Dispersion cones drawn each frame. */
  cones: readonly DispersionCone[];
  private readonly trails: number;
  private readonly strikes: boolean;
  private readonly holes: boolean;
  private readonly marker: number;
  private readonly style: Required<BallisticsDebugStyle>;
  private readonly kept = new Map<number, number[]>();
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];

  /** @throws MargoError (`unsupported`) for a solver without rows, or an option out of its range. */
  constructor(
    readonly solver: BallisticsDebugSolver,
    options: BallisticsDebugOptions = {},
  ) {
    if (typeof solver?.shotRows !== 'function' || typeof solver.strikeRecords !== 'function')
      throw ballisticsError('BallisticsDebug draws a BallisticsSolver: new BallisticsDebug(shots).');
    const trails = options.trails ?? 128;
    if (trails !== false && !(Number.isInteger(trails) && trails >= 2 && trails <= 4096))
      throw ballisticsError(`BallisticsDebug trails is ${trails}; pass a whole number 2 to 4096, or false.`);
    const marker = options.marker ?? 0.25;
    if (!(marker > 0 && marker <= 100))
      throw ballisticsError(`BallisticsDebug marker is ${marker} m; pass above 0 up to 100.`);
    const kinds = options.style?.kinds ?? KINDS;
    if (kinds.length !== 6) throw ballisticsError('BallisticsDebug style.kinds is one colour a kind: six of them.');
    for (const cone of options.cones ?? []) checkCone(cone);
    this.trails = trails === false ? 0 : trails;
    this.strikes = options.strikes ?? true;
    this.holes = options.holes ?? true;
    this.marker = marker;
    this.cones = options.cones ?? [];
    this.style = {
      trail: options.style?.trail ?? [0.95, 0.95, 0.9, 0.9],
      ended: options.style?.ended ?? [0.55, 0.55, 0.55, 0.6],
      kinds,
      hole: options.style?.hole ?? [0.3, 1, 0.45, 1],
      cone: options.style?.cone ?? [1, 0.85, 0.2, 0.8],
    };
  }

  /** Forgets the trails (after a seek back, say). */
  clear(): void {
    this.kept.clear();
  }

  /** The lines now: trails, strikes, holes and cones, in that order. */
  debugRender(): DebugLines {
    this.positions.length = this.colors.length = 0;
    if (this.trails) this.drawTrails();
    if ((this.strikes || this.holes) && this.solver.strikesRecorded > 0) this.drawStrikes();
    for (const cone of this.cones) this.drawCone(cone);
    return {
      vertices: new Float32Array(this.positions),
      colors: new Float32Array(this.colors),
    };
  }

  private segment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, c: DebugColor): void {
    this.positions.push(ax, ay, az, bx, by, bz);
    this.colors.push(c[0], c[1], c[2], c[3], c[0], c[1], c[2], c[3]);
  }

  private drawTrails(): void {
    const rows = this.solver.shotRows(),
      live = new Set<number>();
    for (let o = 0; o < rows.length; o += SHOT_WORDS) {
      const serial = rows[o]!;
      // A shot waiting to be fired has no trail yet.
      if (!(serial > 0) || rows[o + 9] === 4) continue;
      live.add(serial);
      let trail = this.kept.get(serial);
      if (!trail) this.kept.set(serial, (trail = []));
      const x = rows[o + 2]!,
        y = rows[o + 3]!,
        z = rows[o + 4]!,
        n = trail.length;
      if (n === 0 || trail[n - 3] !== x || trail[n - 2] !== y || trail[n - 1] !== z) {
        trail.push(x, y, z);
        if (trail.length > 3 * this.trails) trail.splice(0, 3);
      }
      const color = rows[o + 9] === 1 ? this.style.trail : this.style.ended;
      for (let i = 3; i < trail.length; i += 3)
        this.segment(trail[i - 3]!, trail[i - 2]!, trail[i - 1]!, trail[i]!, trail[i + 1]!, trail[i + 2]!, color);
    }
    // A row reused by a new shot, or emptied, drops the old shot's trail.
    for (const serial of this.kept.keys()) if (!live.has(serial)) this.kept.delete(serial);
  }

  private drawStrikes(): void {
    const ring = this.solver.strikeRecords(),
      m = this.marker;
    for (let o = 0; o < ring.length; o += STRIKE_WORDS) {
      if (!(ring[o]! > 0)) continue;
      const kind = ring[o + 2]!,
        px = ring[o + 3]!,
        py = ring[o + 4]!,
        pz = ring[o + 5]!,
        qx = ring[o + 6]!,
        qy = ring[o + 7]!,
        qz = ring[o + 8]!,
        dx = ring[o + 9]!,
        dy = ring[o + 10]!,
        dz = ring[o + 11]!,
        c = this.style.kinds[kind - 1] ?? this.style.kinds[0]!;
      if (this.strikes) {
        if (kind === 6) {
          // A tracked body's collision: a cross at its centre.
          const h = m / 2;
          this.segment(px - h, py, pz, px + h, py, pz, c);
          this.segment(px, py - h, pz, px, py + h, pz, c);
          this.segment(px, py, pz - h, px, py, pz + h, c);
        } else {
          this.segment(px - m * dx, py - m * dy, pz - m * dz, px, py, pz, c);
          if (px !== qx || py !== qy || pz !== qz) this.segment(px, py, pz, qx, qy, qz, c);
          const vx = ring[o + 21]!,
            vy = ring[o + 22]!,
            vz = ring[o + 23]!,
            v = Math.sqrt(vx * vx + vy * vy + vz * vz);
          if (v > 0) this.segment(qx, qy, qz, qx + (m * vx) / v, qy + (m * vy) / v, qz + (m * vz) / v, c);
        }
      }
      if (this.holes && kind !== 6) {
        this.circle(px, py, pz, dx, dy, dz, ring[o + 14]! / 2, this.style.hole);
        this.circle(qx, qy, qz, dx, dy, dz, ring[o + 15]! / 2, this.style.hole);
      }
    }
  }

  // A circle of `radius` about (x, y, z), square to the unit (dx, dy, dz).
  private circle(x: number, y: number, z: number, dx: number, dy: number, dz: number, radius: number, c: DebugColor) {
    if (!(radius > 0)) return;
    const [ax, ay, az, bx, by, bz] = frame(dx, dy, dz);
    let lx = x + radius * ax,
      ly = y + radius * ay,
      lz = z + radius * az;
    for (let k = 1; k <= RIM; k++) {
      const t = (2 * Math.PI * k) / RIM,
        ct = radius * cos(t),
        st = radius * sin(t),
        nx = x + ct * ax + st * bx,
        ny = y + ct * ay + st * by,
        nz = z + ct * az + st * bz;
      this.segment(lx, ly, lz, nx, ny, nz, c);
      lx = nx;
      ly = ny;
      lz = nz;
    }
  }

  private drawCone(cone: DispersionCone): void {
    checkCone(cone);
    const [mx, my, mz] = cone.muzzle,
      [vx, vy, vz] = cone.direction,
      l = Math.sqrt(vx * vx + vy * vy + vz * vz),
      dx = vx / l,
      dy = vy / l,
      dz = vz / l,
      s = cone.sigmas ?? 2,
      r = cone.range,
      // Half-angles at the rim: right by the horizontal jump, up by the vertical one (disperse's frame).
      th = s * (cone.dispersion.horizontal ?? 0),
      tv = s * (cone.dispersion.vertical ?? 0),
      [rx, ry, rz, ux, uy, uz] = frame(dx, dy, dz),
      c = this.style.cone,
      at = (t: number): [number, number, number] => {
        const h = th * cos(t),
          v = tv * sin(t),
          f = r * cos(h) * cos(v),
          a = r * sin(h) * cos(v),
          b = r * sin(v);
        return [mx + f * dx + a * rx + b * ux, my + f * dy + a * ry + b * uy, mz + f * dz + a * rz + b * uz];
      };
    this.segment(mx, my, mz, mx + r * dx, my + r * dy, mz + r * dz, c);
    if (!(th > 0 || tv > 0)) return;
    let last = at(0);
    for (let k = 1; k <= RIM; k++) {
      const next = at((2 * Math.PI * k) / RIM);
      this.segment(last[0], last[1], last[2], next[0], next[1], next[2], c);
      if (k % 4 === 0) this.segment(mx, my, mz, next[0], next[1], next[2], c);
      last = next;
    }
  }
}

// Right = d x +y (+x for d straight up or down) and up = right x d, as `disperse` turns a round.
function frame(dx: number, dy: number, dz: number): [number, number, number, number, number, number] {
  let rx = -dz,
    rz = dx;
  const rl = Math.sqrt(rx * rx + rz * rz);
  if (rl < 1e-9) {
    rx = 1;
    rz = 0;
  } else {
    rx /= rl;
    rz /= rl;
  }
  return [rx, 0, rz, -rz * dy, rz * dx - rx * dz, rx * dy];
}
