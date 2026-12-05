// @margoengine/cinematic/rail: a train placed on its track for a shot. Each vehicle is the chain of a railway vehicle
// (Iwnicki ed., Handbook of Railway Vehicle Dynamics, CRC Press 2006, ch. 3, Orlova and Boronenko): the wheelsets roll
// on the rail heads, each bogie frame sits on its wheelsets through the primary suspension, and the car body sits on
// the bogies through the secondary suspension and alone carries VehicleRide's roll, pitch and vibration. The primary
// suspension's deflection (millimetres) is left out: the bogie frame stays on its wheelsets.
//
// The track is a C1 cubic Hermite curve through the top-of-rail points with knots at their chord distances and the
// three-point (Bessel) tangents (C. de Boor, A Practical Guide to Splines, Springer 1978, ch. IV), so its distance is
// close to the arc length even where the points are unevenly spaced, and its height and grade have no step.
import { cos, sin } from '@margoengine/math/pinned';
import { conjugateQuaternion, multiplyQuaternions, rotateByQuaternion, rotationToQuaternion } from '@margoengine/math/quat';
import { type RideOptions, VehicleRide } from './ride.js';

/** Settings of a {@link RailTrack}. */
export interface RailTrackOptions {
  /** Top of rail on the track centreline, `[x, y, z]` metres in the world (+y up), in order; two or more, any spacing. */
  points: ArrayLike<ArrayLike<number>>;
  /** Cant (superelevation) at each point, radians, positive raising the left rail (left of travel). Default 0. */
  cant?: ArrayLike<number>;
  /**
   * Each point's chainage, the survey's own running metre, increasing. A survey's chainage is not always the length
   * of the curve (its pieces can meet with a gap); {@link RailTrack.distanceAt} and {@link RailTrack.chainageAt}
   * convert. Default: the distance along the curve.
   */
  chainage?: ArrayLike<number>;
  /** Tunnels, viaducts, stations and the like by chainage, `from` before `to`. Default none. */
  structures?: readonly { readonly type: string; readonly from: number; readonly to: number }[];
  /**
   * For a track whose data has no `cant`: cant designed from its curves, the equilibrium cant for the line speed
   * `speed` (m/s; tan(cant) = v^2 / (g R), the outer rail raised), limited to `max` radians (default 0.107: EN 13803's
   * 160 mm over the 1500 mm rail-centre base; metre gauge practice is about 90 to 100 mm over 1055 mm, 0.085 to 0.095),
   * read over the plan-curvature `window` (default 20 m) so it ramps over the transitions. Ignored when `cant` is given.
   */
  designCant?: { readonly speed: number; readonly max?: number; readonly window?: number };
}

/** A structure on the track: its chainage `from` and `to` and its distance `start` and `end` along the curve. */
export interface RailStructure {
  readonly type: string;
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly end: number;
}

const smoothstep = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Index of the last knot at or before `s` in increasing `knots` (0 below the first). */
function knot(knots: Float64Array, s: number): number {
  let lo = 0,
    hi = knots.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (s < knots[mid]) hi = mid;
    else lo = mid;
  }
  return lo;
}
/** `s` from increasing `from` to `to`, linear between knots and straight on past either end (slope 1). */
function remap(from: Float64Array, to: Float64Array, s: number): number {
  const last = from.length - 1;
  if (s <= from[0]) return to[0] + s - from[0];
  if (s >= from[last]) return to[last] + s - from[last];
  const i = knot(from, s);
  return to[i] + ((to[i + 1] - to[i]) * (s - from[i])) / (from[i + 1] - from[i]);
}

/** A frame on the track: the rail-top centre and unit axes; `right` is `forward` x `up`. */
export interface RailFrame {
  readonly position: Float64Array;
  readonly forward: Float64Array;
  readonly up: Float64Array;
  readonly right: Float64Array;
}

const frame = (): RailFrame => ({
  position: new Float64Array(3),
  forward: new Float64Array(3),
  up: new Float64Array(3),
  right: new Float64Array(3),
});

/** A railway track: its centreline as a smooth (C1) curve of distance, banked by its cant. */
export class RailTrack {
  /** The track's length along the curve, metres. */
  readonly length: number;
  /** Each point's distance along the track, metres (the first is 0). */
  readonly distances: Float64Array;
  /** Each point's chainage (the `chainage` option, else the distances). */
  readonly chainages: Float64Array;
  /** The structures, in chainage order, with their distances. */
  readonly structures: readonly RailStructure[];
  private readonly p: Float64Array;
  private readonly m: Float64Array;
  private readonly cant: Float64Array;
  /**
   * @throws RangeError for fewer than two points, a point that is not finite, a repeated point, a bad cant, a chainage
   * that does not increase or a structure that is not finite or ends before it starts.
   */
  constructor(options: RailTrackOptions) {
    const points = options?.points,
      n = points?.length ?? 0;
    if (!(n >= 2)) throw new RangeError('Invalid rail track; pass two or more points');
    const p = (this.p = new Float64Array(n * 3)),
      d = (this.distances = new Float64Array(n)),
      cant = (this.cant = new Float64Array(n));
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) p[i * 3 + k] = Number(points[i]?.[k]);
      cant[i] = options.cant ? Number(options.cant[i]) : 0;
      if (i > 0) d[i] = d[i - 1] + Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2], p[i * 3 + 2] - p[i * 3 - 1]);
      if (!(Number.isFinite(d[i]) && p.subarray(i * 3, i * 3 + 3).every(Number.isFinite)) || (i > 0 && !(d[i] > d[i - 1])))
        throw new RangeError('Invalid rail track; pass finite [x, y, z] points, each apart from the one before');
      if (!(Math.abs(cant[i]) < 0.7)) throw new RangeError('Invalid rail cant; pass radians below 0.7 in size');
    }
    this.length = d[n - 1];
    const ch = (this.chainages = options.chainage ? Float64Array.from(options.chainage, Number) : d.slice());
    if (ch.length !== n || !ch.every((c, i) => Number.isFinite(c) && (i === 0 || c > ch[i - 1])))
      throw new RangeError('Invalid rail chainage; pass one increasing finite chainage per point');
    this.structures = (options.structures ?? [])
      .map(({ type, from, to }) => {
        if (typeof type !== 'string' || !(Number.isFinite(from) && Number.isFinite(to) && to >= from))
          throw new RangeError('Invalid rail structure; pass a type and a finite chainage from and to, from first');
        return { type, from, to, start: this.distanceAt(from), end: this.distanceAt(to) };
      })
      .sort((a, b) => a.from - b.from);
    // Slopes per metre at the knots: one-sided at the ends, Bessel inside (de Boor 1978).
    const m = (this.m = new Float64Array(n * 3));
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 3; k++) {
        const a = i > 0 ? (p[i * 3 + k] - p[i * 3 - 3 + k]) / (d[i] - d[i - 1]) : NaN,
          b = i < n - 1 ? (p[i * 3 + 3 + k] - p[i * 3 + k]) / (d[i + 1] - d[i]) : NaN;
        m[i * 3 + k] =
          i === 0 ? b : i === n - 1 ? a : ((d[i + 1] - d[i]) * a + (d[i] - d[i - 1]) * b) / (d[i + 1] - d[i - 1]);
      }
    const design = options.designCant;
    if (design && !options.cant) {
      const { speed, max = 0.107, window = 20 } = design;
      if (!(speed >= 0 && speed < Infinity && max >= 0 && max < 0.7 && window > 0 && window < Infinity))
        throw new RangeError('Invalid designCant; pass a speed of 0 or more m/s, a max below 0.7 rad and a window above 0 m');
      // Equilibrium cant tan(c) = v^2 k / g, the outer rail raised (a right-hand curve, k < 0, raises the left rail),
      // limited to max; read over the curvature window, so it ramps in and out over the transitions.
      for (let i = 0; i < n; i++) {
        const c = Math.atan((-speed * speed * this.curvature(d[i], window)) / 9.80665);
        cant[i] = Math.max(-max, Math.min(max, c));
      }
    }
  }
  /**
   * The track at `distance` metres: rail-top centre, forward along increasing distance, and up and right banked by the
   * cant. Past either end the track runs straight on. @throws RangeError for a distance that is not finite.
   */
  at(distance: number, out: RailFrame = frame()): RailFrame {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    const { p, m, distances: d } = this,
      last = d.length - 1,
      s = Math.min(Math.max(distance, 0), this.length);
    let lo = 0,
      hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (s < d[mid]) hi = mid;
      else lo = mid;
    }
    const h = d[hi] - d[lo],
      u = (s - d[lo]) / h,
      u2 = u * u,
      u3 = u2 * u,
      extra = distance - s,
      { position, forward, up, right } = out;
    for (let k = 0; k < 3; k++) {
      const a = p[lo * 3 + k],
        b = p[hi * 3 + k],
        ma = m[lo * 3 + k] * h,
        mb = m[hi * 3 + k] * h;
      forward[k] = ((6 * u2 - 6 * u) * a + (3 * u2 - 4 * u + 1) * ma + (6 * u - 6 * u2) * b + (3 * u2 - 2 * u) * mb) / h;
      position[k] = (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * ma + (3 * u2 - 2 * u3) * b + (u3 - u2) * mb;
    }
    const f = Math.hypot(forward[0], forward[1], forward[2]);
    for (let k = 0; k < 3; k++) {
      forward[k] /= f;
      position[k] += forward[k] * extra;
    }
    // Level right (forward x world up) and up, then turned about forward by the cant.
    const l = Math.hypot(forward[0], forward[2]),
      rx = -forward[2] / l,
      rz = forward[0] / l,
      c = this.cant[lo] + (this.cant[hi] - this.cant[lo]) * u,
      cc = cos(c),
      sc = sin(c),
      level = [-rz * forward[1], rz * forward[0] - rx * forward[2], rx * forward[1]];
    right[0] = rx * cc - level[0] * sc;
    right[1] = -level[1] * sc;
    right[2] = rz * cc - level[2] * sc;
    for (let k = 0; k < 3; k++) up[k] = level[k] * cc + (k === 1 ? 0 : k === 0 ? rx : rz) * sc;
    return out;
  }
  /** The distance along the track at a chainage, linear between points, metre for metre past either end. */
  distanceAt(chainage: number): number {
    if (!Number.isFinite(chainage)) throw new RangeError('Invalid rail chainage; pass finite metres');
    return remap(this.chainages, this.distances, chainage);
  }
  /** The chainage at a distance along the track: the inverse of {@link RailTrack.distanceAt}. */
  chainageAt(distance: number): number {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    return remap(this.distances, this.chainages, distance);
  }
  /**
   * The distance along the track of its point nearest `point` `[x, y, z]` in plan (x and z; height is ignored, so a
   * camera above the line finds the line under it): the nearest point, then a golden-section search over the curve
   * either side of it. @throws RangeError for a point that is not finite.
   */
  nearest(point: ArrayLike<number>): number {
    const x = Number(point?.[0]),
      z = Number(point?.[2]);
    if (!(Number.isFinite(x) && Number.isFinite(z))) throw new RangeError('Invalid point; pass finite [x, y, z]');
    const { p, distances: d } = this,
      n = d.length;
    let best = 0,
      near = Infinity;
    for (let i = 0; i < n; i++) {
      const e = (p[i * 3] - x) ** 2 + (p[i * 3 + 2] - z) ** 2;
      if (e < near) (near = e), (best = i);
    }
    const f = frame(),
      gap = (s: number) => {
        const q = this.at(s, f).position;
        return (q[0] - x) ** 2 + (q[2] - z) ** 2;
      },
      r = (Math.sqrt(5) - 1) / 2;
    let a = d[Math.max(0, best - 1)],
      b = d[Math.min(n - 1, best + 1)];
    for (let k = 0; k < 60 && b - a > 1e-7; k++) {
      const c = b - r * (b - a),
        e = a + r * (b - a);
      if (gap(c) < gap(e)) b = e;
      else a = c;
    }
    return (a + b) / 2;
  }
  /**
   * Plan curvature at `distance`, per metre, positive turning left: the change of the track's heading between
   * `window / 2` metres either side, over `window`. Default window 20 m, about a coach length, so survey noise in
   * the points does not show. @throws RangeError for a distance that is not finite or a window not above 0.
   */
  curvature(distance: number, window = 20): number {
    if (!(window > 0 && window < Infinity)) throw new RangeError('Invalid curvature window; pass metres above 0');
    const a = this.at(distance - window / 2).forward,
      b = this.at(distance + window / 2).forward;
    // Heading change in plan: the angle from a to b about +y, + to the left (+x is left of +z forward).
    return Math.atan2(b[0] * a[2] - b[2] * a[0], a[0] * b[0] + a[2] * b[2]) / window;
  }
  /**
   * The grade at `distance`: the rise over the plan distance between `window / 2` metres either side, positive going
   * uphill along increasing distance (0.035 is 35 metres per kilometre, 35 per mille). Default window 100 m, so a survey's
   * point noise and a vertical curve's ends do not show. @throws RangeError for a distance that is not finite or a
   * window not above 0.
   */
  grade(distance: number, window = 100): number {
    if (!(window > 0 && window < Infinity)) throw new RangeError('Invalid grade window; pass metres above 0');
    const a = this.at(distance - window / 2).position,
      b = this.at(distance + window / 2).position;
    return (b[1] - a[1]) / Math.hypot(b[0] - a[0], b[2] - a[2]);
  }
  /** The structure at `distance` along the track (of `type`, when given), the first by chainage; null for none. */
  structureAt(distance: number, type?: string): RailStructure | null {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    return this.structures.find((s) => distance >= s.start && distance <= s.end && (type === undefined || s.type === type)) ?? null;
  }
  /**
   * How far a point at `distance` is inside a structure of `type`, 0 to 1: 0 more than `fade` metres outside, 1 more
   * than `fade` metres in, a smoothstep between (lamps on in a tunnel, a viaduct's open air). Default fade 10 m.
   * @throws RangeError for a distance that is not finite or a fade below 0.
   */
  cover(distance: number, type: string, fade = 10): number {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    if (!(fade >= 0 && fade < Infinity)) throw new RangeError('Invalid fade; pass 0 or more metres');
    let most = 0;
    for (const s of this.structures) {
      if (s.type !== type) continue;
      const inside =
        fade === 0
          ? +(distance >= s.start && distance <= s.end)
          : smoothstep((distance - s.start + fade) / (2 * fade)) * (1 - smoothstep((distance - s.end + fade) / (2 * fade)));
      most = Math.max(most, inside);
    }
    return most;
  }
}

/** A change of speed in a {@link RailRun}: `by` m/s over `over` seconds from time `at`. */
export interface RailSpeedChange {
  readonly at: number;
  readonly over: number;
  readonly by: number;
}

/** Settings of a {@link RailRun}. */
export interface RailRunOptions {
  /** The time the run starts, seconds. */
  start: number;
  /** The train's distance along the track at `start`, metres. */
  from: number;
  /** Its speed at `start`, m/s (negative runs backwards). */
  speed: number;
  /** Speed changes, any order; each eases in and out so the acceleration has no step. Default none. */
  changes?: readonly RailSpeedChange[];
}

/**
 * One run of a train along its track: a start, a speed and speed changes. Each change blends the speed by a
 * smoothstep over its seconds, so the acceleration rises and falls smoothly (peak 1.5 |by| / over, jerk at most
 * 6 |by| / over^2) and a riding body (VehicleRide) feels a real brake, not a jolt. Distance is its exact integral.
 */
export class RailRun {
  readonly start: number;
  readonly from: number;
  readonly initialSpeed: number;
  readonly changes: readonly RailSpeedChange[];
  /** @throws RangeError for a value that is not finite or a change over 0 seconds or less. */
  constructor(options: RailRunOptions) {
    const { start, from, speed, changes = [] } = options ?? ({} as RailRunOptions);
    if (![start, from, speed].every(Number.isFinite) || !Array.isArray(changes))
      throw new RangeError('Invalid rail run; pass a finite start, from and speed');
    for (const c of changes)
      if (!(Number.isFinite(c?.at) && c.over > 0 && c.over < Infinity && Number.isFinite(c.by)))
        throw new RangeError('Invalid speed change; pass a finite at and by and an over above 0 seconds');
    this.start = start;
    this.from = from;
    this.initialSpeed = speed;
    this.changes = changes.map(({ at, over, by }) => ({ at, over, by }));
  }
  /** The train's distance along the track at `time` seconds (before `start`, at its starting speed). */
  distance(time: number): number {
    if (!Number.isFinite(time)) throw new RangeError('Invalid run time; pass finite seconds');
    let s = this.from + this.initialSpeed * (time - this.start);
    // Integral of the smoothstep 3x^2 - 2x^3: x^3 - x^4 / 2, then x - 1/2 once it is done.
    for (const { at, over, by } of this.changes) {
      const x = (time - at) / over;
      s += by * over * (x <= 0 ? 0 : x >= 1 ? x - 0.5 : x * x * x - (x * x * x * x) / 2);
    }
    return s;
  }
  /** The train's speed at `time` seconds, m/s. */
  speed(time: number): number {
    if (!Number.isFinite(time)) throw new RangeError('Invalid run time; pass finite seconds');
    let v = this.initialSpeed;
    for (const { at, over, by } of this.changes) v += by * smoothstep((time - at) / over);
    return v;
  }
  /** The train's acceleration along the track at `time` seconds, m/s^2 (negative when it slows going forward). */
  acceleration(time: number): number {
    if (!Number.isFinite(time)) throw new RangeError('Invalid run time; pass finite seconds');
    let a = 0;
    // The smoothstep's slope, 6x(1 - x), over the change's seconds.
    for (const { at, over, by } of this.changes) {
      const x = (time - at) / over;
      if (x > 0 && x < 1) a += (by * 6 * x * (1 - x)) / over;
    }
    return a;
  }
  /** Where the train stands still: `{from, to}` in seconds from the run's start on (`to` Infinity if it stays). */
  stands(): { from: number; to: number }[] {
    const out: { from: number; to: number }[] = [],
      changes = [...this.changes].sort((a, b) => a.at - b.at);
    let v = this.initialSpeed,
      since = this.start;
    for (const { at, over, by } of changes) {
      if (Math.abs(v) < 1e-9 && at > since) out.push({ from: since, to: at });
      v += by;
      since = Math.max(since, at + over);
    }
    if (Math.abs(v) < 1e-9) out.push({ from: since, to: Infinity });
    return out;
  }
}

/** A timetable of runs: at any time the train is on the last run started (the first before any). */
export class RailTimetable {
  /** The runs, by start time. */
  readonly runs: readonly RailRun[];
  /** @throws RangeError for no runs or something that is not a RailRun. */
  constructor(runs: readonly RailRun[]) {
    if (!Array.isArray(runs) || !runs.length || !runs.every((r) => r instanceof RailRun))
      throw new RangeError('Invalid timetable; pass one or more RailRuns');
    this.runs = [...runs].sort((a, b) => a.start - b.start);
  }
  /** The run the train is on at `time`. */
  run(time: number): RailRun {
    if (!Number.isFinite(time)) throw new RangeError('Invalid timetable time; pass finite seconds');
    let on = this.runs[0];
    for (const r of this.runs) if (time >= r.start) on = r;
    return on;
  }
  /** The train's distance along the track at `time`. */
  distance(time: number): number {
    return this.run(time).distance(time);
  }
  /** The train's speed at `time`, m/s. */
  speed(time: number): number {
    return this.run(time).speed(time);
  }
  /** The train's acceleration along the track at `time`, m/s^2. */
  acceleration(time: number): number {
    return this.run(time).acceleration(time);
  }
  /** The first run's start, seconds. */
  get start(): number {
    return this.runs[0].start;
  }
  /** Where the train stands still: each run's stands within its own span of the timetable. */
  stands(): { from: number; to: number }[] {
    return this.runs.flatMap((r, i) => {
      const end = this.runs[i + 1]?.start ?? Infinity;
      return r.stands().filter((w) => w.from < end).map((w) => ({ from: w.from, to: Math.min(w.to, end) }));
    });
  }
}

/** What a {@link RailConsist} runs on: a {@link RailRun}, a {@link RailTimetable} or anything with the same queries. */
export interface RailMotion {
  /** The time the motion starts, seconds; the bodies' ride starts there. Default 0. */
  readonly start?: number;
  distance(time: number): number;
  speed(time: number): number;
  acceleration(time: number): number;
}

/** One vehicle of a {@link RailConsist}, in metres along the train from its reference point (+ forward). */
export interface RailVehicle {
  /** The bogie centres (pivots), front first; two or more. A two-axle wagon gives its axles here and `axles: [0]`. */
  bogies: ArrayLike<number>;
  /** Each axle's offset from its bogie centre, + forward. Default `[1.25, -1.25]`, a 2.5 m wheelbase. */
  axles?: ArrayLike<number>;
  /** Wheel radius on the tread, metres. Default 0.46. */
  wheelRadius?: number;
  /** Where the body's origin (its model's origin, at rail level) is along the train. Default midway between the end bogies. */
  origin?: number;
}

/** Settings of a {@link RailConsist}. */
export interface RailConsistOptions {
  track: RailTrack;
  /** The vehicles, any order; positions are along the train from its reference point. */
  vehicles: readonly RailVehicle[];
  /** How the reference point moves: a RailRun, a RailTimetable or anything with its distance, speed and acceleration. */
  run: RailMotion;
  /** The car bodies' ride ({@link VehicleRide}'s options; vehicle k's seed is `seed + k`), or null for none. Default `{}`. */
  ride?: Omit<RideOptions, 'vehicle'> | null;
}

/** A part's pose and motion: in the world, and in its parent's frame (`local`; the body's is the world). */
export interface RailPart {
  readonly position: Float64Array;
  /** `[x, y, z, w]`, the part's model axes (+x left, +y up, +z forward) in the world. */
  readonly quaternion: Float64Array;
  readonly local: { readonly position: Float64Array; readonly quaternion: Float64Array };
  /** Its origin's velocity in the world, m/s, and acceleration, m/s^2, from the run along the track. */
  readonly velocity: Float64Array;
  readonly acceleration: Float64Array;
}

/** A wheelset: a part that also turns, `spin` radians rolled and `spinRate` rad/s. */
export interface RailWheelsetPart extends RailPart {
  readonly spin: number;
  readonly spinRate: number;
}

/** A placed vehicle after {@link RailConsist.at}. */
export interface RailVehiclePose {
  /** The car body, at rail level, carrying the ride. */
  readonly body: RailPart;
  /** The bogie frames (origin at rail level under the pivot), local to the body. */
  readonly bogies: readonly RailPart[];
  /** Each bogie's wheelsets (origin on the axle, turned by the distance rolled), local to their bogie. */
  readonly wheelsets: readonly (readonly RailWheelsetPart[])[];
  /** The body's ride, or null without one: its `toWorld`, `roll` and `pitch` after `at`. */
  readonly ride: VehicleRide | null;
  /** The body origin's distance along the track, metres. */
  readonly distance: number;
  /** The track's cant under the body, radians, + raising the left rail. */
  readonly cant: number;
  /** The body's roll from level, radians, + leaning to the right: the cant plus the ride's roll on its springs. */
  readonly roll: number;
  /**
   * Gravity as felt in the body on its model axes `[x, y, z]` (left, up, forward), m/s^2: g less the body's
   * acceleration. What straps, curtains, a loose cup and a standing rider hang or slide along.
   */
  readonly felt: Float64Array;
  /** The uncompensated lateral acceleration felt in the body, m/s^2, + towards its left: `felt[0]`. 0 at a curve's balancing speed. */
  readonly lateral: number;
}

const part = (): RailPart => ({
  position: new Float64Array(3),
  quaternion: new Float64Array(4),
  local: { position: new Float64Array(3), quaternion: new Float64Array(4) },
  velocity: new Float64Array(3),
  acceleration: new Float64Array(3),
});
const wheelset = (): RailWheelsetPart => ({ ...part(), spin: 0, spinRate: 0 });
/** Writes the world pose from origin and unit axes (left, up, forward), then the pose local to `parent`. */
function pose(out: RailPart, o: ArrayLike<number>, x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>, parent?: RailPart) {
  out.position.set(o);
  rotationToQuaternion([x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]], out.quaternion);
  if (!parent) {
    out.local.position.set(out.position);
    out.local.quaternion.set(out.quaternion);
    return;
  }
  const inverse = conjugateQuaternion(parent.quaternion);
  rotateByQuaternion([o[0] - parent.position[0], o[1] - parent.position[1], o[2] - parent.position[2]], inverse, out.local.position);
  out.local.quaternion.set(multiplyQuaternions(inverse, out.quaternion));
}
const cross = (a: ArrayLike<number>, b: ArrayLike<number>) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: number[]) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
/** Up made square to forward. */
const square = (up: number[], f: number[]) => {
  const d = up[0] * f[0] + up[1] * f[1] + up[2] * f[2];
  return unit([up[0] - d * f[0], up[1] - d * f[1], up[2] - d * f[2]]);
};
const G = 9.80665;

interface Placed {
  /** Rail-top origin, forward and up of each bogie frame. */
  bogies: { o: number[]; f: number[]; u: number[] }[];
  axles: RailFrame[][];
}

/**
 * A train on its track, the one source of its motion: every vehicle's wheelsets on the rail heads, bogie frames on
 * the wheelsets and car bodies on the bogies with their ride, each part with its velocity and acceleration, and the
 * train's speed, acceleration and braking. Call {@link RailConsist.at} with the time, then pose the model's nodes from
 * `vehicles` (bodies by `position` and `quaternion`, bogies and wheelsets by `local` when they are children of the body
 * and bogie) and drive sound, particles, riders and lamps from the same state.
 */
export class RailConsist {
  readonly vehicles: readonly RailVehiclePose[];
  /** The time of the last `at`, seconds. */
  time = 0;
  /** The train's reference point: distance along the track (m), speed (m/s) and acceleration (m/s^2) along it. */
  distance = 0;
  speed = 0;
  acceleration = 0;
  /** True while the train slows (its acceleration opposes its speed), and how hard, m/s^2 (0 when not braking). */
  braking = false;
  deceleration = 0;
  private readonly track: RailTrack;
  private readonly specs: { bogies: number[]; axles: number[]; radius: number; origin: number }[];
  private readonly run: RailMotion;
  private readonly start: number;
  /** @throws RangeError for a missing track, run or vehicle, or a vehicle out of range. */
  constructor(options: RailConsistOptions) {
    const { track, vehicles, run, ride = {} } = options ?? ({} as RailConsistOptions);
    if (
      !(track instanceof RailTrack) ||
      !['distance', 'speed', 'acceleration'].every((q) => typeof (run as unknown as Record<string, unknown>)?.[q] === 'function') ||
      !Array.isArray(vehicles) ||
      !vehicles.length
    )
      throw new RangeError('Invalid rail consist; pass a RailTrack, a run (a RailRun or RailTimetable) and one or more vehicles');
    this.track = track;
    this.run = run;
    this.start = Number.isFinite(run.start) ? (run.start as number) : 0;
    this.specs = vehicles.map((v) => {
      const bogies = Array.from(v?.bogies ?? [], Number),
        axles = Array.from(v?.axles ?? [1.25, -1.25], Number),
        radius = v?.wheelRadius ?? 0.46,
        origin = v?.origin ?? (bogies[0] + bogies[bogies.length - 1]) / 2;
      if (
        !(bogies.length >= 2 && axles.length >= 1 && radius > 0 && radius < 2 && Number.isFinite(origin)) ||
        ![...bogies, ...axles].every(Number.isFinite) ||
        bogies.some((b, i) => i > 0 && !(b < bogies[i - 1])) ||
        axles.some((a, i) => i > 0 && !(a < axles[i - 1]))
      )
        throw new RangeError(
          'Invalid rail vehicle; pass two or more finite bogie centres and one or more axles, each front first, a wheel radius above 0 and below 2 m and a finite origin',
        );
      return { bogies, axles, radius, origin };
    });
    this.vehicles = this.specs.map((spec, k) => ({
      body: part(),
      bogies: spec.bogies.map(part),
      wheelsets: spec.bogies.map(() => spec.axles.map(wheelset)),
      // The ride starts with the run and reads the run's own velocity and acceleration at the body.
      ride:
        ride === null
          ? null
          : new VehicleRide({
              ...ride,
              seed: (ride.seed ?? 0) + k,
              vehicle: (local) => {
                const t = this.start + local,
                  s = this.run.distance(t),
                  base = this.base(k, this.place(k, s)),
                  m = this.motion(s + spec.origin, this.run.speed(t), this.run.acceleration(t));
                return { ...base, velocity: m.velocity, acceleration: m.acceleration };
              },
            }),
      distance: 0,
      cant: 0,
      roll: 0,
      felt: new Float64Array(3),
      lateral: 0,
    }));
  }
  /**
   * Places every vehicle at `time` seconds, at or after the run's start, and updates the train's state.
   * @throws RangeError for a time before the run's start or a distance, speed or acceleration that is not finite.
   */
  at(time: number): this {
    if (!(time >= this.start && time < Infinity)) throw new RangeError('Invalid consist time; pass seconds from the run start on');
    const s = this.run.distance(time),
      v = this.run.speed(time),
      a = this.run.acceleration(time);
    if (![s, v, a].every(Number.isFinite)) throw new RangeError('Invalid run; return a finite distance, speed and acceleration');
    this.time = time;
    this.distance = s;
    this.speed = v;
    this.acceleration = a;
    this.braking = v * a < 0;
    this.deceleration = this.braking ? Math.abs(a) : 0;
    this.specs.forEach((spec, k) => {
      const out = this.vehicles[k] as { -readonly [K in keyof RailVehiclePose]: RailVehiclePose[K] },
        placed = this.place(k, s),
        body = out.body,
        here = s + spec.origin,
        m = this.motion(here, v, a);
      let x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>;
      if (out.ride) {
        const r = out.ride.at(time - this.start);
        (x = [-r.right[0], -r.right[1], -r.right[2]]), (y = r.up), (z = r.forward);
        pose(body, r.origin, x, y, z);
        out.felt.set(r.gravity);
      } else {
        const b = this.base(k, placed);
        (x = cross(b.up, b.forward)), (y = b.up), (z = b.forward);
        pose(body, b.position, x, y, z);
        const g = [-m.acceleration[0], -G - m.acceleration[1], -m.acceleration[2]];
        out.felt.set([dot(g, x), dot(g, y), dot(g, z)]);
      }
      body.velocity.set(m.velocity);
      body.acceleration.set(m.acceleration);
      const level = Math.hypot(z[0], z[2]) > 0 ? [z[2], 0, -z[0]] : [1, 0, 0];
      out.distance = here;
      out.cant = Math.asin(Math.max(-1, Math.min(1, -this.track.at(here).right[1])));
      // Roll from level: the body leaning right lifts its left axis.
      out.roll = Math.atan2(x[1], dot(x, unit(level)) || 1e-12);
      out.lateral = out.felt[0];
      placed.bogies.forEach((g, i) => {
        const bogie = out.bogies[i],
          mb = this.motion(s + spec.bogies[i], v, a);
        pose(bogie, g.o, cross(g.u, g.f), g.u, g.f, body);
        bogie.velocity.set(mb.velocity);
        bogie.acceleration.set(mb.acceleration);
        placed.axles[i].forEach((f, j) => {
          // The wheelset on the axle above the rail-top centre, turned by the distance its wheels have rolled.
          const w = out.wheelsets[i][j] as { -readonly [K in keyof RailWheelsetPart]: RailWheelsetPart[K] },
            along = s + spec.bogies[i] + spec.axles[j],
            o = [0, 1, 2].map((n) => f.position[n] + f.up[n] * spec.radius),
            turn = along / spec.radius,
            c = cos(turn),
            sn = sin(turn),
            mw = this.motion(along, v, a);
          pose(
            w,
            o,
            [-f.right[0], -f.right[1], -f.right[2]],
            [0, 1, 2].map((n) => f.up[n] * c + f.forward[n] * sn),
            [0, 1, 2].map((n) => f.forward[n] * c - f.up[n] * sn),
            bogie,
          );
          w.velocity.set(mw.velocity);
          w.acceleration.set(mw.acceleration);
          w.spin = turn;
          w.spinRate = v / spec.radius;
        });
      });
    });
    return this;
  }
  /**
   * The velocity and acceleration of a point running along the track at `distance` with speed `v` and acceleration `a`:
   * v T and a T + v^2 dT/ds, the track's turning dT/ds read over 1 m either side.
   */
  private motion(distance: number, v: number, a: number) {
    const t = this.track.at(distance).forward,
      ahead = this.track.at(distance + 1).forward,
      back = this.track.at(distance - 1).forward;
    return {
      velocity: [0, 1, 2].map((n) => v * t[n]),
      acceleration: [0, 1, 2].map((n) => a * t[n] + v * v * ((ahead[n] - back[n]) / 2)),
    };
  }
  /** Vehicle k's axles on the track and its bogie frames over them, with the train's reference at distance `s`. */
  private place(k: number, s: number): Placed {
    const { bogies, axles } = this.specs[k],
      track = this.track;
    if (!Number.isFinite(s)) throw new RangeError('Invalid consist distance; return finite metres');
    const placed: Placed = { bogies: [], axles: [] };
    for (const b of bogies) {
      const frames = axles.map((a) => track.at(s + b + a)),
        n = frames.length,
        o = [0, 1, 2].map((i) => frames.reduce((sum, f) => sum + f.position[i], 0) / n),
        up = [0, 1, 2].map((i) => frames.reduce((sum, f) => sum + f.up[i], 0)),
        // The frame lies along the chord of its first and last axles (a single axle: the track).
        f = unit(n > 1 ? [0, 1, 2].map((i) => frames[0].position[i] - frames[n - 1].position[i]) : Array.from(frames[0].forward));
      placed.bogies.push({ o, f, u: square(up, f) });
      placed.axles.push(frames);
    }
    return placed;
  }
  /** The body's frame on its end bogies' pivots, before the ride. */
  private base(k: number, placed: Placed) {
    const { bogies, origin } = this.specs[k],
      front = placed.bogies[0],
      rear = placed.bogies[placed.bogies.length - 1],
      t = (origin - bogies[bogies.length - 1]) / (bogies[0] - bogies[bogies.length - 1]),
      forward = unit([0, 1, 2].map((i) => front.o[i] - rear.o[i]));
    return {
      position: [0, 1, 2].map((i) => rear.o[i] + (front.o[i] - rear.o[i]) * t),
      forward,
      up: square([0, 1, 2].map((i) => front.u[i] + rear.u[i]), forward),
    };
  }
}
