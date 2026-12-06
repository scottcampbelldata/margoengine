// Where a crater's broken ejecta land (EARTH-06): the spoil. Of the fragments Gault, Shoemaker and Moore's sizes give
// from `smallest` up to the largest block (blocks.ts), the coherent missiles strike as one and dig a secondary
// (`ejectaBlocks`); the rest are clods that break where they land and lie as spoil, and what is finer than `smallest`
// joins the blanket. The spoil lands by the same point-source launch, spallation's and the reach's limits and the same
// ballistic landing as the blocks, sampled by its mass, and is published as a grid of mass per area with the expected
// number of fragments in each size bin, for a renderer to draw as clods.
// Nothing is thrown from the vent (ventShare): the mound over the charge falls back into the crater (craterSize's
// fallback share), spread over its floor as its own mass. The ledger closes to rounding: ejected = coherent blocks (as
// `ejectaBlocks` draws them) + spoil + fines, and spoil + fallback = what lies on the grid + what lands beyond it. The spoil's share is what the coherent missiles do not take, so it
// follows the fit of blocks.ts (COHERENT_SHARE and COHERENT_EXPONENT, fitted to Sedan).
import { cos, ln, pow, sin } from '@margoengine/math/pinned';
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
import { type CraterGround, type CraterSize, craterBudget, EJECTA_LAUNCH, ejectaSpeed, ventShare } from './law.js';

/** Options of {@link largestRemnant}. */
export interface RemnantOptions {
  /**
   * Q0 of the strength term, J/kg: the specific energy that disperses a body 1 cm in radius. Default 3,500 (Benz and
   * Asphaug's basalt at 3 km/s, 3.5e7 erg/g).
   */
  readonly strength?: number;
  /** a, how the dispersing energy falls with size, (R / 1 cm)^a, below 0. Default -0.38 (the same fit). */
  readonly exponent?: number;
  /** s, how fast the largest remnant shrinks past the threshold, above 0. Default 0.5 (the same impacts). */
  readonly slope?: number;
}

/**
 * The largest piece left of a fragment `size` m across that strikes the ground at `speed` m/s, as a share of its mass,
 * 0 to 1: 1 lands whole, 0 lands as a heap of debris. Its kinetic energy per mass Q = v^2 / 2 against the energy that
 * disperses a body of its radius, Q*_D = Q0 (R / 1 cm)^a (the strength term of W. Benz and E. Asphaug, "Catastrophic
 * Disruptions Revisited", Icarus 142, 5-20, 1999, eq. 6, Table 3), the largest remnant 0.5 - s (Q / Q*_D - 1) (their
 * eq. 8), clamped. Their fits are for bodies struck by smaller projectiles at 0.5 to 5 km/s; a clod striking the
 * ground at tens of metres a second is a model choice, and basalt is stronger than wet mudstone, so it errs toward
 * fragments landing whole.
 * @throws MargoError `'unsupported'` for a size not above 0, a speed below 0 or an option out of range.
 */
export function largestRemnant(size: number, speed: number, options: RemnantOptions = {}): number {
  const q0 = options.strength ?? 3500,
    a = options.exponent ?? -0.38,
    s = options.slope ?? 0.5;
  if (!(size > 0 && Number.isFinite(size)) || !(speed >= 0 && Number.isFinite(speed)))
    throw craterError('largestRemnant needs a size above 0 m and a speed of 0 or more m/s.');
  if (!(q0 > 0 && Number.isFinite(q0)) || !(a < 0 && a > -2) || !(s > 0 && s < 10))
    throw craterError(
      'largestRemnant needs a strength above 0 J/kg, an exponent between -2 and 0 and a slope above 0.',
    );
  const dispersing = q0 * pow(50 * size, a),
    remnant = 0.5 - s * ((0.5 * speed * speed) / dispersing - 1);
  return Math.min(1, Math.max(0, remnant));
}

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
  /**
   * Where the spoil landing in each cell left the ground, its mass-weighted mean [x, z] m at 2 (c + r * columns), for a
   * renderer to colour it as the ground it came from (NaN where nothing landed).
   */
  readonly launch: Float64Array;
  /**
   * The loose spoil's bulk density, kg/m^3: the ground's in place over its bulking (`ejectaSpoil` sets it), so a cell's
   * spoil stands mass / bulk m deep. `settleSpoil` keeps heaps of it no steeper than their repose. A field without it is
   * taken as a thin cover.
   */
  readonly bulk?: number;
  /**
   * Masses, kg: ejected (thrown past the rim) = coherent + spoil + fines; the fallback, the mound's ground that falls back
   * into the crater (`craterSize`'s fallback share, in place), lies inside it; spoil + fallback = on the grid + offGrid.
   */
  readonly ledger: {
    readonly ejected: number;
    readonly coherent: number;
    readonly spoil: number;
    readonly fines: number;
    readonly offGrid: number;
    readonly fallback: number;
    /** What `settleSpoil` moved down slopes steeper than its repose, kg (0 before it). */
    readonly settled?: number;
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
    launch = new Float64Array(2 * columns * rows),
    sizes = Array.from({ length: bins + 1 }, (_, k) => smallest * pow(largest / smallest, k / bins)),
    budget = craterBudget(crater, ground),
    ejected = (ground.ejected ?? 0.6) * budget.base * ground.density,
    fellBack = budget.fallback * ground.density,
    fines = R > 0 && largest > smallest ? ejected * pow(smallest / largest, alpha) : ejected,
    coherentMass = blocks.reduce((sum, b) => sum + b.mass, 0),
    spoil = Math.max(0, ejected - fines - coherentMass);
  let offGrid = 0;
  if (spoil + fellBack > 0) {
    // Sizes by the mass above smallest, M(< l) ~ l^alpha; each sample weighs what is not coherent at its size.
    const random = new RandomStream(seed, 0x5350_4f31),
      rim = (ground.launch ?? EJECTA_LAUNCH) * Math.sqrt(gravity * R),
      vent = ventShare(ground, reach),
      // The share of the samples that are fallback, by mass.
      back = fellBack / (spoil + fellBack),
      a = pow(smallest, alpha),
      b = pow(largest, alpha),
      drawn: {
        at: readonly [number, number];
        size: number;
        weight: number;
        from: readonly [number, number];
        back: boolean;
      }[] = [];
    let thrown = 0,
      fallen = 0;
    for (let i = 0; i < samples; i++) {
      const size = pow(a + random.uniform(0, i, 0) * (b - a), 1 / alpha),
        draw = 1 - random.uniform(0, i, 1),
        azimuth = 2 * Math.PI * random.uniform(0, i, 2),
        // The mound (the first `back` of the draws, by mass): the ground over the charge inside the vent goes up and falls
        // back into the crater, every size, spread evenly over its floor. The rest is thrown from outside the vent
        // (ventShare) by the launch law, less what the coherent missiles take.
        fell = draw < back,
        from = fell
          ? R * pow((vent * draw) / back, 1 / 3)
          : R * pow(vent + ((draw - back) / (1 - back)) * (1 - vent), 1 / 3),
        source = [centre[0] + from * cos(azimuth), centre[1] + from * sin(azimuth)] as const,
        weight = fell ? 1 : 1 - Math.min(1, coherent * pow(size / largest, beta));
      if (fell) {
        const r = R * Math.sqrt(random.uniform(0, i, 3)),
          turn = 2 * Math.PI * random.uniform(0, i, 4);
        drawn.push({
          at: [centre[0] + r * cos(turn), centre[1] + r * sin(turn)],
          size,
          weight,
          from: source,
          back: fell,
        });
        fallen += weight;
      } else {
        const speed = Math.min(ejectaSpeed(from, R, ground, gravity), (rim * largest) / size),
          land = blockLanding({ diameter: size, mass: 0, speed, azimuth, from }, centre, height, gravity);
        drawn.push({ at: land.at, size, weight, from: source, back: fell });
        thrown += weight;
      }
    }
    const area = cell * cell,
      logSpan = ln(largest / smallest);
    for (const d of drawn) {
      const kg = d.back ? (fellBack * d.weight) / fallen : (spoil * d.weight) / thrown;
      const c = Math.floor((d.at[0] - origin[0]) / cell),
        r = Math.floor((d.at[1] - origin[1]) / cell);
      if (!(c >= 0 && c < columns && r >= 0 && r < rows)) {
        offGrid += kg;
        continue;
      }
      const i = c + r * columns,
        bin = Math.min(bins - 1, Math.max(0, Math.floor((bins * ln(d.size / smallest)) / logSpan)));
      mass[i]! += kg / area;
      launch[2 * i] = launch[2 * i]! + kg * d.from[0];
      launch[2 * i + 1] = launch[2 * i + 1]! + kg * d.from[1];
      counts[i * bins + bin]! += kg / ((density * Math.PI * d.size * d.size * d.size) / 6);
    }
  }
  for (let i = 0; i < columns * rows; i++) {
    const kg = mass[i]! * cell * cell;
    launch[2 * i] = kg > 0 ? launch[2 * i]! / kg : Number.NaN;
    launch[2 * i + 1] = kg > 0 ? launch[2 * i + 1]! / kg : Number.NaN;
  }
  return {
    columns,
    rows,
    cell,
    origin,
    mass,
    sizes,
    counts,
    launch,
    bulk: ground.density / (ground.bulking ?? 1),
    ledger: { ejected, coherent: coherentMass, spoil, fines, offGrid, fallback: fellBack },
  };
}

/**
 * The spoil settled on the ground it landed on: clods and fragments on ground steeper than their angle of repose do not
 * stay there but roll and slide down until the slope falls below it, onto the benches and the floor (the angle of
 * repose is the steepest a heap of the loose material stands at; wet clay's, 25.5 degrees, is LOW_SPEED_GROUNDS.wetClay's,
 * Pre-Gondola I Bravo's final wall). Each cell of `field` whose ground, `height` at its centre by
 * central differences over half a cell, is steeper than `repose` (radians) sends its mass, its fragment counts and its
 * launch points along the steepest way down, cell to cell (D8), to the first cell no steeper than repose, or to a cell
 * with no lower neighbour, or off the grid (`offGrid`). The spoil has its own depth, its mass over the loose bulk density
 * `bulk` (default the field's own, `ejectaSpoil`'s ground density over its bulking): where it gathers, it heaps no steeper
 * than repose either. Each cell whose spoil surface (ground plus spoil) stands above a neighbour's by more than repose
 * over the distance between their centres sheds spoil to it, half the largest such excess at most, shared by excess,
 * until no heap is steeper than repose (to 1 mm). That is the talus a wall's foot gathers, an apron rather than a column
 * in one cell. A field with no bulk density is taken as a thin cover and only slides. Mass is moved, never made or lost:
 * the ledger's `settled` holds what slid and spread, and spoil + fallback = on the grid + offGrid still. Returns a new
 * field; `field` is left as it was.
 * @throws MargoError for a repose outside (0, pi/2), a bulk density that is not above 0, or a height that is not
 * finite on the grid.
 * @example
 * const settled = settleSpoil(spoil, (x, z) => ground(x, z), LOW_SPEED_GROUNDS.wetClay.repose);
 */
export function settleSpoil(
  field: SpoilField,
  height: (x: number, z: number) => number,
  repose: number,
  bulk: number | undefined = field.bulk,
): SpoilField {
  if (!(repose > 0 && repose < Math.PI / 2))
    throw craterError(`settleSpoil repose is an angle in (0, pi/2) radians (got ${repose}); pass the ground's.`);
  if (bulk !== undefined && !(bulk > 0 && Number.isFinite(bulk)))
    throw craterError(
      `settleSpoil bulk is the loose spoil's density, kg/m^3 above 0 (got ${bulk}); pass the ground's.`,
    );
  const { columns, rows, cell, origin } = field,
    cells = columns * rows,
    bins = field.sizes.length - 1,
    limit = Math.tan(repose),
    h = 0.5 * cell,
    centreX = (c: number) => origin[0] + (c + 0.5) * cell,
    centreZ = (r: number) => origin[1] + (r + 0.5) * cell,
    ground = new Float64Array(cells),
    steep = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) {
    const c = i % columns,
      r = (i - c) / columns,
      x = centreX(c),
      z = centreZ(r),
      here = height(x, z),
      gx = (height(x + h, z) - height(x - h, z)) / (2 * h),
      gz = (height(x, z + h) - height(x, z - h)) / (2 * h);
    if (![here, gx, gz].every(Number.isFinite))
      throw craterError(`settleSpoil needs a finite ground height on the grid (not at ${x}, ${z}); pass one.`);
    ground[i] = here;
    steep[i] = Math.hypot(gx, gz) > limit ? 1 : 0;
  }
  // Each steep cell's way down: its steepest lower neighbour, -1 off the grid (a neighbour past the edge), -2 none lower.
  const next = new Int32Array(cells).fill(-2);
  for (let i = 0; i < cells; i++) {
    if (!steep[i]) continue;
    const c = i % columns,
      r = (i - c) / columns;
    let steepest = 0,
      to = -2;
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        if (!dc && !dr) continue;
        const cc = c + dc,
          rr = r + dr,
          inside = cc >= 0 && cc < columns && rr >= 0 && rr < rows,
          level = inside ? ground[cc + rr * columns]! : height(centreX(cc), centreZ(rr)),
          // The drop over the distance to the neighbour's centre: the steepest way down, not merely the lowest cell.
          drop = (ground[i]! - level) / (cell * Math.hypot(dc, dr));
        if (drop > steepest) {
          steepest = drop;
          to = inside ? cc + rr * columns : -1;
        }
      }
    next[i] = to;
  }
  const mass = Float64Array.from(field.mass),
    counts = Float64Array.from(field.counts),
    launch = new Float64Array(2 * cells),
    area = cell * cell;
  // The launch points as kg-weighted sums while they move, divided back at the end.
  for (let i = 0; i < cells; i++) {
    const kg = mass[i]! * area;
    launch[2 * i] = kg > 0 ? kg * field.launch[2 * i]! : 0;
    launch[2 * i + 1] = kg > 0 ? kg * field.launch[2 * i + 1]! : 0;
  }
  let settled = 0,
    offGrid = field.ledger.offGrid;
  for (let i = 0; i < cells; i++) {
    if (!steep[i] || !(mass[i]! > 0) || next[i] === -2) continue;
    // Follow the way down to rest: a cell no steeper than repose, a cell with none lower, or off the grid.
    let at = i,
      guard = 0;
    while (at >= 0 && steep[at] && next[at]! !== -2 && guard++ < cells) at = next[at]!;
    if (at === i) continue;
    const kg = mass[i]! * area;
    settled += kg;
    mass[i] = 0;
    if (at < 0) {
      offGrid += kg;
      for (let k = 0; k < bins; k++) counts[i * bins + k] = 0;
      launch[2 * i] = launch[2 * i + 1] = 0;
      continue;
    }
    mass[at]! += kg / area;
    for (let k = 0; k < bins; k++) {
      counts[at * bins + k]! += counts[i * bins + k]!;
      counts[i * bins + k] = 0;
    }
    launch[2 * at]! += launch[2 * i]!;
    launch[2 * at + 1]! += launch[2 * i + 1]!;
    launch[2 * i] = launch[2 * i + 1] = 0;
  }
  if (bulk !== undefined) {
    const spread = spreadHeaps(field, ground, height, limit, bulk, mass, counts, launch);
    settled += spread.moved;
    offGrid += spread.offGrid;
  }
  for (let i = 0; i < cells; i++) {
    const kg = mass[i]! * area;
    launch[2 * i] = kg > 0 ? launch[2 * i]! / kg : Number.NaN;
    launch[2 * i + 1] = kg > 0 ? launch[2 * i + 1]! / kg : Number.NaN;
  }
  return {
    ...field,
    mass,
    counts,
    launch,
    ledger: { ...field.ledger, offGrid, settled: (field.ledger.settled ?? 0) + settled },
  };
}

/** How far a heap may stand above repose before it sheds, m: the settling's tolerance. */
const HEAP_TOLERANCE = 1e-3;

/**
 * Spreads the spoil's heaps until none stands steeper than repose (`limit`, its tangent), in place: `mass` kg/m^2 at
 * `bulk` kg/m^3 is `mass / bulk` m of spoil over `ground` (cell centres). A cell sheds to each neighbour its surface
 * stands above by more than `limit` times their distance, half the largest excess at most (the move that levels two
 * equal cells), shared by excess; a neighbour off the grid takes it off the grid. `counts` move with the mass and
 * `launch` (kg-weighted sums here) too. Cells are worked from a queue until it empties. Returns the kg moved and the kg
 * that left the grid.
 */
function spreadHeaps(
  field: SpoilField,
  ground: Float64Array,
  height: (x: number, z: number) => number,
  limit: number,
  bulk: number,
  mass: Float64Array,
  counts: Float64Array,
  launch: Float64Array,
): { moved: number; offGrid: number } {
  const { columns, rows, cell, origin } = field,
    cells = columns * rows,
    bins = field.sizes.length - 1,
    area = cell * cell,
    queue = new Int32Array(cells),
    queued = new Uint8Array(cells),
    excess = new Float64Array(8),
    target = new Int32Array(8),
    // Off-grid neighbours' ground, read once each.
    outside = new Map<number, number>();
  let head = 0,
    size = 0,
    moved = 0,
    offGrid = 0,
    work = 0;
  const push = (i: number) => {
    if (queued[i]) return;
    queued[i] = 1;
    queue[(head + size++) % cells] = i;
  };
  for (let i = 0; i < cells; i++) if (mass[i]! > 0) push(i);
  // Each cell's work is bounded; a heap that has not settled after this many is a fault, not a slow case.
  const budget = 400 * cells + 1_000_000;
  while (size > 0) {
    const i = queue[head]!;
    head = (head + 1) % cells;
    size--;
    queued[i] = 0;
    const depth = mass[i]! / bulk;
    if (!(depth > 0)) continue;
    if (++work > budget)
      throw craterError(
        `settleSpoil's heaps did not settle within ${budget} steps; the grid or its heights are faulty.`,
      );
    const c = i % columns,
      r = (i - c) / columns,
      surface = ground[i]! + depth;
    let total = 0,
      largest = 0,
      k = 0;
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        if (!dc && !dr) continue;
        const cc = c + dc,
          rr = r + dr,
          inside = cc >= 0 && cc < columns && rr >= 0 && rr < rows,
          j = inside ? cc + rr * columns : -1;
        let level: number;
        if (inside) level = ground[j]! + mass[j]! / bulk;
        else {
          const key = (rr + 1) * (columns + 2) + (cc + 1);
          let g = outside.get(key);
          if (g === undefined) {
            g = height(origin[0] + (cc + 0.5) * cell, origin[1] + (rr + 0.5) * cell);
            if (!Number.isFinite(g))
              throw craterError(
                `settleSpoil needs a finite ground height round the grid (not at column ${cc}, row ${rr}); pass one.`,
              );
            outside.set(key, g);
          }
          level = g;
        }
        const e = surface - level - limit * cell * Math.hypot(dc, dr);
        excess[k] = e > HEAP_TOLERANCE ? e : 0;
        target[k] = j;
        total += excess[k]!;
        if (excess[k]! > largest) largest = excess[k]!;
        k++;
      }
    if (!(total > 0)) continue;
    const share = Math.min(depth, largest / 2) / depth,
      kg = mass[i]! * share * area;
    moved += kg;
    for (let n = 0; n < 8; n++) {
      if (!(excess[n]! > 0)) continue;
      const part = (share * excess[n]!) / total,
        j = target[n]!;
      if (j < 0) {
        offGrid += mass[i]! * part * area;
        continue;
      }
      mass[j]! += mass[i]! * part;
      for (let b = 0; b < bins; b++) counts[j * bins + b]! += counts[i * bins + b]! * part;
      launch[2 * j]! += launch[2 * i]! * part;
      launch[2 * j + 1]! += launch[2 * i + 1]! * part;
    }
    mass[i]! *= 1 - share;
    for (let b = 0; b < bins; b++) counts[i * bins + b]! *= 1 - share;
    launch[2 * i]! *= 1 - share;
    launch[2 * i + 1]! *= 1 - share;
    // This cell sank and its neighbours rose: each may stand too steep now.
    push(i);
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        const cc = c + dc,
          rr = r + dr;
        if ((dc || dr) && cc >= 0 && cc < columns && rr >= 0 && rr < rows) push(cc + rr * columns);
      }
  }
  return { moved, offGrid };
}
