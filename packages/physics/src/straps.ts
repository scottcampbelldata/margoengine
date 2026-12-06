// @margoengine/physics/straps: hanging strap handles in a moving vehicle (a tram, a bus, a train), as damped pendulums
// on the gravity felt in the car body. Each strap swings fore and aft and side to side about its pivot on the rail, two
// planar pendulums with the exact sine restoring term (a pendulum in an accelerating frame feels gravity less the
// frame's acceleration: Marion and Thornton, Classical Dynamics of Particles and Systems). The two planes are not
// coupled and the car body's angular acceleration is left out (under 1 percent of g in a tram). A fixed 1/240 s step
// with semi-implicit Euler and pinned sines: the same input gives the same angles on every engine. 80 straps cost 640
// pendulum updates a 60 Hz frame.
import { atan2, cos, hypot, sin } from '@margoengine/math/pinned';
import { axisAngleToQuaternion, multiplyQuaternions } from '@margoengine/math/quat';

/** Settings of {@link HangingStraps}. */
export interface StrapOptions {
  /**
   * Equivalent simple-pendulum length of each strap in metres, above 0: one for all of them or one per strap. A strap
   * is a physical pendulum; {@link equivalentLength} turns webbing and handle into this length.
   */
  lengths: number | ArrayLike<number>;
  /** How many straps when `lengths` is one number, 1 or more. Default 1. */
  count?: number;
  /**
   * Damping ratio of the swing (air drag on the handle and rubbing at the rail), 0 to 1. Default 0.03, Margo's
   * assumption: no measured value for a strap handle was found.
   */
  damping?: number;
  /**
   * The car-body axis of a rod the parts hang from, which then turn only about it: `'z'` for a rod along the car (a
   * curtain on a side window swings side to side only), `'x'` for a rod across it (fore and aft only). A part hung
   * along a rod cannot swing in its own plane without its top edge leaving the rod. Default: none, a strap on one
   * point, swinging both ways.
   */
  hinge?: 'x' | 'z';
}

const STEP = 1 / 240;

/**
 * Equivalent simple-pendulum length of a strap: uniform webbing of `webbingLength` metres and `webbingMass` kg hung from
 * the pivot, and a handle of `handleMass` kg whose centre of mass is `handleDistance` metres below the pivot. It is the
 * moment of inertia about the pivot over the first moment of mass, I / (m r).
 * @throws RangeError for a length that is not above 0 or a mass below 0 (with not both masses 0).
 */
export function equivalentLength(
  webbingLength: number,
  webbingMass: number,
  handleDistance: number,
  handleMass: number,
): number {
  if (
    !(webbingLength > 0 && handleDistance > 0 && webbingMass >= 0 && handleMass >= 0 && webbingMass + handleMass > 0) ||
    ![webbingLength, webbingMass, handleDistance, handleMass].every(Number.isFinite)
  )
    throw new RangeError('Invalid strap; pass lengths above 0 and masses of 0 or more, not both 0');
  const inertia = (webbingMass * webbingLength * webbingLength) / 3 + handleMass * handleDistance * handleDistance,
    moment = (webbingMass * webbingLength) / 2 + handleMass * handleDistance;
  return inertia / moment;
}

/**
 * Hanging straps swinging on the gravity felt in a vehicle. Call {@link HangingStraps.step} each frame with the frame
 * time and the felt gravity `[x, y, z]` in the car body's model space, +y up (as glTF: +z forward, +x left), for
 * example `VehicleRide.gravity` from `@margoengine/cinematic/ride`, then read `angles`.
 */
export class HangingStraps {
  /** Number of straps. */
  readonly count: number;
  /**
   * Two angles per strap, radians from the car body's down: `[z, x]`, positive when the handle swings towards +z
   * (forward) and towards +x (left). Read them each frame; the array is reused.
   */
  readonly angles: Float64Array;
  /** Their rates, radians a second, laid out like `angles`. */
  readonly rates: Float64Array;
  private readonly lengths: Float64Array;
  private readonly damping: number;
  /** Which of the two angles (fore-aft, side) may move. */
  private readonly free: [boolean, boolean];
  /** Steps owed to the next call, a fraction. */
  private time = 0;
  /** @throws RangeError for lengths that are not above 0, a count below 1 or a damping outside 0 to 1. */
  constructor(options: StrapOptions) {
    const { lengths, count = 1, damping = 0.03, hinge } = options ?? ({} as StrapOptions);
    const list = typeof lengths === 'number' ? new Float64Array(count).fill(lengths) : Float64Array.from(lengths ?? []);
    if (
      !(Number.isInteger(count) && count >= 1) ||
      !list.length ||
      !list.every((l) => l > 0 && l < Infinity) ||
      !(damping >= 0 && damping <= 1) ||
      !(hinge === undefined || hinge === 'x' || hinge === 'z')
    )
      throw new RangeError(
        "Invalid straps; pass lengths above 0 (one number or one per strap), a whole count of 1 or more, a damping from 0 to 1 and a hinge of 'x', 'z' or none",
      );
    this.count = list.length;
    this.lengths = list;
    this.damping = damping;
    this.free = [hinge !== 'z', hinge !== 'x'];
    this.angles = new Float64Array(this.count * 2);
    this.rates = new Float64Array(this.count * 2);
  }
  /** Hangs every strap at rest along `gravity`, `[x, y, z]` m/s^2 in the car body. */
  settle(gravity: ArrayLike<number>): void {
    const [side, up, forward] = check(gravity);
    for (let i = 0; i < this.count; i++) {
      this.angles[i * 2] = this.free[0] ? atan2(forward, -up) : 0;
      this.angles[i * 2 + 1] = this.free[1] ? atan2(side, -up) : 0;
    }
    this.rates.fill(0);
  }
  /** The time of the last {@link HangingStraps.seek}, or NaN before the first. */
  private last = NaN;
  /**
   * Follows a moving vehicle's clock: from the last call's time to `time` the straps swing (`step`); on the first call,
   * when the clock goes back (a seek) or jumps on by more than `maxGap` seconds, they hang at rest along `gravity`
   * (`settle`), so a render that seeks to a moment starts from a steady hang instead of a swing it never saw.
   * @throws RangeError as `step` does, or for a `time` that is not finite (a negative clock is fine) or a `maxGap` that is not finite and 0 or more.
   */
  seek(time: number, gravity: ArrayLike<number>, maxGap = 0.25): void {
    if (!(Number.isFinite(time) && maxGap >= 0 && maxGap < Infinity))
      throw new RangeError('Invalid strap seek; pass a finite time and a gap of 0 or more seconds');
    const delta = time - this.last;
    if (!(delta >= 0 && delta <= maxGap)) this.settle(gravity);
    else this.step(delta, gravity);
    this.last = time;
  }
  /**
   * Strap `i`'s swing as a rotation `[x, y, z, w]` in the car body's axes, about its pivot: the fore-aft angle about the
   * body's x (left) axis, then the side angle about its z (forward) axis. A part hung from the pivot (a handle, a
   * curtain on its rod) takes it as a turn in its parent's space (`@margoengine/gltf/scene` `NodeRig.rotate`); at rest
   * under plain gravity it is the identity, so the part hangs plumb.
   * @throws RangeError for an index that is not a strap's.
   */
  rotationAt(i: number, out: number[] = [0, 0, 0, 1]): number[] {
    if (!(Number.isInteger(i) && i >= 0 && i < this.count))
      throw new RangeError('Invalid strap index; pass 0 to count - 1');
    const fore = axisAngleToQuaternion([1, 0, 0], -this.angles[i * 2]),
      side = axisAngleToQuaternion([0, 0, 1], this.angles[i * 2 + 1]),
      q = multiplyQuaternions(side, fore);
    for (let k = 0; k < 4; k++) out[k] = q[k];
    return out;
  }
  /**
   * Moves the straps on by `delta` seconds under the felt `gravity`, `[x, y, z]` m/s^2 in the car body, held
   * over the frame. Steps of 1/240 s; a remainder carries to the next call.
   * @throws RangeError for a negative or non-finite delta or a gravity that is not 3 finite numbers.
   */
  step(delta: number, gravity: ArrayLike<number>): void {
    if (!(delta >= 0 && delta < Infinity)) throw new RangeError('Invalid strap delta; pass 0 or more seconds');
    const [side, up, forward] = check(gravity),
      size = hypot(side, up, forward),
      { angles, rates, lengths, damping } = this;
    // Counted in steps, with a billionth of a step of slack, so 1/60 s frames take exactly four steps each.
    this.time += delta / STEP;
    while (this.time >= 1 - 1e-9) {
      this.time -= 1;
      for (let i = 0; i < this.count; i++) {
        const l = lengths[i],
          drag = 2 * damping * Math.sqrt(size / l);
        for (let axis = 0; axis < 2; axis++) {
          if (!this.free[axis]) continue;
          const k = i * 2 + axis,
            a = angles[k],
            along = axis ? side : forward;
          // Torque over m L^2 from the felt gravity on the bob at (L sin a, -L cos a) in this plane.
          rates[k] += ((along * cos(a) + up * sin(a)) / l - drag * rates[k]) * STEP;
          angles[k] += rates[k] * STEP;
        }
      }
    }
  }
}

function check(gravity: ArrayLike<number>): [number, number, number] {
  const g: [number, number, number] = [Number(gravity?.[0]), Number(gravity?.[1]), Number(gravity?.[2])];
  if (!g.every(Number.isFinite) || gravity.length !== 3)
    throw new RangeError('Invalid strap gravity; pass [x, y, z] as 3 finite numbers, such as [0, -9.81, 0]');
  return g;
}

/** Settings of {@link LooseObject}. */
export interface LooseObjectOptions {
  /** Static friction coefficient: the object starts to slide once the felt pull along its axis passes this times g. Default 0.15 (porcelain on varnished wood). */
  staticFriction?: number;
  /** Kinetic friction coefficient while it slides, at most `staticFriction`. Default 0.12. */
  kineticFriction?: number;
  /** The stops along its axis, metres from its rest place: `[back, front]`, back 0 or less, front 0 or more. Default `[-Infinity, Infinity]`. */
  stops?: readonly [number, number];
}

/**
 * A loose object on a moving vehicle's surface (a cup on a table, a case on a rack) sliding along one axis under the
 * felt pull, with Coulomb friction (Amontons' laws: it holds while the pull stays under static friction times g, then
 * slides against kinetic friction) and stops where it meets an edge. One semi-implicit Euler step per call, as a frame
 * moves it; {@link LooseObject.seek} puts it back at rest on a seek.
 */
export class LooseObject {
  /** Metres from its rest place along the axis. */
  position = 0;
  /** Metres a second along the axis. */
  speed = 0;
  private readonly staticFriction: number;
  private readonly kineticFriction: number;
  private readonly stops: readonly [number, number];
  private last = NaN;
  /** @throws RangeError for friction that is negative, kinetic above static, or stops that do not hold 0. */
  constructor(options: LooseObjectOptions = {}) {
    const { staticFriction = 0.15, kineticFriction = 0.12, stops = [-Infinity, Infinity] } = options ?? {};
    if (
      !(staticFriction >= 0 && kineticFriction >= 0 && kineticFriction <= staticFriction) ||
      !(stops[0] <= 0 && stops[1] >= 0)
    )
      throw new RangeError('Invalid loose object; pass friction 0 or more (kinetic at most static) and stops round 0');
    this.staticFriction = staticFriction;
    this.kineticFriction = kineticFriction;
    this.stops = stops;
  }
  /**
   * Moves it on by `delta` seconds under the felt pull `along` its axis, m/s^2 (the felt gravity's component on the
   * axis, `VehicleRide.gravity[2]` for a forward axis), with `g` the felt gravity's size.
   */
  step(delta: number, along: number, g = 9.80665): void {
    if (!(delta >= 0 && Number.isFinite(along) && g > 0))
      throw new RangeError('Invalid slide step; pass a delta of 0 or more and a finite pull');
    if (this.speed === 0 && Math.abs(along) <= this.staticFriction * g) return;
    const friction = -Math.sign(this.speed || along) * this.kineticFriction * g;
    this.speed += (along + friction) * delta;
    if (Math.sign(this.speed) !== Math.sign(along) && Math.abs(along) < this.staticFriction * g) this.speed = 0;
    this.position = Math.min(this.stops[1], Math.max(this.stops[0], this.position + this.speed * delta));
    if (this.position === this.stops[0] || this.position === this.stops[1]) this.speed = 0;
  }
  /**
   * Follows a clock as {@link HangingStraps.seek} does: steps from the last call's time, or on the first call, a seek
   * back or a jump of more than `maxGap` seconds puts it back at rest in its place.
   */
  seek(time: number, along: number, maxGap = 0.25, g = 9.80665): void {
    const delta = time - this.last;
    if (!(delta >= 0 && delta <= maxGap)) {
      this.position = 0;
      this.speed = 0;
    } else this.step(delta, along, g);
    this.last = time;
  }
}
