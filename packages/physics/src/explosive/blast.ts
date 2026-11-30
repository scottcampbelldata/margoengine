// Blast loading (FIRE-04): the air blast of an explosion and what it does to the bodies it reaches. Kingery and Bulmash's
// (1984) surface-burst curves (the standard of UFC 3-340-02 and the JRC): peak overpressure, positive impulse, positive
// duration, arrival and normal reflection against scaled distance Z = r / W^(1/3) (W kg of TNT), in Swisdak's fits from
// Z 0.2 and the charted curves below it to the charge, scaled to the air's pressure and temperature by Sachs's factors; a
// modified Friedlander waveform whose decay gives that impulse. A charge at or under the ground blasts as a free-air one of
// twice its air energy (its image in the ground), which the surface-burst curves take at 1/1.8 of that (a surface burst
// blasting as a free-air one of 1.8 times its mass).
//
// Sources (docs/clean-room.md): Swisdak's simplified Kingery airblast fits as the DDESB Blast Effects Computer manual (TP 20,
// 2018) prints them in SI; the JRC's renderings of Kingery and Bulmash's curves and its ground-burst factor (Karlos and
// Solomos 2013, section 2.4 and Figure 14); S. R. Ford et al., Bull. Seismol. Soc. Am. 104(2), 2014, through Sonder et al.'s
// eq 9 and Table 6, for the field-measured surface-burst impulse that checks the curves; the Rankine-Hugoniot relations of
// a perfect gas (oblique two-shock theory, scaled by the curves' real-air normal reflection), as in Glasstone and Dolan,
// "The Effects of Nuclear Weapons" (1977), chapter 3, restated from compressible-flow textbooks.
import type { Vec3 } from '@margoengine/math';
import { atan, atan2, cos, exp, ln, pow, sin } from '@margoengine/math/pinned';
import { invalidExplosive } from './errors.js';

/** Joules in a kilogram of TNT. */
const TNT = 4.184e6;
/** The reference atmosphere of the laws: 101,325 Pa and 288.15 K. */
const P0 = 101325,
  T0 = 288.15;
/** Air's ratio of specific heats and gas constant. */
const GAMMA = 1.4,
  R_AIR = 287.05;
/**
 * Kingery and Bulmash's (1984) air blast of a hemispherical TNT surface burst, in M. M. Swisdak's simplified fits ("Simplified
 * Kingery airblast calculations", 1994) as the DDESB Blast Effects Computer manual gives them in SI (DDESB TP 20, 2018,
 * eq 2-22 and Tables 2-3 to 2-7, read from the page images): for each range of scaled distance Z (m kg^-1/3, of the
 * charge's TNT), y = exp(A + B ln Z + C ln^2 Z + ...). Arrival and duration in ms kg^-1/3, overpressures in kPa, impulse in
 * kPa ms kg^-1/3.
 */
type Fit = readonly (readonly [number, number, readonly number[]])[];
const KB_ARRIVAL: Fit = [
  [0.06, 1.5, [-0.76102, 1.80448, 0.13258, -0.04187, -0.03617, -0.00862]],
  [1.5, 40, [-0.7402, 1.66382, 0.45234, -0.36834, 0.09271, -0.00816]],
];
const KB_PRESSURE: Fit = [
  [0.2, 2.9, [7.2106, -2.1069, -0.3229, 0.1117, 0.0685]],
  [2.9, 23.8, [7.59345, -3.05133, 0.40908, 0.02633, -0.0127]],
  [23.8, 198.5, [6.0536, -1.4066]],
];
const KB_REFLECTED: Fit = [
  [0.06, 2, [9.00178, -2.68104, -0.54254, 0.14121, 0.15765, 0.00414, -0.0118]],
  [2, 40, [8.94402, -2.14524, -2.05822, 1.89885, -0.68439, 0.11795, -0.00818]],
];
// The normally reflected impulse (DDESB TP 20, Table 2-8, SI, eq 2-41b): 0.06 to 238 m kg^-1/3, kPa ms kg^-1/3.
const KB_REFLECTED_IMPULSE: Fit = [[0.06, 238, [6.78536, -1.34654, 0.10105, -0.01123]]];
const KB_DURATION: Fit = [
  [0.2, 1.02, [0.55208, 3.4368, -0.62621, -4.28609, -2.86846, -0.608]],
  [1.02, 2.8, [0.5525, 2.3238, -7.34364, 8.77005, -4.24959, 0.8817]],
  [2.8, 40, [-1.9141, 5.86454, -4.44451, 1.7609, -0.3434, 0.02624]],
  [40, 198.5, [0.6676, 0.4586, -0.02895]],
];
const KB_IMPULSE: Fit = [
  [0.2, 0.96, [5.52181, 1.11663, 0.59998, -0.29175, -0.087]],
  [0.96, 2.38, [5.46527, -0.3076, -1.46449, 1.36232, -0.432]],
  [2.38, 33.7, [5.27482, -0.46744, -0.25006, 0.05881, -0.00554]],
  [33.7, 396.7, [5.9826, -1.062]],
];

/** The fit at Z, its first range below and its last above. */
function fit(table: Fit, z: number): number {
  let row = table[table.length - 1]!;
  for (const r of table)
    if (z < r[1]) {
      row = r;
      break;
    }
  const l = ln(z);
  let sum = 0,
    power = 1;
  for (const c of row[2]) {
    sum += c * power;
    power *= l;
  }
  return exp(sum);
}

/**
 * Below Z = 0.2, where the fits start, the same Kingery-Bulmash curves as the JRC renders them (Karlos and Solomos 2013,
 * Figure 14, read from its pixels at 300 dpi): [Z, side-on overpressure kPa, normally reflected kPa, side-on impulse kPa ms
 * kg^-1/3], log-log between the points, held at the first (the charge's own surface, about Z 0.067).
 */
const KB_NEAR: readonly (readonly [number, number, number, number])[] = [
  [0.065, 56290, 750300, 3062],
  [0.07, 53700, 700500, 2787],
  [0.08, 47630, 595200, 2173],
  [0.09, 42780, 523400, 1903],
  [0.1, 38440, 464200, 1403],
  [0.11, 34380, 415200, 1128],
  [0.12, 31830, 376200, 966.3],
  [0.14, 26810, 310200, 709.6],
  [0.16, 22880, 259100, 546.3],
  [0.18, 18780, 218200, 408.1],
];
/** The start of Swisdak's fits, where the near table hands over. */
const NEAR = 0.2;

/** The near table's column `k` at Z, log-log, joined to the fits at Z = 0.2. */
function near(z: number, k: 1 | 2 | 3, at: number): number {
  const first = KB_NEAR[0]!;
  if (z <= first[0]) return first[k];
  for (let i = 0; i < KB_NEAR.length; i++) {
    const a = KB_NEAR[i]!;
    const b = i + 1 < KB_NEAR.length ? KB_NEAR[i + 1]! : ([NEAR, 0, 0, 0] as const);
    const y1 = i + 1 < KB_NEAR.length ? b[k] : at;
    if (z <= b[0]) return a[k] * pow(y1 / a[k], ln(z / a[0]) / ln(b[0] / a[0]));
  }
  return at;
}

/** Kingery-Bulmash side-on overpressure, kPa, at Z (past 198.5 the last fit's power law runs on). */
function kbPressure(z: number): number {
  return z < NEAR ? near(z, 1, fit(KB_PRESSURE, NEAR)) : fit(KB_PRESSURE, z);
}
/** Normally reflected overpressure, kPa: the fits to Z 40, twice the side-on past it (TP 20 eq 2-32). */
function kbReflected(z: number): number {
  if (z < NEAR) return near(z, 2, fit(KB_REFLECTED, NEAR));
  return z <= 40 ? fit(KB_REFLECTED, z) : 2 * fit(KB_PRESSURE, z);
}
/** Side-on impulse, kPa ms kg^-1/3. */
function kbImpulse(z: number): number {
  return z < NEAR ? near(z, 3, fit(KB_IMPULSE, NEAR)) : fit(KB_IMPULSE, z);
}
/**
 * Positive duration, ms kg^-1/3: the fits from Z 0.2 (held past 198.5); below 0.2, where no duration is charted, the
 * impulse over the overpressure with the pulse's shape at Z 0.2 (I / (P td) = 0.087).
 */
function kbDuration(z: number): number {
  if (z >= NEAR) return fit(KB_DURATION, Math.min(z, 198.5));
  const k = fit(KB_IMPULSE, NEAR) / (fit(KB_PRESSURE, NEAR) * fit(KB_DURATION, NEAR));
  return kbImpulse(z) / (k * kbPressure(z));
}
/** Arrival, ms kg^-1/3: the fits to Z 40, 2.2495832 Z^1.0478 to 198.5 (TP 20 eq 2-25), then at the speed of sound. */
function kbArrival(z: number): number {
  if (z <= 40) return fit(KB_ARRIVAL, Math.max(z, 0.06)) * (z < 0.06 ? z / 0.06 : 1);
  const far = (x: number) => 2.2495832 * pow(x, 1.0478);
  if (z <= 198.5) return far(z);
  return far(198.5) + ((z - 198.5) / Math.sqrt(GAMMA * R_AIR * T0)) * 1000;
}

/** Side-on peak overpressure over the ambient pressure at scaled distance Z, m kg^-1/3, of a surface burst (Kingery-Bulmash). */
export function scaledOverpressure(Z: number): number {
  return (kbPressure(Z) * 1000) / P0;
}

/** Positive-phase side-on impulse over the ambient pressure, s kg^-1/3, at scaled distance Z (Kingery-Bulmash). */
export function scaledImpulse(Z: number): number {
  return kbImpulse(Z) / P0;
}

/**
 * Positive-phase normally reflected impulse over the ambient pressure, s kg^-1/3, at scaled distance Z (Kingery-Bulmash's
 * hemispherical surface burst, Swisdak's fit as DDESB TP 20 gives it in SI, Table 2-8, held below Z 0.06).
 */
export function scaledReflectedImpulse(Z: number): number {
  // Held below the fit's first scaled distance, 0.06, as the near table holds the other curves at the charge's surface.
  return fit(KB_REFLECTED_IMPULSE, Math.max(Z, KB_REFLECTED_IMPULSE[0]![0])) / P0;
}

/** Positive-phase duration, s kg^-1/3, at scaled distance Z (Kingery-Bulmash). */
export function scaledDuration(Z: number): number {
  return kbDuration(Z) / 1000;
}

/** Shock arrival, s kg^-1/3, at scaled distance Z (Kingery-Bulmash). */
export function scaledArrival(Z: number): number {
  return kbArrival(Z) / 1000;
}

/**
 * Kingery and Bulmash's free-air (spherical) curves as UFC 3-340-02 charts them and the JRC restates them (Karlos and
 * Solomos 2013, Figure 13, read from the 300 dpi page's pixels by curve colour, each node a local log-log fit to the read
 * points, the legend box left out): [Z m kg^-1/3, side-on overpressure kPa, normally reflected kPa, side-on impulse and
 * reflected impulse kPa ms kg^-1/3, arrival and positive duration ms kg^-1/3 (the chart charts no duration below 0.12)].
 */
// Its sixth row, Z 0.12, is the first with a charted duration (freeAirDuration).
const FREE_AIR: readonly (readonly number[])[] = [
  [0.052, 49320, 631100, 2660, 82660, 0.007614, NaN],
  [0.06, 45630, 567700, 2127, 61840, 0.0087, NaN],
  [0.07, 41140, 506200, 1633, 44920, 0.01013, NaN],
  [0.08, 37120, 452400, 1240, 34470, 0.01202, NaN],
  [0.1, 30830, 368400, 777.2, 21890, 0.01569, NaN],
  [0.12, 26160, 303200, 534.6, 15700, 0.01953, 0.2274],
  [0.15, 21010, 232000, 353.9, 10240, 0.02615, 0.2086],
  [0.2, 15310, 157700, 225.8, 6203, 0.03829, 0.1886],
  [0.25, 11520, 112600, 173.5, 4207, 0.05304, 0.181],
  [0.3, 8987, 83320, 151.5, 3140, 0.06872, 0.1854],
  [0.4, 5717, 48770, 137.3, 2027, 0.1076, 0.2289],
  [0.5, 3880, 30370, 141.8, 1460, 0.1543, 0.3219],
  [0.6, 2755, 19770, 155.7, 1125, 0.2117, 0.5031],
  [0.7, 2011, 13410, 174.7, 901.9, 0.2781, 0.841],
  [0.8, 1520, 9370, 192.7, 743.5, 0.3529, 1.321],
  [1, 935.4, 5000, 173.4, 562.7, 0.52, 1.792],
  [1.2, 619.5, 2929, 148.5, 440.3, 0.7541, 1.79],
  [1.5, 375.3, 1505, 120.6, 334.4, 1.135, 1.68],
  [2, 193.2, 645.2, 92.19, 236.2, 1.969, 1.857],
  [2.5, 119.2, 346.2, 75.57, 181.3, 2.918, 2.345],
  [3, 81.73, 215, 64.34, 147, 3.976, 2.687],
  [4, 46.01, 111, 49.78, 106.9, 6.41, 3.067],
  [5, 31.3, 69.98, 40.59, 83.28, 8.974, 3.338],
  [6, 23.2, 50.48, 34.23, 68.84, 11.75, 3.556],
  [8, 15.15, 32.05, 26.16, 50.19, 16.96, 3.928],
  [10, 11.09, 23.23, 20.9, 39.75, 22.77, 4.201],
  [12, 8.727, 18.55, 17.75, 32.8, 28.35, 4.436],
  [15, 6.533, 13.33, 14.41, 25.93, 36.36, 4.738],
  [20, 4.439, 9.024, 10.76, 19.22, 51.09, 5.143],
  [25, 3.266, 6.605, 8.623, 15.23, 67.32, 5.476],
  [30, 2.528, 5.101, 7.155, 12.52, 80.88, 5.739],
  [40, 1.742, 3.502, 5.276, 9.184, 109.1, 6.148],
];

/** Free-air curve `col` at scaled distance Z: log-log between nodes, held below the first, the last segment's power past the last. */
function freeAir(col: number, Z: number): number {
  const first = FREE_AIR[0]!,
    last = FREE_AIR[FREE_AIR.length - 1]!;
  if (Z <= first[0]!) return first[col]!;
  if (Z >= last[0]!) {
    const prev = FREE_AIR[FREE_AIR.length - 2]!;
    return last[col]! * pow(Z / last[0]!, ln(last[col]! / prev[col]!) / ln(last[0]! / prev[0]!));
  }
  let i = 0;
  while (FREE_AIR[i + 1]![0]! < Z) i++;
  const a = FREE_AIR[i]!,
    b = FREE_AIR[i + 1]!;
  return a[col]! * pow(b[col]! / a[col]!, ln(Z / a[0]!) / ln(b[0]! / a[0]!));
}

/** Side-on peak overpressure over the ambient pressure at scaled distance Z, m kg^-1/3, of a free-air burst (Kingery-Bulmash). */
export function freeAirOverpressure(Z: number): number {
  return (freeAir(1, Z) * 1000) / P0;
}

/** Positive-phase side-on impulse over the ambient pressure, s kg^-1/3, of a free-air burst (Kingery-Bulmash). */
export function freeAirImpulse(Z: number): number {
  return freeAir(3, Z) / P0;
}

/** Positive-phase normally reflected impulse over the ambient pressure, s kg^-1/3, of a free-air burst (Kingery-Bulmash). */
export function freeAirReflectedImpulse(Z: number): number {
  return freeAir(4, Z) / P0;
}

/** Shock arrival, s kg^-1/3, of a free-air burst (Kingery-Bulmash; past Z 40 at the sound speed). */
export function freeAirArrival(Z: number): number {
  const last = FREE_AIR[FREE_AIR.length - 1]!;
  if (Z <= last[0]!)
    return (freeAir(5, Math.max(Z, FREE_AIR[0]![0]!)) * (Z < FREE_AIR[0]![0]! ? Z / FREE_AIR[0]![0]! : 1)) / 1000;
  return (last[5]! + ((Z - last[0]!) / Math.sqrt(GAMMA * R_AIR * T0)) * 1000) / 1000;
}

/**
 * Positive-phase duration, s kg^-1/3, of a free-air burst (Kingery-Bulmash): the chart's from Z 0.12; below it, where none
 * is charted, from the impulse and overpressure with the pulse's shape at 0.12.
 */
export function freeAirDuration(Z: number): number {
  const row = FREE_AIR[5]!;
  if (Z > row[0]!) return freeAir(6, Z) / 1000;
  // k = is / (Pso td) at Z 0.12, the pulse's shape there.
  const k = row[3]! / (row[1]! * row[6]!);
  return freeAir(3, Z) / (k * freeAir(1, Z)) / 1000;
}

/**
 * The charge a free-air equivalent energy stands for on Kingery and Bulmash's surface-burst curves: a charge on the ground
 * blasts as a free-air one of 1.7 to 1.8 times its mass (Karlos and Solomos 2013, section 2.4; 1.8 here), so the
 * free-air energy over 1.8.
 */
export const SURFACE_BURST_FACTOR = 1.8;

/** The decay alpha of a modified Friedlander wave p (1 - s) e^(-alpha s) whose integral over 0 <= s <= 1 is k (0 < k < 1). */
export function friedlanderDecay(k: number): number {
  if (!(k > 0 && k < 1)) throw invalidExplosive(`A Friedlander impulse ratio must be between 0 and 1; got ${k}.`);
  // f(alpha) = (alpha - 1 + e^-alpha) / alpha^2 falls from above 1 (alpha = -50) through 1/2 (alpha = 0) towards 0: bisect.
  // Near 0 the closed form cancels; its series 1/2 - x/6 + x^2/24 - x^3/120 is exact to rounding below 1e-3.
  const f = (x: number) =>
    Math.abs(x) < 1e-3 ? 0.5 - x / 6 + (x * x) / 24 - (x * x * x) / 120 : (x - 1 + exp(-x)) / (x * x);
  let lo = -50,
    hi = 1e6;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > k) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-13 * Math.max(1, Math.abs(mid))) break;
  }
  return (lo + hi) / 2;
}

/** The air a blast runs through. */
export interface Atmosphere {
  /** Ambient pressure, Pa (default 101,325). */
  readonly pressure?: number;
  /** Ambient temperature, K (default 288.15). */
  readonly temperature?: number;
}

/** The blast of one charge at one distance. */
export interface BlastPoint {
  /** When the shock arrives, s after the detonation. */
  readonly arrival: number;
  /** Peak side-on overpressure, Pa. */
  readonly overpressure: number;
  /** Positive-phase side-on impulse, Pa s. */
  readonly impulse: number;
  /** Positive-phase duration, s. */
  readonly duration: number;
  /** The Friedlander decay of the positive phase. */
  readonly decay: number;
  /** Normally reflected peak overpressure, Pa (Rankine-Hugoniot). */
  readonly reflected: number;
  /**
   * Positive-phase normally reflected impulse, Pa s, as Kingery and Bulmash chart it (free-air or surface-burst curves): what a
   * face square to the wave that never clears takes (`faceWave`'s `sealed`).
   */
  readonly reflectedImpulse: number;
  /** The negative phase that follows: its duration, s, its impulse, Pa s (a magnitude), and its lowest underpressure, Pa. */
  readonly negativeDuration: number;
  readonly negativeImpulse: number;
  readonly underpressure: number;
  /** The negative phase on a face square to the wave: its duration, s, impulse, Pa s (a magnitude), and depth, Pa. */
  readonly reflectedNegativeDuration: number;
  readonly reflectedNegativeImpulse: number;
  readonly reflectedUnderpressure: number;
  /** Peak dynamic (drag) pressure, Pa: the blast wind's 1/2 rho u^2 behind the shock (Rankine-Hugoniot, gamma 1.4). */
  readonly dynamic: number;
}

/**
 * The negative phase of a free-air blast against scaled distance Z (m kg^-1/3), from UFC 3-340-02's curves for spherical TNT
 * bursts at sea level as the JRC restates them (Karlos and Solomos 2013, Figure 15a, read from the page's pixels by curve
 * colour): side-on and normally reflected peak underpressure (MPa) and impulse (MPa ms kg^-1/3), log-log between the points,
 * a power of Z past the last (the last decade's slope). The chart's own negative duration is not used: its three side-on
 * curves fit no one pulse shape (Rigby et al. 2014 note their provenance is unknown); the duration is the cubic's that
 * carries the charted impulse at the charted depth, 16 i / (9 p), as Rigby et al. recommend from their wall gauges.
 */
const NEGATIVE_SIDE_ON: readonly (readonly [number, number])[] = [
  [0.06, 0.105],
  [0.6, 0.102],
  [0.7, 0.0944],
  [0.8, 0.0873],
  [0.9, 0.0817],
  [1, 0.0712],
  [1.1, 0.0617],
  [1.2, 0.0517],
  [1.35, 0.0401],
  [1.5, 0.0333],
  [1.75, 0.0251],
  [2, 0.0205],
  [2.5, 0.0155],
  [3, 0.0125],
  [3.5, 0.0107],
  [3.75, 0.01],
];
const NEGATIVE_REFLECTED: readonly (readonly [number, number])[] = [
  [0.06, 0.105],
  [0.6, 0.103],
  [0.7, 0.0994],
  [0.8, 0.0958],
  [0.9, 0.0914],
  [1, 0.0859],
  [1.1, 0.0774],
  [1.2, 0.0703],
  [1.35, 0.059],
  [1.5, 0.0515],
  [1.75, 0.041],
  [2, 0.0342],
  [2.5, 0.0263],
  [3, 0.0214],
  [3.5, 0.0182],
  [4, 0.016],
  [5, 0.013],
  [6, 0.011],
];
const NEGATIVE_IMPULSE: readonly (readonly [number, number])[] = [
  [0.06, 0.485],
  [0.3, 0.479],
  [0.4, 0.443],
  [0.5, 0.399],
  [0.6, 0.349],
  [0.7, 0.312],
  [0.8, 0.28],
  [0.9, 0.252],
  [1, 0.227],
  [1.2, 0.188],
  [1.5, 0.146],
  [2, 0.108],
  [2.5, 0.0863],
  [3, 0.0695],
  [4, 0.0534],
  [5, 0.0419],
  [6, 0.0353],
  [8, 0.0267],
  [10, 0.0217],
  [15, 0.0146],
];
const NEGATIVE_REFLECTED_IMPULSE: readonly (readonly [number, number])[] = [
  [0.06, 0.492],
  [0.3, 0.492],
  [0.4, 0.475],
  [0.5, 0.447],
  [0.6, 0.415],
  [0.7, 0.389],
  [0.8, 0.362],
  [0.9, 0.338],
  [1, 0.312],
  [1.2, 0.268],
  [1.5, 0.226],
  [2, 0.176],
  [2.5, 0.142],
  [3, 0.119],
  [4, 0.0909],
  [5, 0.0747],
  [6, 0.0635],
  [8, 0.05],
  [10, 0.0415],
  [15, 0.0297],
  [20, 0.0237],
];

/** The slope of a log-log table's last segment. */
function lastSlope(table: readonly (readonly [number, number])[]): number {
  const a = table[table.length - 2]!,
    b = table[table.length - 1]!;
  return ln(b[1] / a[1]) / ln(b[0] / a[0]);
}
const SIDE_ON_TAIL = lastSlope(NEGATIVE_SIDE_ON),
  REFLECTED_TAIL = lastSlope(NEGATIVE_REFLECTED),
  IMPULSE_TAIL = lastSlope(NEGATIVE_IMPULSE),
  REFLECTED_IMPULSE_TAIL = lastSlope(NEGATIVE_REFLECTED_IMPULSE);

/** The cubic negative phase's impulse over its depth times its length: the integral of (27/4) u (1 - u)^2. */
const CUBIC_SHARE = 9 / 16;

/**
 * A negative phase from its charted depth `p` and impulse `i` (Pa, Pa s): the cubic (Granstrom 1956) whose length makes the
 * impulse, its depth held above a vacuum `pa` (a deeper chart value keeps its impulse over a longer phase).
 */
function negativePhase(p: number, i: number, pa: number): readonly [depth: number, duration: number] {
  const depth = Math.min(p, pa);
  return [depth, i / (CUBIC_SHARE * depth)];
}

/** Log-log interpolation in a table of [x, y] points (constant before the first, `tail` power after the last). */
function loglog(table: readonly (readonly [number, number])[], x: number, tail: number): number {
  const first = table[0]!,
    last = table[table.length - 1]!;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1] * pow(x / last[0], tail);
  let i = 0;
  while (table[i + 1]![0] < x) i++;
  const [x0, y0] = table[i]!,
    [x1, y1] = table[i + 1]!;
  return y0 * pow(y1 / y0, ln(x / x0) / ln(x1 / x0));
}

/** The peak dynamic pressure behind a shock of side-on overpressure `p` in air at `ambient` Pa: 5 p^2 / (2 (p + 7 pa)). */
export function dynamicPressure(p: number, ambient = P0): number {
  return (5 * p * p) / (2 * (p + 7 * ambient));
}

/**
 * The scaled height (m kg^-1/3) of the triple point of a Mach stem, the height up to which the incident and ground-reflected
 * waves have merged into one front, for a charge at scaled height `charge` and scaled horizontal distance `range`
 * (both m kg^-1/3), from UFC 3-340-02's chart as the JRC restates it (Karlos and Solomos 2013, Figure 7c), read at scaled
 * charge heights 0.40 to 2.78 and ranges 2.4 to 7.2, interpolated linearly in both (0 where the chart has no stem yet).
 */
const TRIPLE_RANGES = [2.4, 3.2, 4.4, 6.0, 7.2] as const;
const TRIPLE: readonly (readonly [number, readonly number[]])[] = [
  [0.4, [1.72, 3.19, 5.6, 9.6, 12.6]],
  [0.59, [1.0, 2.02, 3.79, 6.4, 8.4]],
  [0.79, [0.49, 1.03, 2.1, 4.1, 5.6]],
  [0.99, [0.32, 0.64, 1.45, 3.08, 4.3]],
  [1.19, [0.2, 0.47, 0.99, 1.98, 2.94]],
  [1.39, [0.13, 0.29, 0.69, 1.48, 2.25]],
  [1.59, [0.08, 0.21, 0.5, 0.97, 1.37]],
  [1.98, [0.0, 0.11, 0.25, 0.59, 0.85]],
  [2.38, [0.0, 0.0, 0.1, 0.33, 0.51]],
  [2.78, [0.0, 0.0, 0.08, 0.17, 0.29]],
];

export function scaledTriplePoint(charge: number, range: number): number {
  const along = (row: readonly number[]) => {
    if (range <= TRIPLE_RANGES[0]) return row[0]! * Math.max(0, range / TRIPLE_RANGES[0]);
    for (let i = 0; i < TRIPLE_RANGES.length - 1; i++)
      if (range <= TRIPLE_RANGES[i + 1]!) {
        const t = (range - TRIPLE_RANGES[i]!) / (TRIPLE_RANGES[i + 1]! - TRIPLE_RANGES[i]!);
        return row[i]! + (row[i + 1]! - row[i]!) * t;
      }
    const n = TRIPLE_RANGES.length - 1;
    const slope = (row[n]! - row[n - 1]!) / (TRIPLE_RANGES[n]! - TRIPLE_RANGES[n - 1]!);
    return row[n]! + slope * (range - TRIPLE_RANGES[n]!);
  };
  if (charge <= TRIPLE[0]![0]) return along(TRIPLE[0]![1]);
  if (charge >= TRIPLE[TRIPLE.length - 1]![0]) return along(TRIPLE[TRIPLE.length - 1]![1]);
  let i = 0;
  while (TRIPLE[i + 1]![0] < charge) i++;
  const t = (charge - TRIPLE[i]![0]) / (TRIPLE[i + 1]![0] - TRIPLE[i]![0]);
  return along(TRIPLE[i]![1]) * (1 - t) + along(TRIPLE[i + 1]![1]) * t;
}

/**
 * The triple point's height, m, over the ground at horizontal distance `range` m from a charge of `energy` J (free-air
 * equivalent) `height` m above the ground: below it a body meets the Mach stem, one front moving along the ground.
 */
export function triplePointHeight(energy: number, height: number, range: number): number {
  if (
    !(
      Number.isFinite(energy) &&
      energy > 0 &&
      Number.isFinite(height) &&
      height > 0 &&
      Number.isFinite(range) &&
      range >= 0
    )
  )
    throw invalidExplosive(
      `Triple point needs an energy above 0 J, a charge height above 0 m and a range of 0 m or more; got ${energy}, ${height}, ${range}.`,
    );
  const w = pow(energy / TNT, 1 / 3);
  return scaledTriplePoint(height / w, range / w) * w;
}

/** Normally reflected overpressure of a side-on overpressure `p` in a perfect gas at `ambient` Pa (Rankine-Hugoniot, 1.4). */
export function perfectReflection(p: number, ambient = P0): number {
  return (2 * p * (7 * ambient + 4 * p)) / (7 * ambient + p);
}

/** Kingery and Bulmash's normal reflection, real air: [side-on kPa, reflected over side-on] from Z 0.065 to 40. */
let realReflection: Float64Array | null = null;
const REFLECTION_POINTS = 160;
function reflectionTable(): Float64Array {
  if (realReflection) return realReflection;
  const t = new Float64Array(2 * REFLECTION_POINTS);
  const lo = ln(0.065),
    hi = ln(40);
  for (let i = 0; i < REFLECTION_POINTS; i++) {
    const z = exp(lo + ((hi - lo) * i) / (REFLECTION_POINTS - 1));
    const p = kbPressure(z);
    t[2 * i] = p;
    t[2 * i + 1] = kbReflected(z) / p;
  }
  realReflection = t;
  return t;
}

/**
 * Normally reflected overpressure of a side-on overpressure `p` in air at `ambient` Pa: Kingery and Bulmash's measured
 * reflection, real air (up to 13 times the side-on overpressure near the charge, past the perfect gas's 8), for the
 * shock of that strength (`p` taken to sea level by ambient / 101,325); weaker than Z 40's, the perfect gas's.
 */
export function reflectedOverpressure(p: number, ambient = P0): number {
  const t = reflectionTable();
  const x = (p * P0) / ambient / 1000;
  if (x <= t[2 * (REFLECTION_POINTS - 1)]!) return perfectReflection(p, ambient);
  if (x >= t[0]!) return p * t[1]!;
  let i = 0;
  while (t[2 * (i + 1)]! > x) i++;
  const a = t[2 * i]!,
    b = t[2 * i + 2]!;
  const s = ln(x / a) / ln(b / a);
  return p * (t[2 * i + 1]! + (t[2 * i + 3]! - t[2 * i + 1]!) * s);
}

/** tan(beta) by the pinned sine and cosine. */
const tan = (x: number) => sin(x) / cos(x);

/** An oblique shock in air (gamma 1.4): the flow's turning, the pressure ratio and the Mach number after it. */
function turning(M: number, beta: number): number {
  const s = sin(beta);
  return atan(((2 / tan(beta)) * (M * M * s * s - 1)) / (M * M * (1.4 + cos(2 * beta)) + 2));
}
function pressureRatio(M: number, beta: number): number {
  const s = sin(beta);
  return 1 + (2.8 / 2.4) * (M * M * s * s - 1);
}
function machAfter(M: number, beta: number, theta: number): number {
  const n = M * sin(beta);
  const n2 = Math.sqrt((1 + 0.2 * n * n) / (1.4 * n * n - 0.2));
  return n2 / sin(beta - theta);
}

/**
 * The steepest turning an oblique shock at upstream Mach M can make, and the shock angle that makes it, in closed form:
 * sin^2(beta) = [(g + 1) M^2 / 4 - 1 + sqrt((g + 1)((g + 1) M^4 / 16 + (g - 1) M^2 / 2 + 1))] / (g M^2) (NACA Report 1135,
 * Ames Research Staff 1953, equation 168).
 */
function maxTurning(M: number): [number, number] {
  const m2 = M * M,
    s2 = (0.6 * m2 - 1 + Math.sqrt(2.4 * (0.15 * m2 * m2 + 0.2 * m2 + 1))) / (1.4 * m2),
    beta = atan2(Math.sqrt(s2), Math.sqrt(1 - s2));
  return [turning(M, beta), beta];
}

/**
 * The weak oblique shock's angle at upstream Mach M turning the flow by theta (at most `maxTurning`'s): the least shock
 * angle whose turning is theta, found by its normal Mach number n = M sin(beta) between 1 (no turning) and the steepest
 * turning's, where the turning rises with n. The theta-beta-M relation (NACA Report 1135, equation 138) written in n,
 * tan(theta) = 2 M cos(beta) (n^2 - 1) / (n ((g + 1) M^2 - 2 n^2 + 2)), cos(beta) = sqrt(1 - n^2 / M^2), holds its
 * precision at any shock angle: near normal incidence the reflected shock's M is in the millions and its angle a
 * millionth of a radian, where the cubic in sin^2(beta) (equation 150) rounded its root away.
 */
function weakShock(M: number, theta: number): number {
  const m2 = M * M,
    s2 = (0.6 * m2 - 1 + Math.sqrt(2.4 * (0.15 * m2 * m2 + 0.2 * m2 + 1))) / (1.4 * m2),
    turnAt = (n: number) => {
      const c = Math.sqrt(Math.max(0, 1 - (n * n) / m2));
      return atan((2 * M * c * (n * n - 1)) / (n * (2.4 * m2 - 2 * n * n + 2)));
    };
  let lo = 1,
    hi = M * Math.sqrt(s2);
  if (!(theta > 0)) hi = 1;
  else
    for (let i = 0; i < 64; i++) {
      const mid = 0.5 * (lo + hi);
      if (turnAt(mid) < theta) lo = mid;
      else hi = mid;
    }
  const x = Math.min(1, hi / M);
  return atan2(x, Math.sqrt(1 - x * x));
}

/**
 * The reflection of a plane shock of side-on overpressure `p` meeting a rigid face at angle of incidence `alpha` (radians,
 * between its direction of travel and the face's normal), in air at `ambient` Pa: two-shock theory where the reflection is
 * regular. In the frame of the point where the shock meets the face, the air arrives along the face at Mach Ms / sin(alpha)
 * and the incident shock stands at alpha to it; the reflected shock must turn the flow back along the face. Returns the
 * reflected overpressure over `p`, or null where no reflected shock can (the reflection is Mach).
 */
function regularReflection(p: number, ambient: number, alpha: number): number | null {
  if (alpha < 1e-6) return perfectReflection(p, ambient) / p;
  const Ms = Math.sqrt(1 + (2.4 / 2.8) * (p / ambient));
  const M0 = Ms / sin(alpha);
  const theta = turning(M0, alpha);
  const M1 = machAfter(M0, alpha, theta);
  if (!(M1 > 1)) return null;
  const [most, steepest] = maxTurning(M1);
  if (theta > most) return null;
  // The weak solution: the shock angle between the Mach angle and the steepest turning's.
  const p1 = ambient * pressureRatio(M0, alpha);
  const p2 = p1 * pressureRatio(M1, Math.min(weakShock(M1, theta), steepest));
  return (p2 - ambient) / p;
}

/**
 * The angle of incidence, radians, past which a shock of side-on overpressure `p` reflects as a Mach reflection (the
 * detachment criterion of two-shock theory): near 40 degrees for strong shocks, towards 90 for weak ones.
 */
export function machTransition(p: number, ambient = P0): number {
  if (!(Number.isFinite(p) && p > 0)) throw invalidExplosive(`Overpressure must be above 0 Pa; got ${p}.`);
  let lo = 0,
    hi = Math.PI / 2 - 1e-6;
  if (regularReflection(p, ambient, hi) !== null) return hi;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (regularReflection(p, ambient, mid) === null) hi = mid;
    else lo = mid;
  }
  return lo;
}

/**
 * UFC 3-340-02's reflection coefficients for strong shocks, as the JRC restates its chart (Karlos and Solomos 2013, Figure
 * 6a, read from the 300 dpi page's pixels by curve colour): the side-on overpressures (MPa) of the curves read, and for
 * each the coefficient at the angles of incidence below (degrees). Every other curve of the chart is left out of the
 * table and checks it (0.48, 1.03, 2.07, 3.45 and 13.79 MPa). Real air dips toward the Mach transition near 40 degrees and
 * peaks past it, at 45 to 48 degrees for the strongest shocks, which two-shock theory for a perfect gas does not do.
 */
const STRONG_ANGLES = [
  0, 5, 10, 15, 20, 25, 30, 35, 37.5, 40, 42.5, 45, 47.5, 50, 55, 60, 65, 70, 75, 80, 85, 90,
] as const;
const STRONG: readonly (readonly [number, readonly number[]])[] = [
  [
    0.34,
    [
      3.99, 3.9, 3.85, 3.8, 3.7, 3.64, 3.55, 3.49, 3.57, 4.04, 3.5, 2.95, 2.6, 2.26, 1.97, 1.69, 1.42, 1.29, 1.2, 1.12,
      1.05, 1,
    ],
  ],
  [
    0.69,
    [
      4.99, 4.94, 4.85, 4.8, 4.65, 4.55, 4.39, 4.27, 4.28, 4.65, 4.39, 3.89, 3.57, 3.23, 2.64, 2.15, 1.81, 1.61, 1.4,
      1.27, 1.14, 1,
    ],
  ],
  [
    1.38,
    [
      5.99, 5.9, 5.85, 5.74, 5.66, 5.44, 5.19, 4.92, 4.94, 5.19, 5.45, 5.2, 4.97, 4.54, 3.69, 2.74, 2.25, 1.81, 1.5,
      1.35, 1.16, 1,
    ],
  ],
  [
    2.76,
    [
      6.99, 6.94, 6.85, 6.74, 6.54, 6.3, 5.99, 5.67, 5.52, 5.53, 6.09, 6.55, 6.19, 5.58, 4.17, 2.93, 1.86, 1.34, 1.07,
      1.05, 0.99, 1,
    ],
  ],
  [
    6.89,
    [
      8.57, 8.43, 8.23, 7.95, 7.68, 7.3, 6.9, 6.5, 6.3, 6.14, 6.02, 6.75, 7.25, 6.7, 4.73, 2.9, 2.43, 2.15, 1.86, 1.57,
      1.29, 1,
    ],
  ],
  [
    20.68,
    [
      10.79, 10.67, 10.56, 10.3, 9.94, 9.4, 8.79, 8.12, 7.81, 7.5, 7.3, 7.46, 8.53, 7.69, 5.13, 3.15, 2.36, 2.08, 1.81,
      1.54, 1.27, 1,
    ],
  ],
  [
    34.47,
    [
      12.22, 12, 11.65, 11.19, 10.65, 10.04, 9.39, 8.7, 8.32, 7.96, 7.61, 7.36, 8.93, 8.31, 5.8, 3.35, 2.51, 2.21, 1.91,
      1.6, 1.3, 1,
    ],
  ],
];
/** Below this side-on overpressure, MPa, two-shock theory and the weak-shock Mach model; above `STRONG_FROM` the chart. */
const STRONG_BLEND = 0.2,
  STRONG_FROM = 0.34;

/** A strong curve's coefficient at `deg` degrees, linear between the angles. */
function strongRow(row: readonly number[], deg: number): number {
  if (deg >= 90) return 1;
  let i = 0;
  while (STRONG_ANGLES[i + 1]! < deg) i++;
  const a = STRONG_ANGLES[i]!,
    b = STRONG_ANGLES[i + 1]!;
  return row[i]! + ((row[i + 1]! - row[i]!) * (deg - a)) / (b - a);
}

/** The chart's coefficient at side-on overpressure `mpa` (from 0.34) and `deg` degrees: linear in log pressure between curves. */
function strongCoefficient(mpa: number, deg: number, ambient: number): number {
  const first = STRONG[0]!,
    last = STRONG[STRONG.length - 1]!;
  if (mpa <= first[0]) return strongRow(first[1], deg);
  if (mpa >= last[0]) {
    // Past the strongest curve its excess over 1 grows as the normal reflection's does.
    const grow = (reflectedOverpressure(mpa * 1e6, ambient) / (mpa * 1e6) - 1) / (last[1][0]! - 1);
    return 1 + (strongRow(last[1], deg) - 1) * grow;
  }
  let i = 0;
  while (STRONG[i + 1]![0] < mpa) i++;
  const [pa, ra] = STRONG[i]!,
    [pb, rb] = STRONG[i + 1]!;
  const t = ln(mpa / pa) / ln(pb / pa);
  return strongRow(ra, deg) * (1 - t) + strongRow(rb, deg) * t;
}

/** The peak of a weak shock's Mach reflection over its side-on overpressure (UFC 3-340-02's curves, two of them fitted). */
const WEAK_MACH_PEAK = 3.1;

/**
 * The reflection coefficient, reflected over side-on overpressure, of a shock of side-on overpressure `p` meeting a rigid face
 * at angle of incidence `alpha` (radians): two-shock theory up to the Mach transition; past it a Mach reflection, which
 * peaks at the larger of the regular coefficient at the transition and 3.1 (weak shocks reflect harder as Mach reflections
 * than two-shock theory allows), reached 3 degrees past the transition for weak shocks and half a degree for strong ones,
 * then falls to 1 at grazing as (1 - s)^k, s the share of the way from the peak to 90 degrees, k from 1.25 for weak shocks
 * (0.03 MPa and under) to 2.4 for strong ones (0.3 MPa and over), log-linear between. The peak, its offset and k are fitted
 * to the UFC 3-340-02 chart's 0.0138 and 0.34 MPa curves (as the JRC's Figure 6 restates it) and checked on its others.
 */
export function reflectionCoefficient(p: number, alpha: number, ambient = P0): number {
  if (!(Number.isFinite(p) && p > 0)) throw invalidExplosive(`Overpressure must be above 0 Pa; got ${p}.`);
  if (!(Number.isFinite(alpha) && alpha >= 0 && alpha <= Math.PI / 2 + 1e-9))
    throw invalidExplosive(`Angle of incidence must be from 0 to pi/2 radians; got ${alpha}.`);
  // Strong shocks on UFC's chart; between 0.2 and 0.34 MPa blended in log pressure into the weak-shock model below.
  const mpa = (p / 1e6) * (P0 / ambient);
  const deg = (Math.min(alpha, Math.PI / 2) * 180) / Math.PI;
  if (mpa >= STRONG_FROM) return strongCoefficient(mpa, deg, ambient);
  if (mpa > STRONG_BLEND) {
    const t = ln(mpa / STRONG_BLEND) / ln(STRONG_FROM / STRONG_BLEND);
    return weakReflection(p, alpha, ambient) * (1 - t) + strongCoefficient(STRONG_FROM, deg, ambient) * t;
  }
  return weakReflection(p, alpha, ambient);
}

/** Two-shock theory to the Mach transition, then the weak-shock Mach reflection (see {@link reflectionCoefficient}). */
function weakReflection(p: number, alpha: number, ambient: number): number {
  const transition = machTransition(p, ambient);
  // Real air reflects harder than the perfect gas of two-shock theory: its regular coefficients scaled by Kingery and
  // Bulmash's normal reflection over the perfect gas's for the shock's strength.
  const real = reflectedOverpressure(p, ambient) / perfectReflection(p, ambient);
  if (alpha <= transition) return (regularReflection(p, ambient, alpha) ?? 1) * real;
  const atTransition = (regularReflection(p, ambient, transition) ?? 1) * real;
  const peak = Math.max(atTransition, WEAK_MACH_PEAK);
  // Weak to strong, by the overpressure's decade from 0.03 to 0.3 MPa.
  const mpa = p / 1e6;
  const w = mpa <= 0.03 ? 0 : mpa >= 0.3 ? 1 : ln(mpa / 0.03) / ln(10);
  // The Mach reflection peaks a little past the transition (3 degrees for weak shocks, half a degree for strong ones),
  // rising there from the regular coefficient, then falls to 1 at grazing as (1 - s)^k.
  const top = Math.min(transition + ((3 - 2.5 * w) * Math.PI) / 180, Math.PI / 2 - 1e-6);
  if (alpha <= top) return atTransition + ((peak - atTransition) * (alpha - transition)) / (top - transition);
  const s = Math.min(1, (alpha - top) / (Math.PI / 2 - top));
  const k = 1.25 + 1.15 * w;
  return 1 + (peak - 1) * pow(1 - s, k);
}

/**
 * The blast of `energy` joules at `distance` metres, in the given air (Sachs scaling: distances by (rho / rho0)^(1/3),
 * times by that and c / c0). A charge in the air takes Kingery and Bulmash's free-air curves for its energy; one on the
 * ground (`surface`), whose `energy` is its free-air equivalent, takes their surface-burst curves for that energy over 1.8.
 * @throws MargoError (`unsupported`) for an energy or distance that is not finite and above 0.
 */
export function blastAt(energy: number, distance: number, air: Atmosphere = {}, surface = false): BlastPoint {
  if (!(Number.isFinite(energy) && energy > 0))
    throw invalidExplosive(`Blast energy must be a finite number of joules above 0; got ${energy}.`);
  if (!(Number.isFinite(distance) && distance > 0))
    throw invalidExplosive(`Blast distance must be a finite number of metres above 0; got ${distance}.`);
  const pa = air.pressure ?? P0,
    T = air.temperature ?? T0;
  if (!(Number.isFinite(pa) && pa > 0 && Number.isFinite(T) && T > 0))
    throw invalidExplosive(`The air's pressure and temperature must be above 0; got ${pa} Pa and ${T} K.`);
  const fd = pow((pa / P0) * (T0 / T), 1 / 3),
    ft = fd * Math.sqrt(T / T0);
  // The positive phase on Kingery and Bulmash's free-air curves, or their surface-burst curves for the free-air energy
  // over 1.8; the negative phase on UFC's free-air curves for the free-air energy itself, a cubic of the charted depth and
  // impulse.
  const w = pow(energy / TNT, 1 / 3);
  const wp = surface ? pow(energy / (TNT * SURFACE_BURST_FACTOR), 1 / 3) : w;
  const Zp = (fd * distance) / wp;
  const Z = (fd * distance) / w;
  const ps = (surface ? scaledOverpressure(Zp) : freeAirOverpressure(Zp)) * pa;
  const impulse = ((surface ? scaledImpulse(Zp) : freeAirImpulse(Zp)) * pa * wp) / ft;
  const reflectedImpulse = ((surface ? scaledReflectedImpulse(Zp) : freeAirReflectedImpulse(Zp)) * pa * wp) / ft;
  const duration = ((surface ? scaledDuration(Zp) : freeAirDuration(Zp)) * wp) / ft;
  const k = impulse / (ps * duration);
  const sideOn = negativePhase(
    loglog(NEGATIVE_SIDE_ON, Z, SIDE_ON_TAIL) * 1e6 * (pa / P0),
    (loglog(NEGATIVE_IMPULSE, Z, IMPULSE_TAIL) * 1e3 * (pa / P0) * w) / ft,
    pa,
  );
  const reflectedPhase = negativePhase(
    loglog(NEGATIVE_REFLECTED, Z, REFLECTED_TAIL) * 1e6 * (pa / P0),
    (loglog(NEGATIVE_REFLECTED_IMPULSE, Z, REFLECTED_IMPULSE_TAIL) * 1e3 * (pa / P0) * w) / ft,
    pa,
  );
  return {
    arrival: ((surface ? scaledArrival(Zp) : freeAirArrival(Zp)) * wp) / ft,
    overpressure: ps,
    impulse,
    duration,
    decay: friedlanderDecay(k),
    reflected: reflectedOverpressure(ps, pa),
    reflectedImpulse,
    negativeDuration: sideOn[1],
    negativeImpulse: sideOn[0] * CUBIC_SHARE * sideOn[1],
    underpressure: sideOn[0],
    reflectedNegativeDuration: reflectedPhase[1],
    reflectedNegativeImpulse: reflectedPhase[0] * CUBIC_SHARE * reflectedPhase[1],
    reflectedUnderpressure: reflectedPhase[0],
    dynamic: dynamicPressure(ps, pa),
  };
}

/** The impulse of a Friedlander positive phase so far, Pa s, `t` seconds after the shock arrived (all of it after `duration`). */
export function impulseSoFar(point: BlastPoint, t: number, reflected = false): number {
  if (!(t > 0)) return 0;
  const s = Math.min(t / point.duration, 1);
  const a = point.decay;
  const peak = reflected ? point.reflected : point.overpressure;
  // The integral of (1 - s) e^(-a s) from 0 to s: (1 - e^(-a s)) / a - (1 - e^(-a s)(1 + a s)) / a^2.
  const part = Math.abs(a) < 1e-6 ? s - (s * s) / 2 : (1 - exp(-a * s)) / a - (1 - exp(-a * s) * (1 + a * s)) / (a * a);
  return peak * point.duration * part;
}

/**
 * The overpressure `t` seconds after the shock arrived, Pa: the Friedlander positive phase, then the negative phase's cubic
 * underpressure (negative), then 0. `reflected` gives a face square to the wave: both phases normally reflected.
 */
export function overpressureAt(point: BlastPoint, t: number, reflected = false): number {
  if (!(t >= 0)) return 0;
  if (t <= point.duration) {
    const s = t / point.duration;
    return (reflected ? point.reflected : point.overpressure) * (1 - s) * exp(-point.decay * s);
  }
  const length = reflected ? point.reflectedNegativeDuration : point.negativeDuration;
  const u = (t - point.duration) / length;
  if (u >= 1) return 0;
  return -(reflected ? point.reflectedUnderpressure : point.underpressure) * (27 / 4) * u * (1 - u) * (1 - u);
}

/**
 * The negative phase's impulse so far, Pa s (a magnitude), `t` seconds after the shock arrived; `reflected` gives a face
 * square to the wave's.
 */
export function negativeImpulseSoFar(point: BlastPoint, t: number, reflected = false): number {
  const length = reflected ? point.reflectedNegativeDuration : point.negativeDuration;
  const u = Math.min(Math.max((t - point.duration) / length, 0), 1);
  // 12 times the integral of u (1 - u)^2 from 0 to u, of a total of 1.
  return (
    (reflected ? point.reflectedNegativeImpulse : point.negativeImpulse) *
    (6 * u * u - 8 * u * u * u + 3 * u * u * u * u)
  );
}

/**
 * The dynamic (drag) pressure's impulse so far, Pa s, `t` seconds after the shock arrived: q(t) = q0 (p(t) / p0)^2 over the
 * positive phase, so q0 td times the integral of (1 - s)^2 e^(-2 a s).
 */
export function dragImpulseSoFar(point: BlastPoint, t: number): number {
  if (!(t > 0)) return 0;
  const s = Math.min(t / point.duration, 1);
  const b = 2 * point.decay;
  let part: number;
  if (Math.abs(b) < 1e-3)
    part = s - s * s + (s * s * s) / 3 - b * ((s * s) / 2 - (2 * s * s * s) / 3 + (s * s * s * s) / 4);
  else {
    const F = (u: number) => -exp(-b * u) * (((1 - u) * (1 - u)) / b - (2 * (1 - u)) / (b * b) + 2 / (b * b * b));
    part = F(s) - F(0);
  }
  return point.dynamic * point.duration * part;
}

/** The projected area, m^2, of a box of half extents `e` seen along the unit direction `n`. */
export function projectedArea(e: Vec3, n: Vec3): number {
  return 4 * (Math.abs(n[0]) * e[1] * e[2] + Math.abs(n[1]) * e[0] * e[2] + Math.abs(n[2]) * e[0] * e[1]);
}
