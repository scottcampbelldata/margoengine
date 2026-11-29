// A ball glancing off water or ground (BREAK-05): does it bound, and with what speed and angle.
//
// Sources (docs/clean-room.md, "Ballistics"):
// - G. Birkhoff, G. D. Birnbaum and others, "Ricochet off water", Applied Mathematics Panel memorandum 42.4M, 1944,
//   as W. Johnson and S. R. Reid restate and test it ("Ricochet of spheres off water", J. Mech. Eng. Sci. 17(2),
//   71-81, 1975; known through I. M. Hutchings' restatement of 1976): the water's surface is taken as undisturbed,
//   and each wetted element of the ball that moves into the water at normal speed u meets a pressure rho u^2 / 2.
//   A ball of specific gravity sigma then ricochets below a critical angle of 18 degrees / sqrt(sigma).
// - Didion's resistance of a solid medium (penetration.ts): pi R^2 (a + b v^2) on a ball buried to its great circle.
//   The same element pressure, a + 2 b u^2 on each element moving into the medium, gives exactly that resistance
//   on a buried ball (the integral of u^3 over a hemisphere is half the great circle's), so ground is ricocheted
//   off by the same integral with the medium's two constants; water is a medium of no strength and b = rho / 4.
// The element pressure is integrated over the wetted cap by the midpoint rule and the ball is stepped through the
// surface by the midpoint method, in steps of a fiftieth of its radius at most.
// A plank is the same integral over the part of the ball between its two faces (`thickness`): past the far face
// nothing presses, so a ball leaving by it is turned toward that face's normal, as one entering is turned from it.
import { atan2, cos, sin } from '@margoengine/math/pinned';
import { ballisticsError } from './errors.js';
import type { Shot } from './flight.js';
import type { Medium } from './penetration.js';

/** Fresh water as a surface to ricochet off: no strength, and a quarter of its density (Birkhoff's rho u^2 / 2). */
export const WATER: Medium = { name: 'water', strength: 0, inertia: 250 };
/** Sea water (1,025 kg/m^3). */
export const SEA_WATER: Medium = { name: 'sea water', strength: 0, inertia: 256.25 };

/** What a ball did at a surface. */
export interface Ricochet {
  /** `ricochet`: it came back out; `buried`: it did not (it went under water, or stayed in the ground). */
  readonly kind: 'ricochet' | 'buried';
  /** Its speed on leaving, m/s; under water, its speed as it went wholly under and down; 0 if it stopped in ground. */
  readonly speed: number;
  /** The angle of its path above the surface on leaving, rad (below 0 under water or through a plank; 0 if it stopped). */
  readonly angle: number;
  /** How far below the surface the ball's lowest point went, m. */
  readonly depth: number;
  /** How far it went along the surface while it touched, m. */
  readonly travel: number;
  /** How long it touched, s. */
  readonly time: number;
  /** Steps taken: the work count. */
  readonly steps: number;
}

/** What a ball did at a plank: as a {@link Ricochet}, or `through` when it left by the far face. */
export interface Passage extends Omit<Ricochet, 'kind'> {
  /** `ricochet`: back out of the near face; `buried`: it stayed in the plank; `through`: out of the far face. */
  readonly kind: Ricochet['kind'] | 'through';
}

// Midpoint-rule rings over the wetted cap and points round half of each ring (the other half mirrors it).
const RINGS = 16,
  SPOKES = 16,
  MOST_STEPS = 200000;
const COS = /* @__PURE__ */ Float64Array.from({ length: SPOKES }, (_, i) => cos(((i + 0.5) * Math.PI) / SPOKES));
const force = new Float64Array(2);

// The medium's force on a ball of radius r whose centre is y above the surface and moves at (vx, vy), over its mass.
function push(a: number, b2: number, r: number, y: number, vx: number, vy: number, perMass: number, t: number): void {
  // Wetted: the band whose points y - r u lie below the surface and above the far face (t below it), u the cosine
  // of the angle from the lowest point.
  const lo = Math.max(y / r, -1),
    hi = Math.min((y + t) / r, 1);
  let fx = 0,
    fy = 0;
  if (lo < hi) {
    const du = (hi - lo) / RINGS;
    for (let i = 0; i < RINGS; i++) {
      const u = lo + (i + 0.5) * du,
        s = Math.sqrt(1 - u * u);
      for (let j = 0; j < SPOKES; j++) {
        // The element's outward normal is (s cos phi, -u, s sin phi); it meets the medium only when moving into it.
        const into = vx * s * COS[j]! - vy * u;
        if (into > 0) {
          const p = a + b2 * into * into;
          fx -= p * s * COS[j]!;
          fy += p * u;
        }
      }
    }
    const area = ((2 * r * r * du * Math.PI) / SPOKES) * perMass;
    fx *= area;
    fy *= area;
  }
  force[0] = fx;
  force[1] = fy;
}

/**
 * A ball striking a level surface at `speed` (m/s, above 0 to 1000) and `angle` below it (rad, above 0 to pi / 2):
 * whether it bounds off, and how. The surface is `WATER`, `SEA_WATER` or any `Medium` (ground, timber); `gravity`
 * is the pull into the surface, m/s^2 (default 9.80665, 0 to 100). No spin, no splash or crater lip, and the
 * surface stays level under the ball.
 */
export function ricochet(surface: Medium, shot: Shot, speed: number, angle: number, gravity = 9.80665): Ricochet {
  return glance(surface, shot, speed, angle, gravity, Number.POSITIVE_INFINITY) as Ricochet;
}

/**
 * A ball striking a plank `thickness` metres thick (above 0) at `speed` and `angle` below its face, as
 * {@link ricochet}: it bounds off the near face, stays in the plank, or goes `through`, turned by the two faces (from
 * the near face's normal going in, toward the far face's coming out). `gravity` is the pull into the face (default 0:
 * a wall). The speed it gives a ball that goes through is within a few parts in a hundred of `residualSpeed` along
 * the straight line, which is the law the Metz firings measured: take the speed from that and the turn from this.
 */
export function passage(
  target: Medium,
  shot: Shot,
  speed: number,
  angle: number,
  thickness: number,
  gravity = 0,
): Passage {
  if (!(thickness > 0)) throw ballisticsError(`A plank's thickness is ${thickness}; pass metres above 0.`);
  return glance(target, shot, speed, angle, gravity, thickness);
}

function glance(
  surface: Medium,
  shot: Shot,
  speed: number,
  angle: number,
  gravity: number,
  thickness: number,
): Passage {
  const { mass, diameter } = shot;
  if (!(mass > 0 && mass <= 1e6)) throw ballisticsError(`A shot's mass is ${mass}; pass kilograms above 0, up to 1e6.`);
  if (!(diameter > 0 && diameter <= 10))
    throw ballisticsError(`A shot's diameter is ${diameter}; pass metres above 0, up to 10.`);
  if (!(speed > 0 && speed <= 1000))
    throw ballisticsError(`A striking speed is ${speed}; pass m/s above 0, up to 1000.`);
  if (!(angle > 0 && angle <= Math.PI / 2))
    throw ballisticsError(`A striking angle is ${angle}; pass radians below the surface, above 0 and up to pi / 2.`);
  if (!(gravity >= 0 && gravity <= 100)) throw ballisticsError(`Gravity is ${gravity}; pass m/s^2 from 0 to 100.`);
  const r = diameter / 2,
    a = surface.strength,
    b2 = 2 * surface.inertia,
    perMass = 1 / mass;
  let x = 0,
    y = r,
    vx = speed * cos(angle),
    vy = -speed * sin(angle),
    t = 0,
    low = r,
    steps = 0,
    kind: Passage['kind'] = 'buried';
  for (; steps < MOST_STEPS; steps++) {
    const v = Math.sqrt(vx * vx + vy * vy);
    // Out again and rising: a ricochet. Stopped, or wholly under a liquid and not rising (nothing lifts it then):
    // buried. In ground it is followed until it stops.
    if (y >= r && vy > 0) {
      kind = 'ricochet';
      break;
    }
    if (y <= -thickness - r) {
      kind = 'through';
      break;
    }
    // Under a liquid with no far face nothing lifts it; in a plank of liquid it is followed to the far face.
    if (v < 1e-3 * speed || (a === 0 && y <= -r && vy <= 0 && thickness === Number.POSITIVE_INFINITY)) break;
    push(a, b2, r, y, vx, vy, perMass, thickness);
    // A fiftieth of the radius, or less where the medium would take more than a tenth of the speed in the step
    // (a light ball in strong ground): a resistance must never turn a ball round.
    const f = Math.sqrt(force[0]! * force[0]! + force[1]! * force[1]!);
    const dt = Math.min((0.02 * r) / v, f > 0 ? (0.1 * v) / f : Number.POSITIVE_INFINITY);
    const mx = vx + 0.5 * dt * force[0]!,
      my = vy + 0.5 * dt * (force[1]! - gravity);
    push(a, b2, r, y + 0.5 * dt * vy, mx, my, perMass, thickness);
    x += dt * mx;
    y += dt * my;
    vx += dt * force[0]!;
    vy += dt * (force[1]! - gravity);
    t += dt;
    if (y < low) low = y;
  }
  if (steps === MOST_STEPS)
    throw ballisticsError(
      'A ricochet did not end in 200,000 steps; pass a steeper angle or a faster shot (it is skimming without end).',
      'state',
    );
  const v = Math.sqrt(vx * vx + vy * vy);
  const stopped = kind === 'buried' && v < 1e-3 * speed;
  return {
    kind,
    speed: stopped ? 0 : v,
    angle: stopped ? 0 : atan2(vy, vx),
    depth: r - low,
    travel: x,
    time: t,
    steps,
  };
}

/**
 * The steepest angle at which the ball still bounds off the surface at `speed`, rad, found by halving between 0 and
 * 45 degrees to a thousandth of a degree; 0 when it does not bound even at a graze.
 */
export function ricochetAngle(surface: Medium, shot: Shot, speed: number, gravity = 9.80665): number {
  let lo = 0,
    hi = Math.PI / 4;
  for (let i = 0; i < 16; i++) {
    const mid = 0.5 * (lo + hi);
    if (ricochet(surface, shot, speed, mid, gravity).kind === 'ricochet') lo = mid;
    else hi = mid;
  }
  return lo;
}
