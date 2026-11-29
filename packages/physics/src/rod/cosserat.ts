// A rod that stretches and shears as well as bending and twisting: Kugelstadt and Schömer's Cosserat rod ("Position and
// Orientation Based Cosserat Rods", SCA 2016), solved by the strand solver of `@margoengine/physics/strands` (XPBD with a
// direct banded solve of the chain, Deul et al. 2018), set up from a rod's own words. `Rod` of `@margoengine/physics/rod`
// is the capsule chain in a rigid `Physics` world, inextensible across its links; this one lives in a `PhysicsWorld` and
// its links shear and stretch as a soft cable, a vine or a rubber hose does.
import type { Quat, Vec3 } from '@margoengine/math';
import type { Bed, Wind } from '@margoengine/math/fields';
import { MargoError } from '@margoengine/math/errors';
import { hypot } from '@margoengine/math/pinned';
import type { SegmentLoad, SegmentLoads, SegmentState } from '../loads/segments.js';
import {
  type StrandAnchor,
  type StrandCapsule,
  type StrandLoadOptions,
  type StrandLoads,
  type StrandPointLoad,
  type StrandReading,
  StrandSolver,
} from '../strands/index.js';
import type { PhysicsWorld } from '../world/world.js';

/** How far below its law the strand solver's bending was measured, at most: 0.5e-4 to 0.9e-4 of the exact, 20 to 200 links. */
const LAW_MARGIN = 1e-4;

/**
 * The fewest links whose bending deflection is within `accuracy` of Euler-Bernoulli's, by the strand solver's measured
 * first-order law, deflection (1 - 1 / n)^2 of the exact, less its measured margin: 1 - (1 - 1 / n)^2 + 1e-4 <= accuracy,
 * at most 4,096.
 */
export function cosseratLinks(accuracy: number): number {
  const short = (n: number) => 1 - (1 - 1 / n) ** 2 + LAW_MARGIN;
  let n = Math.ceil(1 / (1 - Math.sqrt(1 - (accuracy - LAW_MARGIN))));
  if (!(n <= 4096)) return 4096;
  while (n > 1 && short(n - 1) <= accuracy) n--;
  while (short(n) > accuracy) n++;
  return Math.min(n, 4096);
}

/** Options of {@link CosseratRod.load}. Every field but the centre line has a default. */
export interface CosseratRodOptions {
  /** The rest centre line, two or more points from the root to the free end; a bent line gives a rest curvature. */
  readonly points?: readonly Vec3[];
  /** The root of a straight rod, with `end` (instead of `points`). */
  readonly start?: Vec3;
  /** The free end of a straight rod. */
  readonly end?: Vec3;
  /**
   * Number of links (default: the fewest that bend to within `accuracy`). The strand solver's bending converges first order:
   * a cantilever under its own weight deflects (1 - 1 / links)^2 of Euler-Bernoulli's, slender or thick (measured to 1e-4
   * from 20 to 200 links, up to 1e-4 short of it), so 20 links are 9.8 % stiff, 40 are 4.9 % and 200 are 1.0 %.
   */
  readonly segments?: number;
  /**
   * The bending deflection's shortfall the default link count is held to (default 0.01, 1 %): the fewest links n with
   * 1 - (1 - 1 / n)^2, plus the law's measured 1e-4, at most this: 202 at 1 %, 101 at 2 %, 40 at 5 %. Ignored when
   * `segments` is given.
   */
  readonly accuracy?: number;
  /** Radius in metres (default 0.01). */
  readonly radius?: number;
  /** Density in kg/m^3 (default 1140, nylon). */
  readonly density?: number;
  /** Young's modulus in pascals (default 3e9); stretching EA and bending EI follow from it and the round section. */
  readonly youngModulus?: number;
  /** Shear modulus in pascals (default E / 2.8); shearing GA and twisting GJ follow from it. */
  readonly shearModulus?: number;
  /** How the root is held: `'fixed'` where `points` starts (default), or a pose at each time, for an animated holder. */
  readonly attachStart?: 'fixed' | ((time: number) => StrandAnchor);
  /** Viscous damping per second (default 2). */
  readonly damping?: number;
  /** The air or water it moves through, for its drag (default still air). */
  readonly wind?: Wind;
  /** Cross-flow drag coefficient (default 1.2). */
  readonly drag?: number;
  /** The ground it lies on (default none). */
  readonly bed?: Bed;
  /** Capsules and spheres it touches (default none). */
  readonly colliders?: readonly (StrandCapsule | ((time: number) => StrandCapsule))[];
  /** Links touch one another (default true). */
  readonly selfContacts?: boolean;
  /**
   * The loads on its links, as `Rod` takes them: `segmentLoads(sea)` of `@margoengine/physics/loads` for water (buoyancy,
   * Morison drag and the water's acceleration, vortex lift) or `segmentAirLoads(wind)`, in place of `wind`'s drag (default
   * none). Each link's force goes half to each end and its moment as a couple across it, its drag as a damping toward
   * the flow shared by its ends, its added mass half on each end.
   */
  readonly loads?: SegmentLoads;
}

/** A rod's segment loads given to the strand solver's points (`StrandLoads`). */
class SegmentsOnPoints implements StrandLoads {
  private readonly states: SegmentState[] = [];
  private readonly out: SegmentLoad[] = [];

  constructor(
    private readonly loads: SegmentLoads,
    private readonly radius: number,
    private readonly gravity: readonly [number, number, number],
  ) {}

  apply(_strand: number, points: readonly StrandReading[], time: number, dt: number, out: StrandPointLoad[]): void {
    const n = points.length - 1;
    while (this.states.length < n) {
      this.states.push({
        position: [0, 0, 0],
        tangent: [0, 1, 0],
        velocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        diameter: 2 * this.radius,
        length: 0,
      });
      this.out.push({
        force: [0, 0, 0],
        moment: [0, 0, 0],
        drag: { across: 0, along: 0, flow: [0, 0, 0], at: [0, 0, 0] },
        addedMass: 0,
        addedInertia: 0,
      });
    }
    const states = this.states.slice(0, n),
      loads = this.out.slice(0, n);
    for (let j = 0; j < n; j++) {
      const a = points[j]!,
        b = points[j + 1]!,
        d: Vec3 = [b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]],
        l = hypot(d[0], d[1], d[2]),
        t: Vec3 = l > 0 ? [d[0] / l, d[1] / l, d[2] / l] : [0, 1, 0],
        dv: Vec3 = [b.velocity[0] - a.velocity[0], b.velocity[1] - a.velocity[1], b.velocity[2] - a.velocity[2]],
        state = states[j] as { -readonly [K in keyof SegmentState]: SegmentState[K] };
      state.position = [
        (a.position[0] + b.position[0]) / 2,
        (a.position[1] + b.position[1]) / 2,
        (a.position[2] + b.position[2]) / 2,
      ];
      state.tangent = t;
      state.velocity = [
        (a.velocity[0] + b.velocity[0]) / 2,
        (a.velocity[1] + b.velocity[1]) / 2,
        (a.velocity[2] + b.velocity[2]) / 2,
      ];
      // The segment's turn across it from its ends' speeds: t x (v_b - v_a) / l.
      state.angularVelocity =
        l > 0
          ? [(t[1] * dv[2] - t[2] * dv[1]) / l, (t[2] * dv[0] - t[0] * dv[2]) / l, (t[0] * dv[1] - t[1] * dv[0]) / l]
          : [0, 0, 0];
      state.length = l;
    }
    this.loads.apply(states, { time, dt, gravity: this.gravity }, loads);
    for (const point of out) {
      point.flow = [0, 0, 0];
      point.damping = 0;
      point.force = [0, 0, 0];
      point.addedMass = 0;
    }
    for (let j = 0; j < n; j++) {
      const { force, moment, drag, addedMass } = loads[j]!,
        t = states[j]!.tangent,
        l = states[j]!.length,
        // A moment M across the segment is the couple f = (M x t) / l at its ends, +f at its far end.
        f: Vec3 =
          l > 0
            ? [
                (moment[1] * t[2] - moment[2] * t[1]) / l,
                (moment[2] * t[0] - moment[0] * t[2]) / l,
                (moment[0] * t[1] - moment[1] * t[0]) / l,
              ]
            : [0, 0, 0];
      for (const [k, sign] of [
        [j, -1],
        [j + 1, 1],
      ] as const) {
        const p = out[k]!,
          c = drag.across / 2,
          total = p.damping + c;
        for (let i = 0; i < 3; i++) {
          p.force[i] = p.force[i]! + force[i]! / 2 + sign * f[i]!;
          // The flow each end sees, weighted by the damping each of its segments gives it.
          p.flow[i] = total > 0 ? (p.flow[i]! * p.damping + drag.flow[i]! * c) / total : drag.flow[i]!;
        }
        p.damping = total;
        p.addedMass = (p.addedMass ?? 0) + addedMass / 2;
      }
    }
  }
}

function invalid(message: string): MargoError {
  return new MargoError('unsupported', `${message} See https://margoengine.com/errors#rods`);
}

function positive(value: number | undefined, fallback: number, label: string, unit: string): number {
  if (value === undefined) return fallback;
  if (!(value > 0 && Number.isFinite(value)))
    throw invalid(`CosseratRod ${label} must be a positive finite number of ${unit}.`);
  return value;
}

/** `points` resampled to `n` links of equal length along the line. */
function resample(points: readonly Vec3[], n: number): Vec3[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    lengths.push(lengths[i - 1]! + hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const total = lengths[lengths.length - 1]!,
    out: Vec3[] = [];
  if (!(total > 0)) throw invalid('CosseratRod points must not all be the same; pass a centre line with a length.');
  let at = 1;
  for (let k = 0; k <= n; k++) {
    const s = (total * k) / n;
    while (at < points.length - 1 && lengths[at]! < s) at++;
    const span = lengths[at]! - lengths[at - 1]!,
      t = span > 0 ? (s - lengths[at - 1]!) / span : 0,
      a = points[at - 1]!,
      b = points[at]!;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  return out;
}

/**
 * An extensible, shearable Cosserat rod in a `PhysicsWorld`: `await CosseratRod.load(world, {points, radius,
 * youngModulus})`. The world steps it; read its centre line with `points()` and its frames with `frames()`.
 */
export class CosseratRod {
  /** The strand solver that steps it, for its own controls (`rate`, contact geometry, threads). */
  readonly solver: StrandSolver;
  /** Its number of links. */
  readonly segments: number;

  private constructor(solver: StrandSolver, segments: number) {
    this.solver = solver;
    this.segments = segments;
  }

  /**
   * Adds a rod to `world`.
   * @param world The world to add it to.
   * @param options The centre line, section, material, holder and surroundings.
   * @param load The strand solver's own loading options (its id, threads, an abort signal, rigid capsules).
   * @throws MargoError (`unsupported`) for a centre line of fewer than two distinct points or a value out of range.
   */
  static async load(
    world: PhysicsWorld,
    options: CosseratRodOptions,
    load: StrandLoadOptions = {},
  ): Promise<CosseratRod> {
    const line = options?.points ?? (options?.start && options.end ? [options.start, options.end] : undefined);
    if (!line || line.length < 2)
      throw invalid('A CosseratRod needs its centre line: pass points (two or more) or start and end.');
    const accuracy = options.accuracy ?? 0.01;
    if (!(accuracy > 0 && accuracy < 1))
      throw invalid('CosseratRod accuracy is a fraction above 0 and below 1 (0.01 bends to within 1 %).');
    const segments = options.segments ?? cosseratLinks(accuracy);
    if (!Number.isInteger(segments) || segments < 1 || segments > 4096)
      throw invalid('CosseratRod segments must be an integer from 1 to 4096.');
    const radius = positive(options.radius, 0.01, 'radius', 'metres'),
      young = positive(options.youngModulus, 3e9, 'youngModulus', 'pascals'),
      attach = options.attachStart ?? 'fixed';
    if (attach !== 'fixed' && typeof attach !== 'function')
      throw invalid("CosseratRod attachStart is 'fixed' or a function of time giving the root's pose.");
    if (options.loads !== undefined && typeof options.loads?.apply !== 'function')
      throw invalid('CosseratRod loads are a provider with apply(segments, context, out); pass segmentLoads(sea).');
    options.loads?.prepare?.(segments);
    const solver = await StrandSolver.load(load);
    world.add(solver, {
      strands: [
        {
          points: resample(line, segments),
          radius,
          density: positive(options.density, 1140, 'density', 'kg/m^3'),
          young,
          shear: positive(options.shearModulus, young / 2.8, 'shearModulus', 'pascals'),
          ...(options.drag === undefined ? {} : { drag: positive(options.drag, 1.2, 'drag', 'coefficient') }),
          ...(attach === 'fixed' ? {} : { anchor: attach }),
        },
      ],
      ...(options.damping === undefined ? {} : { damping: options.damping }),
      ...(options.wind ? { wind: options.wind } : {}),
      ...(options.loads ? { loads: new SegmentsOnPoints(options.loads, radius, world.gravity) } : {}),
      ...(options.bed ? { bed: options.bed } : {}),
      ...(options.colliders ? { colliders: options.colliders } : {}),
      selfCollision: options.selfContacts ?? true,
    });
    return new CosseratRod(solver, segments);
  }

  /** The centre line now, x y z of each of its `segments + 1` points. */
  points(out: Float32Array = new Float32Array((this.segments + 1) * 3)): Float32Array {
    if (out.length < (this.segments + 1) * 3) throw invalid('CosseratRod points buffer must hold 3 numbers a point.');
    for (let k = 0; k <= this.segments; k++) out.set(this.solver.sample(0, k).position, 3 * k);
    return out;
  }

  /** Each point's material frame now, x y z w. */
  frames(out: Float32Array = new Float32Array((this.segments + 1) * 4)): Float32Array {
    if (out.length < (this.segments + 1) * 4) throw invalid('CosseratRod frames buffer must hold 4 numbers a point.');
    for (let k = 0; k <= this.segments; k++) out.set(this.solver.sample(0, k).rotation as Quat, 4 * k);
    return out;
  }

  /** Releases the solver's native helpers; stop advancing the world first. */
  [Symbol.dispose](): void {
    this.solver[Symbol.dispose]();
  }
}
