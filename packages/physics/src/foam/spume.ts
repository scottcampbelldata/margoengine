import { exp, ln, pow } from '@margoengine/math/pinned';

const LN10 = 2.302585092994046;
const R80_FACTOR = 0.518;
const R80_EXPONENT = 0.976;
const MAX_FORMATION_RADIUS = 500;
const MAX_WIND = 32.5;
const MAX_R80 = R80_FACTOR * pow(MAX_FORMATION_RADIUS, R80_EXPONENT);

export const MAX_GONG_RADIUS_80 = 20;

// Smith et al. (1993), as reproduced in Andreas (1998), appendix A.
// Andreas Eq. 2.5 adopts Large & Pond's neutral 10 m drag, then his A5
// converts to the 14 m wind used by the Smith amplitude coefficients.
function smithFlux(u10: number, r80: number): number {
  const drag = u10 <= 11 ? 1.2e-3 : (0.49 + 0.065 * u10) * 1e-3;
  const u14 = u10 + (u10 * Math.sqrt(drag) * ln(1.4)) / 0.4;
  const fine = ln(r80 / 2.1);
  const coarse = ln(r80 / 9.2);
  const a1 = LN10 * (0.0676 * u14 + 2.43);
  const a2 = LN10 * (0.959 * Math.sqrt(u14) - 1.476);
  return exp(a1 - 3.1 * fine * fine) + exp(a2 - 3.3 * coarse * coarse);
}

// Andreas (1998) Eqs. 3.5 and 3.8. Anchor each segment at its lower
// endpoint so the extrapolation is continuous in *r80* at 10, 37.5 and 100 μm.
function modifiedSmithFlux(u10: number, r80: number): number {
  if (u10 === 0) return 0;
  if (r80 <= 10) return 3.5 * smithFlux(u10, r80);
  const at10 = 3.5 * smithFlux(u10, 10);
  if (r80 <= 37.5) return at10 * (10 / r80);
  const at375 = at10 * (10 / 37.5);
  if (r80 <= 100) return at375 * pow(37.5 / r80, 2.8);
  return at375 * pow(37.5 / 100, 2.8) * pow(100 / r80, 8);
}

/**
 * Original composite spectrum of Andreas (1998), for an open sea at neutral
 * 10 m wind speed in m/s. Returns droplets m⁻² s⁻¹ μm⁻¹ of formation radius
 * r0 for r0 from 2 to 500 μm and U10 from 0 to 32.5 m/s.
 * Unsupported or nonfinite inputs have no estimate.
 */
export function andreasSprayFlux(u10: number, r0: number): number | undefined {
  if (!(u10 >= 0 && u10 <= MAX_WIND && r0 >= 2 && r0 <= MAX_FORMATION_RADIUS)) return undefined;
  const r80 = R80_FACTOR * pow(r0, R80_EXPONENT);
  // Eq. 3.4's radius transform and the Jacobian in Eqs. 3.6–3.7.
  const derivative = R80_FACTOR * R80_EXPONENT * pow(r0, R80_EXPONENT - 1);
  return modifiedSmithFlux(u10, r80) * derivative;
}

/**
 * Large spray contribution per micrometre of radius at 80% RH, in
 * droplets m⁻² s⁻¹ μm⁻¹. Use the Gong whitecap spectrum for r80 ≤ 20 μm
 * instead. Troitskaya bag breakup counts are a diagnostic of production
 * events and do not add to this composite droplet flux.
 * Unsupported or nonfinite inputs have no estimate.
 */
export function spumeFlux(u10: number, r80: number): number | undefined {
  if (!(u10 >= 0 && u10 <= MAX_WIND && r80 > 0 && r80 <= MAX_R80)) return undefined;
  return r80 > MAX_GONG_RADIUS_80 ? modifiedSmithFlux(u10, r80) : 0;
}
