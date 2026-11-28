// Holing a plate (FIRE-05 into SEA-10): the energy a blunt striker needs to push through a clamped steel plate, as a thin
// plate tears: it dishes as a membrane under the striker and tears at the striker's edge. The plate wraps the striker's
// rounded edge, so it meets it at a = d/2 + h/2 + r_e (the mid-surface over an edge radius r_e). A membrane of span radius
// R pushed there deflects as w = delta ln(R/r) / ln(R/a), so its slope at the edge is delta / (a ln(R/a)), and it tears
// when the stretch there, half the slope squared, reaches the failure strain: the deflection at tearing is
// a ln(R/a) sqrt(2 eps_f). The load rises close to linearly to the punching force 2 pi a h tau, so the energy is half their
// product, and never less than the shear work of pushing out a plug, pi d h^2 tau / 2.
//
// Measured: D. VanGoethem, T. Cordova and P. Reu, "C6 Plate Puncture Testing Report", Sandia National Laboratories
// SAND2012-7930, 2013 (unlimited release): 16-gauge (1.52 mm) mild steel plates, 37 ksi yield, clamped 6 inches across,
// pushed quasi-statically by flat cylindrical punches (section 2, Table 1, Figure 55): six 1-inch tests, 4,545 +/- 150 lbf
// at 15.57 +/- 0.22 mm, and four 0.5-inch tests, 2,500 +/- 8 lbf at 12.06 +/- 0.32 mm (read from the figure). The shear
// strength is fitted on the 1-inch peak, the edge radius on the ratio of the two peaks, the failure strain on the 1-inch
// deflection; the 0.5-inch deflection is held out.
import { ln, pow } from '@margoengine/math/pinned';
import { invalidExplosive } from './errors.js';

/** Mild steel's punching shear strength, Pa, its tearing strain, and a blunt striker's edge radius, m, fitted on Sandia's tests. */
export const MILD_STEEL_PLATE = { shearStrength: 149.6e6, failureStrain: 0.214, edgeRadius: 0.651e-3 } as const;

/** What holing a plate takes: the punching force, the deflection at tearing and the energy. */
export interface PlatePerforation {
  /** The peak force, N: 2 pi a h tau. */
  readonly force: number;
  /** The plate's deflection under the striker when it tears, m. */
  readonly deflection: number;
  /** The work to push through, J. */
  readonly energy: number;
}

/**
 * The work, J, to push a blunt striker of diameter `diameter` m through a plate `thickness` m thick, clamped at span radius
 * `span` m around the strike, of punching shear strength `shearStrength` Pa and tearing strain `failureStrain`.
 * @throws MargoError (`unsupported`) for a size or strength that is not finite and above 0.
 */
export function platePerforation(
  diameter: number,
  thickness: number,
  span: number,
  shearStrength: number = MILD_STEEL_PLATE.shearStrength,
  failureStrain: number = MILD_STEEL_PLATE.failureStrain,
  edgeRadius: number = MILD_STEEL_PLATE.edgeRadius,
): PlatePerforation {
  for (const [value, what] of [
    [diameter, 'Striker diameter'],
    [thickness, 'Plate thickness'],
    [span, 'Plate span'],
    [shearStrength, 'Shear strength'],
    [failureStrain, 'Failure strain'],
  ] as const)
    if (!(Number.isFinite(value) && value > 0))
      throw invalidExplosive(`${what} must be a finite number above 0; got ${value}. You must give it in SI units.`);
  if (!(Number.isFinite(edgeRadius) && edgeRadius >= 0))
    throw invalidExplosive(
      `Edge radius must be a finite number of 0 or more metres; got ${edgeRadius}. You must give it in metres.`,
    );
  const a = diameter / 2 + thickness / 2 + edgeRadius;
  const force = 2 * Math.PI * a * thickness * shearStrength;
  const plug = (Math.PI * diameter * thickness * thickness * shearStrength) / 2;
  if (span <= a) return { force: Math.PI * diameter * thickness * shearStrength, deflection: thickness, energy: plug };
  const deflection = a * ln(span / a) * pow(2 * failureStrain, 0.5);
  return { force, deflection, energy: Math.max((force * deflection) / 2, plug) };
}
