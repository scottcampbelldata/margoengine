import { ln, pow } from '@margoengine/math/pinned';
import { MAX_GONG_RADIUS_80, spumeFlux } from '../foam/spume.js';
import { RHO } from './environment.js';

/** Flux density at this radius in droplets m⁻² s⁻¹ µm⁻¹ scales all of Andreas's large-radius bands. */
export const SPUME_REFERENCE_RADIUS_80 = 37.5;

interface SpumeBand {
  /** Cube-mean formation diameter, in metres. */
  diameter: number;
  /** kg m⁻² s⁻¹ per unit flux at the reference radius. */
  massScale: number;
}

/** Exact number and formation-volume moments of the disjoint power-law bands in Andreas (1998), eqs. 3.4, 3.5 and 3.8. */
export function spumeBands(): readonly SpumeBand[] {
  // Eq. 3.4: r80 = 0.518 * r0^0.976, with both radii in micrometres.
  const radiusFactor = 0.518;
  const radiusExponent = 0.976;
  const maxRadius80 = radiusFactor * pow(500, radiusExponent);
  const volumeExponent = 3 / radiusExponent;
  const volumeScale = pow(1 / radiusFactor, volumeExponent);
  // The ratios of flux densities have no wind-speed dependence above the Gong cutoff.
  const referenceWind = 20;
  const referenceFlux = spumeFlux(referenceWind, SPUME_REFERENCE_RADIUS_80)!;
  return (
    [
      [MAX_GONG_RADIUS_80, SPUME_REFERENCE_RADIUS_80, 1],
      [SPUME_REFERENCE_RADIUS_80, 100, 2.8],
      [100, maxRadius80, 8],
    ] as const
  ).map(([lo, hi, slope]) => {
    const middle = (lo + hi) / 2;
    const coefficient = (spumeFlux(referenceWind, middle)! / referenceFlux) * pow(middle, slope);
    const count = coefficient * moment(lo, hi, -slope);
    const volume = coefficient * volumeScale * moment(lo, hi, volumeExponent - slope);
    return {
      diameter: 2e-6 * pow(volume / count, 1 / 3),
      massScale: RHO[2] * ((4 * Math.PI) / 3) * 1e-18 * volume,
    };
  });
}

function moment(lo: number, hi: number, power: number): number {
  const exponent = power + 1;
  return exponent === 0 ? ln(hi / lo) : (pow(hi, exponent) - pow(lo, exponent)) / exponent;
}
