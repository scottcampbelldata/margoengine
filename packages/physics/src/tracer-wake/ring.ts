import { cos, exp, ln } from '@margoengine/math/pinned';

const TWO_OVER_ROOT_PI = 1.1283791670955126;
const WEDGES = 64;
const COSINES = Array.from({ length: WEDGES }, (_, index) => cos((Math.PI * (index + 0.5)) / WEDGES));
// Fukumoto–Moffatt (2008), Fig. 1, ends at νt/R² = 0.05. Blend over the latter half of its range.
const ASYMPTOTIC_LIMIT = 0.05;

/** Self-convection differs from the fluid speed sampled at the centre of the Gaussian core. */
export function vortexRingConvection(radius: number, core: number, circulation: number, out: [number, number]): number {
  const ratio = core / radius;
  const age = (ratio * ratio) / 4;
  const blend = (2 * age) / ASYMPTOTIC_LIMIT - 1;
  if (blend >= 1) {
    vortexRingVelocity(radius, core, circulation, radius, 0, out);
    return out[1];
  }
  // Eq. 53, with σ = 2√(νt). Treat the emitted finite core as a virtual diffusive age.
  const asymptotic = (circulation / (4 * Math.PI * radius)) * (ln(8 / ratio) - 0.558 - 3.6716 * age);
  if (blend <= 0) return asymptotic;
  vortexRingVelocity(radius, core, circulation, radius, 0, out);
  return asymptotic + blend * blend * (3 - 2 * blend) * (out[1] - asymptotic);
}

/**
 * Radial multiplier for a Biot–Savart kernel convolved with the normalized isotropic Gaussian.
 * A straight vortex with this core has the Lamb–Oseen velocity and the same integrated circulation.
 */
function gaussianKernel(distanceSquared: number, core: number): number {
  const distance = Math.sqrt(distanceSquared);
  const q = distance / core;
  if (q < 0.5) {
    // Expand the enclosed three-dimensional Gaussian mass divided by q³, including at the filament.
    const x = q * q;
    let term = 1;
    let sum = 1 / 3;
    for (let order = 1; order <= 10; order++) {
      term *= -x / order;
      sum += term / (2 * order + 3);
    }
    return (2 * TWO_OVER_ROOT_PI * sum) / core / core / core;
  }
  const inverseDistanceCubed = 1 / distanceSquared / distance;
  if (q >= 6) return inverseDistanceCubed;
  const t = 1 / (1 + 0.3275911 * q);
  // Abramowitz and Stegun Eq. 7.1.26, evaluated as the complementary error function.
  const complement = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const enclosed = 1 - (complement + TWO_OVER_ROOT_PI * q) * exp(-q * q);
  return enclosed * inverseDistanceCubed;
}

/**
 * Velocity of a circular vortex ring in metres per second, in its radial and axial directions.
 * The loop radius and Gaussian core scale are in metres, and circulation is in m²/s.
 */
export function vortexRingVelocity(
  radius: number,
  core: number,
  circulation: number,
  radial: number,
  axial: number,
  out: [radial: number, axial: number],
): void {
  const r = radial / radius;
  const z = axial / radius;
  const a = core / radius;
  const axisSquared = z * z;
  if (r === 0) {
    out[0] = 0;
    out[1] = (0.5 * circulation * gaussianKernel(1 + axisSquared, a)) / radius;
    return;
  }
  const near = (r - 1) * (r - 1) + axisSquared;
  let across = 0;
  let along = 0;
  // Reflect the half-circle integral and cancel its tangential velocity by symmetry.
  for (const cosine of COSINES) {
    const weight = gaussianKernel(near + 2 * r * (1 - cosine), a);
    across += cosine * weight;
    along += (1 - r * cosine) * weight;
  }
  const scale = circulation / (2 * WEDGES * radius);
  out[0] = scale * z * across;
  out[1] = scale * along;
}
