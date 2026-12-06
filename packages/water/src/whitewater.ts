import { whitecapCoverage } from './sea-state.js';
// The breaking-crest whitewater of a Water given `sea` (SEA-13, film scope), as a pure function of the wave clock.
// whitecap() in index.ts draws it; this file is its exact float64 twin for the parts that are physics, so a test can hold
// the drawn foam's age and decay to the waves, and a still at any time t needs no history (KB-SEA13-CRESTBAND1).
//
// - The crest criterion is Water's own: a crest breaks where its components' summed slope, read 0.4 rad ahead of the
//   crest, passes the threshold. The sum is the real part of C = sum s e^{-i(theta - 0.4)}; its argument is how far the
//   last crest has run past this point and its rate of turn, Im(conj(C) dC/dt) / |C|^2, the local frequency (held to
//   half and twice the slope-weighted mean of the deep-water omega = sqrt(g k)), so their ratio is the time since the
//   crest passed. The sea is then summed again at that instant: only a crest that passed the threshold then left foam.
//   No frame history is kept.
// - Residual (stage B) foam decays exponentially with that age, e-folding time SEA_FOAM_DECAY: 3.1 s, the middle of the
//   1.4 to 4.8 s effective (area-weighted) decay times measured on 552 breakers by Callaghan, Deane, Stokes and Ward
//   2012 ("Observed variation in the decay time of oceanic whitecap foam", JGR Oceans 117, C09015,
//   https://doi.org/10.1029/2012JC008147).
// - The foam rides the waves' surface Stokes drift, sum omega a^2 k (deep water), so the patches move down-sea as
//   material and do not slide with the crests.
/** Residual whitecap foam's e-folding decay time, s (Callaghan et al. 2012: effective decay times 1.4 to 4.8 s). */
export const SEA_FOAM_DECAY = 3.1;
/**
 * How long a breaking crest's foam is its active roller (stage A), s, before it is residual foam (stage B): a tenth of
 * SEA_FOAM_DECAY, so the rollers cover about a tenth of what the residual foam covers, as Monahan and Lu measured at
 * sea (stage A cover typically a little over 10% of stage B's; E. C. Monahan and M. Lu 1990, "Acoustically relevant
 * bubble assemblages and their dependence on meteorological parameters", IEEE J. Oceanic Eng. 15(4):340-349,
 * https://doi.org/10.1109/48.103530). Over this time the point runs from the breaking read 0.4 rad ahead of the crest
 * toward its top: the roller is a band on the forward face, as the breaking region of Duncan's steady breaker
 * (J. H. Duncan 1981, Proc. R. Soc. Lond. A 377:331-348, https://doi.org/10.1098/rspa.1981.0127).
 */
export const SEA_ROLLER_TIME = 0.1 * SEA_FOAM_DECAY;
/** whitecap()'s read of a crest ahead of its top, rad: spilling foam runs down the forward face. */
const CREST_LEAD = 0.4;
const G = 9.81;
/** The standard deviation of the patch noise whitecap() adds to the crest. */
export const FOAM_NOISE = 0.025;
// The most of the sea whitecaps cover: Callaghan, de Leeuw, Cohen and O'Dowd 2008 at the top of their fit, 23.09 m/s
// (7.6%, held beyond it: whitecapCoverage). `whitecaps` 1 covers this share (KB-SEA13-SLABS1).
export const WHITECAP_MOST_COVER = whitecapCoverage(23.09);
// The foam that reaches half white covers more of the sea than the crests that pass the threshold (rollers and the
// residual foam they leave, KB-SEA13-CRESTBAND1), so the threshold's standard score z sits above the score y of the
// share to cover. Measured on the WebGPU path in a top-down 200 m view at U 4.5 to 25, 24 wave clocks each, by
// bisection (test/whitecap-calibrate.browser.mjs, RTX A6000, 2026-11-30, again after KB-SEA13-SLABS1 narrowed the
// rollers and thinned the layer): the pairs (y, z), ascending.
const FOAM_Y = [1.433, 1.568, 1.769, 1.985, 2.222, 2.412, 2.804, 3.051, 3.56, 4.155] as const;
const FOAM_Z = [1.713, 1.854, 2.068, 2.306, 2.546, 2.729, 3.167, 3.394, 3.977, 4.569] as const;
// The standard deviation of the patch noise added to the crest, the lowest wind with foam (Beaufort 2 to 3) and the three
// components (share of the amplitude, wavenumber scale) of every swell train, as in oceanWaves.
/** The score y with a standard normal above it for a share p in (0, 1): Abramowitz and Stegun 26.2.23 (error under 5e-4). */
function upperScore(p: number): number {
  if (p > 0.5) return -upperScore(1 - p);
  const t = Math.sqrt(-2 * Math.log(p));
  return t - (2.515517 + t * (0.802853 + t * 0.010328)) / (1 + t * (1.432788 + t * (0.189269 + t * 0.001308)));
}
/** The threshold score z (in slope standard deviations) whose drawn foam covers `cover` of the sea: the standard score
 * y of the share, then z from the measured pairs (FOAM_Y, FOAM_Z), extended at either end by the end pair's offset. */
export function thresholdScore(cover: number): number {
  const y = upperScore(cover);
  let z = y - (FOAM_Y[0] - FOAM_Z[0]);
  if (y >= FOAM_Y[FOAM_Y.length - 1]) z = y - (FOAM_Y[FOAM_Y.length - 1] - FOAM_Z[FOAM_Z.length - 1]);
  else if (y > FOAM_Y[0])
    for (let i = 1; i < FOAM_Y.length; i++)
      if (y <= FOAM_Y[i]) {
        const f = (y - FOAM_Y[i - 1]) / (FOAM_Y[i] - FOAM_Y[i - 1]);
        z = FOAM_Z[i - 1] + f * (FOAM_Z[i] - FOAM_Z[i - 1]);
        break;
      }
  return Math.max(1e-4, z);
}
/**
 * The slope a crest's summed slope must pass to break, for `count` sea rows (as `waveComponents` writes them) under the
 * breaking amount `whitecaps` (0 to 1, as Water's): the rows' slope standard deviation sqrt(FOAM_NOISE^2 + 0.56 sum
 * (a k)^2) times the calibrated score of the cover `whitecaps * WHITECAP_MOST_COVER`, as whitecap() reads it for a Water
 * given that sea (and no swell `waves`). Spindrift breaks on it, so spray leaves the crests Water draws breaking.
 */
export function whitecapThreshold(rows: ArrayLike<number>, count: number, whitecaps: number): number {
  if (!(whitecaps > 0)) return Infinity;
  let variance = FOAM_NOISE * FOAM_NOISE;
  for (let n = 0; n < count; n++) {
    const s = rows[n * 4 + 2]! * Math.hypot(rows[n * 4]!, rows[n * 4 + 1]!);
    variance += 0.56 * s * s;
  }
  return Math.sqrt(variance) * thresholdScore(Math.min(1, whitecaps) * WHITECAP_MOST_COVER);
}
/** The physics state of the breaking-crest whitewater at one point and time. */
export interface SeaFoamState {
  /** The summed slope read ahead of the crest (Water's breaking test compares it with the threshold). */
  readonly crest: number;
  /** The same sum a quarter wave on: the imaginary part of the crest sum. */
  readonly trail: number;
  /** The crest sum's envelope, |C|: how far the passing crest stands at its top. */
  readonly envelope: number;
  /** The waves' slope-weighted mean frequency, rad/s. */
  readonly omega: number;
  /** The mean period, 2 pi / omega, s. */
  readonly period: number;
  /** The local frequency of the crest sum, rad/s: the rate its argument turns, held to half and twice `omega`. */
  readonly local: number;
  /** Seconds since the last crest's breaking read passed this point. */
  readonly since: number;
  /** The crest sum `since` seconds ago, each wave turned back by its deep-water frequency. */
  readonly crestThen: number;
  /** e^{-since / decay}: the residual foam a crest that broke with full strength leaves (whitecap() multiplies it by
   * its breaking weight and a 0.5 rad ramp behind the crest). */
  readonly residual: number;
  /** How much of a broken crest's foam here is still its roller (stage A), 1 to 0 as `since` passes SEA_ROLLER_TIME
   * (smoothly from half to one and a half times it); whitecap() takes the rest as residual foam. */
  readonly roller: number;
  /** The surface Stokes drift [x, z], m/s. */
  readonly drift: readonly [number, number];
}
/**
 * The whitewater state at (x, z) from `count` sea rows (kx, kz, amplitude, phase at the time asked; as `waveComponents`
 * writes them), with `decay` the e-folding time. Filtered as whitecap() filters a pixel of `footprint` metres (0: only
 * waves shorter than 10 cm drop out).
 */
export function seaFoamState(
  rows: ArrayLike<number>,
  count: number,
  x: number,
  z: number,
  { decay = SEA_FOAM_DECAY, footprint = 0 }: { decay?: number; footprint?: number } = {},
): SeaFoamState {
  let crest = 0,
    trail = 0,
    power = 0,
    spin = 0,
    turnSin = 0,
    turnCos = 0,
    dx = 0,
    dz = 0;
  const width = Math.max(footprint * 2, 0.05);
  for (let n = 0; n < count; n++) {
    const kx = rows[n * 4]!,
      kz = rows[n * 4 + 1]!,
      a = rows[n * 4 + 2]!,
      phase = rows[n * 4 + 3]!,
      k = Math.hypot(kx, kz);
    if (!(k > 0)) continue;
    const r = kx * x + kz * z + phase - CREST_LEAD,
      steep = a * k * swellFilter(k, width),
      omega = Math.sqrt(G * k);
    crest += steep * Math.cos(r);
    trail -= steep * Math.sin(r);
    power += steep * steep;
    spin += steep * steep * omega;
    turnSin += omega * steep * Math.sin(r);
    turnCos += omega * steep * Math.cos(r);
    dx += kx * omega * a * a;
    dz += kz * omega * a * a;
  }
  const omega = power > 0 ? spin / power : 1,
    period = (2 * Math.PI) / omega,
    size = crest * crest + trail * trail,
    local = Math.min(
      2 * omega,
      Math.max(0.5 * omega, size > 1e-12 ? (crest * turnCos - trail * turnSin) / size : omega),
    ),
    lag = Math.atan2(trail, crest),
    since = (lag < 0 ? lag + 2 * Math.PI : lag) / local;
  let crestThen = 0;
  for (let n = 0; n < count; n++) {
    const kx = rows[n * 4]!,
      kz = rows[n * 4 + 1]!,
      k = Math.hypot(kx, kz);
    if (!(k > 0)) continue;
    const r = kx * x + kz * z + rows[n * 4 + 3]! - CREST_LEAD + Math.sqrt(G * k) * since;
    crestThen += rows[n * 4 + 2]! * k * swellFilter(k, width) * Math.cos(r);
  }
  const residual = Math.exp(-since / decay),
    t = Math.max(0, Math.min(1, (since - 0.5 * SEA_ROLLER_TIME) / SEA_ROLLER_TIME)),
    roller = 1 - t * t * (3 - 2 * t);
  return {
    crest,
    trail,
    envelope: Math.sqrt(size),
    omega,
    period,
    local,
    since,
    crestThen,
    residual,
    roller,
    drift: [dx, dz],
  };
}
// swellFilter() of the surface shader: a train fades out between two and four of the pixel's samples a wavelength.
function swellFilter(k: number, width: number): number {
  const t = Math.max(0, Math.min(1, ((2 * Math.PI) / (k * 1.114) / Math.max(0.0001, width) - 2) * 0.5));
  return t * t * (3 - 2 * t);
}
