// Placed events and target tracks on joints, for film (DYN-03 point 7, docs/physics-parity-bar.md P3). A cue changes a
// joint at a time on the world's clock; a track keys a joint axis's target over time and drives it through the joint's own
// capped motor, so the bodies follow it with real forces and still collide, carry loads and break. Both are read from the
// world's step count each step and hold no state of their own, so a restored snapshot replays them bit for bit.
import { jointInput } from './joint-errors.js';
import type { JointDof, MotorOptions, PhysicsJoint } from './joints.js';
import type { Physics, PhysicsAttachment } from './physics.js';

/**
 * One change to a joint at `at` seconds of the world's clock (`physics.stepCount * physics.fixedTimestep`), made before
 * the first step that starts at or after it. A cue holds one action.
 */
export type JointCue = { at: number } & (
  | {
      /** Drives `dof` (or a hinge's, slider's or rope's own axis) as `setAxisMotor` / `setMotor`. */ motor: MotorOptions & {
        dof?: JointDof;
      };
    }
  | { /** Turns every motor of the joint off. */ clearMotor: true }
  | {
      /** Sets `dof`'s (or the joint's own axis's) limits to `[min, max]`. */ limits: readonly [number, number];
      dof?: JointDof;
    }
  | { /** Takes `dof`'s (or the joint's own axis's) limits away. */ clearLimits: true; dof?: JointDof }
  | { /** Takes the joint out of the solve (false) or puts it back (true). */ enabled: boolean }
  | { /** Lets the two bodies collide (true) or not (false). */ contacts: boolean }
  | { /** Breaks the joint, as {@link PhysicsJoint.break}. */ break: true }
  | { /** Mends a broken joint, as {@link PhysicsJoint.repair}. */ repair: true }
);

/**
 * A joint axis's target keyed over time, driven by the joint's motor as a spring toward the curve's value with the
 * curve's slope as its target speed. Before the first key the track does nothing; after the last it holds the last value
 * at rest.
 */
export interface JointTrack {
  /** Key times in seconds of the world's clock, rising. */
  times: readonly number[];
  /** The target at each key: radians for a turn, metres for a slide or a rope's or spring's length. */
  values: readonly number[];
  /** The axis it drives; leave it out for a hinge's, slider's or rope's own axis. */
  dof?: JointDof;
  /** 'smooth' (default): a cubic through every key with continuous speed, at rest at the first and last key. 'linear': straight between keys. */
  interpolation?: 'smooth' | 'linear';
  /** The motor's natural frequency in hertz, per kilogram (default 5): the lag behind the curve is about its acceleration over (2 pi f)^2. */
  frequency?: number;
  /** The motor's damping ratio (default 1, critical). */
  dampingRatio?: number;
  /** The most force or torque the motor applies, N or N m (default no cap): the track never pushes harder than this. */
  maxForce?: number;
}

const ACTIONS = ['motor', 'clearMotor', 'limits', 'clearLimits', 'enabled', 'contacts', 'break', 'repair'] as const;

/** The value and slope of a track at time `t`. */
function sample(track: JointTrack, t: number): [number, number] {
  const { times, values } = track,
    n = times.length - 1;
  if (t >= times[n]!) return [values[n]!, 0];
  if (t <= times[0]!) return [values[0]!, 0];
  let lo = 0,
    hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo]!,
    t1 = times[hi]!,
    v0 = values[lo]!,
    v1 = values[hi]!,
    h = t1 - t0,
    s = (t - t0) / h;
  if (track.interpolation === 'linear') return [v0 + (v1 - v0) * s, (v1 - v0) / h];
  // Cubic Hermite with Catmull-Rom slopes over the neighbouring keys, zero at the ends.
  const slope = (i: number): number =>
      i <= 0 || i >= n ? 0 : (values[i + 1]! - values[i - 1]!) / (times[i + 1]! - times[i - 1]!),
    m0 = slope(lo) * h,
    m1 = slope(hi) * h,
    s2 = s * s,
    s3 = s2 * s;
  return [
    (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * v1 + (s3 - s2) * m1,
    ((6 * s2 - 6 * s) * v0 + (3 * s2 - 4 * s + 1) * m0 + (-6 * s2 + 6 * s) * v1 + (3 * s2 - 2 * s) * m1) / h,
  ];
}

/**
 * Cues and tracks for a world's joints. Made by {@link directJoints}; it runs before each step of the world.
 */
export class JointDirector implements PhysicsAttachment {
  private readonly placed: { joint: PhysicsJoint; cue: JointCue }[] = [];
  private readonly driven: { joint: PhysicsJoint; track: JointTrack }[] = [];
  private disposed = false;
  /** @internal */
  constructor(private readonly physics: Physics) {
    physics.attach(this);
  }
  /** The world's clock in seconds: the start of the next step. */
  get time(): number {
    return this.physics.stepCount * this.physics.fixedTimestep;
  }
  /**
   * Places a cue on a joint. Cues at one time run in the order they were placed, before that step's tracks.
   * @throws MargoError (`unsupported`) for a time before now or not finite, a cue with no action or more than one, or an
   * action the joint would refuse (an unknown or locked axis, a motor or limits out of range).
   */
  cue(joint: PhysicsJoint, cue: JointCue): this {
    this.live();
    const at = (cue as { at?: unknown })?.at;
    if (typeof at !== 'number' || !Number.isFinite(at) || this.stepOf(at) < this.physics.stepCount)
      throw jointInput(`A joint cue's at is a time in seconds, now (${this.time}) or later (got ${String(at)}).`);
    const actions = ACTIONS.filter((key) => key in cue);
    if (actions.length !== 1)
      throw jointInput(`A joint cue holds one action: ${ACTIONS.join(', ')} (got ${actions.join(', ') || 'none'}).`);
    const dof = (cue as { dof?: JointDof }).dof;
    if ('motor' in cue) {
      const { dof: axis, ...motor } = cue.motor ?? {};
      joint.checkAxis(axis, motor);
    } else if ('limits' in cue) joint.checkAxis(dof, undefined, cue.limits as [number, number]);
    else if ('clearLimits' in cue) joint.checkAxis(dof);
    else if (
      ('enabled' in cue && typeof cue.enabled !== 'boolean') ||
      ('contacts' in cue && typeof cue.contacts !== 'boolean')
    )
      throw jointInput('A joint cue sets enabled or contacts to true or false.');
    else if (!joint.valid) throw jointInput('A joint cue needs a joint in the world; this one was removed.');
    let k = this.placed.length;
    while (k > 0 && this.placed[k - 1]!.cue.at > at) k--;
    this.placed.splice(k, 0, { joint, cue });
    return this;
  }
  /**
   * Drives a joint axis along keyed targets. A later track on the same joint and axis replaces it.
   * @throws MargoError (`unsupported`) for keys that are not finite, times that do not rise, fewer than one key, or a
   * motor the joint would refuse.
   */
  track(joint: PhysicsJoint, track: JointTrack): this {
    this.live();
    const { times, values } = track ?? ({} as JointTrack);
    if (!Array.isArray(times) || !Array.isArray(values) || times.length < 1 || times.length !== values.length)
      throw jointInput('A joint track needs times and values of the same length, one key or more.');
    for (let i = 0; i < times.length; i++) {
      if (!Number.isFinite(times[i]) || !Number.isFinite(values[i]))
        throw jointInput(`A joint track's keys are finite numbers (key ${i}).`);
      if (i > 0 && !(times[i]! > times[i - 1]!)) throw jointInput(`A joint track's times rise (key ${i}).`);
    }
    if (track.interpolation !== undefined && track.interpolation !== 'smooth' && track.interpolation !== 'linear')
      throw jointInput("A joint track's interpolation is 'smooth' or 'linear'.");
    joint.checkAxis(track.dof, this.motorOf(track, values[0]!, 0));
    const at = this.driven.findIndex((d) => d.joint === joint && d.track.dof === track.dof);
    const entry = { joint, track: { ...track, times: [...times], values: [...values] } };
    if (at >= 0) this.driven[at] = entry;
    else this.driven.push(entry);
    return this;
  }
  /** The cues still to come, in the order they will run. */
  pendingCues(): readonly { joint: PhysicsJoint; cue: JointCue }[] {
    const first = this.physics.stepCount;
    return this.placed.filter((p) => this.stepOf(p.cue.at) >= first);
  }
  /** The tracks, in the order they were added. */
  tracks(): readonly { joint: PhysicsJoint; track: JointTrack }[] {
    return this.driven;
  }
  /** Drops every cue and track of `joint`, or of every joint with none given. Motors stay as the last step left them. */
  clear(joint?: PhysicsJoint): this {
    const keep = (p: { joint: PhysicsJoint }): boolean => joint !== undefined && p.joint !== joint;
    this.placed.splice(0, this.placed.length, ...this.placed.filter(keep));
    this.driven.splice(0, this.driven.length, ...this.driven.filter(keep));
    return this;
  }
  /** @internal Runs the cues of the step about to start, then sets each track's motor for the step's end. */
  beforeStep(dt: number): void {
    const n = this.physics.stepCount;
    for (const { joint, cue } of this.placed) if (joint.valid && this.stepOf(cue.at) === n) apply(joint, cue);
    const start = n * dt,
      end = start + dt,
      slack = dt * 1e-9;
    for (const { joint, track } of this.driven) {
      const { times } = track;
      if (!joint.valid || end < times[0]! - slack || start >= times[times.length - 1]! + slack) continue;
      const [value, speed] = sample(track, end),
        motor = this.motorOf(track, value, speed);
      if (track.dof === undefined) joint.setMotor(motor);
      else joint.setAxisMotor(track.dof, motor);
    }
  }
  /** Stops directing; the world steps on with the joints as they are. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.placed.length = 0;
    this.driven.length = 0;
    this.physics.detach(this);
  }
  private motorOf(track: JointTrack, value: number, speed: number): MotorOptions {
    return {
      targetPosition: value,
      targetVelocity: speed,
      frequency: track.frequency ?? 5,
      dampingRatio: track.dampingRatio ?? 1,
      maxForce: track.maxForce ?? Infinity,
    };
  }
  /** The step a time falls in: the first step starting at or after it. */
  private stepOf(at: number): number {
    return Math.ceil(at / this.physics.fixedTimestep - 1e-9);
  }
  private live(): void {
    if (this.disposed) throw jointInput('This joint director was disposed; make a new one with directJoints(physics).');
  }
}

function apply(joint: PhysicsJoint, cue: JointCue): void {
  if ('motor' in cue) {
    const { dof, ...motor } = cue.motor;
    if (dof === undefined) joint.setMotor(motor);
    else joint.setAxisMotor(dof, motor);
  } else if ('clearMotor' in cue) joint.clearMotor();
  else if ('limits' in cue) {
    if (cue.dof === undefined) joint.setLimits(cue.limits[0], cue.limits[1]);
    else joint.setAxisLimits(cue.dof, cue.limits[0], cue.limits[1]);
  } else if ('clearLimits' in cue) {
    if (cue.dof === undefined) joint.clearLimits();
    else joint.clearAxisLimits(cue.dof);
  } else if ('enabled' in cue) joint.enabled = cue.enabled;
  else if ('contacts' in cue) joint.contactsEnabled = cue.contacts;
  else if ('break' in cue) joint.break();
  else joint.repair();
}

/**
 * Placed events and target tracks for the joints of `physics`, for film: `cue` changes a joint at a time (a motor, limits,
 * on or off, a break, a repair) and `track` keys an axis's target over time, followed through the joint's capped motor so
 * the physics stays real. Read from the world's step count, so a shot replays the same after a snapshot restore.
 *
 * ```ts
 * const director = directJoints(physics);
 * director.track(door, { times: [0, 1, 2], values: [0, 1.4, 0] });
 * director.cue(door, { at: 2.5, break: true });
 * ```
 */
export function directJoints(physics: Physics): JointDirector {
  return new JointDirector(physics);
}
