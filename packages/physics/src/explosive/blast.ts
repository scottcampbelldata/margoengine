// Blast loading (FIRE-04): the air blast of an explosion and what it does to the bodies it reaches. The free-air blast of
// Kinney and Graham (1985): peak overpressure, positive impulse and positive duration against scaled distance Z = r / W^(1/3)
// (W kg of TNT), scaled to the air's pressure and temperature by Sachs's factors; a modified Friedlander waveform whose decay
// gives that impulse; the shock's arrival from its Rankine-Hugoniot speed; and the normally reflected overpressure where it
// meets a face. A charge at or under the ground makes a hemispherical blast, as a free-air one of twice its air energy (its
// image in the ground).
//
// Sources (docs/clean-room.md): G. F. Kinney and K. J. Graham, "Explosive Shocks in Air", 1985, through I. Sonder et al.,
// "Experimental multiblast craters and ejecta", J. Geophys. Res. Solid Earth, 2022, Appendix B (eqs 28 to 30, Table 5, with
// their corrected impulse constant 5.68e-5 s kg^-1/3, and the kg-unit constants where their SI column misprints two), and
// their eq 4 for the transmission factors; S. R. Ford et al., Bull. Seismol. Soc. Am. 104(2), 2014, through Sonder et al.'s
// eq 9 and Table 6, for the field-measured surface-burst impulse that validates the hemisphere; the Rankine-Hugoniot shock
// relations of a perfect gas (shock speed and normal reflection), as in Glasstone and Dolan, "The Effects of Nuclear
// Weapons" (1977), chapter 3, restated from compressible-flow textbooks.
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
/** The scaled distance below which the duration fit fails (the fireball): the impulse ratio is held at its value there. */
const NEAR = 0.5;

/** Peak overpressure over the ambient pressure at scaled distance Z, m kg^-1/3 (Kinney and Graham eq 28). */
export function scaledOverpressure(Z: number): number {
  const a = Z / 4.5,
    b = Z / 0.048,
    c = Z / 0.32,
    d = Z / 1.35;
  return (808 * (1 + a * a)) / Math.sqrt((1 + b * b) * (1 + c * c) * (1 + d * d));
}

/** Positive-phase impulse over the ambient pressure, s kg^-1/3, at scaled distance Z (eq 29, corrected constant). */
export function scaledImpulse(Z: number): number {
  const a = Z / 0.23,
    b = Z / 1.55;
  return (5.68e-5 * Math.sqrt(1 + a * a * a * a)) / (Z * Z * pow(1 + b * b * b, 1 / 3));
}

/** Positive-phase duration, s kg^-1/3, at scaled distance Z (eq 30). */
export function scaledDuration(Z: number): number {
  const a = Z / 0.54,
    b = Z / 0.02,
    c = Z / 0.74,
    d = Z / 6.9;
  const a2 = a * a,
    a5 = a2 * a2 * a,
    c3 = c * c * c;
  return (0.98 * (1 + a5 * a5)) / ((1 + b * b * b) * (1 + c3 * c3) * Math.sqrt(1 + d * d));
}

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
  /** Peak dynamic (drag) pressure, Pa: the blast wind's 1/2 rho u^2 behind the shock (Rankine-Hugoniot, gamma 1.4). */
  readonly dynamic: number;
}

/**
 * The negative phase of a free-air blast against scaled distance Z (m kg^-1/3): duration (ms kg^-1/3) and side-on impulse
 * (MPa ms kg^-1/3), read from UFC 3-340-02's curves for spherical TNT bursts at sea level as the JRC restates them
 * (Karlos and Solomos 2013, Figure 15a), log-log between the points, 1/Z for the impulse past the last.
 */
const NEGATIVE_DURATION: readonly (readonly [number, number])[] = [
  [0.1, 8.36],
  [0.19, 8.3],
  [0.41, 9.15],
  [1, 10.26],
  [3.1, 10.9],
  [10, 11.2],
  [15, 11.2],
];
const NEGATIVE_IMPULSE: readonly (readonly [number, number])[] = [
  [0.05, 0.49],
  [0.4, 0.49],
  [0.7, 0.35],
  [1, 0.245],
  [3.1, 0.1],
  [10, 0.025],
  [15, 0.0153],
];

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

/** The shock arrival table of a unit charge: scaled arrival (s kg^-1/3) at log-spaced scaled distances. */
const ARRIVAL_POINTS = 512,
  ZMIN = 1e-3,
  ZMAX = 1e4;
let arrivalTable: Float64Array | null = null;

/** Scaled arrival time, s kg^-1/3, at the reference sound speed: the integral of dZ / U(Z), U = c0 sqrt(1 + 6/7 p/pa). */
function scaledArrival(Z: number): number {
  const c0 = Math.sqrt(GAMMA * R_AIR * T0);
  if (!arrivalTable) {
    const table = new Float64Array(ARRIVAL_POINTS);
    const ratio = ln(ZMAX / ZMIN) / (ARRIVAL_POINTS - 1);
    // From Z = 0 to ZMIN the shock speed is its near value; then Simpson's rule on each log-spaced interval.
    const speed = (z: number) => c0 * Math.sqrt(1 + ((GAMMA + 1) / (2 * GAMMA)) * scaledOverpressure(z));
    table[0] = ZMIN / speed(ZMIN / 2);
    for (let i = 1; i < ARRIVAL_POINTS; i++) {
      const a = ZMIN * exp(ratio * (i - 1)),
        b = ZMIN * exp(ratio * i),
        m = (a + b) / 2;
      table[i] = table[i - 1]! + ((b - a) / 6) * (1 / speed(a) + 4 / speed(m) + 1 / speed(b));
    }
    arrivalTable = table;
  }
  if (Z <= ZMIN) return (arrivalTable[0]! * Z) / ZMIN;
  if (Z >= ZMAX) return arrivalTable[ARRIVAL_POINTS - 1]! + (Z - ZMAX) / c0;
  const x = ln(Z / ZMIN) / (ln(ZMAX / ZMIN) / (ARRIVAL_POINTS - 1));
  const i = Math.min(Math.floor(x), ARRIVAL_POINTS - 2);
  return arrivalTable[i]! + (arrivalTable[i + 1]! - arrivalTable[i]!) * (x - i);
}

/** Normally reflected overpressure of a side-on overpressure `p` in air at `ambient` Pa (Rankine-Hugoniot, gamma 1.4). */
export function reflectedOverpressure(p: number, ambient = P0): number {
  return (2 * p * (7 * ambient + 4 * p)) / (7 * ambient + p);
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
  if (alpha < 1e-6) return reflectedOverpressure(p, ambient) / p;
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
  if (alpha <= transition) return regularReflection(p, ambient, alpha) ?? 1;
  const atTransition = regularReflection(p, ambient, transition) ?? 1;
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
  const w = pow(energy / TNT, 1 / 3);
  const Z = (fd * distance) / w;
  const ps = scaledOverpressure(Z) * pa;
  const impulse = (scaledImpulse(Z) * pa * w) / ft;
  const near = Math.max(Z, NEAR);
  const k = scaledImpulse(near) / (scaledOverpressure(near) * scaledDuration(near));
  const duration = impulse / (k * ps);
  const negativeDuration = (loglog(NEGATIVE_DURATION, Z, 0) * 1e-3 * w) / ft;
  const negativeImpulse = (loglog(NEGATIVE_IMPULSE, Z, -1) * 1e3 * (pa / P0) * w) / ft;
  // The negative phase's shape is the cubic (27/4) s (1 - s)^2, whose integral is 9/16 of its depth times its length; it
  // cannot fall below a vacuum.
  const underpressure = Math.min(negativeImpulse / ((9 / 16) * negativeDuration), pa);
  return {
    arrival: (scaledArrival(Z) * w) / ft,
    overpressure: ps,
    impulse,
    duration,
    decay: friedlanderDecay(k),
    reflected: reflectedOverpressure(ps, pa),
    negativeDuration,
    negativeImpulse: underpressure * (9 / 16) * negativeDuration,
    underpressure,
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
 * underpressure (negative), then 0. `reflected` gives the normally reflected positive phase.
 */
export function overpressureAt(point: BlastPoint, t: number, reflected = false): number {
  if (!(t >= 0)) return 0;
  if (t <= point.duration) {
    const s = t / point.duration;
    return (reflected ? point.reflected : point.overpressure) * (1 - s) * exp(-point.decay * s);
  }
  const u = (t - point.duration) / point.negativeDuration;
  if (u >= 1) return 0;
  return -point.underpressure * (27 / 4) * u * (1 - u) * (1 - u);
}

/** The negative phase's impulse so far, Pa s (a magnitude), `t` seconds after the shock arrived. */
export function negativeImpulseSoFar(point: BlastPoint, t: number): number {
  const u = Math.min(Math.max((t - point.duration) / point.negativeDuration, 0), 1);
  // 12 times the integral of u (1 - u)^2 from 0 to u, of a total of 1.
  return point.negativeImpulse * (6 * u * u - 8 * u * u * u + 3 * u * u * u * u);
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
