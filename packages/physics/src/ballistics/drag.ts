// Drag laws for projectiles (BREAK-04): a drag coefficient against Mach number, on the projectile's frontal area
// (pi d^2 / 4), read by linear interpolation in a table and held at its ends.
//
// Sources (docs/clean-room.md, "Ballistics"):
// - R. T. Carter, P. S. Jandir and M. E. Kress, "Constraining the drag coefficients of meteors in dark flight", NASA
//   NTRS 20110016614 (2011), Eq. 2: a sphere's drag against Mach number, fitted to ballistic-range firings of spheres
//   (Charters and Thomas 1945, Hansche and Rinehart 1952, Hodges 1957). It is the curve FIRE-05's fragments use
//   (explosive/drag.ts); `SPHERE_DRAG` is that curve tabulated at every 1/32 of a Mach number to Mach 8.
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
    if (!(Number.isFinite(c) && c > 0 && c <= 10))
      throw ballisticsError(
        `Drag law ${name}: coefficient ${c} at row ${i}; pass a drag coefficient above 0 and up to 10.`,
      );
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
