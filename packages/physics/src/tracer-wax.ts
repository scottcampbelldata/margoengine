import { MargoError } from '@margoengine/math/errors';
import { exp, pow } from '@margoengine/math/pinned';

/** Mean-to-centre thickness ratio for Nihoul's finite axisymmetric oil film. */
export const WAX_FILM_MEAN = 2 / 3;

// Brönner et al. A11–A13: integrate exactly up to the reported visible edge, at 1.5 e-folding radii.
const EDGE_EXPONENT = 4.133513940946613; // 1.5^3.5
export const FED_WAX_FILM_MEAN = 0.3937917820009995;

export interface FedWaxFilm {
  terminalRadius: number;
  integralRate: number;
}

export function fedWaxFilm(
  volume: number,
  oilDensity: number,
  reducedGravity: number,
  yieldStress: number,
  waterDensity: number,
  viscosity: number,
): FedWaxFilm {
  const head = oilDensity * reducedGravity;
  const terminalThickness = (2 * Math.sqrt(3) * yieldStress) / head;
  const centreDepthArea = volume / (Math.PI * FED_WAX_FILM_MEAN);
  const terminalRadius = Math.sqrt(centreDepthArea / terminalThickness);
  // Equation 6 with c = 1.5. Convert the evolution of R^4 to the integral of the normalized squared radius.
  const integralRate =
    (2.25 * pow(head / centreDepthArea, 2 / 3) * terminalThickness * terminalThickness) /
    pow(waterDensity * waterDensity * viscosity, 1 / 3);
  if (!(terminalRadius > 0 && integralRate > 0 && Number.isFinite(terminalRadius) && Number.isFinite(integralRate)))
    throw new MargoError(
      'unsupported',
      'The fed wax film is outside numeric range. Use physical oil and water properties, feed volume and yield stress.',
    );
  return { terminalRadius, integralRate };
}

/** Advance a fed coherent film through the current step, splitting the step at pump shutoff. */
export function advanceFedWax(
  film: FedWaxFilm,
  previous: number,
  age: number,
  step: number,
  duration: number,
  inertialScale: number,
): number {
  const begin = Math.max(0, age - step);
  const feedEnd = Math.min(age, duration);
  let radius = previous;
  if (feedEnd > begin) {
    const fraction = ((begin + feedEnd) / 2) / duration;
    radius = advanceWaxVolume(film, radius, fraction, feedEnd - begin);
  }
  if (age > duration) radius = advanceWaxVolume(film, radius, 1, age - Math.max(duration, begin));
  const fraction = Math.min(1, age / duration);
  const inertialRadius = inertialScale * Math.sqrt(age) * Math.sqrt(Math.sqrt(fraction));
  return Math.min(radius, inertialRadius);
}

function advanceWaxVolume(film: FedWaxFilm, radius: number, fraction: number, step: number): number {
  const limit = film.terminalRadius * Math.sqrt(fraction);
  const relative = radius / limit;
  // The feed can support an existing patch below the threshold for spreading.
  if (relative >= 1) return radius;
  const squared = relative * relative;
  const root = pow(1 - squared, 1 / 3);
  const from = squared / (1 + root + root * root);
  const time = waxIntegral(from) + (film.integralRate * step) / pow(fraction, 2 / 3);
  return Math.max(radius, radiusAtWaxTime(limit, time));
}

export function waxLimit(volume: number, oilDensity: number, reducedGravity: number, yieldStress: number): number {
  // Brönner et al. (2018), Eq. A7. Convert shear yield stress to elongational yield stress.
  const terminalThickness = (2 * Math.sqrt(3) * yieldStress) / (oilDensity * reducedGravity);
  const radius = Math.sqrt(volume / (Math.PI * WAX_FILM_MEAN * terminalThickness));
  if (!(radius > 0 && Number.isFinite(radius)))
    throw new MargoError(
      'unsupported',
      'The waxy oil stopping radius is invalid; use physical buoyancy and yield stress.',
    );
  return radius;
}

/** Solve the fixed-volume form of Brönner et al.'s Eq. A8 without time-stepping the singular radius. */
export function waxRadius(limit: number, freeRadius: number): number {
  const ratio = freeRadius / limit;
  const square = ratio * ratio;
  const time = (square * square) / 2;
  if (time <= Number.EPSILON * Number.EPSILON) return freeRadius;
  return radiusAtWaxTime(limit, time);
}

function radiusAtWaxTime(limit: number, time: number): number {
  if (time >= 2.25) return limit;
  // With y=(R/limit)² and u=1-(1-y)^(1/3), the integral of y/(1-y)^(2/3) is
  // 3u²(u²-4u+6)/4. Bound the root relative to u, even for a newly released film.
  let low = Math.sqrt(time / 4.5);
  let high = Math.min(1, Math.sqrt(time / 2.25));
  for (let step = 0; step < 48; step++) {
    const u = (low + high) / 2;
    if (waxIntegral(u) < time) low = u;
    else high = u;
  }
  const u = (low + high) / 2;
  return limit * Math.sqrt(u * (3 - 3 * u + u * u));
}

function waxIntegral(u: number): number {
  const distance = 2 - u;
  return 0.75 * u * u * (distance * distance + 2);
}

/** Inverse radial mass CDF of the profile h/h0=sqrt(1-r²/R²). */
export function waxMassRadius(fraction: number): number {
  return Math.sqrt(1 - pow(1 - fraction, 2 / 3));
}

/** Inverse radial mass CDF of the fed film's truncated super-Gaussian thickness. */
export function fedWaxMassRadius(fraction: number): number {
  const target = fraction * FED_WAX_FILM_MEAN;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 40; i++) {
    const radius = (low + high) / 2;
    const exponent = EDGE_EXPONENT * pow(radius, 3.5);
    // Positive-term series for the lower incomplete gamma, with exponent at most 1.5^3.5.
    let term = 1;
    let sum = 1;
    for (let n = 1; n <= 32; n++) {
      term *= exponent / (n + 4 / 7);
      sum += term;
      if (term <= Number.EPSILON * sum) break;
    }
    const mass = radius * radius * exp(-exponent) * sum;
    if (mass < target) low = radius;
    else high = radius;
  }
  return (low + high) / 2;
}
