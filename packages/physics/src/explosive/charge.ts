// The energy a high-explosive charge releases and where it goes (FIRE-05, docs/physics-solvers.md): the heat of detonation
// and its TNT equivalent, the speed it gives metal around it by Gurney's method, and, for a buried charge, the share that
// escapes into the air as a function of scaled depth.
//
// Sources (docs/clean-room.md):
// - J. E. Kennedy, "Gurney Energy of Explosives: Estimation of the Velocity and Impulse Imparted to Driven Metal", Sandia
//   SC-RR-70-790, 1970: the Gurney equations of its Fig. 3 (eqs 4, 6 to 9), their range 0.2 < M/C < 10 (Table 1), the
//   measured Gurney velocities and heats of detonation of Table 2, and E ~ 0.7 dHd (eq 16).
// - R. W. Gurney, "The Initial Velocities of Fragments from Bombs, Shell and Grenades", BRL report 405, 1943 (through Kennedy).
// - S. R. Ford, A. J. Rodgers, H. Xu et al., "Partitioning of seismoacoustic energy and estimation of yield and
//   height-of-burst/depth-of-burial for near-surface explosions", Bull. Seismol. Soc. Am. 104(2), 2014, in the form
//   Sonder et al. (2022) restate as their eq 9: the airborne impulse of a buried charge falls as
//   exp(-d/d3) / (1 + exp(-10 d/d3))^(1/10) with scaled depth d (m J^-1/3), d3 = 1.2e-3 m J^-1/3.
// - I. Sonder, A. H. Graettinger, T. Neeley et al., "Experimental multiblast craters and ejecta", J. Geophys. Res. Solid
//   Earth, 2022 (doi 10.1029/2022JB023952): scaled depth d / E^(1/3), and the 23 measured airborne energy fractions of
//   their Table 3 that validate the depth law here (they were not used to set it; their airborne energies are free-air
//   equivalents by Kinney and Graham's laws, so they are compared with twice the hemispherical air share, its image in the
//   ground); the crater law of their eq 11 (from Sonder, Graettinger and Valentine 2015).
// - H. C. Rodean, "Explosion-produced ground motion: technical summary with respect to seismic hazards", Symposium on
//   Engineering with Nuclear Explosives, CONF-700101, 1970, pp. 1024 to 1050 (Fig. 9 and its text): the seismic share of an
//   explosion's energy runs from about 1 % in competent rock such as granite or salt to hundredths of 1 % in dry alluvium,
//   the rest dissipated by heating and breaking rock; for contained shots in tuff, granite and salt 90 to 95 % stays as
//   heat near the explosion (p. 1031). Those are radiated shares of contained explosions.
// - Sonder et al. 2022 (above), section 3.3.3, eqs 17 to 23 and Figure 12: the ground motion at 30 m, r^2 times the
//   integral of the squared radial velocity, falls linearly as the blast's airborne energy (a free-air equivalent) rises,
//   and extrapolates to zero where the airborne energy reaches dE, 17 % of Eb for pads 1, 2 and 4 and 10 % for pad 3. They
//   read F = 3.5e9 and 1.6e9 J s m^-4 as the factor from that integral to energy by assuming air plus seismic energy is
//   constant (eq 21), which makes their 10 to 17 % "seismic" share the mechanical energy a change of depth moves between
//   the air and the ground, not the energy radiated as elastic waves: a physical factor 2 pi rho c for dry fill (rho about
//   1800 kg/m^3, c 0.2 to 1.0 km/s; Kearey, Brooks and Hill, as compiled in M. Unsworth's University of Alberta GEOPH 224
//   notes) is about a thousand times smaller. Here the mechanical share is their dE / Eb (`mechanicalShare`), and the
//   radiated share is Rodean's for a contained charge times exp(-A / (M E)), A the free-air equivalent airborne energy and M
//   the mechanical share: Sonder's linear fall at small A (to first order), and never below zero for a shallow charge.
// - T. Waltham, "The explosion crater at Fauld", Mercian Geologist 15(2), 2001, pp. 123 to 125: the bomb store about 35 m
//   below the surface, the crater just over 250 m across and about 30 m deep, well over a million tonnes of rock and soil
//   thrown out; with G. Fielder and J. E. Guest (Comm. Lunar Planet. Lab. 6, 1967) for the 5.34 million lb TNT equivalent and
//   the 250 m crater.
// - The crater work is the least mechanical work that empties a crater of the given size (lift and a throw past the rim at
//   the best angle, elementary ballistics), a lower bound that needs no ejecta law.
import { invalidExplosive } from './errors.js';
import { cos, exp, ln, pow } from '@margoengine/math/pinned';

/** Joules in a kilogram of TNT by the convention every TNT equivalent uses (1 kcal/g). */
export const TNT_JOULES_PER_KG = 4.184e6;

/** Joules a kilocalorie a gram is, per kilogram. */
const KCAL_PER_G = 4.184e6;

/** An explosive: its heat of detonation and, where it was measured, its Gurney velocity. */
export interface Explosive {
  readonly name: string;
  /** Heat of detonation, J/kg. */
  readonly heatOfDetonation: number;
  /** Measured Gurney velocity sqrt(2E), m/s, or undefined where only the heat is known. */
  readonly gurney?: number;
}

/** Kennedy (1970) Table 2: measured Gurney velocities (the first listed for each) and heats of detonation. */
export const EXPLOSIVES = {
  tnt: { name: 'TNT', heatOfDetonation: 1.09 * KCAL_PER_G, gurney: 2370 },
  rdx: { name: 'RDX', heatOfDetonation: 1.51 * KCAL_PER_G, gurney: 2830 },
  compB: { name: 'Composition B', heatOfDetonation: 1.2 * KCAL_PER_G, gurney: 2710 },
  hmx: { name: 'HMX', heatOfDetonation: 1.48 * KCAL_PER_G, gurney: 2970 },
  pbx9404: { name: 'PBX-9404', heatOfDetonation: 1.37 * KCAL_PER_G, gurney: 2900 },
  petn: { name: 'PETN', heatOfDetonation: 1.49 * KCAL_PER_G, gurney: 2930 },
  nitromethane: { name: 'nitromethane', heatOfDetonation: 1.23 * KCAL_PER_G, gurney: 2410 },
} as const satisfies Record<string, Explosive>;

/** Kennedy's eq 16: the Gurney energy is about 0.7 of the heat of detonation (0.61 to 0.76 measured; nitromethane 0.56). */
export const GURNEY_FRACTION = 0.7;

function finitePositive(value: number, what: string, fix: string): number {
  if (!(Number.isFinite(value) && value > 0))
    throw invalidExplosive(`${what} must be a finite number above 0; got ${value}. ${fix}`);
  return value;
}

/** The energy a charge of `mass` kg releases, J: its mass times its heat of detonation. */
export function chargeEnergy(mass: number, explosive: Explosive = EXPLOSIVES.tnt): number {
  finitePositive(mass, 'Charge mass', 'Give the explosive mass in kilograms.');
  return mass * finitePositive(explosive.heatOfDetonation, 'Heat of detonation', 'Give it in J/kg.');
}

/** The TNT equivalent, kg, of an energy in joules (4.184 MJ to the kilogram). */
export function tntEquivalent(energy: number): number {
  return finitePositive(energy, 'Explosion energy', 'Give it in joules.') / TNT_JOULES_PER_KG;
}

/**
 * The Gurney velocity sqrt(2E) of an explosive, m/s: the measured value where there is one, otherwise from the heat of
 * detonation by E = 0.7 dHd (Kennedy eq 16; within 10 % of every measured value of Table 2 but nitromethane's).
 */
export function gurneyVelocity(explosive: Explosive): number {
  if (explosive.gurney !== undefined) return finitePositive(explosive.gurney, 'Gurney velocity', 'Give it in m/s.');
  const heat = finitePositive(explosive.heatOfDetonation, 'Heat of detonation', 'Give it in J/kg.');
  return pow(2 * GURNEY_FRACTION * heat, 0.5);
}

/** A metal and charge arrangement Gurney's equations cover (Kennedy Fig. 3). */
export type GurneyGeometry = 'cylinder' | 'sphere' | 'flatSandwich' | 'openFacedSandwich' | 'asymmetricSandwich';

/**
 * The speed metal reaches when the charge under it detonates, m/s, by Gurney's equations (Kennedy 1970, Fig. 3):
 * `metalToCharge` is M/C, the metal mass over the charge mass, and `tamperToCharge` N/C the tamper's for an asymmetric
 * sandwich. Nominally 10 % uncertain; the fragments of a case that breaks early go up to 10 % slower.
 * @throws MargoError (`unsupported`) for an M/C outside 0.2 to 10, where the method no longer holds (Kennedy Table 1).
 */
export function metalSpeed(
  gurney: number,
  geometry: GurneyGeometry,
  metalToCharge: number,
  tamperToCharge = 0,
): number {
  finitePositive(gurney, 'Gurney velocity', 'Give it in m/s.');
  const m = metalToCharge;
  if (!(Number.isFinite(m) && m >= 0.2 && m <= 10))
    throw invalidExplosive(
      `Gurney's method holds for a metal to charge ratio of 0.2 to 10; got ${m}. Pass M/C inside it.`,
    );
  let inverse: number;
  switch (geometry) {
    case 'cylinder':
      inverse = m + 1 / 2;
      break;
    case 'sphere':
      inverse = m + 3 / 5;
      break;
    case 'flatSandwich':
      inverse = m + 1 / 3;
      break;
    case 'openFacedSandwich': {
      const a = 1 + 2 * m;
      inverse = (a * a * a + 1) / (6 * (1 + m)) + m;
      break;
    }
    case 'asymmetricSandwich': {
      const n = tamperToCharge;
      if (!(Number.isFinite(n) && n >= 0))
        throw invalidExplosive(`Tamper to charge ratio must be 0 or more; got ${n}. Pass N/C.`);
      const a = (1 + 2 * m) / (1 + 2 * n);
      inverse = (1 + a * a * a) / (3 * (1 + a)) + n * a * a + m;
      break;
    }
    default:
      throw invalidExplosive(
        `Unknown Gurney geometry "${geometry as string}"; use cylinder, sphere, flatSandwich, openFacedSandwich or asymmetricSandwich.`,
      );
  }
  return gurney * pow(inverse, -0.5);
}

/** Scaled depth d / E^(1/3), m J^-1/3, of a charge `depth` metres under the surface releasing `energy` joules. */
export function scaledDepth(depth: number, energy: number): number {
  if (!(Number.isFinite(depth) && depth >= 0))
    throw invalidExplosive(`Charge depth must be 0 or more metres; got ${depth}. Pass the depth of its centre.`);
  return depth / pow(finitePositive(energy, 'Explosion energy', 'Give it in joules.'), 1 / 3);
}

/** Ford et al.'s depth constant d3, m J^-1/3. */
export const AIR_DEPTH_SCALE = 1.2e-3;

/**
 * The share of a buried charge's energy that escapes into the air as a blast, 0 to 1, by Ford et al. (2014): the airborne
 * impulse falls as g(d) = exp(-d/d3) / (1 + exp(-10 d/d3))^(1/10) with scaled depth d, and blast energy goes as impulse to
 * the 3/2 (energy scales as distance cubed, impulse as distance), so the share is g(d)^(3/2): 0.90 at the surface, 0.7 % at
 * 4e-3 m J^-1/3. It is the energy of a hemispherical blast over the ground, which spreads as a free-air blast of twice the
 * energy (its image in the ground); Sonder et al.'s 23 blasts, measured as free-air equivalents, sit within their scatter
 * of that ({@link freeAirEquivalent}).
 */
export function airborneFraction(scaled: number): number {
  if (!(Number.isFinite(scaled) && scaled >= 0))
    throw invalidExplosive(`Scaled depth must be 0 or more; got ${scaled}. Pass depth / E^(1/3).`);
  const x = scaled / AIR_DEPTH_SCALE;
  const g = exp(-x) / pow(1 + exp(-10 * x), 0.1);
  return pow(g, 1.5);
}

/**
 * The free-air blast energy, J, equivalent to a charge's air share: twice the air energy for a charge at or under the ground
 * (the hemisphere and its image), the air energy itself for one in the air. Blast laws for a free-air burst (Kinney and
 * Graham) take this energy.
 */
export function freeAirEquivalent(budget: Pick<EnergyBudget, 'air' | 'ground'>): number {
  return budget.ground > 0 ? 2 * budget.air : budget.air;
}

/**
 * Rodean's (1970) seismic shares of an explosion's energy: about 1 % in competent rock (granite, salt), hundredths of 1 % in
 * dry alluvium (here 0.05 %, the middle of that decade).
 */
export const SEISMIC_COUPLING = { competentRock: 0.01, dryAlluvium: 5e-4 } as const;

/** Sonder et al.'s (2022) mechanical share dE / Eb for pads 1, 2 and 4 (0.10 for pad 3). */
export const MECHANICAL_SHARE = 0.17;

/**
 * The factor from the radiated seismic energy to what surface seismographs near a blast give as its seismic energy, by
 * J. A. Sanchidrian, P. Segarra and L. M. Lopez's measure ("Energy components in rock blasting", Int. J. Rock Mech. Min.
 * Sci. 44, 2007, eq 23: 4 pi r^2 rho (c_L int v1^2 + c_T int (v2^2 + v3^2)) from the surface velocity): 2 for the whole
 * sphere counted where the waves fill a half-space, times 4 for the free surface doubling the velocity the waves bring.
 */
export const SEISMOGRAPH_FACTOR = 8;

/**
 * The share of a contained charge's radiated seismic energy a production blasthole radiates behind a quarry bench, beyond
 * what its rock's throw and breakage take: fitted on Sanchidrian et al.'s eight El Alto production blasts (28
 * seismographs; limestone, 142 mm holes) and held on their two Eibenstein blasts (8 seismographs; amphibolite, 92 mm
 * holes). The burden in front takes the waves sent its way, and the bench's rock is broken by earlier blasts.
 */
export const BENCH_SEISMIC_FACTOR = 0.279;

/** The blast a seismograph share is wanted for: its rock's coupling and what its throw and breakage took. */
export interface SeismographBlast {
  /** The radiated share of a contained charge in the rock (default `SEISMIC_COUPLING.competentRock`). */
  readonly coupling?: number;
  /** The kinetic energy of the thrown rock over the explosive's energy (default 0). */
  readonly kinetic?: number;
  /** The fragmentation (new surface) energy over the explosive's energy (default 0). */
  readonly fragmentation?: number;
  /** A production hole with a free face and burden, not a hole confined in solid rock (default false). */
  readonly bench?: boolean;
  /** The mechanical share (default {@link MECHANICAL_SHARE}). */
  readonly mechanicalShare?: number;
}

/**
 * The seismic energy, over the explosive's energy, that surface seismographs near a blast measure by Sanchidrian et al.'s
 * measure: {@link SEISMOGRAPH_FACTOR} times the radiated share, times {@link BENCH_SEISMIC_FACTOR} for a bench hole, times
 * exp(-(kinetic + fragmentation) / M), the share of the mechanical work M the rock's throw and breakage leave to the
 * waves (the venting law of {@link energyBudget}). Their confined shot measured 8.6 % against 8.0 % here.
 */
export function seismographShare(blast: SeismographBlast = {}): number {
  const coupling = blast.coupling ?? SEISMIC_COUPLING.competentRock;
  const m = blast.mechanicalShare ?? MECHANICAL_SHARE;
  const kinetic = blast.kinetic ?? 0,
    fragmentation = blast.fragmentation ?? 0;
  for (const [what, v] of [
    ['Seismic coupling', coupling],
    ['Kinetic share', kinetic],
    ['Fragmentation share', fragmentation],
  ] as const)
    if (!(Number.isFinite(v) && v >= 0 && v <= 1))
      throw invalidExplosive(`${what} must be from 0 to 1; got ${v}. Pass a share of the explosive's energy.`);
  if (!(Number.isFinite(m) && m > 0 && m <= 1))
    throw invalidExplosive(`Mechanical share must be above 0 and up to 1; got ${m}. Pass a share such as 0.17.`);
  return SEISMOGRAPH_FACTOR * coupling * (blast.bench ? BENCH_SEISMIC_FACTOR : 1) * exp(-(kinetic + fragmentation) / m);
}

/**
 * Sonder, Graettinger and Valentine's (2015) single-blast crater law: the scaled crater radius (m J^-1/3) against scaled
 * depth, a parabola up to the optimal depth and a decaying root beyond it (Sonder et al. 2022, eq 11).
 */
export interface CraterLaw {
  /** The scaled depth that digs the largest crater, m J^-1/3. */
  readonly optimalDepth: number;
  /** The largest scaled radius, at the optimal depth, m J^-1/3. */
  readonly maxRadius: number;
  /** The scaled radius of a charge at the surface, m J^-1/3. */
  readonly surfaceRadius: number;
  /** How fast the radius falls past the optimal depth, m^2 J^-2/3. */
  readonly decay: number;
}

/** The law's constants for an unconsolidated host and a TNT and PETN charge (Sonder et al. 2015, restated 2022). */
export const SONDER_CRATER_LAW: CraterLaw = {
  optimalDepth: 3.85e-3,
  maxRadius: 7.51e-3,
  surfaceRadius: 2.38e-3,
  decay: 1.72e-5,
};

/** The scaled crater radius, m J^-1/3, of a charge at scaled depth `scaled` (m J^-1/3) by Sonder et al.'s law. */
export function scaledCraterRadius(scaled: number, law: CraterLaw = SONDER_CRATER_LAW): number {
  if (!(Number.isFinite(scaled) && scaled >= 0))
    throw invalidExplosive(`Scaled depth must be 0 or more; got ${scaled}. Pass depth / E^(1/3).`);
  const { optimalDepth: o, maxRadius: m, surfaceRadius: s, decay: b } = law;
  for (const [value, what] of [
    [o, 'optimalDepth'],
    [m, 'maxRadius'],
    [b, 'decay'],
  ] as const)
    finitePositive(value, `Crater law ${what}`, 'Use SONDER_CRATER_LAW or constants fitted to your host.');
  if (!(Number.isFinite(s) && s >= 0 && s <= m))
    throw invalidExplosive(`Crater law surfaceRadius must be from 0 to maxRadius; got ${s}. Fit it to your host.`);
  if (scaled <= o) {
    const t = scaled / o - 1;
    return m - (m - s) * t * t;
  }
  const t = scaled - o;
  return m / pow(1 + (t * t) / b, 0.5);
}

/** The ground a charge is buried in, for its energy budget. */
export interface GroundOptions {
  /** Bulk density of the host, kg/m^3 (default 1800, a dry soil). */
  readonly density?: number;
  /**
   * The share of a contained charge's energy that does mechanical work on the ground rather than staying as heat at the
   * source, above 0 and up to 1 (default 0.17, Sonder et al.'s dE / Eb for three of their four pads; 0.10 for the fourth).
   * Venting into the air takes from it, and the radiated `groundShock` falls with it.
   */
  readonly mechanicalShare?: number;
  /** Gravity's magnitude, m/s^2 (default 9.81). */
  readonly gravity?: number;
  /**
   * The share of the ground energy radiated as elastic (seismic) waves, 0 to 1 (default
   * `SEISMIC_COUPLING.dryAlluvium`, 0.05 %; `SEISMIC_COUPLING.competentRock` is 1 %; Rodean 1970).
   */
  readonly seismicCoupling?: number;
  /** The crater's radius, m, where it is known (a survey, or the cratering solver); default from `law`. */
  readonly craterRadius?: number;
  /** The apparent crater's depth over its radius (default 0.24, Fauld's 30 m deep crater 250 m across; Waltham 2001). */
  readonly depthRatio?: number;
  /** The crater law for the default radius (default {@link SONDER_CRATER_LAW}). */
  readonly law?: CraterLaw;
}

/** Where a charge's energy goes (joules). Every joule is in `air`, `groundShock`, `craterWork` or `heat`. */
export interface EnergyBudget {
  /** All the energy the charge releases. */
  readonly energy: number;
  /** Its TNT equivalent, kg. */
  readonly tntEquivalent: number;
  /** Scaled depth, m J^-1/3 (0 at or above the surface). */
  readonly scaledDepth: number;
  /** The share that leaves as an air blast, J: a hemisphere over the ground for a charge at or under it (FIRE-04 reads it). */
  readonly air: number;
  /** The rest, held in the ground: `groundShock` + `craterWork` + `heat`. */
  readonly ground: number;
  /**
   * Radiated as elastic waves in the ground (the seismic solvers read it): Rodean's share of a contained charge's energy,
   * less as the charge vents (exp(-A / (M E)) of it, A the free-air equivalent airborne energy).
   */
  readonly groundShock: number;
  /**
   * Sonder et al.'s "generalized elastic" ground energy, J: the mechanical work on the ground near the charge, M E for a
   * contained charge and less as it vents. It includes `groundShock`; the rest of it dissipates near the source and is in
   * `craterWork` and `heat`, so it is not a fifth share of the budget.
   */
  readonly groundWork: number;
  /**
   * The least work that empties the crater: lifting its bowl to the surface and throwing it past the rim (the cratering
   * solver reads it). 0 for a charge in the air or one too deep to break the surface.
   */
  readonly craterWork: number;
  /** Dissipated in the ground as heat: the cavity's hot gas, crushing, friction and plastic work. */
  readonly heat: number;
  /** The crater's radius, m (0 for a charge in the air). */
  readonly craterRadius: number;
  /** The mass the crater moves, kg. */
  readonly craterMass: number;
}

/**
 * The energy budget of a charge releasing `energy` joules with its centre `depth` metres below the surface (0 for a
 * surface burst), in the ground `options` describes:
 * - `air` by Ford et al. ({@link airborneFraction});
 * - `groundShock`, the seismic coupling times the energy, times exp(-A / (M E)) for a charge that vents (A the free-air
 *   equivalent air share, M `mechanicalShare`), and `groundWork`, M E times the same factor;
 * - `craterWork`, the least work to empty a paraboloid crater of radius R and depth h of host of density rho: its mass M =
 *   rho pi R^2 h / 2 raised by its centroid's depth h / 3 and thrown at least the radius R, which takes 1/2 M g R at the best
 *   angle, so M g (h / 3 + R / 2); never more than the ground's share left after the shock;
 * - `heat`, the rest.
 * `aboveGround` marks a charge in the air: it digs no crater and couples no shock (its blast loads the ground through
 * FIRE-04).
 */
export function energyBudget(
  energy: number,
  depth = 0,
  options: GroundOptions = {},
  aboveGround = false,
): EnergyBudget {
  const d = scaledDepth(depth, energy);
  const air = aboveGround ? energy : energy * airborneFraction(d);
  const ground = energy - air;
  const density = finitePositive(options.density ?? 1800, 'Ground density', 'Give it in kg/m^3.');
  const g = finitePositive(options.gravity ?? 9.81, 'Gravity', 'Give its magnitude in m/s^2.');
  const coupling = options.seismicCoupling ?? SEISMIC_COUPLING.dryAlluvium;
  if (!(Number.isFinite(coupling) && coupling >= 0 && coupling <= 1))
    throw invalidExplosive(
      `Seismic coupling must be from 0 to 1; got ${coupling}. Pass a share such as SEISMIC_COUPLING.competentRock.`,
    );
  const mechanical = options.mechanicalShare ?? MECHANICAL_SHARE;
  if (!(Number.isFinite(mechanical) && mechanical > 0 && mechanical <= 1))
    throw invalidExplosive(
      `Mechanical share must be above 0 and up to 1; got ${mechanical}. Pass a share such as 0.17.`,
    );
  if (coupling > mechanical)
    throw invalidExplosive(
      `Seismic coupling ${coupling} cannot exceed the mechanical share ${mechanical}. You must raise mechanicalShare or lower seismicCoupling.`,
    );
  const ratio = finitePositive(
    options.depthRatio ?? 0.24,
    'Crater depth ratio',
    'Pass depth over radius, such as 0.24.',
  );
  let radius = 0;
  if (!aboveGround) {
    if (options.craterRadius !== undefined) {
      radius = options.craterRadius;
      if (!(Number.isFinite(radius) && radius >= 0))
        throw invalidExplosive(`Crater radius must be 0 or more metres; got ${radius}.`);
    } else radius = scaledCraterRadius(d, options.law) * pow(energy, 1 / 3);
  }
  // Venting takes from the ground's mechanical work: Sonder's records fall linearly with the free-air airborne energy A
  // at small A, which exp(-A / (M E)) follows to first order without going below zero.
  const confinement = ground > 0 ? exp(-freeAirEquivalent({ air, ground }) / (mechanical * energy)) : 0;
  const groundWork = Math.min(ground, mechanical * energy * confinement);
  const groundShock = Math.min(groundWork, coupling * energy * confinement);
  const h = radius * ratio;
  const craterMass = (density * Math.PI * radius * radius * h) / 2;
  const craterWork = Math.min(craterMass * g * (h / 3 + radius / 2), ground - groundShock);
  return {
    energy,
    tntEquivalent: tntEquivalent(energy),
    scaledDepth: d,
    air,
    ground,
    groundShock,
    groundWork,
    craterWork,
    heat: ground - groundShock - craterWork,
    craterRadius: radius,
    craterMass,
  };
}

/**
 * How fast blasted rock is thrown, by rock type: v^2 = 2E (kappa c/m - lambda) with sqrt(2E) the explosive's Gurney
 * velocity and c/m the charge's mass over the rock it breaks. J. Roth, "A Model for the Determination of Flyrock Range as a
 * Function of Shot Conditions", US Bureau of Mines Open File Report 77-81, 1979: granite bench faces (eq 13, Table 2; kappa
 * and lambda refitted here on his References 4 and 15 only, the others held out) and dolomite and limestone (eq 14). Below
 * c/m = lambda / kappa the rock is broken but not thrown.
 */
export const ROCK_THROW = {
  granite: { kappa: 0.6589, lambda: 1.0076e-4 },
  limestone: { kappa: 3e6 / (1880 * 1880), lambda: 200 / (1880 * 1880) },
} as const;

/** A rock type of {@link ROCK_THROW}. */
export type RockType = keyof typeof ROCK_THROW;

/**
 * The speed, m/s, at which rock is thrown by a charge of Gurney velocity `gurney` m/s breaking `chargeToRock` kg of explosive
 * per kg of rock (Roth 1979). 0 below the threshold.
 * @throws MargoError (`unsupported`) for a ratio that is not finite and above 0, or an unknown rock.
 */
export function rockThrowSpeed(gurney: number, chargeToRock: number, rock: RockType = 'granite'): number {
  finitePositive(gurney, 'Gurney velocity', 'Give it in m/s.');
  finitePositive(chargeToRock, 'Charge to rock mass ratio', 'Give kg of explosive per kg of rock broken.');
  const law = ROCK_THROW[rock];
  if (!law) throw invalidExplosive(`Unknown rock "${String(rock)}"; you must use granite or limestone.`);
  const square = law.kappa * chargeToRock - law.lambda;
  return square > 0 ? gurney * pow(square, 0.5) : 0;
}

/**
 * The uniformity n of blasted rock's size distribution, Rosin-Rammler (Weibull in size): the mass passing size x is
 * 1 - exp(-(x / xc)^n). Fitted on the even-numbered of M. S. Stagg's 19 fully screened dolomite bench blasts ("Influence of
 * blast delay time on rock fragmentation: one-tenth scale tests", Int. J. Surface Mining 1(4), 1987, Table 2) and held on
 * the others. Mott's random-break distribution misses them by 11 to 17 %.
 */
export const ROCK_UNIFORMITY = 1.022;

/** The fragment size, m, at which a fraction `q` (0 to 1) of the rock's mass passes, for characteristic size `xc` m. */
export function rockFragmentSize(q: number, xc: number, uniformity = ROCK_UNIFORMITY): number {
  if (!(q >= 0 && q < 1)) throw invalidExplosive(`Passing fraction must be from 0 to under 1; got ${q}.`);
  finitePositive(xc, 'Characteristic size', 'Give it in metres.');
  return xc * pow(-ln(1 - q), 1 / uniformity);
}

/**
 * The Weibull shape of fragment lengths along an expanding metal case: fitted on J. C. Nieto-Fuentes, T. Virazels, N.
 * Jacques and J. A. Rodriguez-Martinez's gas-gun expanding rings of AlSi10Mg ("Gas gun driven dynamic expansion of
 * 3D-printed AlSi10Mg rings", engrXiv preprint 2823, Appendix A: every recovered fragment's length), the six standard rings
 * whose fragments were recovered to 90 % of their mass or more, each fragment's length over its ring's mean; the six
 * such performance rings, held out, fit it within the 5 % Kolmogorov-Smirnov bound. Mott's random-break (exponential)
 * lengths fail both sets.
 */
export const FRAGMENT_SHAPE = 2.91;

/**
 * A fragment length around the case, of unit scale, from a uniform draw u in (0, 1]: (ln(1/u))^(1/k), Weibull of shape k
 * (default {@link FRAGMENT_SHAPE}). A case fragment's mass goes as its length around times its length along the case
 * ({@link axialFragmentLength}).
 */
export function fragmentLength(u: number, shape: number = FRAGMENT_SHAPE): number {
  if (!(u > 0 && u <= 1))
    throw invalidExplosive(`The draw must be above 0 and up to 1; got ${u}. Pass a uniform draw.`);
  finitePositive(shape, 'Weibull shape', 'Pass a shape such as FRAGMENT_SHAPE.');
  return pow(ln(1 / u), 1 / shape);
}

/**
 * The lognormal spread sigma of fragment lengths along an expanding metal case's axis: fitted on J. C. Nieto-Fuentes,
 * J. Espinoza, F. Sket and J. A. Rodriguez-Martinez's expanding AlSi10Mg tubes ("High-velocity impact fragmentation of
 * additively-manufactured metallic tubes", J. Mech. Phys. Solids, 2023; engrXiv 2627, Appendix A: every recovered
 * fragment's width, length, thickness and mass), the standard-quality tubes' axial lengths, each over its tube's mean;
 * the performance-quality tubes, held out, fit it within the 5 % Kolmogorov-Smirnov bound, where a Weibull does not. A
 * fragment's lengths around and along a tube are uncorrelated (r = -0.04), so its mass goes as their product, and the
 * held-out tubes' masses follow that product.
 */
export const AXIAL_FRAGMENT_SPREAD = 0.4;

/**
 * A fragment length along the case's axis, of unit mean, from two uniform draws u in (0, 1] and v in [0, 1): lognormal of
 * spread `spread` (default {@link AXIAL_FRAGMENT_SPREAD}), exp(sigma z - sigma^2 / 2) with z = sqrt(-2 ln u) cos(2 pi v)
 * a standard normal draw (Box and Muller 1958).
 */
export function axialFragmentLength(u: number, v: number, spread: number = AXIAL_FRAGMENT_SPREAD): number {
  if (!(u > 0 && u <= 1 && v >= 0 && v < 1))
    throw invalidExplosive(`The draws must be in (0, 1] and [0, 1); got ${u} and ${v}. Pass uniform draws.`);
  if (!(Number.isFinite(spread) && spread >= 0))
    throw invalidExplosive(
      `Lognormal spread must be 0 or more; got ${spread}. Pass a spread such as AXIAL_FRAGMENT_SPREAD.`,
    );
  const z = Math.sqrt(-2 * ln(u)) * cos(2 * Math.PI * v);
  return exp(spread * z - (spread * spread) / 2);
}

/**
 * The mean fragment length, m, of a metal case or ring stretching at `strainRate` (1/s) when it breaks: Kipp and Grady's
 * (1985) energy balance (24 gamma / (rho strain rate^2))^(1/3), with `density` kg/m^3 and `fractureEnergy` gamma, J/m^2.
 * On Nieto-Fuentes et al.'s 34 rings, with their fracture energies (from pore spacing, not fitted to the counts), the
 * fragment counts it gives match the counts filmed to a mean log ratio of 0.006 and a spread of 0.14.
 */
export function meanFragmentLength(density: number, strainRate: number, fractureEnergy: number): number {
  finitePositive(density, 'Density', 'Give it in kg/m^3.');
  finitePositive(strainRate, 'Strain rate', 'Give the expansion speed over the radius, 1/s.');
  finitePositive(fractureEnergy, 'Fracture energy', 'Give it in J/m^2.');
  return pow((24 * fractureEnergy) / (density * strainRate * strainRate), 1 / 3);
}

/** How many fragments a ring of mean radius `radius` (m) breaks into: its circumference over {@link meanFragmentLength}. */
export function ringFragmentCount(radius: number, density: number, strainRate: number, fractureEnergy: number): number {
  finitePositive(radius, 'Ring radius', 'Give it in metres.');
  return (2 * Math.PI * radius) / meanFragmentLength(density, strainRate, fractureEnergy);
}

/** A high explosive's fireball temperature, K: about 5,000 (Kansa 1997, after Baker et al. 1983). */
export const FIREBALL_TEMPERATURE = 5000;

/**
 * The fireball of `tnt` kg of TNT equivalent burning at `temperature` K: its radius, m, and how long it burns, s,
 * R = 1.93 M^0.32 / (T / 3600)^(1/3) and t = 0.299 M^0.32 / (T / 3600)^(10/3) (E. J. Kansa, "A time-dependent buoyant
 * puff model for explosive sources", LLNL UCRL-ID-128733, 1997, eqs 1 and 2, after Baker et al. 1983). The hot gas a
 * plume solver starts its thermal from.
 */
export function fireball(
  tnt: number,
  temperature: number = FIREBALL_TEMPERATURE,
): { radius: number; duration: number } {
  if (!(Number.isFinite(tnt) && tnt >= 0))
    throw invalidExplosive(`TNT equivalent must be 0 or more kilograms; got ${tnt}. Pass tntEquivalent(energy).`);
  finitePositive(temperature, 'Fireball temperature', 'Give it in kelvin, such as FIREBALL_TEMPERATURE.');
  if (tnt === 0) return { radius: 0, duration: 0 };
  const scale = pow(tnt, 0.32),
    hot = temperature / 3600;
  return { radius: (1.93 * scale) / pow(hot, 1 / 3), duration: (0.299 * scale) / pow(hot, 10 / 3) };
}

/**
 * Lilly's (1986) blastability ratings as Cunningham (1987) adopted them for the Kuz-Ram rock factor, as L. Lijojo restates
 * them ("Simulating the influence of blast geometry and rock geology on rock fragmentation", University of the
 * Witwatersrand, Table 2.1 and eq 1): rock mass description, joint plane spacing (MS the oversize, DP the drilling
 * pattern) and joint plane orientation.
 */
export const ROCK_RATINGS = {
  mass: { friable: 10, blocky: 20, massive: 50 },
  jointSpacing: { close: 10, intermediate: 20, wide: 50 },
  jointOrientation: { horizontal: 10, dipOut: 20, strikeNormal: 30, dipIn: 40 },
} as const;

/** A rock mass rated for the Kuz-Ram rock factor. */
export interface RockMass {
  /** Its description (`ROCK_RATINGS.mass`). */
  readonly mass: keyof typeof ROCK_RATINGS.mass;
  /** Joint plane spacing: under 0.1 m, 0.1 m to the oversize, or the oversize to the drilling pattern. */
  readonly jointSpacing: keyof typeof ROCK_RATINGS.jointSpacing;
  /** Joint plane orientation against the free face. */
  readonly jointOrientation: keyof typeof ROCK_RATINGS.jointOrientation;
  /** Density, kg/m^3. */
  readonly density: number;
  /** Young's modulus, Pa. */
  readonly modulus: number;
  /** Uniaxial compressive strength, Pa (used where the modulus is 50 GPa or more). */
  readonly strength?: number;
}

/**
 * Cunningham's (1987) Kuz-Ram rock factor A = 0.06 (RMD + JF + RDI + HF): JF the joint spacing and orientation ratings,
 * RDI = 25 rho - 50 (rho in t/m^3), HF = E / 3 (E in GPa) under 50 GPa, else UCS / 5 (MPa).
 */
export function rockFactor(rock: RockMass): number {
  const mass = ROCK_RATINGS.mass[rock.mass],
    spacing = ROCK_RATINGS.jointSpacing[rock.jointSpacing],
    orientation = ROCK_RATINGS.jointOrientation[rock.jointOrientation];
  if (mass === undefined || spacing === undefined || orientation === undefined)
    throw invalidExplosive(
      `Rock mass ratings are ${Object.keys(ROCK_RATINGS.mass).join(', ')}; ${Object.keys(ROCK_RATINGS.jointSpacing).join(', ')}; ${Object.keys(ROCK_RATINGS.jointOrientation).join(', ')}. You must pick one of each.`,
    );
  finitePositive(rock.density, 'Rock density', 'Give it in kg/m^3.');
  const e = finitePositive(rock.modulus, "Young's modulus", 'Give it in Pa.') / 1e9;
  let hardness: number;
  if (e < 50) hardness = e / 3;
  else {
    if (rock.strength === undefined)
      throw invalidExplosive(`A rock of modulus ${e} GPa is rated by its strength; you must give strength in Pa.`);
    hardness = finitePositive(rock.strength, 'Compressive strength', 'Give it in Pa.') / 1e6 / 5;
  }
  return 0.06 * (mass + spacing + orientation + (25 * rock.density) / 1000 - 50 + hardness);
}

/**
 * Massive dolomite with horizontal bedding wider than the pattern (M. S. Stagg's Jefferson City dolomite, 1987: specific
 * gravity 2.65, wave speeds 14,800 and 8,100 ft/s, so E = 41.6 GPa): the default rock of ejecta sizes, A = 8.41.
 */
export const MASSIVE_DOLOMITE: RockMass = {
  mass: 'massive',
  jointSpacing: 'wide',
  jointOrientation: 'horizontal',
  density: 2650,
  modulus: 41.6e9,
};

/**
 * The Kuz-Ram median fragment size, m: Kuznetsov's x50 = A K^-0.8 Q^(1/6) (115 / S)^(19/30) cm (Cunningham 1983, as
 * Lijojo restates it, eq 10), with A the rock factor, K the powder factor (kg of explosive a cubic metre of rock), Q the
 * charge (kg) and S its weight strength against ANFO's 100 (default 115, TNT). Held on Stagg's 18 screened muckpiles
 * with nothing fitted.
 */
export function kuzRamMedian(factor: number, powderFactor: number, charge: number, strength = 115): number {
  finitePositive(factor, 'Rock factor', 'Pass rockFactor(rock).');
  finitePositive(powderFactor, 'Powder factor', 'Give kg of explosive per m^3 of rock.');
  finitePositive(charge, 'Charge', 'Give kg of explosive.');
  finitePositive(strength, 'Weight strength', 'Pass it against ANFO 100, such as 115 for TNT.');
  return 0.01 * factor * pow(powderFactor, -0.8) * pow(charge, 1 / 6) * pow(115 / strength, 19 / 30);
}
