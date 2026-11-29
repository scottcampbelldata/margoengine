// How deep a round shot goes into wood, earth and masonry (BREAK-05): the Metz law of 1834 to 1835.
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
import { atan, exp, ln } from '@margoengine/math/pinned';
import { ballisticsError } from './errors.js';
import type { Shot } from './flight.js';

/** A solid medium as a ball meets it: a resistance of `strength + inertia v^2` on the ball's great circle. */
export interface Medium {
  /** The medium's name, for messages. */
  readonly name: string;
  /** The resistance at rest, Pa (Didion's alpha), 1e4 to 1e10; 0 for a liquid (`WATER`). */
  readonly strength: number;
  /** The resistance that grows with the square of the speed, kg/m^3 (Didion's beta), 1 to 1e5. */
  readonly inertia: number;
}

/** A medium from its two constants in SI: the resistance at rest, Pa, and the v^2 term, kg/m^3. */
export function medium(name: string, strength: number, inertia: number): Medium {
  if (!(strength >= 1e4 && strength <= 1e10))
    throw ballisticsError(`Medium ${name} has a strength of ${strength}; pass pascals from 1e4 to 1e10.`);
  if (!(inertia >= 1 && inertia <= 1e5))
    throw ballisticsError(`Medium ${name} has an inertia term of ${inertia}; pass kg/m^3 from 1 to 1e5.`);
  return { name, strength, inertia };
}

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
 * law's dv/dt = -(A / m)(a + b v^2), integrated between the two speeds.
 */
export function passageTime(target: Medium, shot: Shot, speed: number, left: number): number {
  const k = reach(shot, speed),
    a = target.strength,
    b = target.inertia;
  if (!(left > 0 && left <= speed))
    throw ballisticsError(`A speed left is ${left}; pass m/s above 0, no more than the striking speed.`);
  if (!(a > 0)) return (1 / left - 1 / speed) / (k * b);
  const s = Math.sqrt(b / a);
  return (atan(speed * s) - atan(left * s)) / (k * Math.sqrt(a * b));
}

/** What a ball does in a medium deep enough to stop it. */
export interface Penetration {
  /** How deep it goes, m, along its path from the face. */
  readonly depth: number;
  /** How long it takes to stop, s. */
  readonly time: number;
}

// The ball's great circle over its mass, m^2/kg, and its striking speed, checked.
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
 * How deep a ball striking square at `speed` (m/s, 0 to 1000) goes into a medium thick enough to stop it, and how
 * long it takes: depth m / (2 b A) ln(1 + b v^2 / a) and time m / (A sqrt(a b)) atan(v sqrt(b / a)), with a the
 * medium's strength, b its inertia term and A the ball's great circle. Measured from 120 to 540 m/s with 12 and
 * 24-pounder balls; below about 150 m/s it reads up to a tenth shallow in earth (Didion art. 179).
 */
export function penetration(target: Medium, shot: Shot, speed: number): Penetration {
  const k = reach(shot, speed),
    a = target.strength,
    b = target.inertia;
  // A liquid (no strength) never stops a ball by this law.
  if (!(a > 0))
    return speed > 0 ? { depth: Number.POSITIVE_INFINITY, time: Number.POSITIVE_INFINITY } : { depth: 0, time: 0 };
  return {
    depth: ln(1 + (b * speed * speed) / a) / (2 * b * k),
    time: atan(speed * Math.sqrt(b / a)) / (k * Math.sqrt(a * b)),
  };
}

/**
 * The speed a ball has left after `thickness` metres (0 or more) of a medium, m/s: 0 when it lodges. From the same
 * law, v^2 + a / b falls as exp(-2 b A z / m) along the path.
 */
export function residualSpeed(target: Medium, shot: Shot, speed: number, thickness: number): number {
  const k = reach(shot, speed);
  if (!(thickness >= 0)) throw ballisticsError(`A thickness is ${thickness}; pass metres, 0 or more.`);
  const q = target.strength / target.inertia;
  const v2 = (speed * speed + q) * exp(-2 * target.inertia * k * thickness) - q;
  return v2 > 0 ? Math.sqrt(v2) : 0;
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
  const left = residualSpeed(target, shot, speed, depth);
  return 0.5 * shot.diameter * Math.sqrt(1 + (target.inertia * left * left) / target.strength);
}
