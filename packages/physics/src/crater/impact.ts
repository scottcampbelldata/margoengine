// The crater a body striking the ground digs (EARTH-06, impacts), from its mass, speed and angle and the ground
// (docs/clean-room.md):
// - The scale: Holsapple's point-source scaling for impacts (K. A. Holsapple, "IMPACTS! A program to calculate the effects
//   of a hypervelocity impact into a Solar System body", arXiv 2203.07476, 2022, eq 3, read):
//   pi_V = K1 {pi_2 (rho / delta)^((6 nu - 2 - mu) / (3 mu)) + [K2 pi_3 (rho / delta)^((6 nu - 2) / (3 mu))]^((2 + mu) / 2)}^(-3 mu / (2 + mu)),
//   pi_V = rho V / m, pi_2 = g a / U^2, pi_3 = Y / (rho U^2), a the striker's radius and U the normal part of its speed
//   (U cos theta for a strike theta off the vertical, as the paper's program takes it). The gravity term rules large
//   strikes, the strength term small ones.
// - The constants: its Table 1 (K1, K2, mu, nu, the cratering strength Y at lab scale, the ground's density), and for rock
//   the strength falling with the crater's size as Y = Y0 (10 cm / D)^(1/4) (its section 2: flaws of every size; n = 4 for
//   shear-dominated craters), solved by iteration as the program does. Soils and sands keep their strength at every size.
// - The bowl: R = Kr V^(1/3) and depth Kd V^(1/3) (its Table 2), the rim at 1.3 R, the ejecta 80 percent of the bowl's
//   volume, and the time to form 0.8 sqrt(V^(1/3) / g) (its eq 4, after Schmidt and Housen 1987).
// The paper warns its data thin out below 1 km/s, where the point-source picture is less sure; the Fauld secondaries
// (struck at tens of m/s) are checked against Fielder and Guest's measured craters instead (crater.test.js).
import { cos, pow } from '@margoengine/math/pinned';
import { craterError } from './errors.js';

/** A ground's constants for strikes (Holsapple 2022, Tables 1 and 2). */
export interface ImpactGround {
  /** Bulk density, kg/m^3. */
  readonly density: number;
  /** K1, the coupling constant: the crater's size in both regimes. */
  readonly k1: number;
  /** K2, where strength gives way to gravity (0: no strength regime). */
  readonly k2: number;
  /** mu, the coupling exponent (0.4 for porous soils and sands, 0.55 for wet soils and rock). */
  readonly mu: number;
  /** nu, the density exponent (1/3). */
  readonly nu: number;
  /** The cratering strength Y at lab scale (a 10 cm crater), Pa. */
  readonly strength: number;
  /** Whether the strength falls with the crater's size, as rock's does (Y0 (10 cm / D)^(1/4)). */
  readonly flawed: boolean;
  /** The bowl's radius and depth over V^(1/3). */
  readonly kr: number;
  readonly kd: number;
}

/**
 * Holsapple's Table 1 (Y from its dyn/cm^2, density from g/cm^3) with Table 2's bowl shapes: dry sand's shallow bowl
 * (Kr 1.4, Kd 0.35), cohesive soils' and rock's deeper one (1.1, 0.6).
 */
export const IMPACT_GROUNDS: Readonly<
  Record<'drySand' | 'drySoil' | 'wetSoil' | 'softRock' | 'hardRock', ImpactGround>
> = Object.freeze({
  drySand: { density: 1700, k1: 0.15, k2: 0, mu: 0.4, nu: 0.33, strength: 0, flawed: false, kr: 1.4, kd: 0.35 },
  drySoil: { density: 1700, k1: 0.15, k2: 1, mu: 0.4, nu: 0.33, strength: 3e5, flawed: false, kr: 1.1, kd: 0.6 },
  wetSoil: { density: 2100, k1: 0.065, k2: 1, mu: 0.55, nu: 0.33, strength: 3.5e5, flawed: false, kr: 1.1, kd: 0.6 },
  softRock: { density: 2300, k1: 0.04, k2: 1, mu: 0.55, nu: 0.33, strength: 1.3e6, flawed: true, kr: 1.1, kd: 0.6 },
  hardRock: { density: 3000, k1: 0.06, k2: 1, mu: 0.55, nu: 0.33, strength: 1.44e7, flawed: true, kr: 1.1, kd: 0.6 },
});

/** The crater a strike digs. */
export interface ImpactCrater {
  /** The bowl's radius at the original surface, m: Kr V^(1/3). */
  readonly radius: number;
  /** The bowl's depth below the original surface, m: Kd V^(1/3). */
  readonly depth: number;
  /** The rim's radius, m: 1.3 of the bowl's. */
  readonly rim: number;
  /** The bowl's volume, m^3. */
  readonly volume: number;
  /** The ejecta's volume, m^3: 80 percent of the bowl's. */
  readonly ejecta: number;
  /** Seconds the crater takes to form: 0.8 sqrt(V^(1/3) / g). */
  readonly formation: number;
  /** The cratering strength that applied, Pa (rock's falls with the crater's size). */
  readonly strength: number;
  /** 'strength' when the strength term is the larger, else 'gravity'. */
  readonly regime: 'strength' | 'gravity';
}

/** Iterations of rock's size-dependent strength: the crater's diameter settles to 1e-9 well inside it. */
const STRENGTH_PASSES = 40;

/**
 * The crater a body of `mass` kg and density `density` kg/m^3 digs striking `ground` at `speed` m/s, `angle` radians off the
 * vertical (0 straight down), under gravity `gravity` m/s^2. A strike along the ground (angle pi/2 or more) digs none.
 * @throws MargoError for a mass, speed or density not above 0, an angle outside 0 to pi, or a ground out of range.
 * @example
 * const pit = impactCrater(2000, 40, 0.6, IMPACT_GROUNDS.wetSoil); // a 2 t block at 40 m/s: a pit about 1.4 m across
 */
export function impactCrater(
  mass: number,
  speed: number,
  angle: number,
  ground: ImpactGround,
  density = 2300,
  gravity = 9.80665,
): ImpactCrater {
  if (!(mass > 0 && Number.isFinite(mass)) || !(speed > 0 && Number.isFinite(speed)))
    throw craterError(`A strike needs a mass and a speed above 0 (got ${mass} kg, ${speed} m/s); pass them.`);
  if (!(angle >= 0 && angle <= Math.PI) || !(density > 0 && Number.isFinite(density)) || !(gravity > 0))
    throw craterError(
      `A strike's angle is 0 to pi radians off the vertical, its density and gravity above 0 (got ${angle}, ${density}, ${gravity}); pass them so.`,
    );
  checkImpactGround(ground);
  const none: ImpactCrater = {
    radius: 0,
    depth: 0,
    rim: 0,
    volume: 0,
    ejecta: 0,
    formation: 0,
    strength: ground.strength,
    regime: 'strength',
  };
  const normal = speed * cos(angle);
  if (!(normal > 1e-9 * speed)) return none;
  const { density: rho, k1, k2, mu, nu, flawed, kr, kd } = ground,
    ratio = rho / density,
    a = pow((3 * mass) / (4 * Math.PI * density), 1 / 3),
    gravityTerm = ((gravity * a) / (normal * normal)) * pow(ratio, (6 * nu - 2 - mu) / (3 * mu)),
    alpha = (-3 * mu) / (2 + mu);
  const volumeAt = (strength: number) => {
    const strengthTerm =
      k2 > 0 && strength > 0
        ? pow(k2 * (strength / (rho * normal * normal)) * pow(ratio, (6 * nu - 2) / (3 * mu)), (2 + mu) / 2)
        : 0;
    return { volume: (k1 * pow(gravityTerm + strengthTerm, alpha) * mass) / rho, strengthTerm };
  };
  let strength = ground.strength,
    { volume, strengthTerm } = volumeAt(strength);
  if (flawed && strength > 0)
    for (let i = 0; i < STRENGTH_PASSES; i++) {
      // Y = Y0 (0.1 m / D)^(1/4), D the bowl's diameter; above 10 cm only (a lab crater keeps its lab strength).
      const diameter = 2 * kr * pow(volume, 1 / 3);
      const next = diameter > 0.1 ? ground.strength * pow(0.1 / diameter, 0.25) : ground.strength;
      if (Math.abs(next - strength) <= 1e-12 * ground.strength) break;
      strength = next;
      ({ volume, strengthTerm } = volumeAt(strength));
    }
  const side = pow(volume, 1 / 3);
  return {
    radius: kr * side,
    depth: kd * side,
    rim: 1.3 * kr * side,
    volume,
    ejecta: 0.8 * volume,
    formation: 0.8 * Math.sqrt(side / gravity),
    strength,
    regime: strengthTerm > gravityTerm ? 'strength' : 'gravity',
  };
}

/** Checks a strike's ground, naming the first fault. */
export function checkImpactGround(ground: ImpactGround): void {
  const g = ground ?? ({} as ImpactGround);
  for (const [name, value, ok] of [
    ['density', g.density, g.density > 0],
    ['k1', g.k1, g.k1 > 0],
    ['k2', g.k2, g.k2 >= 0],
    ['mu', g.mu, g.mu > 0 && g.mu < 1],
    ['nu', g.nu, g.nu > 0 && g.nu < 1],
    ['strength', g.strength, g.strength >= 0],
    ['kr', g.kr, g.kr > 0],
    ['kd', g.kd, g.kd > 0],
  ] as const)
    if (!(ok && Number.isFinite(value)))
      throw craterError(
        `A strike's ground ${name} is out of range (got ${value}): density, k1, kr and kd above 0, k2 and strength 0 or more, mu and nu between 0 and 1. Use IMPACT_GROUNDS or constants fitted to your ground.`,
      );
}
