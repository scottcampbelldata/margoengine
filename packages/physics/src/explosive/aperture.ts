// A plane shock through an opening in a wall across a duct, by the quasi-one-dimensional theory of a shock meeting an
// abrupt area change (G. Rudinger, "Wave Diagrams for Nonsteady Flow in Ducts", Van Nostrand, 1955 and 1960;
// A. K. Oppenheim, P. A. Urtiew and R. A. Stern, "Peculiarity of shock impingement on area convergence", Physics of
// Fluids 2, 1959; M. D. Salas, "Shock wave interaction with an abrupt area change", NASA TP-3113, 1991; as set out by
// T. Kickliter, V. Acharya and T. Lieuwen, "Numerical and theoretical analysis of shock wave interactions with abrupt
// area changes", Journal of Fluid Mechanics 1007, A21, 2025, https://doi.org/10.1017/jfm.2025.38, CC BY, who find its
// transmitted and reflected strengths in good agreement with two-dimensional simulations away from the step). The
// opening is the area falling from the duct's to the opening's, then rising back: each step a uniform quasi-steady
// flow, isentropic through the step, with mass and energy kept, the waves either side by the Rankine-Hugoniot relations
// (shocks) or the Riemann invariants (expansions) and the contact matched in pressure and velocity. Into the opening a
// reflected shock and a transmitted shock, or, choked, a transmitted expansion behind the sonic throat; out of it a
// reflected wave and a transmitted shock, or, choked, a supersonic expansion ended by a shock. The two steps are taken
// one after the other, as if the opening were long (a model choice: in a wall a few centimetres thick the waves inside
// the opening overlap). In the weak-shock limit each step transmits 2 alpha / (alpha + 1) of the overpressure (alpha the
// area before over the area after, the acoustic limit of the same paper), so the opening transmits 4 s / (1 + s)^2 of
// it, s the open share of the wall.
import { pow } from '@margoengine/math/pinned';

const G = 1.4,
  Z = (G - 1) / (2 * G);

interface Gas {
  readonly p: number;
  readonly rho: number;
  readonly u: number;
}

const sound = (s: Gas) => Math.sqrt((G * s.p) / s.rho);

// Toro's wave function: the velocity change across a wave from state k to pressure p (a shock above k's pressure, an
// isentropic expansion below it). A left-facing wave leaves u = u_k - f, a right-facing one u = u_k + f.
function wave(k: Gas, p: number): number {
  if (p > k.p) {
    const a = 2 / ((G + 1) * k.rho),
      b = ((G - 1) / (G + 1)) * k.p;
    return (p - k.p) * Math.sqrt(a / (p + b));
  }
  return ((2 * sound(k)) / (G - 1)) * (pow(p / k.p, Z) - 1);
}

/** The state at pressure `p` across a wave from `k`, facing left (`side` -1) or right (+1). */
export function across(k: Gas, p: number, side: number): Gas {
  const r = p / k.p,
    rho = p > k.p ? k.rho * ((r + (G - 1) / (G + 1)) / (((G - 1) / (G + 1)) * r + 1)) : k.rho * pow(r, 1 / G);
  return { p, rho, u: k.u + side * wave(k, p) };
}

// The area over the sonic throat's for Mach m.
const areaRatio = (m: number) => pow((2 / (G + 1)) * (1 + ((G - 1) / 2) * m * m), (G + 1) / (2 * (G - 1))) / m;

/** The Mach number whose area ratio is `ratio` (at least 1), subsonic or supersonic. */
function machOfArea(ratio: number, supersonic: boolean): number {
  let lo = supersonic ? 1 : 1e-9,
    hi = supersonic ? 50 : 1;
  for (let i = 0; i < 100; i++) {
    const m = 0.5 * (lo + hi);
    // Subsonic: the ratio falls as m rises; supersonic: it rises.
    if (areaRatio(m) > ratio === supersonic) hi = m;
    else lo = m;
  }
  return 0.5 * (lo + hi);
}

/**
 * Steady isentropic flow from state `s` through an area change `ratio` (area after over area before): the state after,
 * or null where the flow chokes (it would need more than sonic speed at the smaller area).
 */
function through(s: Gas, ratio: number, supersonic = false): Gas | null {
  const a = sound(s),
    m = Math.abs(s.u) / a,
    throat = areaRatio(Math.max(m, 1e-12)) * ratio;
  if (throat < 1) return null;
  const n = machOfArea(throat, supersonic),
    t0 = 1 + ((G - 1) / 2) * m * m,
    t1 = 1 + ((G - 1) / 2) * n * n,
    p = s.p * pow(t0 / t1, G / (G - 1)),
    rho = s.rho * pow(t0 / t1, 1 / (G - 1)),
    c = Math.sqrt((G * p) / rho);
  return { p, rho, u: Math.sign(s.u || 1) * n * c };
}

// Bisection for the root of f between lo and hi (f(lo) and f(hi) of opposite signs).
function root(f: (x: number) => number, lo: number, hi: number): number {
  let flo = f(lo);
  for (let i = 0; i < 100 && hi - lo > 1e-12 * hi; i++) {
    const x = 0.5 * (lo + hi),
      fx = f(x);
    if (fx > 0 === flo > 0) {
      lo = x;
      flo = fx;
    } else hi = x;
  }
  return 0.5 * (lo + hi);
}

/**
 * A shock (the uniform state `incident` behind it) meeting an area change `alpha` (the area it comes from over the area
 * it goes into) and running into still air at `ambient` Pa (density `rho`): the state behind the shock it sends on.
 */
export function step(incident: Gas, alpha: number, ambient: number, rho: number): Gas {
  const still: Gas = { p: ambient, rho, u: 0 };
  // The transmitted shock's velocity behind it at pressure p.
  const sent = (p: number) => wave(still, p);
  if (alpha === 1) return incident;
  if (alpha > 1) {
    // Into a narrower duct: a reflected wave (left-facing) to pressure q, the flow through the step, the transmitted shock.
    const behind = (q: number) => across(incident, q, -1);
    const full = root((q) => behind(q).u, incident.p, incident.p * 100);
    const residual = (q: number) => {
      const after = through(behind(q), 1 / alpha);
      return after ? after.u - sent(after.p) : 1;
    };
    // Choked where the flow at the reflected pressure needs the throat sonic: the throat is then the opening's area.
    const mach = (q: number) => {
      const s = behind(q);
      return s.u / sound(s);
    };
    const choke = machOfArea(alpha, false);
    const lowest = mach(incident.p) > choke ? root((q) => mach(q) - choke, incident.p, full) : incident.p;
    if (mach(incident.p) > choke && residual(lowest * (1 + 1e-12)) < 0) {
      // A sonic throat too slow for its pressure: behind it a transmitted expansion to the transmitted shock's pressure.
      const throat = through(behind(lowest), (1 + 1e-6) / alpha)!;
      const p = root((x) => across(throat, x, -1).u - sent(x), ambient * (1 + 1e-12), throat.p);
      return across(throat, p, -1);
    }
    const q = root(residual, lowest * (1 + 1e-12), full);
    const after = through(behind(q), 1 / alpha)!;
    return { p: after.p, rho: after.rho, u: after.u };
  }
  // Into a wider duct: a reflected wave to pressure q (an expansion while the transmitted shock is weaker), the flow
  // through the step, the transmitted shock.
  const behind = (q: number) => across(incident, q, -1);
  const mach = (q: number) => {
    const s = behind(q);
    return s.u / sound(s);
  };
  const residual = (q: number) => {
    const after = through(behind(q), 1 / alpha);
    return after ? after.u - sent(after.p) : 1;
  };
  // The lowest reflected pressure before the narrow side's flow is sonic.
  const sonic = mach(incident.p) >= 1 ? incident.p : root((q) => mach(q) - 1, incident.p * 1e-3, incident.p);
  if (residual(sonic) > 0) {
    const q = root(residual, sonic, incident.p);
    const after = through(behind(q), 1 / alpha)!;
    return { p: after.p, rho: after.rho, u: after.u };
  }
  // Choked: sonic at the step, so the mass flow per unit of the wide duct's area (alpha of the sonic flux) and the
  // stagnation enthalpy are fixed; the jet mixes out to the transmitted shock's state, whose pressure the base of the
  // step takes up (its momentum is not kept: the mixing loses total pressure). At the onset of choking this is the
  // isentropic solution above, which keeps the same mass, energy and contact.
  const jet = behind(sonic),
    flux = alpha * jet.rho * jet.u,
    enthalpy = (G / (G - 1)) * (jet.p / jet.rho) + 0.5 * jet.u * jet.u;
  const energy = (x: number) => {
    const u = sent(x);
    return (G / (G - 1)) * ((x * u) / flux) + 0.5 * u * u - enthalpy;
  };
  const p = root(energy, ambient * (1 + 1e-9), incident.p * 100),
    u = sent(p);
  return { p, rho: flux / u, u };
}

/**
 * The share of a plane shock's overpressure `overpressure` Pa (in still air at `ambient` Pa and `temperature` K) that
 * passes an opening `share` of the wall it is cut in (0 to 1), by the quasi-one-dimensional theory of a shock at an
 * abrupt area change taken at the opening's two edges (Rudinger 1960; Salas 1991; Kickliter, Acharya and Lieuwen
 * 2025): the overpressure behind the shock it sends into the duct beyond, over the incident's. 1 for a whole opening;
 * 4 s / (1 + s)^2 for a weak shock.
 */
export function apertureTransmission(
  overpressure: number,
  share: number,
  ambient = 101325,
  temperature = 288.15,
): number {
  if (!(overpressure > 0) || !(share > 0)) return share >= 1 ? 1 : 0;
  if (share >= 1) return 1;
  const rho = ambient / (287.05 * temperature),
    still: Gas = { p: ambient, rho, u: 0 },
    incident = across(still, ambient + overpressure, 1),
    inside = step(incident, 1 / share, ambient, rho),
    // Out of the opening: a shock of the strength sent through it, the air behind it shocked from still.
    out = step(across(still, inside.p, 1), share, ambient, rho);
  return Math.min(1, Math.max(0, (out.p - ambient) / overpressure));
}
