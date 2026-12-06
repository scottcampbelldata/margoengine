// A projectile's zero-yaw drag from its shape (BREAK-04): R. L. McCoy's MC DRAG method, "MC DRAG - A Computer Program
// for Estimating the Drag Coefficients of Projectiles", US Army Ballistic Research Laboratory ARBRL-TR-02293, 1981
// (DTIC ADA098110). Built clean room from the report's method pages (sections III to VII), its figures and its printed
// output tables; its program listing was not read. The drag is the sum of five parts at McCoy's 24 Mach numbers:
// - head (nose) wave drag: eq. 4 above Mach 1 (a cone-to-ogive fit with the meplat's stagnation pressure, K = 0.75),
//   eq. 8 between the critical Mach number Mc = (1 + 0.552 tau^0.8)^-1/2 and 1, nothing below Mc;
// - boattail (or flare) pressure drag: eq. 9 from Mach 1.2 up (its A1 term read as a sum of its first two terms; the
//   scan drops the plus sign, and only the sum reproduces the report's three printed tables), the transonic similarity
//   parameter of eq. 10 times Figure 5's correlation slope at Mach 1.0 (1.765) and 1.1 (1.099), and below Mach 1 the
//   Mach 1 value scaled by ((M - Mc) / (1 - Mc))^4, nothing below Mc (the report states no rule there; this one is
//   Lock's fourth-power drag rise from the head's critical Mach number, docs/limits.md);
// - rotating band: Figure 6's curve times (band diameter - 1);
// - skin friction: eqs. 11 to 17, Blasius and Prandtl-Schlichting flat-plate coefficients with their compressibility
//   factors on the wetted area, at the sea-level Reynolds number of eq. 17; laminar on the nose and turbulent behind,
//   or turbulent throughout;
// - base drag: eq. 19 with the base pressure ratio of eq. 18, PB/p = [PB/p] (1 + 0.09 M^2 (1 - e^-La))(1 + M^2 (1 -
//   dB) / 4), La the afterbody length (total less nose), [PB/p] the curve of Figure 7 as the report's three printed
//   tables carry it (they agree to 0.001; Figure 7's line, read off the scan, lies within 0.007 of it except at Mach 1,
//   0.018, where the program follows the data point the figure plots rather than the smoothed line).
// McCoy's stated accuracy against BRL range data, 1 sigma: 6% subsonic, 11% transonic (worst near Mach 0.95), 3%
// supersonic, for Mach 0.5 to 5 and 4 to 400 mm.
import { type DragLaw, dragLaw } from './drag.js';
import { ballisticsError } from './errors.js';

const GAMMA = 1.4;

/** McCoy's 24 Mach numbers, at which `mcDrag` evaluates (Mach 0.5 to 4). */
export const MCDRAG_MACH: readonly number[] = [
  0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.925, 0.95, 0.975, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2, 2.2, 2.5, 3, 3.5, 4,
];

// Figure 6, the rotating band's drag per caliber of band height, read off the scan at each Mach number (to about
// 0.003 where the curve is flat, 0.03 on its steep rise from Mach 0.8 to 0.93); held from Mach 3.66, where it ends.
// biome-ignore format: a table
const BAND = [
  0, 0, 0.009, 0.051, 0.1, 0.235, 0.383, 0.489, 0.495, 0.481, 0.434, 0.399, 0.371, 0.348, 0.329, 0.313, 0.299, 0.288,
  0.273, 0.261, 0.249, 0.236, 0.228, 0.226,
];
// Figure 7's base pressure similarity parameter [PB/p], as the printed tables of BRL-1, the Minuteman model and the
// M549 carry it through eq. 18.
// biome-ignore format: a table
const BASE = [
  0.952, 0.931, 0.905, 0.876, 0.859, 0.843, 0.834, 0.824, 0.816, 0.78, 0.741, 0.7, 0.659, 0.618, 0.578, 0.538, 0.499,
  0.462, 0.394, 0.333, 0.256, 0.166, 0.11, 0.075,
];
/** Figure 5's transonic boattail correlation slopes, CD_BT over [CD_BT], at Mach 1.0 and 1.1 (read to about 0.04). */
const SLOPE_1 = 1.765;
const SLOPE_11 = 1.099;

/** A projectile's outline for `mcDrag`: lengths in calibers (body diameters) except `diameter`. */
export interface BulletShape {
  /** The body (reference) diameter, m: 0.004 to 0.4. */
  diameter: number;
  /** Overall length, calibers: longer than the nose and boattail together, up to 12. */
  length: number;
  /** Nose length, from the meplat (or point) to the start of the body, calibers: 1 to 6. */
  noseLength: number;
  /**
   * The nose arc's radius, calibers: a tangent ogive's (noseLength^2 + 1/4 for a point) or more for a secant ogive;
   * `Infinity` is a cone. Default: the tangent ogive.
   */
  ogiveRadius?: number;
  /** Meplat (flat tip) diameter, calibers: 0 (pointed, the default) to 0.5. */
  meplat?: number;
  /** Boattail (or flare) length, calibers: 0 (the default) to 1.5. */
  boattailLength?: number;
  /** Base diameter, calibers: 0.65 to 1.5; below 1 a boattail, above 1 a flare. Default 1. */
  baseDiameter?: number;
  /** Rotating band (or driving band) diameter, calibers: 1 (none, the default) to 1.1. */
  bandDiameter?: number;
  /**
   * The boundary layer: laminar on the nose and turbulent behind, or turbulent throughout. Default: laminar nose for
   * a body under 20 mm, turbulent above (McCoy's advice for smooth projectiles).
   */
  boundaryLayer?: 'laminar-nose' | 'turbulent';
}

/** `mcDrag`'s result: a drag law (rows at Mach 0, held from 0.5, and McCoy's 24) with its five parts per row. */
export interface McDrag extends DragLaw {
  /** Each part of the drag coefficient at the law's Mach numbers; they sum to `cd`. */
  readonly parts: {
    readonly head: Float64Array;
    readonly boattail: Float64Array;
    readonly band: Float64Array;
    readonly skin: Float64Array;
    readonly base: Float64Array;
  };
}

function check(name: string, v: number, lo: number, hi: number, unit: string): void {
  if (!(Number.isFinite(v) && v >= lo && v <= hi))
    throw ballisticsError(
      `McDrag: ${name} ${v} is out of range; pass ${lo} to ${hi} ${unit} (McCoy's method holds there).`,
    );
}

/**
 * Estimates a projectile's drag law from its shape by McCoy's MC DRAG method (BRL 1981): head, boattail, band, skin
 * friction and base drag at Mach 0.5 to 4, held below and above. Its stated 1-sigma error against range data is 6%
 * subsonic, 11% transonic and 3% supersonic. Out-of-range shapes (a nose under one caliber, a boattail over 1.5, a base
 * under 0.65) are refused, as McCoy warns they are beyond the method.
 *
 * @example
 * ```ts
 * import { mcDrag, dragCoefficient } from '@margoengine/physics/ballistics';
 * const bullet = mcDrag({ diameter: 0.0057, length: 5.48, noseLength: 3, ogiveRadius: 18.55, boattailLength: 1, baseDiameter: 0.754 });
 * dragCoefficient(bullet, 2); // about 0.24
 * ```
 */
export function mcDrag(shape: BulletShape, name = 'McDrag'): McDrag {
  const d = shape.diameter,
    LT = shape.length,
    LN = shape.noseLength,
    dM = shape.meplat ?? 0,
    LBT = shape.boattailLength ?? 0,
    dB = shape.baseDiameter ?? 1,
    dRB = shape.bandDiameter ?? 1;
  check('diameter', d, 0.004, 0.4, 'm');
  check('noseLength', LN, 1, 6, 'calibers');
  check('meplat', dM, 0, 0.5, 'calibers');
  check('boattailLength', LBT, 0, 1.5, 'calibers');
  check('baseDiameter', dB, 0.65, 1.5, 'calibers');
  check('bandDiameter', dRB, 1, 1.1, 'calibers');
  check('length', LT, LN + LBT + 1e-9, 12, 'calibers, longer than the nose and boattail together');
  if (LBT === 0 && dB !== 1)
    throw ballisticsError(`McDrag: baseDiameter ${dB} with no boattailLength; give the boattail's length.`);
  // The ogive's ratio RT/R: the tangent radius of the nose extended to a point over the arc's own radius.
  const R = shape.ogiveRadius ?? Number.NaN;
  let r = 1;
  if (shape.ogiveRadius !== undefined) {
    if (R === Number.POSITIVE_INFINITY) r = 0;
    else {
      // The arc through the nose's base (0, 1/2) and its meplat edge (LN, dM/2), centre below the axis; its point is
      // where it meets the axis. The tangent ogive of that pointed length has radius Lp^2 + 1/4.
      const dy = dM / 2 - 0.5,
        h = Math.sqrt(LN * LN + dy * dy),
        need = h / 2;
      if (!(Number.isFinite(R) && R >= need))
        throw ballisticsError(
          `McDrag: ogiveRadius ${R} cannot span the nose; pass at least ${need.toFixed(3)} calibers, or Infinity for a cone.`,
        );
      const mx = LN / 2,
        my = (0.5 + dM / 2) / 2,
        k = Math.sqrt(R * R - need * need) / h,
        cx = mx + dy * k,
        cy = my - LN * k;
      if (!(cy <= 0 && R * R >= cy * cy))
        throw ballisticsError(`McDrag: ogiveRadius ${R} bends the nose past its axis; pass a larger radius.`);
      const Lp = cx + Math.sqrt(R * R - cy * cy),
        RT = Lp * Lp + 0.25;
      if (RT > R * (1 + 1e-9))
        throw ballisticsError(
          `McDrag: ogiveRadius ${R} is under the tangent ogive's ${RT.toFixed(3)}; pass that or more (a secant ogive), or Infinity for a cone.`,
        );
      r = RT / R;
    }
  }
  const laminar = (shape.boundaryLayer ?? (d < 0.02 ? 'laminar-nose' : 'turbulent')) === 'laminar-nose';
  const n = MCDRAG_MACH.length + 1;
  const mach = new Float64Array(n),
    cd = new Float64Array(n),
    head = new Float64Array(n),
    boattail = new Float64Array(n),
    band = new Float64Array(n),
    skin = new Float64Array(n),
    base = new Float64Array(n);
  const tau = (1 - dM) / LN,
    Mc = (1 + 0.552 * tau ** 0.8) ** -0.5,
    LCYL = LT - LN - LBT,
    tanb = (1 - dB) / (2 * LBT || 1),
    dmm = d * 1000;
  // Eq. 10, the transonic boattail similarity parameter.
  const e2 = Math.exp(-2 * LBT);
  const similar = LBT > 0 ? 4 * tanb * tanb * (1 + tanb / 2) * (1 - e2 + 2 * tanb * (e2 * (LBT + 0.5) - 0.5)) : 0;
  // Eq. 14 and 15, wetted areas (calibers^2).
  const swNose = (Math.PI / 2) * LN * (1 + 1 / (8 * LN * LN)) * (1 + (1 / 3 + 1 / (50 * LN * LN)) * r),
    swBody = Math.PI * (LT - LN);
  const C1 = 0.7156 - 0.5313 * r + 0.595 * r * r,
    C2 = 0.0796 + 0.0779 * r,
    C3 = 1.587 + 0.049 * r,
    C4 = 0.1122 + 0.1658 * r;
  for (let i = 1; i < n; i++) {
    const M = MCDRAG_MACH[i - 1]!,
      M2 = M * M;
    mach[i] = M;
    let H = 0,
      BT = 0;
    if (M > 1) {
      const b = Math.sqrt(M2 - 1);
      // Rayleigh's pitot formula: the stagnation pressure behind a normal shock over the static pressure.
      const p02 =
        (((GAMMA + 1) * M2) / 2) ** (GAMMA / (GAMMA - 1)) /
        ((2 * GAMMA * M2 - (GAMMA - 1)) / (GAMMA + 1)) ** (1 / (GAMMA - 1));
      const cps = (2 / (GAMMA * M2)) * (p02 - 1);
      H = ((C1 - C2 * tau * tau) / (M2 - 1)) * (tau * b) ** (C3 + C4 * tau) + (Math.PI / 4) * 0.75 * dM * dM * cps;
    } else if (M > Mc) H = 0.368 * tau ** 1.8 + (1.6 * tau * (M2 - 1)) / ((GAMMA + 1) * M2);
    if (LBT > 0) {
      if (M >= 1.15) {
        const b = Math.sqrt(M2 - 1),
          k = 0.85 / b,
          ek = Math.exp(-k * LBT);
        const A1 = (1 - (3 * r) / (5 * M)) * ((5 * tau) / (6 * b) + (tau / 2) ** 2 - (0.7435 / M2) * (tau * M) ** 1.6);
        const A =
          A1 * Math.exp(-Math.sqrt(2 / (GAMMA * M2)) * LCYL) +
          (2 * tanb) / b -
          (((GAMMA + 1) * M2 * M2 - 4 * (M2 - 1)) * tanb * tanb) / (2 * (M2 - 1) * (M2 - 1));
        BT = ((4 * A * tanb) / k) * (1 - ek + 2 * tanb * (ek * (LBT + 1 / k) - 1 / k));
      } else if (M > 1) BT = SLOPE_11 * similar;
      else if (M === 1) BT = SLOPE_1 * similar;
      else if (M > Mc) BT = SLOPE_1 * similar * ((M - Mc) / (1 - Mc)) ** 4;
    }
    const RB = (dRB - 1) * BAND[i - 1]!;
    // Eq. 17 Reynolds number, eqs. 12 and 13 flat-plate coefficients, weighted by wetted area for a laminar nose.
    const Re = 23296.3 * M * LT * dmm;
    const cfT = (0.455 / Math.log10(Re) ** 2.58) * (1 + 0.21 * M2) ** -0.32;
    const cf = laminar
      ? ((1.328 / Math.sqrt(Re)) * (1 + 0.12 * M2) ** -0.12 * swNose + cfT * swBody) / (swNose + swBody)
      : cfT;
    const SF = (4 / Math.PI) * cf * (swNose + swBody);
    const pb = BASE[i - 1]! * (1 + 0.09 * M2 * (1 - Math.exp(-(LT - LN)))) * (1 + (M2 * (1 - dB)) / 4);
    const B = ((2 * dB * dB) / (GAMMA * M2)) * (1 - pb);
    head[i] = H;
    boattail[i] = BT;
    band[i] = RB;
    skin[i] = SF;
    base[i] = B;
    cd[i] = H + BT + RB + SF + B;
  }
  for (const a of [cd, head, boattail, band, skin, base]) a[0] = a[1]!;
  if (!cd.every((c) => c > 0 && c <= 10))
    throw ballisticsError(`McDrag: the shape gives a drag coefficient outside 0 to 10; check its dimensions.`);
  return { ...dragLaw(name, mach, cd), parts: { head, boattail, band, skin, base } };
}

// The standard projectiles' outlines in calibers, as Fr. Frog's "External Ballistics" page (frfrogspad.com/extbal.htm,
// 2014) gives them; its G7 agrees with Outer Edge Projectiles' glossary (4.23 long, 2.18 nose, 10 caliber ogive, 0.6
// caliber 7.5 degree boattail, base 0.842). Pointed (no meplat), at a .308 bullet's 7.82 mm. The BRL drawings were
// not found; neither source gives a meplat.
const TAN_7_5 = Math.tan((7.5 * Math.PI) / 180);
/** The G6 standard projectile's outline: flat base, 4.81 calibers long, a 2.53 caliber nose on a 6.99 caliber secant ogive. */
export const G6_SHAPE: Readonly<BulletShape> = { diameter: 0.00782, length: 4.81, noseLength: 2.53, ogiveRadius: 6.99 };
/** The G7 standard projectile's outline: 4.23 calibers, a 2.18 caliber nose on a 10 caliber ogive, a 0.6 caliber 7.5 degree boattail. */
export const G7_SHAPE: Readonly<BulletShape> = {
  diameter: 0.00782,
  length: 4.23,
  noseLength: 2.18,
  ogiveRadius: 10,
  boattailLength: 0.6,
  baseDiameter: 1 - 1.2 * TAN_7_5,
};
/** The G8 standard projectile's outline: flat base, 3.64 calibers long, a 2.18 caliber nose on a 10 caliber secant ogive. */
export const G8_SHAPE: Readonly<BulletShape> = { diameter: 0.00782, length: 3.64, noseLength: 2.18, ogiveRadius: 10 };
/**
 * An estimate of the G6 drag law: McDrag on `G6_SHAPE`, not the BRL table. McDrag on the G7 shape differs from the
 * official G7 table by 11% rms subsonic, 9% transonic (17% at Mach 0.975) and 4% supersonic; expect that between this
 * law and the official G6 when using a published G6 ballistic coefficient (docs/limits.md).
 */
export const G6_ESTIMATE: McDrag = /* @__PURE__ */ mcDrag(G6_SHAPE, 'G6 (McDrag estimate)');
/** An estimate of the G8 drag law: McDrag on `G8_SHAPE`, not the BRL table; the same expected error as `G6_ESTIMATE`. */
export const G8_ESTIMATE: McDrag = /* @__PURE__ */ mcDrag(G8_SHAPE, 'G8 (McDrag estimate)');
