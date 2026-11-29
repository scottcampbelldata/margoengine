// Shot-to-shot dispersion (BREAK-04): no two rounds leave a gun alike. Each leaves at its own muzzle speed and along
// its own line, off the line of fire by its jump, and the group a gun throws is the spread of the two.
//
// A jump test splits a round's jump into the gun's motion at the muzzle (pointing angle, crossing velocity), the
// shot's centre-of-gravity jump and its aerodynamic jump (the integrated lift of its yawing as it leaves); summed, they
// are the total jump, an angle that does not change with distance, so the hole in a target is the line of fire turned
// by the total jump and then flown. Here a round's launch velocity is the aimed one turned right by a horizontal angle
// and up by a vertical one, each normal with the measured total-jump standard deviation, and scaled to a muzzle speed
// normal about the aimed speed with the measured spread; the flight (flight.ts) then carries each, so the
// muzzle-velocity spread opens the group downward at long range as the drop grows.
//
// Each draw is Philox (math/random) keyed by the seed and counted by the round's number, so round n of seed s is the
// same round whatever else is fired, in any order, on any thread, after a restore: a film places a round by its
// number. Normals by the Box-Muller transform (G. E. P. Box and M. E. Muller, "A note on the generation of random
// normal deviates", Ann. Math. Statist. 29 (2), 1958, 610-611).
//
// Source of the measured spreads (docs/clean-room.md, "Ballistics"): I. Celmins, "Accuracy and Jump Measurements of the
// 5.56-mm M855 Cartridge", ARL-TR-5540, US Army Research Laboratory, 2011 (DTIC ADA542434): 40 rounds in the
// Aerodynamics Experimental Facility, launch velocity 859.4 m/s with a standard deviation of 5.7 m/s (p. 9), and the
// total jump's horizontal and vertical standard deviations of each 10-round group (Table 3).
import { cos, ln, sin } from '@margoengine/math/pinned';
import { RandomStream, solverNumber } from '@margoengine/math/random';
import { ballisticsError } from './errors.js';

type Vec3 = readonly [number, number, number];

/** How a gun's rounds spread, as standard deviations of one round from the aimed one. */
export interface Dispersion {
  /** Muzzle speed, m/s, 0 up to a tenth of the aimed speed (default 0). */
  readonly speed?: number;
  /** Horizontal jump, rad, 0 to 0.1 (default 0). */
  readonly horizontal?: number;
  /** Vertical jump, rad, 0 to 0.1 (default 0). */
  readonly vertical?: number;
}

/**
 * M855 from an M4 carbine, barrel no. 1 with its compensator, on a test stand (Celmins 2011, Table 3 total jump:
 * 0.305 and 0.240 mrad; launch velocity spread 5.7 m/s over 40 rounds). Ten rounds measure each jump spread, so each
 * is known to about a quarter.
 */
export const M855_M4: Dispersion = { speed: 5.7, horizontal: 0.305e-3, vertical: 0.24e-3 };

/** M855 from a Mann (fixed, heavy test) barrel (Celmins 2011, Table 3 total jump: 0.269 and 0.188 mrad; 5.7 m/s). */
export const M855_TEST_BARREL: Dispersion = { speed: 5.7, horizontal: 0.269e-3, vertical: 0.188e-3 };

const STREAM = /* @__PURE__ */ solverNumber('ballistics/dispersion');
const uv: [number, number] = [0, 0];

/**
 * Round `round` (a whole number, 0 to 2^53) of seed `seed` (0 to 2^32 - 1): the aimed `velocity` (an `aim()` result's
 * velocity, say) turned by its jump and scaled to its muzzle speed, written into `out`. Right is velocity x +y, so a
 * shot straight up or down takes +x as its right. The same seed and round always give the same velocity.
 * @throws MargoError (`unsupported`) for a bad velocity, spread, seed or round.
 */
export function disperse(
  velocity: Vec3,
  dispersion: Dispersion,
  seed: number,
  round: number,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  const [vx, vy, vz] = velocity ?? [];
  const speed = Math.sqrt(vx! * vx! + vy! * vy! + vz! * vz!);
  if (!(Number.isFinite(speed) && speed > 0))
    throw ballisticsError('A dispersed shot needs a finite velocity with a length; pass the aimed velocity, m/s.');
  const sSpeed = dispersion?.speed ?? 0,
    sH = dispersion?.horizontal ?? 0,
    sV = dispersion?.vertical ?? 0;
  if (!(sSpeed >= 0 && sSpeed <= speed / 10))
    throw ballisticsError(
      `A dispersion's speed spread is ${sSpeed} m/s; pass 0 to ${speed / 10} (a tenth of the speed).`,
    );
  if (!(sH >= 0 && sH <= 0.1 && sV >= 0 && sV <= 0.1))
    throw ballisticsError(`A dispersion's jump spreads are ${sH} and ${sV} rad; pass 0 to 0.1 each.`);
  if (!(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff))
    throw ballisticsError(`A dispersion's seed is ${seed}; pass a whole number from 0 to 4294967295.`);
  if (!(Number.isSafeInteger(round) && round >= 0))
    throw ballisticsError(`A dispersed round's number is ${round}; pass a whole number from 0 to 2^53.`);
  const random = new RandomStream(seed, STREAM);
  // Two Box-Muller pairs: horizontal, vertical, speed (the fourth normal is unused).
  random.unitF64(round, 0, 0, uv);
  let r = Math.sqrt(-2 * ln(1 - uv[0])),
    t = 2 * Math.PI * uv[1];
  const h = sH * r * cos(t),
    v = sV * r * sin(t);
  random.unitF64(round, 0, 1, uv);
  r = Math.sqrt(-2 * ln(1 - uv[0]));
  t = 2 * Math.PI * uv[1];
  const s = speed + sSpeed * r * cos(t);
  // The shot's frame: forward d, right = d x +y (or +x straight up or down), up = right x d.
  const dx = vx! / speed,
    dy = vy! / speed,
    dz = vz! / speed;
  let rx = -dz,
    rz = dx;
  const rl = Math.sqrt(rx * rx + rz * rz);
  if (rl < 1e-9) {
    rx = 1;
    rz = 0;
  } else {
    rx /= rl;
    rz /= rl;
  }
  // up = right x d with right = (rx, 0, rz).
  const ux = -rz * dy,
    uy = rz * dx - rx * dz,
    uz = rx * dy;
  const ch = cos(h),
    sh = sin(h),
    cv = cos(v),
    sv = sin(v);
  out[0] = s * (cv * (ch * dx + sh * rx) + sv * ux);
  out[1] = s * (cv * ch * dy + sv * uy);
  out[2] = s * (cv * (ch * dz + sh * rz) + sv * uz);
  return out;
}
