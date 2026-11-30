// A sea from the wind: the swell trains of a fetch-limited JONSWAP spectrum for a wind speed at 10 m, on a fixed set of
// wavelengths so that a changing wind changes only amplitudes, directions and steepness (never the trains' wavelengths).
// CPU only: it returns the `Wave` list `Water` takes, and the numbers a film wants to quote (height, period, coverage).
//
// Sources: Hasselmann et al., "Measurements of wind-wave growth and swell decay during the Joint North Sea Wave Project
// (JONSWAP)", 1973 (spectrum shape, fetch laws Hs and fp, fully developed limit fp = 0.13 g / U); Pierson and
// Moskowitz 1964 (fully developed Hs = 0.22 U^2 / g); Horvath, "Empirical directional wave spectra for computer
// graphics", DigiPro 2015 (directions spread wider away from the peak); Callaghan et al. 2008 (whitecap coverage,
// https://doi.org/10.1029/2008GL036165); Holthuijsen, Powell and Pietrzak 2012 (white cover of whitecaps and wind-blown
// streaks to hurricane winds, https://doi.org/10.1029/2012JC007983); Tessendorf 2001 (Gerstner fold bound used by Water).
import type { Wave } from './index.js';
import { fault } from '../../shared/errors.js';
import { philox } from '@margoengine/math/random';

const G = 9.81;
/** Most trains a Water takes. */
const MAX_TRAINS = 8;
const WHITECAP_ONSET = 3.7;
const WHITECAP_FIT_LIMIT = 23.09;
const LOW_WIND_SCALE = 3.18e-5; // Published percentage coefficient divided by 100.
const HIGH_WIND_SCALE = 4.82e-6;
const HIGH_WIND_OFFSET = 1.98;
const COVERAGE_RATIO = Math.cbrt(LOW_WIND_SCALE / HIGH_WIND_SCALE);
const COVERAGE_JOIN = (COVERAGE_RATIO * WHITECAP_ONSET + HIGH_WIND_OFFSET) / (COVERAGE_RATIO - 1);
// The white cover of the sea, whitecaps and streaks together, fitted to photographs from aircraft in hurricanes by
// Holthuijsen, Powell and Pietrzak (2012), W = 0.98 tanh(0.00255 exp(0.166 U10)) (as restated with its saturation wind
// of 48 m/s, beta = 0.166 x 48 = 8, by Golbraikh and Shtemler 2016 and 2024, arXiv:2404.17004, eq. 4).
const WHITE_MOST = 0.98;
const WHITE_SCALE = 0.00255;
const WHITE_RATE = 0.166;

/** What `seaState` takes besides the wind speed. */
export interface SeaStateOptions {
  /** Distance the wind has blown over open water, 1 to 1e7 metres. Default 100,000. */
  fetch?: number;
  /** Direction the waves travel in the XZ plane (any nonzero length). Default [1, 0.3]. */
  direction?: readonly [number, number];
  /** Trains, an integer 1 to 8; their wavelengths are fixed by this number alone. Default 8. */
  trains?: number;
  /** Shifts the trains' phases, any finite number. Default 0. */
  seed?: number;
}

/** The sea a wind raises: its height, period, coverage and the swell trains for `WaterOptions.waves`. */
export interface SeaState {
  /** Wind speed at 10 m, m/s. */
  windSpeed: number;
  /** Significant wave height Hs = 4 sqrt(variance of the surface), metres. */
  significantHeight: number;
  /** Period of the spectrum's peak, seconds (0 when there is no wind). */
  peakPeriod: number;
  /** Deep-water wavelength of the peak, metres (0 when there is no wind). */
  peakWavelength: number;
  /** True when the fetch is long enough that the sea has stopped growing (the fully developed limit). */
  fullyDeveloped: boolean;
  /** Estimated fraction of the wind sea covered by whitecaps. */
  whitecapCoverage: number;
  /** Estimated fraction covered by wind-blown foam streaks past the whitecaps' saturation (0 below about 20.6 m/s). */
  streakCoverage: number;
  /** The trains for `WaterOptions.waves`, longest first; none folds the surface. */
  waves: Wave[];
}

/**
 * Wind-only whitecap fraction at `windSpeed` m/s at 10 m. Callaghan et al. (2008), Eqs. 1–2, joined at
 * their crossing near 10.18 m/s. Coverage holds at the 23.09 m/s endpoint beyond the fit's domain.
 */
export function whitecapCoverage(windSpeed: number): number {
  check('windSpeed', windSpeed, 0, 100);
  if (windSpeed < COVERAGE_JOIN) return LOW_WIND_SCALE * Math.max(0, windSpeed - WHITECAP_ONSET) ** 3;
  return HIGH_WIND_SCALE * (Math.min(windSpeed, WHITECAP_FIT_LIMIT) + HIGH_WIND_OFFSET) ** 3;
}

/**
 * The white cover of the sea at `windSpeed` m/s at 10 m, whitecaps and wind-blown streaks together, 0 to 0.98: the fit
 * of Holthuijsen, Powell and Pietrzak (2012) to hurricane photographs, 0.98 tanh(0.00255 exp(0.166 U)). About 13% at
 * 24 m/s, 35% at 30, 94% at 40 and 98% (a whiteout) from about 45 m/s.
 */
export function foamCoverage(windSpeed: number): number {
  check('windSpeed', windSpeed, 0, 100);
  return WHITE_MOST * Math.tanh(WHITE_SCALE * Math.exp(WHITE_RATE * windSpeed));
}

/**
 * The share of the sea under wind-blown foam streaks at `windSpeed` m/s: the white cover of Holthuijsen et al. (2012)
 * past the most the breaking crests cover (Callaghan et al. 2008's 7.6%, where whitecaps saturate). 0 up to about
 * 20.6 m/s, where the WMO Beaufort scale's force 9 first names dense streaks; about 6% at 24 m/s, 18% at 28, 27% at 30
 * and 90% at 50, so a force 10 to 11 sea is marbled white and a hurricane's is white.
 */
export function streakCoverage(windSpeed: number): number {
  return Math.max(0, foamCoverage(windSpeed) - whitecapCoverage(WHITECAP_FIT_LIMIT));
}

/** The fixed wavelengths of `trains` trains, shortest first: log-spaced from 2 m to 1,500 m. */
export function seaWavelengths(trains = MAX_TRAINS): number[] {
  count(trains);
  if (trains === 1) return [Math.sqrt(2 * 1500)];
  return Array.from({ length: trains }, (_, i) => 2 * 750 ** (i / (trains - 1)));
}

function check(name: string, value: number, low: number, high: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high)
    throw fault('unsupported', `Invalid sea ${name}; use a number from ${low} to ${high}`, 'ocean');
}
function count(trains: number): void {
  if (!Number.isInteger(trains) || trains < 1 || trains > MAX_TRAINS)
    throw fault('unsupported', 'Invalid sea trains; use an integer from 1 to 8', 'ocean');
}

/** JONSWAP shape (unnormalised) at frequency f, peak fp, peak enhancement 3.3. */
function shape(f: number, fp: number): number {
  const sigma = f <= fp ? 0.07 : 0.09,
    r = Math.exp(-((f - fp) ** 2) / (2 * sigma * sigma * fp * fp));
  return f ** -5 * Math.exp(-1.25 * (fp / f) ** 4) * 3.3 ** r;
}

/** The direction, XZ, a sea takes when its wind gives none (`SeaStateOptions.direction`). */
export const SEA_DIRECTION: readonly [number, number] = [1, 0.3];
/**
 * The sea a wind of `windSpeed` m/s (at 10 m) raises over `fetch` metres: Hs = 0.0016 sqrt(g F / U^2) U^2 / g, never
 * above the fully developed 0.22 U^2 / g, with the peak at fp = 3.5 (g / U) (g F / U^2)^-0.33, never below 0.13 g / U. The
 * spectrum's variance goes into the fixed wavelengths by integrating it over each one's band, so the sea's height is Hs
 * whatever the number of trains. Each train's steepness keeps `steepness x amplitude x wavenumber` under 1 / trains, the
 * fold bound of `Water`, so no wind folds the surface. Wind 0 is a flat sea.
 * @throws MargoError `'unsupported'` (errors#ocean) for a wind outside 0 to 100, a fetch outside 1 to 1e7, trains outside
 * 1 to 8 or a zero direction.
 */
export function seaState(windSpeed: number, options: SeaStateOptions = {}): SeaState {
  const { fetch = 100000, direction = SEA_DIRECTION, trains = MAX_TRAINS, seed = 0 } = options;
  check('windSpeed', windSpeed, 0, 100);
  check('fetch', fetch, 1, 1e7);
  check('seed', seed, -1e9, 1e9);
  count(trains);
  const length = Math.hypot(direction[0], direction[1]);
  if (direction.length !== 2 || !Number.isFinite(length) || !length)
    throw fault('unsupported', 'Invalid sea direction; use a nonzero [x, z]', 'ocean');
  const lengths = seaWavelengths(trains),
    flat = windSpeed === 0,
    u2 = windSpeed * windSpeed,
    grown = flat ? 0 : (0.0016 * Math.sqrt((G * fetch) / u2) * u2) / G,
    limit = flat ? 0 : (0.22 * u2) / G,
    hs = Math.min(grown, limit),
    fpFetch = flat ? 1 : 3.5 * (G / windSpeed) * ((G * fetch) / u2) ** -0.33,
    fpLimit = flat ? 1 : (0.13 * G) / windSpeed,
    fp = Math.max(fpFetch, fpLimit),
    waves: Wave[] = [];
  // Variance in each train's band (log-spaced edges halfway between the wavelengths in log wavenumber).
  const step = trains === 1 ? 750 : 750 ** (1 / (trains - 1)),
    mass = lengths.map((center) => {
      if (flat) return 0;
      const lo = center / Math.sqrt(step),
        hi = center * Math.sqrt(step),
        // f = sqrt(g k) / 2 pi = sqrt(g / (2 pi lambda)); the long wavelength is the low frequency.
        f = (lambda: number) => Math.sqrt(G / (2 * Math.PI * lambda)),
        f0 = f(hi),
        f1 = f(lo),
        n = 200;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const a = f0 * (f1 / f0) ** ((i + 0.5) / n);
        sum += (shape(a, fp) * a * Math.log(f1 / f0)) / n;
      }
      return sum;
    }),
    total = mass.reduce((a, b) => a + b, 0),
    peakLength = flat ? 0 : G / (2 * Math.PI * fp * fp),
    variance = (hs / 4) ** 2,
    unit = [direction[0] / length, direction[1] / length],
    base = Math.atan2(unit[1], unit[0]);
  // Longest first; the train nearest the peak travels along the wind, the others turn away from it (wider the further
  // they are from the peak in octaves), alternating sides (Horvath 2015).
  const order = lengths.map((_, i) => i).reverse(),
    nearest = lengths.reduce(
      (best, l, i) =>
        !flat && Math.abs(Math.log(l / peakLength)) < Math.abs(Math.log(lengths[best] / peakLength)) ? i : best,
      0,
    );
  let side = 1;
  for (const i of order) {
    const lambda = lengths[i],
      k = (2 * Math.PI) / lambda,
      amplitude = total > 0 ? Math.sqrt((2 * variance * mass[i]) / total) : 0,
      octaves = flat ? 0 : Math.abs(Math.log2(lambda / peakLength)),
      spread = i === nearest ? 0 : Math.min(75, 12 * (1 + octaves)) * (Math.PI / 180) * side,
      angle = base + spread,
      room = amplitude * k * trains,
      steepness = room > 0 ? Math.min(0.6, 0.95 / room) : 0.6;
    if (i !== nearest) side = -side;
    waves.push({
      direction: [Math.cos(angle), Math.sin(angle)],
      amplitude,
      wavelength: lambda,
      steepness,
      // Golden-ratio phases keep the trains from lining up at the origin.
      phase: ((i + 1) * 2.399963229728653 + seed) % (2 * Math.PI),
    });
  }
  return {
    windSpeed,
    significantHeight: hs,
    peakPeriod: flat ? 0 : 1 / fp,
    peakWavelength: peakLength,
    fullyDeveloped: !flat && (fpFetch <= fpLimit || grown >= limit),
    whitecapCoverage: flat ? 0 : whitecapCoverage(windSpeed),
    streakCoverage: flat ? 0 : streakCoverage(windSpeed),
    waves,
  };
}

/** Frequency bins of a {@link windSea}. */
const SEA_BINS = 32;
/** Waves in each frequency bin of a {@link windSea}: 32 x 28 = 896, the most `Water` draws (`WATER_SEA_WAVES`). */
const SEA_SPREAD = 28;
/** Shortest and longest wave a {@link windSea} holds, metres (the trains' span). */
const SEA_SHORTEST = 2;
const SEA_LONGEST = 1500;
const deepFrequency = (lambda: number) => Math.sqrt(G / (2 * Math.PI * lambda));

/** What `windSea` takes besides the wind speed (the wind as `seaState` takes it, and the waves' seed). */
export interface WindSeaOptions {
  /** Distance the wind has blown over open water, 1 to 1e7 metres. Default 100,000. */
  fetch?: number;
  /** Direction the waves travel in the XZ plane (any nonzero length). Default [1, 0.3]. */
  direction?: readonly [number, number];
  /** The waves' frequencies, directions and phases: another seed is another sea of the same spectrum, 0 to 2^32 - 1. Default 1. */
  seed?: number;
}

/**
 * A continuous sea of a wind as many linear waves (`WaterOptions.sea` takes one; `Water` with no `waves` and no `sea`
 * draws its own): {@link WindSea.count} deep-water waves summed once each, height a cos(kx x + kz z + phase).
 */
export interface WindSea {
  /** The waves at time `t` seconds into `out`, four numbers a wave (kx, kz rad/m, amplitude m, phase rad); returns how many. */
  waveComponents(t: number, out: Float32Array): number;
  /** How many waves (896, or 0 for no wind). */
  readonly count: number;
  /** The sea's significant wave height, 4 sqrt(sum a^2 / 2), metres: the `significantHeight` of `seaState` for the same wind. */
  readonly significantHeight: number;
  /** The waves' mean square slope, sum (a k)^2 / 2. */
  readonly meanSquareSlope: number;
  /** Multiplies every amplitude (0 to 1e4; default 1): `Water.setWaveHeight` scales its own sea with it. */
  scale: number;
}

/** The windSea stream's key word ("WSEA"), so its draws are its own among the world's Philox streams. */
const SEA_STREAM = 0x57534541;
/** A wave's three uniform draws on [0, 1) (frequency, direction, phase): Philox4x32-10 of (bin, wave) under (seed, stream). */
function draws(seed: number, bin: number, wave: number, out: Uint32Array): Uint32Array {
  return philox(bin, wave, 0, 0, seed, SEA_STREAM, out);
}

/** Donelan, Hamilton and Hui (1985) sech^2(beta theta) spread at r = f / fp, with Banner's (1990) beta above r 1.6. */
function spreadBeta(r: number): number {
  if (r < 0.56) return 2.61 * 0.56 ** 1.3;
  if (r < 0.95) return 2.61 * r ** 1.3;
  if (r < 1.6) return 2.28 * r ** -1.3;
  return 10 ** (-0.4 + 0.8393 * Math.exp(-0.567 * Math.log(r * r)));
}

/**
 * The sea of a wind of `windSpeed` m/s (at 10 m) over `fetch` metres as a continuous spectrum: the fetch-limited
 * JONSWAP spectrum of {@link seaState} (the same Hs and peak) on 32 log-spaced frequency bins from 0.6 to 6 times the
 * peak frequency (within the 2 m to 1,500 m of the trains), its energy spread over direction by the sech^2 spread of
 * Donelan, Hamilton and Hui (1985) with Banner's (1990) width above 1.6 times the peak, as Horvath (2015) recommends for
 * film. Each bin's energy goes into 28 waves of equal energy, their directions stratified through the spread's
 * cumulative share and each wave given its own frequency within the bin (single summation: Jefferys 1987, "Directional
 * seas should be ergodic", Applied Ocean Research 9(4)), so no two waves share a wavenumber and the sum never repeats
 * across a frame, the regular rows of a sum of a few trains (KB-WATER-FARROWS1). The first 64 waves (two of each bin)
 * sample the whole spectrum; the rest follow. Deep water: omega^2 = g k.
 * @throws MargoError `'unsupported'` (errors#ocean) for a wind outside 0 to 100, a fetch outside 1 to 1e7, a zero
 * direction or a seed that is not an integer from 0 to 2^32 - 1.
 */
export function windSea(windSpeed: number, options: WindSeaOptions = {}): WindSea {
  const { fetch = 100000, direction = SEA_DIRECTION, seed = 1 } = options;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw fault('unsupported', 'Invalid sea seed; use an integer from 0 to 2^32 - 1', 'ocean');
  const state = seaState(windSpeed, { fetch, direction, trains: 1 }),
    hs = state.significantHeight,
    n = hs > 0 ? SEA_BINS * SEA_SPREAD : 0,
    kx = new Float64Array(n),
    kz = new Float64Array(n),
    amp = new Float64Array(n),
    omega = new Float64Array(n),
    phase = new Float64Array(n);
  let slope = 0;
  if (n) {
    const fp = 1 / state.peakPeriod,
      lo = Math.max(deepFrequency(SEA_LONGEST), Math.min(0.6 * fp, deepFrequency(SEA_SHORTEST) / 1.5)),
      hi = Math.min(deepFrequency(SEA_SHORTEST), Math.max(6 * fp, 1.5 * lo)),
      edge = (i: number) => lo * (hi / lo) ** (i / SEA_BINS),
      energy = Array.from({ length: SEA_BINS }, (_, i) => {
        const a = edge(i),
          b = edge(i + 1);
        let sum = 0;
        for (let s = 0; s < 16; s++) {
          const f = a * (b / a) ** ((s + 0.5) / 16);
          sum += (shape(f, fp) * f * Math.log(b / a)) / 16;
        }
        return sum;
      }),
      total = energy.reduce((x, y) => x + y, 0),
      variance = (hs / 4) ** 2,
      length = Math.hypot(direction[0], direction[1]),
      base = Math.atan2(direction[1] / length, direction[0] / length),
      // Two directions of each bin first (the first 64 waves span the spectrum), then the rest in order.
      order = [7, 21, ...Array.from({ length: SEA_SPREAD }, (_, j) => j).filter((j) => j !== 7 && j !== 21)];
    const words = new Uint32Array(4);
    for (let i = 0; i < SEA_BINS; i++) {
      const a = Math.sqrt((2 * variance * energy[i]) / total / SEA_SPREAD);
      for (let m = 0; m < SEA_SPREAD; m++) {
        const u = draws(seed, i, m, words),
          j = order[m],
          f = edge(i) * (edge(i + 1) / edge(i)) ** (u[0] / 4294967296),
          beta = spreadBeta(f / fp),
          edgeShare = Math.tanh(beta * Math.PI),
          // Inverse of the spread's cumulative share (tanh(beta theta) / tanh(beta pi) + 1) / 2 at a stratified share.
          theta = base + Math.atanh(edgeShare * (2 * ((j + u[1] / 4294967296) / SEA_SPREAD) - 1)) / beta,
          w = 2 * Math.PI * f,
          k = (w * w) / G,
          row = m * SEA_BINS + i;
        kx[row] = k * Math.cos(theta);
        kz[row] = k * Math.sin(theta);
        amp[row] = a;
        omega[row] = w;
        phase[row] = (2 * Math.PI * u[2]) / 4294967296;
        slope += 0.5 * (a * k) ** 2;
      }
    }
  }
  const sea = {
    count: n,
    significantHeight: hs,
    meanSquareSlope: slope,
    scale: 1,
    waveComponents(t: number, out: Float32Array): number {
      if (!(out instanceof Float32Array) || out.length < 4 * n)
        throw fault('unsupported', `windSea writes ${4 * n} numbers; pass a Float32Array that long`, 'ocean');
      if (typeof t !== 'number' || !(Math.abs(t) <= 1e9))
        throw fault('unsupported', 'Invalid sea time; pass finite seconds within 1e9', 'ocean');
      if (!(sea.scale >= 0 && sea.scale <= 1e4))
        throw fault('unsupported', 'Invalid sea scale; use 0 to 10000', 'ocean');
      for (let i = 0; i < n; i++) {
        // The phase in doubles, brought into [0, 2 pi) before f32 rounding (WGSL bounds sin and cos within [-pi, pi]).
        const p = phase[i] - omega[i] * t;
        out[4 * i] = kx[i];
        out[4 * i + 1] = kz[i];
        out[4 * i + 2] = amp[i] * sea.scale;
        out[4 * i + 3] = p - 2 * Math.PI * Math.floor(p / (2 * Math.PI));
      }
      return n;
    },
  };
  return sea;
}

// The drawn water as the physics framework's sea, for floating bodies on it (SEA-02, SEA-04 with SEA-12).
export { seaSurface, type SeaSurfaceOptions, type SurfaceSource } from './sea-surface.js';
