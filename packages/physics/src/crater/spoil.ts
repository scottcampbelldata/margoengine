// Where a crater's broken ejecta land (EARTH-06): the spoil. Of the fragments Gault, Shoemaker and Moore's sizes give
// from `smallest` up to the largest block (blocks.ts), the coherent missiles strike as one and dig a secondary
// (`ejectaBlocks`); the rest are clods that break where they land and lie as spoil, and what is finer than `smallest`
// joins the blanket. The spoil lands by the same point-source launch, spallation's and the reach's limits and the same
// ballistic landing as the blocks, sampled by its mass, and is published as a grid of mass per area with the expected
// number of fragments in each size bin, for a renderer to draw as clods.
// The ledger closes to rounding: ejected = coherent blocks (as `ejectaBlocks` draws them) + spoil + fines, and the spoil
// = what lies on the grid + what lands beyond it. The spoil's share is what the coherent missiles do not take, so it
// follows the fit of blocks.ts (COHERENT_SHARE and COHERENT_EXPONENT, fitted to Sedan).
import { ln, pow } from '@margoengine/math/pinned';
import { RandomStream } from '@margoengine/math/random';
import {
  blockLanding,
  COHERENT_EXPONENT,
  COHERENT_SHARE,
  type EjectaBlockOptions,
  ejectaBlocks,
  THROW_REACH,
} from './blocks.js';
import { craterError } from './errors.js';
import type { CraterGround, CraterSize } from './law.js';

/** Options of {@link ejectaSpoil}: those of `ejectaBlocks`, and the grid's and the sampling's. */
export interface EjectaSpoilOptions extends EjectaBlockOptions {
  /** The crater's centre, [x, z] m. Default [0, 0]. */
  readonly centre?: readonly [number, number];
  /** The ground's height at (x, z), m, that the spoil lands on. Default flat at 0. */
  readonly height?: (x: number, z: number) => number;
  /** The grid's cell, m, above 0. Default the crater's radius over 8. */
  readonly cell?: number;
  /** Size bins, log-spaced from `smallest` to the largest block, a whole number 1 to 32. Default 8. */
  readonly bins?: number;
  /** Mass samples that place the spoil, a whole number 1,000 to 1,000,000. Default 50,000. */
  readonly samples?: number;
}

/** A crater's spoil on a grid round it, and its ledger. */
export interface SpoilField {
  /** Cells along x and z, the cell's size, m, and the grid's minimum corner, [x, z] m. */
  readonly columns: number;
  readonly rows: number;
  readonly cell: number;
  readonly origin: readonly [number, number];
  /** Spoil per area in each cell, kg/m^2 (cell (c, r) at c + r * columns). */
  readonly mass: Float64Array;
  /** The size bins' edges, m, bins + 1 of them, log-spaced from the smallest fragment to the largest. */
  readonly sizes: readonly number[];
  /** The expected number of fragments landing in each cell in each bin, at (c + r * columns) * bins + bin. */
  readonly counts: Float64Array;
  /** Masses, kg: ejected = coherent + spoil + fines, and spoil = on the grid + offGrid. */
  readonly ledger: {
    readonly ejected: number;
    readonly coherent: number;
    readonly spoil: number;
    readonly fines: number;
    readonly offGrid: number;
  };
}

/**
 * The spoil a crater's broken ejecta leave: the fragments from `smallest` up that do not stay coherent, landed on
 * `height` and gathered on a grid of `cell` m round `centre` out to the reach. Deterministic in its seed.
 * @throws MargoError for an option out of range (as `ejectaBlocks`, and the cell, bins and samples).
 * @example
 * const fauld = craterSize(1.67e13, 35, CRATER_GROUNDS.wetSoftRock);
 * const spoil = ejectaSpoil(fauld, CRATER_GROUNDS.wetSoftRock, { smallest: 0.25 });
 * console.log(spoil.ledger.spoil / spoil.ledger.ejected); // the share lying as broken clods
 */
export function ejectaSpoil(crater: CraterSize, ground: CraterGround, options: EjectaSpoilOptions = {}): SpoilField {
  const blocks = ejectaBlocks(crater, ground, options),
    gravity = options.gravity ?? 9.80665,
    density = options.density ?? ground.density,
    alpha = options.massExponent ?? 0.4,
    smallest = options.smallest ?? 1,
    coherent = options.coherent ?? COHERENT_SHARE,
    beta = options.coherentExponent ?? COHERENT_EXPONENT,
    reach = options.reach ?? THROW_REACH,
    seed = options.seed ?? 1,
    centre = options.centre ?? [0, 0],
    height = options.height ?? (() => 0),
    R = crater.radius,
    cell = options.cell ?? R / 8,
    bins = options.bins ?? 8,
    samples = options.samples ?? 50000,
    largest = options.largest ?? 0.25 * pow(2 * R, 0.7);
  for (const [name, ok, value] of [
    ['cell', cell > 0 && Number.isFinite(cell), cell],
    ['bins', Number.isInteger(bins) && bins >= 1 && bins <= 32, bins],
    ['samples', Number.isInteger(samples) && samples >= 1000 && samples <= 1000000, samples],
    ['centre', Array.isArray(centre) && centre.length === 2 && centre.every(Number.isFinite), String(centre)],
  ] as const)
    if (!ok)
      throw craterError(
        `ejectaSpoil ${name} is out of range (got ${value}): cell above 0 m, bins a whole number 1 to 32, samples a whole number 1,000 to 1,000,000, centre two finite numbers.`,
      );
  // The grid: the reach's square round the centre (a block can land no farther on the flat).
  const half = reach * R + cell,
    columns = Math.max(1, Math.ceil((2 * half) / cell)),
    rows = columns,
    origin: [number, number] = [centre[0] - (columns * cell) / 2, centre[1] - (rows * cell) / 2],
    mass = new Float64Array(columns * rows),
    counts = new Float64Array(columns * rows * bins),
    sizes = Array.from({ length: bins + 1 }, (_, k) => smallest * pow(largest / smallest, k / bins)),
    ejected = (ground.ejected ?? 0.6) * crater.volume * ground.density,
    fines = R > 0 && largest > smallest ? ejected * pow(smallest / largest, alpha) : ejected,
    coherentMass = blocks.reduce((sum, b) => sum + b.mass, 0),
    spoil = Math.max(0, ejected - fines - coherentMass);
  let offGrid = 0;
  if (spoil > 0) {
    // Sizes by the mass above smallest, M(< l) ~ l^alpha; each sample weighs what is not coherent at its size.
    const random = new RandomStream(seed, 0x5350_4f31),
      rim = (ground.launch ?? 0.78) * Math.sqrt(gravity * R),
      a = pow(smallest, alpha),
      b = pow(largest, alpha),
      drawn: { at: readonly [number, number]; size: number; weight: number }[] = [];
    let total = 0;
    for (let i = 0; i < samples; i++) {
      const size = pow(a + random.uniform(0, i, 0) * (b - a), 1 / alpha),
        weight = 1 - Math.min(1, coherent * pow(size / largest, beta)),
        share = 1 - random.uniform(0, i, 1),
        from = R * pow(share, 1 / 3),
        speed = Math.min(
          rim * pow(share, -1 / (3 * ground.mu)),
          (rim * largest) / size,
          Math.sqrt(gravity * Math.max(0, reach * R - from)),
        ),
        land = blockLanding(
          { diameter: size, mass: 0, speed, azimuth: 2 * Math.PI * random.uniform(0, i, 2), from },
          centre,
          height,
          gravity,
        );
      drawn.push({ at: land.at, size, weight });
      total += weight;
    }
    const area = cell * cell,
      logSpan = ln(largest / smallest);
    for (const d of drawn) {
      const kg = (spoil * d.weight) / total,
        c = Math.floor((d.at[0] - origin[0]) / cell),
        r = Math.floor((d.at[1] - origin[1]) / cell);
      if (!(c >= 0 && c < columns && r >= 0 && r < rows)) {
        offGrid += kg;
        continue;
      }
      const i = c + r * columns,
        bin = Math.min(bins - 1, Math.max(0, Math.floor((bins * ln(d.size / smallest)) / logSpan)));
      mass[i]! += kg / area;
      counts[i * bins + bin]! += kg / ((density * Math.PI * d.size * d.size * d.size) / 6);
    }
  }
  return {
    columns,
    rows,
    cell,
    origin,
    mass,
    sizes,
    counts,
    ledger: { ejected, coherent: coherentMass, spoil, fines, offGrid },
  };
}
