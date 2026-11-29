// How deep a shot goes into wood, earth, masonry and concrete (BREAK-05): the Metz law of 1834 to 1835 for a round
// shot, and the cavity-expansion law of an ogive-nosed shot with its entry crater for concrete.
//
// Sources (docs/clean-room.md, "Ballistics"):
// - I. Didion, "Traite de balistique", 2nd ed., Paris, 1860 (archive.org traitdebalistiq00didigoog), section VII,
//   articles 174 to 184: the resistance a ball of radius R meets in a solid medium is pi R^2 (alpha + beta v^2), a
//   term for the medium's strength and a term for the speed it throws the medium aside at (J.-V. Poncelet's form,
//   from the Metz commission's firings of 1834 and 1835 by Piobert, Morin and Didion). Integrated over the path it
//   gives the depth (art. 176, eq. 3), the speed left at any depth (art. 175) and the time taken (art. 184). The
//   constants alpha (kgf/m^2) and beta / alpha (s^2/m^2) of each medium are his tables' (arts. 180 to 182), read
//   from the scan and checked against the K and u he prints beside them; they are turned to SI with his g, 9.809.
//   A row whose alpha does not agree with its own K in the scan is left out, never guessed.
//   Article 183 ("Forme du vide produit par les projectiles", eq. 5) gives the hole: the ball throws the medium
//   aside to a radius r with r^2 = R^2 (1 + beta v^2 / alpha) at the speed v it has there, so the void's volume is
//   the energy the ball lost over alpha, "a general law" he reports for earths, masonry, lead and wrought iron.
// - "The Ordnance Manual for the Use of the Officers of the United States Army", 3rd ed., 1861, ch. 13,
//   "Penetration": the same Metz results in inches, with the other woods as multiples of oak (elm 1.3, white pine
//   and birch 1.8, poplar 2), which are Didion's K column over oak's.
// - M. J. Forrestal, B. S. Altman, J. D. Cargile and S. J. Hanchak, "An empirical equation for penetration depth of
//   ogive-nose projectiles into concrete targets", SAND92-1948C, 1992 (Int. J. Impact Eng. 15(4), 395-405, 1994;
//   https://www.osti.gov/servlets/purl/6721599): a rigid ogive-nosed shot of calibre-radius-head psi meets
//   pi a^2 (S fc + N rho V^2) with N = (8 psi - 1) / (24 psi^2), beyond an entry crater two calibres deep over which
//   the force rises in proportion to the depth (their eqs. 3 to 9). N is 1/2 for a round nose, so a pointed shot meets
//   a medium's speed term times N over 1/2, and a round shot the medium's own. Their S of each concrete is fitted here
//   (tests/ballistics-pointed.test.js) as a power of fc through two of their six firing series only, the 13.5 MPa
//   grout with psi 3 and the 96.7 MPa concrete; the other four, two noses and three scales, are held out.
import { atan, atan2, exp, ln } from '@margoengine/math/pinned';
import { ballisticsError } from './errors.js';
import type { Shot } from './flight.js';
import {
  type Plate,
  noseFactor,
  plateBallisticLimit,
  platePassageTime,
  platePenetration,
  plateResidualSpeed,
} from './plate.js';

/**
 * Which law a strike is worked by. `'high'` (the default): each strike kind's full law, a plate's cavity law
 * (`plate`), the glance law's midpoint rule (`ricochet`, `passage`). `'fast'`: its closed form, a plate's fitted
 * strength and speed term, the glance law's rings in closed form (a sixteenth of the evaluations). The Metz media
 * and concrete take their one law at both, bit for bit: it is the best published law for them (docs/limits.md,
 * "Strike tiers").
 */
export type StrikeFidelity = 'high' | 'fast';

// The high tier on a plate, or the closed form; anything but the two tiers is refused.
function fine(target: Medium, fidelity: StrikeFidelity): boolean {
  if (fidelity !== 'high' && fidelity !== 'fast')
    throw ballisticsError(`A strike's fidelity is ${String(fidelity)}; pass 'high' or 'fast'.`);
  return fidelity === 'high' && !!(target as Plate)?.cavity;
}

/**
 * A solid medium as a shot meets it: a resistance of `strength + inertia v^2` on the shot's cross-section, the
 * inertia term a round nose's (a pointed shot, `Shot.crh`, meets less of it).
 */
export interface Medium {
  /** The medium's name, for messages. */
  readonly name: string;
  /** The resistance at rest, Pa (Didion's alpha), 1e4 to 1e10; 0 for a liquid (`WATER`). */
  readonly strength: number;
  /** The resistance that grows with the square of the speed on a round nose, kg/m^3 (Didion's beta), 1 to 1e5. */
  readonly inertia: number;
  /**
   * The entry crater's depth, calibres (shot diameters), 0 to 10 (default 0, none): over it the resistance rises in
   * proportion to the depth, from nothing at the face to the full law at its bottom (2 for `concrete`).
   */
  readonly crater?: number;
}

/**
 * A medium from its constants in SI: the resistance at rest, Pa, the v^2 term on a round nose, kg/m^3, and the entry
 * crater's depth in calibres (default 0).
 */
export function medium(name: string, strength: number, inertia: number, crater = 0): Medium {
  if (!(strength >= 1e4 && strength <= 1e10))
    throw ballisticsError(`Medium ${name} has a strength of ${strength}; pass pascals from 1e4 to 1e10.`);
  if (!(inertia >= 1 && inertia <= 1e5))
    throw ballisticsError(`Medium ${name} has an inertia term of ${inertia}; pass kg/m^3 from 1 to 1e5.`);
  if (!(crater >= 0 && crater <= 10))
    throw ballisticsError(`Medium ${name} has a crater of ${crater} calibres; pass 0 to 10.`);
  return crater > 0 ? { name, strength, inertia, crater } : { name, strength, inertia };
}

/**
 * Plain concrete or grout of unconfined compressive strength `fc` (Pa, 1e7 to 1e8, as the cylinder test gives it)
 * and `density` (kg/m^3, 1,500 to 3,000; default 2,300), as a rigid steel shot meets it (Forrestal et al. 1994): a
 * resistance S fc + rho V^2 / 2 on a round nose beyond an entry crater of two calibres, S = 82.96 (fc / 1 MPa)^-0.5363
 * fitted through their 13.5 MPa grout and 96.7 MPa concrete firings. Measured from 250 to 800 m/s with noses that
 * stay whole; faster, a steel nose erodes and the law reads deep.
 * @throws MargoError (`unsupported`) for an fc or a density out of range.
 */
export function concrete(fc: number, density = 2300): Medium {
  if (!(fc >= 1e7 && fc <= 1e8))
    throw ballisticsError(`A concrete's fc is ${fc}; pass pascals from 1e7 to 1e8 (10 to 100 MPa, the fitted range).`);
  if (!(density >= 1500 && density <= 3000))
    throw ballisticsError(`A concrete's density is ${density}; pass kg/m^3 from 1,500 to 3,000.`);
  return medium(`concrete of ${fc / 1e6} MPa`, 82.96 * exp(-0.5363 * ln(fc / 1e6)) * fc, density / 2, 2);
}

/** Structural concrete of 35 MPa and 2,300 kg/m^3 (`concrete(35e6)`). */
export const CONCRETE: Medium = /* @__PURE__ */ concrete(35e6);

// Didion's rows: alpha in kgf/m^2 and beta / alpha in s^2/m^2, with his g.
const metz = (name: string, alpha: number, ratio: number): Medium => medium(name, alpha * 9.809, alpha * 9.809 * ratio);

/** Oak, and beech, hornbeam and ash (Didion art. 182: alpha 2,085,000, beta / alpha 0.00002). */
export const OAK: Medium = /* @__PURE__ */ metz('oak', 2085000, 2e-5);
/** Elm (alpha 1,600,000). */
export const ELM: Medium = /* @__PURE__ */ metz('elm', 1600000, 2e-5);
/** Fir, pine and birch (alpha 1,160,000). */
export const FIR: Medium = /* @__PURE__ */ metz('fir', 1160000, 2e-5);
/**
 * Poplar. Its alpha reads 1,090,000 in the scan, which disagrees with the K of 26.2 printed beside it and with the
 * Ordnance Manual's "by 2, for poplar"; this is the alpha that K gives, 550.2 / (26.2 x 0.00002) = 1,050,000.
 */
export const POPLAR: Medium = /* @__PURE__ */ metz('poplar', 1050000, 2e-5);
/** Good masonry, as Vauban's revetments at Metz (Didion art. 181: alpha 5,520,000, beta / alpha 0.000015). */
export const MASONRY: Medium = /* @__PURE__ */ metz('good masonry', 5520000, 1.5e-5);
/** Masonry of middling quality (alpha 4,400,000). */
export const MIDDLING_MASONRY: Medium = /* @__PURE__ */ metz('middling masonry', 4400000, 1.5e-5);
/** Brickwork (alpha 3,160,000). */
export const BRICK: Medium = /* @__PURE__ */ metz('brickwork', 3160000, 1.5e-5);
/** Oolitic limestone rock, as at Les Genivaux near Metz (alpha 12,000,000). */
export const LIMESTONE: Medium = /* @__PURE__ */ metz('limestone rock', 12000000, 1.5e-5);
/** Clayey earth, half sand and half gravel (Didion art. 180: alpha 1,045,000, beta / alpha 0.000035). */
export const GRAVELLY_EARTH: Medium = /* @__PURE__ */ metz('gravelly earth', 1045000, 3.5e-5);
/** Settled topsoil of an old parapet, and made ground of sand and clay (alpha 700,000, beta / alpha 0.00006). */
export const SETTLED_EARTH: Medium = /* @__PURE__ */ metz('settled earth', 700000, 6e-5);
/** Made ground, half sand and half clay, as the Metz range (alpha 461,000, beta / alpha 0.00006). */
export const MADE_EARTH: Medium = /* @__PURE__ */ metz('made earth', 461000, 6e-5);
/** Slightly damp clay earth, as at Saint-Julien near Metz (alpha 345,000, beta / alpha 0.00008). */
export const CLAY: Medium = /* @__PURE__ */ metz('clay earth', 345000, 8e-5);
/** Damp potter's clay (alpha 266,000, beta / alpha 0.00008). */
export const POTTERS_CLAY: Medium = /* @__PURE__ */ metz("potter's clay", 266000, 8e-5);

/**
 * How long a ball takes to slow from `speed` to `left` (m/s, above 0 and no more than `speed`) in a medium, s: the
 * law's dv/dt = -(A / m)(a + b v^2), integrated between the two speeds; a plate's cavity law at `fidelity` `'high'`.
 */
export function passageTime(
  target: Medium,
  shot: Shot,
  speed: number,
  left: number,
  fidelity: StrikeFidelity = 'high',
): number {
  if (fine(target, fidelity)) return platePassageTime(target as Plate, shot, speed, left);
  const { k, a, b, z, w2, v1 } = law(target, shot, speed);
  if (!(left > 0 && left <= speed))
    throw ballisticsError(`A speed left is ${left}; pass m/s above 0, no more than the striking speed.`);
  let t = 0,
    v = speed;
  if (z > 0) {
    // In the crater the shot slows as v cos(w t), w^2 the crater's stiffness per unit mass.
    const w = Math.sqrt(w2);
    if (left >= v1) return atan2(Math.sqrt(speed * speed - left * left), left) / w;
    t = atan2(z * w, v1) / w;
    v = v1;
  }
  if (!(a > 0)) return t + (1 / left - 1 / v) / (k * b);
  const s = Math.sqrt(b / a);
  return t + (atan(v * s) - atan(left * s)) / (k * Math.sqrt(a * b));
}

/** What a ball does in a medium deep enough to stop it. */
export interface Penetration {
  /** How deep it goes, m, along its path from the face. */
  readonly depth: number;
  /** How long it takes to stop, s. */
  readonly time: number;
}

// A shot in a medium: its cross-section over its mass k (m^2/kg), the medium's strength a and speed term b on this
// nose, the crater's depth z (m), the crater's stiffness per unit mass w2 (1/s^2) and the speed v1 at the crater's
// bottom (0 if it stops in it; the striking speed with no crater). The crater's force is linear in depth and meets
// the full law at its bottom (Forrestal et al. eqs. 3 to 7): v1^2 (1 + z k b) = v^2 - z k a, and its stiffness is
// k (a + b v1^2) / z, held at k a / z for a shot that stops in it.
function law(target: Medium, shot: Shot, speed: number) {
  const k = reach(shot, speed),
    a = target.strength,
    b = target.inertia * nose(shot, target),
    z = (target.crater ?? 0) * shot.diameter;
  if (!(z > 0)) return { k, a, b, z: 0, w2: 0, v1: speed };
  const v12 = (speed * speed - z * k * a) / (1 + z * k * b),
    v1 = v12 > 0 ? Math.sqrt(v12) : 0;
  return { k, a, b, z, w2: (k * (a + b * v1 * v1)) / z, v1 };
}

// A nose's speed term over a round nose's: N(psi) / N(1/2), with N = (8 psi - 1) / (24 psi^2) (Forrestal et al.); in a
// plate's thin layers (`plate`) N is the layered one, `noseFactor(psi)`, any nose read as an ogive of crh 1 or more.
function nose(shot: Shot, target: Medium): number {
  const psi = shot.crh;
  if (psi !== undefined && !(psi >= 0.5 && psi <= 20))
    throw ballisticsError(`A shot's crh is ${psi}; pass calibres from 0.5 (a round nose) to 20.`);
  if ((target as Plate).cavity) return 2 * noseFactor(psi ?? 1);
  if (psi === undefined) return 1;
  return (8 * psi - 1) / (12 * psi * psi);
}

// The shot's cross-section over its mass, m^2/kg, and its striking speed, checked.
function reach(shot: Shot, speed: number): number {
  const { mass, diameter } = shot;
  if (!(mass > 0 && mass <= 1e6)) throw ballisticsError(`A shot's mass is ${mass}; pass kilograms above 0, up to 1e6.`);
  if (!(diameter > 0 && diameter <= 10))
    throw ballisticsError(`A shot's diameter is ${diameter}; pass metres above 0, up to 10.`);
  if (!(speed >= 0 && speed <= 1000))
    throw ballisticsError(
      `A striking speed is ${speed}; pass m/s from 0 to 1000 (the Metz firings reach 540; faster, an iron ball breaks up).`,
    );
  return (Math.PI * diameter * diameter) / (4 * mass);
}

/**
 * How deep a shot striking square at `speed` (m/s, 0 to 1000) goes into a medium thick enough to stop it, and how
 * long it takes: depth m / (2 b A) ln(1 + b v^2 / a) and time m / (A sqrt(a b)) atan(v sqrt(b / a)), with a the
 * medium's strength, b its speed term on the shot's nose and A the shot's cross-section, after the medium's entry
 * crater (Forrestal et al.'s eq. 9). The Metz media were measured from 120 to 540 m/s with 12 and 24-pounder balls;
 * below about 150 m/s they read up to a tenth shallow in earth (Didion art. 179). Concrete: 250 to 800 m/s. A plate
 * at `fidelity` `'high'` (the default) is worked by its cavity law.
 */
export function penetration(target: Medium, shot: Shot, speed: number, fidelity: StrikeFidelity = 'high'): Penetration {
  if (fine(target, fidelity)) return platePenetration(target as Plate, shot, speed);
  const { k, a, b, z, w2, v1 } = law(target, shot, speed);
  // A liquid (no strength) never stops a shot by this law.
  if (!(a > 0))
    return speed > 0 ? { depth: Number.POSITIVE_INFINITY, time: Number.POSITIVE_INFINITY } : { depth: 0, time: 0 };
  if (!(speed > 0)) return { depth: 0, time: 0 };
  const w = Math.sqrt(w2);
  // Stopped in the crater: a quarter of the oscillation its stiffness gives.
  if (z > 0 && !(v1 > 0)) return { depth: speed / w, time: Math.PI / (2 * w) };
  return {
    depth: z + ln(1 + (b * v1 * v1) / a) / (2 * b * k),
    time: (z > 0 ? atan2(z * w, v1) / w : 0) + atan(v1 * Math.sqrt(b / a)) / (k * Math.sqrt(a * b)),
  };
}

/**
 * The speed a shot has left after `thickness` metres (0 or more) of a medium, m/s: 0 when it lodges. From the same
 * law, v^2 + a / b falls as exp(-2 b A z / m) along the path past the crater; in the crater v^2 falls as w^2 z^2.
 * A plate at `fidelity` `'high'` (the default) is worked by its cavity law (`plateResidualSpeed`).
 */
export function residualSpeed(
  target: Medium,
  shot: Shot,
  speed: number,
  thickness: number,
  fidelity: StrikeFidelity = 'high',
): number {
  if (fine(target, fidelity)) return plateResidualSpeed(target as Plate, shot, speed, thickness);
  const { k, a, b, z, w2, v1 } = law(target, shot, speed);
  if (!(thickness >= 0)) throw ballisticsError(`A thickness is ${thickness}; pass metres, 0 or more.`);
  if (z > 0 && thickness <= z) {
    const v2 = speed * speed - w2 * thickness * thickness;
    return v2 > 0 ? Math.sqrt(v2) : 0;
  }
  const q = a / b;
  const v2 = (v1 * v1 + q) * exp(-2 * b * k * (thickness - z)) - q;
  return v2 > 0 ? Math.sqrt(v2) : 0;
}

/**
 * The slowest square strike, m/s, that gets a shot through `thickness` metres (0 or more) of a medium, by the same law
 * as `residualSpeed` (the fast tier): past the crater v1^2 = (a / b)(exp(2 b A (h - z) / m) - 1), and the crater's own
 * stiffness within it. 0 for a liquid, which never stops a shot. A plate at `fidelity` `'high'` (the default) is worked
 * by its cavity law (`plateBallisticLimit`).
 * @throws MargoError (`unsupported`) for a shot, a thickness or a fidelity out of range.
 */
export function ballisticLimit(
  target: Medium,
  shot: Shot,
  thickness: number,
  fidelity: StrikeFidelity = 'high',
): number {
  if (fine(target, fidelity)) return plateBallisticLimit(target as Plate, shot, thickness);
  const { k, a, b, z } = law(target, shot, 0);
  if (!(thickness >= 0 && thickness <= 1e4))
    throw ballisticsError(`A thickness is ${thickness}; pass metres, 0 to 1e4.`);
  if (!(a > 0)) return 0;
  if (thickness <= z) return thickness * Math.sqrt((k * a) / z);
  const v12 = (a / b) * (exp(2 * b * k * (thickness - z)) - 1);
  return Math.sqrt(v12 * (1 + z * k * b) + z * k * a);
}

/**
 * The radius of the void a ball opens in a medium, m, at `depth` metres along its path from the face (default 0, the
 * mouth): R sqrt(1 + b v^2 / a) at the speed v it has there (Didion art. 183), so the ball's own radius where it
 * stops, and wider the faster it is going. The void's volume is the energy the ball lost over the medium's strength.
 * It is the void as the ball makes it: earth and masonry keep most of it, oak closes behind the ball to an opening
 * "scarcely sufficient for measuring the depth" (Ordnance Manual, 1861), and pine keeps about the ball's own.
 * @throws MargoError (`unsupported`) for a liquid (no strength keeps no hole) or a depth below 0.
 */
export function holeRadius(target: Medium, shot: Shot, speed: number, depth = 0): number {
  if (!(target.strength > 0))
    throw ballisticsError(`${target.name} has no strength and keeps no hole; pass a solid medium.`);
  // Didion's hole is his law's: the speed there by the same closed form.
  const left = residualSpeed(target, shot, speed, depth, 'fast');
  return 0.5 * shot.diameter * Math.sqrt(1 + (target.inertia * left * left) / target.strength);
}
