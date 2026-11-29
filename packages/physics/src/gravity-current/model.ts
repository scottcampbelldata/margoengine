// What a dusty gravity current does in each cell besides moving (EARTH-03), after M. de' Michieli Vitturi, T. Esposti
// Ongaro and S. Engwell, "IMEX_SfloW2D v2: a depth-averaged numerical flow model for volcanic gas-particle flows over
// complex topographies and water", Geosci. Model Dev. 16, 6309-6336, 2023 (eqs. 1, 15 to 23, read):
// - The mixture: grain classes of volume fraction a_k and density rho_k in a gas at ambient pressure whose density is the
//   ambient air's times T_a / T (eq. 15, ideal gas); rho_m = sum a_k rho_k + (1 - sum a_k) rho_gas (eq. 1); its reduced
//   gravity g' = g (rho_m - rho_a) / rho_m.
// - Settling: each class leaves the current at a_k v_k (1 - sum a / a_max)^4.65 per unit area (eq. 19, Bürger and Wendland's
//   hindered settling, n 4.65 for rigid spheres, a_max 0.62), v_k the terminal speed for C_D(Re) by Gidaspow's law, 24/Re
//   (1 + 0.15 Re^0.687) up to Re 1000 and 0.44 past it (eq. 20); what leaves lands on the bed.
// - Entrainment: ambient air joins at E |u| per unit area, E = 0.075 / sqrt(1 + 718 Ri^2.4) (eq. 17, G. Parker, Y. Fukushima
//   and H. M. Pantin 1986 as M. I. Bursik and A. W. Woods 1996 give it), Ri = g' h / |u|^2; it brings no momentum and the
//   air's heat, the cell's temperature mixed by heat capacity (eq. 6). At the head, where the depth falls along the flow
//   to the ambient ahead, the front condition holds the flow to u = Fr (g' h)^(1/2), so its Richardson number is at least
//   1 / Fr^2, as C. G. Johnson and A. J. Hogg 2013 ("Entraining gravity currents", J. Fluid Mech. 731, 477-508, eqs. 2.4
//   and 2.10, read) evaluate the front's entrainment; the numerical tip, thinner than a real head, would otherwise see Ri
//   near 0 and take still fluid at the full 0.075 that stalls it.
// - Friction: the bed's drag f rho_m |u| u (eq. 23, f 0.001 to 0.02), taken implicitly.
// - Lift-off: a cell whose mixture turns lighter than the air (g' < 0, by entrainment, settling or heat) rises out of the
//   current as the paper's model removes it, into the lofted ledger a plume or cloud takes up.
import { pow } from '@margoengine/math/pinned';

/** A grain class: its diameter, m, density, kg/m^3, and specific heat, J/(kg K) (default 1100, rock). */
export interface GrainClass {
  readonly diameter: number;
  readonly density: number;
  readonly heat?: number;
}

/**
 * The air around the current at the ground: density, kg/m^3 (default 1.2), temperature, K (default 293), kinematic
 * viscosity, m^2/s (default 1.5e-5), specific heat, J/(kg K) (default 1005), and its lapse rate, the fall of temperature
 * with height, K/m (default the dry adiabatic g / c_p: neutral air; less is stable, more unstable).
 */
export interface CurrentAmbient {
  readonly density?: number;
  readonly temperature?: number;
  readonly viscosity?: number;
  readonly heat?: number;
  readonly lapse?: number;
}

/**
 * The air's stratification: how fast its potential temperature rises with height, K/m (the dry adiabatic lapse rate g /
 * c_p less the air's own), and its buoyancy frequency squared, N^2 = g / T dtheta/dz, 1/s^2. Neutral air (no `lapse`)
 * has neither.
 */
export function stratification(ambient: Ambient, gravity: number): { rise: number; n2: number } {
  const rise = ambient.lapse === undefined ? 0 : gravity / ambient.heat - ambient.lapse;
  return { rise, n2: (gravity / ambient.temperature) * rise };
}

/** The ambient's values with their defaults. */
/** The ambient with its defaults; `lapse` stays unset for neutral air. */
export type Ambient = Required<Omit<CurrentAmbient, 'lapse'>> & { lapse?: number };

export function ambientOf(a: CurrentAmbient = {}): Ambient {
  return { density: 1.2, temperature: 293, viscosity: 1.5e-5, heat: 1005, ...a };
}

/** The hindered-settling exponent and the packed volume fraction (Bürger and Wendland, as IMEX_SfloW2D v2 takes them). */
export const HINDERED = Object.freeze({ exponent: 4.65, packed: 0.62 });

/**
 * A grain's terminal speed in still air, m/s: v^2 C_D(Re) = (4/3) d g (rho_s - rho_a) / rho_a with Gidaspow's drag law
 * (IMEX_SfloW2D v2, eq. 20), solved by bisection on v.
 */
export function settlingSpeed(grain: GrainClass, ambient: CurrentAmbient = {}, gravity = 9.80665): number {
  const { density: rhoA, viscosity: nu } = ambientOf(ambient),
    d = grain.diameter,
    buoyant = (4 / 3) * d * gravity * ((grain.density - rhoA) / rhoA);
  if (!(d > 0) || !(buoyant > 0)) return 0;
  const residual = (v: number) => {
    const re = (v * d) / nu,
      cd = re > 1000 ? 0.44 : (24 / Math.max(re, 1e-12)) * (1 + 0.15 * pow(re, 0.687));
    return v * v * cd - buoyant;
  };
  let lo = 0,
    hi = Math.sqrt(buoyant / 0.44) * 2 + 1;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (residual(mid) > 0) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}

/** Parker et al.'s entrainment coefficient at Richardson number `ri` (IMEX_SfloW2D v2, eq. 17). */
export function entrainmentCoefficient(ri: number): number {
  return 0.075 / Math.sqrt(1 + 718 * pow(Math.max(ri, 0), 2.4));
}

/** The mixture of volume fractions `fractions` of `grains` in gas at `temperature` K: its density, kg/m^3, and g', m/s^2. */
export function mixture(
  fractions: ArrayLike<number>,
  grains: readonly GrainClass[],
  temperature: number,
  ambient: Ambient,
  gravity: number,
): { density: number; reduced: number } {
  let solids = 0,
    mass = 0;
  for (let k = 0; k < grains.length; k++) {
    solids += fractions[k]!;
    mass += fractions[k]! * grains[k]!.density;
  }
  const gas = (ambient.density * ambient.temperature) / Math.max(temperature, 1),
    density = mass + (1 - solids) * gas;
  return { density, reduced: (gravity * (density - ambient.density)) / density };
}

/** What a source step did: each class's volume settled per cell, m^3/m^2, and what lifted off (volume, each class's, heat). */
export interface SourceResult {
  readonly settled: readonly Float64Array[];
  /** Lifted off this step: gas-and-grain volume, m^3 per m^2 of each cell summed over the grid times cell area (m^3), each class's volume (m^3) and the heat over the ambient's (J). */
  readonly lofted: { volume: number; grains: Float64Array; heat: number };
  /** Each cell's grains lifted off this step, kg per m^2 of the cell. */
  readonly loftedMass: Float64Array;
  /** The air entrained this step, m^3. */
  entrained: number;
}

/**
 * One split step of the sources on a current's cells: `h` depths, `hu`, `hv` discharges, `hs` the carried scalars (each
 * class's h a_k, then h T), over `dt` s with friction `friction`, cells of `area` m^2. Writes `gp` (each cell's g' after
 * the step) and returns what settled, lifted off and was entrained.
 */
export function sourceStep(
  state: { h: Float64Array; hu: Float64Array; hv: Float64Array; hs: readonly Float64Array[] },
  grains: readonly GrainClass[],
  speeds: ArrayLike<number>,
  ambient: Ambient,
  gravity: number,
  friction: number,
  dt: number,
  area: number,
  gp: Float64Array,
  out: SourceResult,
  floors: Float64Array | null = null,
): void {
  const { h, hu, hv, hs } = state,
    K = grains.length,
    hT = hs[K]!,
    fractions = new Float64Array(K),
    Ta = ambient.temperature,
    airHeat = ambient.density * ambient.heat,
    { rise } = stratification(ambient, gravity);
  out.entrained = 0;
  out.lofted.volume = 0;
  out.lofted.heat = 0;
  out.lofted.grains.fill(0);
  for (const s of out.settled) s.fill(0);
  out.loftedMass.fill(0);
  for (let i = 0; i < h.length; i++) {
    let d = h[i]!;
    if (d <= 1e-6) {
      gp[i] = 0;
      continue;
    }
    // Settling, hindered by the grains' crowding (eq. 19).
    let solids = 0;
    for (let k = 0; k < K; k++) solids += hs[k]![i]! / d;
    const hinder = pow(Math.max(0, 1 - solids / HINDERED.packed), HINDERED.exponent);
    // The volume that settles out carries its own temperature with it: h T falls with h, T stays.
    const before = d;
    for (let k = 0; k < K; k++) {
      const leave = Math.min(hs[k]![i]!, (hs[k]![i]! / d) * speeds[k]! * hinder * dt);
      hs[k]![i]! -= leave;
      out.settled[k]![i]! += leave;
      d -= leave;
    }
    if (d < before) hT[i] = (hT[i]! / before) * Math.max(d, 1e-9);
    d = Math.max(d, 1e-9);
    const u = hu[i]! / d,
      v = hv[i]! / d,
      speed = Math.sqrt(u * u + v * v),
      T = hT[i]! / d;
    for (let k = 0; k < K; k++) fractions[k] = hs[k]![i]! / d;
    let mix = mixture(fractions, grains, T, ambient, gravity);
    // Entrainment of still ambient air (eq. 17): no momentum, its heat mixed in by heat capacity.
    const ri = Math.max(
        speed > 1e-9 ? (mix.reduced * d) / (speed * speed) : Number.POSITIVE_INFINITY,
        floors ? floors[i]! : 0,
      ),
      added = entrainmentCoefficient(ri) * speed * dt;
    if (added > 0) {
      let solidsHeat = 0,
        solidsNow = 0;
      for (let k = 0; k < K; k++) {
        solidsHeat += fractions[k]! * grains[k]!.density * (grains[k]!.heat ?? 1100);
        solidsNow += fractions[k]!;
      }
      // The gas at ambient pressure holds rho_a T_a c_p per volume whatever its temperature (ideal gas), so its heat over
      // the ambient's goes with its volume share; the grains' with their own capacity.
      const gasHeat = (1 - solidsNow) * airHeat * (Ta / Math.max(T, 1)),
        capacity = d * (solidsHeat + gasHeat),
        joined = added * airHeat,
        // The air joins from the current's top, at the potential temperature it has there (warmer in stable air).
        joinT = Ta + rise * d,
        mixedT = (capacity * T + joined * joinT) / (capacity + joined);
      d += added;
      hT[i] = mixedT * d;
      out.entrained += added * area;
      for (let k = 0; k < K; k++) fractions[k] = hs[k]![i]! / d;
      mix = mixture(fractions, grains, mixedT, ambient, gravity);
    }
    h[i] = d;
    // The bed's drag, implicit (eq. 23).
    const drag = 1 + (friction * speed * dt) / d;
    hu[i] = hu[i]! / drag;
    hv[i] = hv[i]! / drag;
    // Lift-off: lighter than the air, it leaves the current (the model's buoyancy reversal); a neutral cell, its grains
    // settled out of gas as heavy as the air, just stops.
    if (mix.reduced < -1e-9 * gravity) {
      out.lofted.volume += d * area;
      for (let k = 0; k < K; k++) {
        out.lofted.grains[k]! += hs[k]![i]! * area;
        out.loftedMass[i]! += hs[k]![i]! * grains[k]!.density;
        hs[k]![i] = 0;
      }
      out.lofted.heat += d * area * airHeat * (hT[i]! / d / Ta - 1);
      h[i] = 0;
      hu[i] = 0;
      hv[i] = 0;
      hT[i] = 0;
      gp[i] = 0;
      continue;
    }
    gp[i] = mix.reduced;
  }
}

/**
 * The front's Froude number at a current depth `h` m under an ambient `ambientDepth` m deep: 1.19 while h / H < 0.075 and
 * 0.5 (h / H)^(-1/3) past it (H. E. Huppert and J. E. Simpson 1980, as A. J. Hogg, H. E. Huppert and M. A. Hallworth,
 * "Reversing buoyancy of particle-driven gravity currents", Phys. Fluids 11, 2891, 1999, eq. 5, give it).
 */
export function frontFroude(h: number, ambientDepth: number): number {
  const a = Math.min(1, h / ambientDepth);
  return a < 0.075 ? 1.19 : 0.5 * pow(a, -1 / 3);
}

/**
 * The ambient's resistance to the current pushing into it (Benjamin's front condition, the force u^2 h_N / (2 Fr^2) per
 * unit width on a head h_N deep running at u = Fr sqrt(g' h_N)), laid on the current where its depth falls ahead along its
 * flow: each such cell takes u^2 / (2 Fr(h / H)^2) times its fall in depth over the cell, per unit area, so the force over
 * a head is Benjamin's and a current that is not thinning ahead feels none. Taken implicitly on each axis's velocity; it
 * never reverses a flow. (This spreading of the front condition over the cells of a captured front is this package's own.)
 */
/**
 * Each head cell's least Richardson number, 1 / Fr(h / H)^2, the front condition's (Johnson and Hogg 2013, eq. 2.10): a
 * cell is in a head where its depth falls along its flow toward the cell ahead (an open edge counts as ambient); 0 in the
 * body.
 */
export function frontRichardson(
  state: { h: Float64Array; hu: Float64Array; hv: Float64Array },
  grid: { columns: number; rows: number; dx: number; dz: number },
  ambientDepth: number,
  out: Float64Array,
): Float64Array {
  const { h, hu, hv } = state,
    { columns, rows } = grid;
  out.fill(0);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      const i = c + columns * r,
        d = h[i]!;
      if (d <= 1e-6) continue;
      for (const [m, step, n, at] of [
        [hu, 1, columns, c],
        [hv, columns, rows, r],
      ] as const) {
        const u = m[i]! / d;
        if (u === 0) continue;
        const ahead = u > 0 ? at + 1 : at - 1,
          next = ahead >= 0 && ahead < n ? h[i + (u > 0 ? step : -step)]! : 0;
        if (d > next) {
          const fr = frontFroude(d, ambientDepth);
          out[i] = 1 / (fr * fr);
        }
      }
    }
  return out;
}

export function frontResistance(
  state: { h: Float64Array; hu: Float64Array; hv: Float64Array },
  grid: { columns: number; rows: number; dx: number; dz: number },
  ambientDepth: number,
  dt: number,
): void {
  const { h, hu, hv } = state,
    { columns, rows, dx, dz } = grid;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      const i = c + columns * r,
        d = h[i]!;
      if (d <= 1e-6) continue;
      const fr = frontFroude(d, ambientDepth),
        k = 1 / (2 * fr * fr);
      for (const [m, step, len, n, at] of [
        [hu, 1, dx, columns, c],
        [hv, columns, dz, rows, r],
      ] as const) {
        const u = m[i]! / d;
        if (u === 0) continue;
        const ahead = u > 0 ? at + 1 : at - 1,
          next = ahead >= 0 && ahead < n ? h[i + (u > 0 ? step : -step)]! : 0,
          fall = d - next;
        if (fall <= 0) continue;
        // Implicit in u: u' = u / (1 + k |u| fall dt / (len d)).
        m[i] = (d * u) / (1 + (k * Math.abs(u) * fall * dt) / (len * d));
      }
    }
}
