// The blast over the ground (FIRE-04): on a grid of cells over a bed, each cell's peak side-on overpressure, peak dynamic
// (drag) pressure, the dynamic pressure's positive-phase impulse, the first arrival and the strongest wave's positive
// phase, from every charge that went off. What the ground and what stands on it (crops, hedges, trees) took from the blast,
// for the plants a blast strips or fells. It reads the charges as the `explosions` field publishes them (their air and
// ground energy) and takes the same blast laws the BlastSolver loads bodies with (blast.ts):
// - the side-on wave at the cell's centre on the bed, Kingery and Bulmash's surface-burst curves for a charge on or in the
//   ground (its free-air equivalent, twice its air energy) and their free-air curves for one in the air (`blastAt`);
// - the peak dynamic pressure behind the shock by Rankine-Hugoniot, q = 5 p^2 / (2 (p + 7 p0)) (`dynamicPressure`), and its
//   impulse over the positive phase with q(t) = q0 (p(t) / p0)^2 under the Friedlander p(t), as `dragImpulseSoFar` takes it
//   for the bodies the BlastSolver drags (the dynamic pressure falls faster than the overpressure behind the shock);
// - open field: no shielding by buildings or terrain, no reflection off them, the bed's height only setting the distance.
// Several charges: the peaks take the largest, the impulses add, the arrival is the first wave's and the duration and
// the way the wind blows the strongest wave's (by peak dynamic pressure): the drag behind a shock blows away from its
// charge, along the ground from the charge's place to the cell's, which way a tree it fells falls.
import type { Vec3 } from '@margoengine/math';
import type { FieldDescriptor } from '../world/solver.js';
import { type Atmosphere, blastAt, dragImpulseSoFar } from './blast.js';
import { freeAirEquivalent } from './charge.js';
import { invalidExplosive } from './errors.js';

/**
 * Words of a cell of the `'<id>:ground-load'` field (layout 1, f64, row-major cells, x fastest then z): peak side-on
 * overpressure Pa, peak dynamic pressure Pa, the dynamic pressure's positive-phase impulse Pa s, the first arrival s (-1
 * before any wave), the strongest wave's positive-phase duration s, and the way its wind blows across the ground as a
 * unit [x, z] (away from its charge; [0, 0] before any wave or right over the charge).
 */
export const GROUND_LOAD_WORDS = 7;

/** The descriptor of the blast's `'<id>:ground-load'` field: the blast over the ground, cell by cell ({@link groundLoad}). */
export function groundLoadField(id: string): FieldDescriptor {
  return {
    name: `${id}:ground-load`,
    kind: 'uniformGrid',
    quantity:
      'peak overpressure, peak dynamic pressure, dynamic-pressure impulse, arrival, positive-phase duration and the wind direction x, z',
    unit: 'Pa, Pa, Pa s, s, s, 1, 1',
    centring: 'cell',
  };
}

/** The cells the ground load is gathered on: `columns` by `rows` square cells of `cell` m, the first's corner at `origin`. */
export interface GroundLoadGrid {
  /** World [x, z] of the grid's minimum corner, m. */
  readonly origin: readonly [number, number];
  /** A cell's side, m, above 0. */
  readonly cell: number;
  readonly columns: number;
  readonly rows: number;
}

/** A charge as the `explosions` field publishes it: where and when it went off, and its energy in the air and the ground. */
export interface GroundLoadCharge {
  /** World position, m. */
  readonly position: Vec3 | readonly [number, number, number];
  /** When it went off, s. Default 0. */
  readonly time?: number;
  /** Its energy that blasts the air and that goes into the ground, J (the explosions field's `air` and `ground`). */
  readonly air: number;
  readonly ground: number;
}

/**
 * The blast over the ground: for each cell of `grid`, at its centre on the bed (`height(x, z)`, default flat at 0), the
 * peak side-on overpressure, peak dynamic pressure, dynamic-pressure impulse, first arrival, the strongest wave's
 * duration and the way its wind blows of every charge (GROUND_LOAD_WORDS words a cell, row-major, x fastest), open field. Written into `out` when given
 * (its length the grid's cells times GROUND_LOAD_WORDS). A charge with no air energy blasts nothing.
 * @throws MargoError (`unsupported`) for a grid or charge it cannot use.
 * @example
 * const load = groundLoad([{ position: [0, -35, 0], air: 1.3e12, ground: 8.8e12 }], { origin: [-500, -500], cell: 10, columns: 100, rows: 100 });
 * load[(50 + 50 * 100) * GROUND_LOAD_WORDS + 1]; // the peak dynamic pressure over the charge, Pa
 */
export function groundLoad(
  charges: readonly GroundLoadCharge[],
  grid: GroundLoadGrid,
  height: (x: number, z: number) => number = () => 0,
  air: Atmosphere = {},
  out?: Float64Array,
): Float64Array {
  const { origin, cell, columns, rows } = grid ?? ({} as GroundLoadGrid);
  if (
    !(Array.isArray(origin) && origin.length === 2 && origin.every(Number.isFinite)) ||
    !(cell > 0 && Number.isFinite(cell)) ||
    !(Number.isInteger(columns) && columns >= 1 && Number.isInteger(rows) && rows >= 1)
  )
    throw invalidExplosive(
      'A ground load needs a grid: a finite [x, z] origin, a cell above 0 m and whole columns and rows of 1 or more.',
    );
  const cells = columns * rows,
    load = out ?? new Float64Array(cells * GROUND_LOAD_WORDS);
  if (load.length !== cells * GROUND_LOAD_WORDS)
    throw invalidExplosive(`A ground load's out holds ${cells * GROUND_LOAD_WORDS} numbers for this grid (got ${load.length}).`);
  for (const c of charges)
    if (
      !c ||
      !(c.position?.length === 3 && Array.from(c.position).every(Number.isFinite)) ||
      !(c.air >= 0 && Number.isFinite(c.air)) ||
      !(c.ground >= 0 && Number.isFinite(c.ground)) ||
      !(c.time === undefined || Number.isFinite(c.time))
    )
      throw invalidExplosive(
        'A ground load charge needs a finite position, its air and ground energy (J, 0 or more) and a finite time.',
      );
  for (let i = 0; i < cells; i++) {
    const o = i * GROUND_LOAD_WORDS;
    load[o] = load[o + 1] = load[o + 2] = load[o + 4] = load[o + 5] = load[o + 6] = 0;
    load[o + 3] = -1;
  }
  for (const c of charges) {
    const energy = freeAirEquivalent(c),
      surface = c.ground > 0,
      time = c.time ?? 0;
    if (!(energy > 0)) continue;
    for (let i = 0; i < cells; i++) {
      const col = i % columns,
        row = (i - col) / columns,
        x = origin[0] + (col + 0.5) * cell,
        z = origin[1] + (row + 0.5) * cell,
        y = height(x, z);
      if (!Number.isFinite(y))
        throw invalidExplosive(`A ground load needs a finite bed height (not at ${x}, ${z}); pass one.`);
      const distance = Math.max(
          1e-3,
          Math.hypot(x - c.position[0], y - c.position[1], z - c.position[2]),
        ),
        wave = blastAt(energy, distance, air, surface),
        o = i * GROUND_LOAD_WORDS;
      load[o] = Math.max(load[o]!, wave.overpressure);
      if (wave.dynamic > load[o + 1]!) {
        load[o + 1] = wave.dynamic;
        load[o + 4] = wave.duration;
        // Its wind blows away from the charge, along the ground.
        const across = Math.hypot(x - c.position[0], z - c.position[2]);
        load[o + 5] = across > 1e-9 ? (x - c.position[0]) / across : 0;
        load[o + 6] = across > 1e-9 ? (z - c.position[2]) / across : 0;
      }
      load[o + 2] = load[o + 2]! + dragImpulseSoFar(wave, wave.duration);
      load[o + 3] = load[o + 3]! < 0 ? time + wave.arrival : Math.min(load[o + 3]!, time + wave.arrival);
    }
  }
  return load;
}
