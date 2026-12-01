// @margoengine/cinematic/gait: the eye of someone walking, from measured human gait. The walk runs on a fixed 1/240 s
// clock from its start, so a moment's pose is a pure function of the time and the seed at any frame rate.
//
// Measured data (sources in docs/clean-room.md, "First-person gait camera"):
// - Step frequency: the head's dominant frequency, which is the step frequency, rises from 1.4 Hz at 0.6 m/s to 2.5 Hz
//   at 2.2 m/s and stays near 2.0 Hz from 0.8 to 1.8 m/s (Hirasaki et al. 1999). The power law f = a v^b through the
//   two end points gives 1.98 Hz at 1.3 m/s, matching the plateau; step length v / f then grows as v^0.55, the power-law
//   form Grieve and Gear (1966) and Kuo (2001) report.
// - Up and down, and side to side: the body centre of mass moves 2.74 cm (vertical) and 6.99 cm (mediolateral) peak to
//   peak at 0.7 m/s, and 4.83 and 3.85 cm at 1.6 m/s (Orendurff et al. 2004). The head rides on the trunk, so its
//   translation is taken as these.
// - Gaze: walking does not blur a far target (4 m) at 1.8 m/s (Peters et al. 2008), so the vestibulo-ocular and
//   vestibulocollic reflexes hold gaze on it (Hirasaki et al. 1999): the eye bobs, the point looked at does not.
// - Start and stop: steady speed by the end of the third step (Miller and Verstraete 1996).
// - Step-to-step variability: stride time coefficient of variation 1.8 percent (Beauchet et al. 2005).
// - Eye height 0.936 of stature (Drillis and Contini 1966, as Winter 2009 tabulates them).
import { createRandom } from '@margoengine/math/mathutils';
import { cos, ln, pow, sin } from '@margoengine/math/pinned';
import type { CameraPose } from './brain.js';

/** One foot landing: a heel strike, for footstep sounds. */
export interface Footstep {
  /** Seconds from the start of the walk. */
  readonly time: number;
  /** 0 for the first step, then 1, 2 and so on. */
  readonly index: number;
  /** Which foot landed. The left foot takes the first step. */
  readonly foot: 'left' | 'right';
  /** Where it landed, on the walk line and on the ground, in world units. */
  readonly position: readonly [number, number, number];
  /** Walking speed at that moment, metres a second. */
  readonly speed: number;
}

/** Settings of a {@link GaitCamera}. Distances are metres. */
export interface GaitOptions {
  /** The walk, as points on the ground seen from above, `[x, z]`: at least two, not all the same. */
  path: readonly (readonly [number, number])[];
  /** Walking speed once under way, above 0 and up to 2.2 m/s, the measured range. Default 1.3. */
  speed?: number;
  /** Height of the ground at `(x, z)`. A step is an edge in it: the eye drops or rises over the next step. Default 0. */
  ground?: (x: number, z: number) => number;
  /** Stature of the walker; the eye is at 0.936 of it. Default 1.75. */
  stature?: number;
  /** Distance ahead along the walk the eyes look at. Above 0. Default 4, the far target of Peters et al. */
  gazeDistance?: number;
  /**
   * How much of the head's bob the eyes cancel: 1 holds the point looked at still (the reflexes at work), 0 moves it
   * with the head. 0 to 1. Default 1.
   */
  stabilisation?: number;
  /** Stride-to-stride variation as a coefficient of variation, 0 to 0.2. Default 0.018. */
  variability?: number;
  /** The same seed gives the same walk. Default 0. */
  seed?: number;
}

/** The walker at one moment. The arrays are reused: read them, do not keep them. */
export interface GaitSample {
  /** The eye, in world units. */
  readonly position: Float64Array;
  /** The point looked at. */
  readonly target: Float64Array;
  /** The head's bob added to `position`: world units, already in `position`. */
  readonly bob: Float64Array;
  /** Metres a second. */
  speed: number;
  /** Metres walked along the path. */
  distance: number;
  /** Steps taken, with the fraction of the current one. */
  phase: number;
  /** True once the walker has stopped at the end of the path. */
  finished: boolean;
}

const STEP = 1 / 240;
// Hirasaki et al. 1999: 1.4 Hz at 0.6 m/s, 2.5 Hz at 2.2 m/s.
const B = ln(2.5 / 1.4) / ln(2.2 / 0.6);
const A = 1.4 / pow(0.6, B);
/** Step frequency in hertz at `speed` metres a second, from the measured fit (Hirasaki et al. 1999). */
export const stepFrequency = (speed: number): number => (speed > 0 ? A * pow(speed, B) : 0);
/**
 * Peak-to-peak excursion of the head in metres at `speed`: `vertical` and `lateral`. Linear between the measured speeds
 * of Orendurff et al. (2004); the vertical keeps rising past 1.6 m/s (it rises monotonically with speed), the lateral
 * holds there (it is U-shaped with speed); below 0.7 m/s both fall linearly to 0 when standing.
 */
export function headExcursion(speed: number): {
  vertical: number;
  lateral: number;
} {
  const v = Math.max(0, speed),
    u = (v - 0.7) / 0.9,
    still = v < 0.7 ? v / 0.7 : 1;
  return {
    vertical: (v < 0.7 ? 0.0274 : 0.0274 + (0.0483 - 0.0274) * u) * still,
    lateral: (v < 0.7 ? 0.0699 : 0.0699 + (0.0385 - 0.0699) * Math.min(1, u)) * still,
  };
}
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

interface State {
  time: number;
  distance: number;
  speed: number;
  phase: number;
  /** Period multiplier of the current step, near 1. */
  scale: number;
  /** Ground under the last two footfalls, and when and over how long the body moves from one to the other. */
  from: number;
  to: number;
  landed: number;
  settle: number;
}

/**
 * The eye of a walker along a path: it starts from standing, walks at `speed` and stops at the end, bobbing by measured
 * gait data, with footsteps you can play sounds on. Read a moment with {@link GaitCamera.at}, or put it on a camera as a
 * stage: it sets the position and target, so it goes first.
 */
export class GaitCamera {
  /** Footsteps so far, in order, up to the latest moment read. */
  readonly steps: Footstep[] = [];
  private readonly points: Float64Array;
  private readonly lengths: Float64Array;
  private readonly length: number;
  private readonly cruise: number;
  private readonly eye: number;
  private readonly gaze: number;
  private readonly stable: number;
  private readonly spread: number;
  private readonly seed: number;
  private readonly ground: (x: number, z: number) => number;
  private state!: State;
  private random!: () => number;
  private clock = 0;
  private readonly scratch: State = {} as State;
  private readonly point = new Float64Array(2);
  private readonly sample: GaitSample = {
    position: new Float64Array(3),
    target: new Float64Array(3),
    bob: new Float64Array(3),
    speed: 0,
    distance: 0,
    phase: 0,
    finished: false,
  };
  /** @throws RangeError for a path of fewer than two distinct points or an option out of range. */
  constructor(options: GaitOptions) {
    const {
      path,
      speed = 1.3,
      ground = () => 0,
      stature = 1.75,
      gazeDistance = 4,
      stabilisation = 1,
      variability = 0.018,
      seed = 0,
    } = options ?? ({} as GaitOptions);
    if (!Array.isArray(path) || path.length < 2)
      throw new RangeError('Invalid gait path; pass at least two [x, z] points');
    if (!(speed > 0 && speed <= 2.2))
      throw new RangeError('Invalid walking speed; pass above 0 and up to 2.2 m/s, the measured walking range');
    if (
      typeof ground !== 'function' ||
      !(stature > 0 && stature < 3) ||
      !(gazeDistance > 0 && gazeDistance < Infinity) ||
      !(stabilisation >= 0 && stabilisation <= 1) ||
      !(variability >= 0 && variability <= 0.2) ||
      !Number.isFinite(seed)
    )
      throw new RangeError(
        'Invalid gait options; pass a ground function, a stature from 0 to 3 m, a gazeDistance above 0, a stabilisation from 0 to 1, a variability from 0 to 0.2 and a finite seed',
      );
    this.points = new Float64Array(path.length * 2);
    this.lengths = new Float64Array(path.length);
    path.forEach((p, i) => {
      if (!(Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])))
        throw new RangeError('Invalid gait path; pass finite [x, z] points');
      this.points[i * 2] = p[0];
      this.points[i * 2 + 1] = p[1];
      if (i) this.lengths[i] = this.lengths[i - 1] + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]);
    });
    this.length = this.lengths[path.length - 1];
    if (!(this.length > 0)) throw new RangeError('Invalid gait path; pass points that are not all the same');
    this.cruise = speed;
    this.ground = ground;
    this.eye = 0.936 * stature;
    this.gaze = gazeDistance;
    this.stable = stabilisation;
    this.spread = variability;
    this.seed = seed;
    this.restart();
  }
  /** Seconds the walk takes, start to stop. */
  get duration(): number {
    while (!this.done(this.state)) this.advance();
    return this.state.time;
  }
  /** Every footstep up to `until` seconds (default: the whole walk). */
  footsteps(until = Infinity): Footstep[] {
    while (this.state.time < until && !this.done(this.state)) this.advance();
    return this.steps.filter((step) => step.time <= until);
  }
  /**
   * The walker `time` seconds after the start, 0 or more. Reading an earlier moment replays from the start.
   * @throws RangeError for a negative or non-finite time, or when `ground` gives a non-finite height.
   */
  at(time: number): GaitSample {
    if (!(time >= 0 && time < Infinity)) throw new RangeError('Invalid gait time; pass 0 or more seconds');
    if (time < this.state.time) this.restart();
    while (this.state.time + STEP <= time && !this.done(this.state)) this.advance();
    const s = Object.assign(this.scratch, this.state);
    if (time > s.time && !this.done(s)) this.step(s, time - s.time, false);
    this.clock = time;
    return this.write(s);
  }
  /** Stage hook: moves the walk on by `delta` seconds and puts the camera at the eye, looking ahead. */
  update(pose: CameraPose, delta: number): void {
    const sample = this.at(this.clock + delta);
    pose.position.set(sample.position);
    pose.target.set(sample.target);
  }
  /** Moves the walk clock by `delta` seconds without touching a pose, for `seek`. */
  advanceTime(delta: number): void {
    this.at(this.clock + delta);
  }
  private restart(): void {
    const start = this.height(this.points[0], this.points[1]);
    this.random = createRandom(this.seed);
    this.state = {
      time: 0,
      distance: 0,
      speed: 0,
      phase: 0,
      scale: this.stride(),
      from: start,
      to: start,
      landed: 0,
      settle: 1,
    };
    this.steps.length = 0;
    this.clock = 0;
  }
  /** Period multiplier of one step: 1 plus a seeded normal deviate times the coefficient of variation. */
  private stride(): number {
    const u = Math.max(this.random(), 1e-12),
      v = this.random();
    return Math.max(0.5, 1 + this.spread * Math.sqrt(-2 * ln(u)) * cos(2 * Math.PI * v));
  }
  private done(s: State): boolean {
    return s.distance >= this.length;
  }
  private advance(): void {
    this.step(this.state, STEP, true);
  }
  private height(x: number, z: number): number {
    const y = this.ground(x, z);
    if (!Number.isFinite(y))
      throw new RangeError('Invalid ground height; return a finite number for every point of the walk');
    return y;
  }
  /** Moves `s` on by `dt` seconds; a footstep is kept only when `record`. */
  private step(s: State, dt: number, record: boolean): void {
    const cruise = this.cruise,
      frequency = stepFrequency(cruise),
      // Steady by the end of the third step, both starting and stopping (Miller and Verstraete 1996).
      starting = cruise * Math.min(1, (s.time * frequency) / 3),
      stopping = cruise * Math.sqrt(Math.max(0, this.length - s.distance) / ((3 * cruise) / frequency));
    s.speed = Math.min(starting, stopping);
    s.distance = Math.min(this.length, s.distance + s.speed * dt);
    if (s.distance >= this.length) s.speed = 0;
    const before = s.phase;
    s.phase += (stepFrequency(s.speed) * dt) / s.scale;
    s.time += dt;
    if (Math.floor(s.phase) > Math.floor(before) && record) {
      const index = Math.floor(s.phase) - 1,
        f = stepFrequency(s.speed),
        p = this.at2(s.distance + (f > 0 ? s.speed / f / 2 : 0)),
        y = this.height(p[0], p[1]);
      this.steps.push({
        time: s.time - ((s.phase - Math.floor(s.phase)) * s.scale) / Math.max(f, 1e-9),
        index,
        foot: index % 2 ? 'right' : 'left',
        position: [p[0], y, p[1]],
        speed: s.speed,
      });
      s.from = this.base(s);
      s.to = y;
      s.landed = s.time;
      s.settle = f > 0 ? s.scale / f : 1;
      s.scale = this.stride();
    }
  }
  /** Height of the body's base: the ground under the last footfall, moving to the new one over the step after it. */
  private base(s: State): number {
    return s.from + (s.to - s.from) * smooth((s.time - s.landed) / s.settle);
  }
  /** The path point `distance` metres along, `[x, z]`; past the end it runs on along the last leg. */
  private at2(distance: number): Float64Array {
    const { points, lengths, point } = this;
    const n = lengths.length;
    let i = 1;
    while (i < n - 1 && lengths[i] < distance) i++;
    while (i < n - 1 && lengths[i] === lengths[i - 1]) i++;
    const span = lengths[i] - lengths[i - 1],
      t = span > 0 ? (distance - lengths[i - 1]) / span : 0;
    point[0] = points[i * 2 - 2] + (points[i * 2] - points[i * 2 - 2]) * t;
    point[1] = points[i * 2 - 1] + (points[i * 2 + 1] - points[i * 2 - 1]) * t;
    return point;
  }
  private write(s: State): GaitSample {
    const out = this.sample,
      { vertical, lateral } = headExcursion(s.speed),
      // Lowest at each heel strike, two a stride; to the side of the foot in stance, one a stride.
      up = -0.5 * vertical * cos(2 * Math.PI * s.phase),
      side = 0.5 * lateral * sin(Math.PI * s.phase),
      base = this.base(s) + this.eye;
    // Heading from half a metre behind to half a metre ahead, so the sway turns smoothly at a corner.
    let p = this.at2(Math.max(0, s.distance - 0.5));
    const bx = p[0],
      bz = p[1];
    p = this.at2(s.distance + 0.5);
    let hx = p[0] - bx,
      hz = p[1] - bz;
    const size = Math.hypot(hx, hz) || 1;
    hx /= size;
    hz /= size;
    // Right of the heading, with y up.
    const rx = -hz,
      rz = hx;
    out.bob[0] = rx * side;
    out.bob[1] = up;
    out.bob[2] = rz * side;
    p = this.at2(s.distance);
    out.position[0] = p[0] + out.bob[0];
    out.position[1] = base + up;
    out.position[2] = p[1] + out.bob[2];
    p = this.at2(s.distance + this.gaze);
    const loose = 1 - this.stable;
    out.target[0] = p[0] + out.bob[0] * loose;
    out.target[1] = base + up * loose;
    out.target[2] = p[1] + out.bob[2] * loose;
    out.speed = s.speed;
    out.distance = s.distance;
    out.phase = s.phase;
    out.finished = this.done(s);
    return out;
  }
}
