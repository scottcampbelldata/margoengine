// The Magic Formula 6.1 tyre (Besselink, Schmeitz and Pacejka 2010, appendix; Pacejka, "Tyre and Vehicle Dynamics", 3rd ed. 2012,
// section 4.3.2): the high-fidelity tier behind a vehicle's `tyre` option. Over `pacejkaTyre` (the 1992 sine form) it adds the
// load dependence of every factor through dfz = (Fz - Fz0) / Fz0, the inflation pressure through dpi = (pi - pi0) / pi0, camber
// (an explicit camber stiffness, equations 12 to 14 of the paper), the combined-slip weighting functions G_x_alpha and G_y_kappa with
// the kappa-induced side force S_Vy_kappa, the self-aligning moment (pneumatic trail and residual moment), the rolling resistance
// moment (equation 16) and the relaxation lengths sigma = K / c (equations 17 to 20), which a vehicle uses for the transient slip.
// Clean room from the published equations. Turn slip (zeta = 1), the lambda scaling factors (1) and the overturning moment are left
// out; the vehicle has no use for them.
//
// Coefficients are named and signed as in a TNO tyre property file (ISO axes: a positive slip angle gives a negative ISO side force),
// so a published set can be pasted in. The model returns forces in the `TyreModel` convention: `lateral` positive for a positive
// slip angle (the ISO side force negated). The defaults are NOT a measured tyre: they are the fast tier's own curves re-expressed in
// MF 6.1 terms (docs/limits.md "Magic Formula 6.1 tyre"), with Michelin's load and pressure exponents for rolling resistance
// (quoted in the paper, equation 15).

import { MargoError } from '@margoengine/math/errors';
import { atan, cos, exp, hypot, pow, sin } from '@margoengine/math/pinned';
import type { TyreForces, TyreModel, TyreRelaxation, TyreSample } from './tyres.js';

/** The MF 6.1 coefficients this model reads, named as in a tyre property file. Any not given take the documented default. */
export interface MagicFormulaCoefficients {
  // Longitudinal, pure slip.
  pCx1: number;
  pDx1: number;
  pDx2: number;
  pDx3: number;
  pEx1: number;
  pEx2: number;
  pEx3: number;
  pEx4: number;
  pKx1: number;
  pKx2: number;
  pKx3: number;
  pHx1: number;
  pHx2: number;
  pVx1: number;
  pVx2: number;
  ppx1: number;
  ppx2: number;
  ppx3: number;
  ppx4: number;
  // Longitudinal, combined slip.
  rBx1: number;
  rBx2: number;
  rBx3: number;
  rCx1: number;
  rEx1: number;
  rEx2: number;
  rHx1: number;
  // Lateral, pure slip.
  pCy1: number;
  pDy1: number;
  pDy2: number;
  pDy3: number;
  pEy1: number;
  pEy2: number;
  pEy3: number;
  pEy4: number;
  pEy5: number;
  pKy1: number;
  pKy2: number;
  pKy3: number;
  pKy4: number;
  pKy5: number;
  pKy6: number;
  pKy7: number;
  pHy1: number;
  pHy2: number;
  pVy1: number;
  pVy2: number;
  pVy3: number;
  pVy4: number;
  ppy1: number;
  ppy2: number;
  ppy3: number;
  ppy4: number;
  ppy5: number;
  // Lateral, combined slip.
  rBy1: number;
  rBy2: number;
  rBy3: number;
  rBy4: number;
  rCy1: number;
  rEy1: number;
  rEy2: number;
  rHy1: number;
  rHy2: number;
  rVy1: number;
  rVy2: number;
  rVy3: number;
  rVy4: number;
  rVy5: number;
  rVy6: number;
  // Aligning moment.
  qBz1: number;
  qBz2: number;
  qBz3: number;
  qBz4: number;
  qBz5: number;
  qBz9: number;
  qBz10: number;
  qCz1: number;
  qDz1: number;
  qDz2: number;
  qDz3: number;
  qDz4: number;
  qDz6: number;
  qDz7: number;
  qDz8: number;
  qDz9: number;
  qDz10: number;
  qDz11: number;
  qEz1: number;
  qEz2: number;
  qEz3: number;
  qEz4: number;
  qEz5: number;
  qHz1: number;
  qHz2: number;
  qHz3: number;
  qHz4: number;
  ppz1: number;
  ppz2: number;
  ssz1: number;
  ssz2: number;
  ssz3: number;
  ssz4: number;
  // Rolling resistance.
  qsy1: number;
  qsy2: number;
  qsy3: number;
  qsy4: number;
  qsy5: number;
  qsy6: number;
  qsy7: number;
  qsy8: number;
  // Relaxation: the overall stiffness of the tyre at the contact (equations 17 and 18).
  pcfx1: number;
  pcfx2: number;
  pcfx3: number;
  pcfy1: number;
  pcfy2: number;
  pcfy3: number;
}

/** Options of {@link magicFormulaTyre}. */
export interface MagicFormulaOptions {
  /** Coefficients over the defaults (see {@link magicFormulaDefaults}). */
  coefficients?: Partial<MagicFormulaCoefficients>;
  /** Nominal load Fz0 the set was fitted at, newtons (FNOMIN; default 4000). */
  nominalLoad?: number;
  /** Unloaded radius R0, metres (UNLOADED_RADIUS; default 0.3). */
  radius?: number;
  /** Reference speed V0 of the rolling resistance, metres a second (LONGVL; default 16.7, 60 km/h). */
  referenceSpeed?: number;
  /** Nominal inflation pressure pi0, pascals (NOMPRES; default 220,000). */
  nominalPressure?: number;
  /** Inflation pressure pi, pascals (INFLPRES; default the nominal pressure). */
  pressure?: number;
  /** Longitudinal stiffness cx0 at the contact, newtons a metre (LONGITUDINAL_STIFFNESS; default 400,000). */
  longitudinalStiffness?: number;
  /** Lateral stiffness cy0 at the contact, newtons a metre (LATERAL_STIFFNESS; default 104,000). */
  lateralStiffness?: number;
  /** Use the combined-slip weighting functions (default true); false gives each force its pure-slip curve. */
  combined?: boolean;
}

/**
 * The default coefficients: not a measured tyre. They are the fast tier `pacejkaTyre()`'s curves at its nominal load (longitudinal
 * B 12, C 1.9, D 1.1, E 0.9; lateral C 1.3, D 1.0, E -0.8 with a cornering stiffness of 11.7 Fz0 a radian), its load sensitivity of
 * 0.1, a camber stiffness of a twelfth of the cornering stiffness, combined-slip, trail and residual-moment factors of a typical
 * passenger tyre's order, a rolling resistance coefficient of 0.01 with Michelin's exponents 0.85 on load and -0.4 on pressure, and
 * relaxation lengths of 0.25 m and 0.45 m at the nominal load. Every one not listed here is 0.
 */
export const magicFormulaDefaults: Readonly<MagicFormulaCoefficients> = Object.freeze({
  pCx1: 1.9,
  pDx1: 1.1,
  pDx2: -0.11,
  pDx3: 0,
  pEx1: 0.9,
  pEx2: 0,
  pEx3: 0,
  pEx4: 0,
  pKx1: 25.08,
  pKx2: -2.508,
  pKx3: 0,
  pHx1: 0,
  pHx2: 0,
  pVx1: 0,
  pVx2: 0,
  ppx1: 0,
  ppx2: 0,
  ppx3: 0,
  ppx4: 0,
  rBx1: 12,
  rBx2: 10,
  rBx3: 0,
  rCx1: 1,
  rEx1: 0,
  rEx2: 0,
  rHx1: 0,
  pCy1: 1.3,
  pDy1: 1.0,
  pDy2: -0.1,
  pDy3: 0,
  pEy1: -0.8,
  pEy2: 0,
  pEy3: 0,
  pEy4: 0,
  pEy5: 0,
  pKy1: -14.625,
  pKy2: 2,
  pKy3: 0,
  pKy4: 2,
  pKy5: 0,
  pKy6: -0.975,
  pKy7: 0,
  pHy1: 0,
  pHy2: 0,
  pVy1: 0,
  pVy2: 0,
  pVy3: 0,
  pVy4: 0,
  ppy1: 0,
  ppy2: 0,
  ppy3: 0,
  ppy4: 0,
  ppy5: 0,
  rBy1: 10,
  rBy2: 8,
  rBy3: 0,
  rBy4: 0,
  rCy1: 1,
  rEy1: 0,
  rEy2: 0,
  rHy1: 0,
  rHy2: 0,
  rVy1: 0,
  rVy2: 0,
  rVy3: 0,
  rVy4: 0,
  rVy5: 0,
  rVy6: 0,
  qBz1: 10,
  qBz2: 0,
  qBz3: 0,
  qBz4: 0,
  qBz5: 0,
  qBz9: 10,
  qBz10: 0,
  qCz1: 1.2,
  qDz1: 0.12,
  qDz2: 0,
  qDz3: 0,
  qDz4: 0,
  qDz6: 0,
  qDz7: 0,
  qDz8: 0,
  qDz9: 0,
  qDz10: 0,
  qDz11: 0,
  qEz1: -1.5,
  qEz2: 0,
  qEz3: 0,
  qEz4: 0,
  qEz5: 0,
  qHz1: 0,
  qHz2: 0,
  qHz3: 0,
  qHz4: 0,
  ppz1: 0,
  ppz2: 0,
  ssz1: 0,
  ssz2: 0,
  ssz3: 0,
  ssz4: 0,
  qsy1: 0.01,
  qsy2: 0,
  qsy3: 0,
  qsy4: 0,
  qsy5: 0,
  qsy6: 0,
  qsy7: 0.85,
  qsy8: -0.4,
  pcfx1: 0,
  pcfx2: 0,
  pcfx3: 0,
  pcfy1: 0,
  pcfy2: 0,
  pcfy3: 0,
});

/** What {@link magicFormulaTyre} computes, ISO signs (the side force negative for a positive slip angle), for tests and tools. */
export interface MagicFormulaOutput {
  /** Longitudinal force, combined, newtons. */
  fx: number;
  /** ISO side force, combined, newtons. */
  fy: number;
  /** Self-aligning moment, newton metres. */
  mz: number;
  /** Rolling resistance moment, ISO sign (negative for forward rolling), newton metres. */
  my: number;
  /** Pure-slip forces, the combined-slip weights and the slip stiffnesses (newtons per unit slip and per radian). */
  fx0: number;
  fy0: number;
  gxa: number;
  gyk: number;
  kx: number;
  ky: number;
}

const invalid = (message: string): MargoError =>
  new MargoError('unsupported', `${message} See https://margoengine.com/errors#vehicles`);
const sign = (x: number): number => (x < 0 ? -1 : 1);
/** The Magic Formula sine curve without its peak factor. */
const curve = (B: number, C: number, E: number, x: number): number => {
  const bx = B * x;
  return sin(C * atan(bx - E * (bx - atan(bx))));
};
/** The combined-slip weighting curve of the cosine form, unnormalised. */
const weight = (B: number, C: number, E: number, x: number): number => {
  const bx = B * x;
  return cos(C * atan(bx - E * (bx - atan(bx))));
};
const EPS = 1e-9;

/**
 * Builds the MF 6.1 evaluator: one function of the slips, the load, the camber and the speed. Its forces are those of the tyre at
 * steady state; a vehicle gives it the transient slips when the model has relaxation lengths.
 */
export function magicFormula(options: MagicFormulaOptions = {}): (sample: TyreSample) => MagicFormulaOutput {
  const p: MagicFormulaCoefficients = { ...magicFormulaDefaults, ...options.coefficients },
    Fz0 = options.nominalLoad ?? 4000,
    R0 = options.radius ?? 0.3,
    V0 = options.referenceSpeed ?? 16.7,
    pi0 = options.nominalPressure ?? 220000,
    pi = options.pressure ?? pi0,
    combined = options.combined ?? true;
  for (const [key, value] of Object.entries(p))
    if (!Number.isFinite(value))
      throw invalid(`Magic Formula coefficient ${key} must be a finite number; got ${value}.`);
  for (const [name, value] of [
    ['nominalLoad', Fz0],
    ['radius', R0],
    ['referenceSpeed', V0],
    ['nominalPressure', pi0],
    ['pressure', pi],
  ] as const)
    if (!(value > 0 && Number.isFinite(value)))
      throw invalid(`Magic Formula ${name} must be a finite number above 0; got ${value}.`);
  if (!(p.pCx1 > 0 && p.pCy1 > 0 && p.pDx1 > 0 && p.pDy1 > 0))
    throw invalid('Magic Formula pCx1, pCy1, pDx1 and pDy1 must be above 0 (shape factors and peak friction).');
  const dpi = (pi - pi0) / pi0;
  return ({ slipRatio: kappa, slipAngle, load: Fz, camber = 0, speed = 0 }) => {
    const out: MagicFormulaOutput = { fx: 0, fy: 0, mz: 0, my: 0, fx0: 0, fy0: 0, gxa: 1, gyk: 1, kx: 0, ky: 0 };
    if (!(Fz > 0)) return out;
    const dfz = (Fz - Fz0) / Fz0,
      g = sin(camber), // gamma*, MF 6.1
      a = sin(slipAngle) / cos(slipAngle), // alpha* = tan(alpha)
      cosA = cos(slipAngle);

    // Longitudinal, pure slip.
    const SHx = p.pHx1 + p.pHx2 * dfz,
      kx = kappa + SHx,
      Cx = p.pCx1,
      mux = (p.pDx1 + p.pDx2 * dfz) * (1 + p.ppx3 * dpi + p.ppx4 * dpi * dpi) * (1 - p.pDx3 * g * g),
      Dx = mux * Fz,
      Ex = Math.min(1, (p.pEx1 + p.pEx2 * dfz + p.pEx3 * dfz * dfz) * (1 - p.pEx4 * sign(kx))),
      Kx = Fz * (p.pKx1 + p.pKx2 * dfz) * exp(p.pKx3 * dfz) * (1 + p.ppx1 * dpi + p.ppx2 * dpi * dpi),
      Bx = Kx / (Cx * Dx + EPS),
      SVx = Fz * (p.pVx1 + p.pVx2 * dfz),
      fx0 = Dx * curve(Bx, Cx, Ex, kx) + SVx;

    // Lateral, pure slip, at a camber of gamma (and of zero, for the aligning moment).
    const Cy = p.pCy1,
      lateral = (gs: number) => {
        const SVyg = Fz * (p.pVy3 + p.pVy4 * dfz) * gs,
          Ky =
            p.pKy1 *
            Fz0 *
            (1 + p.ppy1 * dpi) *
            (1 - p.pKy3 * Math.abs(gs)) *
            sin(p.pKy4 * atan(Fz / ((p.pKy2 + p.pKy5 * gs * gs) * (1 + p.ppy2 * dpi) * Fz0))),
          Kyg = Fz * (p.pKy6 + p.pKy7 * dfz) * (1 + p.ppy5 * dpi),
          SHy = p.pHy1 + p.pHy2 * dfz + (Kyg * gs - SVyg) / (Ky + (Ky < 0 ? -EPS : EPS)),
          SVy = Fz * (p.pVy1 + p.pVy2 * dfz) + SVyg,
          ay = a + SHy,
          muy = (p.pDy1 + p.pDy2 * dfz) * (1 + p.ppy3 * dpi + p.ppy4 * dpi * dpi) * (1 - p.pDy3 * gs * gs),
          Dy = muy * Fz,
          Ey = Math.min(1, (p.pEy1 + p.pEy2 * dfz) * (1 + p.pEy5 * gs * gs - (p.pEy3 + p.pEy4 * gs) * sign(ay))),
          By = Ky / (Cy * Dy + EPS),
          fy0 = Dy * curve(By, Cy, Ey, ay) + SVy;
        // Combined: the weight on the side force and the side force kappa induces.
        let gyk = 1,
          SVyk = 0;
        if (combined) {
          const Byk = (p.rBy1 + p.rBy4 * gs * gs) * cos(atan(p.rBy2 * (a - p.rBy3))),
            Cyk = p.rCy1,
            Eyk = Math.min(1, p.rEy1 + p.rEy2 * dfz),
            SHyk = p.rHy1 + p.rHy2 * dfz,
            DVyk = muy * Fz * (p.rVy1 + p.rVy2 * dfz + p.rVy3 * gs) * cos(atan(p.rVy4 * a));
          gyk = weight(Byk, Cyk, Eyk, kappa + SHyk) / weight(Byk, Cyk, Eyk, SHyk);
          SVyk = DVyk * sin(p.rVy5 * atan(p.rVy6 * kappa));
        }
        return { Ky, By, SHy, SVy, fy0, gyk, fy: gyk * fy0 + SVyk };
      };
    const side = lateral(g),
      level = g === 0 ? side : lateral(0);

    // Longitudinal, combined.
    let gxa = 1;
    if (combined) {
      const Bxa = (p.rBx1 + p.rBx3 * g * g) * cos(atan(p.rBx2 * kappa)),
        Cxa = p.rCx1,
        Exa = Math.min(1, p.rEx1 + p.rEx2 * dfz),
        SHxa = p.rHx1;
      gxa = weight(Bxa, Cxa, Exa, a + SHxa) / weight(Bxa, Cxa, Exa, SHxa);
    }
    const fx = gxa * fx0;

    // Aligning moment: the trail times the side force at zero camber, the residual moment and the arm of Fx.
    const Ky = side.Ky,
      SHt = p.qHz1 + p.qHz2 * dfz + (p.qHz3 + p.qHz4 * dfz) * g,
      at = a + SHt,
      ar = a + side.SHy + side.SVy / (Ky + (Ky < 0 ? -EPS : EPS)),
      ratio = combined ? (Kx / (Ky + (Ky < 0 ? -EPS : EPS))) * kappa : 0,
      // Pure slip: alpha_t,eq = alpha_t (equation 79); combined: equation 80, the tangent of alpha_t with kappa's share.
      tan = (x: number): number => sin(x) / cos(x),
      ateq = combined ? atan(hypot(tan(at), ratio)) * sign(at) : at,
      areq = combined ? atan(hypot(tan(ar), ratio)) * sign(ar) : ar,
      Bt = (p.qBz1 + p.qBz2 * dfz + p.qBz3 * dfz * dfz) * (1 + p.qBz4 * g + p.qBz5 * Math.abs(g)),
      Ct = p.qCz1,
      Dt = Fz * (R0 / Fz0) * (p.qDz1 + p.qDz2 * dfz) * (1 - p.ppz1 * dpi) * (1 + p.qDz3 * Math.abs(g) + p.qDz4 * g * g),
      Et = Math.min(
        1,
        (p.qEz1 + p.qEz2 * dfz + p.qEz3 * dfz * dfz) * (1 + (p.qEz4 + p.qEz5 * g) * (2 / Math.PI) * atan(Bt * Ct * at)),
      ),
      trail = Dt * weight(Bt, Ct, Et, ateq) * cosA,
      Br = p.qBz9 + p.qBz10 * side.By * Cy,
      Dr =
        Fz *
        R0 *
        (p.qDz6 +
          p.qDz7 * dfz +
          ((p.qDz8 + p.qDz9 * dfz) * (1 - p.ppz2 * dpi) + (p.qDz10 + p.qDz11 * dfz) * Math.abs(g)) * g) *
        cosA,
      mzr = Dr * cos(atan(Br * areq)),
      s = R0 * (p.ssz1 + p.ssz2 * (side.fy / Fz0) + (p.ssz3 + p.ssz4 * dfz) * g),
      mz = -trail * level.gyk * level.fy0 + mzr + s * fx;

    // Rolling resistance moment (equation 16 with the camber terms of the appendix), opposing forward rolling.
    const vr = speed / V0,
      my =
        -R0 *
        Fz0 *
        (p.qsy1 +
          p.qsy2 * (fx / Fz0) +
          p.qsy3 * Math.abs(vr) +
          p.qsy4 * vr * vr * vr * vr +
          (p.qsy5 + p.qsy6 * (Fz / Fz0)) * g * g) *
        pow(Fz / Fz0, p.qsy7) *
        pow(pi / pi0, p.qsy8);

    out.fx = fx;
    out.fy = side.fy;
    out.mz = mz;
    out.my = my;
    out.fx0 = fx0;
    out.fy0 = side.fy0;
    out.gxa = gxa;
    out.gyk = side.gyk;
    out.kx = Kx;
    out.ky = Ky;
    return out;
  };
}

/**
 * The Magic Formula 6.1 tyre as a `TyreModel` (the high-fidelity tier; `pacejkaTyre` is the fast one and a vehicle with no tyre
 * model uses the friction circle of `frictionSlip`). `lateral` is the ISO side force negated, so it is positive for a positive slip
 * angle as every `TyreModel` is; `rollingResistance` is the moment that opposes rolling. Its relaxation lengths are K_x / c_x and
 * K_y / c_y (Besselink et al. 2010, equations 17 to 20).
 * @throws MargoError `unsupported` for a coefficient that is not finite, a nominal load, radius, speed or pressure that is not a
 * finite number above 0, or stiffnesses cx0 and cy0 that are not.
 */
export function magicFormulaTyre(options: MagicFormulaOptions = {}): TyreModel {
  const evaluate = magicFormula(options),
    p: MagicFormulaCoefficients = { ...magicFormulaDefaults, ...options.coefficients },
    Fz0 = options.nominalLoad ?? 4000,
    pi0 = options.nominalPressure ?? 220000,
    dpi = ((options.pressure ?? pi0) - pi0) / pi0,
    cx0 = options.longitudinalStiffness ?? 400000,
    cy0 = options.lateralStiffness ?? 104000;
  for (const [name, value] of [
    ['longitudinalStiffness', cx0],
    ['lateralStiffness', cy0],
  ] as const)
    if (!(value > 0 && Number.isFinite(value)))
      throw invalid(`Magic Formula ${name} must be a finite number above 0; got ${value}.`);
  return {
    forces(sample): TyreForces {
      const r = evaluate(sample);
      return { longitudinal: r.fx, lateral: 0 - r.fy, aligningMoment: r.mz, rollingResistance: 0 - r.my };
    },
    relaxationLength(sample): TyreRelaxation {
      const r = evaluate({ ...sample, slipRatio: 0, slipAngle: 0 }),
        dfz = (sample.load - Fz0) / Fz0,
        cx = cx0 * (1 + p.pcfx1 * dfz + p.pcfx2 * dfz * dfz) * (1 + p.pcfx3 * dpi),
        cy = cy0 * (1 + p.pcfy1 * dfz + p.pcfy2 * dfz * dfz) * (1 + p.pcfy3 * dpi);
      if (!(sample.load > 0) || !(cx > 0) || !(cy > 0)) return { longitudinal: 0, lateral: 0 };
      return { longitudinal: Math.abs(r.kx) / cx, lateral: Math.abs(r.ky) / cy };
    },
  };
}
