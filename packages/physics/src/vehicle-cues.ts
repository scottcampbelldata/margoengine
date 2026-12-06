// Placed events, input tracks and a path to follow on a vehicle, for film (DYN-04 point 7, docs/physics-parity-bar.md P5).
// Everything drives the car through its own controls (throttle, brake, steer, clutch, gear) or a real impulse, so the tyres,
// springs and drivetrain still decide what it does: a car told to take a bend too fast still slides. Each is read from the
// world's step count each step and holds no state of its own, so a restored snapshot replays it bit for bit.
import { atan, hypot } from '@margoengine/math/pinned';
import { STANDARD_GRAVITY } from '@margoengine/math/gravity';
import { sampleKeys } from './keyed-curve.js';
import type { Vec3 } from './math.js';
import { invalidVehicle, type Vehicle, type VehicleInput } from './vehicle.js';

/** A driver control a {@link VehicleTrack} or an `input` cue sets. */
export type VehicleAxis = 'throttle' | 'brake' | 'steer' | 'clutch';

/**
 * One change to a vehicle at `at` seconds of the world's clock (`physics.stepCount * physics.fixedTimestep`), made before the
 * first step that starts at or after it. A cue holds one action.
 */
export type VehicleCue = { at: number } & (
  | { /** Holds these controls from `at` on, until a later cue, track or path takes them. */ input: VehicleInput }
  | { /** Shifts the drivetrain into this gear: -1 reverse, 0 neutral, 1 first. */ gear: number }
  | {
      /** A real impulse on the chassis in newton seconds (a knock, a kerb strike), at `point` (world) or its centre of mass. */
      impulse: Vec3;
      point?: Vec3;
    }
  | {
      /** Hands every control back to the program: the director sets nothing from `at` until a later cue, track or path. */ release: true;
    }
);

/**
 * One control keyed over time. It owns the control from its first key to its last; after that the control goes back to the
 * other source that started last (a path, a cue), or keeps the track's last value when there is none.
 */
export interface VehicleTrack {
  /** Key times in seconds of the world's clock, rising. */
  times: readonly number[];
  /** The control at each key: throttle and steer from -1 to 1, brake and clutch from 0 to 1. */
  values: readonly number[];
  /** 'smooth' (default): a cubic through every key, held inside the control's range. 'linear': straight between keys. */
  interpolation?: 'smooth' | 'linear';
}

/** How {@link VehicleDirector.follow} drives a path. */
export interface VehicleFollowOptions {
  /** When to start, in seconds of the world's clock (default now). */
  at?: number;
  /** The cruising speed in metres per second, 0 or more. */
  speed: number;
  /** The pure-pursuit look-ahead in metres (default the larger of 2 wheelbases and 0.6 s of the current speed). */
  lookahead?: number;
  /** The path is a closed loop (default false: the car brakes to a stop at its end, at up to 0.3 g). */
  loop?: boolean;
}

type Source =
  | { start: number; kind: 'input'; input: VehicleInput }
  | { start: number; kind: 'release' }
  | { start: number; kind: 'track'; axis: VehicleAxis; track: VehicleTrack; end: number }
  | { start: number; kind: 'follow'; path: Vec3[]; lengths: number[]; options: VehicleFollowOptions };

const AXES: readonly VehicleAxis[] = ['throttle', 'brake', 'steer', 'clutch'];
const LOW: Record<VehicleAxis, number> = { throttle: -1, steer: -1, brake: 0, clutch: 0 };
const ACTIONS = ['input', 'gear', 'impulse', 'release'] as const;
/** The speed error in m/s at which the follower's throttle or brake is full. */
const SPEED_BAND = 2;
/** The deceleration the follower plans to stop at the end of an open path, 0.3 g. */
const STOP = 0.3 * STANDARD_GRAVITY;

const finite3 = (v: unknown, label: string): Vec3 => {
  const a = v as number[];
  if (!Array.isArray(a) || a.length !== 3 || !a.every(Number.isFinite))
    throw invalidVehicle(`${label} is [x, y, z] of finite numbers.`);
  return [a[0]!, a[1]!, a[2]!];
};
const clampTo = (axis: VehicleAxis, v: number): number => Math.min(1, Math.max(LOW[axis], v));

/**
 * Cues, control tracks and a path for one vehicle. Made by {@link directVehicle}; it runs at the start of each of the
 * vehicle's steps. For each control the source that started last wins (a cue, a track inside its keys or the path; one
 * placed later wins a tie), so a film layers them: follow the road, a brake track for the skid inside it, then hand back.
 */
export class VehicleDirector {
  private readonly sources: Source[] = [];
  private readonly placed: VehicleCue[] = [];
  private disposed = false;
  /** @internal */
  constructor(private readonly vehicle: Vehicle) {
    if (vehicle['directed'])
      throw invalidVehicle('This vehicle already has a director; use it, or dispose it first.', 'state');
    vehicle['directed'] = (dt) => this.step(dt);
  }
  /** The world's clock in seconds: the start of the next step. */
  get time(): number {
    const physics = this.vehicle.physics;
    return physics.stepCount * physics.fixedTimestep;
  }
  /**
   * Places a cue. Cues at one time run in the order they were placed, before the step's controls are set.
   * @throws MargoError (`unsupported`) for a time before now or not finite, no action or more than one, controls out of
   * range, a gear that is not a whole number from -1 or a vehicle without a drivetrain, or an impulse that is not finite.
   */
  cue(cue: VehicleCue): this {
    this.live();
    const at = this.startOf((cue as { at?: unknown })?.at, 'A vehicle cue');
    const actions = ACTIONS.filter((key) => key in cue);
    if (actions.length !== 1)
      throw invalidVehicle(
        `A vehicle cue holds one action: ${ACTIONS.join(', ')} (got ${actions.join(', ') || 'none'}).`,
      );
    if ('input' in cue) {
      const input = cue.input ?? {};
      for (const axis of AXES) {
        const v = input[axis];
        if (v !== undefined && !(Number.isFinite(v) && v >= LOW[axis] && v <= 1))
          throw invalidVehicle(`A vehicle cue's ${axis} is from ${LOW[axis]} to 1 (got ${v}).`);
      }
      this.sources.push({ start: at, kind: 'input', input: { ...input } });
    } else if ('release' in cue) this.sources.push({ start: at, kind: 'release' });
    else if ('gear' in cue) {
      if (!this.vehicle.drivetrain) throw invalidVehicle('A gear cue needs a vehicle made with a drivetrain.');
      if (!(Number.isInteger(cue.gear) && cue.gear >= -1))
        throw invalidVehicle(`A gear cue's gear is a whole number: -1 reverse, 0 neutral, 1 first (got ${cue.gear}).`);
    } else {
      finite3(cue.impulse, "A vehicle cue's impulse");
      if (cue.point !== undefined) finite3(cue.point, "A vehicle cue's point");
    }
    let k = this.placed.length;
    while (k > 0 && this.placed[k - 1]!.at > cue.at) k--;
    this.placed.splice(k, 0, { ...cue } as VehicleCue);
    return this;
  }
  /**
   * Keys one control over time. A later track on the same control replaces it.
   * @throws MargoError (`unsupported`) for keys that are not finite, times that do not rise, no key, or values out of the
   * control's range.
   */
  track(axis: VehicleAxis, track: VehicleTrack): this {
    this.live();
    if (!AXES.includes(axis)) throw invalidVehicle(`A vehicle track drives ${AXES.join(', ')} (got ${String(axis)}).`);
    const { times, values } = track ?? ({} as VehicleTrack);
    if (!Array.isArray(times) || !Array.isArray(values) || times.length < 1 || times.length !== values.length)
      throw invalidVehicle('A vehicle track needs times and values of the same length, one key or more.');
    for (let i = 0; i < times.length; i++) {
      if (!Number.isFinite(times[i]) || !(values[i]! >= LOW[axis] && values[i]! <= 1))
        throw invalidVehicle(`A vehicle track's times are finite and its ${axis} from ${LOW[axis]} to 1 (key ${i}).`);
      if (i > 0 && !(times[i]! > times[i - 1]!)) throw invalidVehicle(`A vehicle track's times rise (key ${i}).`);
    }
    if (track.interpolation !== undefined && track.interpolation !== 'smooth' && track.interpolation !== 'linear')
      throw invalidVehicle("A vehicle track's interpolation is 'smooth' or 'linear'.");
    const entry: Source = {
      start: this.stepOf(times[0]!),
      end: this.stepOf(times[times.length - 1]!),
      kind: 'track',
      axis,
      track: { ...track, times: [...times], values: [...values] },
    };
    const at = this.sources.findIndex((s) => s.kind === 'track' && s.axis === axis);
    if (at >= 0) this.sources.splice(at, 1);
    this.sources.push(entry);
    return this;
  }
  /**
   * Drives along `path` (world points, two or more) at `speed`: pure pursuit (Coulter 1992) steers the front wheels at the
   * point one look-ahead along the path from the nearest point to the rear axle, and the throttle and brake hold the speed
   * in proportion to its error (full at 2 m/s). Open paths end braked to a stop. It sets throttle, brake and steer; a later
   * cue or track takes any of them back. A car whose tyres cannot hold the line slides off it, as a real one would.
   * @throws MargoError (`unsupported`) for fewer than two points, points that are not finite or all the same, a speed or
   * look-ahead out of range, a time before now, or a vehicle with no steered or no unsteered wheel.
   */
  follow(path: readonly Vec3[], options: VehicleFollowOptions): this {
    this.live();
    if (!Array.isArray(path) || path.length < 2)
      throw invalidVehicle('A vehicle path is two or more [x, y, z] points.');
    const points = path.map((p, i) => finite3(p, `Vehicle path point ${i}`));
    const ring = options?.loop === true;
    const lengths = [0];
    for (let i = 1; i < points.length + (ring ? 1 : 0); i++) {
      const a = points[i - 1]!,
        b = points[i % points.length]!;
      lengths.push(lengths[i - 1]! + hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    }
    if (!(lengths.at(-1)! > 0)) throw invalidVehicle('A vehicle path needs points that are not all the same.');
    if (!(Number.isFinite(options?.speed) && options.speed >= 0))
      throw invalidVehicle(`A vehicle path's speed is a finite number of m/s, 0 or more (got ${options?.speed}).`);
    if (options.lookahead !== undefined && !(Number.isFinite(options.lookahead) && options.lookahead > 0))
      throw invalidVehicle(`A vehicle path's lookahead is a finite length above 0 m (got ${options.lookahead}).`);
    if (!this.vehicle['axles']())
      throw invalidVehicle('Following a path needs steered wheels (steer: true) and unsteered ones to steer about.');
    const start = this.startOf(options.at ?? this.time, 'A vehicle path');
    this.sources.push({ start, kind: 'follow', path: points, lengths, options: { ...options, loop: ring } });
    return this;
  }
  /** The cues still to come, in the order they will run. */
  pendingCues(): readonly VehicleCue[] {
    const first = this.vehicle.physics.stepCount;
    return this.placed.filter((c) => this.stepOf(c.at) >= first);
  }
  /** Drops every cue, track and path. The controls stay as the last step left them. */
  clear(): this {
    this.sources.length = 0;
    this.placed.length = 0;
    return this;
  }
  /** Stops directing; the vehicle drives on from its program's controls. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    if (this.vehicle['directed']) this.vehicle['directed'] = null;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }

  /** Runs this step's cues, then sets each control from the source that started last. */
  private step(dt: number): void {
    const vehicle = this.vehicle,
      n = vehicle.physics.stepCount;
    for (const cue of this.placed) {
      if (this.stepOf(cue.at) !== n) continue;
      if ('gear' in cue) vehicle.drivetrain!.gear = cue.gear;
      else if ('impulse' in cue) vehicle.chassis.applyImpulse(cue.impulse, cue.point);
    }
    const winner: (Source | null)[] = AXES.map(() => null);
    for (const source of this.sources) {
      if (source.start > n || (source.kind === 'track' && source.end < n)) continue;
      AXES.forEach((axis, i) => {
        const has =
          source.kind === 'track'
            ? source.axis === axis
            : source.kind === 'follow'
              ? axis !== 'clutch'
              : source.kind === 'release' || (source as { input: VehicleInput }).input[axis] !== undefined;
        if (has && (winner[i] === null || source.start >= winner[i]!.start)) winner[i] = source;
      });
    }
    if (winner.every((w) => w === null || w.kind === 'release')) return;
    // A control no source sets keeps what the program last gave it.
    const input: Required<VehicleInput> = {
      throttle: vehicle.maxEngineForce ? vehicle.engineForce / vehicle.maxEngineForce : 0,
      brake: vehicle.maxBrakeForce ? vehicle.brake / vehicle.maxBrakeForce : 0,
      steer: vehicle.maxSteeringAngle ? vehicle.steering / vehicle.maxSteeringAngle : 0,
      clutch: 0,
    };
    let followed: Partial<Record<VehicleAxis, number>> | null = null;
    // The middle of the step: the control is held over it.
    const t = (n + 0.5) * dt;
    AXES.forEach((axis, i) => {
      const w = winner[i];
      if (!w || w.kind === 'release') {
        input[axis] = clampTo(axis, input[axis]);
        return;
      }
      if (w.kind === 'input') input[axis] = w.input[axis]!;
      else if (w.kind === 'track')
        input[axis] = clampTo(
          axis,
          sampleKeys(w.track.times, w.track.values, t, w.track.interpolation === 'linear')[0],
        );
      else input[axis] = (followed ??= this.pursue(w))[axis]!;
    });
    vehicle.setInput(input);
  }

  /** Pure pursuit (Coulter 1992) and a proportional speed hold for one step of a path. */
  private pursue(source: Extract<Source, { kind: 'follow' }>): Partial<Record<VehicleAxis, number>> {
    const vehicle = this.vehicle,
      { front, rear } = vehicle['axles']()!,
      { path, lengths, options } = source,
      q = vehicle.chassis.rotation,
      // The chassis's up axis; the pursuit works in the plane across it.
      up: Vec3 = [
        2 * (q[0] * q[1] - q[3] * q[2]),
        1 - 2 * (q[0] * q[0] + q[2] * q[2]),
        2 * (q[1] * q[2] + q[3] * q[0]),
      ],
      flat = (v: Vec3): Vec3 => {
        const d = v[0] * up[0] + v[1] * up[1] + v[2] * up[2];
        return [v[0] - d * up[0], v[1] - d * up[1], v[2] - d * up[2]];
      },
      axis = flat([front[0] - rear[0], front[1] - rear[1], front[2] - rear[2]]),
      base = hypot(axis[0], axis[1], axis[2]),
      heading: Vec3 = [axis[0] / base, axis[1] / base, axis[2] / base],
      left: Vec3 = [
        up[1] * heading[2] - up[2] * heading[1],
        up[2] * heading[0] - up[0] * heading[2],
        up[0] * heading[1] - up[1] * heading[0],
      ],
      total = lengths.at(-1)!,
      segments = lengths.length - 1,
      corner = (i: number): Vec3 => path[i % path.length]!;
    // The nearest point of the path to the rear axle, as a distance along it.
    // ponytail: a scan of every segment each step, and a path that crosses itself can jump to the nearer crossing; keep
    // a window around the last point if long or self-crossing paths need it.
    let near = 0,
      best = Infinity;
    for (let i = 0; i < segments; i++) {
      const a = corner(i),
        b = corner(i + 1),
        ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        span = lengths[i + 1]! - lengths[i]!;
      if (!(span > 0)) continue;
      const s = Math.min(
          1,
          Math.max(0, ((rear[0] - a[0]) * ab[0] + (rear[1] - a[1]) * ab[1] + (rear[2] - a[2]) * ab[2]) / (span * span)),
        ),
        d = hypot(a[0] + ab[0] * s - rear[0], a[1] + ab[1] * s - rear[1], a[2] + ab[2] * s - rear[2]);
      if (d < best) {
        best = d;
        near = lengths[i]! + s * span;
      }
    }
    const speed = vehicle.speed,
      reach = options.lookahead ?? Math.max(2 * base, 0.6 * Math.abs(speed)),
      remaining = options.loop ? Infinity : total - near;
    let along = near + reach;
    along = options.loop ? along % total : Math.min(total, along);
    let k = 0;
    while (k < segments - 1 && lengths[k + 1]! < along) k++;
    const a = corner(k),
      b = corner(k + 1),
      span = lengths[k + 1]! - lengths[k]!,
      s = span > 0 ? (along - lengths[k]!) / span : 0,
      goal = flat([
        a[0] + (b[0] - a[0]) * s - rear[0],
        a[1] + (b[1] - a[1]) * s - rear[1],
        a[2] + (b[2] - a[2]) * s - rear[2],
      ]),
      distance = hypot(goal[0], goal[1], goal[2]);
    let steer = 0;
    if (distance > 1e-9) {
      // Curvature 2 sin(alpha) / L of the arc through the rear axle to the goal, and the steer angle atan(curvature x wheelbase).
      const sine = (goal[0] * left[0] + goal[1] * left[1] + goal[2] * left[2]) / distance,
        angle = atan(((2 * sine) / distance) * base);
      steer = vehicle.maxSteeringAngle > 0 ? Math.min(1, Math.max(-1, angle / vehicle.maxSteeringAngle)) : 0;
    }
    if (remaining <= 0.05) return { throttle: 0, brake: 1, steer };
    const target = Math.min(options.speed, Math.sqrt(2 * STOP * remaining)),
      error = (target - speed) / SPEED_BAND;
    return { throttle: Math.min(1, Math.max(0, error)), brake: Math.min(1, Math.max(0, -error)), steer };
  }
  private startOf(at: unknown, label: string): number {
    const physics = this.vehicle.physics;
    if (typeof at !== 'number' || !Number.isFinite(at) || this.stepOf(at) < physics.stepCount)
      throw invalidVehicle(`${label}'s at is a time in seconds, now (${this.time}) or later (got ${String(at)}).`);
    return this.stepOf(at);
  }
  /** The step a time falls in: the first step starting at or after it. */
  private stepOf(at: number): number {
    return Math.ceil(at / this.vehicle.physics.fixedTimestep - 1e-9);
  }
  private live(): void {
    if (this.disposed)
      throw invalidVehicle('This vehicle director was disposed; make a new one with directVehicle(vehicle).', 'state');
  }
}

/**
 * Placed events, control tracks and a path to follow for `vehicle`, for film: `cue` changes it at a time (controls held from
 * then on, a gear, an impulse on the chassis, control handed back), `track` keys a control over time and `follow` drives a
 * path at a speed. All go through the car's own controls, so its tyres and springs still decide what it does. Read from the
 * world's step count, so a shot replays the same after a snapshot restore (with the vehicle's motion state).
 *
 * ```ts
 * const director = directVehicle(car);
 * director.follow([[0, 0, 0], [0, 0, 40], [20, 0, 60]], { speed: 12 });
 * director.track('brake', { times: [4, 4.5], values: [0, 1] });
 * director.cue({ at: 6, release: true });
 * ```
 */
export function directVehicle(vehicle: Vehicle): VehicleDirector {
  return new VehicleDirector(vehicle);
}
