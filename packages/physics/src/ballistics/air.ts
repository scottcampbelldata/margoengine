// Moist air as a firing point measures it (BREAK-04): the density of air with water vapour by the CIPM-2007 formula,
// and the share of water vapour a relative humidity gives.
//
//   rho = p M_a / (Z R T) (1 - x_v (1 - M_v / M_a))
//
// with x_v the mole fraction of water vapour, h f(p, t) p_sv(T) / p, p_sv the saturation vapour pressure over water
// (Davis 1992) and f the enhancement factor, and Z the compressibility factor of moist air. Source (docs/clean-room.md,
// "Ballistics"): A. Picard, R. S. Davis, M. Glaser and K. Fujii, "Revised formula for the density of moist air
// (CIPM-2007)", Metrologia 45 (2008) 149-155, equations (1), (A1.1) to (A1.4) and (A2.1), with its constants; the
// formula is fitted for 600 to 1,100 hPa and 15 to 27 degC and holds Z to 1e-4 well outside it, far under the scatter
// of any drag coefficient. Carbon dioxide is taken at 400 umol/mol, the paper's reference value.
import { exp } from '@margoengine/math/pinned';

/** The molar gas constant, J/(mol K) (CODATA 2006, as CIPM-2007 takes it). */
const R = 8.314472;
/** Molar masses of dry air at 400 umol/mol of CO2 and of water, kg/mol. */
const MA = 28.96546e-3,
  MV = 18.01528e-3;
/** 1 - M_v / M_a: how much lighter a mole of vapour is than a mole of dry air, as a share. */
export const VAPOUR_LIGHTNESS = 1 - MV / MA;

/**
 * The mole fraction of water vapour in air at pressure `pressure` Pa and temperature `temperature` K with relative
 * humidity `humidity` (0 dry to 1 saturated): h f(p, t) p_sv(T) / p (CIPM-2007, A1.1 to A1.3).
 */
export function vapourFraction(pressure: number, temperature: number, humidity: number): number {
  if (humidity === 0) return 0;
  const T = temperature,
    t = T - 273.15;
  const saturation = exp(1.2378847e-5 * T * T - 1.9121316e-2 * T + 33.93711047 - 6.3431645e3 / T);
  const enhancement = 1.00062 + 3.14e-8 * pressure + 5.6e-7 * t * t;
  return (humidity * enhancement * saturation) / pressure;
}

/**
 * Density of moist air, kg/m^3, at pressure `pressure` Pa and temperature `temperature` K with a mole fraction of water
 * vapour `vapour` (from `vapourFraction`; 0 for dry air): the CIPM-2007 formula with its compressibility factor.
 */
export function moistAirDensity(pressure: number, temperature: number, vapour: number): number {
  const p = pressure,
    T = temperature,
    t = T - 273.15,
    x = vapour;
  const z =
    1 -
    (p / T) *
      (1.58123e-6 -
        2.9331e-8 * t +
        1.1043e-10 * t * t +
        (5.707e-6 - 2.051e-8 * t) * x +
        (1.9898e-4 - 2.376e-6 * t) * x * x) +
    ((p * p) / (T * T)) * (1.83e-11 - 0.765e-8 * x * x);
  return ((p * MA) / (z * R * T)) * (1 - x * VAPOUR_LIGHTNESS);
}
