// @margoengine/cinematic/rail: a train placed on its track for a shot. The track and the schedule are
// @margoengine/physics/rail's (the one rail system); this entry only reads them. Each vehicle is the chain of a railway vehicle
// (Iwnicki ed., Handbook of Railway Vehicle Dynamics, CRC Press 2006, ch. 3, Orlova and Boronenko): the wheelsets roll
// on the rail heads, each bogie frame sits on its wheelsets through the primary suspension, and the car body sits on
// the bogies through the secondary suspension and alone carries VehicleRide's roll, pitch and vibration. The primary
// suspension's deflection (millimetres) is left out: the bogie frame stays on its wheelsets.
import { cos, sin } from '@margoengine/math/pinned';
import {
  conjugateQuaternion,
  multiplyQuaternions,
  rotateByQuaternion,
  rotationToQuaternion,
} from '@margoengine/math/quat';
import { RailTrack, type RailBake, type RailCarState, type RailFrame } from '@margoengine/physics/rail';
import { type RideOptions, VehicleRide } from './ride.js';

/** What a {@link RailConsist} runs on: a physics/rail `RailRun` or `RailTimetable`, or anything with the same queries. */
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

/** Settings of a {@link RailConsist}: a `bake` to pose from the rail solver's state, or a `run` with `vehicles`. */
export interface RailConsistOptions {
  /** With a `bake`, its cars' track (default) or the same track. */
  track?: RailTrack;
  /**
   * The rail solver's state, the one source of the train's motion (`loadRailBake` from `@margoengine/physics/rail`):
   * vehicle k is the bake's car k, its geometry from that car's spec, and every body, bogie and wheelset poses from
   * the car's solved state (heave, sway, roll, pitch, bogie heave, sway and yaw, wheel spin). `vehicles`, `run` and
   * `ride` are not given with it.
   */
  bake?: RailBake;
  /** The vehicles, any order; positions are along the train from its reference point. */
  vehicles?: readonly RailVehicle[];
  /** How the reference point moves: a RailRun, a RailTimetable or anything with its distance, speed and acceleration. */
  run?: RailMotion;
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
function pose(
  out: RailPart,
  o: ArrayLike<number>,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  z: ArrayLike<number>,
  parent?: RailPart,
) {
  out.position.set(o);
  rotationToQuaternion([x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]], out.quaternion);
  if (!parent) {
    out.local.position.set(out.position);
    out.local.quaternion.set(out.quaternion);
    return;
  }
  const inverse = conjugateQuaternion(parent.quaternion);
  rotateByQuaternion(
    [o[0] - parent.position[0], o[1] - parent.position[1], o[2] - parent.position[2]],
    inverse,
    out.local.position,
  );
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
  private readonly bake?: RailBake;
  /** Bake mode: each car's bogies (from its centre, declared order) and each bogie's axles (from its centre) and radii. */
  private readonly gear: { at: number; axles: { at: number; radius: number }[] }[][] = [];
  private readonly heights: number[] = [];
  /** @throws RangeError for a missing track, run or vehicle, or a vehicle out of range. */
  constructor(options: RailConsistOptions) {
    const { bake } = options ?? ({} as RailConsistOptions);
    if (bake) {
      if (options.vehicles || options.run || options.ride !== undefined)
        throw new RangeError(
          'Invalid rail consist; a bake gives the vehicles and their motion, so pass no vehicles, run or ride',
        );
      const track = bake.cars?.[0]?.track;
      if (
        !(track instanceof RailTrack) ||
        (options.track !== undefined && options.track !== track) ||
        bake.cars.some((c) => c.track !== track)
      )
        throw new RangeError(
          "Invalid rail consist; pose a bake whose cars run on one RailTrack (the consist's track, when given)",
        );
      this.track = track;
      this.bake = bake;
      this.run = bake.timetable;
      this.start = bake.timetable.start;
      this.specs = [];
      for (const car of bake.cars) {
        this.gear.push(
          car.bogies.map((b) => ({ at: b.at, axles: b.axles.map((a) => ({ at: a.at, radius: a.wheelRadius })) })),
        );
        this.heights.push(car.centreHeight);
      }
      this.vehicles = this.gear.map((bogies) => ({
        body: part(),
        bogies: bogies.map(part),
        wheelsets: bogies.map((b) => b.axles.map(wheelset)),
        ride: null,
        distance: 0,
        cant: 0,
        roll: 0,
        felt: new Float64Array(3),
        lateral: 0,
      }));
      return;
    }
    const { track, vehicles, run, ride = {} } = options ?? ({} as RailConsistOptions);
    if (
      !(track instanceof RailTrack) ||
      !['distance', 'speed', 'acceleration'].every(
        (q) => typeof (run as unknown as Record<string, unknown>)?.[q] === 'function',
      ) ||
      !Array.isArray(vehicles) ||
      !vehicles.length
    )
      throw new RangeError(
        'Invalid rail consist; pass a RailTrack, a run (a RailRun or RailTimetable) and one or more vehicles',
      );
    this.track = track;
    this.run = run as RailMotion;
    this.start = Number.isFinite(run!.start) ? (run!.start as number) : 0;
    this.specs = vehicles!.map((v) => {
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
    if (!(time >= this.start && time < Infinity))
      throw new RangeError('Invalid consist time; pass seconds from the run start on');
    if (this.bake) return this.solved(time);
    const s = this.run.distance(time),
      v = this.run.speed(time),
      a = this.run.acceleration(time);
    if (![s, v, a].every(Number.isFinite))
      throw new RangeError('Invalid run; return a finite distance, speed and acceleration');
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
  /** Bake mode: every vehicle from its car's solved state at `time`. */
  private solved(time: number): this {
    const bake = this.bake!,
      a = bake.timetable.acceleration(time);
    this.gear.forEach((bogies, k) => {
      const state: RailCarState = bake.read(k, time),
        out = this.vehicles[k] as { -readonly [K in keyof RailVehiclePose]: RailVehiclePose[K] },
        body = out.body,
        s = state.distance,
        v = state.speed,
        y = state.up,
        z = state.forward,
        x = cross(y, z),
        m = this.motion(s, v, a);
      if (k === 0) {
        this.time = time;
        this.distance = s;
        this.speed = v;
        this.acceleration = a;
        this.braking = v * a < 0;
        this.deceleration = this.braking ? Math.abs(a) : 0;
      }
      // The body's origin at rail level: its centre less the centre height along the body's own up.
      const h = this.heights[k]!;
      pose(
        body,
        [0, 1, 2].map((n) => state.position[n] - h * y[n]),
        x,
        y,
        z,
      );
      body.velocity.set(m.velocity);
      body.acceleration.set(m.acceleration);
      const g = [-m.acceleration[0], -G - m.acceleration[1], -m.acceleration[2]];
      out.felt.set([dot(g, x), dot(g, y), dot(g, z)]);
      const level = Math.hypot(z[0], z[2]) > 0 ? [z[2], 0, -z[0]] : [1, 0, 0];
      out.distance = s;
      out.cant = state.cant;
      out.roll = Math.atan2(x[1], dot(x, unit(level)) || 1e-12);
      out.lateral = out.felt[0];
      let wheel = 0;
      bogies.forEach((b, i) => {
        const bogie = out.bogies[i]!,
          f = this.track.at(s + b.at),
          left = [-f.right[0], -f.right[1], -f.right[2]],
          yaw = state.bogieYaw[i]!,
          c = cos(yaw),
          sn = sin(yaw),
          // The bogie frame swivels on its pivot: + yaw turns its front to the left.
          fz = [0, 1, 2].map((n) => f.forward[n] * c + left[n] * sn),
          fx = [0, 1, 2].map((n) => left[n] * c - f.forward[n] * sn),
          o = [0, 1, 2].map((n) => f.position[n] + f.up[n] * state.bogieHeave[i]! + left[n] * state.bogieSway[i]!),
          mb = this.motion(s + b.at, v, a);
        pose(bogie, o, fx, f.up, fz, body);
        bogie.velocity.set(mb.velocity);
        bogie.acceleration.set(mb.acceleration);
        b.axles.forEach((axle, j) => {
          const w = out.wheelsets[i]![j] as { -readonly [K in keyof RailWheelsetPart]: RailWheelsetPart[K] },
            solved = state.wheelsets[wheel++]!,
            along = s + b.at + axle.at,
            t = this.track.at(along),
            turn = solved.angle,
            c2 = cos(turn),
            s2 = sin(turn),
            mw = this.motion(along, v, a);
          pose(
            w,
            [0, 1, 2].map((n) => t.position[n] + t.up[n] * (axle.radius + solved.heave)),
            [-t.right[0], -t.right[1], -t.right[2]],
            [0, 1, 2].map((n) => t.up[n] * c2 + t.forward[n] * s2),
            [0, 1, 2].map((n) => t.forward[n] * c2 - t.up[n] * s2),
            bogie,
          );
          w.velocity.set(mw.velocity);
          w.acceleration.set(mw.acceleration);
          w.spin = turn;
          w.spinRate = solved.angularVelocity;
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
        f = unit(
          n > 1
            ? [0, 1, 2].map((i) => frames[0].position[i] - frames[n - 1].position[i])
            : Array.from(frames[0].forward),
        );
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
      up: square(
        [0, 1, 2].map((i) => front.u[i] + rear.u[i]),
        forward,
      ),
    };
  }
}

/** Settings of a {@link TrackCamera}. Distances are metres along the track (RailTrack distances, not chainages). */
export interface TrackCameraOptions {
  /** The track the camera stands by. */
  track: RailTrack;
  /**
   * Where along the track the camera stands: a fixed distance (a camera beside the line) or a function of time (a
   * camera car pacing the train, for example `(t) => consist.at(t).distance + 20`). Within the track.
   */
  at: number | ((time: number) => number);
  /**
   * The camera's offset from the centreline there, `[right, up, along]` metres, in the track's level frame: along its
   * forward direction laid flat, right square to it, up the world's (the cant does not tip the camera).
   */
  offset: ArrayLike<number>;
  /** The world point it looks at, at `time`: a consist part's position, a point of a car's body, a place on the line. */
  aim: (time: number) => ArrayLike<number>;
  /** The ground's height under a world point (x, z), so the camera never stands below `clearance` over it. Default none. */
  ground?: (x: number, z: number) => number;
  /** The least height over `ground`, metres, 0 or more. Default 1.5 (a camera on a tripod). */
  clearance?: number;
}

/**
 * A camera placed relative to a railway track: beside the line at a distance along it, or pacing a train, with an
 * offset in the track's level frame and aimed at a point the train's state gives (a body, a bogie, a wheelset). Its
 * pose is a function of time only (no keyframes and no state carried between calls), so a render seeks to any frame and
 * gets the same picture, and the camera reads the same train state the picture and sound do. Call {@link TrackCamera.at}
 * with the time, then read `position` and `target`, or {@link TrackCamera.apply} it to a cinematic `CameraPose`.
 */
export class TrackCamera {
  /** The camera's position after `at`, world metres. */
  readonly position = new Float64Array(3);
  /** The point it looks at after `at`, world metres. */
  readonly target = new Float64Array(3);
  private readonly options: Required<Omit<TrackCameraOptions, 'ground'>> & Pick<TrackCameraOptions, 'ground'>;
  private readonly frame: RailFrame;
  /** @throws RangeError for a missing track or aim, an offset that is not three finite numbers or a negative clearance. */
  constructor(options: TrackCameraOptions) {
    const { track, at, offset, aim, ground, clearance = 1.5 } = options ?? ({} as TrackCameraOptions);
    if (
      !(track instanceof RailTrack) ||
      typeof aim !== 'function' ||
      !(typeof at === 'function' || Number.isFinite(at)) ||
      offset?.length !== 3 ||
      !Array.from(offset).every(Number.isFinite) ||
      !(clearance >= 0 && clearance < Infinity) ||
      (ground !== undefined && typeof ground !== 'function')
    )
      throw new RangeError(
        'Invalid track camera; pass a RailTrack, where along it (metres or a function of time), an offset [right, up, along], an aim function and a clearance of 0 or more',
      );
    this.options = { track, at, offset: Array.from(offset), aim, ground, clearance };
    this.frame = track.at(0);
  }
  /**
   * Places the camera at `time` seconds.
   * @throws RangeError for a distance outside the track, or an aim or ground height that is not finite.
   */
  at(time: number): this {
    const { track, at, offset, aim, ground, clearance } = this.options;
    const d = typeof at === 'function' ? at(time) : at;
    if (!(d >= 0 && d <= track.length))
      throw new RangeError(`Invalid track camera distance ${d}; keep it on the track, 0 to ${track.length} m`);
    const { position: o, forward: f } = track.at(d, this.frame);
    const flat = Math.hypot(f[0], f[2]);
    const along = [f[0] / flat, 0, f[2] / flat],
      right = [-along[2], 0, along[0]];
    for (let i = 0; i < 3; i++) this.position[i] = o[i] + right[i] * offset[0] + along[i] * offset[2];
    this.position[1] += offset[1];
    if (ground) {
      const floor = ground(this.position[0], this.position[2]) + clearance;
      if (!Number.isFinite(floor))
        throw new RangeError('Invalid ground height under the track camera; return finite metres');
      this.position[1] = Math.max(this.position[1], floor);
    }
    const p = aim(time);
    if (!(Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]) && Number.isFinite(p?.[2])))
      throw new RangeError('Invalid track camera aim; return a finite world point');
    this.target.set([p[0], p[1], p[2]]);
    return this;
  }
  /** Places the camera at `time` and writes it into `pose` (its position and target). Returns the pose. */
  apply<P extends { position: Float64Array; target: Float64Array }>(pose: P, time: number): P {
    this.at(time);
    pose.position.set(this.position);
    pose.target.set(this.target);
    return pose;
  }
}
