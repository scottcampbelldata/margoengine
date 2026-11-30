// The quasi-steady flat-plate law of Andersen, Pesavento and Wang (2005), "Unsteady aerodynamics of fluttering and
// tumbling plates" (J. Fluid Mech. 541, 65-90, https://doi.org/10.1017/S002211200500594X) and "Analysis of transitions
// between fluttering, tumbling and steady descent of falling cards" (J. Fluid Mech. 541, 91-104,
// https://doi.org/10.1017/S0022112005005847), read from the papers. One module so `physics/falling` (AERO-05) and the
// load solver's plate bodies (`physics/loads`, KB-LOADS-PLATEFALL1) share the defaults and the force law.
//
// In the plate's own frame (chord x, normal y, span z = x cross y), with (u, v) the plate's velocity relative to the
// fluid and w its pitch rate, Eqs. (3.7)-(3.9) of the first paper:
// - circulation  G = -C_T a u sin(alpha) * 2 + C_R a^2 w * 2 (the paper's l = 2a), lift rho G per unit span across V;
// - drag         F = rho a |V| (A - B cos 2 alpha) (u, v) = rho a |V| (edge cos^2 alpha + face sin^2 alpha) (u, v);
// - pitch damping  tau = pi rho a^4 (mu1 / T + mu2 |w|) w, T the paper's time unit a / U with U from the net weight,
//   U = sqrt(|m - rho V| g / (pi rho a span)) (the falling kernel's time scale).
// The plate's added masses give the Munk couple (m11 - m22) u v, which with the lift at the centre is the paper's moving
// centre of pressure; a solver that holds the added masses applies that couple itself (see `loads/solver.ts`).
import { atan, hypot } from '@margoengine/math/pinned';

/** The coefficients of the plate law, Eqs. (3.7)-(3.9). */
export interface PlateLawCoefficients {
  /** Translational lift coefficient C_T. Defaults to 1.2. */
  readonly translationalLift: number;
  /** Rotational lift coefficient C_R. Defaults to pi. */
  readonly rotationalLift: number;
  /** Edge-on drag, A - B. Defaults to 0.4. */
  readonly edgeDrag: number;
  /** Broadside drag, A + B. Defaults to 2.4. */
  readonly faceDrag: number;
  /** Linear pitch damping mu1. Defaults to 0.2. */
  readonly spinDragLinear: number;
  /** Quadratic pitch damping mu2. Defaults to 0.2. */
  readonly spinDragQuadratic: number;
}

/** The paper's fitted values (APW 2005, section 3), the defaults of both solvers. */
export const PLATE_LAW: Readonly<PlateLawCoefficients> = Object.freeze({
  translationalLift: 1.2,
  rotationalLift: Math.PI,
  edgeDrag: 0.4,
  faceDrag: 2.4,
  spinDragLinear: 0.2,
  spinDragQuadratic: 0.2,
});

/** One evaluation of the plate law, in the plate's frame. */
export interface PlateLawLoad {
  /** Force along the chord, N. */
  chord: number;
  /** Force along the normal, N. */
  normal: number;
  /** The circulation's lift, N (positive turns the relative wind from chord toward normal). */
  lift: number;
  /** The drag's coefficient D, N s/m: the drag is -D (u, v). */
  drag: number;
  /** The pitch damping torque about the span, N m. */
  torque: number;
  /** Angle of attack, rad: atan(v / u), in [-pi/2, pi/2] (the chord is symmetric fore and aft). */
  angle: number;
}

/**
 * The plate law for a plate of semi-chord `a` and `span` in a fluid of `density`, moving at (`u`, `v`) relative to the
 * fluid along its chord and normal and pitching at `w` about its span; `rate` is 1 / T, the linear damping's rate, 1/s.
 */
export function plateLaw(
  c: PlateLawCoefficients,
  u: number,
  v: number,
  w: number,
  a: number,
  span: number,
  density: number,
  rate: number,
  out: PlateLawLoad,
): PlateLawLoad {
  const speed = hypot(u, v),
    sin = speed > 0 ? v / speed : 0,
    cos = speed > 0 ? u / speed : 0,
    rhoSpan = density * span;
  const drag = a * rhoSpan * speed * (c.edgeDrag * cos * cos + c.faceDrag * sin * sin);
  const lift = rhoSpan * (-2 * c.translationalLift * a * u * sin + 2 * c.rotationalLift * a * a * w);
  out.chord = -lift * v - drag * u;
  out.normal = lift * u - drag * v;
  out.lift = speed > 0 ? lift * speed : 0;
  out.drag = drag;
  out.torque = -Math.PI * rhoSpan * a * a * a * a * (c.spinDragLinear * rate + c.spinDragQuadratic * Math.abs(w)) * w;
  out.angle = u !== 0 ? atan(v / u) : v === 0 ? 0 : v > 0 ? Math.PI / 2 : -Math.PI / 2;
  return out;
}
