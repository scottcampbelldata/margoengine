// The crater a slow body digs in soil (EARTH-06, secondaries), from its size, density and speed and the ground
// (docs/clean-room.md):
// - J. S. Uehara, M. A. Ambroso, R. P. Ojha and D. J. Durian, "Low-speed impact craters in loose granular media", Phys.
//   Rev. Lett. 90, 194301, 2003 (arXiv cond-mat/0301549, read), eqs 2 and 3: a ball of diameter D_b and density rho_b
//   dropped from a height H into a granular bed of bulk density rho_g and angle of repose theta_r (mu = tan theta_r) digs
//   a crater D_c = 0.92 [rho_b / (rho_g mu^2)]^(1/4) D_b^(3/4) H^(1/4) across and d = 0.16 [rho_b / (rho_g mu^2)]^(1/2)
//   D_b^(2/3) H^(1/3) deep. The diameter is energy scaling (point-source scaling's mu = 2/3), measured for balls up to
//   4 g/cm^3 (denser ones break the diameter law) at speeds below about 4.4 m/s.
// - Applied here to the blocks a crater throws, landing at tens of metres a second: point-source scaling (impact.ts)
//   leaves its data below 1 km/s and there gives a pit narrower than its block. Every such strike is far below the
//   ground's sound speed, the regime energy scaling holds in. H is the normal part of the strike's speed as a fall,
//   (v cos theta)^2 / (2 g), as impact.ts takes the normal part. Field check, held out: Sedan's secondaries were 2 to 4
//   times their missiles (Nordyke and Williamson 1965), and the law gives that at Sedan's landing speeds.
import { cos, pow, sin } from '@margoengine/math/pinned';
import { craterError } from './errors.js';

/** A ground for slow strikes: its bulk density and angle of repose. */
export interface LowSpeedGround {
  /** Bulk density, kg/m^3. */
  readonly density: number;
  /** Angle of repose, radians: its tangent is the grain-to-grain friction Uehara et al. scale with. */
  readonly repose: number;
}

/**
 * Grounds for slow strikes. `drySand` is Uehara et al.'s own beach sand (Table I: 1.59 g/cm^3, repose 38 degrees);
 * `wetClay` is wet clay shale, its density as IMPACT_GROUNDS.wetSoil and its repose the 25 to 26 degree final wall of
 * Pre-Gondola I Bravo's crater in Bearpaw clay shale (R. Fleming et al. 1970, Fig. 2, read).
 */
export const LOW_SPEED_GROUNDS: Readonly<Record<'drySand' | 'wetClay', LowSpeedGround>> = Object.freeze({
  drySand: Object.freeze({ density: 1590, repose: (38 * Math.PI) / 180 }),
  wetClay: Object.freeze({ density: 2100, repose: (25.5 * Math.PI) / 180 }),
});

/** A slow strike's crater: its radius and depth, m, its volume, m^3 (a paraboloid's), and its forming time, s. */
export interface LowSpeedCrater {
  readonly radius: number;
  readonly depth: number;
  readonly volume: number;
  /** 0.8 sqrt(V^(1/3) / g), the forming time impact.ts gives (Holsapple 2022, eq 4). */
  readonly formation: number;
}

/**
 * The crater a block of `diameter` m and density `density` kg/m^3 digs striking `ground` at `speed` m/s, `angle` radians
 * off the vertical, under gravity `gravity` (Uehara et al. 2003). A strike along the ground digs none.
 * @throws MargoError for a size, speed or gravity not above 0, a density not above 0 or above 4,000 kg/m^3 (where the
 * diameter law was measured to fail), an angle outside 0 to pi or a ground out of range.
 * @example
 * const pit = lowSpeedCrater(2, 2100, 40, 0.6, LOW_SPEED_GROUNDS.wetClay); // a 2 m block at 40 m/s: about 9 m across
 */
export function lowSpeedCrater(
  diameter: number,
  density: number,
  speed: number,
  angle: number,
  ground: LowSpeedGround,
  gravity = 9.80665,
): LowSpeedCrater {
  if (
    !(diameter > 0 && Number.isFinite(diameter)) ||
    !(speed > 0 && Number.isFinite(speed)) ||
    !(gravity > 0 && Number.isFinite(gravity))
  )
    throw craterError(
      `A slow strike needs a size, speed and gravity above 0 (got ${diameter} m, ${speed} m/s, ${gravity} m/s^2); pass them.`,
    );
  if (!(density > 0 && density <= 4000) || !(angle >= 0 && angle <= Math.PI))
    throw craterError(
      `A slow strike's density is above 0 and at most 4,000 kg/m^3 and its angle 0 to pi off the vertical (got ${density} kg/m^3, ${angle}); use impactCrater for denser bodies.`,
    );
  if (!(ground?.density > 0 && Number.isFinite(ground.density)) || !(ground.repose > 0 && ground.repose < Math.PI / 2))
    throw craterError(
      `A slow strike's ground needs a density above 0 and a repose angle between 0 and pi/2 (got ${ground?.density}, ${ground?.repose}); use LOW_SPEED_GROUNDS.`,
    );
  const normal = speed * cos(angle);
  if (!(normal > 1e-9 * speed)) return { radius: 0, depth: 0, volume: 0, formation: 0 };
  const friction = sin(ground.repose) / cos(ground.repose),
    ratio = density / (ground.density * friction * friction),
    fall = (normal * normal) / (2 * gravity),
    across = 0.92 * pow(ratio, 0.25) * pow(diameter, 0.75) * pow(fall, 0.25),
    depth = 0.16 * Math.sqrt(ratio) * pow(diameter, 2 / 3) * pow(fall, 1 / 3),
    radius = across / 2,
    volume = (Math.PI * radius * radius * depth) / 2;
  return { radius, depth, volume, formation: 0.8 * Math.sqrt(pow(volume, 1 / 3) / gravity) };
}
