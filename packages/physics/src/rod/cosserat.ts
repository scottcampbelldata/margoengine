// A rod that stretches and shears as well as bending and twisting: Kugelstadt and Schömer's Cosserat rod ("Position and
// Orientation Based Cosserat Rods", SCA 2016), solved by the strand solver of `@margoengine/physics/strands` (XPBD with a
// direct banded solve of the chain, Deul et al. 2018), set up from a rod's own words. `Rod` of `@margoengine/physics/rod`
// is the capsule chain in a rigid `Physics` world, inextensible across its links; this one lives in a `PhysicsWorld` and
// its links shear and stretch as a soft cable, a vine or a rubber hose does.
import type { Quat, Vec3 } from '@margoengine/math';
import type { Bed, Wind } from '@margoengine/math/fields';
import { MargoError } from '@margoengine/math/errors';
import { hypot } from '@margoengine/math/pinned';
import { type StrandAnchor, type StrandCapsule, type StrandLoadOptions, StrandSolver } from '../strands/index.js';
import type { PhysicsWorld } from '../world/world.js';

/** Options of {@link CosseratRod.load}. Every field but the centre line has a default. */
export interface CosseratRodOptions {
  /** The rest centre line, two or more points from the root to the free end; a bent line gives a rest curvature. */
  readonly points?: readonly Vec3[];
  /** The root of a straight rod, with `end` (instead of `points`). */
  readonly start?: Vec3;
  /** The free end of a straight rod. */
  readonly end?: Vec3;
  /** Number of links (default 24). Bending converges as 1 / links (5 % stiff at 40 on a slender cantilever). */
  readonly segments?: number;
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
    const segments = options.segments ?? 24;
    if (!Number.isInteger(segments) || segments < 1 || segments > 4096)
      throw invalid('CosseratRod segments must be an integer from 1 to 4096.');
    const radius = positive(options.radius, 0.01, 'radius', 'metres'),
      young = positive(options.youngModulus, 3e9, 'youngModulus', 'pascals'),
      attach = options.attachStart ?? 'fixed';
    if (attach !== 'fixed' && typeof attach !== 'function')
      throw invalid("CosseratRod attachStart is 'fixed' or a function of time giving the root's pose.");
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
