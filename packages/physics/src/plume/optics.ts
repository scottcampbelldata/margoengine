// The colour of a plume from what it carries (FIRE-03): the soot of the explosive and the dust of the ground, mixed by
// how much light each takes out, seen as a thick scattering cloud (docs/clean-room.md):
// - Soot: TNT's oxygen-poor detonation leaves 3.65 mol of solid carbon a mole, 0.193 of its mass (D. L. Ornellas,
//   "Calorimetric determination of the heat and products of detonation for explosives", LLNL UCRL-52821, 1982, as
//   restated by A. L. Kuhl et al., UCRL-K-131748, 1998, pp. 2-3, read). Fresh soot takes out 7.5 m^2/g at 550 nm by
//   absorption, falling as 1 / wavelength, and scatters a quarter of what it takes out (T. C. Bond and R. W. Bergstrom,
//   "Light absorption by carbonaceous particles: an investigative review", Aerosol Sci. Technol. 40, 27-67, 2006,
//   sections 7.3, 7.4 and 9.1, read).
// - Dust: mineral dust takes out 0.68 m^2/g, the observation-constrained global mean (A. A. Adebiyi et al., Atmos. Chem.
//   Phys. 20, 829-863, 2020, section 3.2.2, read), the same at every visible wavelength (coarse grains, a model choice).
//   Its single-scattering albedo falls with its free iron oxide (haematite and goethite, mass percent) as 1 - 0.038 f at
//   470 nm, 1 - 0.029 f at 520 nm and 1 - 0.013 f at 660 nm (C. Di Biagio et al., Atmos. Chem. Phys. 19, 15503-15531,
//   2019, Table 6, read): red dust is darker in the blue.
// - The cloud: a mixture's albedo w is its scattering over its extinction; a cloud too thick to see through reflects
//   r0 = (1 - g) / (1 + g), g = sqrt(1 - w) (B. Hapke, "Bidirectional reflectance spectroscopy 1. Theory", J. Geophys.
//   Res. 86(B4), 3039-3054, 1981, the diffusive reflectance). Red, green and blue are taken at 660, 520 and 470 nm, the
//   wavelengths the dust fit gives (a model choice: display primaries are not single wavelengths).
// - The dust a burst lofts: 0.2 to 0.5 Tg a megaton for a high-yield surface burst, 0.3 likely (National Research
//   Council, "The Effects on the Atmosphere of a Major Nuclear Exchange", National Academies Press, 1985, chapter 4
//   "Dust", pp. 17-35, https://doi.org/10.17226/540), so 0.3 kg a kg of TNT equivalent. Taken down to kilotons and to
//   chemical charges as a model choice: the cloud's dust is what the burst's own heat carries up.
import { plumeError } from './errors.js';

/** Solid carbon left by TNT's detonation, kg a kg (Ornellas 1982): the soot before any burns in the air. */
export const TNT_SOOT_YIELD = 0.193;
/** The wavelengths, nm, red, green and blue are taken at. */
export const PLUME_WAVELENGTHS: readonly [number, number, number] = Object.freeze([660, 520, 470]) as never;

/** Fresh soot: absorption at 550 nm, m^2/kg, and its single-scattering albedo (Bond and Bergstrom 2006). */
const SOOT_ABSORPTION = 7500;
const SOOT_ALBEDO = 0.25;
/** Dust lofted into a burst's cloud, kg a kg of TNT equivalent: NRC (1985) chapter 4's likely 0.3 Tg/Mt (0.2 to 0.5). */
export const BURST_DUST_YIELD = 0.3;
/** Mineral dust's extinction, m^2/kg (Adebiyi et al. 2020). */
const DUST_EXTINCTION = 680;
/** The fall of dust's albedo per percent of free iron oxide at 660, 520 and 470 nm (Di Biagio et al. 2019, Table 6). */
const IRON_SLOPE: readonly [number, number, number] = [0.013, 0.029, 0.038];

/** What a plume carries. */
export interface PlumeLoad {
  /** Soot, kg (for TNT, {@link TNT_SOOT_YIELD} of its mass less what burns). */
  readonly soot: number;
  /** Mineral dust, kg. */
  readonly dust: number;
  /** The dust's free iron oxide, mass percent, 0 to 20 (0 for white dust, a few percent for red). Default 0. */
  readonly ironOxide?: number;
}

/**
 * The mineral dust a burst of `tnt` kg TNT equivalent lofts into its cloud, kg: {@link BURST_DUST_YIELD} of it (NRC 1985,
 * from surface bursts; 0.2 to 0.5 kg a kg, so within 0.67 to 1.67 times this). With its soot (TNT_SOOT_YIELD) it is the
 * load of `plumeAlbedo`: a TNT burst's cloud is near black (Hapke albedo about 0.1), its soot outweighing its dust.
 * @throws MargoError (`unsupported`) for a yield that is not a finite number 0 or more.
 * @example
 * const color = plumeAlbedo({ soot: TNT_SOOT_YIELD * 1000, dust: burstDust(1000), ironOxide: 3 }); // a tonne of TNT
 */
export function burstDust(tnt: number): number {
  if (!(tnt >= 0 && Number.isFinite(tnt)))
    throw plumeError(`A burst's yield is kilograms of TNT equivalent, 0 or more (got ${tnt}); pass it.`);
  return BURST_DUST_YIELD * tnt;
}

/**
 * The single-scattering albedo of a plume's load at red, green and blue (660, 520 and 470 nm).
 * @throws MargoError (`unsupported`) for a load it cannot use.
 */
export function plumeScattering(load: PlumeLoad): [number, number, number] {
  const soot = load?.soot,
    dust = load?.dust,
    iron = load?.ironOxide ?? 0;
  if (!(soot >= 0 && Number.isFinite(soot)) || !(dust >= 0 && Number.isFinite(dust)) || !(soot + dust > 0))
    throw plumeError(
      `A plume's load is soot and dust in kilograms, each 0 or more and not both 0 (got ${soot} and ${dust}); pass them.`,
    );
  if (!(iron >= 0 && iron <= 20))
    throw plumeError(`A plume's ironOxide is the dust's free iron oxide, 0 to 20 mass percent (got ${iron}).`);
  return PLUME_WAVELENGTHS.map((nm, c) => {
    const sootExtinction = (soot * SOOT_ABSORPTION * (550 / nm)) / (1 - SOOT_ALBEDO),
      dustExtinction = dust * DUST_EXTINCTION,
      dustAlbedo = Math.max(0, 1 - IRON_SLOPE[c]! * iron);
    return (sootExtinction * SOOT_ALBEDO + dustExtinction * dustAlbedo) / (sootExtinction + dustExtinction);
  }) as [number, number, number];
}

/**
 * The colour of a plume too thick to see through, as linear RGB reflectance 0 to 1: Hapke's diffusive reflectance of its
 * load's single-scattering albedo at 660, 520 and 470 nm. Soot alone gives about 0.07, white dust alone 1.
 * @throws MargoError (`unsupported`) for a load it cannot use.
 * @example
 * const color = plumeAlbedo({ soot: 0.193 * 1000, dust: 20000, ironOxide: 3 }); // a tonne of TNT in red earth
 */
export function plumeAlbedo(load: PlumeLoad): [number, number, number] {
  return plumeScattering(load).map((w) => {
    const g = Math.sqrt(1 - w);
    return (1 - g) / (1 + g);
  }) as [number, number, number];
}
