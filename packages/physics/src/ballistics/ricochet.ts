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
// surface by the midpoint method. A step moves the ball a fiftieth of its radius up or down at most, changes its
// velocity by a fiftieth at most, and is under a third of a radian of the ball's vertical oscillation on the medium
// (sqrt(p 2 pi r / m) with p the pressure at its speed, the most the force can change with depth): the surface is
// level and the same everywhere, so how far the ball goes along it does not limit the step, and a skim along it
// costs as many steps as it changes the ball's motion, not as many as it travels. The state is the height of the
// ball's lowest point above the surface, exact however shallow the contact.
// Under gravity a ball that has risen and turns down again while still in contact, or that leaves rising less
// than the depth it went in, or that settles where the medium holds its weight, is rolling (on ground) or planing
// (on water): it then rides at the depth where the medium holds its weight at its speed (found by halving), slowed
// by the medium in front and the air, a fiftieth of its speed a step, until it stops or the medium can no longer
// hold it and it goes under. Rolling resistance on soil is this same ploughing (Bekker's compaction resistance).
// A ball sinks without end where the medium's strength on its great circle cannot hold its weight.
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
  MOST_STEPS = 200000,
  // The step limits: a share of the radius up or down, a share of the speed, and radians of oscillation.
  DEPTH_STEP = 0.02,
  SPEED_STEP = 0.02,
  SWING_STEP = 0.3;
const COS = /* @__PURE__ */ Float64Array.from({ length: SPOKES }, (_, i) => cos(((i + 0.5) * Math.PI) / SPOKES));
const force = new Float64Array(2);

// The medium's force on a ball of radius r whose lowest point is h above the surface and moves at (vx, vy), over its
// mass. A band point's height above the lowest point is r w (w = 1 - u, u the cosine of its angle from the lowest
// point), so the wetted band, below the surface and above the far face (t below it), is exact however shallow.
function push(a: number, b2: number, r: number, h: number, vx: number, vy: number, perMass: number, t: number): void {
  const wl = Math.max(-(h + t) / r, 0),
    wh = Math.min(-h / r, 2);
  let fx = 0,
    fy = 0;
  if (wl < wh) {
    const dw = (wh - wl) / RINGS;
    for (let i = 0; i < RINGS; i++) {
      const w = wl + (i + 0.5) * dw,
        u = 1 - w,
        s = Math.sqrt(w * (2 - w));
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
    const area = ((2 * r * r * dw * Math.PI) / SPOKES) * perMass;
    fx *= area;
    fy *= area;
  }
  force[0] = fx;
  force[1] = fy;
}

/**
 * A ball striking a level surface at `speed` (m/s, above 0 to 1000) and `angle` below it (rad, above 0 to pi / 2):
 * whether it bounds off, and how. The surface is `WATER`, `SEA_WATER` or any `Medium` (ground, timber); `gravity`
 * is the pull into the surface, m/s^2 (default 9.80665, 0 to 100); `air` is the air's drag while it touches, as
 * its deceleration over its speed squared, 1/m (default 0, up to 100; a flight's drag rate over its speed). Under
 * gravity a ball that cannot leave rolls or planes along the surface (`travel`, `time`) until it stops in ground or
 * goes under water. No spin, no splash or crater lip, and the surface stays level under the ball.
 */
export function ricochet(
  surface: Medium,
  shot: Shot,
  speed: number,
  angle: number,
  gravity = 9.80665,
  air = 0,
): Ricochet {
  if (!(air >= 0 && air <= 100)) throw ballisticsError(`The air's drag is ${air}; pass 1/m from 0 to 100.`);
  return glance(surface, shot, speed, angle, gravity, Number.POSITIVE_INFINITY, air) as Ricochet;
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
  return glance(target, shot, speed, angle, gravity, thickness, 0);
}

function glance(
  surface: Medium,
  shot: Shot,
  speed: number,
  angle: number,
  gravity: number,
  thickness: number,
  air: number,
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
    perMass = 1 / mass,
    // Below this speed it has stopped: a thousandth of its striking speed, or of the speed gravity gives it in its
    // own radius (a slow strike settles at that scale).
    rest = 1e-3 * Math.max(speed, Math.sqrt(gravity * r));
  let x = 0,
    h = 0,
    vx = speed * cos(angle),
    vy = -speed * sin(angle),
    t = 0,
    low = 0,
    steps = 0,
    kind: Passage['kind'] = 'buried',
    rolling = false,
    rose = false,
    // Without gravity nothing holds it to the surface: it is followed until it leaves or stops.
    held = gravity > 0;
  for (; steps < MOST_STEPS; steps++) {
    const v = Math.sqrt(vx * vx + vy * vy);
    // Out again and rising: a ricochet, unless it rises less than the depth it went in (it rolls on).
    if (h >= 0 && vy > 0) {
      if (!held || vy * vy > -2 * gravity * low) {
        kind = 'ricochet';
        break;
      }
      rolling = true;
      vy = 0;
    }
    if (h <= -thickness - 2 * r) {
      kind = 'through';
      break;
    }
    // Stopped, or wholly under a medium too weak to hold its weight and not rising: it sinks without end (a liquid
    // holds nothing). In a plank it is followed to the far face.
    if (
      v < rest ||
      (h <= -2 * r && vy <= 0 && thickness === Number.POSITIVE_INFINITY && a * Math.PI * r * r * perMass <= gravity)
    )
      break;
    if (rolling) {
      // Rolling: at the depth that holds its weight, slowed a fiftieth of its speed a step (midpoint in time).
      const he = level(a, b2, r, vx, perMass, thickness, gravity);
      if (Number.isNaN(he)) {
        rolling = false;
        held = false;
        continue;
      }
      push(a, b2, r, he, vx, 0, perMass, thickness);
      const ax = force[0]! - air * vx * vx,
        dt = (SPEED_STEP * vx) / -ax,
        mx = vx + 0.5 * dt * ax,
        hm = level(a, b2, r, mx, perMass, thickness, gravity);
      if (Number.isNaN(hm)) {
        rolling = false;
        held = false;
        continue;
      }
      push(a, b2, r, hm, mx, 0, perMass, thickness);
      x += dt * mx;
      vx += dt * (force[0]! - air * mx * mx);
      h = hm;
      t += dt;
      if (h < low) low = h;
      continue;
    }
    push(a, b2, r, h, vx, vy, perMass, thickness);
    const ax = force[0]! - air * v * vx,
      ay = force[1]! - gravity - air * v * vy,
      cuts = h > -2 * r || h + thickness < 0;
    let dt = (SPEED_STEP * v) / Math.sqrt(ax * ax + ay * ay),
      swing = 0;
    if (cuts) {
      // A face cuts the ball: the force changes with depth.
      swing = Math.sqrt((a + b2 * v * v) * 2 * Math.PI * r * perMass);
      dt = Math.min(
        dt,
        (DEPTH_STEP * r) / Math.abs(vy),
        Math.sqrt((2 * DEPTH_STEP * r) / Math.abs(ay)),
        SWING_STEP / swing,
      );
      if (vy > 0) rose = true;
      else if (rose && held && h < 0) {
        rolling = true;
        vy = 0;
        continue;
      }
    } else if (vy < 0) dt = Math.min(dt, (h + thickness + DEPTH_STEP * r) / -vy);
    const mx = vx + 0.5 * dt * ax,
      my = vy + 0.5 * dt * ay,
      mv = Math.sqrt(mx * mx + my * my);
    push(a, b2, r, h + 0.5 * dt * vy, mx, my, perMass, thickness);
    const ex = force[0]! - air * mv * mx,
      ey = force[1]! - gravity - air * mv * my;
    x += dt * mx;
    h += dt * my;
    vx += dt * ex;
    vy += dt * ey;
    t += dt;
    if (h < low) low = h;
    // Settled where the medium holds its weight: its motion would not move it a thousandth of its depth.
    // (Squares as products: an engine's ** is its own pow, and need not round as x * x does; the kernel's twin squares.)
    const p = my / swing,
      q = ey / (swing * swing);
    if (cuts && held && h < 0 && Math.sqrt(p * p + q * q) < -1e-3 * low) {
      rolling = true;
      vy = 0;
    }
  }
  if (steps === MOST_STEPS)
    throw ballisticsError(`A ricochet did not end in ${MOST_STEPS} steps; this is a bug, please report it.`, 'state');
  const v = Math.sqrt(vx * vx + vy * vy);
  const stopped = kind === 'buried' && v < rest;
  return {
    kind,
    speed: stopped ? 0 : v,
    angle: stopped ? 0 : atan2(vy, vx),
    depth: -low,
    travel: x,
    time: t,
    steps,
  };
}

// The shallowest depth (the lowest point's height, below 0) at which the medium holds the ball's weight as it moves
// level at vx: down in 32 even steps to the first that holds it, then halved 48 times. NaN where none does.
function level(a: number, b2: number, r: number, vx: number, perMass: number, t: number, gravity: number): number {
  let lo = Number.NaN,
    hi = 0;
  for (let k = 1; k <= 32; k++) {
    const hk = (-2 * r * k) / 32;
    push(a, b2, r, hk, vx, 0, perMass, t);
    if (force[1]! >= gravity) {
      lo = hk;
      break;
    }
    hi = hk;
  }
  if (Number.isNaN(lo)) return lo;
  for (let i = 0; i < 48; i++) {
    const m = 0.5 * (lo + hi);
    push(a, b2, r, m, vx, 0, perMass, t);
    if (force[1]! >= gravity) lo = m;
    else hi = m;
  }
  return lo;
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
