import { RealFft2 } from '@margoengine/math/fft';
import {
  ProjectedWakeSource,
  SUBMERGED_WAKE_WORDS,
  type WakeSourceGrid,
  wakePatch,
} from '../sea/submerged-wake.js';
import { hullError } from './errors.js';

/** The receiving WakeSolver's grid, as in its `WakeParams`. */
export interface HullWakeReaction {
  /** Cells along x and z: x even, each a product of 2, 3 and 5. */
  readonly cells: readonly [number, number];
  /** Cell width, m. */
  readonly cellSize: number;
  /** The grid's centre, m from the world's cell. Default [0, 0]. */
  readonly centre?: readonly [number, number];
  /** Still-water depth, m. Default Infinity. Only the submerged bands use it. */
  readonly depth?: number;
}

const SURFACE_WORDS = 5;

function fftLength(n: number): boolean {
  if (!Number.isInteger(n) || n < 4 || n > 4096) return false;
  for (const factor of [2, 3, 5]) while (n % factor === 0) n /= factor;
  return n === 1;
}

/**
 * The wake's push back on a hull, made the reverse of how the hull's source rows put volume into the wake.
 *
 * A WakeSolver adds the rows' height J to its height h, then advances the modes exactly, so the rows give the wake
 * rho g dx^2 <h + J/2, J> joules. J is linear in each velocity q the rows were made from, J = sum q_j B_j, so the
 * impulse -rho g dx^2 <h + J/2, B_j> on velocity j takes from the hull, at the velocities the rows used, exactly what
 * the wake gains (the reciprocity of Haskind's relation, on the grid). B_j is made by the same `wakePatch` and
 * `ProjectedWakeSource` calls the wake makes.
 */
export class WakeReactionGrid {
  readonly grid: WakeSourceGrid;
  readonly cells: number;
  private readonly fft: RealFft2;
  private readonly projected?: ProjectedWakeSource;
  private readonly head: Float64Array;
  private readonly profile: Float64Array;
  private readonly submerged: Float64Array;
  private readonly spectrum: Float64Array;
  // The wake stamps pressure and volume together and ignores a row that misses the grid; zero pressure does the same.
  private readonly noPressure: Float64Array;

  constructor(options: HullWakeReaction, submergedDepths: readonly number[] | undefined) {
    const { cells, cellSize, centre = [0, 0], depth = Infinity } = options ?? {};
    if (
      cells?.length !== 2 ||
      !fftLength(cells[0]) ||
      !fftLength(cells[1]) ||
      cells[0] % 2 !== 0 ||
      !(cellSize > 0 && Number.isFinite(cellSize)) ||
      centre?.length !== 2 ||
      !centre.every(Number.isFinite) ||
      !(depth > 0)
    )
      throw hullError(
        'state',
        "Invalid hull wake reaction grid. You must pass the receiving WakeSolver's cells, cellSize, centre and depth.",
      );
    const [nx, nz] = cells;
    this.grid = { nx, nz, dx: cellSize, x0: centre[0] - (nx * cellSize) / 2, z0: centre[1] - (nz * cellSize) / 2 };
    this.cells = nx * nz;
    this.fft = new RealFft2(nx, nz);
    if (submergedDepths) this.projected = new ProjectedWakeSource(this.grid, submergedDepths, depth);
    this.head = new Float64Array(this.cells);
    this.profile = new Float64Array(this.cells);
    this.submerged = new Float64Array(this.cells);
    this.noPressure = new Float64Array(this.cells);
    this.spectrum = new Float64Array(2 * (nx / 2 + 1) * nz);
  }

  /** The height the rows add, as the wake adds it, into `out`. */
  private stamp(rows: Float64Array, submergedRows: Float64Array | undefined, out: Float64Array): void {
    out.fill(0);
    for (let at = 0; at < rows.length; at += SURFACE_WORDS)
      if (rows[at + 4] !== 0)
        wakePatch(this.grid, rows[at]!, rows[at + 1]!, rows[at + 2]!, rows[at + 4]!, out, 0, this.noPressure);
    if (!submergedRows || !this.projected) return;
    let any = false;
    for (let at = 4; at < submergedRows.length && !any; at += SUBMERGED_WAKE_WORDS) any = submergedRows[at] !== 0;
    if (!any) return;
    this.spectrum.fill(0);
    this.projected.add(submergedRows, this.fft, this.spectrum);
    this.fft.inverse(this.spectrum, this.submerged);
    for (let i = 0; i < out.length; i++) out[i]! += this.submerged[i]!;
  }

  /** Takes the wake's accepted height and every row of this step: the head h + J/2 the impulses are read from. */
  begin(height: Float64Array, rows: Float64Array, submergedRows: Float64Array | undefined): void {
    this.stamp(rows, submergedRows, this.head);
    for (let i = 0; i < this.head.length; i++) this.head[i] = height[i]! + 0.5 * this.head[i]!;
  }

  /**
   * The impulse, N s (or N m s), on the velocity whose unit value makes `rows`: minus the joules per unit of that
   * velocity the rows give the wake. `scale` is rho g, N/m^3.
   */
  impulse(rows: Float64Array, submergedRows: Float64Array | undefined, scale: number): number {
    this.stamp(rows, submergedRows, this.profile);
    let sum = 0;
    for (let i = 0; i < this.profile.length; i++) sum += this.head[i]! * this.profile[i]!;
    return -scale * this.grid.dx * this.grid.dx * sum;
  }
}
