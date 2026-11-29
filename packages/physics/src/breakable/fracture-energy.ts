// The high-fidelity fracture tier's maths (`criterion: 'energy'`): the single-particle breakage model of
// L. M. Tavares, "Review and Further Validation of a Practical Single-Particle Breakage Model", KONA Powder and
// Particle Journal 39 (2022) 62-83, https://doi.org/10.14356/kona.2022012 (equation numbers below are the paper's),
// and the dynamic fragment size of D. E. Grady, "Local inertial effects in dynamic fragmentation", J. Appl. Phys. 53
// (1982) 322-325, https://doi.org/10.1063/1.329934. Written clean room from the papers.
import { breakableInput } from './errors.js';

/**
 * A material for the energy fracture tier, in the parameters of Tavares' single-particle breakage model (2022). `eInf`,
 * `d0` and `phi` are his Table 1; `a` and `bPrime` are his Table 4.
 */
export interface FractureMaterial {
  /** Median mass-specific fracture energy of a large piece, E∞ of Eqn. 10, in J/kg. */
  readonly eInf: number;
  /** The size d₀ of Eqn. 10, in metres, below which a piece gets tougher as it gets smaller. */
  readonly d0: number;
  /** The exponent φ of Eqn. 10. */
  readonly phi: number;
  /** Standard deviation σ of the log of the fracture energy, Eqn. 7 (default `Math.sqrt(0.7)`, the paper's typical variance). */
  readonly sigma?: number;
  /** Upper truncation of the fracture energies as the ratio E_max/E₅₀ of Eqn. 8 (default `Infinity`: a plain lognormal). */
  readonly eMaxRatio?: number;
  /** Damage accumulation coefficient γ of Eqn. 12: lower weakens faster under repeated hits (default `3.5`; measured 1.5 to 8.1). */
  readonly gamma?: number;
  /** The largest t₁₀ one impact gives, A of Eqn. 20, in percent (default `50`). */
  readonly a?: number;
  /** The fineness rate b′ of Eqn. 20 (default `0.025`). */
  readonly bPrime?: number;
  /**
   * The share e of the impact energy that reaches the piece, Eqn. 9: `1 / (1 + kp / ks)` for a piece of stiffness kp
   * struck by a surface of stiffness ks (default `1`: a stiff striker such as steel or rock on rock).
   */
  readonly stiffnessShare?: number;
}

const stone = (eInf: number, d0mm: number, phi: number, a: number, bPrime: number, sigma?: number): FractureMaterial =>
  sigma === undefined ? { eInf, d0: d0mm / 1000, phi, a, bPrime } : { eInf, d0: d0mm / 1000, phi, a, bPrime, sigma };

/**
 * Measured stones for `fracture`: Tavares (2022) Table 1 (E∞, d₀, φ) joined with Table 4 (A, b′) for the same deposit.
 * Granulite carries the σ of his Fig. 17. Data under CC BY 4.0; see THIRD-PARTY-NOTICES.md.
 */
export const FRACTURE_MATERIALS = {
  apatite: stone(1.5, 19.3, 1.62, 45.4, 0.012),
  basalt: stone(9.59, 3.93, 1.96, 52.0, 0.025),
  copperOre: stone(60.0, 400, 0.45, 67.7, 0.029),
  galena: stone(3.19, 7.31, 1.03, 44.5, 0.018),
  gneiss: stone(48.7, 2.78, 1.82, 59.7, 0.025),
  granulite: stone(123, 0.91, 1.68, 47.5, 0.027, 0.9),
  ironOre: stone(16.8, 20.1, 0.84, 44.2, 0.029),
  marble: stone(45.9, 0.88, 1.76, 76.3, 0.079),
  quartz: stone(43.4, 3.48, 1.61, 38.8, 0.018),
  syenite: stone(26.5, 101, 0.67, 58.0, 0.017),
} as const satisfies Record<string, FractureMaterial>;

/** A name of {@link FRACTURE_MATERIALS}. */
export type FractureMaterialName = keyof typeof FRACTURE_MATERIALS;

/** @internal A material with every default filled in and every value checked. */
export interface ResolvedFracture {
  eInf: number;
  d0: number;
  phi: number;
  sigma: number;
  eMaxRatio: number;
  gamma: number;
  a: number;
  bPrime: number;
  share: number;
}

/** @internal Fills the defaults of a material and refuses values outside the model's range. */
export function resolveFracture(input: FractureMaterial | FractureMaterialName): ResolvedFracture {
  const m = typeof input === 'string' ? (FRACTURE_MATERIALS as Record<string, FractureMaterial>)[input] : input;
  if (!m || typeof m !== 'object')
    throw breakableInput(
      `fracture must be a FractureMaterial or one of ${Object.keys(FRACTURE_MATERIALS).join(', ')} (got ${String(input)})`,
    );
  const r: ResolvedFracture = {
    eInf: m.eInf,
    d0: m.d0,
    phi: m.phi,
    sigma: m.sigma ?? Math.sqrt(0.7),
    eMaxRatio: m.eMaxRatio ?? Infinity,
    gamma: m.gamma ?? 3.5,
    a: m.a ?? 50,
    bPrime: m.bPrime ?? 0.025,
    share: m.stiffnessShare ?? 1,
  };
  const within = (name: string, v: number, lo: number, hi: number): void => {
    if (!(v >= lo && v <= hi)) throw breakableInput(`fracture.${name} must be from ${lo} to ${hi} (got ${v})`);
  };
  within('eInf', r.eInf, 1e-3, 1e7);
  within('d0', r.d0, 1e-6, 10);
  within('phi', r.phi, 0.1, 4);
  within('sigma', r.sigma, 0.05, 2);
  if (!(r.eMaxRatio > 1)) throw breakableInput(`fracture.eMaxRatio must be above 1 (got ${r.eMaxRatio})`);
  within('gamma', r.gamma, 1, 20);
  within('a', r.a, 1, 100);
  within('bPrime', r.bPrime, 1e-4, 1);
  within('stiffnessShare', r.share, 1e-3, 1);
  return r;
}

function checkSize(size: number): void {
  if (!(size > 0 && Number.isFinite(size)))
    throw breakableInput(`size must be a positive length in metres (got ${size})`);
}

/** Error function, Abramowitz and Stegun 7.1.26 (absolute error below 1.5e-7). */
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
}

/** Standard normal quantile by bisection of {@link erf}: slow and plain, called once per piece. */
function normalQuantile(u: number): number {
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (0.5 * (1 + erf(mid / Math.SQRT2)) < u) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** ln Γ(x) for x > 0 (Lanczos, g = 7, 9 terms). */
function logGamma(x: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  let sum = c[0]!;
  for (let i = 1; i < 9; i++) sum += c[i]! / (x - 1 + i);
  const t = x + 6.5;
  return 0.5 * Math.log(2 * Math.PI) + (x - 0.5) * Math.log(t) - t + Math.log(sum);
}

/** Regularised incomplete beta function I_x(a, b) by its continued fraction (modified Lentz). */
function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // The fraction converges fast below the mean; above it, use the mirror identity.
  if (x > (a + 1) / (a + b + 2)) return 1 - incompleteBeta(1 - x, b, a);
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a;
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  d = 1 / (Math.abs(d) < tiny ? tiny : d);
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let num = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + num * d;
    c = 1 + num / c;
    d = 1 / (Math.abs(d) < tiny ? tiny : d);
    c = Math.abs(c) < tiny ? tiny : c;
    h *= d * c;
    num = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + num * d;
    c = 1 + num / c;
    d = 1 / (Math.abs(d) < tiny ? tiny : d);
    c = Math.abs(c) < tiny ? tiny : c;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < 1e-14) break;
  }
  return front * h;
}

/** @internal Eqn. 10: the median fracture energy, J/kg, of a piece of the given size. */
export function medianEnergy(m: ResolvedFracture, size: number): number {
  return m.eInf * (1 + (m.d0 / size) ** m.phi);
}

/** @internal Eqns. 7 and 8 inverted: the fracture energy, J/kg, at quantile `u` of the pieces of a size. */
export function energyAtQuantile(m: ResolvedFracture, size: number, u: number): number {
  const e50 = medianEnergy(m, size);
  const star = e50 * Math.exp(m.sigma * normalQuantile(Math.min(1 - 1e-9, Math.max(1e-9, u))));
  const eMax = m.eMaxRatio * e50;
  return Number.isFinite(eMax) ? (eMax * star) / (eMax + star) : star;
}

/** @internal Eqn. 12 solved from D = 0: the damage one hit of `ratio` = e·E_k / E (below 1) leaves; 1 at or above 1. */
export function hitDamage(gamma: number, ratio: number): number {
  if (!(ratio > 0)) return 0;
  if (ratio >= 1) return 1;
  let d = 0;
  for (let i = 0; i < 200; i++) {
    const next = Math.min(1, ((2 * gamma * ratio) / (2 * gamma - 5 * d + 5)) ** ((2 * gamma) / 5));
    if (Math.abs(next - d) < 1e-12) return next;
    d = next;
  }
  return d;
}

/** @internal Eqn. 20: t₁₀ in percent for a stressing energy `ratio` = e·E_k / E₅₀. */
export function finenessAt(m: ResolvedFracture, ratio: number): number {
  return m.a * (1 - Math.exp(-m.bPrime * Math.max(0, ratio)));
}

/**
 * The median mass-specific fracture energy E₅₀, in J/kg, of a piece of `material` of the given `size` (metres, the
 * diameter of the sphere of the piece's volume): Tavares (2022) Eqn. 10. Half of such pieces break when an impact
 * delivers this much energy per kilogram.
 */
export function medianFractureEnergy(material: FractureMaterial | FractureMaterialName, size: number): number {
  checkSize(size);
  return medianEnergy(resolveFracture(material), size);
}

/**
 * The share, 0 to 1, of pieces of `material` and `size` (metres) that break in one impact of `specificEnergy` J/kg:
 * the upper-truncated lognormal of Tavares (2022) Eqns. 7 and 8, with the material's `stiffnessShare` applied.
 */
export function breakageProbability(
  material: FractureMaterial | FractureMaterialName,
  size: number,
  specificEnergy: number,
): number {
  checkSize(size);
  if (!(specificEnergy >= 0)) throw breakableInput(`specificEnergy must be 0 or more, in J/kg (got ${specificEnergy})`);
  const m = resolveFracture(material);
  const e50 = medianEnergy(m, size);
  const e = m.share * specificEnergy;
  const eMax = m.eMaxRatio * e50;
  if (e <= 0) return 0;
  if (e >= eMax) return 1;
  const star = Number.isFinite(eMax) ? (eMax * e) / (eMax - e) : e;
  return 0.5 * (1 + erf(Math.log(star / e50) / (m.sigma * Math.SQRT2)));
}

/**
 * The damage, 0 to 1, that one impact of `specificEnergy` J/kg leaves in a piece whose fracture energy is
 * `fractureEnergy` J/kg: Tavares (2022) Eqn. 12. The piece's fracture energy falls to `fractureEnergy * (1 - damage)`
 * (Eqn. 11); a result of 1 means the piece breaks.
 */
export function impactDamage(
  material: FractureMaterial | FractureMaterialName,
  specificEnergy: number,
  fractureEnergy: number,
): number {
  if (!(specificEnergy >= 0)) throw breakableInput(`specificEnergy must be 0 or more, in J/kg (got ${specificEnergy})`);
  if (!(fractureEnergy > 0)) throw breakableInput(`fractureEnergy must be above 0, in J/kg (got ${fractureEnergy})`);
  const m = resolveFracture(material);
  return hitDamage(m.gamma, (m.share * specificEnergy) / fractureEnergy);
}

/**
 * How fine a broken piece comes out: t₁₀, the percent of its mass in fragments finer than one tenth of its size, for
 * one impact of `specificEnergy` J/kg on a piece of `size` metres: Tavares (2022) Eqn. 20.
 */
export function fragmentFineness(
  material: FractureMaterial | FractureMaterialName,
  size: number,
  specificEnergy: number,
): number {
  checkSize(size);
  if (!(specificEnergy >= 0)) throw breakableInput(`specificEnergy must be 0 or more, in J/kg (got ${specificEnergy})`);
  const m = resolveFracture(material);
  return finenessAt(m, (m.share * specificEnergy) / medianEnergy(m, size));
}

// Tavares (2022) Table 2: the incomplete beta parameters (α_n, β_n) of Eqn. 16 for t_n, fitted to 40 materials.
const T_N: readonly (readonly [number, number, number])[] = [
  [75, 0.934, 0.255],
  [50, 0.956, 0.339],
  [25, 0.981, 0.524],
  [4, 1.105, 2.619],
  [2, 0.959, 5.78],
  [1.5, 0.706, 7.913],
  [1.2, 0.448, 10.508],
];

/** @internal The passing curve of a break of fineness `t10` percent: rising sizes (0 to 1) and percents passing. */
export function passingKnots(t10: number): { sizes: number[]; pass: number[] } {
  const sizes = [0];
  const pass = [0];
  for (let i = 0; i <= T_N.length; i++) {
    // Rising size: 1/75, 1/50, 1/25, then t10 itself at 1/10, then 1/4 to 1/1.2.
    const row = T_N[i < 3 ? i : i - 1]!;
    sizes.push(i === 3 ? 0.1 : 1 / row[0]);
    pass.push(Math.max(pass[i]!, i === 3 ? t10 : 100 * incompleteBeta(t10 / 100, row[1], row[2])));
  }
  sizes.push(1);
  pass.push(100);
  return { sizes, pass };
}

/** @internal The relative size below which `percent` of the mass lies, on a curve of {@link passingKnots}. */
export function sizeAtPassing(knots: { sizes: number[]; pass: number[] }, percent: number): number {
  const { sizes, pass } = knots;
  for (let i = 1; i < sizes.length; i++) {
    if (percent <= pass[i]!) {
      const span = pass[i]! - pass[i - 1]!;
      return span > 0 ? sizes[i - 1]! + ((sizes[i]! - sizes[i - 1]!) * (percent - pass[i - 1]!)) / span : sizes[i]!;
    }
  }
  return 1;
}

/**
 * The percent of a broken piece's mass in fragments finer than `relativeSize` (0 to 1) of the piece's own size, for a
 * break of fineness `t10` percent: the incomplete beta family of Tavares (2022) Eqn. 16 at its measured sizes (1/75 to
 * 1/1.2, and t₁₀ itself at 1/10), joined by straight lines in size and never falling as the size grows.
 */
export function fragmentPassing(t10: number, relativeSize: number): number {
  if (!(t10 >= 0 && t10 <= 100)) throw breakableInput(`t10 must be a percent from 0 to 100 (got ${t10})`);
  if (!(relativeSize >= 0)) throw breakableInput(`relativeSize must be 0 or more (got ${relativeSize})`);
  if (relativeSize >= 1) return 100;
  const { sizes, pass } = passingKnots(t10);
  let i = 1;
  while (relativeSize > sizes[i]!) i++;
  return pass[i - 1]! + ((pass[i]! - pass[i - 1]!) * (relativeSize - sizes[i - 1]!)) / (sizes[i]! - sizes[i - 1]!);
}

/**
 * Grady's (1982) dynamic fragment size, in metres: `(24 G / (ρ ε̇²))^(1/3)` for a fracture energy `energyPerArea` G in
 * J/m² of crack, a `density` in kg/m³ and a `strainRate` in 1/s. It is the high-rate limit: at low rates pieces come
 * out smaller than this (Zhou, Molinari and Ramesh 2006), so the breaker only uses it to refine a split.
 */
export function gradyFragmentSize(energyPerArea: number, density: number, strainRate: number): number {
  if (!(energyPerArea > 0 && density > 0 && strainRate > 0))
    throw breakableInput(
      `energyPerArea, density and strainRate must be above 0 (got ${energyPerArea}, ${density}, ${strainRate})`,
    );
  return ((24 * energyPerArea) / (density * strainRate * strainRate)) ** (1 / 3);
}
