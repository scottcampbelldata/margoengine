/**
 * A hull structural steel's mechanical properties, SI units. Minimum specified values, as a class society's material
 * rules state them: a real plate is usually somewhat stronger, never weaker.
 */
export interface HullSteel {
  readonly name: string;
  /** Young's modulus, Pa. */
  readonly young: number;
  readonly poisson: number;
  /** Minimum upper yield stress, Pa. */
  readonly yield: number;
  /** Minimum tensile strength, Pa. */
  readonly tensile: number;
  /** Minimum elongation at fracture on a proportional coupon (5.65 sqrt(S0) gauge), as a fraction. */
  readonly elongation: number;
  /** Density, kg/m^3. */
  readonly density: number;
  /**
   * Required Charpy V-notch impact energy (J) and test temperature (degrees C), or undefined where the grade has no
   * impact requirement, so its toughness in cold water is not guaranteed.
   */
  readonly impact?: { readonly energy: number; readonly temperature: number };
  readonly source: string;
}

/**
 * Ordinary-strength hull structural steel, grade A (IACS UR W11, the grade every class society's rules carry, ABS grade A
 * among them): yield at least 235 MPa, tensile strength 400 to 520 MPa, elongation at least 22 %, and no Charpy impact
 * requirement, so its notch toughness in cold water is not specified. Young's modulus 206 GPa and Poisson's ratio 0.3 as
 * the IACS Common Structural Rules take them; density 7,850 kg/m^3. A ship built before the grade's present wording (the
 * Edmund Fitzgerald, 1958) is taken at these minimums only as a proxy for her own mill values, which are not known.
 */
export const HULL_STEEL_A: HullSteel = Object.freeze({
  name: 'hull steel grade A (IACS UR W11)',
  young: 206e9,
  poisson: 0.3,
  yield: 235e6,
  tensile: 400e6,
  elongation: 0.22,
  density: 7850,
  source:
    'IACS UR W11 (Normal and higher strength hull structural steels), grade A minimums; E and nu from the IACS Common Structural Rules.',
});
