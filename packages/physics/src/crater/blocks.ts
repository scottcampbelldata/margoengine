// The blocks a crater throws out and where they land (EARTH-06), for the secondary craters they dig (docs/clean-room.md):
// - The largest block: L = 0.25 D^0.7, L and D in metres, fitted to the blocks round lunar craters and those on the
//   asteroid Ida (P. Lee et al., "Ejecta blocks on 243 Ida and on other asteroids", Icarus 120, 87-105, 1996, as
//   restated by Schroder et al., arXiv 2009.00957, 2020, section 3.1). Moore's B = K D^(2/3) (B and D in centimetres,
//   K 0.5 to 1.5; H. J. Moore, "Large blocks around lunar craters", NASA SP-232, 1971, pp. 26-27, Fig. 2-35, which also
//   holds for the artificial projectile and explosion craters 30 to 100 m across it compared) brackets it: 12.3 m for a
//   262 m crater against Moore's 4.4 to 13.2 m.
// - The sizes: the ejected mass finer than l is Me (l / B)^alpha (Gault, Shoemaker and Moore 1963, eq 8), alpha 0.3 to
//   0.7 for laboratory craters in basalt and explosion craters in alluvium, their 0.4 the default; the number of blocks
//   follows, dN = Me alpha l^(alpha - 1) / (B^alpha rho pi l^3 / 6) dl.
// - The launch: the point-source law FIRE-05's ejecta follow (Housen and Holsapple 2011 as Holsapple 2022 restates it):
//   the mass faster than v as (v / v_rim)^(-3 mu), launched from x = R s^(1/3) for the share s faster (FIRE-05's M(<x) ~
//   x^3), at 45 degrees; the rim speed the ground's `launch` sqrt(g R) (EARTH-06's, calibrated on Sedan). A block's
//   speed is held to v_rim B / l, spallation's size falling as the inverse of speed (H. J. Melosh, "Impact ejection,
//   spallation, and the origin of meteorites", Icarus 59, 1984, as Singer et al. 2020 cite it; a model choice: the
//   measured exponents vary with crater size and none was measured below 0.8 km).
// - The flight: drag left out (a block a metre across loses under a tenth of its range at these speeds), landing on the
//   ground's own height.
import { atan2, cos, exp, ln, pow, sin } from '@margoengine/math/pinned';
import { RandomStream } from '@margoengine/math/random';
import { craterError } from './errors.js';
import { type CraterGround, type CraterSize, craterBudget, EJECTA_LAUNCH, ejectaSpeed, ventShare } from './law.js';

/** Options for {@link ejectaBlocks}. */
export interface EjectaBlockOptions {
  /** The smallest block thrown, m, above 0. Default 1. */
  readonly smallest?: number;
  /** The largest block, m. Default Lee et al.'s 0.25 D^0.7, D the crater's diameter in metres. */
  readonly largest?: number;
  /** alpha, the exponent of the mass finer than a size, 0.1 to 1. Default 0.4 (Gault, Shoemaker and Moore). */
  readonly massExponent?: number;
  /** Blocks' density, kg/m^3. Default the ground's. */
  readonly density?: number;
  /**
   * The share of fragments of the largest block's size thrown as coherent missiles, 0 to 1: blocks that strike as one
   * and dig a secondary. Smaller fragments stay coherent less often, as (l / B)^`coherentExponent`. Default
   * {@link COHERENT_SHARE}, fitted to Sedan. 1 with an exponent of 0 throws every fragment of Gault, Shoemaker and
   * Moore's sizes.
   */
  readonly coherent?: number;
  /** How fast coherence falls with size, beta in (l / B)^beta, 0 to 6. Default {@link COHERENT_EXPONENT}, fitted to Sedan. */
  readonly coherentExponent?: number;
  /**
   * The farthest a block lands from the crater's centre, in crater radii, above 1. Default {@link THROW_REACH}, Sedan's:
   * no block leaves faster than lands it there.
   */
  readonly reach?: number;
  /** Most blocks to throw, 1 to 1,000,000; more is refused (raise `smallest`). Default 200,000. */
  readonly limit?: number;
  /** Seed of the sizes, speeds and directions, a whole number 0 to 2^32 - 1. Default 1. */
  readonly seed?: number;
  readonly gravity?: number;
}

/** A block leaving the crater at 45 degrees. */
export interface EjectaBlock {
  /** Its size and mass, m and kg. */
  readonly diameter: number;
  readonly mass: number;
  /** Its launch speed, m/s, and direction about the vertical, radians from +X toward +Z. */
  readonly speed: number;
  readonly azimuth: number;
  /** How far from the crater's centre it leaves, m. */
  readonly from: number;
}

/** Where a block comes down. */
export interface BlockLanding {
  /** World [x, z], m, and the ground's height there, m. */
  readonly at: readonly [number, number];
  readonly height: number;
  /** Seconds after launch, the speed it strikes at, m/s, and the strike's angle off the vertical, radians. */
  readonly time: number;
  readonly speed: number;
  readonly angle: number;
}

/**
 * The coherent missiles Sedan threw. Nordyke and Williamson (PNE-242F, 1965, section 6.2, read): besides the ejecta thrown
 * "as a more or less homogeneous mass", agglomerated masses of alluvium flew farther and dug "many hundred" impact
 * craters, the farthest 2,140 m out, the largest 40 to 60 m across, each 2 to 4 times its missile. A fragment of size l
 * among Gault, Shoemaker and Moore's sizes up to Lee et al.'s largest B stays coherent with the chance
 * COHERENT_SHARE (l / B)^COHERENT_EXPONENT. Both are fitted to Sedan (crater-secondaries.test.js), each secondary dug by
 * lowSpeedCrater on dry sand: the exponent so its secondaries of 2 m and up are, at the median, 2 sqrt 2 times their
 * missiles (the geometric middle of the measured 2 to 4; their middle half then spans 2.0 to 4.0), the share so they
 * number 500, read as "many hundred" counted down to 2 m across.
 */
export const COHERENT_SHARE = 0.0646;
export const COHERENT_EXPONENT = 1.95;
/**
 * The farthest a block lands from its crater's centre, in crater radii: Sedan's farthest impact craters, 2,140 m from
 * ground zero (Nordyke and Williamson 1965, section 6.2) over its 185.3 m apparent radius. Fitted to Sedan.
 */
export const THROW_REACH = 2140 / 185.3;

/**
 * The blocks of `smallest` m and up that the crater `crater` throws from `ground`: the ground's ejected share of the
 * crater's mass in Gault, Shoemaker and Moore's sizes up to Lee et al.'s largest block, each launched at 45 degrees by the
 * point-source law. Deterministic in its seed.
 * @throws MargoError for an option out of range, or more blocks than `limit`.
 * @example
 * const fauld = craterSize(1.67e13, 35, CRATER_GROUNDS.wetSoftRock);
 * const blocks = ejectaBlocks(fauld, CRATER_GROUNDS.wetSoftRock, { smallest: 3 }); // 50 coherent missiles, up to 11.0 m
 */
export function ejectaBlocks(
  crater: CraterSize,
  ground: CraterGround,
  options: EjectaBlockOptions = {},
): EjectaBlock[] {
  const gravity = options.gravity ?? 9.80665,
    density = options.density ?? ground.density,
    alpha = options.massExponent ?? 0.4,
    smallest = options.smallest ?? 1,
    limit = options.limit ?? 200000,
    coherent = options.coherent ?? COHERENT_SHARE,
    beta = options.coherentExponent ?? COHERENT_EXPONENT,
    reach = options.reach ?? THROW_REACH,
    seed = options.seed ?? 1,
    R = crater?.radius;
  if (!(R >= 0 && Number.isFinite(R) && crater.volume >= 0))
    throw craterError(`ejectaBlocks needs a crater from craterSize (got radius ${R}); pass one.`);
  const largest = options.largest ?? 0.25 * pow(2 * R, 0.7);
  for (const [name, ok, value] of [
    ['smallest', smallest > 0 && Number.isFinite(smallest), smallest],
    ['largest', largest > 0 && Number.isFinite(largest), largest],
    ['massExponent', alpha >= 0.1 && alpha <= 1, alpha],
    ['coherent', coherent >= 0 && coherent <= 1, coherent],
    ['coherentExponent', beta >= 0 && beta <= 6, beta],
    ['reach', reach > 1 && Number.isFinite(reach), reach],
    ['density', density > 0 && Number.isFinite(density), density],
    ['limit', Number.isInteger(limit) && limit >= 1 && limit <= 1000000, limit],
    ['seed', Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, seed],
    ['gravity', gravity > 0 && Number.isFinite(gravity), gravity],
  ] as const)
    if (!ok)
      throw craterError(
        `ejectaBlocks ${name} is out of range (got ${value}): smallest and largest above 0 m, massExponent 0.1 to 1, coherent 0 to 1, coherentExponent 0 to 6, reach above 1, density and gravity above 0, limit a whole number 1 to 1,000,000, seed a whole number 0 to 2^32 - 1.`,
      );
  if (R === 0 || crater.volume === 0 || smallest >= largest) return [];
  // The coherent blocks: dN/dl = K (3 - alpha) l^(alpha - 4) thinned by coherent (l / B)^beta, so l^(e - 1), e = alpha - 3
  // + beta, between the smallest and the largest.
  const ejected = (ground.ejected ?? 0.6) * craterBudget(crater, ground).base * ground.density,
    e = alpha - 3 + beta,
    scale = (6 * ejected * alpha * coherent) / (Math.PI * density * pow(largest, alpha + beta)),
    flat = Math.abs(e) < 1e-9,
    count = Math.round(scale * (flat ? ln(largest / smallest) : (pow(largest, e) - pow(smallest, e)) / e));
  if (count > limit)
    throw craterError(
      `This crater throws ${count} blocks of ${smallest} m and up, past the limit of ${limit}; raise smallest or limit.`,
    );
  const random = new RandomStream(seed, 0x45415236),
    rim = (ground.launch ?? EJECTA_LAUNCH) * Math.sqrt(gravity * R),
    vent = ventShare(ground, reach),
    a = flat ? ln(smallest) : pow(smallest, e),
    b = flat ? ln(largest) : pow(largest, e),
    blocks: EjectaBlock[] = [];
  for (let i = 0; i < count; i++) {
    // The size by the inverse of the number above it, between smallest and largest.
    const draw = a - random.uniform(0, i, 0) * (a - b),
      diameter = flat ? exp(draw) : pow(draw, 1 / e),
      // The share of the thrown ejecta faster: (0, 1], 1 at the rim, launched from outside the vent (ventShare: the mound
      // inside it falls back and throws nothing); the speed from it, held to spallation's v_rim B / l (at 45 degrees on
      // the flat a block leaving at v from x lands at x + v^2 / g, within the reach).
      share = 1 - random.uniform(0, i, 1),
      from = R * pow(vent + share * (1 - vent), 1 / 3),
      speed = Math.min(ejectaSpeed(from, R, ground, gravity), (rim * largest) / diameter);
    blocks.push({
      diameter,
      mass: (density * Math.PI * diameter * diameter * diameter) / 6,
      speed,
      azimuth: 2 * Math.PI * random.uniform(0, i, 2),
      from,
    });
  }
  return blocks;
}

/** Seconds a landing search steps along the flight before it bisects. */
const LANDING_STEP = 0.05;

/**
 * Where `block`, thrown from the crater centred at `centre` ([x, z]), comes down on the ground `height(x, z)`: its 45 degree
 * flight under `gravity` from the ground at its launch point, stepped and then bisected to the ground. A flight that has
 * not come down within `horizon` s lands at its last point.
 * @throws MargoError for a centre, gravity or horizon it cannot use.
 */
export function blockLanding(
  block: EjectaBlock,
  centre: readonly [number, number],
  height: (x: number, z: number) => number,
  gravity = 9.80665,
  horizon = 120,
): BlockLanding {
  if (!(centre && Number.isFinite(centre[0]) && Number.isFinite(centre[1])) || !(gravity > 0) || !(horizon > 0))
    throw craterError(`blockLanding needs a finite [x, z] centre and gravity and horizon above 0; pass them.`);
  const dx = cos(block.azimuth),
    dz = sin(block.azimuth),
    x0 = centre[0] + block.from * dx,
    z0 = centre[1] + block.from * dz,
    y0 = height(x0, z0),
    h = block.speed * Math.SQRT1_2,
    at = (t: number): [number, number, number] => [
      x0 + h * t * dx,
      y0 + h * t - 0.5 * gravity * t * t,
      z0 + h * t * dz,
    ],
    above = (t: number) => {
      const p = at(t);
      return p[1] - height(p[0], p[2]);
    };
  // Past the top of the flight, step until it is below the ground, then bisect.
  let t0 = h / gravity,
    t1 = t0;
  while (t1 < horizon && above(t1) > 0) {
    t0 = t1;
    t1 += LANDING_STEP;
  }
  if (t1 >= horizon) t1 = horizon;
  else
    for (let k = 0; k < 40; k++) {
      const m = 0.5 * (t0 + t1);
      if (above(m) > 0) t0 = m;
      else t1 = m;
    }
  const p = at(t1),
    vy = h - gravity * t1;
  return {
    at: [p[0], p[2]],
    height: height(p[0], p[2]),
    time: t1,
    speed: Math.sqrt(h * h + vy * vy),
    angle: atan2(h, -vy),
  };
}
