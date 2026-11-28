// Fragment drag (FIRE-05): the air drag of irregular, tumbling fragments and rock, by their shape and their Mach number.
// A fragment's drag is k = rho Cd A / (2 m) on its volume-equivalent sphere (A = pi d_eq^2 / 4), so it loses speed as
// dv/dt = -k v^2. Its coefficient is the Newton-regime value for its shape, 0.46 kN, times the rise with Mach number that
// ballistic-range tests of spheres and cubes show (the drag about doubles through the transonic range and then levels).
//
// Sources (docs/clean-room.md):
// - A. Bagheri and C. Bonadonna, "On the drag of freely falling non-spherical particles", Powder Technology 301, 2016
//   (arXiv 1810.08787), Eqs. 27 and 29-31: the Newton drag correction kN of freely falling (so freely tumbling) particles
//   from their Newton shape descriptor FN = f^2 e (d_eq^3 / (L I S)), where f = S / I is the flatness and e = I / L the
//   elongation, and the particle-to-fluid density ratio; mean error 14.3% over gases and liquids, 10.9% in air (Table 5),
//   against 91% for Haider and Levenspiel (Powder Technology 58, 1989), whose correlation they show overestimates the drag
//   of dense particles in air. The sphere's Newton-regime coefficient is 0.46. Here d_eq^3 = L I S (an ellipsoid's).
// - R. T. Carter, P. S. Jandir and M. E. Kress, "Constraining the drag coefficients of meteors in dark flight", NASA
//   NTRS 20110016614 (2011), Eqs. 1 and 2: the drag of spheres and cubes against Mach number, fitted to ballistic-range
//   tests (Charters and Thomas 1945, Hansche and Rinehart 1952, Hodges 1957). Sphere: 0.45 M^2 + 0.424 to M 0.722, then
//   2.1 e^(-1.2 (M + 0.35)) - 8.9 e^(-2.2 (M + 0.35)) + 0.92. Cube: 0.60 M^2 + 1.04 to M 1.150, then
//   2.1 e^(-1.16 (M + 0.35)) - 6.5 e^(-2.23 (M + 0.35)) + 1.67. The cube's coefficient is on its face area.
// - A. Fujiwara, G. Kamimoto and A. Tsukamoto, "Expected shape distribution of asteroids obtained from laboratory impact
//   experiments", Nature 272, 1978, 602-603 (with Capaccioni et al., Nature 308, 1984, 832-834): fragments of brittle
//   solids broken by impact have mean axes L : I : S = 2 : sqrt 2 : 1, the default shape here.
//
// The Mach rise is a fragment's own coefficient times the sphere's rise Cd(M) / Cd(0) for a sphere-like fragment and the
// cube's for a fragment as bluff as a cube or more, weighted between them by its kN: a bluff body's drag is mostly base
// and front pressure already, so it rises less. The rises are tabulated at every 1/32 of a Mach number up to Mach 8 (the
// curves are flat by then) and read by linear interpolation, the same in the TypeScript flight and the kernel.
import { exp, ln, pow } from '@margoengine/math/pinned';
import { invalidExplosive } from './errors.js';

/** A fragment's shape by its axes L >= I >= S: elongation I / L and flatness S / I, each above 0 and up to 1. */
export interface FragmentShape {
  /** I / L (default sqrt 1/2, Fujiwara's impact fragments). */
  readonly elongation?: number;
  /** S / I (default sqrt 1/2). */
  readonly flatness?: number;
}

/** The mean shape of impact fragments of brittle solids, 2 : sqrt 2 : 1 (Fujiwara et al. 1978). */
export const IMPACT_FRAGMENT_SHAPE = { elongation: Math.SQRT1_2, flatness: Math.SQRT1_2 } as const;

/** A sphere's drag coefficient in the Newton regime (Bagheri and Bonadonna 2016). */
export const NEWTON_SPHERE_DRAG = 0.46;

/** The speed of sound in the air the fragments fly through, m/s (the standard atmosphere at sea level, 15 C). */
export const SOUND_SPEED = 340.294;

/** Mach steps per unit Mach number in the drag-rise table, and the table's entries (Mach 0 to 8). */
export const MACH_STEPS = 32;
export const MACH_ENTRIES = 8 * MACH_STEPS + 1;

const LN10 = ln(10);
const log10 = (x: number): number => ln(x) / LN10;

/**
 * Bagheri and Bonadonna's Newton drag correction kN for a freely falling particle of this shape at this particle-to-air
 * density ratio (above 1): Cd = 0.46 kN on the volume-equivalent sphere's area.
 */
export function newtonDragCorrection(shape: FragmentShape, densityRatio: number): number {
  const e = shape.elongation ?? IMPACT_FRAGMENT_SHAPE.elongation;
  const f = shape.flatness ?? IMPACT_FRAGMENT_SHAPE.flatness;
  if (!(Number.isFinite(e) && e > 0 && e <= 1))
    throw invalidExplosive(
      `Fragment elongation is I / L, above 0 and up to 1; got ${e}. Pass the axis ratio, such as 0.7.`,
    );
  if (!(Number.isFinite(f) && f > 0 && f <= 1))
    throw invalidExplosive(
      `Fragment flatness is S / I, above 0 and up to 1; got ${f}. Pass the axis ratio, such as 0.7.`,
    );
  if (!(Number.isFinite(densityRatio) && densityRatio > 1))
    throw invalidExplosive(
      `The fragment-to-air density ratio must be above 1; got ${densityRatio}. Give the fragment's density in kg/m^3.`,
    );
  const fn = f * f * e;
  if (fn >= 1) return 1;
  const lr = log10(densityRatio);
  const alpha = 0.45 + 10 / (exp(2.5 * lr) + 30);
  const beta = 1 - 37 / (exp(3 * lr) + 100);
  return pow(10, alpha * pow(-log10(fn), beta));
}

/** A sphere's drag coefficient at Mach number m (Carter et al. 2011, Eq. 2). */
export function sphereDrag(m: number): number {
  if (m <= 0.722) return 0.45 * m * m + 0.424;
  return 2.1 * exp(-1.2 * (m + 0.35)) - 8.9 * exp(-2.2 * (m + 0.35)) + 0.92;
}

/** A cube's drag coefficient on its face area at Mach number m (Carter et al. 2011, Eq. 1). */
export function cubeDrag(m: number): number {
  if (m <= 1.15) return 0.6 * m * m + 1.04;
  return 2.1 * exp(-1.16 * (m + 0.35)) - 6.5 * exp(-2.23 * (m + 0.35)) + 1.67;
}

/** A cube's kN: its low-speed coefficient moved onto its volume-equivalent sphere's area, over the sphere's. */
export const CUBE_NEWTON_CORRECTION = cubeDrag(0) / ((Math.PI / 4) * pow(6 / Math.PI, 2 / 3)) / sphereDrag(0);

/**
 * How far a fragment's Mach rise goes from the sphere's (0) to the cube's (1), by its kN: 0 for kN 1, 1 for a cube's kN
 * or more, linear between.
 */
export function bluffness(kN: number): number {
  return Math.min(1, Math.max(0, (kN - 1) / (CUBE_NEWTON_CORRECTION - 1)));
}

let table: Float64Array | null = null;

/** The drag-rise table: for each 1/32 Mach from 0 to 8, the sphere's Cd(M) / Cd(0) and then the cube's. */
export function machDragTable(): Float64Array {
  if (table) return table;
  const t = new Float64Array(2 * MACH_ENTRIES);
  const s0 = sphereDrag(0),
    c0 = cubeDrag(0);
  for (let j = 0; j < MACH_ENTRIES; j++) {
    const m = j / MACH_STEPS;
    t[2 * j] = sphereDrag(m) / s0;
    t[2 * j + 1] = cubeDrag(m) / c0;
  }
  table = t;
  return t;
}

/**
 * The drag rise at speed s as the flight reads it: 1 + a (sphere's rise - 1) + b (cube's rise - sphere's), with the rises
 * interpolated in the table at s times `scale` (table steps per m/s), held at Mach 8 beyond it.
 */
export function machDragRise(t: Float64Array, s: number, scale: number, a: number, b: number): number {
  const q = Math.min(s * scale, MACH_ENTRIES - 1);
  const j = Math.min(MACH_ENTRIES - 2, Math.floor(q));
  const w = q - j;
  const rs = t[2 * j]! + w * (t[2 * j + 2]! - t[2 * j]!);
  const rc = t[2 * j + 1]! + w * (t[2 * j + 3]! - t[2 * j + 1]!);
  return 1 + a * (rs - 1) + b * (rc - rs);
}

/** Words of a fragment's drag row: k0 (1/m, its drag at low speed), the sphere-rise weight a and the cube-rise weight b. */
export const DRAG_WORDS = 3;

/**
 * A tumbling fragment's drag row: its mass m (kg), volume-equivalent diameter d (m), and Newton-regime coefficient cd on
 * that diameter's area; it rises with Mach number by its bluffness.
 */
export function fragmentDrag(airDensity: number, cd: number, d: number, m: number): [number, number, number] {
  return [(airDensity * cd * Math.PI * d * d) / (8 * m), 1, bluffness(cd / NEWTON_SPHERE_DRAG)];
}
