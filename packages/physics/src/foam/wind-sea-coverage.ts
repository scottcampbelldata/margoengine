import type { WaveSpectrumSample } from '@margoengine/math/fields';
import { DEFAULT_GRAVITY } from '@margoengine/math/gravity';
import { cos, exp, hypot, ln, sin } from '@margoengine/math/pinned';
import { bandWidth } from '../waves/spectral.js';
import { foamError } from './errors.js';

const COVERAGE_PER_DISSIPATION = 0.014;
// Lower endpoint of the observed onset range (0.013 to 0.038 W/m², Hwang and Sletten §3).
const ONSET_DISSIPATION = 0.013;
const LOG_ONSET = ln(ONSET_DISSIPATION);
const LOG_FULL_COVERAGE = ln(ONSET_DISSIPATION + 1 / COVERAGE_PER_DISSIPATION);
const TWO_PI = 2 * Math.PI;
const LOG_DISSIPATION_FACTOR = ln(0.2 / 16) + 3.3 * ln(TWO_PI);
const WIND_SEA_SPEED_FACTOR = 1.7;

/**
 * Wind-sea moments from a spectrum and its local dispersion wavenumbers, already checked by breakingStatistics.
 * Use WAVEWATCH III v6.07, pp. 112–113, eqs. 2.251–2.252, to select bins in the wind's influence:
 * https://raw.githubusercontent.com/wiki/NOAA-EMC/WW3/files/manual.pdf
 *
 * Returns undefined outside the deep-water and paired wave-age domain of the Hwang–Sletten coverage law.
 */
export function windSeaMoments(
  spectrum: WaveSpectrumSample,
  wavenumbers: Float64Array,
  windX: number,
  windZ: number,
  gravity = -DEFAULT_GRAVITY[1],
): { significantHeight: number; peakPeriod: number } | undefined {
  const { frequencies, directions, energy, depth } = spectrum;
  const windSpeed = hypot(windX, windZ);
  if (
    !Number.isFinite(windSpeed) ||
    !(gravity > 0 && Number.isFinite(gravity)) ||
    wavenumbers.length !== frequencies.length
  )
    throw foamError(
      'unsupported',
      'Wind-sea moments need finite wind speed, positive gravity and one wavenumber per frequency. Pass matching bins and SI inputs.',
    );
  if (windSpeed === 0 || !(depth > 0)) return undefined;

  const projectedWind = new Float64Array(directions.length);
  for (let j = 0; j < directions.length; j++) {
    const direction = directions[j]! % TWO_PI;
    projectedWind[j] = WIND_SEA_SPEED_FACTOR * (windX * cos(direction) + windZ * sin(direction));
  }

  const dtheta = TWO_PI / directions.length;
  let variance = 0;
  let peakDensity = 0;
  let peak = 0;
  for (let i = 0; i < frequencies.length; i++) {
    const k = wavenumbers[i]!;
    if (!(k > 0 && Number.isFinite(k)))
      throw foamError(
        'unsupported',
        'Wind-sea moments need positive finite dispersion wavenumbers. Recompute them for the supplied spectrum and depth.',
      );
    const phaseSpeed = (TWO_PI * frequencies[i]!) / k;
    let density = 0;
    for (let j = 0; j < directions.length; j++)
      if (projectedWind[j]! > phaseSpeed) density += energy[i * directions.length + j]!;
    variance += density * dtheta * bandWidth(frequencies, i);
    if (density > peakDensity) {
      peakDensity = density;
      peak = i;
    }
  }

  if (!(variance > 0) || wavenumbers[peak]! * depth < Math.PI) return undefined;
  const peakFrequency = frequencies[peak]!;
  const inverseWaveAge = (TWO_PI * peakFrequency * windSpeed) / gravity;
  if (!(inverseWaveAge >= 0.8 && inverseWaveAge <= 3)) return undefined;
  const peakPeriod = 1 / peakFrequency;
  const significantHeight = 4 * Math.sqrt(variance);
  if (!(Number.isFinite(significantHeight) && Number.isFinite(peakPeriod)))
    throw foamError(
      'failed',
      'Wind-sea height or period exceeds the numeric range. Supply wave energy and frequencies in SI units.',
    );
  return { significantHeight, peakPeriod };
}

/**
 * Total whitecap area fraction (including residual foam) for a deep-water wind sea.
 * P. A. Hwang and M. A. Sletten, "Energy dissipation of wind-generated waves and whitecap coverage" (2008),
 * eqs. 15 and 18, https://doi.org/10.1029/2007JC004277. Their wave-paired data cover inverse wave ages 0.8 to 3.
 *
 * @param windSpeed Neutral wind speed at 10 m above the water, m/s.
 * @param airDensity Air density, kg/m³.
 * @param waveHeight Significant wave height of the wind-sea partition, m.
 * @param peakPeriod Peak period of the wind-sea partition, s.
 * @param gravity Local gravity magnitude, m/s².
 */
export function windSeaCoverage(
  windSpeed: number,
  airDensity: number,
  waveHeight: number,
  peakPeriod: number,
  gravity = -DEFAULT_GRAVITY[1],
): number {
  if (
    !(windSpeed >= 0 && Number.isFinite(windSpeed)) ||
    !(airDensity > 0 && Number.isFinite(airDensity)) ||
    !(waveHeight >= 0 && Number.isFinite(waveHeight)) ||
    !(peakPeriod > 0 && Number.isFinite(peakPeriod)) ||
    !(gravity > 0 && Number.isFinite(gravity))
  )
    throw foamError(
      'unsupported',
      'Wind-sea coverage needs finite nonnegative wind speed and wave height and finite positive air density, peak period and gravity. Pass these values in SI units.',
    );
  if (waveHeight === 0 || windSpeed === 0) return 0;

  // Eq. 15: D = 0.20 * rhoAir * U^3 * (omega * U / g)^3.3 * ((Hs / 4)^2 * g^2 / U^4).
  // Collect the powers before taking logs so finite inputs cannot overflow in the intermediate products.
  const logDissipation =
    LOG_DISSIPATION_FACTOR +
    ln(airDensity) +
    2 * ln(waveHeight) -
    3.3 * ln(peakPeriod) +
    2.3 * ln(windSpeed) -
    1.3 * ln(gravity);
  if (logDissipation <= LOG_ONSET) return 0;
  if (logDissipation >= LOG_FULL_COVERAGE) return 1;
  return Math.min(1, Math.max(0, COVERAGE_PER_DISSIPATION * (exp(logDissipation) - ONSET_DISSIPATION)));
}
