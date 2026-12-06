// Lateral pressure on a plate structure (a hatch cover, a deck panel, a bulkhead): a field of pressure over the plate's
// plan that a solver turns into forces on its elements each step. A pressure pushes on the plate's loaded face, square to
// it as the plate turns (a follower load, as water's pressure is), and its force on an element is p A over the element's
// face. Water standing on a cover gives p = rho g h of its depth h over the cover's top (the hydrostatic head the NTSB took
// for the Fitzgerald's covers: a head of h feet of water on the cover's top, NTSB MAR-78-3, "Analysis").
import { invalidStructure } from './errors.js';

/**
 * A lateral pressure, Pa, at a point of the plate's plan at time t, s: x and z are metres in the cover's own frame (x
 * along its span, z across, from its centre). Positive pushes on the loaded (top) face, toward the plate's underside.
 */
export type LateralPressure = (x: number, z: number, t: number) => number;

/** Fresh water, kg/m^3 (Lake Superior), and standard gravity, m/s^2: the defaults of the heads below. */
export const FRESH_WATER = 1000;
const G = 9.80665;

/** One pressure everywhere and always, Pa. */
export function uniformPressure(pressure: number): LateralPressure {
  if (!Number.isFinite(pressure)) throw invalidStructure('A pressure is a finite number of Pa.');
  return () => pressure;
}

/** A pressure rising from `start` Pa at `rate` Pa/s from time `from` s (default 0): the slow push a collapse test takes. */
export function rampPressure(
  rate: number,
  options: { readonly start?: number; readonly from?: number } = {},
): LateralPressure {
  const start = options.start ?? 0,
    from = options.from ?? 0;
  if (!(Number.isFinite(rate) && Number.isFinite(start) && Number.isFinite(from)))
    throw invalidStructure('A pressure ramp has a finite rate, start and start time.');
  return (_x, _z, t) => (t <= from ? start : start + rate * (t - from));
}

/** The pressure of `head` m of water standing on the plate: rho g h (default fresh water). */
export function headPressure(head: number, density = FRESH_WATER, gravity = G): LateralPressure {
  if (!(Number.isFinite(head) && density > 0 && gravity > 0))
    throw invalidStructure('A head is a finite height of water, with a density and gravity above 0.');
  const p = density * gravity * Math.max(0, head);
  return () => p;
}

/** The pressures added together (water on top, less a flooded hold's back pressure written as a negative field). */
export function sumPressures(...fields: readonly LateralPressure[]): LateralPressure {
  if (!fields.every((f) => typeof f === 'function')) throw invalidStructure('Sum pressures given as functions.');
  return (x, z, t) => {
    let p = 0;
    for (const f of fields) p += f(x, z, t);
    return p;
  };
}

/** A deck-water grid as the hull's deck carries it (`Hull.deck`, hull-girder's `DeckWater`): heights and depths a cell. */
export interface DeckWaterGrid {
  readonly nx: number;
  readonly nz: number;
  readonly x0: number;
  readonly z0: number;
  readonly dx: number;
  readonly dz: number;
  /** The water's floor a cell (the deck, or a coaming's and cover's top inside the coaming), body frame, m. */
  readonly height: ArrayLike<number>;
  /** The water's depth over it, m. */
  readonly depth: ArrayLike<number>;
}

/**
 * The deck water's pressure on a cover: rho g h of the water standing over the cover's top, read from the cell of the
 * deck grid under each point (the coaming cells' floor is the cover's top, so their depth is the head on the cover).
 * `read` gives the grid as it is now (the HullSolver's deck water, or a recording of it), or nothing while there is none;
 * `centre` is the cover's centre in the grid's frame (body x and z), so the cover's own x and z are offsets from it.
 */
export function deckWaterPressure(
  read: (t: number) => DeckWaterGrid | undefined,
  centre: readonly [number, number],
  density = FRESH_WATER,
  gravity = G,
): LateralPressure {
  if (typeof read !== 'function') throw invalidStructure('Give the deck water as a function of time.');
  if (!(centre?.length === 2 && centre.every(Number.isFinite) && density > 0 && gravity > 0))
    throw invalidStructure("Give the cover's centre on the deck as [x, z] m, and a density and gravity above 0.");
  return (x, z, t) => {
    const grid = read(t);
    if (!grid) return 0;
    const i = Math.floor((centre[0] + x - grid.x0) / grid.dx),
      j = Math.floor((centre[1] + z - grid.z0) / grid.dz);
    if (i < 0 || j < 0 || i >= grid.nx || j >= grid.nz) return 0;
    const h = grid.depth[j * grid.nx + i]!;
    return h > 0 ? density * gravity * h : 0;
  };
}
