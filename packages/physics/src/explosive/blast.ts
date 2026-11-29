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

/** Positive-phase duration, s kg^-1/3, at scaled distance Z (Kingery-Bulmash). */
export function scaledDuration(Z: number): number {
  return kbDuration(Z) / 1000;
}

/** Shock arrival, s kg^-1/3, at scaled distance Z (Kingery-Bulmash). */
export function scaledArrival(Z: number): number {
  return kbArrival(Z) / 1000;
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

/** The steepest turning an oblique shock at upstream Mach M can make, and the shock angle that makes it. */
function maxTurning(M: number): [number, number] {
  // Golden-section search on theta(beta) between the Mach angle and a normal shock.
  let a = atan2(1, Math.sqrt(M * M - 1)),
    b = Math.PI / 2;
  const r = (Math.sqrt(5) - 1) / 2;
  let c = b - r * (b - a),
    d = a + r * (b - a);
  for (let i = 0; i < 80; i++) {
    if (turning(M, c) > turning(M, d)) b = d;
    else a = c;
    c = b - r * (b - a);
    d = a + r * (b - a);
  }
  const beta = (a + b) / 2;
  return [turning(M, beta), beta];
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
  let lo = atan2(1, Math.sqrt(M1 * M1 - 1)),
    hi = steepest;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (turning(M1, mid) < theta) lo = mid;
    else hi = mid;
  }
  const p1 = ambient * pressureRatio(M0, alpha);
  const p2 = p1 * pressureRatio(M1, (lo + hi) / 2);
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
 * The free-air blast of `energy` joules at `distance` metres, in the given air (Sachs scaling: distances by
 * (rho / rho0)^(1/3), times by that and c / c0).
 * @throws MargoError (`unsupported`) for an energy or distance that is not finite and above 0.
 */
export function blastAt(energy: number, distance: number, air: Atmosphere = {}): BlastPoint {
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
  // The positive phase on Kingery and Bulmash's surface-burst curves for the free-air energy over 1.8; the negative
  // phase on UFC's free-air curves for the free-air energy itself, a cubic of the charted depth and impulse.
  const w = pow(energy / TNT, 1 / 3);
  const wh = pow(energy / (TNT * SURFACE_BURST_FACTOR), 1 / 3);
  const Zh = (fd * distance) / wh;
  const Z = (fd * distance) / w;
  const ps = scaledOverpressure(Zh) * pa;
  const impulse = (scaledImpulse(Zh) * pa * wh) / ft;
  const duration = (scaledDuration(Zh) * wh) / ft;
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
    arrival: (scaledArrival(Zh) * wh) / ft,
    overpressure: ps,
    impulse,
    duration,
    decay: friedlanderDecay(k),
    reflected: reflectedOverpressure(ps, pa),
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
    (reflected ? point.reflectedNegativeImpulse : point.negativeImpulse) * (6 * u * u - 8 * u * u * u + 3 * u * u * u * u)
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
