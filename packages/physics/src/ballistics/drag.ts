// Drag laws for projectiles (BREAK-04): a drag coefficient against Mach number, on the projectile's frontal area
// (pi d^2 / 4), read by linear interpolation in a table and held at its ends.
//
// Sources (docs/clean-room.md, "Ballistics"):
// - R. T. Carter, P. S. Jandir and M. E. Kress, "Constraining the drag coefficients of meteors in dark flight", NASA
//   NTRS 20110016614 (2011), Eq. 2: a sphere's drag against Mach number, fitted to ballistic-range firings of spheres
//   (Charters and Thomas 1945, Hansche and Rinehart 1952, Hodges 1957). It is the curve FIRE-05's fragments use
//   (explosive/drag.ts); `SPHERE_DRAG` is that curve tabulated at every 1/32 of a Mach number to Mach 8.
// - F. Bashforth, "A Revised Account of the Experiments Made with the Bashforth Chronograph", Cambridge, 1890
//   (archive.org revisedaccountof00bashuoft): the resistance of the air to 3 to 9 in. spherical shot, measured by
//   chronograph screens at Shoeburyness, 1866 to 1868. `ROUND_SHOT` is his table.
// - R. L. McCoy, "Modern Exterior Ballistics", Schiffer, 1999, ch. 4 and 5: a projectile's retardation is
//   rho v^2 Cd(M) A / (2 m), and a projectile like a standard one in shape flies as the standard's table times a form
//   factor i (the ratio of the two coefficients, taken as one number over the flight).
import { sphereDrag } from '../explosive/drag.js';
import { ballisticsError } from './errors.js';

/** A drag law: the drag coefficient on the frontal area at each Mach number of a rising list, linear between. */
export interface DragLaw {
  /** The law's name, for messages. */
  readonly name: string;
  /** Mach numbers, rising from 0. */
  readonly mach: Float64Array;
  /** The drag coefficient at each, above 0. */
  readonly cd: Float64Array;
}

/**
 * A drag law from a table of Mach numbers (rising, the first 0) and drag coefficients (above 0, on the frontal area).
 * Beyond the last Mach number the coefficient is held.
 */
export function dragLaw(name: string, mach: ArrayLike<number>, cd: ArrayLike<number>): DragLaw {
  return table(name, mach, cd, 0, 10, 'a drag coefficient above 0 and up to 10');
}

/**
 * Any aerodynamic coefficient against Mach number (a lift, moment or damping slope, per radian), read like a drag law:
 * linear between rows, held beyond the last. Coefficients may be negative, from -100 to 100.
 */
export function machTable(name: string, mach: ArrayLike<number>, values: ArrayLike<number>): DragLaw {
  return table(name, mach, values, -100, 100, 'a coefficient from -100 to 100');
}

function table(
  name: string,
  mach: ArrayLike<number>,
  cd: ArrayLike<number>,
  lo: number,
  hi: number,
  fix: string,
): DragLaw {
  const n = mach.length;
  if (n < 1 || cd.length !== n)
    throw ballisticsError(
      `Drag law ${name} has ${n} Mach numbers and ${cd.length} coefficients; pass one coefficient per Mach number, at least one.`,
    );
  if (n > 4096) throw ballisticsError(`Drag law ${name} has ${n} rows; pass 4096 or fewer.`);
  for (let i = 0; i < n; i++) {
    const m = mach[i]!,
      c = cd[i]!;
    if (!(Number.isFinite(m) && (i === 0 ? m === 0 : m > mach[i - 1]!)))
      throw ballisticsError(`Drag law ${name}: Mach number ${m} at row ${i} is out of order; start at 0 and rise.`);
    if (!(Number.isFinite(c) && (lo === 0 ? c > 0 : c >= lo) && c <= hi))
      throw ballisticsError(`Drag law ${name}: coefficient ${c} at row ${i}; pass ${fix}.`);
  }
  return { name, mach: Float64Array.from(mach), cd: Float64Array.from(cd) };
}

/** The law's drag coefficient at Mach number `mach` (0 or more). */
export function dragCoefficient(law: DragLaw, mach: number): number {
  const m = law.mach,
    c = law.cd,
    last = m.length - 1;
  if (!(mach > 0)) return c[0]!;
  if (mach >= m[last]!) return c[last]!;
  // The last row at or below `mach`, by halving: at most 12 turns for 4096 rows.
  let lo = 0,
    hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (m[mid]! <= mach) lo = mid;
    else hi = mid;
  }
  return c[lo]! + ((c[hi]! - c[lo]!) * (mach - m[lo]!)) / (m[hi]! - m[lo]!);
}

const SPHERE_ROWS = 8 * 32 + 1;

/** A sphere (round shot, ball, shrapnel ball): Carter et al.'s fit to ballistic-range firings, Mach 0 to 8. */
export const SPHERE_DRAG: DragLaw = /* @__PURE__ */ dragLaw(
  'sphere',
  /* @__PURE__ */ Float64Array.from({ length: SPHERE_ROWS }, (_, j) => j / 32),
  /* @__PURE__ */ Float64Array.from({ length: SPHERE_ROWS }, (_, j) => sphereDrag(j / 32)),
);

// Bashforth's coefficients for spherical shot, as speed (ft/s) and the Newtonian coefficient k: the retardation is
// k (d^2 / w) (v / 1000)^2 ft/s^2 for d inches and w pounds, in air of 534.22 grains to the cubic foot (62 F, 30 in).
// From 840 ft/s up, his Table I (1890, p. 157). Below it, his experimental mean cubic coefficients K (p. 75, times
// v / 1000), which he set aside for a constant: they fall by a third between 880 and 760 ft/s, the drag crisis of a
// sphere at a Reynolds number of two million. The 800 ft/s row is left out (its print is unclear in the scan).
// biome-ignore format: a table
const BASHFORTH = [
  720, 85.82, 740, 83.77, 760, 80.94, 780, 83.3, 820, 105.12, 840, 118.3, 880, 123.9, 920, 129.5, 960, 135.2,
  1000, 142.0, 1040, 153.3, 1080, 164.9, 1120, 173.7, 1160, 181.0, 1200, 186.6, 1240, 190.2, 1280, 192.6,
  1320, 194.3, 1360, 196.8, 1400, 198.9, 1440, 200.9, 1480, 202.3, 1520, 203.5, 1560, 204.5, 1600, 205.3,
  1680, 206.1, 1760, 206.1, 1840, 205.9, 1920, 207.6, 2000, 209.8, 2080, 210.3, 2160, 208.4, 2280, 206.1,
];
// Sound in his standard air, 1,119.6 ft/s; and k to a drag coefficient on the frontal area:
// 2 * 576 / (1e6 pi * 534.22 / 7000).
const BASHFORTH_SOUND = 1119.612,
  BASHFORTH_CD = 4.804857e-3;

/**
 * Round shot (a cast-iron cannon ball, 3 in. across or more): Bashforth's chronograph firings of 3 to 9 in.
 * spherical shot, Mach 0.64 to 2.04, held at its ends. Below Mach 0.8 it is lower than `SPHERE_DRAG`, which is from
 * small spheres: a cannon ball flies past the drag crisis. Use `SPHERE_DRAG` for musket balls, shrapnel and fragments.
 */
export const ROUND_SHOT: DragLaw = /* @__PURE__ */ dragLaw(
  'round shot',
  /* @__PURE__ */ Float64Array.from({ length: BASHFORTH.length / 2 + 1 }, (_, j) =>
    j === 0 ? 0 : BASHFORTH[2 * j - 2]! / BASHFORTH_SOUND,
  ),
  /* @__PURE__ */ Float64Array.from(
    { length: BASHFORTH.length / 2 + 1 },
    (_, j) => BASHFORTH[2 * Math.max(j, 1) - 1]! * BASHFORTH_CD,
  ),
);
