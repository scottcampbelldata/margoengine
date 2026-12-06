/// <reference lib="esnext.disposable" preserve="true" />
// A smoke column from one call: soft lit puffs that rise by the buoyant plume law, widen as they entrain air, lean
// with the wind and level off in stable air. Sources (papers, read as text; no code; docs/clean-room.md "Smoke column"):
// - B. R. Morton, G. I. Taylor and J. S. Turner, "Turbulent gravitational convection from maintained and instantaneous
//   sources", Proc. R. Soc. Lond. A 234(1196), 1-23, 1956, https://doi.org/10.1098/rspa.1956.0011: the plume above a
//   point source of buoyancy in calm air entrains at a rate alpha w (alpha 0.093), so its radius grows as
//   (6/5) alpha z and its rise speed falls as z^(-1/3).
// - G. A. Briggs, "Plume Rise", USAEC Critical Review Series TID-25075, 1969, https://www.osti.gov/biblio/4743102: the
//   buoyancy flux F = g Q_H / (pi c_p rho T) of a heat emission Q_H (eq. 4.20), MTT's entrainment constant 0.093
//   (eq. 4.22); in a wind U the bent-over plume's "2/3 law" rise 1.6 F^(1/3) U^(-1) x^(2/3) (eq. 4.31), whose
//   characteristic radius is gamma z with gamma about 0.5 (eq. 4.23); in stable air of stability s = (g / T) dtheta/dz
//   the final rise 5.0 F^(1/4) s^(-3/8) in calm air (eq. 4.25) and 2.9 (F / (U s))^(1/3) in a wind (eq. 5.7).
// - R. L. Alpert, "Calculation of response time of ceiling-mounted fire detectors", Fire Technology 8(3), 181-195,
//   1972, https://doi.org/10.1007/BF02590543: where a fire's plume meets a flat ceiling H metres over it, it turns into
//   a jet that runs out under the ceiling at 0.96 (Q / H)^(1/3) m/s within r / H 0.15 of the axis and
//   0.195 Q^(1/3) H^(1/2) / r^(5/6) beyond (Q the fire's heat release, kW).
// - M. A. Delichatsios, "The flow of fire gases under a beamed ceiling", Combustion and Flame 43, 1-10, 1981,
//   https://doi.org/10.1016/0010-2180(81)90002-X: between two walls (a corridor, a beam channel) the radial ceiling jet
//   turns along the channel into a one-dimensional flow, which no longer thins as 1 / distance. Here it keeps the speed
//   Alpert's radial jet has where it meets the walls (continuity at constant width and depth).
//
// The column's rise at age t is the lower of the calm plume (MTT, from a virtual origin z0 = r0 / ((6/5) alpha) below
// a source of radius r0) and the bent-over plume (Briggs, x = U t, from the virtual origin where gamma z = r0), capped
// at the stable final rise: a plume rises straight off its source, bends over as the wind takes it and levels off
// where it is no lighter than the air. Each puff is a `VFX` particle; its speed over life follows the column's rise
// speed and its size grows with the column's radius (`overLife`), so the column of puffs is the plume. The horizontal velocity
// relaxes toward the wind (`VFXOptions.wind`), so the column leans atan(U / w). A puff is a parcel of air, so in calm
// air too its horizontal velocity relaxes, toward rest, with the same 0.25 s time constant (Crowe et al., Multiphase
// Flows with Droplets and Particles, 2nd ed., CRC 2011, eq. 1.5): the curl-noise churn then stirs the column instead
// of adding up, over a minute's life, into a walk of hundreds of metres that laid the smoke along the ground and over
// the camera as a dark veil (KB-FIRE-SMOKEVEIL1).
//
// A puff is one of the plume's large eddies, not the whole column (KB-VFX-SMOKEROD1: puffs the column's full width,
// about 1,200 of them on top of each other, drew a smooth rod with no structure across it). Sources:
// - J. S. Turner, Buoyancy Effects in Fluids, Cambridge University Press, 1973, ch. 6: the largest eddies of a plume
//   are comparable to its local width and grow with it, which is what makes its entrainment self-similar.
// - G. S. Bhat and R. Narasimha, "A volumetrically heated jet: large-eddy structure and entrainment characteristics",
//   J. Fluid Mech. 325, 303-330, 1996, https://doi.org/10.1017/S0022112096008130: the coherent structures are of the
//   order of the local width in an unheated jet and about half of it where the flow is heated (as summarised by
//   arXiv:1911.10828, https://arxiv.org/abs/1911.10828).
// - S. B. Chandrasekhara and B. R. Ramaprian, plane plume measurements (as summarised in the same search): buoyancy
//   makes the integral scale about 15% larger than a jet's and the edge intermittency bell-shaped, not top-hat.
// - MTT 1956 and P. N. Papanicolaou and E. J. List, "Investigations of round vertical turbulent buoyant jets",
//   J. Fluid Mech. 195, 341-391, 1988, https://doi.org/10.1017/S0022112088002447: the mean profile across a plume is
//   Gaussian, so the column fades at its edge rather than ending at a wall.
// So a puff is `eddy` (default 0.5) of the column's width, born over the source's cross-section within (1 - eddy) of
// its radius, and carried out with the column as it widens (`overLife.expand`): at every age the puffs' centres span
// the column and their edges reach its radius, and the soft puffs overlapping at random give the bell-shaped mean
// edge. A puff carries the smoke a full-width puff would, on eddy^2 of its area, so its optical depth is 1 / eddy^2
// times as much (opacity 1 - (1 - opacity)^(1 / eddy^2)) and the column's mean darkness stays what `opacity` set.
//
// The churn (`turbulence`, curl noise) is an acceleration. Across the column the wind's 0.25 s drag bounds it; along the
// rise nothing did, so over a minute's life it walked puffs up to 1,000 m above or below the column's rise at the
// Fauld crater fires' 2.5 m/s^2 (and about 200 m at the default 0.4), standing a white rod four times the plume's
// height over them. A puff's rise speed now relaxes toward the column's with the same 0.25 s (`overLife.follow`, to the
// roof under a `ceiling`, where the layer's drag and buoyancy take over), so
// the churn is a wobble of about turbulence / 4 m/s about the rise: at the plume's centreline the measured turbulence
// intensity is about 0.3 of the mean rise speed (George, Alpert and Tamanini, "Turbulence measurements in an
// axisymmetric buoyant plume", Int. J. Heat Mass Transfer 20(11), 1145-1154, 1977,
// https://doi.org/10.1016/0017-9310(77)90123-9), which a churn of a few m/s^2 on a rise of several m/s matches.
//
// Meanders (`turbulence`, now a share of the measured churn, default 1). The churn was one fixed 0.4 m/s^2 in eddies
// 8 source radii across: a wobble of 0.1 m/s on a rise of 10 m/s, and eddies that did not grow with the column, so a
// big column rose as a smooth straight rod with a flat top (Fauld fr058). A plume's turbulence is a share of its rise
// speed at every height and its large eddies are about a puff wide, growing with it, so the churn now follows both:
// - Strength: the rms of the three components at the centreline, sqrt((u'^2 + 2 v'^2) / 3) = 0.24 of the mean rise
//   speed, from 0.32 along the rise and 0.19 across it (A. Shabbir and W. K. George, "Experiments on a round turbulent
//   buoyant plume", J. Fluid Mech. 275, 1-32, 1994, https://doi.org/10.1017/S0022112094002260; NASA TM 105955,
//   https://ntrs.nasa.gov/citations/19930007195). The 0.25 s drag holds a puff's velocity at the churn / 4, and the
//   noise's three octaves have an rms of sqrt(21) / 4 per unit, so the churn is 4 x 0.24 x w / (sqrt(21) / 4), with w
//   the rise speed at the puff's age (`overLife.turbulence`).
// - Size: a puff crosses the frozen noise at the rise speed w, meeting a new eddy every 1 / (w f) seconds; a real eddy
//   of size L carries it for its turnover time L / u' (H. Tennekes and J. L. Lumley, "A First Course in Turbulence",
//   MIT Press, 1972, ch. 1 and 8), so f = u' / (w L) = 0.24 / L, with L a puff's width, growing with the column
//   (`overLife.frequency`, 1 / size). A puff then strays about its own width (u' x L / u'), and puffs at one height
//   stray together: the column meanders, and its top, where puffs of one age stray apart, is ragged.
//
// Dilution (`dilution`, default 1). Every puff drew at its birth opacity however large it grew, while the number of
// puffs a sight line crosses rises with height (rate / w of them a metre, each wider), so a column drew as dark at its
// top as at its foot and ended flat where its puffs' life ran out (Fauld fr058). The plume entrains clear air (MTT
// 1956), so a tracer's concentration falls as z^(-5/3) in the pure plume (its flux c w b^2 is conserved with
// w ~ z^(-1/3), b ~ z; Papanicolaou and List 1988 measured it) and the optical depth across the column, c x b, as
// z^(-2/3). A puff is a parcel that keeps its soot as it grows, so its own optical depth falls as 1 / size^2; summed
// over the puffs a sight line crosses that gives the same z^(-2/3) (smoke.test.js "dilution" checks it).
//
// Breakup and life (`ambient`, `lifetime`). Dilution alone never ends a column: across it the optical depth falls only
// as 1 / (|v| b) (puffs a metre of path, rate / |v|, each of optical depth ~ 1 / b^2 over a width ~ b), so a calm 5 MW
// column took 50 minutes to fade to sight and a 330 MW one never did, and a fixed 60 s life cut every column off flat
// at the height it reached by then (Fauld fr058). The air's own turbulence ends a plume: its rise finishes where the
// ambient's dissipation rate of turbulent kinetic energy exceeds the plume's own, which "breaks up" the plume's
// structure, and from there the ambient eddies spread it (the breakup model: G. A. Briggs, "Plume rise predictions",
// Lectures on Air Pollution and Environmental Impact Analyses, AMS, 1975, and "Plume rise and buoyancy effects", 1984;
// J. C. Weil, "Plume rise", Lectures on Air Pollution Modeling, AMS, 1988; as summarised in D. Anfossi et al., "Plume
// Rise", ch. 6 of Air Quality Modeling vol. I, 2003, https://www.apsi.tech/material/modeling/PlumeRise.pdf, section
// 2.3.1, whose eq. 39 is Briggs' neutral breakup rise h = 1.2 (F / (U u*^2))^(3/5) (z_s + h)^(2/5)).
// - The plume's dissipation rate, as for any turbulent flow, scales as its velocity cubed over its eddy size
//   (Tennekes and Lumley 1972, ch. 1; Van Dop 1992's W^2 / T_p in Anfossi eq. 91): eps_p = c w^3 / b with b the
//   column's radius, its largest eddies' size. c = 0.8 makes the bent-over plume (b = 0.5 z) break up where Briggs'
//   eq. 39 has it: there the 2/3 law gives z = 1.82 F / (U c'^2 u*^2) where w = c' u*, which is 1.2^(5/3) F / (U u*^2)
//   for c' = 1.16, and 2 c w^3 / z = u*^3 / (0.4 z) gives c = 0.4^-1 / (2 x 1.16^3) = 0.8.
// - The ambient's, in the surface layer of neutral air: eps_a = u*^3 / (k z) with von Karman's k = 0.4 and z the
//   height above the ground (H. A. Panofsky and J. A. Dutton, Atmospheric Turbulence, Wiley, 1984, ch. 7), here the
//   rise plus the source radius (a fire on the ground). `ambient` is the air's vertical turbulence sigma_w = 1.25 u*
//   (Panofsky and Dutton's neutral ratio, which fauld-explosion's boundary layer uses too); by default it follows the
//   wind U at the source by the log law u* = k U / ln(10 m / 0.05 m), a 10 m wind over grassland. Calm air has none:
//   on the Beaufort scale, force 0 is the calm in which smoke rises vertically (WMO, Manual on Codes, No. 306).
// - Past breakup the column stops rising (Briggs: the rise is asymptotic there; the column levels off as in stable air)
//   and widens by the ambient eddies as a cloud of size b in the inertial range does, by Richardson's law
//   <r^2> = g eps t^3, so b^(2/3) grows by g^(1/3) eps_a^(1/3) a second (L. F. Richardson, "Atmospheric diffusion shown
//   on a distance-neighbour graph", Proc. R. Soc. Lond. A 110(756), 709-737, 1926,
//   https://doi.org/10.1098/rspa.1926.0043; g about 0.5, J. P. L. C. Salazar and L. R. Collins, "Two-particle dispersion
//   in isotropic turbulent flows", Annu. Rev. Fluid Mech. 41, 405-432, 2009,
//   https://doi.org/10.1146/annurev.fluid.40.111406.102224), and its puffs churn by the ambient's sigma_w.
// - A puff lives, by default, until the column's contrast across it falls to 2%, the threshold contrast of sight
//   (H. Koschmieder, "Theorie der horizontalen Sichtweite", Beitr. Phys. freien Atmos. 12, 1924): {@link smokeLifetime},
//   at most 3,600 s. The column's optical depth across at age t is its `opacity`'s at the source times
//   (|v0| / |v|) (b / b0)^(1 - 2 dilution), |v| the puffs' speed along the path (rise and wind).
//
// Survivors (`retire`). High up a column the puffs a sight line crosses grow in number as rate x b / |v| (z^(4/3) in
// the calm plume), each fainter, so the top drew as the mean of many faint puffs, an even haze (Fauld fr057). A real
// plume's large eddies stay few and dense, with clear air between them and a sharp edge (S. Corrsin and A. L. Kistler,
// "Free-stream boundaries of turbulent flows", NACA Report 1244, 1955, https://ntrs.nasa.gov/citations/19930092246:
// the turbulent front is sharp and the flow at the edge intermittent), because eddies pair and merge as they grow
// (G. L. Brown and A. Roshko, "On density effects and large structure in turbulent mixing layers", J. Fluid Mech.
// 64(4), 775-816, 1974, https://doi.org/10.1017/S002211207400190X; C. D. Winant and F. K. Browand, "Vortex pairing",
// J. Fluid Mech. 63(2), 237-255, 1974, https://doi.org/10.1017/S0022112074001121), so the eddies in a stretch of
// column as long as it is wide stay about as many as fill it once: (2 b x pi b^2) / ((4/3) pi (eddy b)^3) =
// 1.5 / eddy^3 (12 at eddy 0.5), a model choice. So puffs retire at random past that count (`curves.survive`) and the
// survivors take the retired puffs' cover: a survivor's opacity is the puff's over the share drawn, so the light a
// column lets through on average is unchanged (the Poisson mean exp(-lambda alpha)), its rise and size curves too, and
// no more puffs retire than opaque survivors can cover (KB-VFX-SMOKEORDER1).
import type { EngineKernel } from '@margoengine/core';
import { engineRuntime, type Engine, type EnginePlugin } from '@margoengine/core/extension';
import { finiteVector } from '@margoengine/math/validate';
import {
  VFX,
  type FogLike,
  type VFXLightSource,
  type VFXLit,
  type VFXNodes,
  type VFXOptions,
  type VFXTexture,
  type VFXWind,
} from '@margoengine/vfx/base';
import { curves } from '@margoengine/vfx/curves';
import { soft } from '@margoengine/vfx/soft';
import { lit } from '@margoengine/vfx/lit';
import { overLife } from '@margoengine/vfx/over-life';
import { nodes } from '@margoengine/vfx/nodes';
import { schedule } from '@margoengine/vfx/schedule';
import { obstacles } from '@margoengine/vfx/obstacles';
import { textureFeature } from '@margoengine/vfx/texture';
import { detail } from '@margoengine/vfx/detail';

type Vec3 = readonly [number, number, number];

/**
 * Still-air drag on a puff's horizontal velocity, per second: the 0.25 s relaxation `VFXOptions.wind` gives toward a
 * wind, here toward rest when there is none.
 */
const STILL_AIR_DRAG = 4;
/** MTT 1956's entrainment constant for a plume in calm air (Briggs 1969 eq. 4.22). */
export const PLUME_ENTRAINMENT = 0.093;
/** Briggs 1969's radius of a bent-over plume over its rise (eq. 4.23, about 0.5 from the TVA photographs). */
export const BENT_PLUME_RADIUS = 0.5;
/** Briggs 1969's "2/3 law" constant: rise 1.6 F^(1/3) U^(-1) x^(2/3) (eq. 4.31). */
export const TWO_THIRDS_LAW = 1.6;
/** Briggs 1969's final rise in stable calm air, 5.0 F^(1/4) s^(-3/8) (eq. 4.25). */
export const STABLE_CALM_RISE = 5.0;
/** Briggs 1969's final rise in stable air with a wind, 2.9 (F / (U s))^(1/3) (eq. 5.7). */
export const STABLE_WIND_RISE = 2.9;
const GRAVITY = 9.81,
  AIR_DENSITY = 1.225,
  AIR_HEAT = 1005;
/** A puff's width as a share of the column's: about half in a heated plume (Bhat and Narasimha 1996). */
export const DEFAULT_EDDY = 0.5;
/**
 * The smallest puff over the largest by default (`SmokeOptions.sizeRange`). A turbulent plume's billows are not one
 * size: its edge is a fractal surface of dimension 2.36 measured in jets, wakes, mixing layers and boundary layers
 * (K. R. Sreenivasan and C. Meneveau, "The fractal facets of turbulence", J. Fluid Mech. 173:357-386, 1986), so the
 * count of billows goes as s^(2 - D) from the large eddies ({@link DEFAULT_EDDY} of the column) down. Below an eighth
 * of the eddy the puff's own edge noise (`detail`) draws the finer scales, so the puffs stop there: the cut is a model
 * choice, the law between is measured (KB-VFX-PUFFSIZES1).
 */
export const SMOKE_SIZE_RANGE = 1 / 8;
/**
 * A round plume's turbulence at its centreline as a share of the mean rise speed, the three components' rms
 * sqrt((u'^2 + 2 v'^2) / 3) of Shabbir and George's 0.32 along the rise and 0.19 across it (1994; George, Alpert and
 * Tamanini 1977 measured 0.28 along it).
 */
export const PLUME_TURBULENCE = Math.sqrt((0.32 ** 2 + 2 * 0.19 ** 2) / 3);
/** The rms of one component of the simulation's three-octave curl noise per unit of `turbulence`: sqrt(1 + 1/4 + 1/16). */
const CURL_RMS = Math.sqrt(21) / 4;

/** Half the size of the box that stands for the roof, metres: past any distance a puff travels in its life. */
const ROOF_HALF = 1e5;
/**
 * The stiffness, 1/s^2, that holds a puff at its layer's height under a roof: a hot layer is buoyant and stably
 * stratified, so a puff stirred out of it returns. With the drag of 4 a second the return is critically damped.
 */
const LAYER_STIFFNESS = (STILL_AIR_DRAG * STILL_AIR_DRAG) / 4;
/**
 * The across-gallery share of the jet's direction: puffs leave the plume in a narrow fan, which fills the gallery from
 * wall to wall within a few widths, and run along it.
 */
const GALLERY_SPREAD = 0.35;
/**
 * How far along a gallery a puff's own side reaches, in gallery half widths (two: the gallery's width, past a meander's
 * sway of about a puff's width), so the share that leaves each way is the column's halves', not where it leans.
 */
const GALLERY_SIDE = 2;
/** Seconds over which the roof's forces come on after a puff arrives. */
const ARRIVE_RAMP = 0.5;
/** Samples of the speed and size curves over a puff's life (the most `overLife` takes). */
const SAMPLES = 32;
/** Seconds a new puff takes to show fully: smoke leaves the flames already dense (KB-VFX-SMOKEROPE1: the old ramp was a fifth of the life, 12 s of a 60 s life). */
export const SMOKE_FADE_IN = 1;
/**
 * The share of a fire's heat it radiates (Drysdale, An Introduction to Fire Dynamics, 3rd ed., Wiley 2011, ch. 2: 0.2
 * to 0.4 for hydrocarbon and wood flames; McGrattan, Baum and Hamins, NISTIR 6546, 2000: about 0.3 falling for very
 * large fires). The column's glow from below radiates this over the convective 0.7 of the release.
 */
export const RADIANT_FRACTION = 0.3;
/**
 * The luminance of a sooty flame, cd/m^2: about 10,000, as measured on a candle's brightest part (J. Hollan, "Luminances
 * of a flame of a candle", 2006, https://amper.ped.muni.cz/light/luminance/candle/, at most 2 x 10^4) and as Planck's
 * law gives a blackbody near 1,500 K over the photopic curve (CIE 1931); soot glowing at the flame's temperature is
 * what a flame shows (Drysdale 2011, ch. 2). Its glow on a column is this light, not its radiant watts (KB-VFX-GLOWLUX1).
 */
export const FLAME_LUMINANCE = 1e4;
/**
 * The noon sun's illuminance on the ground, lux, which the glow is a share of: 133,775 lux above the air (S. Darula,
 * R. Kittler and C. A. Gueymard, "Reference luminous solar constant and solar luminance for illuminance calculations",
 * Solar Energy 79(5):559-565, 2005, https://doi.org/10.1016/j.solener.2005.01.004: 133.8 klx) times e^-0.21 through a
 * clear sky with the sun at the zenith, 108,437 lux (Janiczek and DeYoung, USNO Circular 171, 1987): the sky's
 * `SUN_ILLUMINANCE`, its sun light of 1 times `lighting.intensity`, so a fire's light and the sun's share one scale
 * (KB-SKY-NIGHTGAIN1; it was 10^5, 8% under the sky's).
 */
export const NOON_ILLUMINANCE = 133775 * Math.exp(-0.21);
/**
 * A fire's mean visible flame height, metres, from its total heat release `watts` over a source `diameter` metres:
 * 0.235 Q^(2/5) - 1.02 D with Q in kW (G. Heskestad, "Luminous heights of turbulent diffusion flames", Fire Safety
 * Journal 5(2):103-108, 1983, https://doi.org/10.1016/0379-7112(83)90002-4), 0 where a wide, weak fire stands no
 * flame above its flamelets.
 * @example flameHeight(5e6, 4); // a house fire of 5 MW over 4 m: about 3 m
 */
export function flameHeight(watts: number, diameter: number): number {
  return Math.max(0, 0.235 * Math.max(watts / 1000, 0) ** 0.4 - 1.02 * diameter);
}
/**
 * The glow's power for `VFXLit.glow`: the watts a point would radiate for its irradiance P / (4 pi d^2), as a share of
 * the noon sun's 1,000 W/m^2, to match the flame's light on the column. A flame of luminance L and area A seen from d
 * gives the illuminance L A / d^2 (a small source's), a share L A / (E_noon d^2) of the noon sun, so P = 4,000 pi L A /
 * E_noon. The flame's outline is a cone's, half its diameter times its {@link flameHeight}. A fire's radiant watts
 * (0.3 of its release) are mostly infrared: taken as sunlight they lit the smoke 10 m over a 5 MW (convective) fire
 * 4 m across at 1.7 times the noon sun, where its 4.1 m flames' light gives 0.8%, 208 times less (KB-VFX-GLOWLUX1).
 * @param watts The fire's total heat release, W (`Smoke` passes `heat` / 0.7).
 */
export function glowPower(watts: number, diameter: number): number {
  return (4000 * Math.PI * FLAME_LUMINANCE * 0.5 * diameter * flameHeight(watts, diameter)) / NOON_ILLUMINANCE;
}
/** von Karman's constant. */
const KARMAN = 0.4;
/** sigma_w / u* in neutral air (Panofsky and Dutton 1984). */
export const SIGMA_W_RATIO = 1.25;
/** The ground's roughness length under the default `ambient`, metres: grassland. */
export const SMOKE_ROUGHNESS = 0.05;
/** c of the plume's dissipation rate c w^3 / b, set so the bent-over plume breaks up at Briggs' neutral rise (module notes). */
export const BREAKUP_DISSIPATION = 0.8;
/** Richardson's constant g of <r^2> = g eps t^3 (Salazar and Collins 2009). */
export const RICHARDSON = 0.5;
/** The threshold contrast of sight (Koschmieder 1924): a column fainter than this across is gone. */
export const VISIBLE_CONTRAST = 0.02;
/** The longest default life, seconds. */
const LONGEST_LIFE = 3600;

/** The first interval of a 60 s life's 32 samples, seconds: a longer life's samples crowd toward birth to keep it. */
const FIRST_SAMPLE = 60 / (SAMPLES - 1);
/**
 * Where a column's 32 curve samples sit over a `lifetime`-second life (`overLife.spacing`, `curves.spacing`): sample k
 * at normalized life (k / 31)^spacing, with the first interval a 60 s life's 1.94 s, so a long life resolves its young
 * column as a minute's life did; 1 (even) at 60 s or less. A 3,600 s life's even samples were 116 s apart, and the
 * column's first minute, its rise, width and fade, came from one straight segment (KB-VFX-SMOKELIFE1).
 */
export function smokeSpacing(lifetime: number): number {
  return Math.min(8, Math.max(1, Math.log(lifetime / FIRST_SAMPLE) / Math.log(SAMPLES - 1)));
}

/**
 * A puff's opacity over its normalized life, 32 samples at the {@link smokeSpacing} of the life: full after
 * {@link SMOKE_FADE_IN} seconds whatever the lifetime (within the first sample's interval: a life past 31 s starts
 * part-opaque, with the fade's mean opacity over that interval), then the column's old shape (full to 0.4 of the
 * life, 0.85 at 0.6, 0.5 at 0.8, gone at the end).
 */
export function smokeAlphaCurve(lifetime: number): number[] {
  const out: number[] = [],
    tail = [1, 1, 1, 0.85, 0.5, 0],
    spacing = smokeSpacing(lifetime);
  for (let k = 0; k < SAMPLES; k++) {
    const u = (k / (SAMPLES - 1)) ** spacing,
      x = u * 5,
      i = Math.min(4, Math.floor(x)),
      shape = tail[i]! + (tail[i + 1]! - tail[i]!) * (x - i);
    out.push(Math.max(0, Math.min(1, Math.min(1, (u * lifetime) / SMOKE_FADE_IN) * shape)));
  }
  // The first interval of a long life is wider than the fade: its start takes the value whose straight line to the
  // next sample has the fade's mean opacity there (1 - F / spacing), so a puff is not hidden for a whole sample.
  out[0] = Math.max(0, 1 - SMOKE_FADE_IN / (lifetime * (1 / (SAMPLES - 1)) ** spacing));
  return out;
}

/**
 * A puff's opacity once it has grown `size` times its birth size, from `opacity` at birth: it keeps the soot it was
 * born with while the plume entrains clear air into it (Morton, Taylor and Turner 1956), so its optical depth falls as
 * 1 / size^2 and its opacity is 1 - (1 - opacity)^(size^-2). Summed over the puffs a sight line crosses, the column's
 * optical depth then falls as the plume's tracer concentration times its width, z^(-5/3) x z = z^(-2/3) in the pure
 * plume (MTT 1956; Papanicolaou and List 1988 measured the z^(-5/3) concentration). `dilution` 0..1 is the share of
 * that kept (the exponent is size^(-2 dilution)); 0 holds the opacity.
 */
export function dilutedOpacity(opacity: number, size: number, dilution = 1): number {
  if (!(opacity > 0)) return 0;
  if (opacity >= 1) return 1;
  return 1 - Math.pow(1 - opacity, Math.pow(Math.max(size, 1e-6), -2 * dilution));
}

/**
 * Buoyancy flux F, m^4/s^3, of a heat emission: F = g Q / (pi c_p rho T) (Briggs 1969 eq. 4.20), with sea-level air
 * (rho 1.225 kg/m^3, c_p 1,005 J/(kg K)). A 1 MW fire gives about 8.8.
 * @param heat Convective heat release, watts, 0 or more.
 * @param airTemperature Air temperature, kelvin. Default 288.15.
 */
export function buoyancyFlux(heat: number, airTemperature = 288.15): number {
  if (!(heat >= 0 && Number.isFinite(heat)))
    throw new RangeError('Smoke heat must be a finite number of watts, 0 or more');
  if (!(airTemperature > 0 && Number.isFinite(airTemperature)))
    throw new RangeError('Smoke airTemperature must be a finite temperature above 0 K');
  return (GRAVITY * heat) / (Math.PI * AIR_DENSITY * AIR_HEAT * airTemperature);
}

/**
 * The stability s, 1/s^2, of air whose potential temperature rises `lapse` kelvin a metre: s = (g / T) dtheta/dz
 * (Briggs 1969). Neutral air is 0; an isothermal layer (dtheta/dz about 0.0098 K/m) gives about 3.3e-4.
 */
export function airStability(lapse: number, airTemperature = 288.15): number {
  if (!Number.isFinite(lapse) || lapse < 0)
    throw new RangeError('Smoke lapse must be a finite rise of 0 or more kelvin a metre');
  return (GRAVITY / airTemperature) * lapse;
}

/** The column at one age, from {@link plumeRise}. */
export interface PlumePoint {
  /** Height above the source, metres. */
  rise: number;
  /** Rise speed, m/s. */
  speed: number;
  /** Column radius, metres. */
  radius: number;
  /** True where the bent-over plume (the wind's) is the lower one. */
  bent: boolean;
  /** True where the column has stopped rising: its final rise in stable air, or past breakup. */
  level: boolean;
  /** True past breakup, where the ambient's turbulence has taken over from the plume's own ({@link plumeRise} `ambient`). */
  broken: boolean;
}

/** The rise of a plume no ambient turbulence breaks up (calm or bent over, whichever is lower), into `p`. */
function riseOf(seconds: number, flux: number, wind: number, radius: number, p: PlumePoint): PlumePoint {
  const a = PLUME_ENTRAINMENT,
    W = Math.cbrt((25 * flux) / (48 * a * a)),
    z0 = radius / (1.2 * a),
    t = Math.max(0, seconds),
    Z = t > 0 ? ((4 / 3) * W * t + z0 ** (4 / 3)) ** 0.75 : z0,
    calm = Z - z0,
    calmSpeed = W / Math.cbrt(Z);
  p.rise = calm;
  p.speed = calmSpeed;
  p.radius = 1.2 * a * Z;
  p.bent = false;
  if (wind > 1e-6) {
    // The bent-over plume from its own virtual origin: the 2/3 law's radius gamma z is r0 a time tv before the
    // source, so the column leaves the source at its width and at a finite speed.
    const k = TWO_THIRDS_LAW * Math.cbrt(flux / wind),
      zv = radius / BENT_PLUME_RADIUS,
      tv = (zv / k) ** 1.5,
      bent = k * (t + tv) ** (2 / 3) - zv,
      bentSpeed = ((2 / 3) * k) / Math.cbrt(t + tv);
    // At the source both rises are 0: the slower one is the one the column follows from there.
    if (t > 0 ? bent < calm : bentSpeed < calmSpeed) {
      p.rise = bent;
      p.speed = bentSpeed;
      p.radius = BENT_PLUME_RADIUS * (bent + zv);
      p.bent = true;
    }
  }
  return p;
}

/** The ambient's dissipation rate at `height` metres over the ground for a vertical turbulence `ambient` (module notes). */
const ambientDissipation = (ambient: number, height: number): number =>
  (ambient / SIGMA_W_RATIO) ** 3 / (KARMAN * Math.max(height, 1e-3));

/**
 * The age, seconds, at which the plume's own dissipation rate falls below the ambient's ({@link plumeRise} `ambient`):
 * Infinity without ambient turbulence or past 100,000 s. The ratio of the two only falls as the plume rises.
 */
export function breakupAge(flux: number, wind: number, radius: number, ambient: number): number {
  if (!(ambient > 0) || !(flux > 0)) return Infinity;
  const p: PlumePoint = { rise: 0, speed: 0, radius: 0, bent: false, level: false, broken: false },
    over = (t: number): boolean => {
      riseOf(t, flux, wind, radius, p);
      return (BREAKUP_DISSIPATION * p.speed ** 3) / p.radius < ambientDissipation(ambient, p.rise + radius);
    };
  if (over(0)) return 0;
  let lo = 0,
    hi = 1;
  while (!over(hi)) {
    lo = hi;
    hi *= 2;
    if (hi > 1e5) return Infinity;
  }
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (over(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * The smoke column `seconds` after a puff left the source: the lower of the calm plume of MTT 1956 and the bent-over
 * plume of Briggs 1969, ending at breakup where the air's own turbulence takes over and capped at Briggs' final rise in
 * stable air (see the module notes), with its radius.
 * @param flux Buoyancy flux, m^4/s^3 ({@link buoyancyFlux}), 0 or more.
 * @param wind Wind speed, m/s, 0 or more (0 is calm: no bending).
 * @param radius Source radius, metres, above 0.
 * @param stability Air stability s, 1/s^2, 0 or more ({@link airStability}); 0 is neutral (no ceiling). Default 0.
 * @param ambient The air's vertical turbulence sigma_w, m/s, 0 or more ({@link windTurbulence}): past breakup the
 * column stops rising and widens by Richardson's law. Default 0 (no breakup).
 * @param breakup The breakup age when the caller has it ({@link breakupAge}); computed when omitted.
 */
export function plumeRise(
  seconds: number,
  flux: number,
  wind: number,
  radius: number,
  stability = 0,
  out?: PlumePoint,
  ambient = 0,
  breakup = breakupAge(flux, wind, radius, ambient),
): PlumePoint {
  const p = out ?? { rise: 0, speed: 0, radius: 0, bent: false, level: false, broken: false };
  p.level = false;
  p.broken = false;
  const t = Math.max(0, seconds);
  if (t > breakup) {
    // Past breakup: the rise it reached, no rise speed, and a width the ambient's eddies grow (Richardson).
    riseOf(breakup, flux, wind, radius, p);
    const eps = ambientDissipation(ambient, p.rise + radius);
    p.radius = (p.radius ** (2 / 3) + Math.cbrt(RICHARDSON * eps) * (t - breakup)) ** 1.5;
    p.speed = 0;
    p.level = true;
    p.broken = true;
  } else riseOf(t, flux, wind, radius, p);
  if (stability > 0) {
    const ceiling =
      wind > 1e-6
        ? Math.min(
            STABLE_WIND_RISE * Math.cbrt(flux / (wind * stability)),
            STABLE_CALM_RISE * flux ** 0.25 * stability ** -0.375,
          )
        : STABLE_CALM_RISE * flux ** 0.25 * stability ** -0.375;
    if (p.rise >= ceiling) {
      // Levelled off: the column spreads at the height it reached and stops rising.
      p.rise = ceiling;
      p.speed = 0;
      p.level = true;
    }
  }
  return p;
}

/**
 * The ambient turbulence sigma_w, m/s, that a wind of `wind` m/s at 10 m over ground of roughness `roughness` metres
 * gives in neutral air: 1.25 u* with u* = 0.4 U / ln(10 / z0) (Panofsky and Dutton 1984). 0 in calm air.
 */
export function windTurbulence(wind: number, roughness = SMOKE_ROUGHNESS): number {
  return wind > 0 ? (SIGMA_W_RATIO * KARMAN * wind) / Math.log(10 / roughness) : 0;
}

/** {@link smokeLifetime}'s settings beyond the plume's. */
export interface SmokeLifetimeOptions {
  /** Air stability s, 1/s^2 ({@link airStability}). Default 0. */
  stability?: number;
  /** The share of a puff's thinning kept, 0..1 ({@link SmokeOptions.dilution}). Default 1. */
  dilution?: number;
  /** The air's vertical turbulence sigma_w, m/s. Default {@link windTurbulence} of the wind. */
  ambient?: number;
}

/**
 * The age, seconds, at which a column's contrast across it falls to {@link VISIBLE_CONTRAST} (see the module notes), at
 * most 3,600 and at least {@link SMOKE_FADE_IN}: the default `lifetime` of {@link Smoke} under open sky. The column's
 * optical depth at age t is its source opacity's times (|v0| / |v|) (b / b0)^(1 - 2 dilution), |v| = hypot(rise
 * speed, wind), checked each second.
 * @param opacity The column's opacity at the source, 0..1 ({@link SmokeOptions.opacity}).
 * @example smokeLifetime(buoyancyFlux(5e6), 3, 2, 0.5); // a house fire's column in a 3 m/s wind, in seconds
 */
export function smokeLifetime(
  flux: number,
  wind: number,
  radius: number,
  opacity: number,
  options: SmokeLifetimeOptions = {},
): number {
  const { stability = 0, dilution = 1, ambient = windTurbulence(wind) } = options;
  if (!(opacity > 0)) return SMOKE_FADE_IN;
  const tau = opacity >= 1 ? Infinity : -Math.log(1 - opacity),
    end = -Math.log(1 - VISIBLE_CONTRAST),
    breakup = breakupAge(flux, wind, radius, ambient),
    p = plumeRise(0, flux, wind, radius, stability, undefined, ambient, breakup),
    v0 = Math.hypot(p.speed, wind),
    b0 = p.radius;
  for (let t = 1; t <= LONGEST_LIFE; t++) {
    plumeRise(t, flux, wind, radius, stability, p, ambient, breakup);
    const v = Math.hypot(p.speed, wind);
    if (v > 0 && tau * (v0 / v) * (p.radius / b0) ** (1 - 2 * dilution) <= end) return Math.max(SMOKE_FADE_IN, t);
  }
  return LONGEST_LIFE;
}

/**
 * The speed of the jet a fire's plume turns into under a flat ceiling, m/s (Alpert 1972): 0.96 (Q / H)^(1/3) within
 * r / H 0.15 of the plume's axis, 0.195 Q^(1/3) H^(1/2) / r^(5/6) beyond.
 * @param heat The fire's heat release, watts, 0 or more.
 * @param height The ceiling's height over the fire, metres, above 0.
 * @param distance Horizontal distance from the plume's axis, metres, 0 or more. Default `height`.
 * @example ceilingJetSpeed(1e6, 3); // about 1.35 m/s, 3 m out under a ceiling 3 m over a 1 MW fire
 */
export function ceilingJetSpeed(heat: number, height: number, distance = height): number {
  if (!(heat >= 0 && Number.isFinite(heat)))
    throw new RangeError('Smoke heat must be a finite number of watts, 0 or more');
  if (!(height > 0 && Number.isFinite(height)))
    throw new RangeError('Smoke ceiling height must be a finite number of metres above 0');
  if (!(distance >= 0 && Number.isFinite(distance)))
    throw new RangeError('Smoke ceiling distance must be a finite number of metres, 0 or more');
  const q = heat / 1000;
  return distance <= 0.15 * height
    ? 0.96 * Math.cbrt(q / height)
    : (0.195 * Math.cbrt(q) * Math.sqrt(height)) / distance ** (5 / 6);
}

/**
 * Where a column under a roof stops rising, `headroom` metres over its source: the rise at which the plume, widening by
 * (6/5) alpha a metre from the source radius, has its top at the roof, and that radius, the smoke layer's.
 */
function underRoof(headroom: number, radius: number, halfWidth: number): { rise: number; radius: number } {
  const spread = 1.2 * PLUME_ENTRAINMENT,
    rise = Math.max(0, (headroom - radius) / (1 + spread));
  // A layer between walls is no wider than the gallery.
  return { rise, radius: Math.min(halfWidth, radius + spread * rise) };
}

/** A huge box that stands for one face: the roof, or a gallery wall. */
interface Slab {
  kind: 'box';
  center: [number, number, number];
  halfSize: [number, number, number];
}
const slab = (): Slab => ({ kind: 'box', center: [0, 0, 0], halfSize: [ROOF_HALF, ROOF_HALF, ROOF_HALF] });

/** The roof as an obstacle and the node constants of the layer under it, all rewritten in place each frame. */
interface Roof {
  readonly box: Slab;
  /** The gallery's two walls; undefined under an open roof. */
  readonly walls: readonly [Slab, Slab] | undefined;
  /** The jet's direction mask: [1, 0, 1] radial, or mostly along the gallery. */
  readonly spread: [number, number, number];
  /** Minus the layer's centre over the source, and half the side reach along a gallery. */
  readonly from: [number, number, number];
  /** Along a gallery its axis times the side reach ({@link GALLERY_SIDE}); 0 under an open roof. */
  readonly side: [number, number, number];
  /** Minus the age at which a puff arrives in the layer, seconds. */
  readonly arrive: { op: 'const'; value: number };
  /** The jet's acceleration against the still-air drag, on x and z. */
  readonly push: [number, number, number];
}

/**
 * The layer under a roof as node operators after the still-air drag's four: a gate from 0 to 1 as a puff's age passes
 * its arrival, times the jet's push outward from the plume's axis, the drag on the rise speed and the buoyancy that
 * holds the puff at the layer's height. In a gallery the side a puff leaves by is its own (`random`), as each part of an
 * impinging column turns away from where the column meets the roof: by its offset from the source's axis alone, a
 * meander that carried the column a metre to one side sent every puff of those seconds that way, and the layer ran
 * out one way at a time with gaps of several metres along it (KB-VFX-SMOKEGPU1).
 */
const layerNodes = (roof: Roof): VFXNodes['graph'] => [
  // 4..6: the puff from the layer's centre over the source, less half the side reach along a gallery
  { op: 'attribute', value: 'position' },
  { op: 'const', value: roof.from },
  { op: 'add', inputs: [4, 5] },
  // 7..15: the gate, the age past the arrival in ramps, held to 0..1
  { op: 'attribute', value: 'age' },
  roof.arrive,
  { op: 'add', inputs: [7, 8] },
  { op: 'const', value: 1 / ARRIVE_RAMP },
  { op: 'mul', inputs: [9, 10] },
  { op: 'const', value: 0 },
  { op: 'max', inputs: [11, 12] },
  { op: 'const', value: 1 },
  { op: 'min', inputs: [13, 14] },
  // 16..19: along a gallery, the puff's own side: its offset plus (random - 1/2) of the side reach
  { op: 'attribute', value: 'random' },
  { op: 'const', value: roof.side },
  { op: 'mul', inputs: [16, 17] },
  { op: 'add', inputs: [6, 18] },
  // 20..24: outward, mostly along the gallery between two walls
  { op: 'const', value: roof.spread },
  { op: 'mul', inputs: [19, 20] },
  { op: 'normalize', inputs: [21] },
  { op: 'const', value: roof.push },
  { op: 'mul', inputs: [22, 23] },
  // 25..29: the drag on the rise speed and the return to the layer, -k (dy + vy drag / k)
  { op: 'scale', inputs: [0], value: STILL_AIR_DRAG / LAYER_STIFFNESS },
  { op: 'add', inputs: [6, 25] },
  { op: 'const', value: [0, -LAYER_STIFFNESS, 0] },
  { op: 'mul', inputs: [26, 27] },
  { op: 'add', inputs: [24, 28] },
  // 30, 31: through the gate
  { op: 'mul', inputs: [29, 15] },
  { op: 'force', inputs: [30] },
];

/** Where the smoke comes from: a `Fire` of `@margoengine/vfx/fire` (its flames' position and wind). */
export interface SmokeSource {
  /** Hearth flames. */
  readonly particles: { readonly flames?: VFX };
  /** The flame volume of a large fire (`Fire` with a `flameLength`). */
  readonly flame?: { readonly options: { readonly position: Vec3; readonly wind?: VFXWind } };
}
/** Where a fire's flames are and the wind they lean in. */
const flameOf = (fire: SmokeSource | undefined): { position?: Vec3; wind?: VFXWind } | undefined =>
  (fire?.particles.flames?.options as { position?: Vec3; wind?: VFXWind } | undefined) ?? fire?.flame?.options;

/** The walls of a gallery under a roof ({@link SmokeOptions.gallery}). */
export interface SmokeGallery {
  /** The world axis the gallery runs along. */
  axis: 'x' | 'z';
  /** The world coordinates of its two walls on the other horizontal axis (z for `axis: 'x'`), the lower first. */
  walls: readonly [number, number];
}

/**
 * `Smoke.attach` settings. `position` or `fire` is required. Read every frame (change a field and the next frame shows
 * it) except `lifetime`, `prewarm`, `texture`, `lights`, `shadows` and `depth`, which are read at attach, as is
 * whether there is a `ceiling` (its height is read every frame).
 */
export interface SmokeOptions {
  /** The source, world units (the top of the fire). Default: the fire's flames' position. */
  position?: Vec3;
  /**
   * A `Fire` to feed the column: the column stands on its flames and follows their wind (the fire's own, or the one a
   * `WeatherDrive` writes) unless the smoke has a wind of its own. Default none.
   */
  fire?: SmokeSource;
  /** Convective heat release, watts, 0 or more: it sets the rise. Default 5,000,000 (a house fire); 20,000 with `fire` (a wood hearth). */
  heat?: number;
  /** Source radius, metres, above 0. Default 2; 0.3 with `fire`. */
  radius?: number;
  /** Air temperature, kelvin, for the buoyancy flux. Default 288.15. */
  airTemperature?: number;
  /**
   * Air stability s = (g / T) dtheta/dz, 1/s^2, 0 or more ({@link airStability}): above 0 the column levels off at
   * Briggs' final rise and spreads there. Default 0 (neutral air, no ceiling).
   */
  stability?: number;
  /**
   * The world height of a flat roof over the source, metres: a room, a tunnel, a deck. The column stops where its top
   * meets the roof, widens no further, and runs out under it in every direction at Alpert's ceiling jet speed
   * ({@link ceilingJetSpeed} of the whole heat release, `heat` over 0.7), staying under the roof. A source at or over
   * the roof spreads under it at once. Default none: open sky (without it a column indoors climbs through the roof,
   * and its old puffs, metres wide, hide what is under it).
   */
  ceiling?: number;
  /**
   * Two walls under the `ceiling`: a tunnel, a corridor, a mine drift. The layer turns along the gallery in both
   * directions instead of running out as a disc, so it stays dense far from the fire; no puff passes a wall or grows
   * wider than the gallery. Chosen at attach with a `ceiling`; its fields are read every frame. Default none.
   */
  gallery?: SmokeGallery;
  /**
   * The wind, `[x, z]` m/s or `{sample(x, y, z, t)}` (a `WindField` fits): the column bends over by Briggs' law and
   * leans atan(U / w). Default none, and then a `WeatherDrive` in the scene writes the weather's wind; a wind given
   * here overrides the weather (the rule of `Fire`).
   */
  wind?: VFXWind;
  /**
   * Seconds a puff lives: the column's height is its rise at this age. Above 0, at most 3,600. Read at attach. Default:
   * the age at which the column's contrast across it falls to 2% ({@link smokeLifetime} of the attach-time heat, wind,
   * radius, opacity, stability, dilution and `ambient`), so a column ends where it fades from sight, not flat at a
   * fixed age; 60 under a `ceiling`. The puff slots are `rate x lifetime`: a calm column that never fades lives
   * 3,600 s, 72,000 slots at the default rate (`docs/limits.md`).
   */
  lifetime?: number;
  /**
   * The air's own vertical turbulence sigma_w, m/s, 0 to 100: where the plume's own dissipation rate falls below the
   * air's, the column breaks up, stops rising and widens by the air's eddies, its puffs churned at sigma_w (Briggs 1975;
   * see {@link plumeRise}). Read every frame (the default `lifetime` reads it at attach). Default: the wind's in neutral
   * air over grassland ({@link windTurbulence}), 0 in calm air, where a column rises straight on (Beaufort force 0).
   */
  ambient?: number;
  /**
   * The share of the plume's eddy merging kept, 0..1: 1 retires puffs at random as the column grows, so a stretch of
   * column as long as it is wide holds about as many as fill it (1.5 / eddy^3), and the survivors carry the retired
   * puffs' soot, so high up it draws as a few dense lumps with clear air between them instead of an even haze; 0 keeps
   * every puff. Read every frame. Default 1.
   */
  retire?: number;
  /** Puffs born a second, above 0 (at most the capacity, `rate x lifetime`, that attach made). Default 20. */
  rate?: number;
  /**
   * The smallest puff over the largest, 1/64..1: a plume's billows span sizes from its large eddies down to where its
   * edge's noise takes over, and their sizes follow its fractal edge (count as s^(2 - D), D = 2.36: Sreenivasan and
   * Meneveau 1986; `curves.sizeRange` of `@margoengine/vfx/curves`). The sizes are scaled so the mean puff keeps the
   * eddy's area, so `rate` puffs still cover the column as one size did and a dense column stays opaque, and each puff
   * carries soot as its size, so the column's mean darkness stays what `opacity` set. At 1/8 they run from 0.22 to 1.75
   * times the eddy. Read every frame. Default {@link SMOKE_SIZE_RANGE} (1/8); 1 draws every puff the eddy's size.
   */
  sizeRange?: number;
  /** Smoke colour, linear RGB 0..1. Default [0.3, 0.29, 0.28] (wood smoke grey). */
  color?: Vec3;
  /**
   * Opacity of the column, 0..1, as one puff its full width would draw it; each eddy-sized puff carries that smoke on
   * its smaller area (see {@link SmokeOptions.eddy}). Default 0.5.
   */
  opacity?: number;
  /**
   * A puff's width as a share of the column's width at the same age, 0.05..1: the plume's large eddies (about half the
   * width in a heated plume, Bhat and Narasimha 1996; Turner 1973). The puffs spread across the column as it widens,
   * so it has structure across it; 1 draws each puff the column's full width. Default 0.5.
   */
  eddy?: number;
  /**
   * How much a puff thins as it grows, 0..1: 1 keeps the soot it was born with while the plume entrains clear air into
   * it, so its optical depth falls as 1 / size^2 and the column thins with height as a plume does (z^(-2/3) across it;
   * see {@link dilutedOpacity}); 0 draws every puff at its birth opacity whatever its size. Default 1.
   */
  dilution?: number;
  /**
   * Fine lumps on each puff's soft edge, 0..1 (`detail` of `@margoengine/vfx/detail`, the clouds' band-limited noise).
   * Read at attach. Default 0.6.
   */
  detail?: number;
  /**
   * The churn, as a share of a plume's measured turbulence, 0 or more: 1 stirs each puff by about 0.24 of the column's
   * rise speed at its height ({@link PLUME_TURBULENCE}, Shabbir and George 1994) in eddies a puff wide that grow with
   * the column, so it meanders and its top is ragged; 0 is a smooth column. Default 1.
   */
  turbulence?: number;
  /**
   * Fill the column before the first frame: true to its full height (simulated in steps of 0.1 s, or a 600th of a long
   * life, at most 0.25 s and at least a 10,000th of it; {@link prewarmSchedule}), or a number of seconds the source has been burning, 0 to `lifetime`, for a column that has only grown that far
   * (a still or a seek partway up its rise). Read at attach. Default true.
   */
  prewarm?: boolean | number;
  /**
   * The fire's glow on the column from below: the puffs are lit by a point source at the source position, softened
   * over the source radius (`VFXLit.glow`), giving the light of the fire's flames ({@link glowPower}: a sooty flame's
   * {@link FLAME_LUMINANCE} over its {@link flameHeight} outline), so the column's base is lit orange, faintly by day
   * and strongly at night. A multiplier of that power, 0 (off) to 10. Read every frame. Default 1.
   */
  glow?: number;
  /**
   * The engine sun intensity of the scene's noon sun, which the glow is referred to (`VFXLit.noon`): the sky's
   * `lighting.intensity`. Read every frame. Default pi.
   */
  noon?: number;
  /**
   * Light of the air round the column, red, green and blue shares of the noon sun's light (`VFXLit.air`): a firelit
   * pall lights the puffs inside it, so a column over a burning front is not lit by its base alone
   * (KB-VFX-COLUMNAMBIENT1). Read every frame; `FireFront.air` writes it. Default none.
   */
  air?: readonly [number, number, number];
  /**
   * The reflectance of the pall over the column, red, green and blue, each 0 to 1 (`VFXLit.airReflectance`): the
   * `air`'s light comes up from the fire and the pall sends back this share of it, so the puffs glow underneath
   * (KB-VFX-SMOKEFLAT1). Read every frame; `FireFront.airReflectance` writes it. Default `PALL_REFLECTANCE`.
   */
  airReflectance?: readonly [number, number, number];
  /**
   * The ground's albedo under the column, 0 to 1 (`VFXLit.ground`): the sky's ambient lights the puffs' tops and this
   * share of it their undersides (KB-VFX-SMOKEFLAT1). Read every frame. Default 0.2.
   */
  ground?: number;
  /** A puff sprite (RGBA8 sRGB, alpha the coverage), multiplied by the colour. Read at attach. Default: a soft disc. */
  texture?: VFXTexture;
  /** Point and spot lights on the puffs (`Clustered` of `@margoengine/clustered`). Read at attach. Default: the sun and ambient only. */
  lights?: VFXLightSource;
  /** Sun shadows on the puffs (`Shadows` of `@margoengine/shadows`). Read at attach. Default none. */
  shadows?: VFXLightSource;
  /** The scene depth (`DepthTexture` of `@margoengine/post/depth`): puffs fade 1 m before surfaces. Read at attach. Default: hard-edged. */
  depth?: () => GPUTexture | undefined;
}

const windSpeed = (wind: unknown, at: Vec3, time: number): number => {
  if (!wind) return 0;
  if (typeof wind === 'object' && 'sample' in (wind as object)) {
    const v = (wind as { sample(x: number, y: number, z: number, t: number): readonly number[] }).sample(
      at[0],
      at[1],
      at[2],
      time,
    );
    return Math.hypot(v[0], v[2]);
  }
  const v = wind as readonly number[];
  return Math.hypot(v[0], v[1]);
};
const unit = (v: number, label: string, min: number, max: number, open = false): number => {
  if (!(Number.isFinite(v) && (open ? v > min : v >= min) && v <= max))
    throw new RangeError(
      `Smoke ${label} is ${v}; pass a finite number ${open ? 'above' : 'from'} ${min} ${open ? 'and at most' : 'to'} ${max}`,
    );
  return v;
};

/**
 * The prewarm of a column `lifetime` seconds long: the seconds burned (all of the life for `true`) in steps of 0.1 s, or
 * a 600th of a long prewarm, at most 0.25 s so the still-air drag of 4 a second, stepped explicitly, stays stable
 * (dt x 4 at most 1), and at least a 10,000th of it, the schedule's limit. The 600th alone gave 1 to 6 s steps past a
 * 600 s life, which the schedule refuses (over 1 s) and the drag overshoots (KB-VFX-SMOKELIFE1).
 */
export function prewarmSchedule(
  prewarm: boolean | number | undefined,
  lifetime: number,
): { prewarm: number; step: number } {
  const seconds = typeof prewarm === 'number' ? Math.min(prewarm, lifetime) : lifetime;
  return { prewarm: seconds, step: Math.max(seconds / 10000, Math.min(0.25, Math.max(0.1, seconds / 600))) };
}

let nextId = 0;

/**
 * A smoke column: lit soft puffs (`@margoengine/vfx` particles with `lit`, `overLife` and `curves`) that rise by the
 * plume law of MTT 1956 and Briggs 1969 for the given heat, widen as they rise, lean with the wind and level off in
 * stable air. The wind is read each frame (its own, the fire's, or the weather's through a `WeatherDrive`), and the
 * column's speed and size curves are rewritten in place: no GPU object is made after attach. The same frames give the
 * same pictures.
 * @throws TypeError for a missing source or a position that is not three numbers; RangeError for an option out of range.
 * A plugin of the scene it is attached to: disposing that scene disposes the smoke.
 */
export class Smoke implements EnginePlugin {
  readonly name = 'vfx-smoke:' + nextId++;
  /** The puffs (`smoke.effect.setFog(fog)` fogs them). */
  readonly effect: VFX;
  /** Read every frame; see {@link SmokeOptions}. */
  readonly options: SmokeOptions;
  /** Puff slots, `rate x lifetime` at attach. */
  readonly capacity: number;
  private engine?: Engine;
  private disposed = false;
  private clock = 0;
  private readonly lifetime: number;
  private readonly speed: number[] = new Array(SAMPLES).fill(1);
  private readonly size: number[] = new Array(SAMPLES).fill(1);
  /** The churn's strength over life (the rise speed's share of the source's) and its eddies' frequency (1 / size). */
  private readonly churn: number[] = new Array(SAMPLES).fill(1);
  private readonly eddies: number[] = new Array(SAMPLES).fill(1);
  /** The rate the rise follows the column's at, per second over life: 0 from the roof on (see `write`). */
  private readonly follow: number[] = new Array(SAMPLES).fill(STILL_AIR_DRAG);
  /** The life's fade ({@link smokeAlphaCurve}) and the curve drawn: the fade times each age's dilution. */
  private readonly fade: number[];
  private readonly alpha: number[];
  /** The share of puffs still drawn over life (`curves.survive`), and a puff's opacity at birth. */
  private readonly survive: number[] = new Array(SAMPLES).fill(1);
  private born = 0;
  private readonly point: PlumePoint = { rise: 0, speed: 0, radius: 0, bent: false, level: false, broken: false };
  private readonly key = [NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN];
  private readonly velocity: [number, number, number] = [0, 0, 0];
  private readonly extent: [number, number, number] = [0, 0, 0];
  private readonly rgba: [number, number, number, number] = [0, 0, 0, 0];
  private readonly at: [number, number, number] = [0, 0, 0];
  private ownWind: VFXWind | undefined;
  /** The still-air drag on the puffs' horizontal velocity, per second, as a node constant: 0 while a wind applies. */
  private readonly still: [number, number, number] = [-STILL_AIR_DRAG, 0, -STILL_AIR_DRAG];
  private readonly lit: VFXLit;
  /** Undefined under open sky. */
  private readonly roof: Roof | undefined;
  private readonly glowAt: [number, number, number] = [0, 0, 0];
  private constructor(engine: EngineKernel, options: SmokeOptions) {
    const fire = options.fire;
    if (fire && !fire.particles?.flames && !fire.flame?.options)
      throw new TypeError('Invalid Smoke fire; pass a Fire from @margoengine/vfx/fire');
    this.options = options;
    if (options.gallery !== undefined && options.ceiling === undefined)
      throw new TypeError('Smoke gallery needs a ceiling; pass the roof as ceiling with the walls');
    this.roof =
      options.ceiling === undefined
        ? undefined
        : {
            box: slab(),
            walls: options.gallery === undefined ? undefined : [slab(), slab()],
            spread: [1, 0, 1],
            from: [0, 0, 0],
            side: [0, 0, 0],
            arrive: { op: 'const', value: 0 },
            push: [0, 0, 0],
          };
    this.lifetime = unit(
      options.lifetime ??
        (options.ceiling !== undefined
          ? 60
          : smokeLifetime(
              buoyancyFlux(this.heat(), options.airTemperature),
              this.wind(),
              this.radius(),
              options.opacity ?? 0.5,
              { stability: options.stability ?? 0, dilution: options.dilution ?? 1, ambient: this.ambient() },
            )),
      'lifetime',
      0,
      3600,
      true,
    );
    this.fade = smokeAlphaCurve(this.lifetime);
    this.alpha = [...this.fade];
    if (
      options.prewarm !== undefined &&
      typeof options.prewarm !== 'boolean' &&
      !(typeof options.prewarm === 'number' && options.prewarm >= 0 && Number.isFinite(options.prewarm))
    )
      throw new TypeError('Smoke prewarm must be true, false or the seconds the source has burned (0 or more)');
    const rate = unit(options.rate ?? 20, 'rate', 0, 100000, true);
    this.capacity = Math.max(64, Math.ceil(rate * this.lifetime * 1.05) + 16);
    this.lit = {
      wrap: 0.6,
      ...(options.lights ? { lights: options.lights } : {}),
      ...(options.shadows ? { shadows: options.shadows } : {}),
    };
    this.check();
    this.write();
    const vfx: VFXOptions = {
      capacity: this.capacity,
      rate,
      position: [...this.at],
      velocity: [...this.velocity],
      spread: 0,
      gravity: [0, 0, 0],
      color: [...this.rgba],
      size: 2 * this.radius() * this.eddy(),
      lifetime: [this.lifetime, this.lifetime],
      ground: -1e9,
      turbulence: this.turbulence(),
      frequency: this.frequency(),
      emissionExtent: [...this.extent],
      angularVelocity: 0.05,
      ...(options.wind ? { wind: options.wind } : {}),
      ...(options.texture ? { texture: options.texture } : {}),
      curves: {
        alpha: this.alpha,
        survive: this.survive,
        spacing: smokeSpacing(this.lifetime),
        sizeRange: options.sizeRange ?? SMOKE_SIZE_RANGE,
      },
      // Fine lumps on each puff's soft edge, the clouds' band-limited noise (KB-VFX-SMOKEROD1, part 3).
      detail: unit(options.detail ?? 0.6, 'detail', 0, 1),
      // The churn is a wobble about the rise, not a drift: a puff's rise speed relaxes toward the column's with the
      // parcel's 0.25 s, as its horizontal speed does toward the wind (KB-VFX-SMOKEROD1).
      // The churn is the plume's own turbulence: a share of the rise speed in eddies the size of a puff (meanders).
      overLife: {
        speed: this.speed,
        size: this.size,
        expand: true,
        follow: this.follow,
        turbulence: this.churn,
        frequency: this.eddies,
        spacing: smokeSpacing(this.lifetime),
      },
      lit: this.lit,
      ...(options.depth ? { softness: 1, depth: options.depth } : {}),
      ...((options.prewarm ?? true) ? { schedule: prewarmSchedule(options.prewarm, this.lifetime) } : {}),
      // A roof stops a puff dead (no bounce) and the jet under it carries it out.
      ...(this.roof ? { obstacles: [this.roof.box, ...(this.roof.walls ?? [])], bounce: 0 } : {}),
      nodes: {
        graph: [
          { op: 'attribute', value: 'velocity' },
          { op: 'const', value: this.still },
          { op: 'mul', inputs: [0, 1] },
          { op: 'force', inputs: [2] },
          ...(this.roof ? layerNodes(this.roof) : []),
        ],
      },
    };
    this.ownWind = options.wind;
    this.calm(vfx.wind ?? flameOf(fire)?.wind);
    this.effect = VFX.attach(engine, vfx, {
      curves,
      soft,
      lit,
      overLife,
      schedule,
      texture: textureFeature,
      nodes,
      detail,
      ...(this.roof ? { obstacles } : {}),
    });
  }
  /** Turns the still-air drag on when no wind moves the puffs (none, [0, 0], or a field that is calm here now). */
  private calm(wind: VFXWind | undefined): void {
    let x = 0,
      z = 0;
    if (wind && 'sample' in wind) {
      const v = wind.sample(this.at[0], this.at[1], this.at[2], this.clock);
      x = v[0];
      z = v[2];
    } else if (wind) {
      x = wind[0];
      z = wind[1];
    }
    this.still[0] = this.still[2] = x === 0 && z === 0 ? -STILL_AIR_DRAG : 0;
  }
  private heat(): number {
    return this.options.heat ?? (this.options.fire ? 20000 : 5e6);
  }
  private radius(): number {
    return this.options.radius ?? (this.options.fire ? 0.3 : 2);
  }
  /** The air's vertical turbulence, m/s (see {@link SmokeOptions.ambient}). */
  private ambient(): number {
    return this.options.ambient ?? windTurbulence(this.wind());
  }
  /** A puff's width as a share of the column's (see {@link SmokeOptions.eddy}). */
  private eddy(): number {
    return this.options.eddy ?? DEFAULT_EDDY;
  }
  /**
   * The curl noise's strength at the source, m/s^2: the drag (0.25 s along the rise and across it) holds a puff's
   * velocity at about the churn / 4, so a churn of 4 x {@link PLUME_TURBULENCE} x w / {@link CURL_RMS} gives the
   * measured turbulence of the rise speed w; the `churn` curve carries it down as the rise slows.
   */
  private turbulence(): number {
    return (
      ((this.options.turbulence ?? 1) * STILL_AIR_DRAG * PLUME_TURBULENCE * Math.max(0, this.velocity[1])) / CURL_RMS
    );
  }
  /**
   * The curl noise's frequency at the source, per metre: a puff rising through it at w meets a new eddy every
   * 1 / (w f) seconds, and an eddy of size L turns over in L / u' (Tennekes and Lumley 1972), so f = u' / (w L) =
   * {@link PLUME_TURBULENCE} / L with L a puff's width; the `eddies` curve grows the eddies with the column.
   */
  private frequency(): number {
    return PLUME_TURBULENCE / (2 * this.radius() * this.eddy());
  }
  /** Checks every frame-read option and copies the source, colour and extent into place (no allocation). */
  private check(): void {
    const o = this.options,
      position = o.position ?? flameOf(o.fire)?.position;
    if (!position) throw new TypeError('Smoke needs a position [x, y, z] or a fire');
    finiteVector(position, 3, 'Smoke position');
    this.at[0] = position[0];
    this.at[1] = position[1];
    this.at[2] = position[2];
    buoyancyFlux(this.heat(), o.airTemperature);
    const radius = unit(this.radius(), 'radius', 0, 10000, true);
    unit(o.stability ?? 0, 'stability', 0, 1);
    if (this.roof) this.placeRoof(this.roof, radius);
    else if (o.ceiling !== undefined)
      throw new TypeError('Smoke ceiling is chosen at attach; attach the smoke with a ceiling to move it later');
    if (o.gallery !== undefined && !this.roof?.walls)
      throw new TypeError('Smoke gallery is chosen at attach; attach the smoke with a gallery to move it later');
    unit(o.rate ?? 20, 'rate', 0, 100000, true);
    unit(o.turbulence ?? 1, 'turbulence', 0, 1000);
    unit(o.dilution ?? 1, 'dilution', 0, 1);
    unit(o.retire ?? 1, 'retire', 0, 1);
    unit(o.sizeRange ?? SMOKE_SIZE_RANGE, 'sizeRange', 1 / 64, 1);
    unit(this.ambient(), 'ambient', 0, 100);
    const opacity = unit(o.opacity ?? 0.5, 'opacity', 0, 1),
      eddy = unit(this.eddy(), 'eddy', 0.05, 1),
      color = o.color ?? [0.3, 0.29, 0.28];
    finiteVector(color, 3, 'Smoke color');
    for (let i = 0; i < 3; i++) this.rgba[i] = unit(color[i], 'color channel', 0, 1);
    // The smoke of a full-width puff on eddy^2 of its area: optical depth 1 / eddy^2 times a full-width puff's.
    this.born = opacity >= 1 ? 1 : 1 - Math.pow(1 - opacity, 1 / (eddy * eddy));
    // Born within (1 - eddy) of the source radius, so a puff's edge reaches the column's radius and no further; the
    // births spread with the column (overLife expand), in a gallery along it too, so the layer leaves both ways.
    this.extent[0] = this.extent[2] = radius * (1 - eddy);
    const glow = unit(o.glow ?? 1, 'glow', 0, 10);
    // The glow: the flames' light (glowPower; heat is the convective 0.7 of the release), not their radiant watts.
    if (glow > 0) {
      this.glowAt[0] = this.at[0];
      this.glowAt[1] = this.at[1];
      this.glowAt[2] = this.at[2];
      const g = (this.lit.glow ??= { position: this.glowAt, power: 0 });
      g.position = this.glowAt;
      g.power = glow * glowPower(this.heat() / 0.7, 2 * radius);
      g.radius = Math.max(radius, 0.01);
    } else delete this.lit.glow;
    if (o.noon === undefined) delete this.lit.noon;
    else this.lit.noon = unit(o.noon, 'noon', 0, 1e7, true);
    if (o.air === undefined) delete this.lit.air;
    else {
      finiteVector(o.air, 3, 'Smoke air');
      for (let i = 0; i < 3; i++) unit(o.air[i], 'air channel', 0, 1000);
      this.lit.air = [o.air[0]!, o.air[1]!, o.air[2]!];
    }
    if (o.airReflectance === undefined) delete this.lit.airReflectance;
    else {
      finiteVector(o.airReflectance, 3, 'Smoke airReflectance');
      for (let i = 0; i < 3; i++) unit(o.airReflectance[i], 'airReflectance channel', 0, 1);
      this.lit.airReflectance = [o.airReflectance[0]!, o.airReflectance[1]!, o.airReflectance[2]!];
    }
    if (o.ground === undefined) delete this.lit.ground;
    else this.lit.ground = unit(o.ground, 'ground', 0, 1);
  }
  /** Puts the roof's box and the jet under it where this frame's source, radius, heat and ceiling put them. */
  private placeRoof(roof: Roof, radius: number): void {
    const ceiling = this.options.ceiling;
    if (typeof ceiling !== 'number' || !Number.isFinite(ceiling))
      throw new RangeError(`Smoke ceiling is ${ceiling}; pass the roof's world height, a finite number of metres`);
    const headroom = ceiling - this.at[1],
      half = this.placeWalls(roof),
      layer = underRoof(headroom, radius, half),
      a = PLUME_ENTRAINMENT,
      W = Math.cbrt((25 * buoyancyFlux(this.heat(), this.options.airTemperature)) / (48 * a * a)),
      z0 = radius / (1.2 * a);
    roof.box.center[0] = this.at[0];
    roof.box.center[1] = ceiling + ROOF_HALF;
    roof.box.center[2] = this.at[2];
    roof.from[0] = -this.at[0] - roof.side[0] / 2;
    roof.from[1] = -(ceiling - layer.radius);
    roof.from[2] = -this.at[2] - roof.side[2] / 2;
    // The age at which the calm plume has risen to the layer (plumeRise turned round); a fire that is out never does.
    roof.arrive.value = W > 0 ? -(((z0 + layer.rise) ** (4 / 3) - z0 ** (4 / 3)) * 3) / (4 * W) : -3600;
    // The jet's speed a ceiling height out, or where it meets a gallery's walls; against the horizontal drag the push
    // over that drag is its speed.
    const height = Math.max(headroom, radius),
      turn = half === Infinity ? height : Math.max(half, radius);
    roof.push[0] = roof.push[2] = STILL_AIR_DRAG * ceilingJetSpeed(this.heat() / 0.7, height, turn);
  }
  /** Puts the gallery's walls where this frame's options put them; its half width, or Infinity without one. */
  private placeWalls(roof: Roof): number {
    if (!roof.walls) return Infinity;
    const axis = this.options.gallery?.axis,
      walls = this.options.gallery?.walls;
    if (axis !== 'x' && axis !== 'z') throw new TypeError("Smoke gallery axis must be 'x' or 'z'");
    if (!(walls?.length === 2 && Number.isFinite(walls[0]) && Number.isFinite(walls[1]) && walls[0] < walls[1]))
      throw new RangeError('Smoke gallery walls must be two finite numbers of metres, the lower first');
    const across = axis === 'x' ? 2 : 0;
    for (let i = 0; i < 2; i++) {
      const c = roof.walls[i]!.center;
      c[0] = this.at[0];
      c[1] = this.at[1];
      c[2] = this.at[2];
      c[across] = walls[i]! + (i ? ROOF_HALF : -ROOF_HALF);
    }
    roof.spread[0] = roof.spread[2] = 1;
    roof.spread[across] = GALLERY_SPREAD;
    const half = (walls[1] - walls[0]) / 2,
      along = 2 - across;
    roof.side[0] = roof.side[1] = roof.side[2] = 0;
    roof.side[along] = 2 * GALLERY_SIDE * half;
    return half;
  }
  /** Half the gallery's width, metres; Infinity without one. */
  private halfWidth(): number {
    const walls = this.options.gallery?.walls;
    return walls ? (walls[1] - walls[0]) / 2 : Infinity;
  }
  /** The wind the column follows this frame: its own, else what the fire or the weather wrote on the puffs. */
  private wind(): number {
    const own = this.options.wind ?? this.effect?.options.wind ?? flameOf(this.options.fire)?.wind;
    return windSpeed(own, this.at, this.clock);
  }
  /** Rewrites the speed, size and alpha curves in place for this flux, wind, air and opacity (no allocation). */
  private write(): void {
    const o = this.options,
      flux = buoyancyFlux(this.heat(), o.airTemperature),
      radius = this.radius(),
      wind = this.wind(),
      stability = o.stability ?? 0,
      headroom = o.ceiling === undefined ? Infinity : o.ceiling - this.at[1],
      half = this.halfWidth(),
      dilution = o.dilution ?? 1,
      ambient = this.ambient(),
      retire = o.retire ?? 1,
      rate = o.rate ?? 20,
      eddy = this.eddy(),
      key = this.key;
    if (
      key[9] === ambient &&
      key[10] === retire &&
      key[11] === rate &&
      key[12] === eddy &&
      key[0] === flux &&
      key[1] === wind &&
      key[2] === radius &&
      key[3] === stability &&
      key[4] === this.lifetime &&
      key[5] === headroom &&
      key[6] === half &&
      key[7] === this.born &&
      key[8] === dilution
    )
      return;
    key[9] = ambient;
    key[10] = retire;
    key[11] = rate;
    key[12] = eddy;
    key[7] = this.born;
    key[8] = dilution;
    key[5] = headroom;
    key[6] = half;
    key[0] = flux;
    key[1] = wind;
    key[2] = radius;
    key[3] = stability;
    key[4] = this.lifetime;
    // Births leave at the calm plume's source speed, which no wind changes, so a puff in flight keeps its curve's
    // scale when the wind turns; the curve starts below 1 where the bent-over plume is slower at the source.
    const p = this.point,
      w0 = plumeRise(0, flux, 0, radius, 0, p).speed;
    this.velocity[1] = w0;
    const roof = headroom === Infinity ? undefined : underRoof(headroom, radius, half),
      breakup = roof ? Infinity : breakupAge(flux, wind, radius, ambient),
      spacing = smokeSpacing(this.lifetime),
      // Puffs that fill a stretch of column as long as it is wide (see the module notes).
      fill = 1.5 / (eddy * eddy * eddy),
      // In the layer a puff rides the ceiling jet, so it churns at the jet's turbulence, the same 0.24 share of the
      // jet's speed (Alpert 1972, as the push uses it) as the plume's of its rise: a model choice, the jet's outer
      // part being a free shear flow like the plume (B. E. Launder and W. Rodi, "The turbulent wall jet: measurements
      // and modeling", Annu. Rev. Fluid Mech. 15, 429-459, 1983, https://doi.org/10.1146/annurev.fl.15.010183.002241).
      // The plume's own churn, held from the roof on, swung puffs out of the layer: the layer's buoyancy holds a puff
      // to about sigma_w / N, its buoyancy length (G. Brethouwer, P. Billant, E. Lindborg and J.-M. Chomaz, "Scaling
      // analysis and simulation of strongly stratified turbulent flows", J. Fluid Mech. 585, 343-368, 2007,
      // https://doi.org/10.1017/S0022112007006854), and the plume's sigma_w is about three times the jet's
      // (KB-VFX-SMOKEGPU1).
      jet = roof
        ? ceilingJetSpeed(
            this.heat() / 0.7,
            Math.max(headroom, radius),
            half === Infinity ? Math.max(headroom, radius) : Math.max(half, radius),
          )
        : 0;
    for (let k = 0; k < SAMPLES; k++) {
      plumeRise((k / (SAMPLES - 1)) ** spacing * this.lifetime, flux, wind, radius, stability, p, ambient, breakup);
      // From the roof on the speed curve holds still: its changes add to a puff's velocity, and one that went on
      // slowing would pull the puffs the roof stopped back down.
      const stopped = roof !== undefined && k > 0 && p.rise >= roof.rise;
      this.speed[k] = stopped ? this.speed[k - 1]! : w0 > 0 ? Math.min(1000, p.speed / w0) : 0;
      // There the layer's drag and buoyancy hold the puff, and `follow` stops: held on, it pulled every settled puff
      // toward the speed it reached the roof with, up against the roof and out of the layer (KB-VFX-SMOKEGPU1).
      this.follow[k] = stopped ? 0 : STILL_AIR_DRAG;
      this.size[k] = Math.min(1000, (roof ? Math.min(p.radius, roof.radius) : p.radius) / radius);
      // Past breakup the air's eddies churn the puffs at its sigma_w, in place of the plume's own 0.24 w.
      this.churn[k] = stopped
        ? w0 > 0
          ? Math.min(1000, jet / w0)
          : 0
        : p.broken
          ? w0 > 0
            ? Math.min(1000, ambient / (PLUME_TURBULENCE * w0))
            : 0
          : this.speed[k]!;
      this.eddies[k] = Math.min(1000, 1 / Math.max(this.size[k]!, 1e-3));
      // The share still drawn: the filling count over the puffs a column width of path holds, rate x 2 b / |v|, never
      // rising with age (a retired puff stays retired). Under a roof the layer keeps every puff.
      // Puffs that do not move along the path (a calm layer levelled off) hold the share they had.
      // A survivor carries the retired puffs' share of the column's cover (below), so the share never falls under the
      // puff's own opacity: past it a survivor would have to be more than opaque, and the column would open holes.
      const along = Math.hypot(p.speed, wind),
        before = k > 0 ? this.survive[k - 1]! : 1,
        share =
          roof || retire <= 0
            ? 1
            : along > 0
              ? Math.min(1, (fill * along) / (rate * 2 * this.size[k]! * radius)) ** retire
              : before;
      this.survive[k] = Math.min(
        before,
        Math.max(share, dilutedOpacity(this.born, this.size[k]! / this.size[0]!, dilution)),
      );
    }
    // A puff keeps its soot as it grows (dilutedOpacity), and a survivor takes the retired puffs' cover: puffs lie at
    // random, so the share of a sight line's light let through is exp(-lambda alpha) for lambda puffs crossing it on
    // average, each of opacity alpha (the mean of (1 - alpha)^N over Poisson N), and s lambda survivors keep it at
    // alpha / s (KB-VFX-SMOKEORDER1: 1 - (1 - alpha)^(1 / s), one fixed sight line's law, let an opaque column's light
    // through its gaps). The colour's alpha carries the most opaque age (the birth's unless survivors grow darker), the
    // curve the life's fade times each age's opacity over that.
    const born = this.born;
    let peak = born;
    for (let k = 0; k < SAMPLES; k++) {
      const opacity = Math.min(1, dilutedOpacity(born, this.size[k]! / this.size[0]!, dilution) / this.survive[k]!);
      this.alpha[k] = opacity;
      peak = Math.max(peak, this.fade[k]! * opacity);
    }
    this.rgba[3] = peak;
    for (let k = 0; k < SAMPLES; k++)
      this.alpha[k] = peak > 0 ? Math.min(1, this.fade[k]! * (this.alpha[k]! / peak)) : 0;
  }
  /**
   * The column now: rise, speed and radius at a puff age of `seconds` for the wind it follows this frame. Under a
   * `ceiling` the rise and radius stop at the roof (`level`, with no rise speed).
   */
  column(seconds: number): PlumePoint {
    const o = this.options,
      p = plumeRise(
        seconds,
        buoyancyFlux(this.heat(), o.airTemperature),
        this.wind(),
        this.radius(),
        o.stability ?? 0,
        undefined,
        o.ceiling === undefined ? this.ambient() : 0,
      );
    if (o.ceiling !== undefined) {
      const roof = underRoof(o.ceiling - this.at[1], this.radius(), this.halfWidth());
      if (p.rise >= roof.rise) {
        p.rise = roof.rise;
        p.speed = 0;
        p.level = true;
      }
      p.radius = Math.min(p.radius, roof.radius);
    }
    return p;
  }
  setup(engine: Engine): void {
    this.engine = engine;
  }
  /** Seconds on the column's clock: the sum of its frame deltas. */
  get time(): number {
    return this.clock;
  }
  onPreUpdate(delta: number): void {
    this.advanceTime(delta);
  }
  /**
   * Moves the column's clock by `delta` seconds (0 or less moves nothing) and sets its puffs' wind, rate and curves for
   * that time: the CPU part of its frame update, with no GPU call, which a seek from `@margoengine/cutscene/seek`
   * replays. The puffs' own effect is a plugin attached before the column and keeps its own clock, so a seek moves both
   * in the order a continuous run does (GAP-FILM-TIME).
   */
  advanceTime(delta: number): void {
    if (this.disposed) return;
    this.clock += delta > 0 ? delta : 0;
    const o = this.options,
      e = this.effect,
      eo = e.options,
      fire = flameOf(o.fire);
    this.check();
    // A wind of its own goes on the puffs; taking it away gives them back to the fire or the weather.
    if (o.wind !== this.ownWind) {
      e.setWind(o.wind);
      this.ownWind = o.wind;
    }
    if (!o.wind && fire && eo.wind !== fire.wind) e.setWind(fire.wind);
    this.calm(eo.wind);
    this.write();
    // The billows' size spread, read every frame (the curves feature writes it with the curves).
    if (eo.curves) (eo.curves as { sizeRange?: number }).sizeRange = o.sizeRange ?? SMOKE_SIZE_RANGE;
    const radius = this.radius();
    eo.position = this.at;
    eo.velocity = this.velocity;
    eo.emissionExtent = this.extent;
    eo.color = this.rgba;
    eo.size = 2 * radius * this.eddy();
    eo.frequency = this.frequency();
    eo.rate = o.rate ?? 20;
    eo.turbulence = this.turbulence();
  }
  /**
   * Back to time 0, as a fresh column with the same options (GAP-FILM-RESET): its clock and its puffs' effect (particles,
   * counters, step seeds and prewarm) start again, so the same frames after it draw what a fresh column draws.
   */
  resetTime(): void {
    if (this.disposed) return;
    this.clock = 0;
    // The column's curves, source and drag for time 0, as the constructor writes them.
    this.check();
    this.write();
    this.calm(this.effect.options.wind);
    this.effect.resetTime();
  }
  /**
   * Empties the column and fills it again on the next frame for the options as they are then (the prewarm of attach,
   * when `prewarm` is on): for a column moved to a new fire, so it does not grow up from the ground over its lifetime.
   */
  refill(): this {
    this.effect.reset();
    return this;
  }
  /** Sets the heat release, watts (see {@link SmokeOptions.heat}); the column answers from the next frame. */
  setHeat(heat: number): this {
    buoyancyFlux(heat, this.options.airTemperature);
    this.options.heat = heat;
    return this;
  }
  /** Sets the column's own wind (see {@link SmokeOptions.wind}); undefined gives it back to the fire or the weather. */
  setWind(wind: VFXWind | undefined): this {
    this.effect.setWind(wind);
    this.options.wind = this.ownWind = wind;
    return this;
  }
  /** Fogs the puffs (`Fog` of `@margoengine/environment`, read every frame); null for none. */
  setFog(fog: FogLike | null): this {
    this.effect.setFog(fog);
    return this;
  }
  /** A smoke column at `options.position` or over `options.fire`; see {@link SmokeOptions}. */
  static attach(engine: EngineKernel, options: SmokeOptions): Smoke {
    if (!options || typeof options !== 'object')
      throw new TypeError('Invalid Smoke options; pass {position: [x, y, z]} or {fire}');
    const smoke = new Smoke(engine, options);
    engineRuntime(engine).use(smoke);
    return smoke;
  }
  /** Removes the puffs. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.engine = undefined;
    this.effect.dispose();
  }
  [Symbol.dispose](): void {
    this.dispose();
  }
}
