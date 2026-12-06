// The sea's waves (SEA-01 of docs/physics-solvers.md): a third-generation spectral wave model, the energy balance of the
// WAM model (WAMDI Group 1988) as SWAN states it (Booij, Ris and Holthuijsen 1999), on a grid of the water, driven by the
// framework's wind. Wind seas grow with fetch and duration, swell runs out ahead of the storm at its group velocity and
// slowly decays, waves feel the bottom where the water is shallow, and the spectrum is published for the sea surface to
// synthesise (`WaveSpectrumField` of `@margoengine/math/fields`).
//
// Written from the SWAN Scientific and Technical Documentation (swanmodel.sourceforge.io, online_doc/swantech, read
// 2026-11-25, nodes 11, 12 and 14 to 19, 43, 47 and 48):
// - the energy balance dE/dt + div(c_g E) + d(c_theta E)/dtheta = S (eqs. 2.17 and 2.19; no currents, so action and
//   energy balance alike), the dispersion relation sigma^2 = g k tanh(k d), c_g = d sigma / d k;
// - wind input S_in = A + B E (eq. 2.33): the linear growth of Cavaleri and Malanotte-Rizzoli (1981), A = 1.5e-3 / (2 pi
//   g^2) (U* max(0, cos(theta - theta_w)))^4 H with the filter H = exp(-(sigma / sigma*_PM)^-4), sigma*_PM = 2 pi 0.13 g /
//   (28 U*) (eq. 2.37, Tolman 1992), and the exponential growth of Komen et al. (1984), B = max(0, 0.25 rho_a / rho_w (28
//   U* / c_ph cos(theta - theta_w) - 1)) sigma (eq. 2.38); U*^2 = C_D U10^2 with C_D = (0.55 + 2.97 U~ - 1.49 U~^2) 1e-3,
//   U~ = U10 / 31.5 m/s (eqs. 2.34 and 2.36);
// - whitecapping of Komen et al. (WAM Cycle 3), S = -Gamma sigma~ (k / k~) E, Gamma = 2.36e-5 (s~ / s~_PM)^4, s~ = k~
//   sqrt(E_tot), s~_PM = sqrt(3.02e-3), with the mean frequency and wavenumber of eqs. 2.46 to 2.49;
// - the quadruplet wave-wave interactions by the discrete interaction approximation of Hasselmann et al. (1985): the
//   quadruplet sigma, sigma(1 + lambda) at +11.48 degrees and sigma(1 - lambda) at -33.56 degrees and its mirror image,
//   lambda = 0.25, C_nl4 = 3e7, and the shallow-water factor R(k_p d) (eqs. 2.76 to 2.80);
// - bottom friction of JONSWAP (Hasselmann et al. 1973), S = -C_b sigma^2 / (g^2 sinh^2(k d)) E, C_b = 0.038 m^2/s^3
//   (eq. 2.60);
// - depth-induced breaking of Battjes and Janssen (1978), S = -alpha Q_b sigma~ / (beta^2 pi) E with H_max = 0.73 d and
//   (1 - Q_b) / ln Q_b = -(H_rms / H_max)^2 (eqs. 2.65 to 2.69);
// - the action limiter of Hersbach and Janssen (1999) as SWAN takes it: a change of at most 0.1 alpha_PM / (2 sigma k^3
//   c_g) in action a step, alpha_PM = 8.1e-3 (eq. 3.42).
//
// By default the wind input and dissipation are ST4 (Ardhuin et al. 2010, st4.ts) with its quadruplet constant C_nl4 =
// 2.5e7 and an f^-5 tail above 2.5 times the mean frequency; `physics: 'wam3'` keeps the WAM Cycle 3 terms above.
// Propagation in space is the third-order ULTIMATE QUICKEST scheme (Leonard 1979 and 1991, as the WAVEWATCH III 5.16 manual
// states it, eqs. 3.12 to 3.23), split by axis; first-order upwind spread fetch-limited growth too far downwind
// (KB-SEA-GROWTH1).
//
// Accepted differences: no garden-sprinkler correction, no currents (no Doppler shift, no frequency shift), no interior diffraction or reflection, no triads, the source terms
// integrated semi-implicitly in each cell (the decay implicitly, the growth and transfer explicitly) rather than WAM's
// implicit scheme, and a spectral range of its frequencies only (no parametric tail).

import type { Bed, FlowSample, Wind, WaveSpectrumField, WaveSpectrumSample } from '@margoengine/math/fields';
import { cos, exp, hypot, ln, pow, sin } from '@margoengine/math/pinned';
import { DEFAULT_GRAVITY, gravityMagnitude } from '@margoengine/math/gravity';
import { angleOf } from '../flight.js';
import { invalidWaveAction } from '../sea/wave-action-boundary.js';
import { WaveActionOutletLedger, copyWaveActionOutlet, type WaveActionOutlet } from './action-outlet.js';
import { ST4, st4Rates, type SpectralCell } from './st4.js';
import { waveError } from './errors.js';
import {
  loadWaveTransport,
  type WaveTransportBuild,
  type WaveTransportKernel,
  type WaveTransportWorkCounts,
} from './transport-kernel.js';
import { regionWords } from '../world/memory.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';

/** The registry field of the waves: E(f, theta) per cell, m^2/(Hz rad), owned by {@link WaveSolver}. */
export const WAVE_SPECTRUM_FIELD: FieldDescriptor = {
  name: 'waveSpectrum',
  kind: 'uniformGrid',
  quantity: 'spectralDensity',
  unit: 'm^2/(Hz rad)',
  centring: 'cell',
};
/** The layout of a wave solver's regions: per cell (x fastest, then z), frequency-major spectra. */
export const WAVE_LAYOUT = 1;
/** Density of sea water, kg/m^3. */
export const SEA_WATER_DENSITY = 1025;
/** Density of fresh water, kg/m^3: a lake. */
export const FRESH_WATER_DENSITY = 1000;

const TWO_PI = 6.283185307179586;
const PI = 3.141592653589793;
const DEGREE = 0.017453292519943295;
const AIR_DENSITY = 1.225;
/** Kinematic viscosity of air at 15 C, m^2/s: Sutherland's law with the U.S. Standard Atmosphere (1976) constants over 1.225 kg/m^3. */
const AIR_VISCOSITY = 1.4607e-5;
/** Komen whitecapping. */
const C_DS = 2.36e-5;
const S_PM = 0.05495452665613635; // sqrt(3.02e-3)
/** Discrete interaction approximation. */
const LAMBDA = 0.25;
const C_NL4 = 3e7;
const ANGLE_PLUS = 11.48 * DEGREE;
const ANGLE_MINUS = 33.56 * DEGREE;
/** JONSWAP bottom friction, m^2/s^3. */
const C_BOTTOM = 0.038;
/** Battjes and Janssen. */
const BREAKER_INDEX = 0.73;
/** The limiter's share of the Phillips level, and the Phillips constant. */
const LIMITER = 0.1;
const ALPHA_PM = 8.1e-3;

/**
 * The wavenumber of waves of frequency `f` Hz in water `depth` m deep under gravity `g`: sigma^2 = g k tanh(k d), or with
 * `capillarity` (the surface tension over the water's density, m^3/s^2; 7.2e-5 for sea water) the capillary-gravity
 * relation sigma^2 = (g k + capillarity k^3) tanh(k d) (Lamb, Hydrodynamics, 6th ed. 1932, art. 267). 0, the default,
 * is gravity waves alone, exact to 1e-4 below 1 Hz.
 */
export function wavenumber(f: number, depth: number, g = gravityMagnitude(DEFAULT_GRAVITY), capillarity = 0): number {
  const sigma = TWO_PI * f,
    deep = (sigma * sigma) / g;
  if (capillarity > 0) return capillaryWavenumber(sigma, depth, g, capillarity);
  if (!(depth < 1e6)) return deep;
  if (!(depth > 0)) return 0;
  // Newton on F(k) = g k tanh(k d) - sigma^2, from the larger of the deep and shallow wavenumbers, both at most the root
  // (tanh(kd) <= 1 and <= kd); F is increasing and convex there, so Newton converges.
  const shallow = sigma / pow(g * depth, 0.5);
  let k = deep > shallow ? deep : shallow;
  for (let i = 0; i < 60; i++) {
    const kd = k * depth,
      t = tanhOf(kd),
      f0 = g * k * t - sigma * sigma,
      df = g * t + g * kd * (1 - t * t),
      next = k - f0 / df;
    if (!(next > 0)) {
      k = k / 2;
      continue;
    }
    const change = next > k ? next - k : k - next;
    k = next;
    if (change <= 1e-15 * k) break;
  }
  return k;
}

// Newton on F(k) = (g k + c k^3) tanh(k d) - sigma^2, c the capillarity. F is increasing and convex for k > 0 (each factor
// is positive, increasing and convex), so from any start Newton lands above the root after at most one step and then
// falls to it monotonically. The start is the deep-water bound min(sigma^2 / g, (sigma^2 / c)^(1/3)), above the deep root.
function capillaryWavenumber(sigma: number, depth: number, g: number, c: number): number {
  if (!(depth > 0)) return 0;
  const s2 = sigma * sigma,
    deep = !(depth < 1e6),
    gravity = s2 / g,
    capillary = pow(s2 / c, 1 / 3);
  let k = gravity < capillary ? gravity : capillary;
  for (let i = 0; i < 100; i++) {
    const kd = k * depth,
      t = deep ? 1 : tanhOf(kd),
      w = g * k + c * k * k * k,
      f0 = w * t - s2,
      df = (g + 3 * c * k * k) * t + (deep ? 0 : w * depth * (1 - t * t)),
      next = k - f0 / df;
    if (!(next > 0)) {
      k = k / 2;
      continue;
    }
    const change = next > k ? next - k : k - next;
    k = next;
    if (change <= 1e-15 * k) break;
  }
  return k;
}

/** The group velocity of waves of frequency `f` Hz in water `depth` m deep: 1/2 (1 + 2 k d / sinh 2 k d) sigma / k. */
export function groupVelocity(f: number, depth: number, g = gravityMagnitude(DEFAULT_GRAVITY)): number {
  const k = wavenumber(f, depth, g),
    sigma = TWO_PI * f;
  if (!(k > 0)) return 0;
  const kd = k * depth,
    factor = depth < 1e6 && kd < 20 ? 1 + (2 * kd) / sinhOf(2 * kd) : 1;
  return (0.5 * factor * sigma) / k;
}

/**
 * 1 - e^(-u), without the cancellation of `1 - exp(-u)` for small u: below |u| = 1/16 a Taylor series in Horner form,
 * u (1 - u/2 (1 - u/3 (... (1 - u/10)))), whose first dropped term is u^11 / 11!, under 3e-21 of the sum there. Not a
 * package export: the sea's surface (SEA-02) shares it.
 */
export function oneLessExp(u: number): number {
  if (u < 0.0625 && u > -0.0625) {
    let s = 1;
    for (let n = 10; n >= 2; n--) s = 1 - (u / n) * s;
    return u * s;
  }
  return 1 - exp(-u);
}

// tanh and sinh: below |x| = 1/32 through oneLessExp, so a wave in very shallow water (k d near 0) keeps its digits
// (1 - e^(-2x) cancels to 0 near k d = 1e-16 and the wavenumber's Newton step divided by it: KB-SEA-EXTREMES1).
function tanhOf(x: number): number {
  if (x > 20) return 1;
  if (x < 0.03125 && x > -0.03125) {
    const m = oneLessExp(2 * x);
    return m / (2 - m);
  }
  const e = exp(-2 * x);
  return (1 - e) / (1 + e);
}

function sinhOf(x: number): number {
  if (x < 0.03125 && x > -0.03125) return 0.5 * exp(x) * oneLessExp(2 * x);
  return 0.5 * (exp(x) - exp(-x));
}

/** A JONSWAP sea: significant height, peak period and the direction it travels toward. */
export interface SeaState {
  /** Significant wave height, m. */
  height: number;
  /** Peak period, s. */
  period: number;
  /** Direction the waves travel toward, radians from +x toward +z. */
  direction: number;
  /**
   * Peak enhancement gamma (default 3.3). 1 is the Pierson-Moskowitz sea (1964), and with the height and period free the
   * Bretschneider (1959) and ISSC two-parameter spectrum, 5/16 Hs^2 fp^4 f^-5 exp(-5/4 (fp / f)^4); larger is narrower.
   */
  peakedness?: number;
  /** How the energy spreads over direction (default `'cos2'`). See {@link WaveSpread}. */
  spread?: WaveSpread;
  /**
   * A share of the energy spread over every direction alike, 0 to 1 (default 0): the spread becomes (1 - blend) D +
   * blend / (2 pi), so its mean resultant length is (1 - blend) times the spread's (the "spread blend" of artists' oceans).
   */
  blend?: number;
}

/**
 * How a sea's energy spreads over direction at each frequency f about its direction theta0 (r = f / f_p):
 * - `'cos2'` (the default): (2 / pi) cos^2(theta - theta0) over the half plane the sea travels toward;
 * - `{n}`: cos^n(theta - theta0) over that half plane (DNV-RP-C205 3.5.8.4: n of 2 to 4 for a wind sea, 6 or more for a
 *   swell);
 * - `{s}`: the cos-2s spread of Longuet-Higgins, Cartwright and Smith (1963), cos^(2 s)((theta - theta0) / 2), its s
 *   following Mitsuyasu et al. (1975), s r^5 below the peak and s r^-2.5 above, so `s` is the peak's s_max (Goda and
 *   Suzuki 1975: 10 for a wind sea, 25 for a young swell, 75 for an old one), or s at every frequency with `constant`;
 * - `'donelan'`: sech^2(beta (theta - theta0)) of Donelan, Hamilton and Hui (1985), beta = 2.61 r^1.3 for 0.56 < r < 0.95
 *   and 2.28 r^-1.3 for 0.95 <= r < 1.6, their 1.24 below 0.56, and Banner's (1990) 10^(-0.4 + 0.8393 exp(-0.567 ln r^2))
 *   from 1.6 up (1.24 at 1.6, broadening to 0.40 far above the peak);
 * - `{poisson}`: the Poisson kernel of Lygre and Krogstad (1986) for a swell, (1 - x^2) / (2 pi (1 + x^2 - 2 x
 *   cos(theta - theta0))), 0 <= x < 1 (0 is every direction alike; its mean resultant length is x);
 * - `{hasselmann}`: cos-2s with Hasselmann, Dunckel and Ewing's (1980) s(f) from the JONSWAP buoys, 6.97 r^4.06 below
 *   1.05 f_p and 9.77 r^(-2.33 - 1.45 (U / c_p - 1.17)) above, the number being U / c_p, the wind speed at 10 m over the
 *   peak's phase speed (0.83 for a fully developed sea, larger for a young one; 0.5 to 10 here).
 * Each but `'cos2'` is normalised on the direction grid at each frequency, so the frequency spectrum is kept exactly.
 */
export type WaveSpread =
  | 'cos2'
  | 'donelan'
  | { readonly s: number; readonly constant?: boolean }
  | { readonly n: number }
  | { readonly poisson: number }
  | { readonly hasselmann: number };

/**
 * The JONSWAP spectrum E(f) shape, alpha g^2 (2 pi)^-4 f^-5 exp(-5/4 (f_p / f)^4) gamma^r with r = exp(-(f - f_p)^2 /
 * (2 s^2 f_p^2)), s = 0.07 below the peak and 0.09 above (Hasselmann et al. 1973), times the state's spread about the
 * direction (cos^2 by default), scaled to the height asked for, on the grid of `out`. A peakedness of 1 is the
 * Pierson-Moskowitz and Bretschneider spectrum; {@link tma} is the same sea in water of finite depth.
 */
export function jonswap(
  state: SeaState,
  out: WaveSpectrumSample,
  g = gravityMagnitude(DEFAULT_GRAVITY),
): WaveSpectrumSample {
  return jonswapFamily('JONSWAP', state, out, g, false);
}

/**
 * The TMA spectrum of a sea in water of the depth `out.depth` (Bouws, Gunther, Rosenthal and Vincent 1985): the JONSWAP
 * spectrum of {@link jonswap} times Kitaigorodskii, Krasitskii and Zaslavskii's (1975) depth factor phi = (k^-3 dk/df) /
 * (k_inf^-3 dk_inf/df) = tanh^2(k d) / (1 + 2 k d / sinh(2 k d)), so its tail is the depth-free wavenumber spectrum
 * alpha k^-3 / 2 and it falls to f^-3 in shallow water, scaled to the height asked for. `depth` Infinity is JONSWAP.
 *
 * @example
 * const spectrum = { frequencies, directions, energy: new Float64Array(frequencies.length * directions.length), depth: 12, density: 1025 };
 * tma({ height: 1.5, period: 9, direction: 0, spread: 'donelan' }, spectrum);
 */
export function tma(
  state: SeaState,
  out: WaveSpectrumSample,
  g = gravityMagnitude(DEFAULT_GRAVITY),
): WaveSpectrumSample {
  return jonswapFamily('TMA', state, out, g, true);
}

function jonswapFamily(
  name: string,
  state: SeaState,
  out: WaveSpectrumSample,
  g: number,
  shallow: boolean,
): WaveSpectrumSample {
  const { height, period, direction, peakedness = 3.3, spread, blend = 0 } = state ?? {};
  if (
    !(
      height >= 0 &&
      period > 0 &&
      peakedness > 0 &&
      blend >= 0 &&
      blend <= 1 &&
      [height, period, direction, peakedness, g].every(Number.isFinite) &&
      g > 0
    )
  )
    throw waveError(
      'unsupported',
      `${name} needs nonnegative height, positive period, peak enhancement and gravity, finite direction and a blend of 0 to 1; pass a resolved sea state in SI units.`,
    );
  checkSpectrumGrid(name, out);
  const depth = out.depth;
  if (shallow && !(depth > 0))
    throw waveError(
      'unsupported',
      `TMA needs a depth above 0 m (Infinity for deep water; got ${depth}); set the spectrum's depth.`,
    );
  const fs = out.frequencies,
    fp = 1 / period,
    shape = new Float64Array(fs.length);
  for (let i = 0; i < fs.length; i++) {
    const f = fs[i]!,
      s = f <= fp ? 0.07 : 0.09,
      r = exp(-((f - fp) * (f - fp)) / (2 * s * s * fp * fp)),
      ef =
        ((g * g) / (TWO_PI * TWO_PI * TWO_PI * TWO_PI)) * pow(f, -5) * exp(-1.25 * pow(fp / f, 4)) * pow(peakedness, r);
    shape[i] = shallow && depth < Infinity ? ef * depthFactor(f, depth, g) : ef;
  }
  const energy = new Float64Array(out.energy.length);
  addSeaSystem(name, out, shape, fp, height, direction, spread, energy, blend);
  out.energy.set(energy);
  return out;
}

/** Kitaigorodskii's depth factor phi(f, d), the TMA spectrum's ratio to JONSWAP: 1 in deep water, (k d)^2 / 2 in shallow. */
function depthFactor(f: number, depth: number, g: number): number {
  const kd = wavenumber(f, depth, g) * depth,
    t = tanhOf(kd);
  return (t * t) / (1 + (2 * kd) / sinhOf(2 * kd));
}

/** Refuses a spectrum buffer that is not a nonempty, increasing, finite grid with an energy word per bin. */
function checkSpectrumGrid(name: string, out: WaveSpectrumSample): void {
  const { frequencies: fs, directions: ds, energy } = out ?? {};
  if (!(fs?.length && ds?.length && energy?.length === fs.length * ds.length && typeof energy.set === 'function'))
    throw waveError(
      'unsupported',
      `${name} needs a nonempty frequency and direction grid and an energy word per bin; pass a matching spectrum buffer.`,
    );
  let previous = 0;
  for (const frequency of fs) {
    if (!(frequency > previous && Number.isFinite(frequency)))
      throw waveError(
        'unsupported',
        `The ${name} frequencies must increase from positive finite hertz; fix the frequency grid.`,
      );
    previous = frequency;
  }
  if (!ds.every(Number.isFinite))
    throw waveError('unsupported', `${name} directions must be finite radians; fix the direction grid.`);
}

/** Refuses a spread that is not one of {@link WaveSpread}'s forms with its number in range. */
function checkSpread(name: string, spread: WaveSpread | undefined): void {
  if (spread === undefined || spread === 'cos2' || spread === 'donelan') return;
  const o = spread as { s?: unknown; n?: unknown; poisson?: unknown; hasselmann?: unknown; constant?: unknown };
  const ok =
    typeof o === 'object' &&
    o !== null &&
    (('s' in o &&
      typeof o.s === 'number' &&
      o.s >= 0 &&
      o.s < Infinity &&
      (o.constant === undefined || typeof o.constant === 'boolean')) ||
      ('n' in o && typeof o.n === 'number' && o.n > 0 && o.n < Infinity) ||
      ('poisson' in o && typeof o.poisson === 'number' && o.poisson >= 0 && o.poisson < 1) ||
      ('hasselmann' in o && typeof o.hasselmann === 'number' && o.hasselmann >= 0.5 && o.hasselmann <= 10));
  if (!ok)
    throw waveError(
      'unsupported',
      `${name}'s spread is 'cos2', 'donelan', {s} (s 0 or more), {n} (n above 0), {poisson} (0 to below 1) or {hasselmann} (U / c_p 0.5 to 10); pass one of them.`,
    );
}

/**
 * Adds one sea system to `into` on `out`'s grid: the frequency shape `shape` (any scale) spread over direction about
 * `direction` by `spread` (r = f / fp), scaled so the system's variance is height^2 / 16 on the grid. `into` is changed
 * only when the whole system is resolved.
 */
function addSeaSystem(
  name: string,
  out: WaveSpectrumSample,
  shape: Float64Array,
  fp: number,
  height: number,
  direction: number,
  spread: WaveSpread | undefined,
  into: Float64Array,
  blend = 0,
): void {
  checkSpread(name, spread);
  if (!(blend >= 0 && blend <= 1))
    throw waveError(
      'unsupported',
      `${name}'s blend toward every direction is 0 to 1 (got ${blend}); pass one in range.`,
    );
  if (height === 0) return;
  const { frequencies: fs, directions: ds } = out,
    nf = fs.length,
    nd = ds.length,
    dtheta = TWO_PI / nd,
    candidate = new Float64Array(nf * nd),
    weight = new Float64Array(nd);
  let total = 0;
  for (let i = 0; i < nf; i++) {
    const ef = shape[i]!,
      df = bandWidth(fs, i);
    spreadWeights(name, spread, ds, direction, fs[i]! / fp, weight, blend);
    for (let j = 0; j < nd; j++) {
      const e = ef * weight[j]!;
      candidate[i * nd + j] = e;
      total += e * df * dtheta;
    }
  }
  const scale = (height * height) / 16 / total;
  if (!(scale > 0 && Number.isFinite(scale)))
    throw waveError(
      'unsupported',
      `The ${name} peak or energy is unresolved; use a representable height and a frequency grid around the peak.`,
    );
  for (let k = 0; k < candidate.length; k++) {
    candidate[k]! *= scale;
    if (!Number.isFinite(candidate[k]))
      throw waveError(
        'unsupported',
        `${name} normalization exceeds the spectrum range; reduce the height or use a resolved grid.`,
      );
  }
  for (let k = 0; k < candidate.length; k++) into[k]! += candidate[k]!;
}

/** The spread's weights over the directions at r = f / fp: 'cos2' as (2 / pi) cos^2, the others summing to 1 / dtheta. */
function spreadWeights(
  name: string,
  spread: WaveSpread | undefined,
  ds: Float64Array,
  direction: number,
  r: number,
  weight: Float64Array,
  blend = 0,
): void {
  const nd = ds.length;
  if ((spread === undefined || spread === 'cos2') && blend === 0) {
    for (let j = 0; j < nd; j++) {
      const c = cos(ds[j]! - direction);
      weight[j] = c > 0 ? (2 / PI) * c * c : 0;
    }
    return;
  }
  let sum = 0;
  for (let j = 0; j < nd; j++) {
    let d = ds[j]! - direction;
    d -= TWO_PI * Math.round(d / TWO_PI);
    let w: number;
    if (spread === undefined || spread === 'cos2') {
      const c = cos(d);
      w = c > 0 ? c * c : 0;
    } else if (spread === PHILLIPS_SPREAD) {
      const c = cos(d);
      w = c * c;
    } else if (spread === 'donelan') {
      const beta =
          r > 0.56 && r < 0.95
            ? 2.61 * pow(r, 1.3)
            : r >= 0.95 && r < 1.6
              ? 2.28 * pow(r, -1.3)
              : r >= 1.6
                ? pow(10, -0.4 + 0.8393 * exp(-0.567 * ln(r * r)))
                : 1.24,
        e = exp(-2 * beta * (d < 0 ? -d : d));
      w = (4 * e) / ((1 + e) * (1 + e));
    } else if ('s' in spread) {
      const s = spread.constant ? spread.s : spread.s * (r <= 1 ? pow(r, 5) : pow(r, -2.5));
      w = pow((1 + cos(d)) / 2, s);
    } else if ('hasselmann' in spread) {
      const s = r < 1.05 ? 6.97 * pow(r, 4.06) : 9.77 * pow(r, -2.33 - 1.45 * (spread.hasselmann - 1.17));
      w = pow((1 + cos(d)) / 2, s);
    } else if ('n' in spread) {
      const c = cos(d);
      w = c > 0 ? pow(c, spread.n) : 0;
    } else {
      const x = spread.poisson;
      w = (1 - x * x) / (1 + x * x - 2 * x * cos(d));
    }
    weight[j] = w;
    sum += w;
  }
  if (!(sum > 0 && sum < Infinity))
    throw waveError(
      'unsupported',
      `${name}'s spread is narrower than the direction grid resolves; use more directions or a wider spread.`,
    );
  const unit = (1 - blend) / (sum * (TWO_PI / nd)),
    even = blend / TWO_PI;
  for (let j = 0; j < nd; j++) weight[j] = weight[j]! * unit + even;
}

/** Tessendorf's |k^ . w^|^2, cos^2 over the whole circle: the {@link phillips} spectrum's own spread. */
const PHILLIPS_SPREAD = { n: 2 } as const satisfies WaveSpread;

/** A wind sea for {@link phillips}. */
export interface PhillipsSea {
  /** Wind speed, m/s, above 0: the largest waves' length L = V^2 / g. */
  wind: number;
  /** Direction the wind blows toward, radians from +x toward +z. */
  direction: number;
  /** Significant wave height the spectrum is scaled to, m (the role of Tessendorf's constant A). */
  height: number;
  /** Tessendorf's small-wave cut l, m: the spectrum times exp(-k^2 l^2) (default 0, none). */
  small?: number;
  /** How the energy spreads over direction (default Tessendorf's cos^2 over the whole circle, waves both ways). */
  spread?: WaveSpread;
  /** A share spread over every direction alike, 0 to 1 (default 0). */
  blend?: number;
}

/**
 * The Phillips spectrum of J. Tessendorf, "Simulating Ocean Water" (SIGGRAPH 2001 course notes), the FFT ocean's
 * spectrum: P(k) = A exp(-1 / (k L)^2) / k^4 |k^ . w^|^2 exp(-k^2 l^2), L = V^2 / g, written as E(f, theta) = P k dk/df on
 * the grid of `out` (its depth's dispersion relation) and scaled to `height` in place of A. In deep water its frequency
 * shape is Pierson-Moskowitz's with f_p = 0.8^(1/4) g / (2 pi V) and its wavenumber spectrum peaks at sqrt(2/3) / L.
 *
 * @example
 * phillips({ wind: 12, direction: 0, height: 2.5 }, spectrum);
 */
export function phillips(
  sea: PhillipsSea,
  out: WaveSpectrumSample,
  g = gravityMagnitude(DEFAULT_GRAVITY),
): WaveSpectrumSample {
  const { wind, direction, height, small = 0, spread = PHILLIPS_SPREAD, blend = 0 } = sea ?? {};
  if (!(wind > 0 && height >= 0 && small >= 0 && g > 0 && [wind, direction, height, small, g].every(Number.isFinite)))
    throw waveError(
      'unsupported',
      'Phillips needs a wind speed and gravity above 0, a nonnegative height and small-wave cut, and a finite direction; pass them in SI units.',
    );
  checkSpectrumGrid('Phillips', out);
  const depth = out.depth;
  if (!(depth > 0))
    throw waveError(
      'unsupported',
      `Phillips needs a depth above 0 m (Infinity for deep water; got ${depth}); set the spectrum's depth.`,
    );
  const fs = out.frequencies,
    big = (wind * wind) / g,
    shape = new Float64Array(fs.length);
  for (let i = 0; i < fs.length; i++) {
    const k = wavenumber(fs[i]!, depth, g),
      kl = k * big;
    // P k dk/df with dk/df = 2 pi / c_g; k^-3 / c_g scaled by L^3 and the peak's c_g out so it never overflows.
    shape[i] = (exp(-1 / (kl * kl) - k * k * small * small) * pow(kl, -3)) / groupVelocity(fs[i]!, depth, g);
  }
  const energy = new Float64Array(out.energy.length);
  addSeaSystem(
    'Phillips',
    out,
    shape,
    (pow(0.8, 0.25) * g) / (TWO_PI * wind),
    height,
    direction,
    spread,
    energy,
    blend,
  );
  out.energy.set(energy);
  return out;
}

/**
 * Sums spectra on one grid into `out` (which may be one of them): a wind sea and any number of swells, each made by
 * its own family, spread and direction, as one sea. The moments add, so the height is the root sum of squares
 * (DNV-RP-C205 3.5.7.2). Every part must share `out`'s frequencies, directions and depth.
 *
 * @example
 * sumSpectra(sea, jonswap(wind, grid()), jonswap(swell, grid()), tma(groundSwell, grid()));
 */
export function sumSpectra(out: WaveSpectrumSample, ...parts: readonly WaveSpectrumSample[]): WaveSpectrumSample {
  checkSpectrumGrid('sumSpectra', out);
  const { frequencies: fs, directions: ds } = out,
    energy = new Float64Array(out.energy.length);
  if (parts.length === 0)
    throw waveError('unsupported', 'sumSpectra needs at least one spectrum to sum; pass the parts.');
  for (const part of parts) {
    const same =
      part?.frequencies?.length === fs.length &&
      part.directions?.length === ds.length &&
      part.energy?.length === energy.length &&
      (part.depth === out.depth || (Number.isNaN(part.depth) && Number.isNaN(out.depth))) &&
      fs.every((f, i) => f === part.frequencies[i]) &&
      ds.every((d, j) => d === part.directions[j]);
    if (!same)
      throw waveError(
        'unsupported',
        "sumSpectra's parts share the output's frequencies, directions and depth; write each part on the same grid.",
      );
    for (let k = 0; k < energy.length; k++) {
      const e = part.energy[k]!;
      if (!(e >= 0 && e < Infinity))
        throw waveError(
          'unsupported',
          `sumSpectra's energies are finite and at least 0 (got ${e}); pass resolved spectra.`,
        );
      energy[k]! += e;
    }
  }
  out.energy.set(energy);
  return out;
}

/** One sea system of an {@link ochiHubble} spectrum. */
export interface OchiHubbleSystem {
  /** The system's significant height, m. */
  height: number;
  /** Its modal (peak) period, s. */
  period: number;
  /** Its shape lambda, above 0: 1 is the Bretschneider spectrum, larger is narrower (Ochi's fits run 0.5 to 10). */
  shape: number;
  /** Direction it travels toward, radians from +x toward +z. */
  direction: number;
  /** How its energy spreads over direction (default `'cos2'`). */
  spread?: WaveSpread;
  /** A share spread over every direction alike, 0 to 1 (default 0). */
  blend?: number;
}

/**
 * The Ochi-Hubble six-parameter spectrum (M. K. Ochi and E. N. Hubble, "Six-parameter wave spectra", Proc. 15th Coastal
 * Engineering Conference, 1976; DNV-RP-C205 3.5.7.5): a sum of systems, each (1/4) [(4 lambda + 1) / 4 w_m^4]^lambda /
 * Gamma(lambda) H^2 w^-(4 lambda + 1) exp(-(4 lambda + 1) / 4 (w_m / w)^4), so each peaks at its modal frequency w_m and
 * holds height^2 / 16; two systems (a swell and a wind sea) make the six parameters, and the sea's height is the root sum
 * of squares. Each system is scaled to its height on the grid of `out`.
 *
 * @example
 * ochiHubble([
 *   { height: 2.5, period: 13, shape: 3, direction: 0.3, spread: { s: 75 } },
 *   { height: 1.6, period: 6, shape: 1.2, direction: -0.5, spread: 'donelan' },
 * ], spectrum);
 */
export function ochiHubble(systems: readonly OchiHubbleSystem[], out: WaveSpectrumSample): WaveSpectrumSample {
  if (!(Array.isArray(systems) && systems.length > 0 && systems.length <= 16))
    throw waveError(
      'unsupported',
      'Ochi-Hubble needs 1 to 16 sea systems (two make its six parameters); pass an array of them.',
    );
  checkSpectrumGrid('Ochi-Hubble', out);
  const fs = out.frequencies,
    energy = new Float64Array(out.energy.length),
    shape = new Float64Array(fs.length);
  for (const system of systems) {
    const { height, period, shape: lambda, direction, spread, blend = 0 } = system ?? {};
    if (!(height >= 0 && period > 0 && lambda > 0 && [height, period, lambda, direction].every(Number.isFinite)))
      throw waveError(
        'unsupported',
        'An Ochi-Hubble system needs a nonnegative height, a positive period and shape, and a finite direction; pass them in SI units.',
      );
    const fm = 1 / period,
      q = 4 * lambda + 1;
    // Divided by its value at the peak, so it never overflows: ln x + (x^-4 - 1) / 4 is 0 at x = 1 and above elsewhere.
    for (let i = 0; i < fs.length; i++) {
      const x = fs[i]! / fm;
      shape[i] = exp(-q * (ln(x) + (pow(x, -4) - 1) / 4));
    }
    addSeaSystem('Ochi-Hubble', out, shape, fm, height, direction, spread, energy, blend);
  }
  out.energy.set(energy);
  return out;
}

/** A sea for {@link torsethaugen}: its total significant height and peak period, and where its two systems travel. */
export interface TorsethaugenSea {
  /** Significant wave height of the whole sea, m. */
  height: number;
  /** Peak period of the whole sea, s. */
  period: number;
  /** Direction the wind sea travels toward, radians from +x toward +z. */
  direction: number;
  /** Direction the swell travels toward (default `direction`). */
  swellDirection?: number;
  /** How the wind sea spreads over direction (default `'cos2'`). */
  spread?: WaveSpread;
  /** How the swell spreads over direction (default `spread`). */
  swellSpread?: WaveSpread;
  /** A share of each system spread over every direction alike, 0 to 1 (default 0). */
  blend?: number;
}

/**
 * The Torsethaugen two-peak spectrum, the simplified form of K. Torsethaugen and S. Haver, "Simplified double peak
 * spectral model for ocean waves" (ISOPE 2004; DNV-RP-C205 2010, Appendix A.2), from the height and peak period alone:
 * the fully developed peak period Tf = 6.6 Hs^(1/3) parts a wind-dominated sea (Tp <= Tf) from a swell-dominated one, and
 * two JONSWAP systems with an f^-4 tail, fn^-4 exp(-fn^-4) gamma^exp(-(fn - 1)^2 / (2 sigma^2)), fn = f Tp_j, share the height:
 * - wind dominated: the wind sea r Hs at Tp with gamma = 35 (2 pi Hw / (g Tp^2))^0.857 and the swell sqrt(1 - r^2) Hs at
 *   Tf + 2 s with gamma 1, r = 0.7 + 0.3 exp(-(2 (Tf - Tp) / (Tf - 2 sqrt Hs))^2);
 * - swell dominated: the swell r Hs at Tp with gamma = 35 (2 pi Hs / (g Tf^2))^0.857 (1 + 6 (Tp - Tf) / (25 - Tf)) and the
 *   wind sea sqrt(1 - r^2) Hs at 6.6 Hw^(1/3) with gamma 1, r = 0.6 + 0.4 exp(-((Tp - Tf) / (0.3 (25 - Tf)))^2).
 * Each system is scaled to its height on the grid (the paper's G0 A_gamma normalisation, exactly), and a gamma below 1 (a
 * sea under about 1.2 m) is held at 1, the JONSWAP range where A_gamma is defined. Tf is the Norwegian shelf's fit for a
 * 370 km fetch, in metres and seconds.
 *
 * @example
 * torsethaugen({ height: 4, period: 14, direction: 0, swellDirection: 0.6, swellSpread: { s: 75 } }, spectrum);
 */
export function torsethaugen(
  sea: TorsethaugenSea,
  out: WaveSpectrumSample,
  g = gravityMagnitude(DEFAULT_GRAVITY),
): WaveSpectrumSample {
  const { height: hs, period: tp, direction, spread } = sea ?? {},
    swellDirection = sea?.swellDirection ?? direction,
    swellSpread = sea?.swellSpread ?? spread;
  if (!(hs >= 0 && tp > 0 && g > 0 && [hs, tp, direction, swellDirection, g].every(Number.isFinite)))
    throw waveError(
      'unsupported',
      'Torsethaugen needs a nonnegative height, positive period and gravity, and finite directions; pass a sea in SI units.',
    );
  const tf = 6.6 * pow(hs, 1 / 3);
  if (!(tf < 25))
    throw waveError(
      'unsupported',
      `Torsethaugen's fully developed period 6.6 Hs^(1/3) is below 25 s (Hs below 54.3 m; got ${hs} m); pass a smaller height.`,
    );
  checkSpectrumGrid('Torsethaugen', out);
  const energy = new Float64Array(out.energy.length);
  if (hs > 0) {
    let r: number, wind: [number, number, number], swell: [number, number, number];
    if (tp <= tf) {
      const e = (2 * (tf - tp)) / (tf - 2 * pow(hs, 0.5));
      r = 0.7 + 0.3 * exp(-e * e);
      const hw = r * hs;
      wind = [hw, tp, 35 * pow((TWO_PI * hw) / (g * tp * tp), 0.857)];
      swell = [pow(1 - r * r, 0.5) * hs, tf + 2, 1];
    } else {
      const e = (tp - tf) / (0.3 * (25 - tf));
      r = 0.6 + 0.4 * exp(-e * e);
      swell = [r * hs, tp, 35 * pow((TWO_PI * hs) / (g * tf * tf), 0.857) * (1 + (6 * (tp - tf)) / (25 - tf))];
      const hw = pow(1 - r * r, 0.5) * hs;
      wind = [hw, 6.6 * pow(hw, 1 / 3), 1];
    }
    const fs = out.frequencies,
      shape = new Float64Array(fs.length);
    for (const [h, t, gamma0, dir, spr] of [
      [...wind, direction, spread],
      [...swell, swellDirection, swellSpread],
    ] as [number, number, number, number, WaveSpread | undefined][]) {
      if (!(h > 0)) continue;
      const gamma = gamma0 > 1 ? gamma0 : 1;
      for (let i = 0; i < fs.length; i++) {
        const fn = fs[i]! * t,
          s = fn < 1 ? 0.07 : 0.09,
          u = pow(fn, -4);
        shape[i] = u * exp(-u) * pow(gamma, exp(-((fn - 1) * (fn - 1)) / (2 * s * s)));
      }
      addSeaSystem('Torsethaugen', out, shape, 1 / t, h, dir, spr, energy, sea.blend ?? 0);
    }
  }
  out.energy.set(energy);
  return out;
}

/** A wind sea from its wind alone, gravity waves to capillary ripples: the input of {@link elfouhaily}. */
export interface WindSea {
  /** Wind speed 10 m above the water, m/s, 3 to 30. */
  wind: number;
  /** Direction the wind blows (and the waves run) toward, radians from +x toward +z. */
  direction: number;
  /** Inverse wave age U10 / c_p, 0.84 (a fully developed sea, the default) to 5 (a young sea short of fetch). */
  inverseWaveAge?: number;
  /** Surface tension of the water, N/m, 0.01 to 0.1 (default 0.0735, sea water at 20 C). */
  surfaceTension?: number;
}

/** Sea water's surface tension at 20 C, N/m: the default of {@link elfouhaily}. */
export const SEA_SURFACE_TENSION = 0.0735;

/**
 * The unified directional spectrum of Elfouhaily, Chapron, Katsaros and Vandemark (1997), "A unified directional spectrum
 * for long and short wind-driven waves", J. Geophys. Res. 102(C7), 15781-15796, doi:10.1029/97JC00467: one spectrum
 * from the spectral peak to the gravity-capillary waves of 1.7 cm, from the wind speed and the sea's wave age, so a sea
 * synthesised from it has the measured slopes of a wind-roughened surface (sun glitter), not only its heights. Written
 * on the grid of `out` (its frequencies may run to capillary waves, about 300 Hz): E(f, theta) = S(k) Phi(k, theta)
 * dk/df, the wavenumber of each frequency from the capillary-gravity dispersion relation over the spectrum's depth.
 *
 * The paper's equations: S(k) = k^-3 (B_l + B_h) (30); the long waves B_l = 1/2 alpha_p (c_p / c) F_p (31) with F_p =
 * L_PM J_p exp(-Omega / sqrt(10) (sqrt(k / k_p) - 1)) (32), L_PM = exp(-5/4 (k_p / k)^2), J_p = gamma^Gamma, Gamma =
 * exp(-(sqrt(k / k_p) - 1)^2 / (2 sigma^2)), gamma = 1.7 (Omega < 1) or 1.7 + 6 log10(Omega), sigma = 0.08 (1 + 4
 * Omega^-3), k_p = g Omega^2 / U10^2 (2, 3), alpha_p = 6e-3 sqrt(Omega) (34); the short waves B_h = 1/2 alpha_m (c_m / c)
 * F_m (40), F_m = L_PM exp(-1/4 (k / k_m - 1)^2) (41, with the long waves' L_PM as the paper's Figure 10b draws it: (41)
 * alone gives B_h an elevation variance that grows without bound toward long waves), c_m = sqrt(2 g / k_m), k_m = sqrt(g
 * / (T / rho)) (370 rad/m for sea water), alpha_m = 1e-2 (1 + ln(u* / c_m)) for u* < c_m, 1e-2 (1 + 3 ln(u* / c_m))
 * above (44); the phase speed c = sqrt(g / k (1 + (k / k_m)^2)) (24); the spread Phi = (1 + Delta cos 2 phi) / (2 pi)
 * (49) with Delta = tanh(ln 2 / 4 + 4 (c / c_p)^2.5 + 0.13 (u* / c_m) (c_m / c)^2.5) (57, 59). The friction velocity is u*
 * = sqrt(C_D) U10 with Wu's drag coefficient C_D = (0.8 + 0.065 U10) 1e-3 (J. Wu, "Wind-stress coefficients over sea
 * surface from breeze to hurricane", J. Geophys. Res. 87(C12), 1982), as the paper's section 6.3 takes it (u* = 0.38 m/s
 * at 10 m/s, its Figure 11).
 *
 * The paper's spectrum is centrosymmetric: it does not say which way a wave runs. Here every wave runs into the wind's
 * half plane, Phi doubled there (a wave across the wind split between both sides), which keeps every even moment of the
 * surface: its heights and its slopes up and across the wind.
 * @throws MargoError (code 'unsupported', help link wave-spectrum) for a wind, direction, wave age or surface tension out
 * of range, or a grid that is not positive increasing frequencies with an energy word per bin.
 */
export function elfouhaily(
  sea: WindSea,
  out: WaveSpectrumSample,
  g = gravityMagnitude(DEFAULT_GRAVITY),
): WaveSpectrumSample {
  const { wind, direction, inverseWaveAge = 0.84, surfaceTension = SEA_SURFACE_TENSION } = sea ?? ({} as WindSea);
  if (!(wind >= 3 && wind <= 30))
    throw waveError('unsupported', `Elfouhaily's spectrum takes a wind of 3 to 30 m/s at 10 m (got ${wind}).`);
  if (!Number.isFinite(direction))
    throw waveError('unsupported', `A wind sea's direction is finite radians (got ${direction}).`);
  if (!(inverseWaveAge >= 0.84 && inverseWaveAge <= 5))
    throw waveError(
      'unsupported',
      `Elfouhaily's inverse wave age runs from 0.84 (fully developed) to 5 (young) (got ${inverseWaveAge}).`,
    );
  if (!(surfaceTension >= 0.01 && surfaceTension <= 0.1))
    throw waveError(
      'unsupported',
      `A surface tension is 0.01 to 0.1 N/m (got ${surfaceTension}); sea water is 0.0735.`,
    );
  if (!(g > 0 && Number.isFinite(g))) throw waveError('unsupported', `Gravity is finite above 0 (got ${g}).`);
  const { frequencies: fs, directions: ds, energy, depth, density } = out ?? ({} as WaveSpectrumSample);
  if (!(fs?.length && ds?.length && energy?.length === fs.length * ds.length && typeof energy.set === 'function'))
    throw waveError(
      'unsupported',
      "Elfouhaily's spectrum needs a nonempty frequency and direction grid and an energy word per bin; pass a matching spectrum buffer.",
    );
  let previous = 0;
  for (const frequency of fs)
    if (!(frequency > previous && Number.isFinite(frequency)))
      throw waveError(
        'unsupported',
        'The frequencies must increase from positive finite hertz; fix the frequency grid.',
      );
    else previous = frequency;
  if (!ds.every(Number.isFinite))
    throw waveError('unsupported', 'The directions must be finite radians; fix the direction grid.');
  if (!(depth >= 0) || (depth > 0 && !(density > 0 && Number.isFinite(density))))
    throw waveError(
      'unsupported',
      `A spectrum's depth is at least 0 and its density finite above 0 (got ${depth}, ${density}).`,
    );
  if (!(depth >= 1e-3)) {
    energy.fill(0);
    return out;
  }
  const nf = fs.length,
    nd = ds.length,
    capillarity = surfaceTension / density,
    km = Math.sqrt(g / capillarity),
    cm = Math.sqrt((2 * g) / km),
    omegaAge = inverseWaveAge,
    kp = (g * omegaAge * omegaAge) / (wind * wind),
    phase = (k: number): number => Math.sqrt((g / k) * (1 + (k / km) * (k / km))),
    cp = phase(kp),
    alphaP = 6e-3 * Math.sqrt(omegaAge),
    gamma = omegaAge <= 1 ? 1.7 : 1.7 + (6 * ln(omegaAge)) / ln(10),
    sigma = 0.08 * (1 + 4 / (omegaAge * omegaAge * omegaAge)),
    friction = Math.sqrt((0.8 + 0.065 * wind) * 1e-3) * wind,
    ratio = friction / cm,
    alphaM = 1e-2 * (ratio < 1 ? 1 + ln(ratio) : 1 + 3 * ln(ratio)),
    deep = !(depth < 1e6);
  for (let i = 0; i < nf; i++) {
    const f = fs[i]!,
      w = TWO_PI * f,
      k = wavenumber(f, depth, g, capillarity),
      c = phase(k),
      root = Math.sqrt(k / kp) - 1,
      lpm = exp(-1.25 * (kp / k) * (kp / k)),
      jp = pow(gamma, exp(-(root * root) / (2 * sigma * sigma))),
      bl = 0.5 * alphaP * (cp / c) * lpm * jp * exp((-omegaAge / Math.sqrt(10)) * root),
      bh = 0.5 * alphaM * (cm / c) * lpm * exp(-0.25 * (k / km - 1) * (k / km - 1)),
      s = (bl + bh) / (k * k * k),
      delta = tanhOf(ln(2) / 4 + 4 * pow(c / cp, 2.5) + 0.13 * ratio * pow(cm / c, 2.5)),
      // dk/df = 2 pi / c_g, c_g = d(w^2)/dk / (2 w), from the dispersion relation the sea itself solves.
      t = deep ? 1 : tanhOf(k * depth),
      slope = (g + 3 * capillarity * k * k) * t + (deep ? 0 : (g * k + capillarity * k * k * k) * depth * (1 - t * t)),
      dkdf = (TWO_PI * 2 * w) / slope;
    for (let j = 0; j < nd; j++) {
      const a = ds[j]! - direction,
        along = cos(a),
        half = along > 1e-9 ? 2 : along < -1e-9 ? 0 : 1;
      energy[i * nd + j] = half > 0 ? ((s * half * (1 + delta * cos(2 * a))) / TWO_PI) * dkdf : 0;
    }
  }
  return out;
}

/** The width of frequency bin i of a log-spaced grid, Hz. */
export function bandWidth(fs: Float64Array, i: number): number {
  const n = fs.length;
  if (n === 1) return fs[0]!;
  const lo = i > 0 ? (fs[i]! + fs[i - 1]!) / 2 : fs[0]! - (fs[1]! - fs[0]!) / 2,
    hi = i < n - 1 ? (fs[i]! + fs[i + 1]!) / 2 : fs[n - 1]! + (fs[n - 1]! - fs[n - 2]!) / 2;
  return hi - lo;
}

/**
 * The period of a wind sea's significant waves, s, from its significant height and 10 m wind, by Toba's 3/2 power law
 * (Y. Toba, "Local balance in the air-sea boundary processes. I. On the growth process of wind waves", J. Oceanogr. Soc.
 * Japan 28, 109-120, 1972; read through V. E. Zakharov, S. I. Badulin, P. A. Hwang and G. Caulliez, "Universality of
 * sea wave growth and its physical roots", J. Fluid Mech. 780, 503-535, 2015, https://arxiv.org/abs/1411.7235):
 * g Hs / u*^2 = B (g Ts / u*)^(3/2) with B 0.062, so Ts = (u* / g) (g Hs / (B u*^2))^(2/3). The friction velocity is
 * u* = U10 sqrt(Cd) with Garratt's neutral drag coefficient over water, 10^3 Cd = 0.75 + 0.067 U10 (J. R. Garratt, "Review
 * of drag coefficients over oceans and continents", Mon. Wea. Rev. 105, 915-929, 1977; fitted to 21 m/s, extrapolated
 * past it). It is the law of a growing wind sea, so it is the period that goes with a hindcast's height and wind when
 * the hindcast gives no period (a storm sea has no swell to add one).
 *
 * @example
 * tobaPeriod(7.1, 23.5); // about 10.6 s: the Edmund Fitzgerald's sea at 0015 UTC 11 November 1975
 */
export function tobaPeriod(height: number, windSpeed: number, g = gravityMagnitude(DEFAULT_GRAVITY)): number {
  if (!(height > 0 && height < 100) || !(windSpeed > 0 && windSpeed <= 80) || !(g > 0))
    throw waveError(
      'unsupported',
      `Toba's law needs a significant height above 0 to 100 m and a wind above 0 to 80 m/s (got ${height} m, ${windSpeed} m/s).`,
    );
  const ustar = windSpeed * pow((0.75 + 0.067 * windSpeed) * 1e-3, 0.5);
  return (ustar / g) * pow((g * height) / (0.062 * ustar * ustar), 2 / 3);
}

/** The significant wave height of a spectrum, 4 sqrt(m0), m. */
export function significantHeight(spectrum: WaveSpectrumSample): number {
  const { frequencies: fs, directions: ds, energy } = spectrum,
    nd = ds.length,
    dtheta = TWO_PI / nd;
  let m0 = 0;
  for (let i = 0; i < fs.length; i++) {
    const df = bandWidth(fs, i);
    for (let j = 0; j < nd; j++) m0 += energy[i * nd + j]! * df * dtheta;
  }
  return 4 * pow(m0 > 0 ? m0 : 0, 0.5);
}

/** The peak frequency of a spectrum, Hz (of the frequency band with the most energy). */
export function peakFrequency(spectrum: WaveSpectrumSample): number {
  const { frequencies: fs, directions: ds, energy } = spectrum,
    nd = ds.length;
  let best = 0,
    at = fs[0]!;
  for (let i = 0; i < fs.length; i++) {
    let e = 0;
    for (let j = 0; j < nd; j++) e += energy[i * nd + j]!;
    if (e > best) {
      best = e;
      at = fs[i]!;
    }
  }
  return at;
}

/** Settings of a {@link WaveSolver}; each has a default. */
export interface WaveParams {
  /** Cells of the water's grid along x and z (default [32, 32]). */
  cells?: readonly [number, number];
  /** The edge of a cell, m (default 1000). */
  cellSize?: number;
  /** The grid's centre, [x, z] m from the solver's cell origin (default [0, 0]). */
  centre?: readonly [number, number];
  /** Still-water depth, m: a number everywhere, or a function of (x, z); 0 or less is land (default deep water). */
  depth?: number | ((x: number, z: number) => number);
  /** The terrain bed under the water; its depth is `waterLevel` minus the bed's elevation (instead of `depth`). */
  bed?: Bed;
  /** The water's surface height, y m (default 0). */
  waterLevel?: number;
  /** Metres per origin cell for shared wind and bed coordinates (default 4096). */
  originCellSize?: number;
  /** Density of the water, kg/m^3 (default 1025, the sea; 1000 for a lake). */
  density?: number;
  /** The wind over the water, sampled 10 m above it (default none: swell only). */
  wind?: Wind;
  /** Frequencies: lowest and highest, Hz, and how many, log-spaced (default 0.04 to 1 Hz in 34). */
  frequencies?: { min: number; max: number; count: number };
  /** Directions, evenly spread (default 24, 15 degrees apart). */
  directions?: number;
  /** A sea or swell coming in over the open edges of the grid, a JONSWAP state (default none). */
  swell?: SeaState;
  /** The sea at the start, everywhere on the water (default calm). */
  start?: SeaState;
  /** Seconds of sea time per second of world time (default 1). */
  timeScale?: number;
  /** The waves' own time step, s of sea time (default 60). */
  interval?: number;
  /** Seconds of sea time to run at the start, before the first world step, under the wind at time 0 (default 0). */
  warmUp?: number;
  /** Edges that wrap around to the opposite side: 'x', 'z' or both, for a sea that goes on the same way (default none). */
  periodic?: readonly ('x' | 'z')[];
  /**
   * The wind input and dissipation: 'st4', Ardhuin et al. (2010) with the WAVEWATCH III TEST471 constants (default), or
   * 'wam3', WAM Cycle 3 (Komen et al. 1984) as SWAN states it.
   */
  physics?: 'st4' | 'wam3';
}

function flowOffset(from: Cell, to: Cell, size: number): [number, number, number] {
  if (!(to?.length === 3 && to.every(Number.isSafeInteger)))
    throw waveError('unsupported', 'A wave input field needs three integer cell indices; give it a valid origin.');
  const offset: [number, number, number] = [
    (from[0] - to[0]) * size,
    (from[1] - to[1]) * size,
    (from[2] - to[2]) * size,
  ];
  if (!offset.every(Number.isFinite))
    throw waveError(
      'unsupported',
      'Wave input coordinates exceed numeric range; bring the input field into the wave grid cell.',
    );
  return offset;
}

function finiteWave(value: number): number {
  if (!Number.isFinite(value))
    throw waveError(
      'failed',
      'The wave step cannot represent its energy or flux; reduce the wind, wave height or interval, or refine the grid.',
    );
  return value;
}

/** Optional native transport configuration for a wave solver. */
export interface WaveSolverNativeOptions {
  /** Native participants including the caller. Default one. Use Node or an isolated browser worker for two or four. */
  readonly threads?: 1 | 2 | 4;
  /** Cancels loading and releases active helpers on abort. */
  readonly signal?: AbortSignal;
  /** Optional reciprocal wave-action face with a separately stepped local receiver. */
  readonly outlet?: WaveActionOutlet;
}

/**
 * The sea's waves: a spectral wave model on a grid of the water, a framework solver (`Solver`). Add it to a `PhysicsWorld`
 * with its {@link WaveParams}; read the spectrum anywhere through {@link WaveSolver.field}.
 */
export class WaveSolver implements Solver<WaveParams> {
  private readonly id: string;
  private readonly outletConfig: WaveActionOutlet | undefined;
  private actionOutlet: WaveActionOutletLedger | undefined;
  private host!: SolverHost;
  private initialized = false;
  private stepping = false;
  private disposed = false;
  private nativeBuild: WaveTransportBuild | undefined;
  private transport: WaveTransportKernel | undefined;
  private nativeWork: WaveTransportWorkCounts | undefined;
  private nx = 0;
  private nz = 0;
  private h = 0;
  private x0 = 0;
  private z0 = 0;
  private g = gravityMagnitude(DEFAULT_GRAVITY);
  private nf = 0;
  private nd = 0;
  private freqs!: Float64Array;
  private dirs!: Float64Array;
  private widths!: Float64Array;
  private depth!: Float64Array;
  private k!: Float64Array; // per cell and frequency
  private cg!: Float64Array; // per cell and frequency
  private settings!: { density: number; timeScale: number; interval: number; waterLevel: number };
  private wind: Wind | undefined;
  private swell: Float64Array | undefined;
  private wrapX = false;
  private wrapZ = false;
  private physics: 'st4' | 'wam3' = 'st4';
  private energy!: Region;
  private candidateEnergy!: Float64Array;
  private candidateFriction!: Float64Array;
  private originCellSize = 4096;
  private clock!: Region;
  /** Each cell's friction velocity u* in its last source step, m/s (derived each step; kept so a restore reports it too). */
  private friction!: Region;
  private readonly flow: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };

  /** @param id The solver's id (default `'waves'`). @param outlet Optional reciprocal wave-action boundary. */
  constructor(id = 'waves', outlet?: WaveActionOutlet) {
    this.id = id;
    this.outletConfig = outlet === undefined ? undefined : copyWaveActionOutlet(outlet);
  }

  /** Load native spatial transport before adding the solver to a world. Dispose it when the world finishes. */
  static async load(id = 'waves', native: WaveSolverNativeOptions = {}): Promise<WaveSolver> {
    const solver = new WaveSolver(id, native.outlet);
    solver.nativeBuild = await loadWaveTransport(native);
    return solver;
  }

  /** Native work of the last accepted advancing tick, or of warm-up until the first advancing tick. */
  readNativeWork(): WaveTransportWorkCounts | undefined {
    const work = this.nativeWork;
    return work && { ...work, workers: work.workers.map((worker) => ({ ...worker })) };
  }

  [Symbol.dispose](): void {
    this.nativeBuild?.[Symbol.dispose]();
    this.disposed = true;
  }

  describe(): SolverDescription {
    const boundary = this.outletConfig?.boundary;
    return {
      id: this.id,
      fields: boundary
        ? [
            { field: WAVE_SPECTRUM_FIELD, access: 'write' },
            { field: boundary.offer, access: 'write' },
            { field: boundary.receipt, access: 'read' },
          ]
        : [{ field: WAVE_SPECTRUM_FIELD, access: 'write' }],
      rate: 0 as RateLevel,
      stableRate: () => 0 as RateLevel,
    };
  }

  init(host: SolverHost, params: WaveParams = {}): void {
    if (this.disposed) throw waveError('disposed', 'This wave solver was disposed; construct or load another solver.');
    if (this.initialized)
      throw waveError('attached', 'This wave solver already belongs to a world; construct or load another solver.');
    if (!params || typeof params !== 'object')
      throw waveError('unsupported', 'Pass wave solver settings as an object or omit them.');
    const {
      cells = [32, 32],
      cellSize = 1000,
      centre = [0, 0],
      depth = Infinity,
      bed,
      waterLevel = 0,
      originCellSize = 4096,
      density = SEA_WATER_DENSITY,
      wind,
      frequencies = { min: 0.04, max: 1, count: 34 },
      directions = 24,
      swell,
      start,
      timeScale = 1,
      interval = 60,
      warmUp = 0,
      periodic = [],
      physics = 'st4',
    } = params;
    if (physics !== 'st4' && physics !== 'wam3')
      throw waveError('unsupported', `A wave model's physics is 'st4' or 'wam3' (got ${physics}); pass one of them.`);
    this.physics = physics;
    if (!(cells?.length === 2 && cells.every((n) => Number.isInteger(n) && n >= 1 && n <= 1024)))
      throw waveError('unsupported', `A wave grid has 1 to 1024 whole cells along x and z (got ${cells}); pass two.`);
    for (const [name, value] of [
      ['cell size', cellSize],
      ['origin cell size', originCellSize],
      ['water density', density],
      ['time scale', timeScale],
      ['interval', interval],
    ] as const)
      if (!(value > 0 && Number.isFinite(value)))
        throw waveError('unsupported', `A wave solver's ${name} is a finite number above 0 (got ${value}); pass one.`);
    if (!(warmUp >= 0 && Number.isFinite(warmUp)))
      throw waveError('unsupported', `A warm-up is 0 or more seconds (got ${warmUp}); pass one.`);
    const { min, max, count } = frequencies ?? {};
    if (!(min > 0 && max > min && Number.isFinite(max) && Number.isInteger(count) && count >= 2 && count <= 128))
      throw waveError(
        'unsupported',
        `Wave frequencies need 0 < min < max and a whole count from 2 to 128 (got ${min}, ${max}, ${count}); pass them.`,
      );
    if (!(Number.isInteger(directions) && directions >= 4 && directions <= 180))
      throw waveError('unsupported', `A wave spectrum has 4 to 180 whole directions (got ${directions}); pass one.`);
    if (!(centre?.length === 2 && centre.every(Number.isFinite) && Number.isFinite(waterLevel)))
      throw waveError('unsupported', 'A wave grid needs a finite centre [x, z] and water level; pass them.');
    if (!Array.isArray(periodic))
      throw waveError('unsupported', 'Periodic edges are a list of x and z axes; pass a list.');
    for (const edge of periodic)
      if (edge !== 'x' && edge !== 'z')
        throw waveError('unsupported', `A periodic edge is 'x' or 'z' (got ${edge}); pass them.`);
    if (wind !== undefined && (wind?.medium !== 'air' || typeof wind?.sample !== 'function'))
      throw waveError('unsupported', 'Wave forcing needs a sampled air wind; pass a Wind field or omit it.');
    if (bed !== undefined && typeof bed?.sample !== 'function')
      throw waveError('unsupported', 'Wave bathymetry needs a bed sampler; pass a TerrainBed view or use depth.');
    const outlet = this.outletConfig;
    if (outlet) {
      if (periodic.includes(outlet.axis))
        throw invalidWaveAction('Use a nonperiodic selected edge so the outgoing action enters only the local solver.');
      if (typeof depth !== 'number' || !Number.isFinite(depth) || !(depth > 0) || bed !== undefined || waterLevel !== 0)
        throw invalidWaveAction('Set one constant finite positive depth, zero water level, and omit a separate bed.');
      if (timeScale !== 1 || warmUp !== 0)
        throw invalidWaveAction(
          'Run both sides on one shared physical clock with timeScale 1 and no unpaired warm-up.',
        );
      if (swell !== undefined)
        throw invalidWaveAction(
          'Use an initial spectrum or live wind without imposed swell at the externally coupled face.',
        );
    }
    this.host = host;
    this.originCellSize = originCellSize;
    this.wrapX = periodic.includes('x');
    this.wrapZ = periodic.includes('z');
    [this.nx, this.nz] = cells;
    this.h = cellSize;
    this.x0 = centre[0] - (this.nx * cellSize) / 2;
    this.z0 = centre[1] - (this.nz * cellSize) / 2;
    if (![this.x0, this.z0, this.x0 + this.nx * cellSize, this.z0 + this.nz * cellSize].every(Number.isFinite))
      throw waveError(
        'unsupported',
        'The wave grid extent is too large to represent; use finite local dimensions and centre.',
      );
    const [gx, gy, gz] = host.gravity;
    this.g = hypot(gx, gy, gz);
    if (!(this.g > 0 && Number.isFinite(this.g)))
      throw waveError('unsupported', 'Waves need finite positive gravity; set the world gravity.');
    this.nf = count;
    this.nd = directions;
    this.freqs = new Float64Array(count);
    for (let i = 0; i < count; i++) this.freqs[i] = min * pow(max / min, i / (count - 1));
    this.dirs = new Float64Array(directions);
    for (let j = 0; j < directions; j++) this.dirs[j] = (TWO_PI * j) / directions;
    this.widths = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const width = bandWidth(this.freqs, i);
      if (!(width > 0 && Number.isFinite(width)))
        throw waveError(
          'unsupported',
          'Wave frequency bins cannot be resolved; use a wider or smaller frequency range.',
        );
      this.widths[i] = width;
    }
    this.wind = wind;
    this.settings = { density, timeScale, interval, waterLevel };
    const n = this.nx * this.nz;
    this.depth = new Float64Array(n);
    this.k = new Float64Array(n * count);
    this.cg = new Float64Array(n * count);
    const [bedX, bedY, bedZ] = bed ? flowOffset(host.cell, bed.cell, originCellSize) : [0, 0, 0];
    for (let c = 0; c < this.nz; c++)
      for (let r = 0; r < this.nx; r++) {
        const at = r + this.nx * c,
          x = this.x0 + (r + 0.5) * cellSize,
          z = this.z0 + (c + 0.5) * cellSize,
          bedHeight = bed ? bed.sample(x + bedX, z + bedZ)?.elevation : undefined,
          d = bed ? waterLevel + bedY - (bedHeight ?? NaN) : typeof depth === 'function' ? depth(x, z) : depth;
        if (bed && !Number.isFinite(bedHeight))
          throw waveError(
            'unsupported',
            'The terrain bed returned an invalid height; return a finite elevation in metres.',
          );
        if (!(Number.isFinite(d) || d === Infinity))
          throw waveError('unsupported', `The water's depth at (${x}, ${z}) is not a number; pass finite metres.`);
        this.depth[at] = d;
        for (let i = 0; i < count; i++) {
          this.k[at * count + i] = d > 0 ? wavenumber(this.freqs[i]!, d, this.g) : 0;
          this.cg[at * count + i] = d > 0 ? groupVelocity(this.freqs[i]!, d, this.g) : 0;
          if (
            d > 0 &&
            !(
              this.k[at * count + i]! > 0 &&
              this.cg[at * count + i]! > 0 &&
              Number.isFinite(this.k[at * count + i]) &&
              Number.isFinite(this.cg[at * count + i])
            )
          )
            throw waveError(
              'unsupported',
              'The wave dispersion is outside numeric range; pass resolved frequency, depth and gravity.',
            );
        }
      }
    const per = count * directions;
    if (n * per * Float64Array.BYTES_PER_ELEMENT >= 0x100000000) {
      throw waveError(
        'unsupported',
        'The spectrum exceeds the addressable world memory; reduce the grid or the spectral bins.',
      );
    }
    this.energy = host.allocate('spectrum', n * per * 8, 'f64', WAVE_LAYOUT);
    this.clock = host.allocate('clock', 16, 'f64', WAVE_LAYOUT);
    this.friction = host.allocate('friction', n * 8, 'f64', WAVE_LAYOUT);
    this.actionOutlet =
      outlet &&
      new WaveActionOutletLedger(host, outlet, {
        cells,
        corner: [this.x0, this.z0],
        spacing: cellSize,
        depth: this.depth[0]!,
        density,
        gravity: this.g,
        frequencies: this.freqs,
        widths: this.widths,
        directions: this.dirs,
        groupVelocity: this.cg,
      });
    this.candidateEnergy = new Float64Array(n * per);
    this.candidateFriction = new Float64Array(n);
    const blank = (): WaveSpectrumSample => ({
      frequencies: this.freqs,
      directions: this.dirs,
      energy: new Float64Array(per),
      depth: Infinity,
      density,
    });
    this.swell = swell === undefined ? undefined : jonswap(swell, blank(), this.g).energy;
    if (start !== undefined) {
      const e = jonswap(start, blank(), this.g).energy,
        words = this.words();
      for (let c = 0; c < n; c++) if (this.depth[c]! > 0) words.set(e, c * per);
    }
    this.transport = this.nativeBuild?.bind({
      nx: this.nx,
      nz: this.nz,
      nf: count,
      nd: directions,
      spacing: cellSize,
      depth: this.depth,
      groupVelocity: this.cg,
      swell: this.swell,
      directionX: Float64Array.from(this.dirs, cos),
      directionZ: Float64Array.from(this.dirs, sin),
      wrapX: this.wrapX,
      wrapZ: this.wrapZ,
    });
    if (warmUp > 0) {
      const steps = Math.ceil(warmUp / interval);
      if (!Number.isSafeInteger(steps))
        throw waveError(
          'unsupported',
          'The warm-up has too many intervals to represent; shorten it or increase the interval.',
        );
      this.candidateEnergy.set(this.words());
      for (let s = 0; s < steps; s++) this.advance(warmUp / steps, 0, host.cell);
      this.acceptSpectrum();
    }
    this.initialized = true;
  }

  private checkInitialized(): void {
    if (this.disposed) throw waveError('disposed', 'This wave solver was disposed; construct or load another solver.');
    if (!this.initialized)
      throw waveError('state', 'The wave grid is not initialized; add the solver to a PhysicsWorld first.');
  }

  private clockWords(): Float64Array {
    return regionWords(this.host.memory, this.clock) as Float64Array;
  }

  private frictionWords(): Float64Array {
    return regionWords(this.host.memory, this.friction) as Float64Array;
  }

  private acceptSpectrum(): void {
    this.words().set(this.candidateEnergy);
    this.frictionWords().set(this.candidateFriction);
    if (this.transport) this.nativeWork = this.transport.workCounts();
  }

  private words(): Float64Array {
    return regionWords(this.host.memory, this.energy) as Float64Array;
  }

  step(context: StepContext, dt: number): void {
    this.checkInitialized();
    if (this.stepping)
      throw waveError(
        'state',
        'The wave step is already running; sample the accepted spectrum without advancing again.',
      );
    if (!(dt >= 0 && Number.isFinite(dt)))
      throw waveError('unsupported', 'A wave step needs finite nonnegative seconds; advance with the world time step.');
    this.stepping = true;
    try {
      const actionOutlet = this.actionOutlet;
      const reflected = actionOutlet ? actionOutlet.begin(context, dt) : 0;
      // An accepted offshore tick can be visited again when a later staggered solver failed.
      if (reflected === undefined) return;
      const { interval, timeScale } = this.settings;
      let remaining = this.clockWords()[0]! + dt * timeScale,
        elapsed = this.clockWords()[1]!;
      if (!Number.isFinite(remaining))
        throw waveError('unsupported', 'The wave time exceeds numeric range; reduce the time scale or frame duration.');
      const advancing = remaining >= interval;
      if (advancing || reflected > 0) this.candidateEnergy.set(this.words());
      if (advancing) {
        this.candidateFriction.set(this.frictionWords());
        this.transport?.resetWork();
        while (remaining >= interval) {
          const next = remaining - interval,
            nextElapsed = elapsed + interval;
          if (!(next < remaining && nextElapsed > elapsed && Number.isFinite(nextElapsed)))
            throw waveError(
              'failed',
              'The wave clock cannot resolve another interval; reduce the time scale or start a new sea.',
            );
          this.advance(interval, elapsed / timeScale, context.cell);
          remaining = next;
          elapsed = nextElapsed;
        }
      }
      actionOutlet?.prepare(this.candidateEnergy, reflected);
      if (advancing) this.acceptSpectrum();
      else if (reflected > 0) this.words().set(this.candidateEnergy);
      actionOutlet?.accept();
      this.clockWords().set([remaining, elapsed]);
    } finally {
      this.stepping = false;
    }
  }

  exportPorts(tick: number): readonly Port[] {
    const ports = [{ field: WAVE_SPECTRUM_FIELD.name, region: this.energy, tick, cell: this.host.cell }];
    if (this.actionOutlet && this.outletConfig)
      ports.push({
        field: this.outletConfig.boundary.offer.name,
        region: this.actionOutlet.offer,
        tick,
        cell: this.host.cell,
      });
    return ports;
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.energy];
  }

  extraState(): readonly Region[] {
    const outlet = this.actionOutlet;
    return outlet
      ? [this.clock, this.friction, outlet.offer, outlet.settled, outlet.unoffered]
      : [this.clock, this.friction];
  }

  /** Seconds of sea time simulated since the start (after any warm-up). */
  get time(): number {
    this.checkInitialized();
    return this.clockWords()[1]!;
  }

  /** The grid: cells along x and z, the cell edge and the corner it starts at, [x, z]. */
  get grid(): { cells: [number, number]; cellSize: number; origin: [number, number] } {
    return { cells: [this.nx, this.nz], cellSize: this.h, origin: [this.x0, this.z0] };
  }

  /** The waves as the framework's `WaveSpectrumField`: the spectrum of the cell under (x, z). */
  get field(): WaveSpectrumField {
    return {
      cell: this.host?.cell ?? [0, 0, 0],
      sample: (x: number, z: number, out?: WaveSpectrumSample) => this.sample(x, z, out),
    };
  }

  /** The spectrum of the cell under (x, z), m^2/(Hz rad); outside the grid, the nearest edge cell's. */
  sample(x: number, z: number, out?: WaveSpectrumSample): WaveSpectrumSample {
    const at = this.indexAt(x, z),
      per = this.nf * this.nd;
    if (
      out &&
      !(
        out.energy instanceof Float64Array &&
        out.energy.length === per &&
        out.frequencies?.length === this.nf &&
        out.directions?.length === this.nd
      )
    )
      throw waveError(
        'unsupported',
        'The output spectrum does not match the wave grid; supply a matching buffer or omit it.',
      );
    const s = out ?? {
      frequencies: this.freqs,
      directions: this.dirs,
      energy: new Float64Array(per),
      depth: 0,
      density: this.settings.density,
    };
    s.energy.set(this.words().subarray(at * per, (at + 1) * per));
    s.depth = this.depth[at]!;
    s.density = this.settings.density;
    return s;
  }

  /** The significant wave height at (x, z), m. */
  /**
   * The wind's friction velocity u* over the water at (x, z) in the last step, m/s: with ST4 the waves' own roughness sets it
   * (young, steep seas drag harder), with WAM Cycle 3 the drag fit of U10. The stress on the sea is rho_a u*^2; 0 without wind.
   */
  frictionVelocity(x: number, z: number): number {
    const index = this.indexAt(x, z);
    return this.frictionWords()[index]!;
  }

  private indexAt(x: number, z: number): number {
    this.checkInitialized();
    if (!(Number.isFinite(x) && Number.isFinite(z)))
      throw waveError('unsupported', 'A wave sample needs finite local metres; pass finite x and z in the wave cell.');
    const r = Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / this.h))),
      c = Math.min(this.nz - 1, Math.max(0, Math.floor((z - this.z0) / this.h)));
    return r + this.nx * c;
  }

  significantHeight(x: number, z: number): number {
    return significantHeight(this.sample(x, z));
  }

  /** The peak period at (x, z), s. */
  peakPeriod(x: number, z: number): number {
    return 1 / peakFrequency(this.sample(x, z));
  }

  /** One step of `dt` seconds of sea time, at world time `time` (for the wind). */
  private advance(dt: number, time: number, cell: Cell): void {
    this.propagate(dt);
    this.sources(dt, time, cell);
  }

  /**
   * Propagation in space by ULTIMATE QUICKEST fluxes of c_g E across cell faces (in substeps that keep the Courant number
   * of every bin at most 1/2), with refraction in direction where the depth changes, waves turning toward shallower water.
   */
  private propagate(dt: number): void {
    const { nx, nz, nf, nd, h } = this,
      per = nf * nd,
      words = this.candidateEnergy;
    let fastest = 0;
    for (let k = 0; k < this.cg.length; k++) if (this.cg[k]! > fastest) fastest = this.cg[k]!;
    const steps = Math.max(1, Math.ceil((2 * fastest * dt) / h));
    if (!Number.isSafeInteger(steps))
      throw waveError(
        'failed',
        'Wave transport needs too many Courant substeps to represent; shorten its interval or resolve the grid at a larger spacing.',
      );
    const sub = dt / steps,
      next = new Float64Array(words.length);
    for (let s = 0; s < steps; s++) {
      // Space: ULTIMATE QUICKEST along x and along z in turn, alternating which goes first.
      if (s % 2 === 0) {
        this.advect(words, 'x', sub);
        this.advect(words, 'z', sub);
      } else {
        this.advect(words, 'z', sub);
        this.advect(words, 'x', sub);
      }
      next.set(words);
      // Refraction: c_theta = -(1/k) (d sigma / d d) (d d / d m), m across the wave's direction.
      for (let c = 0; c < nz; c++)
        for (let r = 0; r < nx; r++) {
          const at = r + nx * c,
            d = this.depth[at]!;
          if (!(d > 0) || !(d < 1e6)) continue;
          const dx = (this.depthAt(r + 1, c, d) - this.depthAt(r - 1, c, d)) / (2 * h),
            dz = (this.depthAt(r, c + 1, d) - this.depthAt(r, c - 1, d)) / (2 * h);
          if (dx === 0 && dz === 0) continue;
          const dtheta = TWO_PI / nd;
          for (let i = 0; i < nf; i++) {
            const kk = this.k[at * nf + i]!,
              sigma = TWO_PI * this.freqs[i]!,
              kd = kk * d;
            if (!(kk > 0) || kd > 20) continue;
            const dsdd = (kk * sigma) / sinhOf(2 * kd);
            for (let j = 0; j < nd; j++) {
              const theta = this.dirs[j]!,
                across = -sin(theta) * dx + cos(theta) * dz,
                ctheta = -(dsdd / kk) * across,
                from = ctheta > 0 ? (j - 1 + nd) % nd : (j + 1) % nd,
                speed = ctheta < 0 ? -ctheta : ctheta,
                bin = i * nd + j;
              next[at * per + bin]! +=
                (sub / dtheta) * speed * (words[at * per + i * nd + from]! - words[at * per + bin]!);
            }
          }
        }
      for (let k = 0; k < next.length; k++) {
        const value = finiteWave(next[k]!);
        words[k] = value > 0 ? value : 0;
      }
    }
  }

  /**
   * One step of `dt` of propagation along `axis` by the ULTIMATE QUICKEST scheme (Leonard 1979 and 1991, as the WAVEWATCH III
   * manual states it, eqs. 3.12 to 3.23): each face's value from the upstream cells and the upstream curvature, third order
   * in space and time, limited so it makes no new extremum; first-order upwind at a face beside land, an open edge or a
   * stencil cell beyond either. Waves entering over an open edge carry the open sea's swell.
   */
  private advect(words: Float64Array, axis: 'x' | 'z', dt: number): void {
    this.actionOutlet?.capture(words, axis, dt);
    if (this.transport) {
      this.transport.advect(words, axis, dt);
      return;
    }
    const { nx, nz, nf, nd, h } = this,
      per = nf * nd,
      along = axis === 'x' ? nx : nz,
      across = axis === 'x' ? nz : nx,
      wrap = axis === 'x' ? this.wrapX : this.wrapZ,
      before = words.slice(),
      // Cell index of position p along the axis at position q across it, or -1 beyond an edge that does not wrap.
      cellAt = (p: number, q: number): number => {
        if (wrap) p = ((p % along) + along) % along;
        else if (p < 0 || p >= along) return -1;
        return axis === 'x' ? p + nx * q : q + nx * p;
      },
      wet = (cell: number): boolean => cell >= 0 && this.depth[cell]! > 0,
      // A cell's value of a bin: 0 on land, the open sea's swell beyond an open edge.
      value = (cell: number, bin: number): number =>
        cell >= 0 ? (this.depth[cell]! > 0 ? before[cell * per + bin]! : 0) : this.swell ? this.swell[bin]! : 0,
      flux = new Float64Array(along + 1);
    for (let q = 0; q < across; q++)
      for (let i = 0; i < nf; i++)
        for (let j = 0; j < nd; j++) {
          const bin = i * nd + j,
            direction = axis === 'x' ? cos(this.dirs[j]!) : sin(this.dirs[j]!);
          // The flux through face p, between cells p - 1 and p.
          for (let p = 0; p <= along; p++) {
            const left = cellAt(p - 1, q),
              right = cellAt(p, q),
              lw = wet(left),
              rw = wet(right);
            if (!lw && !rw) {
              flux[p] = 0;
              continue;
            }
            const speed =
                (lw && rw
                  ? 0.5 * (this.cg[left * nf + i]! + this.cg[right * nf + i]!)
                  : this.cg[(lw ? left : right) * nf + i]!) * direction,
              courant = (speed * dt) / h,
              upstream = speed >= 0 ? left : right,
              downstream = speed >= 0 ? right : left,
              far = speed >= 0 ? cellAt(p - 2, q) : cellAt(p + 1, q),
              nc = value(upstream, bin);
            // First order beside land or an open edge, or where the stencil reaches past one.
            if (!lw || !rw || !wet(far)) {
              flux[p] = finiteWave(speed * nc);
              continue;
            }
            const nu = value(far, bin),
              nd2 = value(downstream, bin),
              curvature = nu - 2 * nc + nd2,
              c = courant < 0 ? -courant : courant;
            let face = 0.5 * ((1 + c) * nc + (1 - c) * nd2) - ((1 - c * c) / 6) * curvature;
            // The ULTIMATE limiter in normalised variables: monotone data keep the face between N_c and min(1, N_c / C).
            const span = nd2 - nu;
            if (span !== 0) {
              const tc = (nc - nu) / span;
              if (tc >= 0 && tc <= 1) {
                let tb = (face - nu) / span;
                const top = c > 0 && tc / c < 1 ? tc / c : 1;
                if (tb < tc) tb = tc;
                if (tb > top) tb = top;
                face = nu + tb * span;
              } else face = nc;
            } else face = nc;
            flux[p] = finiteWave(speed * face);
          }
          for (let p = 0; p < along; p++) {
            const cell = cellAt(p, q);
            if (!wet(cell)) continue;
            const updated = finiteWave(before[cell * per + bin]! + (dt / h) * (flux[p]! - flux[p + 1]!));
            words[cell * per + bin] = updated > 0 ? updated : 0;
          }
        }
  }

  private depthAt(r: number, c: number, fallback: number): number {
    if (this.wrapX) r = (r + this.nx) % this.nx;
    if (this.wrapZ) c = (c + this.nz) % this.nz;
    if (r < 0 || c < 0 || r >= this.nx || c >= this.nz) return fallback;
    const d = this.depth[r + this.nx * c]!;
    return d > 0 ? d : 0;
  }

  /** The source terms in every wet cell, integrated over `dt`. */
  private sources(dt: number, time: number, cell: Cell): void {
    const { nx, nz, nf, nd, g } = this,
      per = nf * nd,
      words = this.candidateEnergy,
      eSigma = new Float64Array(per),
      grow = new Float64Array(per),
      decay = new Float64Array(per),
      transfer = new Float64Array(per),
      energyF = new Float64Array(per),
      inputRate = new Float64Array(per),
      sinkRate = new Float64Array(per),
      dtheta = TWO_PI / nd,
      rhoRatio = AIR_DENSITY / this.settings.density,
      windOffset = this.wind ? flowOffset(cell, this.wind.cell, this.originCellSize) : undefined;
    for (let c = 0; c < nz; c++)
      for (let r = 0; r < nx; r++) {
        const at = r + nx * c,
          d = this.depth[at]!;
        if (!(d > 0)) continue;
        // E(sigma, theta) = E(f, theta) / 2 pi.
        for (let b = 0; b < per; b++) eSigma[b] = words[at * per + b]! / TWO_PI;
        // Integral parameters: E_tot, the mean frequency for whitecapping and breaking, the mean wavenumber.
        let total = 0,
          inverseSigma = 0,
          inverseRootK = 0,
          meanSigma = 0;
        for (let i = 0; i < nf; i++) {
          const sigma = TWO_PI * this.freqs[i]!,
            dsigma = TWO_PI * this.widths[i]!,
            kk = this.k[at * nf + i]!;
          for (let j = 0; j < nd; j++) {
            const e = eSigma[i * nd + j]! * dsigma * dtheta;
            total += e;
            inverseSigma += e / sigma;
            inverseRootK += e / pow(kk, 0.5);
            meanSigma += e * sigma;
          }
        }
        // The wind 10 m above the water.
        let u10 = 0,
          windDirection = 0;
        if (this.wind && windOffset) {
          const x = this.x0 + (r + 0.5) * this.h + windOffset[0],
            z = this.z0 + (c + 0.5) * this.h + windOffset[2],
            y = this.settings.waterLevel + 10 + windOffset[1];
          if (![x, y, z, time].every(Number.isFinite))
            throw waveError(
              'unsupported',
              'The wind sample coordinates exceed numeric range; place the field closer to the wave grid.',
            );
          const v = this.wind.sample(x, y, z, time, this.flow)?.velocity;
          if (!(v?.length === 3 && v.every(Number.isFinite)))
            throw waveError(
              'unsupported',
              'The wind returned invalid velocity; supply three finite components in m/s.',
            );
          u10 = finiteWave(hypot(v[0], v[2]));
          windDirection = u10 > 0 ? angleTo(v[2], v[0]) : 0;
        }
        const st4 = this.physics === 'st4';
        let ustar = 0,
          cutoff = nf - 1;
        if (st4) {
          for (let b = 0; b < per; b++) energyF[b] = words[at * per + b]!;
          ({ ustar, cutoff } = st4Rates(
            energyF,
            this.cellOf(at, d, rhoRatio),
            u10,
            windDirection,
            inputRate,
            sinkRate,
          ));
        } else {
          const ut = u10 / 31.5,
            drag = (0.55 + 2.97 * ut - 1.49 * ut * ut) * 1e-3;
          ustar = u10 * pow(drag > 0 ? drag : 0, 0.5);
        }
        this.candidateFriction[at] = finiteWave(ustar);
        const sigmaPM = (TWO_PI * 0.13 * g) / (28 * (ustar > 0 ? ustar : 1e-9));
        let gamma = 0,
          meanS = 0,
          meanK = 0,
          breaking = 0;
        if (total > 0) {
          meanS = total / inverseSigma;
          meanK = pow(total / inverseRootK, 2);
          const steep = meanK * pow(total, 0.5);
          gamma = C_DS * pow(steep / S_PM, 4);
          // Battjes and Janssen: the breaking fraction from (1 - Q) / ln Q = -(H_rms / H_max)^2.
          if (d < 1e6) {
            const hmax = BREAKER_INDEX * d,
              beta = pow(8 * total, 0.5) / hmax;
            if (beta > 0.2) {
              const q = breakingFraction(beta);
              breaking = (q * (meanSigma / total)) / (beta * beta * PI);
            }
          }
        }
        // The shallow-water factor of the quadruplets at the mean wavenumber's peak, k_p = 0.75 k~.
        const kp = 0.75 * meanK,
          kpd = d < 1e6 ? (kp * d > 0.5 ? kp * d : 0.5) : 1e9,
          shallow = kpd < 1e8 ? 1 + (5.5 / kpd) * (1 - (5 / 6) * kpd) * exp(-1.25 * kpd) : 1;
        transfer.fill(0);
        if (total > 0) this.quadruplets(eSigma, transfer, shallow);
        for (let i = 0; i < nf; i++) {
          const sigma = TWO_PI * this.freqs[i]!,
            kk = this.k[at * nf + i]!,
            cph = sigma / kk,
            kd = kk * d,
            friction = d < 1e6 && kd < 20 ? (C_BOTTOM * sigma * sigma) / (g * g * sinhOf(kd) * sinhOf(kd)) : 0,
            filter = ustar > 0 ? exp(-pow(sigma / sigmaPM, -4)) : 0;
          for (let j = 0; j < nd; j++) {
            const b = i * nd + j,
              along = cos(this.dirs[j]! - windDirection),
              lin = ustar > 0 && along > 0 ? (1.5e-3 / (TWO_PI * g * g)) * pow(ustar * along, 4) * filter : 0,
              exponential = ustar > 0 ? 0.25 * rhoRatio * ((28 * ustar) / cph) * along - 0.25 * rhoRatio : 0;
            grow[b] = lin;
            if (st4) {
              grow[b]! += inputRate[b]! * eSigma[b]!;
              decay[b] = sinkRate[b]! - friction - breaking;
              continue;
            }
            // Gamma = C_ds ((1 - delta) + delta k / k~) (s~ / s~_PM)^p with delta = 1, SWAN's default since 40.91A.
            const relative = kk / (meanK > 0 ? meanK : kk);
            decay[b] = -(gamma * relative * meanS * relative) - friction - breaking;
            // The positive part of B grows; the rest of the energy-proportional terms decay, implicitly.
            const bRate = exponential > 0 ? exponential * sigma : 0;
            grow[b]! += bRate * eSigma[b]!;
          }
        }
        // E_new = (E + dt (A + B E + S_nl)) / (1 - dt D), D <= 0; then the change limited in action.
        for (let i = 0; i < nf; i++) {
          const kk = this.k[at * nf + i]!,
            cgi = this.cg[at * nf + i]!,
            // At most 0.1 alpha_PM / (2 sigma k^3 c_g) of action, so sigma times that of energy, E(sigma, theta).
            limit = kk > 0 && cgi > 0 ? (LIMITER * ALPHA_PM) / (2 * kk * kk * kk * cgi) : 0;
          for (let j = 0; j < nd; j++) {
            const b = i * nd + j,
              e = eSigma[b]!,
              numerator = finiteWave(e + dt * (grow[b]! + transfer[b]!)),
              denominator = finiteWave(1 - dt * decay[b]!),
              updated = finiteWave(numerator / denominator);
            let change = updated - e;
            if (change > limit) change = limit;
            else if (change < -limit) change = -limit;
            const value = e + change;
            words[at * per + b] = finiteWave((value > 0 ? value : 0) * TWO_PI);
          }
        }
        // ST4 integrates up to 2.5 times the mean frequency; above it the spectrum is the f^-5 tail (WAVEWATCH III eq. 2.17).
        if (st4)
          for (let i = cutoff + 1; i < nf; i++) {
            const decline = pow(this.freqs[i]! / this.freqs[cutoff]!, -5);
            for (let j = 0; j < nd; j++)
              words[at * per + i * nd + j] = finiteWave(words[at * per + cutoff * nd + j]! * decline);
          }
      }
  }

  /** The spectral grid and water of cell `at` for the ST4 source terms. */
  private cellOf(at: number, depth: number, densityRatio: number): SpectralCell {
    const nf = this.nf;
    return {
      nf,
      nd: this.nd,
      freqs: this.freqs,
      widths: this.widths,
      dirs: this.dirs,
      k: this.k.subarray(at * nf, (at + 1) * nf),
      cg: this.cg.subarray(at * nf, (at + 1) * nf),
      depth,
      g: this.g,
      densityRatio,
      airViscosity: AIR_VISCOSITY,
    };
  }

  /**
   * The discrete interaction approximation into `out` (E(sigma, theta) per second): for each bin and each of the two mirror
   * quadruplets, X = C_nl4 (2 pi)^2 g^-4 f^11 [E^2 (E+ / (1 + l)^4 + E- / (1 - l)^4) - 2 E E+ E- / (1 - l^2)^4] times the
   * shallow-water factor, taken from the bin twice and given once to each of its partners, spread over the bins around them
   * so action and energy are both kept.
   */
  private quadruplets(e: Float64Array, out: Float64Array, shallow: number): void {
    const { nf, nd, g } = this,
      dtheta = TWO_PI / nd,
      ratio = this.freqs[1]! / this.freqs[0]!,
      logRatio = ln(ratio),
      scale = ((this.physics === 'st4' ? ST4.nonlinear : C_NL4) * TWO_PI * TWO_PI) / (g * g * g * g),
      up = pow(1 + LAMBDA, 4),
      down = pow(1 - LAMBDA, 4),
      both = pow(1 - LAMBDA * LAMBDA, 4),
      // Where sigma (1 + l) and sigma (1 - l) fall on the frequency grid, in bins.
      shiftUp = ln(1 + LAMBDA) / logRatio,
      shiftDown = ln(1 - LAMBDA) / logRatio,
      weights: [number, number, number, number] = [0, 0, 0, 0],
      bins: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = 0; i < nf; i++) {
      const f = this.freqs[i]!,
        factor = scale * pow(f, 11) * shallow;
      for (let j = 0; j < nd; j++) {
        const here = e[i * nd + j]!;
        if (!(here > 0)) continue;
        for (const mirror of [1, -1]) {
          const plus = this.spot(i + shiftUp, j + (mirror * ANGLE_PLUS) / dtheta, weights, bins),
            ePlus = plus ? weighted(e, weights, bins) : 0,
            minus = this.spot(i + shiftDown, j - (mirror * ANGLE_MINUS) / dtheta, weights, bins),
            eMinus = minus ? weighted(e, weights, bins) : 0,
            x = factor * (here * here * (ePlus / up + eMinus / down) - (2 * here * ePlus * eMinus) / both);
          out[i * nd + j]! -= 2 * x;
          if (this.spot(i + shiftUp, j + (mirror * ANGLE_PLUS) / dtheta, weights, bins)) spread(out, weights, bins, x);
          if (this.spot(i + shiftDown, j - (mirror * ANGLE_MINUS) / dtheta, weights, bins))
            spread(out, weights, bins, x);
        }
      }
    }
  }

  /**
   * The four bins around fractional bin (fi, fj) and their bilinear weights; false when the point lies beyond the frequency
   * grid (its energy is lost off the grid's end, or taken as none there).
   */
  private spot(
    fi: number,
    fj: number,
    weights: [number, number, number, number],
    bins: [number, number, number, number],
  ): boolean {
    if (fi < 0 || fi > this.nf - 1) return false;
    const i0 = Math.min(this.nf - 2, Math.floor(fi)),
      a = fi - i0,
      j0 = Math.floor(fj),
      b = fj - j0,
      j0w = ((j0 % this.nd) + this.nd) % this.nd,
      j1w = (j0w + 1) % this.nd;
    weights[0] = (1 - a) * (1 - b);
    weights[1] = (1 - a) * b;
    weights[2] = a * (1 - b);
    weights[3] = a * b;
    bins[0] = i0 * this.nd + j0w;
    bins[1] = i0 * this.nd + j1w;
    bins[2] = (i0 + 1) * this.nd + j0w;
    bins[3] = (i0 + 1) * this.nd + j1w;
    return true;
  }
}

function weighted(e: Float64Array, w: readonly number[], bins: readonly number[]): number {
  return w[0]! * e[bins[0]!]! + w[1]! * e[bins[1]!]! + w[2]! * e[bins[2]!]! + w[3]! * e[bins[3]!]!;
}

/** Adds `x` of density at a point spread over its four bins by their weights. */
function spread(out: Float64Array, w: readonly number[], bins: readonly number[], x: number): void {
  for (let k = 0; k < 4; k++) out[bins[k]!]! += w[k]! * x;
}

/** The Battjes-Janssen breaking fraction Q for beta = H_rms / H_max: (1 - Q) / ln Q = -beta^2, by bisection on (0, 1). */
function breakingFraction(beta: number): number {
  if (beta >= 1) return 1;
  const target = -beta * beta;
  let lo = 1e-300,
    hi = 1 - 1e-15;
  // (1 - Q) / ln Q falls from 0 at Q -> 0 to -1 at Q -> 1.
  for (let i = 0; i < 200; i++) {
    const q = 0.5 * (lo + hi),
      value = (1 - q) / ln(q);
    if (value > target) lo = q;
    else hi = q;
  }
  return 0.5 * (lo + hi);
}

/** The direction, radians from +x toward +z, of the vector (x, z) given as (z, x). */
function angleTo(z: number, x: number): number {
  const a = angleOf(z < 0 ? -z : z, x < 0 ? -x : x),
    quadrant = x < 0 ? PI - a : a;
  return z < 0 ? -quadrant : quadrant;
}
