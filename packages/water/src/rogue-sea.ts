/// <reference lib="esnext.disposable" preserve="true" />
// Clean room: Water's `sea` draws linear waves (amplitude, wavenumber and phase rows), but a nonlinear sea (the second
// order sum and difference waves of Dalzell 1999, and the constrained NewWave rogues of Tromans, Anaturk and Hagemeijer
// 1991 and Taylor, Jonathan and Harland 1997 that `@margoengine/physics/rogue` `NonlinearSea` places) is not a sum of
// such rows: its crests are higher and sharper than its troughs are deep. So the adapter samples the sea's own surface,
// eta(x, z, t), at every cell centre of Water's terrain grid each frame and hands those heights to Water's coastal
// renderer through `ShallowWaterSurface`, as a still-water depth plus a free surface with no transport (the grid is a
// resample of a surface whose motion the sea owns, not a shallow-water state). A drawn texel is the sea's height at its
// centre to float32 precision; between centres the mesh interpolates. Why it matters for the film: the Anderson reported
// seas of 25 to 35 ft and a pair of large waves passing it shortly before the loss (USCG Marine Board report, 1977;
// NTSB MAR-78/03), the kind of crest a second-order sea with a placed rogue draws (Fedele et al., "Real world ocean
// rogue waves explained without the modulational instability", Sci. Rep. 6, 27715, 2016,
// https://doi.org/10.1038/srep27715; S. Haver, "A possible freak wave event measured at the Draupner jacket", Rogue
// Waves 2004, Ifremer).
import type { EngineKernel } from '@margoengine/core';
import { fault, rangeError } from '../../shared/errors.js';
import type { Water } from './index.js';
import {
  ShallowWaterSurface,
  type ShallowWaterSurfaceSample,
  type ShallowWaterSurfaceSource,
} from './shallow-surface.js';

/** What the adapter reads of a sea: its surface height (m) at world (x, z) at time t (s). `NonlinearSea` is one. */
export interface RogueSurface {
  elevation(x: number, z: number, t: number): number;
  /** Still-water depth, m (Infinity for deep water). Used when `depth` is not given. */
  readonly depth?: number;
}

/** Where and when the adapter samples the sea. */
export interface RogueSourceOptions {
  /** Cells along x and z: the dimensions of Water's terrain heightmap. */
  cells: readonly [number, number];
  /** World XZ of the grid's first corner (Water's `terrain.origin`). */
  origin: readonly [number, number];
  /** World XZ extent (Water's `terrain.size`). */
  size: readonly [number, number];
  /** Still-water depth drawn under the surface, m. Default the sea's finite `depth`, else 50. */
  depth?: number;
  /** The sea's time at the frame being drawn, s. Default 0; `RogueSea` passes Water's wave clock. */
  time?: () => number;
  /** Added to a cell's world XZ before sampling: where the grid sits in the sea's own frame. Default [0, 0]. */
  offset?: readonly [number, number];
}

const finite = (v: unknown, n: number) =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/**
 * The grid source `ShallowWaterSurface` reads: at each cell centre (x, z) the sea's height at (x + offset, z + offset,
 * time()), over a flat bed `depth` below still water, with no current.
 * @throws RangeError for bad cells, extent, depth or offset; MargoError `'state'` for a sea without `elevation`.
 */
export function rogueSource(sea: RogueSurface, options: RogueSourceOptions): ShallowWaterSurfaceSource {
  if (typeof sea?.elevation !== 'function')
    throw fault(
      'state',
      'Rogue sea needs elevation(x, z, t); pass a NonlinearSea from @margoengine/physics/rogue',
      'ocean',
    );
  const { cells, origin, size, offset = [0, 0], time = () => 0 } = options ?? ({} as RogueSourceOptions);
  const depth = options?.depth ?? (Number.isFinite(sea.depth) ? sea.depth! : 50);
  if (
    !finite(cells, 2) ||
    !cells.every((c) => Number.isInteger(c) && c >= 2) ||
    !finite(origin, 2) ||
    !finite(size, 2) ||
    !size.every((s) => s > 0) ||
    !finite(offset, 2) ||
    !(Number.isFinite(depth) && depth > 0) ||
    typeof time !== 'function'
  )
    throw rangeError(
      'Invalid rogue sea grid; pass whole cells of 2 or more, a finite origin, an extent above 0, a depth above 0 and a time function',
      'ocean',
    );
  return {
    shape: {
      columns: cells[0],
      rows: cells[1],
      width: size[0],
      depth: size[1],
      centre: [origin[0] + size[0] / 2, origin[1] + size[1] / 2],
    },
    sample(x: number, z: number, out: ShallowWaterSurfaceSample): ShallowWaterSurfaceSample {
      const surface = sea.elevation(x + offset[0], z + offset[1], time());
      if (!Number.isFinite(surface))
        throw fault('state', 'Rogue sea returned a non-finite height; check the sea and its time', 'ocean');
      out.surface = surface;
      // A surface below the bed would be a dry cell; the sea is deep, so this only guards a too-shallow `depth`.
      out.depth = Math.max(0, depth + surface);
      out.velocity[0] = out.velocity[1] = 0;
      return out;
    },
  };
}

/** `RogueSea` options: Water with a terrain grid, and the sea to draw on it. */
export interface RogueSeaOptions extends Omit<RogueSourceOptions, 'origin' | 'size' | 'time'> {
  /** Flowing Water with `terrain` (its origin and size are the grid's). */
  surface: Water;
  /** The sea: a `NonlinearSea`, or anything with `elevation`. */
  sea: RogueSurface;
  /** The sea's time for a frame, s. Default Water's wave clock (`water.time`). */
  time?: () => number;
}

/**
 * Draws a nonlinear sea (`NonlinearSea`, rogue waves included) on Water's terrain grid: each frame the surface is the
 * sea's own height at every cell centre at Water's time, so a drawn crest is the sea's crest.
 */
export class RogueSea {
  /** The grid source the mirror reads. */
  readonly source: ShallowWaterSurfaceSource;
  /** The `ShallowWaterSurface` that hands the grid to Water. */
  readonly mirror: ShallowWaterSurface;
  private constructor(engine: EngineKernel, options: RogueSeaOptions) {
    const water = options?.surface,
      terrain = water?.options?.terrain;
    if (!terrain)
      throw fault('state', 'RogueSea needs Water with terrain; attach Water with a terrain grid first', 'ocean');
    this.source = rogueSource(options.sea, {
      ...options,
      origin: terrain.origin,
      size: terrain.size,
      time: options.time ?? (() => water.time),
    });
    this.mirror = ShallowWaterSurface.attach(engine, { surface: water, source: this.source });
  }
  /** Draw `sea` on `surface` from the next frame. */
  static attach(engine: EngineKernel, options: RogueSeaOptions): RogueSea {
    return new RogueSea(engine, options);
  }
  /** Stop drawing the sea (Water keeps its own). Safe to repeat. */
  dispose(): void {
    this.mirror.dispose();
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
