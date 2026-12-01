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
  private readonly p: Float64Array;
  private readonly m: Float64Array;
  private readonly cant: Float64Array;
  /** @throws RangeError for fewer than two points, a point that is not finite, a repeated point or a bad cant. */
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
    // Slopes per metre at the knots: one-sided at the ends, Bessel inside (de Boor 1978).
    const m = (this.m = new Float64Array(n * 3));
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 3; k++) {
        const a = i > 0 ? (p[i * 3 + k] - p[i * 3 - 3 + k]) / (d[i] - d[i - 1]) : NaN,
          b = i < n - 1 ? (p[i * 3 + 3 + k] - p[i * 3 + k]) / (d[i + 1] - d[i]) : NaN;
        m[i * 3 + k] =
          i === 0 ? b : i === n - 1 ? a : ((d[i + 1] - d[i]) * a + (d[i] - d[i - 1]) * b) / (d[i + 1] - d[i - 1]);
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
  /** The reference point's distance along the track at `time` seconds. Give a smooth function: the ride reads its accelerations. */
  distance: (time: number) => number;
  /** The car bodies' ride ({@link VehicleRide}'s options; vehicle k's seed is `seed + k`), or null for none. Default `{}`. */
  ride?: Omit<RideOptions, 'vehicle'> | null;
}

/** A part's pose: in the world, and in its parent's frame (`local`; the body's is the world). */
export interface RailPart {
  readonly position: Float64Array;
  /** `[x, y, z, w]`, the part's model axes (+x left, +y up, +z forward) in the world. */
  readonly quaternion: Float64Array;
  readonly local: { readonly position: Float64Array; readonly quaternion: Float64Array };
}

/** A placed vehicle after {@link RailConsist.at}. */
export interface RailVehiclePose {
  /** The car body, at rail level, carrying the ride. */
  readonly body: RailPart;
  /** The bogie frames (origin at rail level under the pivot), local to the body. */
  readonly bogies: readonly RailPart[];
  /** Each bogie's wheelsets (origin on the axle, turned by the distance rolled), local to their bogie. */
  readonly wheelsets: readonly (readonly RailPart[])[];
  /** The body's ride, or null without one: its `toWorld`, `gravity`, `roll` and `pitch` after `at`. */
  readonly ride: VehicleRide | null;
}

const part = (): RailPart => {
  const position = new Float64Array(3),
    quaternion = new Float64Array(4);
  return { position, quaternion, local: { position: new Float64Array(3), quaternion: new Float64Array(4) } };
};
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
const unit = (v: number[]) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
/** Up made square to forward. */
const square = (up: number[], f: number[]) => {
  const d = up[0] * f[0] + up[1] * f[1] + up[2] * f[2];
  return unit([up[0] - d * f[0], up[1] - d * f[1], up[2] - d * f[2]]);
};

interface Placed {
  /** Rail-top origin, forward and up of each bogie frame. */
  bogies: { o: number[]; f: number[]; u: number[] }[];
  axles: RailFrame[][];
}

/**
 * A train on its track: every vehicle's wheelsets on the rail heads, bogie frames on the wheelsets and car bodies on
 * the bogies with their ride. Call {@link RailConsist.at} with the time, then pose the model's nodes from `vehicles`:
 * bodies by `position` and `quaternion`, bogies and wheelsets by `local` when they are children of the body and bogie.
 */
export class RailConsist {
  readonly vehicles: readonly RailVehiclePose[];
  private readonly track: RailTrack;
  private readonly specs: { bogies: number[]; axles: number[]; radius: number; origin: number }[];
  private readonly distance: (time: number) => number;
  /** @throws RangeError for a missing track, distance function or vehicle, or a vehicle out of range. */
  constructor(options: RailConsistOptions) {
    const { track, vehicles, distance, ride = {} } = options ?? ({} as RailConsistOptions);
    if (!(track instanceof RailTrack) || typeof distance !== 'function' || !Array.isArray(vehicles) || !vehicles.length)
      throw new RangeError('Invalid rail consist; pass a RailTrack, a distance function of time and one or more vehicles');
    this.track = track;
    this.distance = distance;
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
      wheelsets: spec.bogies.map(() => spec.axles.map(part)),
      ride:
        ride === null
          ? null
          : new VehicleRide({ ...ride, seed: (ride.seed ?? 0) + k, vehicle: (t) => this.base(k, this.place(k, this.distance(t))) }),
    }));
  }
  /** Places every vehicle at `time` seconds, 0 or more. @throws RangeError for a bad time or distance. */
  at(time: number): this {
    if (!(time >= 0 && time < Infinity)) throw new RangeError('Invalid consist time; pass 0 or more seconds');
    const s = this.distance(time);
    this.specs.forEach((spec, k) => {
      const out = this.vehicles[k],
        placed = this.place(k, s),
        body = out.body;
      if (out.ride) {
        const r = out.ride.at(time);
        pose(body, r.origin, [-r.right[0], -r.right[1], -r.right[2]], r.up, r.forward);
      } else {
        const b = this.base(k, placed),
          x = cross(b.up, b.forward);
        pose(body, b.position, x, b.up, b.forward);
      }
      placed.bogies.forEach((g, i) => {
        pose(out.bogies[i], g.o, cross(g.u, g.f), g.u, g.f, body);
        placed.axles[i].forEach((a, j) => {
          // The wheelset on the axle above the rail-top centre, turned by the distance its wheels have rolled.
          const o = [0, 1, 2].map((n) => a.position[n] + a.up[n] * spec.radius),
            turn = (s + spec.bogies[i] + spec.axles[j]) / spec.radius,
            c = cos(turn),
            sn = sin(turn),
            x = [-a.right[0], -a.right[1], -a.right[2]],
            y = [0, 1, 2].map((n) => a.up[n] * c + a.forward[n] * sn),
            z = [0, 1, 2].map((n) => a.forward[n] * c - a.up[n] * sn);
          pose(out.wheelsets[i][j], o, x, y, z, out.bogies[i]);
        });
      });
    });
    return this;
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
