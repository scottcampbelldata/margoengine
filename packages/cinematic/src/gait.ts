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
  /**
   * Height of the ground at `(x, z)`. A step is an edge in it: the eye drops or rises over the next step. `from` is the
   * height of the last footfall (undefined at the start), so a ground of several storeys ({@link walkableGround}) can
   * answer the surface the walker steps onto, not a roof over it. Default 0.
   */
  ground?: (x: number, z: number, from?: number) => number;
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
  /**
   * What the walker's body may not pass, seen from above: wall segments `[x0, z0, x1, z1, ...]` in the path's plane (a
   * room's walls, partitions, seat backs, closed doors; `wallsFromTriangles` slices them from a mesh). The body is a
   * vertical capsule of `radius` about the eye's axis: it follows the path, slides along a wall it meets and stops at
   * `radius` from one across its way, so the eye never passes through geometry. Default none.
   */
  walls?: ArrayLike<number>;
  /** Radius of the walker's body, metres, above 0 and up to 1: half a shoulder width with clearance. Default 0.25. */
  radius?: number;
}

/** Options of {@link wallsFromTriangles}. */
export interface WallSliceOptions {
  /** Height of the floor the walker stands on. Default 0. */
  floor?: number;
  /**
   * Heights above the floor the walls are cut at: a body's knees, hips and shoulders, so a doorway whose lintel stands
   * above the shoulders but under the head (a walker ducks) still lets the body through. Default [0.3, 1.0, 1.4].
   */
  heights?: readonly number[];
}

/**
 * The walls a walker meets, from a triangle mesh (positions xyz, indices three a triangle; y up): each triangle cut by
 * horizontal planes at `heights` above `floor` gives the segment where it crosses each, so walls, partitions, seat backs
 * and doors that reach the body's height come out as plan segments for {@link GaitOptions.walls}, and the floor and
 * the ceiling, which cross no plane, do not.
 */
export function wallsFromTriangles(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: WallSliceOptions = {},
): Float64Array {
  const { floor = 0, heights = [0.3, 1.0, 1.4] } = options;
  if (!Number.isFinite(floor) || !heights.length || !heights.every(Number.isFinite))
    throw new RangeError('Invalid wall slice; pass a finite floor and finite heights above it');
  const out: number[] = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3,
      b = indices[t + 1] * 3,
      c = indices[t + 2] * 3;
    for (const h of heights) {
      const y = floor + h,
        cut: number[] = [];
      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const yp = positions[p + 1] - y,
          yq = positions[q + 1] - y;
        if (yp < 0 === yq < 0 || yp === yq) continue;
        const f = yp / (yp - yq);
        cut.push(
          positions[p] + (positions[q] - positions[p]) * f,
          positions[p + 2] + (positions[q + 2] - positions[p + 2]) * f,
        );
      }
      if (cut.length === 4) out.push(...cut);
    }
  }
  return Float64Array.from(out);
}

/** Options of {@link walkableGround}. */
export interface WalkableOptions {
  /** Highest step up a foot takes from the last footfall, metres. Default 0.45 (a carriage's entrance step). */
  maxStep?: number;
  /** Steepest surface walked on, degrees from level. Default 40. */
  maxSlope?: number;
  /** Height the walk starts from, when its first point has more than one surface over it. Default the highest. */
  start?: number;
  /** Height where no surface lies under a point (open ground). Default: such a point is an error. */
  fallback?: (x: number, z: number) => number;
  /** Side of the grid cells the triangles are filed in, metres. Default 1. */
  cell?: number;
}

/**
 * The ground a walker stands on, from the loaded meshes' own triangles (positions xyz, indices three a triangle; y up,
 * world or the walk's frame): at `(x, z)` the highest surface no steeper than `maxSlope` that lies no more than
 * `maxStep` above the last footfall, so a carriage's floor, its entrance steps, a platform and a station's floors are
 * walked as modelled, and the roof over a floor is never stepped onto. Give it as {@link GaitOptions.ground}.
 * Each point is a vertical ray down through the triangles filed in its grid cell (barycentric test, Moller and
 * Trumbore, "Fast, minimum storage ray-triangle intersection", JGT 2(1), 1997).
 * @throws RangeError for no meshes, a mesh whose indices or positions do not hold whole triangles, or settings out of
 *   range; the ground it returns throws RangeError for a point with no surface and no `fallback`.
 */
export function walkableGround(
  meshes: readonly { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> }[],
  options: WalkableOptions = {},
): (x: number, z: number, from?: number) => number {
  const { maxStep = 0.45, maxSlope = 40, start, fallback, cell = 1 } = options;
  if (
    !meshes.length ||
    !(maxStep >= 0 && maxStep < 10) ||
    !(maxSlope >= 0 && maxSlope < 90) ||
    !(cell > 0 && cell <= 100) ||
    (start !== undefined && !Number.isFinite(start)) ||
    meshes.some((m) => m.indices.length % 3 !== 0 || m.positions.length % 3 !== 0)
  )
    throw new RangeError(
      'Invalid walkable ground; pass meshes of whole triangles, a maxStep from 0 to 10 m, a maxSlope under 90 degrees and a cell above 0',
    );
  const level = Math.cos((maxSlope * Math.PI) / 180),
    tris: number[] = [],
    grid = new Map<string, number[]>();
  for (const { positions: p, indices } of meshes)
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 3,
        b = indices[t + 1] * 3,
        c = indices[t + 2] * 3,
        ux = p[b] - p[a],
        uy = p[b + 1] - p[a + 1],
        uz = p[b + 2] - p[a + 2],
        vx = p[c] - p[a],
        vy = p[c + 1] - p[a + 1],
        vz = p[c + 2] - p[a + 2],
        nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx,
        l = Math.hypot(nx, ny, nz);
      // A walked surface faces up (either winding: a floor is walked whichever way its triangles turn).
      if (!(l > 0) || Math.abs(ny) / l < level) continue;
      const k = tris.length / 9;
      tris.push(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]);
      const x0 = Math.floor(Math.min(p[a], p[b], p[c]) / cell),
        x1 = Math.floor(Math.max(p[a], p[b], p[c]) / cell),
        z0 = Math.floor(Math.min(p[a + 2], p[b + 2], p[c + 2]) / cell),
        z1 = Math.floor(Math.max(p[a + 2], p[b + 2], p[c + 2]) / cell);
      for (let i = x0; i <= x1; i++)
        for (let j = z0; j <= z1; j++) {
          const key = `${i},${j}`;
          const list = grid.get(key);
          if (list) list.push(k);
          else grid.set(key, [k]);
        }
    }
  return (x, z, from) => {
    const cap = from !== undefined ? from + maxStep : (start ?? Infinity) + (start !== undefined ? maxStep : 0);
    let best = -Infinity;
    for (const k of grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []) {
      const o = k * 9,
        ax = tris[o],
        az = tris[o + 2],
        e1x = tris[o + 3] - ax,
        e1z = tris[o + 5] - az,
        e2x = tris[o + 6] - ax,
        e2z = tris[o + 8] - az,
        det = e1x * e2z - e2x * e1z;
      if (Math.abs(det) < 1e-12) continue;
      const px = x - ax,
        pz = z - az,
        u = (px * e2z - e2x * pz) / det,
        v = (e1x * pz - px * e1z) / det;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      const y = tris[o + 1] + u * (tris[o + 4] - tris[o + 1]) + v * (tris[o + 7] - tris[o + 1]);
      if (y <= cap + 1e-9 && y > best) best = y;
    }
    if (best > -Infinity) return fallback ? Math.max(best, Math.min(fallback(x, z), cap)) : best;
    if (fallback) return fallback(x, z);
    throw new RangeError(
      `No walkable surface under (${x.toFixed(2)}, ${z.toFixed(2)}); give walkableGround a fallback`,
    );
  };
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
/** A body's posture, for {@link postureEye}. */
export type Posture = 'standing' | 'seated';
/** Options of {@link postureEye}. */
export interface PostureOptions {
  /** Standing or seated. Default 'standing'. */
  posture?: Posture;
  /** Stature, metres, 1 to 2.3. Default 1.75. */
  stature?: number;
  /** Seated: height of the seat's top over the floor, metres, 0.2 to 1. Default 0.45. */
  seat?: number;
}
/** Standing eye height over stature (Drillis and Contini 1966, as Winter 2009 tabulates them). */
export const STANDING_EYE = 0.936;
/**
 * Sitting eye height (seat to the outer corner of the eye) over stature: ANSUR II, the US Army's 2012 anthropometric
 * survey (Gordon et al. 2014, public data, tools.openlab.psu.edu/publicData): men 804.5 mm over 1,756.2 mm (n 4,082),
 * women 747.7 mm over 1,628.5 mm (n 1,986), 0.458 and 0.459.
 */
export const SEATED_EYE = 0.458;

/**
 * The eye's height over the floor a body stands or sits on, from measured anthropometry: standing, 0.936 of stature;
 * seated, the seat's height plus 0.458 of stature. A first-person camera takes its height from this, not a raw number:
 * a 1.72 m passenger on a 0.38 m bench sees from 1.17 m, standing from 1.61 m.
 * @throws RangeError for a posture other than 'standing' or 'seated', or a stature or seat out of range.
 * @example
 * postureEye({ posture: 'seated', stature: 1.72, seat: 0.38 }); // 1.168
 */
export function postureEye(options: PostureOptions = {}): number {
  const { posture = 'standing', stature = 1.75, seat = 0.45 } = options;
  if (
    (posture !== 'standing' && posture !== 'seated') ||
    !(stature >= 1 && stature <= 2.3) ||
    !(seat >= 0.2 && seat <= 1)
  )
    throw new RangeError(
      "Invalid posture; pass 'standing' or 'seated', a stature from 1 to 2.3 m and a seat from 0.2 to 1 m",
    );
  return posture === 'seated' ? seat + SEATED_EYE * stature : STANDING_EYE * stature;
}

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
  /** Where the body stands, x and z: on the path, or held off a wall by its radius. */
  x: number;
  z: number;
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
  private readonly ground: (x: number, z: number, from?: number) => number;
  private readonly walls?: Float64Array;
  /** The walls by grid cell (`cell` metres square from `gridX`, `gridZ`): `cellStart[c]` to `cellStart[c + 1]` in `cellWalls`. */
  private gridX = 0;
  private gridZ = 0;
  private gridW = 0;
  private gridH = 0;
  private cell = 1;
  private cellStart = new Int32Array(1);
  private cellWalls = new Int32Array(0);
  private seen = new Int32Array(0);
  private readonly nearWalls: number[] = [];
  private ended?: number;
  private query = 0;
  private tests = 0;
  private readonly radius: number;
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
      walls,
      radius = 0.25,
    } = options ?? ({} as GaitOptions);
    if (
      (walls !== undefined && (typeof walls?.length !== 'number' || walls.length % 4 !== 0)) ||
      !(radius > 0 && radius <= 1)
    )
      throw new RangeError(
        'Invalid gait body; pass walls as [x0, z0, x1, z1, ...] segments and a radius above 0 up to 1 m',
      );
    if (walls) {
      this.walls = Float64Array.from(walls);
      if (!this.walls.every(Number.isFinite)) throw new RangeError('Invalid gait walls; pass finite coordinates');
    }
    this.radius = radius;
    if (this.walls) this.index(this.walls);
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
    this.eye = STANDING_EYE * stature;
    this.gaze = gazeDistance;
    this.stable = stabilisation;
    this.spread = variability;
    this.seed = seed;
    this.restart();
  }
  /**
   * Seconds the walk takes, start to stop. Worked out once and kept: reading it in a loop over the walk
   * (`for (t = 0; t <= walk.duration; ...) walk.at(t)`) must not run the walk to its end every time, which made each
   * following `at` replay from the start.
   */
  get duration(): number {
    if (this.ended === undefined) {
      while (!this.done(this.state)) this.advance();
      this.ended = this.state.time;
    }
    return this.ended;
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
      x: this.points[0],
      z: this.points[1],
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
  private height(x: number, z: number, from?: number): number {
    const y = this.ground(x, z, from);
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
    // The body keeps up at the walker's cruising pace, so a body a wall slowed catches up and ends where the path does.
    this.move(s, cruise * dt);
    if (s.distance >= this.length) s.speed = 0;
    const before = s.phase;
    s.phase += (stepFrequency(s.speed) * dt) / s.scale;
    s.time += dt;
    if (Math.floor(s.phase) > Math.floor(before) && record) {
      const index = Math.floor(s.phase) - 1,
        f = stepFrequency(s.speed),
        p = this.at2(s.distance + (f > 0 ? s.speed / f / 2 : 0)),
        y = this.height(p[0], p[1], s.to);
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
  /**
   * Moves the body from where it stood toward its place on the path and out of every wall it overlaps: a step moves it
   * at most 9 mm (2.2 m/s over 1/240 s), far under its radius, so it is pushed back to the side it came from and never
   * through a wall; a wall across the way holds it at `radius`, one along it lets it slide. Four passes settle a corner.
   */
  private move(s: State, reach: number): void {
    const p = this.at2(s.distance),
      w = this.walls;
    if (!w) {
      s.x = p[0];
      s.z = p[1];
      return;
    }
    // Toward the path's point by no more than this step's walk, so a body held at a wall never jumps past it.
    const r = this.radius,
      gap = Math.hypot(p[0] - s.x, p[1] - s.z),
      take = gap > reach ? reach / gap : 1,
      dx = (p[0] - s.x) * take,
      dz = (p[1] - s.z) * take,
      step = Math.hypot(dx, dz) || 1;
    s.x += dx;
    s.z += dz;
    // Each pass tests the walls in file order, as if it tested them all: only walls within `r + slack` of where they
    // were fetched can reach the body until pushes carry it further than `slack`, and then the rest are fetched again.
    const slack = r / 2,
      near = this.nearWalls;
    let fromX = s.x,
      fromZ = s.z;
    this.near(s.x, s.z, r + slack, near);
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      if (Math.hypot(s.x - fromX, s.z - fromZ) > slack) {
        fromX = s.x;
        fromZ = s.z;
        this.near(s.x, s.z, r + slack, near);
      }
      for (let n = 0; n < near.length; n++) {
        const k = near[n];
        if (Math.hypot(s.x - fromX, s.z - fromZ) > slack) {
          // Pushed past the fetched square: fetch again about here and go on with the walls after this one.
          fromX = s.x;
          fromZ = s.z;
          this.near(s.x, s.z, r + slack, near);
          let next = 0;
          while (next < near.length && near[next] < k) next++;
          n = next - 1;
          continue;
        }
        this.tests++;
        const ax = w[k],
          az = w[k + 1],
          ex = w[k + 2] - ax,
          ez = w[k + 3] - az,
          l2 = ex * ex + ez * ez,
          f = l2 > 0 ? Math.min(1, Math.max(0, ((s.x - ax) * ex + (s.z - az) * ez) / l2)) : 0,
          qx = s.x - (ax + ex * f),
          qz = s.z - (az + ez * f),
          d = Math.hypot(qx, qz);
        if (d >= r) continue;
        // Out along the line from the nearest point; on the segment itself, back the way the body came.
        const nx = d > 1e-9 ? qx / d : -dx / step,
          nz = d > 1e-9 ? qz / d : -dz / step;
        s.x += nx * (r - d);
        s.z += nz * (r - d);
        moved = true;
      }
      if (!moved) break;
    }
  }
  /**
   * Wall segments tested against the body so far: a work count. A step tests only the walls in the grid cells near the
   * body, so a carriage's thousands of wall pieces cost a step a handful of tests, not all of them.
   */
  get wallTests(): number {
    return this.tests;
  }
  /** Files each wall segment under every grid cell its bounding box touches (cells half the body's radius). */
  private index(w: Float64Array): void {
    let x0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      z1 = -Infinity;
    for (let k = 0; k < w.length; k += 2) {
      x0 = Math.min(x0, w[k]);
      x1 = Math.max(x1, w[k]);
      z0 = Math.min(z0, w[k + 1]);
      z1 = Math.max(z1, w[k + 1]);
    }
    const count = w.length / 4;
    // Cells of half the radius, at most about a million of them (a wide plan then has coarser cells).
    this.cell = Math.max(
      this.radius / 2,
      Math.sqrt(((x1 - x0) * (z1 - z0)) / 2 ** 20),
      (x1 - x0) / 4096,
      (z1 - z0) / 4096,
      1e-6,
    );
    this.gridX = x0;
    this.gridZ = z0;
    this.gridW = count ? Math.floor((x1 - x0) / this.cell) + 1 : 1;
    this.gridH = count ? Math.floor((z1 - z0) / this.cell) + 1 : 1;
    const start = new Int32Array(this.gridW * this.gridH + 1);
    const cells = (k: number, visit: (c: number) => void) => {
      const i0 = this.cellX(Math.min(w[k], w[k + 2])),
        i1 = this.cellX(Math.max(w[k], w[k + 2])),
        j0 = this.cellZ(Math.min(w[k + 1], w[k + 3])),
        j1 = this.cellZ(Math.max(w[k + 1], w[k + 3]));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(j * this.gridW + i);
    };
    for (let k = 0; k < w.length; k += 4) cells(k, (c) => start[c + 1]++);
    for (let c = 0; c < this.gridW * this.gridH; c++) start[c + 1] += start[c];
    const fill = start.slice(0, -1),
      list = new Int32Array(start[start.length - 1]);
    for (let k = 0; k < w.length; k += 4) cells(k, (c) => (list[fill[c]++] = k));
    this.cellStart = start;
    this.cellWalls = list;
    this.seen = new Int32Array(count);
  }
  private cellX(x: number): number {
    return Math.min(this.gridW - 1, Math.max(0, Math.floor((x - this.gridX) / this.cell)));
  }
  private cellZ(z: number): number {
    return Math.min(this.gridH - 1, Math.max(0, Math.floor((z - this.gridZ) / this.cell)));
  }
  /** The walls (offsets into `walls`) whose cells meet the square of half-width `reach` about x, z, in file order. */
  private near(x: number, z: number, reach: number, out: number[]): void {
    out.length = 0;
    const mark = ++this.query,
      i0 = this.cellX(x - reach),
      i1 = this.cellX(x + reach),
      j0 = this.cellZ(z - reach),
      j1 = this.cellZ(z + reach);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const c = j * this.gridW + i;
        for (let n = this.cellStart[c]; n < this.cellStart[c + 1]; n++) {
          const k = this.cellWalls[n];
          if (this.seen[k / 4] === mark) continue;
          this.seen[k / 4] = mark;
          out.push(k);
        }
      }
    out.sort((a, b) => a - b);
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
    out.position[0] = s.x + out.bob[0];
    out.position[1] = base + up;
    out.position[2] = s.z + out.bob[2];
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
