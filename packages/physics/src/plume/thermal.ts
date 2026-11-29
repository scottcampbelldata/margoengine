// The thermal an explosion's heat lifts (FIRE-03): an instantaneous buoyant release rising, entraining and stopping in
// stable air, as Morton, Taylor and Turner (1956) model it, with the light cloud's own small inertia (Escudier and Maxworthy
// 1973) and its slower entrainment (Ricou and Spalding 1961; Morton 1965). Nothing is fitted to measured clouds: the
// entrainment is Scorer's laboratory 0.25 (1957), the added mass a sphere's 1/2, the heat FIRE-05's air share.
//
// State, per thermal (air-equivalent volumes, so masses are volumes of ambient air):
//   y      the cloud's centre height, m
//   m      its mass as a volume of ambient air, m^3 (its volume V = m + F / g)
//   P      its vertical momentum over the air's density, (m + k V) w, m^4/s
//   F      its buoyancy, V g', m^4/s^2 (B = g Q / (rho_a c_p T_a) at the start)
//   x, z   its centre across the ground, m
//   Px, Pz its horizontal momentum over the air's density, m^4/s
//   top    the highest the centre has been, m, and the visible radius, m: the cloud as seen
// dm/dt = 4 pi alpha b^2 |w| sqrt(rho / rho_a);  dP/dt = F;  dF/dt = -N^2 V w;  the horizontal momentum gains the wind's
// with the air it entrains. Once its rise stops, the cloud is a passive puff the air's turbulence keeps spreading, as
// Church (1969) saw his clouds' tops still climbing past two minutes: its visible radius grows at Richardson's
// inertial-range rate db/dt = (epsilon b)^(1/3) whenever that outruns the thermal's own growth, and its centre stays at
// the highest it rose (the thermal's settling back is not seen). epsilon, the turbulence's dissipation rate, defaults to
// 1e-3 m^2/s^3, calibrated on Church's 13 June shots and held out on the 10 others.
import type { Vec3 } from '@margoengine/math';
import { exp, pow } from '@margoengine/math/pinned';
import { plumeError } from './errors.js';

const R_AIR = 287.05,
  C_P = 1005;

/** The air a thermal rises through. */
export interface PlumeAir {
  /** Temperature at height 0, K (default 288.15, sea level's). */
  readonly seaLevelTemperature?: number;
  /** Pressure at height 0, Pa (default 101,325, sea level's; give a high site's own with its heights from the ground). */
  readonly seaLevelPressure?: number;
  /** How fast the temperature falls with height to the tropopause, K/m (default 0.0065, the standard atmosphere's). */
  readonly lapseRate?: number;
  /** The tropopause's height, m, above which the air is isothermal (default 11,000). */
  readonly tropopause?: number;
  /** The wind, m/s: one vector, or a function of height (default still). */
  readonly wind?: Vec3 | ((height: number) => Vec3);
  /** Gravity, m/s^2 (default 9.80665). */
  readonly gravity?: number;
  /** The air's turbulent dissipation rate, m^2/s^3, that spreads the cloud once it stops rising (default 1e-3). */
  readonly turbulence?: number;
}

/** How a thermal entrains. */
export interface ThermalOptions {
  /** The entrainment coefficient: the cloud's radius grows by this much per unit rise (default 0.25, Scorer 1957). */
  readonly entrainment?: number;
  /** The added mass of the air the cloud pushes aside, as a share of its volume (default 0.5, a sphere's). */
  readonly addedMass?: number;
}

/** Words of a thermal's state: y, m, P, F, x, z, Px, Pz, then the seen cloud's centre height and radius. */
export const THERMAL_STATE = 10;
/** The words the equations step: the rest is the seen cloud. */
const ODE = 8;

/** The air at `height` m: its temperature K, pressure Pa and N^2 s^-2. */
export function airAt(height: number, air: PlumeAir = {}): { temperature: number; pressure: number; n2: number } {
  const T0 = air.seaLevelTemperature ?? 288.15,
    p0 = air.seaLevelPressure ?? 101325,
    lapse = air.lapseRate ?? 0.0065,
    top = air.tropopause ?? 11000,
    g = air.gravity ?? 9.80665;
  const h = Math.min(height, top);
  const T = T0 - lapse * h;
  // Barometric: p = p0 (T / T0)^(g / (R lapse)) under a lapse, exponential where isothermal.
  let p = Math.abs(lapse) > 1e-12 ? p0 * pow(T / T0, g / (R_AIR * lapse)) : p0 * exp((-g * h) / (R_AIR * T0));
  if (height > top) p *= exp((-g * (height - top)) / (R_AIR * T));
  const dTdz = height > top ? 0 : -lapse;
  return { temperature: T, pressure: p, n2: (g / T) * (dTdz + g / C_P) };
}

function windAt(air: PlumeAir, height: number): Vec3 {
  const w = air.wind;
  if (!w) return [0, 0, 0];
  return typeof w === 'function' ? w(height) : w;
}

function check(air: PlumeAir, options: ThermalOptions): void {
  const T0 = air.seaLevelTemperature ?? 288.15,
    p0 = air.seaLevelPressure ?? 101325,
    lapse = air.lapseRate ?? 0.0065,
    g = air.gravity ?? 9.80665,
    a = options.entrainment ?? 0.25,
    k = options.addedMass ?? 0.5;
  if (!(T0 > 150 && T0 < 350 && p0 > 1e4 && p0 < 2e5 && Number.isFinite(lapse) && Math.abs(lapse) < 0.1))
    throw plumeError(
      `Give sea-level air from 150 to 350 K and 10 to 200 kPa, and a lapse rate under 0.1 K/m either way (a surface inversion warms upward); got ${T0} K, ${p0} Pa, ${lapse} K/m.`,
    );
  if (!(g > 0 && g < 100)) throw plumeError(`Gravity must be above 0 and under 100 m/s^2; got ${g}.`);
  const eps = air.turbulence ?? 1e-3;
  if (!(eps >= 0 && eps <= 1))
    throw plumeError(
      `Give a turbulent dissipation rate from 0 to 1 m^2/s^3 (still night air about 1e-4, a windy day 1e-2); got ${eps}.`,
    );
  if (!(a > 0 && a < 1 && k >= 0 && k <= 2))
    throw plumeError(`Pass an entrainment from 0 to 1 and an added mass from 0 to 2; got ${a} and ${k}.`);
}

/**
 * A thermal's starting state: the heat `heat` J released at `at` (its base, m) as a cloud of the fireball's radius `radius`
 * m sitting on it, its buoyancy B = g Q / (rho_a c_p T_a) and its mass the air its volume would hold less B / g (at most
 * 19/20 of the volume lighter than the air).
 */
export function thermalStart(heat: number, radius: number, at: Vec3, air: PlumeAir = {}): Float64Array {
  if (!(Number.isFinite(heat) && heat > 0 && Number.isFinite(radius) && radius > 0))
    throw plumeError(`A thermal needs heat above 0 J and a radius above 0 m; got ${heat} J and ${radius} m.`);
  if (!at.every(Number.isFinite)) throw plumeError(`Give the release as three finite numbers; got ${at}.`);
  const g = air.gravity ?? 9.80665;
  const { temperature, pressure } = airAt(at[1], air);
  const rho = pressure / (R_AIR * temperature);
  const B = (g * heat) / (rho * C_P * temperature);
  const V = (4 / 3) * Math.PI * radius * radius * radius;
  const m = Math.max(V - B / g, 0.05 * V);
  const s = new Float64Array(THERMAL_STATE);
  s[0] = at[1] + pow((3 * (m + B / g)) / (4 * Math.PI), 1 / 3);
  s[1] = m;
  s[2] = 0;
  s[3] = B;
  s[4] = at[0];
  s[5] = at[2];
  s[8] = s[0];
  s[9] = pow((3 * (m + B / g)) / (4 * Math.PI), 1 / 3);
  return s;
}

/** The cloud's volume, radius, vertical speed and temperature, K, from its state. */
export function thermalShape(
  s: ArrayLike<number>,
  air: PlumeAir = {},
  options: ThermalOptions = {},
): { volume: number; radius: number; speed: number; temperature: number } {
  const g = air.gravity ?? 9.80665,
    k = options.addedMass ?? 0.5;
  const m = s[1]!,
    F = s[3]!;
  const V = Math.max(m + F / g, m);
  const r = Math.min(1, m / V);
  return {
    volume: V,
    radius: pow((3 * V) / (4 * Math.PI), 1 / 3),
    speed: s[2]! / (m + k * V),
    temperature: airAt(s[0]!, air).temperature / r,
  };
}

function derivative(s: ArrayLike<number>, air: PlumeAir, a: number, k: number, g: number, out: Float64Array): void {
  const m = s[1]!,
    F = s[3]!;
  const V = Math.max(m + F / g, m);
  const b = pow((3 * V) / (4 * Math.PI), 1 / 3);
  const inertia = m + k * V;
  const w = s[2]! / inertia;
  const r = Math.min(1, m / V);
  const entrain = 4 * Math.PI * a * b * b * Math.abs(w) * Math.sqrt(r);
  const { n2 } = airAt(s[0]!, air);
  const wind = windAt(air, s[0]!);
  out[0] = w;
  out[1] = entrain;
  out[2] = F;
  out[3] = -n2 * V * w;
  out[4] = s[6]! / inertia;
  out[5] = s[7]! / inertia;
  out[6] = entrain * wind[0];
  out[7] = entrain * wind[2];
}

const K1 = new Float64Array(ODE),
  K2 = new Float64Array(ODE),
  K3 = new Float64Array(ODE),
  K4 = new Float64Array(ODE),
  TMP = new Float64Array(ODE);

/**
 * Advances a thermal's state `s` by `h` s, in place: its equations by one fourth-order Runge-Kutta step, then the seen
 * cloud, its centre at the highest the thermal has risen and its radius the larger of the thermal's and the turbulence's
 * spread of the puff.
 */
export function thermalStep(s: Float64Array, h: number, air: PlumeAir = {}, options: ThermalOptions = {}): void {
  if (!(h > 0)) return;
  const a = options.entrainment ?? 0.25,
    k = options.addedMass ?? 0.5,
    g = air.gravity ?? 9.80665,
    eps = air.turbulence ?? 1e-3;
  derivative(s, air, a, k, g, K1);
  for (let i = 0; i < ODE; i++) TMP[i] = s[i]! + (h / 2) * K1[i]!;
  derivative(TMP, air, a, k, g, K2);
  for (let i = 0; i < ODE; i++) TMP[i] = s[i]! + (h / 2) * K2[i]!;
  derivative(TMP, air, a, k, g, K3);
  for (let i = 0; i < ODE; i++) TMP[i] = s[i]! + h * K3[i]!;
  derivative(TMP, air, a, k, g, K4);
  for (let i = 0; i < ODE; i++) s[i] = s[i]! + (h / 6) * (K1[i]! + 2 * K2[i]! + 2 * K3[i]! + K4[i]!);
  const m = s[1]!,
    V = Math.max(m + s[3]! / g, m);
  const b = pow((3 * V) / (4 * Math.PI), 1 / 3);
  s[8] = Math.max(s[8]!, s[0]!);
  const seen = Math.max(s[9]!, b);
  s[9] = Math.max(b, s[9]! + h * pow(eps * seen, 1 / 3));
}

/** The thermal's own step, s: a binary fraction, so its clock lands on whole seconds exactly. */
export const THERMAL_STEP = 1 / 64;

/**
 * The cloud of `heat` J released at `at` (m) as a cloud of radius `radius` m, `seconds` s later: its centre and radius as
 * seen, its top, and its thermal's vertical speed and mean temperature.
 * @throws MargoError (`unsupported`) for heat, radius, time or air out of range.
 */
export function thermalRise(
  heat: number,
  radius: number,
  seconds: number,
  at: Vec3 = [0, 0, 0],
  air: PlumeAir = {},
  options: ThermalOptions = {},
): { centre: Vec3; radius: number; top: number; speed: number; temperature: number } {
  check(air, options);
  if (!(Number.isFinite(seconds) && seconds >= 0 && seconds <= 7200))
    throw plumeError(`Give a time from 0 to 7,200 s; got ${seconds}.`);
  const s = thermalStart(heat, radius, at, air);
  const n = Math.floor(seconds / THERMAL_STEP);
  for (let i = 0; i < n; i++) thermalStep(s, THERMAL_STEP, air, options);
  thermalStep(s, seconds - n * THERMAL_STEP, air, options);
  const shape = thermalShape(s, air, options);
  return {
    centre: [s[4]!, s[8]!, s[5]!],
    radius: s[9]!,
    top: s[8]! + s[9]!,
    speed: shape.speed,
    temperature: shape.temperature,
  };
}

/** Checks a plume's air and options, with the fix in the message. */
export function checkPlume(air: PlumeAir, options: ThermalOptions): void {
  check(air, options);
}
