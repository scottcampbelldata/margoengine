// A pointed shot through a ductile metal plate (BREAK-05): the plate as thin layers, each opened by the passing nose as
// a cylindrical cavity expands, with the cavity's stress from the metal's own constants and nothing fitted to firings.
//
// Sources (docs/clean-room.md, "Ballistics"):
// - M. J. Forrestal, V. K. Luk and N. S. Brar, "Perforation of aluminum armor plates with conical-nose projectiles",
//   Mech. Mater. 10, 97-105, 1990, and M. J. Forrestal and T. L. Warren, "Perforation equations for conical and ogival
//   nose rigid projectiles into aluminum target plates", Int. J. Impact Eng. 36, 220-225, 2009: the plate as layers
//   normal to the shot, each pushed aside radially by the nose (cylindrical cavity expansion, CCE), frictionless; the
//   layer at the nose's radius r expands at V dr/dz, so an ogive of calibre-radius-head psi meets
//   pi a^2 (sigma_s + N B rho V^2) with N = 2 R^2 ln(R / (R - 1)) - 2 R - 1, R = 2 psi (derived here; 0.1272 at psi 3).
// - Z. Guo, "Rate-dependent dynamic cylindrical cavity expansion for ballistic perforation of ductile target plates",
//   INL/JOU-22-65791, 2022, https://www.osti.gov/servlets/purl/1895364: the rate-dependent CCE with target inertia
//   (its variation IV) as the best model without fitted constants, against Ryan et al.'s 7.62 mm APM2 firings into
//   6061-T6511 plates (its fig. 3), with the alloy's constants from T. L. Warren and M. J. Forrestal: E 68.9 GPa,
//   nu 0.33, Y 276 MPa, rho 2,710 kg/m^3, n 0.072; rate alpha 32.0 MPa, beta 0.348, 1,000/s.
// The cavity's stress is derived here, clean room, for a Mises metal in plane strain, its plastic zone incompressible
// and its elastic zone linear and compressible, expanding self-similarly at speed V from no radius:
// - quasi-static: Y / sqrt(3) from the elastic zone, plus (1 / sqrt(3)) times the integral from x_c to 1 of
//   sigma_e(eps) dx / x in the plastic zone, x = a^2 / r^2, eps = -ln(1 - x) / sqrt(3), x_c = 1 / gamma^2 at the
//   elastic-plastic boundary, gamma^2 = sqrt(3) G / Y, and sigma_e = Y (eps / eps_c)^n past yield (Ludwik's law);
// - inertia: rho V^2 [ln gamma - (1 - x_c) / 2] in the plastic zone, plus rho V^2 (lambda + G) / (lambda + 2 G) times
//   ln((1 + s) / q) / s, s = sqrt(1 - q^2), q = gamma V / c, from the self-similar elastic wave ahead of it (c its
//   dilatational speed); the plastic boundary moves at gamma V, and past q = 1, where it would outrun the elastic wave,
//   the same function continues as acos(1 / q) / sqrt(q^2 - 1);
// - strain rate: an overstress alpha (rate / rate_0)^beta on the plastic zone (Warren's rate-decoupled law), its rate
//   2 V a / (sqrt(3) r^2) at radius r of a cavity of radius a, which gives
//   (alpha / sqrt(3)) (2 V / (sqrt(3) a rate_0))^beta (1 - x_c^beta) / beta.
import { atan, exp, ln } from '@margoengine/math/pinned';
import { ballisticsError } from './errors.js';
import type { Shot } from './flight.js';
import type { Medium, Penetration } from './penetration.js';

/** A metal's strain-rate overstress, alpha (rate / reference)^exponent on top of its quasi-static stress. */
export interface MetalRate {
  /** alpha, Pa, 0 to 1e9. */
  readonly stress: number;
  /** beta, 0.01 to 1. */
  readonly exponent: number;
  /** The reference strain rate, 1/s, 1e-6 to 1e6. */
  readonly reference: number;
}

/** A ductile metal as a plate of it meets a pointed shot (`plate`). */
export interface Metal {
  /** The metal's name, for messages. */
  readonly name: string;
  /** Quasi-static yield stress Y, Pa, 1e7 to 5e9. */
  readonly yieldStress: number;
  /** Young's modulus E, Pa, 1e9 to 1e12, at least 20 times Y. */
  readonly modulus: number;
  /** Poisson's ratio, 0 to 0.49. */
  readonly poisson: number;
  /** Density, kg/m^3, 500 to 25,000. */
  readonly density: number;
  /** Ludwik's strain-hardening exponent n past yield, 0 (perfectly plastic, the default) to 0.5. */
  readonly hardening?: number;
  /** Its strain-rate overstress (default none: rate-independent). */
  readonly rate?: MetalRate;
}

/** The thin-layer cavity law of a plate, worked out once from its metal (`Plate.cavity`). */
export interface CavityLaw {
  /** The quasi-static stress to open a layer, Pa (A Y). */
  readonly statical: number;
  /** gamma: the elastic-plastic boundary's radius over the cavity's. */
  readonly front: number;
  /** The metal's dilatational wave speed in plane strain, m/s. */
  readonly wave: number;
  /** The plastic zone's inertia factor, ln gamma - (1 - 1 / gamma^2) / 2. */
  readonly plastic: number;
  /** The elastic zone's inertia weight, (lambda + G) / (lambda + 2 G). */
  readonly elastic: number;
}

/** A metal plate as a shot meets it: a `Medium` whose fast law is fitted to its own cavity law (`plate`). */
export interface Plate extends Medium {
  /** Its metal. */
  readonly metal: Metal;
  /** Its cavity law, worked out from the metal. */
  readonly cavity: CavityLaw;
}

/**
 * 6061-T6511 aluminium alloy, as T. L. Warren and M. J. Forrestal measured it from 0.001/s to 1e5/s (through Guo 2022):
 * Y 276 MPa, E 68.9 GPa, nu 0.33, rho 2,710 kg/m^3, n 0.072, and a rate overstress of 32.0 MPa (rate / 1,000/s)^0.348.
 */
export const AL_6061_T6511: Metal = {
  name: '6061-T6511 aluminium',
  yieldStress: 276e6,
  modulus: 68.9e9,
  poisson: 0.33,
  density: 2710,
  hardening: 0.072,
  rate: { stress: 32e6, exponent: 0.348, reference: 1000 },
};

const ROOT3 = Math.sqrt(3);
// Gauss-Legendre, 8 points on [-1, 1].
const GX = [
  -0.960289856497536, -0.7966664774136267, -0.525532409916329, -0.1834346424956498, 0.1834346424956498,
  0.525532409916329, 0.7966664774136267, 0.960289856497536,
];
const GW = [
  0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362, 0.362683783378362, 0.3137066458778873,
  0.2223810344533745, 0.1012285362903763,
];
// The fast law's fit: the reference shot (an ogive of crh 3, radius 4 mm) and its striking speeds, m/s.
const REF_CRH = 3,
  REF_RADIUS = 0.004,
  FIT_SPEEDS = 40,
  FIT_TOP = 1000;

const between = (x: number | undefined, lo: number, hi: number): x is number => x !== undefined && x >= lo && x <= hi;

/**
 * A plate of a ductile metal, as a pointed shot perforates it (cylindrical cavity expansion through thin layers,
 * Forrestal et al. 1990; Guo 2022). The `Medium` it returns is the fast law: a strength and a speed term fitted by least
 * squares to the full cavity law's force on a crh 3 ogive of 4 mm radius from 25 to 1,000 m/s, which `penetration`,
 * `residualSpeed`, `passageTime`, `ballisticLimit` and a `BallisticsSolver` take in closed form at `fidelity` `'fast'`;
 * at `'high'`, their default, they integrate the full law (as `plateResidualSpeed` and `plateBallisticLimit` do) (the cavity's speed-dependent inertia and the metal's strain rate, layer
 * by layer over the shot's own nose). Every nose is read as an ogive of crh 1 or more; a flat or round nose plugs a plate
 * instead, which neither law models (docs/limits.md).
 * @throws MargoError (`unsupported`) for a constant out of range.
 */
export function plate(metal: Metal): Plate {
  const { name, yieldStress: Y, modulus: E, poisson: nu, density: rho, rate } = metal ?? ({} as Metal);
  const n = metal?.hardening ?? 0;
  if (!between(Y, 1e7, 5e9)) throw ballisticsError(`${name}'s yieldStress is ${Y}; pass pascals from 1e7 to 5e9.`);
  if (!between(E, 20 * Y, 1e12))
    throw ballisticsError(`${name}'s modulus is ${E}; pass pascals from 20 times its yield stress to 1e12.`);
  if (!between(nu, 0, 0.49)) throw ballisticsError(`${name}'s poisson is ${nu}; pass 0 to 0.49.`);
  if (!between(rho, 500, 25000)) throw ballisticsError(`${name}'s density is ${rho}; pass kg/m^3 from 500 to 25,000.`);
  if (!between(n, 0, 0.5)) throw ballisticsError(`${name}'s hardening is ${n}; pass 0 to 0.5.`);
  if (
    rate !== undefined &&
    !(between(rate.stress, 0, 1e9) && between(rate.exponent, 0.01, 1) && between(rate.reference, 1e-6, 1e6))
  )
    throw ballisticsError(
      `${name}'s rate is { stress ${rate.stress}, exponent ${rate.exponent}, reference ${rate.reference} }; pass 0 to 1e9 Pa, 0.01 to 1 and 1e-6 to 1e6 per second.`,
    );
  const G = E / (2 * (1 + nu)),
    lambda = (E * nu) / ((1 + nu) * (1 - 2 * nu)),
    gamma2 = (ROOT3 * G) / Y,
    xc = 1 / gamma2,
    epsC = -ln(1 - xc) / ROOT3;
  // The plastic zone's quasi-static part over Y: with eps = epsC e^s, dx / x = sqrt(3) eps ds / (e^(sqrt(3) eps) - 1);
  // Simpson's rule in s out to where the integrand is below 1e-16 of its start.
  const top = ln(45 / (ROOT3 * epsC)),
    panels = 600,
    h = top / panels;
  let plastic = 0;
  for (let i = 0; i <= panels; i++) {
    const s = i * h,
      t = ROOT3 * epsC * exp(s),
      f = (exp(n * s) * t) / (t < 1e-6 ? t * (1 + 0.5 * t) : exp(t) - 1);
    plastic += (i === 0 || i === panels ? 1 : i % 2 ? 4 : 2) * f;
  }
  const cavity: CavityLaw = {
    statical: (Y / ROOT3) * (1 + (plastic * h) / 3),
    front: Math.sqrt(gamma2),
    wave: Math.sqrt((lambda + 2 * G) / rho),
    plastic: 0.5 * ln(gamma2) - 0.5 * (1 - xc),
    elastic: (lambda + G) / (lambda + 2 * G),
  };
  const draft = { name: `${name} plate`, strength: 1, inertia: 1, metal, cavity } as Plate;
  // The fast law: F / (pi a^2) = S + N B rho V^2 by least squares on the reference ogive.
  const N = noseFactor(REF_CRH);
  let s1 = 0,
    sx = 0,
    sxx = 0,
    sy = 0,
    sxy = 0;
  for (let i = 1; i <= FIT_SPEEDS; i++) {
    const v = (i * FIT_TOP) / FIT_SPEEDS,
      x = N * rho * v * v,
      y = noseStress(draft, REF_CRH, REF_RADIUS, v);
    s1++;
    sx += x;
    sxx += x * x;
    sy += y;
    sxy += x * y;
  }
  const B = (s1 * sxy - sx * sy) / (s1 * sxx - sx * sx),
    S = (sy - B * sx) / s1;
  // A Medium's inertia is its round nose's term (N = 1/2); a plate's nose factor is 2 N(psi) (see `nose`).
  return { name: `${name} plate`, strength: S, inertia: (B * rho) / 2, metal, cavity };
}

/** N(psi), the thin-layer nose factor of a tangent ogive: 2 R^2 ln(R / (R - 1)) - 2 R - 1, R = 2 psi (psi >= 1). */
export function noseFactor(crh: number): number {
  const R = 2 * Math.max(crh, 1);
  return 2 * R * R * ln(R / (R - 1)) - 2 * R - 1;
}

/**
 * The radial stress to open a layer of a plate as a cylindrical cavity of `radius` m growing at `speed` m/s (0 or
 * more), Pa: the quasi-static part, the target's inertia and, with a rate, the metal's overstress (see `plate`).
 */
export function cavityStress(target: Plate, speed: number, radius: number): number {
  const c = target.cavity;
  if (!(speed > 0)) return c.statical;
  const q = (c.front * speed) / c.wave;
  let d: number;
  if (q < 1) {
    const s = Math.sqrt(1 - q * q);
    d = s > 1e-6 ? ln((1 + s) / q) / s : 1;
  } else {
    const s = Math.sqrt(q * q - 1);
    d = s > 1e-6 ? atan(s) / s : 1;
  }
  let sigma = c.statical + target.metal.density * speed * speed * (c.plastic + c.elastic * d);
  const r = target.metal.rate;
  if (r && r.stress > 0) {
    const b = r.exponent,
      xc = 1 / (c.front * c.front);
    sigma +=
      ((r.stress / ROOT3) * exp(b * ln((2 * speed) / (ROOT3 * radius * r.reference))) * (1 - exp(b * ln(xc)))) / b;
  }
  return sigma;
}

// The mean stress over an ogive's base, F / (pi a^2), at striking speed v: the layer at x = r / a opens at v s(x),
// s^2 = R^2 / (x + R - 1)^2 - 1; 2 x dx weights it, by 8-point Gauss-Legendre on each half of [0, 1].
function noseStress(target: Plate, crh: number, radius: number, v: number): number {
  const R = 2 * Math.max(crh, 1);
  let f = 0;
  for (let half = 0; half < 2; half++)
    for (let i = 0; i < 8; i++) {
      const x = 0.25 * (GX[i]! + 1) + 0.5 * half,
        w = x + R - 1,
        s = Math.sqrt(Math.max((R * R) / (w * w) - 1, 0));
      f += 0.25 * GW[i]! * 2 * x * cavityStress(target, v * s, radius);
    }
  return f;
}

// The plate's checks on a shot and a speed, and the shot's mass over its base area (kg/m^2).
function load(target: Plate, shot: Shot, speed: number): number {
  if (!target?.cavity || !target.metal) throw ballisticsError('A plate is plate(metal); pass one.');
  const { mass, diameter } = shot;
  if (!(mass > 0 && mass <= 1e6)) throw ballisticsError(`A shot's mass is ${mass}; pass kilograms above 0, up to 1e6.`);
  if (!(diameter > 0 && diameter <= 10))
    throw ballisticsError(`A shot's diameter is ${diameter}; pass metres above 0, up to 10.`);
  if (!(speed >= 0 && speed <= 2000))
    throw ballisticsError(`A striking speed is ${speed}; pass m/s from 0 to 2,000 (a hard nose stays whole below it).`);
  if (shot.crh !== undefined && !(shot.crh >= 0.5 && shot.crh <= 20))
    throw ballisticsError(`A shot's crh is ${shot.crh}; pass calibres from 0.5 (a round nose) to 20.`);
  return mass / ((Math.PI * diameter * diameter) / 4);
}

// The plate the shot crosses slowing from v0 to v1, m: the integral of (m / A) u du / sigma(u), Simpson, 64 panels;
// with `time`, the seconds that takes, the integral of (m / A) du / sigma(u).
function crossing(target: Plate, shot: Shot, perArea: number, v1: number, v0: number, time = false): number {
  const crh = shot.crh ?? 0.5,
    radius = shot.diameter / 2,
    panels = 64,
    h = (v0 - v1) / panels;
  let d = 0;
  for (let i = 0; i <= panels; i++) {
    const u = v1 + i * h;
    d += ((i === 0 || i === panels ? 1 : i % 2 ? 4 : 2) * (time ? 1 : u)) / noseStress(target, crh, radius, u);
  }
  return (perArea * d * h) / 3;
}

/**
 * How deep a pointed shot striking square at `speed` (m/s, 0 to 2,000) goes into a plate thick enough to stop it, and
 * how long it takes, by the full cavity law (`penetration`'s high tier on a plate).
 * @throws MargoError (`unsupported`) for a shot or a speed out of range.
 */
export function platePenetration(target: Plate, shot: Shot, speed: number): Penetration {
  const perArea = load(target, shot, speed);
  if (!(speed > 0)) return { depth: 0, time: 0 };
  return { depth: crossing(target, shot, perArea, 0, speed), time: crossing(target, shot, perArea, 0, speed, true) };
}

/**
 * How long a pointed shot takes to slow from `speed` to `left` (m/s, above 0 and no more than `speed`) in a plate, s,
 * by the full cavity law (`passageTime`'s high tier on a plate).
 * @throws MargoError (`unsupported`) for a shot or a speed out of range.
 */
export function platePassageTime(target: Plate, shot: Shot, speed: number, left: number): number {
  const perArea = load(target, shot, speed);
  if (!(left > 0 && left <= speed))
    throw ballisticsError(`A speed left is ${left}; pass m/s above 0, no more than the striking speed.`);
  return crossing(target, shot, perArea, left, speed, true);
}

/**
 * The speed a pointed shot striking square at `speed` (m/s, 0 to 2,000) has left after a plate `thickness` m thick, by
 * the full cavity law over its own nose (see `plate`), m/s: 0 when it lodges. The high-fidelity tier of the plate law
 * (`residualSpeed` at `fidelity` `'high'`); `'fast'` gives the fitted closed form.
 * @throws MargoError (`unsupported`) for a shot, a speed or a thickness out of range.
 */
export function plateResidualSpeed(target: Plate, shot: Shot, speed: number, thickness: number): number {
  const perArea = load(target, shot, speed);
  if (!(thickness >= 0 && thickness <= 10)) throw ballisticsError(`A thickness is ${thickness}; pass metres, 0 to 10.`);
  if (!(speed > 0)) return 0;
  const total = crossing(target, shot, perArea, 0, speed);
  if (total <= thickness) return 0;
  // Newton on the speed left: d(crossing from v to speed)/dv = -(m / A) v / sigma(v); bracketed in [0, speed].
  const crh = shot.crh ?? 0.5,
    radius = shot.diameter / 2;
  let lo = 0,
    hi = speed,
    v = speed * Math.sqrt(1 - thickness / total);
  for (let i = 0; i < 40; i++) {
    const miss = crossing(target, shot, perArea, v, speed) - thickness;
    if (miss > 0) lo = v;
    else hi = v;
    if (Math.abs(miss) <= 1e-12 * (thickness + 1e-9) || hi - lo <= 1e-12 * speed) break;
    const next = v + miss / ((perArea * Math.max(v, 1e-9)) / noseStress(target, crh, radius, v));
    v = next > lo && next < hi ? next : 0.5 * (lo + hi);
  }
  return v;
}

/**
 * The slowest square strike, m/s, that gets a pointed shot through a plate `thickness` m thick (0 to 10), by the full
 * cavity law (`plateResidualSpeed`'s tier); up to 2,000 m/s, `Infinity` past it.
 * @throws MargoError (`unsupported`) for a shot or a thickness out of range.
 */
export function plateBallisticLimit(target: Plate, shot: Shot, thickness: number): number {
  const perArea = load(target, shot, 0);
  if (!(thickness >= 0 && thickness <= 10)) throw ballisticsError(`A thickness is ${thickness}; pass metres, 0 to 10.`);
  if (crossing(target, shot, perArea, 0, 2000) < thickness) return Number.POSITIVE_INFINITY;
  let lo = 0,
    hi = 2000;
  for (let i = 0; i < 48; i++) {
    const mid = 0.5 * (lo + hi);
    if (crossing(target, shot, perArea, 0, mid) < thickness) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}
