import { cos, exp, sin } from '@margoengine/math/pinned';

/** One resonant term of a body's heave radiation kernel: a `LoadCoupledRadiationResonance` taken along the vertical. */
export interface WakeHeaveResonance {
  /** Natural angular frequency, rad/s. */
  readonly frequency: number;
  /** Decay coefficient, 1/s. */
  readonly decayRate: number;
  /** Kernel amplitude along heave, N/m. */
  readonly strength: number;
}

const PI = 3.141592653589793;
/** The source's band runs from its depth to this fraction deeper, so its transfer never passes e^(-k d). */
export const WAKE_SOURCE_BAND = 1 / 32;

/**
 * How far under the surface a heaving body's displaced water enters the wake, m: the least depth at which the wake
 * carries off no more energy, at any wavelength the grid holds, than the body's own radiation gives up.
 *
 * A body of waterplane `area` heaving at speed v moves area v of water a second. Put in at the surface, the waves
 * that makes damp the heave by rho g k area^2 / (4 c_g) (Haskind's relation between the wave a motion makes and the
 * push a wave gives it, with the long-wave push rho g area; c_g the group speed): right for a body small against the
 * wave, several times too much for one as wide as the wave is long, whose hull lies under the surface. Put in at depth
 * d the wave is smaller by G = cosh(k (D - d)) / cosh(k D), e^(-k d) in deep water (the wake's submerged-source
 * transfer), and so is the push the same body takes from a passing wave. The body's radiation model damps its heave
 * by B(omega), the sum over its resonances of strength decay omega^2 / ((frequency^2 - omega^2)^2 + decay^2 omega^2),
 * or less where the loads' step of `step` seconds (backward Euler) flattens a resonance.
 * The depth returned is the least with G^2 rho g k area^2 / (4 c_g) <= B at every wave number from the grid's length
 * to its cell, so bodies that trade waves through their wakes cannot gain energy by the trade. Panel damping follows
 * e^(-2 k d) closely over the waves a body makes (a half-sunk sphere: d near 1.2 radii), so the wake carries nearly
 * all the energy the body loses. `undefined` when the model has no heave damping.
 */
export function wakeSourceDepth(
  area: number,
  heave: readonly WakeHeaveResonance[],
  water: { density: number; gravity: number; depth: number; cellSize: number; length: number; step: number },
): number | undefined {
  const { density, gravity, depth, cellSize, length, step } = water,
    COUNT = 128,
    first = (2 * PI) / length;
  let ratio = PI / cellSize / first;
  for (let n = COUNT; n > 1; n /= 2) ratio = Math.sqrt(ratio);
  const ks = new Float64Array(COUNT + 1),
    limit = new Float64Array(COUNT + 1);
  let k = first,
    any = false;
  for (let n = 0; n <= COUNT; n++, k *= ratio) {
    const deep = !(k * depth < 20),
      e = deep ? 0 : exp(-2 * k * depth),
      omega2 = gravity * k * ((1 - e) / (1 + e)),
      omega = Math.sqrt(omega2),
      group = (omega / (2 * k)) * (1 + (4 * k * depth * e) / (1 - e * e)),
      // Backward Euler, the step the loads take each resonance by, sees the frequency i omega as (1 - e^(-i omega dt)) / dt.
      rate = (1 - cos(omega * step)) / step,
      turn = sin(omega * step) / step,
      size = rate * rate + turn * turn;
    let damping = 0;
    for (const { frequency, decayRate, strength } of heave) {
      const gap = frequency * frequency - omega2,
        real = rate + decayRate + (frequency * frequency * rate) / size,
        imaginary = turn - (frequency * frequency * turn) / size;
      // The lesser of the kernel's damping and its damping as stepped: the step flattens each resonance's peak (by a
      // fifth for a sphere's main one at 60 steps a second), and a wake fed by the peak would carry off more than is lost.
      damping += Math.min(
        (strength * decayRate * omega2) / (gap * gap + decayRate * decayRate * omega2),
        (strength * real) / (real * real + imaginary * imaginary),
      );
    }
    ks[n] = k;
    limit[n] = Math.sqrt((damping * 4 * group) / (density * gravity * k * area * area));
    any ||= limit[n]! > 0;
  }
  if (!any || !limit.every(Number.isFinite)) return undefined;
  const fits = (d: number) =>
    ks.every((wave, n) => {
      const far = wave * (2 * depth - d),
        bed = wave * depth < 350 ? exp(-2 * wave * depth) : 0;
      return (exp(-wave * d) + (far < 700 ? exp(-far) : 0)) / (1 + bed) <= limit[n]!;
    });
  // The source sits in the water: no deeper than the bed, less the thin band it is spread over, nor than the grid is long.
  let low = 0,
    high = Math.min(depth / (1 + WAKE_SOURCE_BAND), length);
  // ponytail: water too shallow for the bound gets the source at the bed, where it makes the least wave it can; the
  // bound in shallow water would need the bed in the panel bake as well.
  if (!fits(high)) return high;
  for (let n = 0; n < 50; n++) {
    const mid = (low + high) / 2;
    if (fits(mid)) high = mid;
    else low = mid;
  }
  // Shallower than a quarter cell the grid cannot tell from the surface.
  return Math.max(high, cellSize / 4);
}
