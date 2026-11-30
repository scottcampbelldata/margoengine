// The size of the crater a buried charge digs (EARTH-06), from its energy, its depth and the ground (docs/clean-room.md):
// - The scale: Holsapple and Housen's point-source scaling for explosions ("Craters from impacts and explosions", theory
//   notes v2.1, eq. 3 and Table 4, read): pi_V = K1 {pi_2 (rho / delta)^(-1/3) + (K2 pi_3)^((2 + mu) / 2)}^(-3 mu / (2 + mu)),
//   pi_V = rho V / W, pi_2 = (g / Q) (W / delta)^(1/3), pi_3 = Y / (rho Q), for a charge half buried; the scale length is
//   L = (pi_V W / rho)^(1/3). It runs from cube-root scaling for small charges (strength) to W^0.28 for large ones (gravity).
// - The burial: the crater's radius and depth over L against the cube-root scaled depth z = d / W^(1/3), m/kg^(1/3), fitted
//   to Nordyke's (UCRL-6578, 1961, Appendix A and Table III, read) desert-alluvium HE shots: the 256 lb series, Stagecoach 1
//   to 3 and Scooter. The radius rises as a parabola to its largest at z 0.705 and falls to nothing at 1.606, a mound and no
//   crater beyond; the depth peaks shallower and falls as a Gaussian. Validated on craters not fitted: NTS nuclear shots in
//   alluvium (Jangle U, Teapot ESS, Sedan), basalt and tuff (Buckboard, Danny Boy, Cabriolet, Schooner) and Fauld.
// - The lip: its crest 1.25 apparent radii out (US Defense Nuclear Agency, "Effects Manual 1", DNA-EM-1, 1978, ch. 2: deep
//   buried bursts in every geology, the crest 1.25 R_a and 0.20 to 0.25 D_a high), the radius a crater is measured to
//   "across" from its rim.
// - Slumping: in saturated weak ground the fresh crater's walls fail at once into a wider, shallower bowl (DNA-EM-1: "a
//   wide, shallow crater ... in a very wet clay soil"; Fielder and Guest 1968: Fauld's walls slumped at once, a bench a few
//   metres below the rim). A ground's `slump` is the largest depth over radius its final crater keeps: past it the bowl
//   widens at the same volume, never past the lip's crest. Wet soft rock's 0.38 is Pre-Gondola I Bravo's in Bearpaw clay
//   shale (20 t of nitromethane 13.7 m down, R_a 22 m, D_a 8.5 m; R. Fleming et al. 1970, Fig. 2, read).
import { exp, pow } from '@margoengine/math/pinned';
import { craterError } from './errors.js';

/** A TNT kilogram's energy, J (the 1 kcal/g convention of every TNT equivalent): the charge's TNT weight W. */
const TNT = 4.184e6;
/** The explosive's specific energy Q, J/kg, and density delta, kg/m^3, in the scaling (Holsapple and Housen, after eq. 5). */
const SPECIFIC_ENERGY = 4.2e6;
const EXPLOSIVE_DENSITY = 1640;

/** The ground a charge digs into: Holsapple and Housen's explosion constants and what its crater's material does. */
export interface CraterGround {
  /** Bulk density, kg/m^3. */
  readonly density: number;
  /** K1, the scaling's constant for a half-buried charge. */
  readonly k1: number;
  /** mu, the coupling exponent (about 0.4 for dry soils, 0.55 for wet soil and rock). */
  readonly mu: number;
  /** The cratering strength Y, Pa (0 for cohesionless sand). */
  readonly strength: number;
  /** The share of the crater's mass thrown past its rim (default 0.6: Holsapple 2022; Sedan's measured 0.58). */
  readonly ejected?: number;
  /** The share lost to compaction (default 0); the rest of the crater's volume lifts its rim. */
  readonly compaction?: number;
  /** The bulk volume of thrown or fallen material over its volume in place (default 1). */
  readonly bulking?: number;
  /** The ejecta blanket's thickness exponent: thickness ~ r^-n beyond the rim (default 3, McGetchin et al. 1973). */
  readonly blanket?: number;
  /**
   * The ejecta's launch speed scale over sqrt(g R), the constant of `ejectaSpeed` (default {@link EJECTA_LAUNCH}, 1.2:
   * calibrated to Sedan's ejecta, half of it within two crater radii, Nordyke and Williamson 1965).
   */
  readonly launch?: number;
  /**
   * p: the launch speed's taper to the rim, (1 - x / R)^p (default 0.3, Housen and Holsapple's 2011 dry sand set C4 as
   * Table B1 of arXiv 2205.06607 reprints it). 0 to 2.
   */
  readonly taperExponent?: number;
  /**
   * The largest depth over radius the final crater keeps (default none): a steeper fresh crater slumps to it at the same
   * volume, out to the lip's crest at most. Saturated weak ground's; dry ground and rock stand steeper than any crater.
   */
  readonly slump?: number;
}

/**
 * Holsapple and Housen's explosion constants (their Table 4; strength in Pa from its dyn/cm^2) with bulking from the
 * measured craters (Toman 1970: Danny Boy's basalt 1.33, Cabriolet's 1.09; Sedan's alluvium ejecta at its in-place density).
 */
export const CRATER_GROUNDS: Readonly<
  Record<'drySand' | 'drySoil' | 'wetSoil' | 'softRock' | 'wetSoftRock' | 'hardRock' | 'ice', CraterGround>
> = Object.freeze({
  drySand: { density: 1700, k1: 0.12, mu: 0.4, strength: 0 },
  drySoil: { density: 1700, k1: 0.12, mu: 0.4, strength: 0.14e6 },
  wetSoil: { density: 2100, k1: 0.09, mu: 0.55, strength: 0.35e6 },
  softRock: { density: 2100, k1: 0.12, mu: 0.55, strength: 0.75e6, bulking: 1.09 },
  wetSoftRock: { density: 2100, k1: 0.12, mu: 0.55, strength: 0.75e6, bulking: 1.09, slump: 0.38 },
  hardRock: { density: 3200, k1: 0.12, mu: 0.55, strength: 12e6, bulking: 1.33 },
  ice: { density: 930, k1: 0.12, mu: 0.55, strength: 0.5e6, bulking: 1.1 },
});

/**
 * The launch speed's scale over sqrt(g R): calibrated so half of Sedan's ejecta lands within two crater radii (Nordyke and
 * Williamson 1965; crater.test.js), the blanket's one fitted value.
 */
export const EJECTA_LAUNCH = 1.32;
/** Housen and Holsapple's (2011) p for dry sand (set C4, Table B1 of arXiv 2205.06607): the launch's taper to the rim. */
export const EJECTA_TAPER_EXPONENT = 0.3;

/**
 * The speed ejecta leave the ground at from x m out, in a crater of radius R m, one law for the blanket's shells, the
 * blocks and the spoil: launch sqrt(g R) (x / R)^(-e) (1 - x / R)^p, e = 3 / (2 (blanket - 2)) (so the blanket thins as
 * r^-blanket, McGetchin et al. 1973), tapering to nothing at the rim (Housen and Holsapple 2011, whose n2 R_c is the
 * rim: their n2 only rescales the constant, which `launch` is fitted to), where the slowest land. The ejecta leave from
 * inside R, the mass inside x growing as x^3.
 */
export function ejectaSpeed(x: number, R: number, ground: CraterGround, gravity: number): number {
  const p = ground.taperExponent ?? EJECTA_TAPER_EXPONENT,
    e = 3 / (2 * ((ground.blanket ?? 3) - 2)),
    edge = Math.max(0, 1 - x / R);
  if (!(x > 0)) return Number.POSITIVE_INFINITY;
  return (
    (ground.launch ?? EJECTA_LAUNCH) *
    Math.sqrt(gravity * R) *
    pow(x / R, -e) *
    (edge > 0 ? (p > 0 ? pow(edge, p) : 1) : 0)
  );
}

/**
 * The vent: the share of the point-source launch law's mass launched from inside x_v, where `ejectaSpeed` passes the
 * fastest a throw landing within `reach` crater radii can leave at, sqrt(g (reach R - x)). Over a buried charge the law no
 * longer holds there: that ground goes up with the gas as the mound and falls back (`moundFallback`), so nothing is thrown
 * from it, and the thrown ejecta leave from x_v out to the rim. The mass launched inside x grows as x^3, so the share is
 * (x_v / R)^3; it depends on the ground's launch law and the reach alone, not on the crater's size or gravity.
 */
export function ventShare(ground: CraterGround, reach: number): number {
  // In units of R and g: launched from x at 45 degrees on the flat, a throw lands at x + v^2, so the fastest that stays
  // within the reach leaves at sqrt(reach - x).
  let lo = 1e-9,
    hi = 1;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (ejectaSpeed(mid, 1, ground, 1) > Math.sqrt(reach - mid)) lo = mid;
    else hi = mid;
  }
  return lo * lo * lo;
}

/**
 * The mound's launch speed, m/s, in a crater of radius `radius` m under `gravity`: the fastest a launch at the steepest
 * that clears the crater, atan(MOUND_SLOPE) above the horizontal, can leave at and still land inside it from its centre,
 * sqrt(g R / sin(2 atan(slope))), 1.54 sqrt(g R). Sedan's: 71 m/s, against its measured mound, spalled at 32 to 35 m/s
 * and then driven up by its gas at about 26 m/s^2 until it vented at 2.8 s (Nordyke and Williamson 1965, section 7.3).
 */
export function moundSpeed(radius: number, gravity: number, slope = MOUND_SLOPE): number {
  return Math.sqrt((gravity * radius * (1 + slope * slope)) / (2 * slope));
}

/**
 * A crater's volumes in place, m^3: the true crater dug (`hole`, the apparent volume over 1 - fallback), the fallback that
 * refills it to the apparent crater once bulked (`fallback`, hole x fallback share / bulking), and the rest (`base`), which
 * the ground's shares split into thrown, compacted and lifted. Not exported from the package: the solver, the blocks and
 * the spoil share it.
 */
export function craterBudget(
  crater: CraterSize,
  ground: CraterGround,
): { readonly hole: number; readonly base: number; readonly fallback: number } {
  const share = crater.fallback ?? 0,
    hole = share < 1 ? crater.volume / (1 - share) : 0,
    fallback = (hole * share) / (ground.bulking ?? 1);
  return { hole, base: hole - fallback, fallback };
}

/**
 * The mound's slope: the tangent of the steepest launch, seen from the charge, that still clears the crater, fitted to
 * the measured fallback of Danny Boy (53 percent of the true crater) and Cabriolet (51 percent; J. Toman, "Summary of
 * nuclear-excavation applications", UCRL, 1970, Table IV, read): 4.52, about 77.5 degrees above the horizontal. The one
 * fitted value of the fallback; Schooner (41 percent) is held out.
 */
export const MOUND_SLOPE = 4.52;

/**
 * The share of a buried charge's true crater that falls back into it, bulked (Toman's V_fb / V_t, the true crater less
 * the apparent one over the true crater), for a charge `burial` m down under a crater of radius `radius` m. The ground
 * over the charge leaves along the ray from it (the gas drives the mound up from the cavity), so what lies within
 * burial / slope of the axis leaves steeper than atan(slope) and falls back; the true crater is a cone (Nordyke 1961,
 * Fig. 22, the sand-column sections of NTS alluvium craters, read; Toman 1970's "hyperbolic" section, a cone away from
 * its tip), whose volume within u radii of its axis is 1 - (1 - u)^3. A surface burst throws its crater out and leaves
 * almost none (Nordyke 1961: "very little fallback"); deeper, more of it falls back.
 * @throws MargoError for a burial below 0, a radius not above 0 or a slope not above 0.
 * @example
 * moundFallback(193.5, 185.3); // Sedan: 0.55
 */
export function moundFallback(burial: number, radius: number, slope = MOUND_SLOPE): number {
  if (!(burial >= 0 && Number.isFinite(burial)) || !(radius > 0 && Number.isFinite(radius)) || !(slope > 0))
    throw craterError(
      `moundFallback needs a burial of 0 or more m, a radius above 0 m and a slope above 0 (got ${burial}, ${radius}, ${slope}).`,
    );
  const u = Math.min(1, burial / (slope * radius));
  return 1 - (1 - u) * (1 - u) * (1 - u);
}

/** The radius over L against z: a parabola from 1.539 to 2.542 at z 0.705, then an ellipse to nothing at 1.606. */
const RADIUS = { surface: 1.539, peak: 2.542, at: 0.705, end: 1.606 };
/** The depth over L against z: a parabola from 0.461 to 1.163 at z 0.104, then a Gaussian of width 1.104. */
const DEPTH = { surface: 0.461, peak: 1.163, at: 0.104, width: 1.104 };

const square = (x: number): number => x * x;

/** A crater: its radius and depth at the original surface, m, its volume, m^3, and the scale length L, m. */
export interface CraterSize {
  readonly radius: number;
  readonly depth: number;
  /** The lip's crest radius, m: 1.25 of the fresh crater's radius (DNA-EM-1), where a crater is measured across its rim. */
  readonly lip: number;
  /** The apparent crater's volume, a paraboloid's pi R^2 D / 2, m^3. */
  readonly volume: number;
  readonly scale: number;
  /** The cube-root scaled depth, m/kg^(1/3). */
  readonly scaledDepth: number;
  /** The time the crater takes to form, s: 0.8 sqrt(V^(1/3) / g) (Holsapple and Housen, eq. 6). */
  readonly formation: number;
  /**
   * The share of the true crater that falls back into it, bulked (`moundFallback` of the burial and the fresh radius): the
   * true crater is the apparent one over 1 - fallback.
   */
  readonly fallback: number;
}

/** Checks a ground, naming the first fault. */
export function checkGround(ground: CraterGround): void {
  const g = ground ?? ({} as CraterGround);
  for (const [name, value, ok] of [
    ['density', g.density, g.density > 0],
    ['k1', g.k1, g.k1 > 0],
    ['mu', g.mu, g.mu > 0 && g.mu < 1],
    ['strength', g.strength, g.strength >= 0],
    ['ejected', g.ejected ?? 0.6, (g.ejected ?? 0.6) >= 0 && (g.ejected ?? 0.6) <= 1],
    ['compaction', g.compaction ?? 0, (g.compaction ?? 0) >= 0 && (g.ejected ?? 0.6) + (g.compaction ?? 0) <= 1],
    ['bulking', g.bulking ?? 1, (g.bulking ?? 1) >= 1],
    ['blanket', g.blanket ?? 3, (g.blanket ?? 3) > 2],
    ['launch', g.launch ?? EJECTA_LAUNCH, (g.launch ?? EJECTA_LAUNCH) > 0],
    ['slump', g.slump ?? 1, (g.slump ?? 1) > 0],
    [
      'taperExponent',
      g.taperExponent ?? EJECTA_TAPER_EXPONENT,
      (g.taperExponent ?? EJECTA_TAPER_EXPONENT) >= 0 && (g.taperExponent ?? EJECTA_TAPER_EXPONENT) <= 2,
    ],
  ] as const)
    if (!(ok && Number.isFinite(value)))
      throw craterError(
        `A crater ground's ${name} is out of range (got ${value}): density, k1 above 0, mu between 0 and 1, strength 0 or more, ejected and compaction shares summing to 1 or less, bulking 1 or more, blanket above 2, launch above 0, slump above 0 taperExponent 0 to 2. Use CRATER_GROUNDS or constants fitted to your ground.`,
      );
}

/**
 * The crater a charge of `energy` J digs with its centre `depth` m below the surface, in `ground`, under gravity `gravity`
 * m/s^2. A charge too deep (scaled depth past 1.606 m/kg^(1/3)) digs none: radius, depth and volume 0.
 * @throws MargoError for an energy not above 0, a negative depth or a ground out of range.
 */
export function craterSize(energy: number, depth: number, ground: CraterGround, gravity = 9.80665): CraterSize {
  if (!(energy > 0 && Number.isFinite(energy)) || !(depth >= 0 && Number.isFinite(depth)) || !(gravity > 0))
    throw craterError(
      `A crater needs a charge's energy above 0 J, its depth 0 or more m and gravity above 0 (got ${energy}, ${depth}, ${gravity}); pass them.`,
    );
  checkGround(ground);
  const { density: rho, k1, mu, strength } = ground,
    W = energy / TNT,
    pi2 = (gravity / SPECIFIC_ENERGY) * pow(W / EXPLOSIVE_DENSITY, 1 / 3),
    pi3 = strength / (rho * SPECIFIC_ENERGY),
    bracket = pi2 * pow(rho / EXPLOSIVE_DENSITY, -1 / 3) + pow(pi3, (2 + mu) / 2),
    piV = k1 * pow(bracket, (-3 * mu) / (2 + mu)),
    L = pow((piV * W) / rho, 1 / 3),
    z = depth / pow(W, 1 / 3),
    fr =
      z <= RADIUS.at
        ? RADIUS.peak - (RADIUS.peak - RADIUS.surface) * square(z / RADIUS.at - 1)
        : z >= RADIUS.end
          ? 0
          : RADIUS.peak * Math.sqrt(1 - square((z - RADIUS.at) / (RADIUS.end - RADIUS.at))),
    fd =
      z <= DEPTH.at
        ? DEPTH.peak - (DEPTH.peak - DEPTH.surface) * square(z / DEPTH.at - 1)
        : DEPTH.peak * exp(-square((z - DEPTH.at) / DEPTH.width)),
    fresh = fr * L,
    freshDepth = fr > 0 ? fd * L : 0,
    volume = (Math.PI * fresh * fresh * freshDepth) / 2,
    lip = 1.25 * fresh,
    // Slumped: the same volume in a bowl of the ground's depth over radius, out to the lip's crest at most.
    slumped = ground.slump !== undefined && freshDepth > ground.slump * fresh,
    radius = slumped ? Math.min(lip, pow((2 * volume) / (Math.PI * ground.slump!), 1 / 3)) : fresh,
    craterDepth = slumped ? (2 * volume) / (Math.PI * radius * radius) : freshDepth;
  return {
    radius,
    depth: craterDepth,
    lip,
    volume,
    scale: L,
    scaledDepth: z,
    formation: volume > 0 ? 0.8 * Math.sqrt(pow(volume, 1 / 3) / gravity) : 0,
    fallback: fresh > 0 ? moundFallback(depth, fresh) : 0,
  };
}
