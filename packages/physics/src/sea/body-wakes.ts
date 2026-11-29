import { MargoError } from '@margoengine/math/errors';
import type { Solver } from '../world/solver.js';
import { WakeBodySource, type WakeDisplacementBody } from './wake-body-source.js';
import { WAKE_HEIGHT_FIELD, type WakeParams, type WakeSample, WakeSolver } from './wake.js';

/** The water under the wakes: its surface's height, and whatever else its readers take (flow, density, cell). */
export interface BodyWakeSea {
  elevation(x: number, z: number, t: number): number;
}

/** What {@link bodyWakes} is made from. */
export interface BodyWakesOptions<Sea extends BodyWakeSea> {
  /** The sea without the bodies' wakes: what `LoadSolver` takes as `sea`. */
  readonly sea: Sea;
  /** Every wake's grid and water (cells, cellSize, centre, depth, density, sponge ...), as a `WakeSolver` takes them. */
  readonly wake?: Omit<WakeParams, 'sources' | 'initial'>;
  /** The start of the solvers' ids (default 'bodyWake'): body 0 has `bodyWake0.source` and `bodyWake0`. */
  readonly id?: string;
}

/** One wake a floating body, from {@link bodyWakes}. */
export interface BodyWakes<Sea extends BodyWakeSea> {
  /** Each body's source, in the bodies' order. */
  readonly sources: readonly WakeBodySource[];
  /** Each body's wake, in the bodies' order. */
  readonly wakes: readonly WakeSolver[];
  /** The solvers' ids in stepping order (the sources, then the wakes), for `world.couple([...ids, 'loads', 'rigid'])`. */
  readonly ids: readonly string[];
  /** The wakes' grid, as `WakeSolver.grid`. */
  readonly grid: WakeSolver['grid'];
  /**
   * The water body `index` (in the bodies' order) floats in: the sea and the wake of every body on another rigid row,
   * without its own, each read as its own source lands on a surface. Pass it as that body's `sea` (`LoadBody.sea`).
   * @throws MargoError `state` (errors#physics-wake) for an index that is not a body's.
   */
  sea(index: number): Sea;
  /** Every wake summed at a point: the surface to draw, and a `SpectralSea` patch. */
  sample(x: number, z: number, out?: WakeSample): WakeSample;
  /** Every wake's height grid summed (x fastest, then z), written at each call: what `WaterWake` draws. */
  heights(): Float64Array;
}

/**
 * One wake for each floating body, added to a `PhysicsWorld` that holds the `RigidSolver`: bodies rock each other
 * through the waves they make, and none rides its own. A floating body's radiation (`floating`'s panel memory)
 * already holds the push of the waves it makes; a body that reads one shared wake it also feeds counts them twice,
 * at a strength set by the grid. Here each body has its own submerged `WakeBodySource` and `WakeSolver`; the wake is
 * linear, so the wakes summed are the wake all the bodies make together (draw `heights()`), and `sea(index)` is that
 * sum less the body's own. Each body's water enters its wake from the depth its radiation sets, and the body reads
 * the other wakes through the same footprint ({@link wakeSourceDepth}): the wake carries off no more energy than the
 * body's radiation gives up, and a wave pushes a body exactly as hard as the body's motion makes that wave, so the
 * trade gains no energy. Each source measures its body against the sea without the wakes, so every wake holds
 * exactly the volume its body has displaced under that sea, and a body makes its waves by its own motion alone (its
 * scattering of a neighbour's wave is not modelled).
 * Costs one wake (six transforms a step) a body, and each reading a pass over every other wake's grid: for a field
 * of small debris feed one shared `WakeSolver` that the debris does not read.
 * @throws MargoError `state` (errors#physics-wake) without a body or a sea that has `elevation(x, z, t)`, or for a
 *   body without `radiation` (give `floating` its radiation, and pass `displacing(bodies)`).
 */
export function bodyWakes<Sea extends BodyWakeSea>(
  world: { add(solver: Solver<never>, params: never): unknown },
  bodies: readonly WakeDisplacementBody[],
  options: BodyWakesOptions<Sea>,
): BodyWakes<Sea> {
  const { sea, wake = {}, id = 'bodyWake' } = options ?? ({} as BodyWakesOptions<Sea>);
  if (
    typeof world?.add !== 'function' ||
    !Array.isArray(bodies) ||
    !bodies.length ||
    typeof sea?.elevation !== 'function' ||
    typeof id !== 'string' ||
    !id
  )
    throw new MargoError(
      'state',
      'Body wakes need a world, at least one displacing body, a sea with elevation(x, z, t) and a nonempty id. See https://margoengine.com/errors#physics-wake',
    );
  const { cells, cellSize, centre, depth, density } = wake,
    add = world.add.bind(world) as (solver: unknown, params: unknown) => unknown,
    sources: WakeBodySource[] = [],
    wakes: WakeSolver[] = [],
    kernels: Float64Array[] = [],
    seas: Sea[] = [],
    scratch: WakeSample = { height: 0, slope: [0, 0], velocity: [0, 0, 0] };
  let summed: Float64Array | undefined;
  bodies.forEach((body, index) => {
    // The sea's own members (water, density, cell, pressure) read through; only the surface's height changes. A wake
    // added after this body's is still water until it is in the world.
    const own = Object.create(sea, {
      elevation: {
        value: (x: number, z: number, t: number) => {
          let h = sea.elevation(x, z, t);
          for (let other = 0; other < wakes.length; other++)
            if (bodies[other]!.row !== body.row) h += wakes[other]!.kernelHeight(x, z, kernels[index]!);
          return h;
        },
      },
    }) as Sea;
    seas.push(own);
    const source = new WakeBodySource(`${id}${index}.source`, true);
    add(source, {
      bodies: [body],
      grid: { cells, cellSize, centre },
      depth,
      density,
      elevation: (x: number, z: number, t: number) => sea.elevation(x, z, t),
    });
    const solver = new WakeSolver(`${id}${index}`, undefined, source.submergedSource, undefined, undefined, {
      ...WAKE_HEIGHT_FIELD,
      name: `${id}${index}.height`,
    });
    add(solver, wake);
    kernels.push(solver.submergedKernel(1));
    sources.push(source);
    wakes.push(solver);
  });
  return {
    sources,
    wakes,
    // Every source before any wake: each measures its body against the surface of the step before.
    ids: [...sources.map((source) => source.id), ...sources.map((_, index) => `${id}${index}`)],
    get grid() {
      return wakes[0]!.grid;
    },
    sea(index) {
      const own = seas[index];
      if (!own)
        throw new MargoError(
          'state',
          `There is no body ${index} in these wakes; pass 0 to ${seas.length - 1}. See https://margoengine.com/errors#physics-wake`,
        );
      return own;
    },
    sample(x, z, out = { height: 0, slope: [0, 0], velocity: [0, 0, 0] }) {
      out.height = out.slope[0] = out.slope[1] = out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
      for (const each of wakes) {
        const s = each.sample(x, z, scratch);
        out.height += s.height;
        for (let k = 0; k < 2; k++) out.slope[k]! += s.slope[k]!;
        for (let k = 0; k < 3; k++) out.velocity[k]! += s.velocity[k]!;
      }
      return out;
    },
    heights() {
      const first = wakes[0]!.heights();
      summed ??= new Float64Array(first.length);
      summed.set(first);
      for (let i = 1; i < wakes.length; i++) {
        const h = wakes[i]!.heights();
        for (let k = 0; k < summed.length; k++) summed[k]! += h[k]!;
      }
      return summed;
    },
  };
}
