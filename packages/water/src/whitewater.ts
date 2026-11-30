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
/** whitecap()'s read of a crest ahead of its top, rad: spilling foam runs down the forward face. */
const CREST_LEAD = 0.4;
const G = 9.81;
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
    local = Math.min(2 * omega, Math.max(0.5 * omega, size > 1e-12 ? (crest * turnCos - trail * turnSin) / size : omega)),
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
  const residual = Math.exp(-since / decay);
  return { crest, trail, envelope: Math.sqrt(size), omega, period, local, since, crestThen, residual, drift: [dx, dz] };
}
// swellFilter() of the surface shader: a train fades out between two and four of the pixel's samples a wavelength.
function swellFilter(k: number, width: number): number {
  const t = Math.max(0, Math.min(1, ((2 * Math.PI) / (k * 1.114) / Math.max(0.0001, width) - 2) * 0.5));
  return t * t * (3 - 2 * t);
}
