// @margoengine/physics/straps: hanging strap handles in a moving vehicle (a tram, a bus, a train), as damped pendulums
// on the gravity felt in the car body. Each strap swings fore and aft and side to side about its pivot on the rail, two
// planar pendulums with the exact sine restoring term (a pendulum in an accelerating frame feels gravity less the
// frame's acceleration: Marion and Thornton, Classical Dynamics of Particles and Systems). The two planes are not
// coupled and the car body's angular acceleration is left out (under 1 percent of g in a tram). A fixed 1/240 s step
// with semi-implicit Euler and pinned sines: the same input gives the same angles on every engine. 80 straps cost 640
// pendulum updates a 60 Hz frame.
import { atan2, cos, hypot, sin } from '@margoengine/math/pinned';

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
  /** Steps owed to the next call, a fraction. */
  private time = 0;
  /** @throws RangeError for lengths that are not above 0, a count below 1 or a damping outside 0 to 1. */
  constructor(options: StrapOptions) {
    const { lengths, count = 1, damping = 0.03 } = options ?? ({} as StrapOptions);
    const list = typeof lengths === 'number' ? new Float64Array(count).fill(lengths) : Float64Array.from(lengths ?? []);
    if (
      !(Number.isInteger(count) && count >= 1) ||
      !list.length ||
      !list.every((l) => l > 0 && l < Infinity) ||
      !(damping >= 0 && damping <= 1)
    )
      throw new RangeError(
        'Invalid straps; pass lengths above 0 (one number or one per strap), a whole count of 1 or more and a damping from 0 to 1',
      );
    this.count = list.length;
    this.lengths = list;
    this.damping = damping;
    this.angles = new Float64Array(this.count * 2);
    this.rates = new Float64Array(this.count * 2);
  }
  /** Hangs every strap at rest along `gravity`, `[x, y, z]` m/s^2 in the car body. */
  settle(gravity: ArrayLike<number>): void {
    const [side, up, forward] = check(gravity);
    for (let i = 0; i < this.count; i++) {
      this.angles[i * 2] = atan2(forward, -up);
      this.angles[i * 2 + 1] = atan2(side, -up);
    }
    this.rates.fill(0);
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
