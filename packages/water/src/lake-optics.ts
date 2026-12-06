// Measured inherent optical properties of water for the lamp-lit underwater view (@margoengine/water/lamps), and the
// Fournier-Forand particle phase function solved for a backscatter fraction. Every number below is from a cited
// measurement; the sources and licences are in THIRD-PARTY-NOTICES.md and docs/clean-room.md (water lamps).
//
// - Pure water absorption: Pope and Fry 1997, "Absorption spectrum (380-700 nm) of pure water. II. Integrating cavity
//   measurements", Applied Optics 36(33), 8710-8723, doi:10.1364/AO.36.008710 (table at omlc.org/spectra/water).
// - Pure water scattering: Morel 1974, "Optical properties of pure water and pure sea water", in Optical Aspects of
//   Oceanography (Jerlov and Steemann Nielsen, eds.), 1-24: b_w(lambda) = 0.00288 (lambda / 500)^-4.32 m^-1 for fresh
//   water, with the phase function (1 + 0.835 cos^2 psi) normalised over the sphere.
// - Lake Superior: Mouw, Ciochetto, Grunert and Yu 2017, "Expanding understanding of optical variability in Lake
//   Superior with a 4-year dataset", Earth System Science Data 9, 497-509, doi:10.5194/essd-9-497-2017 (CC BY 3.0),
//   Table 2, profiled mid-depth (10-50 m) means over 106 stations, 2013-2016: a_p(441) 0.071, a_CDOM(441) 0.102,
//   b_bp(440) 0.0129, c_nw(444) 0.680 m^-1. Non-water scattering is c_nw - a_nw = 0.680 - 0.169 = 0.511 m^-1.
// - Spectral shapes, from 441 nm: CDOM absorption exp(-0.014 (lambda - 441)) (Bricaud, Morel and Prieur 1981,
//   "Absorption by dissolved organic matter of the sea (yellow substance) in the UV and visible domains", Limnology and
//   Oceanography 26(1), 43-53); particle absorption exp(-0.0123 (lambda - 441)) (Babin et al. 2003, "Variations in the
//   light absorption coefficients of phytoplankton, nonalgal particles, and dissolved organic matter in coastal waters
//   around Europe", JGR 108(C7), 3211, the mean nonalgal slope); particle scattering (441 / lambda)^1 (Babin, Morel,
//   Fournier-Sicre, Fell and Stramski 2003, "Light scattering properties of marine particles in coastal and open ocean
//   waters as related to the particle mass concentration", Limnology and Oceanography 48(2), 843-859).
// - Channels: linear sRGB at the dominant wavelengths of its primaries, 610, 550 and 465 nm.
// - Particle phase: Fournier and Forand 1994, "Analytic phase function for ocean water", Ocean Optics XII, Proc. SPIE
//   2258, 194-201, in the form and backscatter fraction of Mobley, Sundman and Boss 2002, "Phase function effects on
//   oceanic light fields", Applied Optics 41(6), 1035-1050, doi:10.1364/AO.41.001035; n = 1.10 and mu = 3.5835 give
//   Petzold's average particle phase function (Petzold 1972, "Volume scattering functions for selected ocean waters",
//   SIO Ref. 72-78), backscatter fraction 0.0183.
import { rangeError } from '../../shared/errors.js';

/** Three linear channels, red, green, blue. */
export type Channels = readonly [number, number, number];

/** The inherent optical properties of a water body, per metre, linear RGB. */
export interface WaterOptics {
  /** Total absorption, water included, m^-1. */
  readonly absorption: Channels;
  /** Scattering by water molecules, m^-1 (Morel's phase function). */
  readonly waterScattering: Channels;
  /** Scattering by particles, m^-1 (Fournier-Forand phase function). */
  readonly particleScattering: Channels;
  /** Particle backscatter fraction b_bp / b_p, 0.001..0.2. */
  readonly backscatterFraction: number;
}

/** The wavelengths, nm, the three channels stand for. */
export const CHANNEL_WAVELENGTHS: Channels = [610, 550, 465];
/** Pope and Fry 1997 pure water absorption at 610, 550 and 465 nm, m^-1 (their table, 1/cm times 100). */
export const PURE_WATER_ABSORPTION: Channels = [0.2644, 0.0565, 0.01011];

const morel = (lambda: number): number => 0.00288 * Math.pow(lambda / 500, -4.32);
const each = (f: (lambda: number) => number): Channels => {
  const [r, g, b] = CHANNEL_WAVELENGTHS;
  return [f(r), f(g), f(b)];
};

/** Pure fresh water alone: Pope and Fry absorption and Morel scattering, no particles. */
export const pureWater: WaterOptics = Object.freeze({
  absorption: PURE_WATER_ABSORPTION,
  waterScattering: each(morel),
  particleScattering: [0, 0, 0] as Channels,
  backscatterFraction: 0.0183,
});

/**
 * Lake Superior below the surface layer: Mouw et al. 2017 Table 2 mid-depth (10-50 m) means, spread over the channels
 * with the cited spectral shapes. Total attenuation about 0.65, 0.51 and 0.62 m^-1 (red, green, blue): green carries
 * farthest, and a lamp's red is gone first.
 */
export const lakeSuperior: WaterOptics = Object.freeze({
  absorption: each((lambda) => {
    const k = PURE_WATER_ABSORPTION[CHANNEL_WAVELENGTHS.indexOf(lambda)]!;
    return k + 0.102 * Math.exp(-0.014 * (lambda - 441)) + 0.071 * Math.exp(-0.0123 * (lambda - 441));
  }),
  waterScattering: each(morel),
  particleScattering: each((lambda) => 0.511 * (441 / lambda)),
  backscatterFraction: 0.0129 / 0.511,
});

/** Pope and Fry 1997 pure water absorption at 660 nm, the red source of a Sea Tech transmissometer, m^-1. */
export const PURE_WATER_ABSORPTION_660 = 0.41;
/** Beam attenuation of offshore deep Lake Superior at 660 nm, m^-1, read from Hawley 2000 Fig. 2 (about 0.4 to 0.5). */
export const OFFSHORE_BEAM_ATTENUATION_660 = 0.45;
/** CDOM absorption at 441 nm for offshore water: Mouw et al. 2017 Table 2 mid-depth mean less one SD, 0.102 - 0.043. */
export const OFFSHORE_CDOM_441 = 0.059;
// Particle beam attenuation at 660 nm: the measured total less pure water (Pope and Fry 0.41, Morel 0.00088) and CDOM.
const particles660 =
  OFFSHORE_BEAM_ATTENUATION_660 -
  PURE_WATER_ABSORPTION_660 -
  0.00288 * Math.pow(660 / 500, -4.32) -
  OFFSHORE_CDOM_441 * Math.exp(-0.014 * (660 - 441));
// At 441 nm by the (441 / lambda)^1 particle slope; split into absorption and scattering by the Mouw et al. mid-depth
// mean ratio a_p / c_p = 0.071 / (0.680 - 0.102).
const particles441 = (particles660 * 660) / 441,
  particleAbsorption441 = (particles441 * 0.071) / (0.68 - 0.102),
  particleScattering441 = particles441 - particleAbsorption441;

/**
 * Offshore deep Lake Superior, the water over a wreck at 160 m: the default of LampWater. Built from a measured beam
 * attenuation at depth, Hawley 2000 ("Sediment resuspension near the Keweenaw Peninsula, Lake Superior during the fall
 * and winter 1990-1991", Journal of Great Lakes Research 26(4), 495-505, Fig. 2: about 0.45 per metre at 660 nm through
 * 75 m of water 91 m deep, "very low from top to bottom", no bottom nepheloid layer outside the last metre; Link 1994,
 * J. Great Lakes Res. 20(4), 667-670, found offshore deep transmission unchanged with depth). Less pure water and CDOM
 * that leaves particle attenuation of about 0.037 per metre at 660 nm; at 441 nm the water's non-water attenuation is
 * then 0.114 per metre, at the bottom of the range Mouw et al. 2017 measured at mid-depth (minimum 0.113), as offshore
 * water should be. CDOM is the mid-depth mean less one standard deviation (the mean holds river-plume stations). Total
 * attenuation about 0.31, 0.11 and 0.11 per metre (red, green, blue): blue-green light carries some 9 m per
 * attenuation length, the way the survey footage shows the hull, and red is gone first.
 */
export const lakeSuperiorOffshore: WaterOptics = Object.freeze({
  absorption: each((lambda) => {
    const k = PURE_WATER_ABSORPTION[CHANNEL_WAVELENGTHS.indexOf(lambda)]!;
    return (
      k +
      OFFSHORE_CDOM_441 * Math.exp(-0.014 * (lambda - 441)) +
      particleAbsorption441 * Math.exp(-0.0123 * (lambda - 441))
    );
  }),
  waterScattering: each(morel),
  particleScattering: each((lambda) => particleScattering441 * (441 / lambda)),
  backscatterFraction: 0.0129 / 0.511,
});

/** Fournier-Forand parameters for a backscatter fraction: relative index n and Junge slope mu. */
export interface ForandParameters {
  readonly n: number;
  readonly mu: number;
  /** (3 - mu) / 2. */
  readonly nu: number;
  /** 4 / (3 (n - 1)^2): delta = k sin^2(psi / 2). */
  readonly k: number;
  /** The weight of the (3 cos^2 psi - 1) term: (1 - d180^nu) / (16 pi (d180 - 1) d180^nu). */
  readonly tail: number;
}

const forandB = (n: number, mu: number): number => {
  const nu = (3 - mu) / 2,
    d90 = (4 / (3 * (n - 1) ** 2)) * 0.5;
  return 1 - (1 - d90 ** (nu + 1) - 0.5 * (1 - d90 ** nu)) / ((1 - d90) * d90 ** nu);
};

/**
 * The Fournier-Forand parameters with backscatter fraction `fraction` at n = 1.10 (Mobley et al. 2002 fix n and
 * solve mu; B rises with mu at fixed n). Bisection on their equation for B, to float64 rounding.
 * @throws RangeError for a fraction outside 0.001..0.2.
 */
export function forandFor(fraction: number): ForandParameters {
  if (!(fraction >= 0.001 && fraction <= 0.2))
    throw rangeError(
      'A particle backscatter fraction must be in 0.001..0.2; Petzold average particles are 0.0183',
      'geometry',
    );
  const n = 1.1;
  let lo = 3.0001,
    hi = 5.5;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (forandB(n, mid) < fraction) lo = mid;
    else hi = mid;
  }
  const mu = (lo + hi) / 2,
    nu = (3 - mu) / 2,
    k = 4 / (3 * (n - 1) ** 2),
    d180 = k;
  return { n, mu, nu, k, tail: (1 - d180 ** nu) / (16 * Math.PI * (d180 - 1) * d180 ** nu) };
}

/** The Fournier-Forand phase function, sr^-1, at scattering angle psi (radians, above 0), in float64. The pass floors psi at 0.5 mrad. */
export function forandPhase(p: ForandParameters, psi: number): number {
  const s = Math.sin(psi / 2) ** 2,
    d = p.k * s,
    dn = d ** p.nu;
  return (
    (p.nu * (1 - d) - (1 - dn) + (d * (1 - dn) - p.nu * (1 - d)) / s) / (4 * Math.PI * (1 - d) ** 2 * dn) +
    p.tail * (3 * Math.cos(psi) ** 2 - 1)
  );
}

/** Morel's pure water phase function, sr^-1: (1 + 0.835 cos^2 psi) / (4 pi (1 + 0.835 / 3)). */
export function waterPhase(psi: number): number {
  return (1 + 0.835 * Math.cos(psi) ** 2) / (4 * Math.PI * (1 + 0.835 / 3));
}

/**
 * The volume scattering function of a medium, m^-1 sr^-1, per channel: water molecules plus particles.
 */
export function volumeScattering(optics: WaterOptics, psi: number, out: number[] = [0, 0, 0]): number[] {
  const f = forandFor(optics.backscatterFraction),
    pw = waterPhase(psi),
    pp = forandPhase(f, psi);
  for (let i = 0; i < 3; i++) out[i] = optics.waterScattering[i]! * pw + optics.particleScattering[i]! * pp;
  return out;
}

/** Beam attenuation c = a + b, m^-1 per channel. */
export function attenuation(optics: WaterOptics): Channels {
  const a = optics.absorption,
    w = optics.waterScattering,
    p = optics.particleScattering;
  return [a[0] + w[0] + p[0], a[1] + w[1] + p[1], a[2] + w[2] + p[2]];
}

/** Validates a WaterOptics record. @throws RangeError naming the field. */
export function validateOptics(o: WaterOptics, owner: string): void {
  if (!o || typeof o !== 'object')
    throw rangeError(`${owner} water needs a WaterOptics record, e.g. lakeSuperior`, 'geometry');
  for (const name of ['absorption', 'waterScattering', 'particleScattering'] as const) {
    const v = o[name];
    if (!v || v.length !== 3 || !Array.from(v).every((x) => Number.isFinite(x) && x >= 0 && x <= 100))
      throw rangeError(`${owner} water.${name} needs three finite per-metre channels in 0..100`, 'geometry');
  }
  if (!(o.backscatterFraction >= 0.001 && o.backscatterFraction <= 0.2))
    throw rangeError(`${owner} water.backscatterFraction must be in 0.001..0.2`, 'geometry');
}
