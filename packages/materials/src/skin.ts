// Skin. Light that enters skin leaves it nearby, red further than green and blue: the three-layer diffusion profile of
// d'Eon and Luebke ("Advanced Techniques for Realistic Real-Time Skin Rendering", GPU Gems 3, 2007), a sum of six Gaussians
// per colour, whose variances and weights are their published fit. A curved surface lit from one side then shows that
// profile as a red band past the terminator. Pre-integrated skin shading (Penner and Borshukov, GPU Pro 2, 2011) integrates
// the profile around a circle of radius r once, for every angle to the light and every curvature, into a table:
//   D(theta, r) = int cos+(theta + x) R(2 r sin(x / 2)) dx / int R(2 r sin(x / 2)) dx, x over the whole circle,
// read per pixel with the curvature |dN| / |dP| from screen derivatives, in one pass, with nothing to blur. Fine detail
// scatters too, so red reads a normal between the mesh's and the normal map's, green closer to the map, and blue the map.
// The specular lobe is GGX whose F0 is skin's measured surface reflectance, `skinSurfaceReflectance` (0.0426: a stratum
// corneum of index 1.51 over tissue of 1.4, Tearney et al. 1995), the same mirror the spectral model reflects; it was
// d'Eon and Luebke's 0.028 (index 1.4), so the picture's highlight and the model's colour disagreed.
// Given what the skin is made of (melanin, blood), the profile is instead the spectral model of Donner and Jensen 2006,
// with the melanin in a measured 0.075 mm epidermis, fitted with the same Gaussians (skin-spectrum.ts): measured against
// that model, the published fit holds fair skin, but it spreads red about 4.6 times too far at melanin 0.3, whose
// epidermis absorbs the light that would travel in the dermis (test/skin-measured.test.js).
// Given a mean free path per colour (`radius`, the scatter radius artists set in offline renderers), the profile is
// Burley's normalized diffusion, two exponentials over r, scaled to the surface albedo A by Christensen and Burley's fit
// to Monte Carlo ("An Approximate Reflectance Profile for Efficient Subsurface Scattering", SIGGRAPH 2015 Talks, Eq. 1
// and 2, the searchlight configuration and the volume mean free path l):
//   R(r) = (e^(-r/d) + e^(-r/3d)) / (8 pi d r),  d = l / s,  s = 1.85 - A + 7 |A - 0.8|^3,
// which integrates to 1 over the plane (the material's colour carries A). Around the ring the table integrates the
// profile's 1-D marginal, the 2-D profile summed across the ring: int e^(-sqrt(x^2 + y^2) / d) / sqrt(x^2 + y^2) dy is
// 2 K0(|x| / d), so the marginal is (K0(|x|/d) + K0(|x|/3d)) / (4 pi d), of integral 1 (K0 from Abramowitz and Stegun
// 9.8.1, 9.8.5 and 9.8.6). Through a slab of depth t the profile leaves 0.25 e^(-t/d) + 0.75 e^(-t/3d) exactly.
import { ggxD, smithGCorrelated } from '../../shared/light-terms.js';
import { float, localShaded, shaded, vec3, within } from './character-light.js';
import { mipTexture } from './mips.js';
import { whiteTexture } from '../../shared/white-texture.js';
import type { MaterialFeature, Texture } from './built-material.js';
import {
  skinColor,
  skinPhysiology,
  skinProfileOf,
  skinSurfaceReflectance,
  type SkinPhysiology,
} from './skin-spectrum.js';
export {
  diffusionReflectance,
  skinColor,
  skinFrequency,
  skinProfileOf,
  skinReflectance,
  skinSurfaceReflectance,
  skinTones,
  skinWavelengths,
  type SkinInstrument,
  type SkinPhysiology,
  type SkinTone,
} from './skin-spectrum.js';

// The share of a cosine-weighted sky a relief floor cannot see (margoSkinMicro): a secondary furrow's V floor, walls rising
// at atan(0.007 / 0.014) (1 - cos), and a pore half as deep as wide (1 - r^2 / (r^2 + d^2)).
const LINE_HIDDEN = (1 - Math.cos(Math.atan(0.007 / 0.014))).toFixed(4),
  PORE_HIDDEN = (1 - 1 / (1 + 0.5 ** 2)).toFixed(4);
/**
 * Options of `skin()`. With any of `melanin`, `melaninBlend`, `hemoglobin` or `oxygenation` set, the profile is that of
 * skin made of them (`skinProfileOf`, Donner and Jensen 2006): melanin-rich skin keeps its light close, as the epidermis
 * absorbs what would spread in the dermis. Without them it is d'Eon and Luebke's published fit. Pair it with
 * `color: skinColor(sameOptions)`.
 */
export interface SkinOptions extends SkinPhysiology {
  /** Scene units in a metre, as the profile is in millimetres. Default 1, the unit of glTF. */
  unitsPerMeter?: number;
  /**
   * With the material's `subsurface` above 0: the depth of skin, in scene units, that `subsurfaceThickness` 1 (times the
   * red of `subsurfaceThicknessMap`) stands for. Light from behind passes through that depth by the skin profile, red
   * furthest (ears, nostrils, fingers against a light). Default 0.004 (4 mm at `unitsPerMeter` 1).
   */
  thickness?: number;
  /**
   * Mean free path of red, green and blue light under the surface, in scene units, each above 0: the profile becomes
   * Burley's normalized diffusion with these radii (red longest in skin). Replaces the physiology's profile. Default
   * none: d'Eon and Luebke's fit, or the physiology's. `skinMeanFreePath` is measured skin's, in millimetres.
   */
  radius?: readonly [number, number, number];
  /**
   * With `radius`: the surface albedo, red, green and blue, each above 0 and at most 1, that shapes the profile (pass
   * the material's linear colour). Default `skinColor()`.
   */
  albedo?: readonly [number, number, number];
  /**
   * Share of the highlight from a smooth film of skin oil (sebum, sweat) over the rough skin, 0 to 1: the second of two
   * GGX lobes mixed by this weight, so the highlight stays energy conserving. Default 0: clean skin, whose measured
   * highlight one lobe per face region fits (Weyrich et al. 2006, Ghosh et al. 2008). Raise it for an oily or sweaty
   * face (forehead, nose).
   */
  oil?: number;
  /** Roughness of the oil film's lobe, above 0 and at most 1, as the material's `roughness`. Default 0.25. */
  oilRoughness?: number;
  /**
   * Strength of the skin's own fine relief, drawn on the GPU, 0 to 2: 1 is measured facial skin. Pores as dimples 0.62 mm
   * apart, 0.09 to 0.18 mm across and half their radius deep, with finer follicle pits 0.29 mm apart between them, and
   * the epidermis' furrows as two families of shallow lines about 0.4 mm apart and 7 micrometres deep, all in real
   * millimetres (`unitsPerMeter`). Pores and furrows also darken a little, roughen, take their share of the highlight
   * away (cavity) and break the oil film into beads (`sebum`). Where a pixel covers more than about 0.05 mm the relief
   * fades into a wider highlight instead of shimmering. 0 leaves the material's own normal map alone. Default 0. Scales
   * from measured facial microgeometry (Graham et al., "Measurement-Based Synthesis of Facial Microgeometry",
   * Eurographics 2013) and the microrelief review "Skin microrelief: definitions and measurements" (PMC4337418).
   */
  micro?: number;
  /** With `micro`, the weight of the sebum's narrow highlight on the plateaus between pores, 0 to 1. Default 0.36. */
  sebum?: number;
  /**
   * Where `micro` lays its relief out. 'world' (default): world position, blended over the three axis planes, for any
   * mesh with no setup; a mesh that deforms slides under it. 'uv1': the mesh's second UV set (`uvs1`) holds each vertex's
   * rest position across the surface in scene units (for a face seen from the front, its rest x and y), so the pores stay
   * on the skin through a blink or a smile. `@margoengine/humans/eye-region` fills it.
   */
  microSpace?: 'world' | 'uv1';
  /**
   * With `micro`, how many pores the skin has where, on the material's UVs (red, linear, 0 to 1; 1 is cheek skin).
   * Pore density differs by region: the nose, forehead and cheeks carry most and the largest, while the eyelids' thin
   * skin shows almost none (Kim et al., "Analysis of the number of enlarged pores according to site, age,
   * and sex", Skin Research and Technology 24, 2018; Flament et al., "Facial skin pores: a multiethnic study", CCID 8,
   * 2015). `@margoengine/humans/eye-region` bakes one. Default none: pores everywhere.
   */
  poreMap?: Texture;
  /**
   * Vellus hair (peach fuzz), 0 to 1: a sheen lobe that brightens the skin at grazing light and view, the soft halo a
   * face shows along its outline against the light. The Charlie sheen of Estevez and Kulla ("Production Friendly
   * Microfacet Sheen BRDF", SIGGRAPH 2017 Physically Based Shading course) with Neubelt and Pettineo's visibility
   * ("Crafting a Next-Gen Material Pipeline for The Order: 1886", SIGGRAPH 2013 course). Default 0.
   */
  fuzz?: number;
  /** Colour of the fuzz's sheen, linear RGB, each 0 to 1: vellus hair is pale and unpigmented. Default [0.95, 0.86, 0.8]. */
  fuzzColor?: readonly [number, number, number];
  /** Roughness of the fuzz's sheen, above 0 and at most 1: higher spreads it wider. Default 0.6. */
  fuzzRoughness?: number;
}
/**
 * Measured roughness of facial skin by region, as a material `roughness` (the GGX alpha is its square): Ghosh, Hawkins,
 * Peers, Frederiksen and Debevec's Torrance-Sparrow fits ("Practical Modeling and Acquisition of Layered Facial
 * Reflectance", SIGGRAPH Asia 2008: Beckmann m of 0.2 on the nose, 0.25 about the eyes, 0.3 on the forehead and 0.325 on
 * the cheeks, as Weyrich et al. 2006 report too), taking the GGX alpha equal to m, where the two distributions fit
 * measured surfaces alike (Walter, Marschner, Li and Torrance 2007).
 */
export const skinRoughness = {
  nose: Math.sqrt(0.2),
  eyes: Math.sqrt(0.25),
  forehead: Math.sqrt(0.3),
  cheeks: Math.sqrt(0.325),
} as const;
/** A diffusion profile as Gaussians: rows of a variance in square millimetres, then the red, green and blue weights. */
export type SkinGaussians = readonly (readonly [number, number, number, number])[];
/** Burley's normalized diffusion profile: a mean free path per colour, in millimetres, and the surface albedo. */
export interface SkinBurley {
  /** Mean free path of red, green and blue, in millimetres, each above 0. */
  radius: readonly [number, number, number];
  /** Surface albedo of red, green and blue, each above 0 and at most 1. Default `skinColor()`. */
  albedo?: readonly [number, number, number];
}
/** Any diffusion profile skin's functions take. */
export type SkinDiffusion = SkinGaussians | SkinBurley;
/**
 * Mean free path of red, green and blue light in measured skin, in millimetres: 1 / (sigma_s' + sigma_a) of Jensen,
 * Marschner, Levoy and Hanrahan's skin 1 ("A Practical Model for Subsurface Light Transport", SIGGRAPH 2001, Figure
 * 5(b)). In metres for `skin({radius})` at `unitsPerMeter` 1, divide by 1000.
 */
export const skinMeanFreePath: readonly [number, number, number] = [1 / 0.772, 1 / 1.05, 1 / 1.49];
/** Christensen and Burley's scale s for a surface albedo above 0 and at most 1 (2015, Eq. 2): d = l / s. */
export function burleyScale(albedo: number): number {
  within(albedo, 0, 1, 'burleyScale albedo');
  return 1.85 - albedo + 7 * Math.abs(albedo - 0.8) ** 3;
}
let defaultAlbedo: [number, number, number] | undefined;
// The width d of each colour, in millimetres, checked.
function burleyWidths(profile: SkinBurley): [number, number, number] {
  if (profile === null || typeof profile !== 'object')
    throw new TypeError('skin profile must be Gaussians or { radius, albedo }; pass skinPublishedProfile or a radius');
  const { radius } = profile,
    albedo = profile.albedo ?? (defaultAlbedo ??= skinColor());
  for (const [v, label, high] of [
    [radius, 'radius', Number.MAX_VALUE],
    [albedo, 'albedo', 1],
  ] as const)
    if (!Array.isArray(v) || v.length !== 3)
      throw new TypeError(`skin ${label} must be three numbers, red, green and blue`);
    else v.forEach((x: number) => within(x, 0, high, `skin ${label}`));
  return [0, 1, 2].map((c) => radius[c] / burleyScale(albedo[c])) as [number, number, number];
}
/** K0, the modified Bessel function of the second kind, for x above 0 (Abramowitz and Stegun 9.8.1, 9.8.5, 9.8.6). */
export function besselK0(x: number): number {
  if (!(x > 0)) throw new RangeError('besselK0 needs x above 0');
  if (x <= 2) {
    const t = (x / 3.75) ** 2,
      i0 = 1 + t * (3.5156229 + t * (3.0899424 + t * (1.2067492 + t * (0.2659732 + t * (0.0360768 + t * 0.0045813))))),
      y = (x * x) / 4;
    return (
      -Math.log(x / 2) * i0 -
      0.57721566 +
      y * (0.4227842 + y * (0.23069756 + y * (0.0348859 + y * (0.00262698 + y * (0.0001075 + y * 0.0000074)))))
    );
  }
  const y = 2 / x;
  return (
    (Math.exp(-x) / Math.sqrt(x)) *
    (1.25331414 +
      y * (-0.07832358 + y * (0.02189568 + y * (-0.01062446 + y * (0.00587872 + y * (-0.0025154 + y * 0.00053208))))))
  );
}
// The 1-D marginal of Burley's profile of width d at x millimetres, of integral 1.
const burleyMarginal = (x: number, d: number) => {
  const r = Math.max(Math.abs(x), 1e-9);
  return (besselK0(r / d) + besselK0(r / (3 * d))) / (4 * Math.PI * d);
};
/** d'Eon and Luebke's published fit, the default profile. */
export const skinPublishedProfile: SkinGaussians = [
  [0.0064, 0.233, 0.455, 0.649],
  [0.0484, 0.1, 0.336, 0.344],
  [0.187, 0.118, 0.198, 0],
  [0.567, 0.113, 0.007, 0.007],
  [1.99, 0.358, 0.004, 0],
  [7.41, 0.078, 0, 0],
];
const tableSize = 64,
  steps = 256;
/**
 * The diffusion profile at `distance` millimetres, red, green and blue, per square millimetre: over the plane each colour
 * integrates to the sum of its weights (1 for Burley's profile and very nearly 1 for the published fit).
 */
export function skinProfile(distance: number, profile: SkinDiffusion = skinPublishedProfile): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  if (!Array.isArray(profile)) {
    const r = Math.max(distance, 1e-9);
    return burleyWidths(profile as SkinBurley).map(
      (d) => (Math.exp(-r / d) + Math.exp(-r / (3 * d))) / (8 * Math.PI * d * r),
    ) as [number, number, number];
  }
  for (const [variance, ...weights] of profile as SkinGaussians) {
    const g = Math.exp((-distance * distance) / (2 * variance)) / (2 * Math.PI * variance);
    for (let c = 0; c < 3; c++) out[c] += weights[c] * g;
  }
  return out;
}
/** What {@link skinReliefShares} returns: each relief family's share of slope the diffuse light keeps, red, green, blue. */
export interface SkinReliefShares {
  /** Pores: Gaussian dimples about 0.04 mm in radius, 0.6 mm apart. */
  pore: [number, number, number];
  /** Secondary lines: grooves 0.028 mm wide, 0.42 mm apart. */
  line: [number, number, number];
  /** Primary lines and the low domes between them, 0.95 mm apart. */
  primary: [number, number, number];
}
// One family's cross-section, height against distance to its nearest line or pore (mm), and its spacing (mm).
const reliefFamilies: Record<keyof SkinReliefShares, [(d: number) => number, number]> = {
  pore: [(d) => Math.exp((-d * d) / 0.0016), 0.6],
  line: [(d) => Math.exp(-((d / 0.028) ** 2)), 0.42],
  primary: [(d) => 0.3 * Math.exp(-((d / 0.045) ** 2)) + 0.7 * (1 - Math.min(d / 0.475, 1)) ** 3, 0.95],
};
const reliefCache = new WeakMap<object, SkinReliefShares>();
/**
 * How much of the skin's fine relief its diffuse light shows. Light that enters skin leaves again spread over the
 * diffusion profile, so what it shows of the surface's slope is that slope blurred by the profile's line spread (its
 * marginal across a line); the specular light, reflected at the surface, sees all of it. For each family of `skin`'s
 * `micro` relief this is the root-mean-square slope of its periodic cross-section after that blur over the slope's
 * before it, each colour by its own profile (normalised, so only the shape blurs). Grooves and pores much narrower
 * than the profile's narrowest term keep a few percent: they show through the highlight, as cross-polarised
 * photographs (no surface reflection) of skin show its texture faintly (d'Eon and Luebke, "Advanced Techniques for
 * Realistic Real-Time Skin Rendering", GPU Gems 3, ch. 14, 2007: the diffuse light is the irradiance convolved with the
 * profile, so a normal map's detail is lost to it at the profile's scale).
 * @example
 * skinReliefShares().line; // about [0.03, 0.05, 0.08]: secondary lines nearly vanish from the diffuse light
 */
export function skinReliefShares(profile: SkinDiffusion = skinPublishedProfile): SkinReliefShares {
  const cached = reliefCache.get(profile);
  if (cached) return cached;
  const burley = !Array.isArray(profile) ? burleyWidths(profile as SkinBurley) : undefined,
    spread = (x: number, c: number) =>
      burley
        ? burleyMarginal(x, burley[c])
        : (profile as SkinGaussians).reduce(
            (t, [v, ...w]) => t + (w[c] * Math.exp((-x * x) / (2 * v))) / Math.sqrt(2 * Math.PI * v),
            0,
          ),
    reach = burley ? 40 * Math.max(...burley) : 6 * Math.sqrt(Math.max(...(profile as SkinGaussians).map(([v]) => v))),
    n = 256,
    out = {} as SkinReliefShares;
  for (const key of Object.keys(reliefFamilies) as (keyof SkinReliefShares)[]) {
    const [height, period] = reliefFamilies[key],
      dx = period / n,
      h = Array.from({ length: n }, (_, i) => height(Math.abs((i + 0.5) * dx - period / 2))),
      slope = h.map((_, i) => (h[(i + 1) % n] - h[(i + n - 1) % n]) / (2 * dx)),
      rms = (a: ArrayLike<number>) => {
        let t = 0;
        for (let i = 0; i < n; i++) t += a[i] * a[i];
        return Math.sqrt(t / n);
      };
    out[key] = [0, 1, 2].map((c) => {
      // The line spread wrapped onto one period, sampled between points so Burley's logarithmic peak at 0 stays finite.
      const kernel = new Float64Array(n);
      let total = 0;
      for (let j = -Math.ceil(reach / dx); j <= Math.ceil(reach / dx); j++) {
        const v = spread((j + 0.5) * dx, c) * dx;
        kernel[((j % n) + n) % n] += v;
        total += v;
      }
      const blurred = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let t = 0;
        for (let j = 0; j < n; j++) t += kernel[j] * slope[(i - j + n) % n];
        blurred[i] = t / total;
      }
      return rms(blurred) / rms(slope);
    }) as [number, number, number];
  }
  reliefCache.set(profile, out);
  return out;
}
/**
 * The share of light, red, green and blue, that leaves the back of a flat slab of skin `depth` millimetres thick under
 * an even irradiance on its front: the profile integrated over the back plane, sum of w e^(-depth^2 / 2v), as Jimenez et
 * al. 2010 derive it (their Eq. 9 writes e^(-s^2 / v) for their own Gaussian; with d'Eon and Luebke's G above the
 * integral of 2 pi r G(v, sqrt(r^2 + d^2)) dr over r is e^(-d^2 / 2v)). 1 at depth 0.
 */
export function skinTransmittance(
  depth: number,
  profile: SkinDiffusion = skinPublishedProfile,
): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  if (!Array.isArray(profile))
    return burleyWidths(profile as SkinBurley).map(
      (d) => 0.25 * Math.exp(-depth / d) + 0.75 * Math.exp(-depth / (3 * d)),
    ) as [number, number, number];
  for (const [variance, ...weights] of profile as SkinGaussians) {
    const t = Math.exp((-depth * depth) / (2 * variance));
    for (let c = 0; c < 3; c++) out[c] += weights[c] * t;
  }
  return out;
}
/** The curvature row `y` of the table reads: 1 / radius in 1 / mm is `y` squared. */
export const skinCurvature = (y: number): number => y * y;
/**
 * The pre-integrated table, `size` by `size` RGBA floats: x is n.l * 0.5 + 0.5, y the square root of curvature in 1 / mm.
 * Row 0 is a flat surface, plain n.l.
 */
export function skinTable(size = tableSize, profile: SkinDiffusion = skinPublishedProfile): Float32Array {
  const data = new Float32Array(size * size * 4),
    angles = new Float64Array(steps),
    weights = new Float64Array(steps * 3),
    widths = Array.isArray(profile) ? undefined : burleyWidths(profile as SkinBurley),
    // Burley's profile leaves 0.1% of its light past 20 widths (its cdf, 1 - e^(-r/d) / 4 - 3 e^(-r/3d) / 4).
    far = widths ? 20 * Math.max(...widths) : 7;
  for (let row = 0; row < size; row++) {
    const y = (row + 0.5) / size,
      radius = 1 / skinCurvature(y),
      // Past 14 mm, five of the widest Gaussian's deviations, the Gaussians are nothing (Burley's: past 20 widths). The cube packs the samples at the
      // middle, where the narrowest Gaussian, 0.08 mm across, needs them.
      reach = 2 * Math.asin(Math.min(1, far / radius)),
      sum = [0, 0, 0];
    for (let k = 0; k < steps; k++) {
      const u = ((k + 0.5) / steps) * 2 - 1,
        x = reach * u ** 3,
        chord = 2 * radius * Math.abs(Math.sin(x / 2)),
        r = widths
          ? (widths.map((d) => burleyMarginal(chord, d)) as [number, number, number])
          : skinProfile(chord, profile);
      angles[k] = x;
      for (let c = 0; c < 3; c++) {
        weights[k * 3 + c] = r[c] * u * u;
        sum[c] += r[c] * u * u;
      }
    }
    for (let column = 0; column < size; column++) {
      const theta = Math.acos(((column + 0.5) / size) * 2 - 1),
        total = [0, 0, 0];
      for (let k = 0; k < steps; k++) {
        const light = Math.max(0, Math.cos(theta + angles[k]));
        for (let c = 0; c < 3; c++) total[c] += light * weights[k * 3 + c];
      }
      const at = (row * size + column) * 4;
      for (let c = 0; c < 3; c++) data[at + c] = total[c] / sum[c];
      data[at + 3] = 1;
    }
  }
  return data;
}
// Environment light. The scene's ambient is irradiance in spherical harmonics to band 2 (Ramamoorthi and Hanrahan,
// "An Efficient Representation for Irradiance Environment Maps", SIGGRAPH 2001). On a sphere of radius r under distant
// light the irradiance depends only on the normal, so the light that leaves at a point is the irradiance blurred over
// the sphere by the profile R of the chord between the points, a kernel that depends only on the angle between them.
// By the Funk-Hecke theorem that blur scales each harmonic band l by the kernel's Legendre coefficient
//   g_l = int R(d) P_l(mu) dA / int R(d) dA,  d = r sqrt(2 (1 - mu)),  dA = 2 pi r^2 dmu = 2 pi d dd,
// (Basri and Jacobs, "Lambertian Reflectance and Linear Subspaces", PAMI 25(2), 2003; Sloan, "Stupid Spherical Harmonics
// (SH) Tricks", GDC 2008, convolving SH with zonal kernels), the curved, all-directions form of Penner and Borshukov's
// ring above. g_0 is 1, so a uniform room gives the albedo back exactly; g_1 and g_2 fall from 1 on a flat surface as
// the curvature grows, red first. For one Gaussian of variance v the integrals close: with a = r^2 / v, g_1 is the
// Langevin function coth a - 1/a and g_2 = 1 - 3 g_1 / a (test/skin-ambient.test.js checks the table against them).
/**
 * The environment light's band scales: `size` by 2 RGBA floats, row 0 the first spherical-harmonic band's scale and row
 * 1 the second's, red, green and blue, at column x the curvature of `skinTable`'s rows (1 / radius in 1 / mm is
 * `skinCurvature((x + 0.5) / size)`). Each is 1 on a flat surface and falls toward 0 as the profile wraps the sphere.
 */
export function skinAmbientBands(size = tableSize, profile: SkinDiffusion = skinPublishedProfile): Float32Array {
  const data = new Float32Array(size * 2 * 4),
    widths = Array.isArray(profile) ? undefined : burleyWidths(profile as SkinBurley),
    far = widths ? 20 * Math.max(...widths) : 7,
    n = 1024;
  for (let column = 0; column < size; column++) {
    const radius = 1 / skinCurvature((column + 0.5) / size),
      reach = Math.min(2 * radius, far),
      sum = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    // d = reach u^2 packs the samples at the middle, where the narrowest Gaussian lives; R(d) d dd stays finite at 0.
    for (let k = 0; k < n; k++) {
      const u = (k + 0.5) / n,
        d = reach * u * u,
        weight = 2 * reach * u * d,
        mu = 1 - (d * d) / (2 * radius * radius),
        p2 = 1.5 * mu * mu - 0.5,
        r = skinProfile(d, profile);
      for (let c = 0; c < 3; c++) {
        sum[c] += r[c] * weight;
        sum[3 + c] += r[c] * weight * mu;
        sum[6 + c] += r[c] * weight * p2;
      }
    }
    for (let c = 0; c < 3; c++) {
      data[column * 4 + c] = sum[3 + c] / sum[c];
      data[(size + column) * 4 + c] = sum[6 + c] / sum[c];
    }
    data[column * 4 + 3] = data[(size + column) * 4 + 3] = 1;
  }
  return data;
}
// The environment's spherical-harmonic irradiance through the skin: each band scaled by the profile's coefficient at
// this curvature, each colour at its own normal as in the direct light (red near the mesh's, blue the map's).
const ambientCode = `fn margoSkinSh(sh:array<vec4f,9>,n:vec3f,b1:vec3f,b2:vec3f)->vec3f {
  return sh[0].rgb*0.282094792+b1*(sh[1].rgb*(0.488602512*n.y)+sh[2].rgb*(0.488602512*n.z)+sh[3].rgb*(0.488602512*n.x))
    +b2*(sh[4].rgb*(1.092548431*n.x*n.y)+sh[5].rgb*(1.092548431*n.y*n.z)+sh[6].rgb*(0.315391565*(3.0*n.z*n.z-1.0))
    +sh[7].rgb*(1.092548431*n.x*n.z)+sh[8].rgb*(0.546274215*(n.x*n.x-n.y*n.y)));
}
fn margoSkinIrradiance(sh:array<vec4f,9>,params:vec4f,n:vec3f)->vec3f {
  let b1=textureSampleLevel(margoSkinBands,margoSkinSampler,vec2f(margoSkinCurve,0.25),0.0).rgb;
  let b2=textureSampleLevel(margoSkinBands,margoSkinSampler,vec2f(margoSkinCurve,0.75),0.0).rgb;
  let r=margoSkinSh(sh,iblRotate(margoSkinDiffuseN(n,0),params),b1,b2).r;
  let g=margoSkinSh(sh,iblRotate(margoSkinDiffuseN(n,1),params),b1,b2).g;
  return max(vec3f(r,g,margoSkinSh(sh,iblRotate(margoSkinDiffuseN(n,2),params),b1,b2).b),vec3f(0.0));
}
`,
  iblDiffuse = 'let irradiance = iblIrradiance(sh, iblRotate(n, params));';
const code = (
  group: number,
  scale: string,
  oil: number,
  oilAlpha: number,
  fuzz = 0,
  fuzzColor: readonly number[] = [1, 1, 1],
  fuzzAlpha = 0.45,
) => `@group(${group}) @binding(130) var margoSkinMap:texture_2d<f32>;
@group(${group}) @binding(131) var margoSkinSampler:sampler;
@group(${group}) @binding(132) var margoSkinBands:texture_2d<f32>;
var<private> margoSkinMesh:vec3f;
var<private> margoSkinCurve:f32;
var<private> margoSkinRoughness:f32;
var<private> margoSkinCavity:f32;
var<private> margoSkinUnder:vec3f;
var<private> margoSkinDiff:array<vec3f,3>;
// The normal each colour's diffuse light sees: with fine relief, the normal under it plus the share of the relief that
// colour's scattering keeps; red nearer the mesh's (Penner and Borshukov 2011), blue the map's.
fn margoSkinDiffuseN(n:vec3f,c:i32)->vec3f {
  let under=select(margoSkinUnder,n,dot(margoSkinUnder,margoSkinUnder)==0.0); let m=select(under,margoSkinMesh,dot(margoSkinMesh,under)>0.0);
  return normalize(mix(m,under,array<f32,3>(0.25,0.6,1.0)[c])-margoSkinDiff[c]);
}
fn margoSkinRead(n:vec3f,l:vec3f)->vec3f {return textureSampleLevel(margoSkinMap,margoSkinSampler,vec2f(dot(n,l)*0.5+0.5,margoSkinCurve),0.0).rgb;}
fn margoSkinLight(n:vec3f,v:vec3f,l:vec3f,base:vec3f)->vec3f {
  let h=(v+l)/max(length(v+l),0.0001); let nl=clamp(dot(n,l),0.0,1.0); let nv=clamp(dot(n,v),0.0001,1.0);
  let nh=clamp(dot(n,h),0.0,1.0); let vh=clamp(dot(v,h),0.0,1.0); let a=margoSkinRoughness*margoSkinRoughness; let a2=a*a;
  let d=${ggxD}; let g=${smithGCorrelated}; let fresnel=${skinSurfaceReflectance.toFixed(5)}+${(1 - skinSurfaceReflectance).toFixed(5)}*pow(1-vh,5.0);
  let scattered=vec3f(margoSkinRead(margoSkinDiffuseN(n,0),l).r,margoSkinRead(margoSkinDiffuseN(n,1),l).g,margoSkinRead(margoSkinDiffuseN(n,2),l).b);
  ${
    fuzz
      ? `let sinh2=max(1.0-nh*nh,0.0); let charlie=(2.0+1.0/${float(fuzzAlpha)})*pow(sinh2,${float(0.5 / fuzzAlpha)})/6.2831853;
  let fuzzed=vec3f(${fuzzColor.map(float).join(',')})*${float(fuzz)}*charlie*nl/max(4.0*(nl+nv-nl*nv),0.0001);`
      : 'let fuzzed=vec3f(0.0);'
  }
  ${
    oil
      ? `let w2=${float(oilAlpha * oilAlpha)}; let film=${ggxD.replaceAll('a2', 'w2')}*${smithGCorrelated.replaceAll('a2', 'w2')};
  return (1-fresnel)*base/3.14159265*scattered+mix(d*g,film,${float(oil)})*fresnel*margoSkinCavity/max(4*nv,0.0001)+fuzzed;`
      : 'return (1-fresnel)*base/3.14159265*scattered+d*g*fresnel*margoSkinCavity/max(4*nv,0.0001)+fuzzed;'
  }
}
fn margoSkinBend(n:vec3f,p:vec3f)->f32 {
  let bend=max(length(dpdx(n)),length(dpdy(n)))/max(max(length(dpdx(p)),length(dpdy(p))),1e-12);
  return sqrt(clamp(bend*${scale},0.0,1.0));
}
`;
// Where the relief is laid out. 'world': millimetres of world position, on the three axis planes blended by the
// normal's fourth powers (triplanar mapping, as Geiss and Thompson, "Cascades", GPU Gems 3 ch. 1, 2007, blend rock
// textures), so no seam shows where the nearest plane changes. 'uv1': the mesh's second UV set holds each vertex's rest
// position in scene units, so the relief stays on the skin as it deforms; each coordinate's gradient across the surface
// comes from screen derivatives (the cotangent frame of Schuler, "Normal Mapping without Precomputed Tangents", ShaderX5
// 2006, and Mikkelsen, "Bump Mapping Unparametrized Surfaces on the GPU", JGGGT 15(1) 2010), unnormalised, so a stretched
// face stretches its pores with it.
function microLayout(space: 'world' | 'uv1', toMm: string) {
  if (space === 'uv1')
    return `  let mm=i.uv.zw*${toMm}; let p1=dpdx(i.position); let p2=dpdy(i.position); let c1=dpdx(mm); let c2=dpdy(mm);
  let foot=max(length(c1),length(c2)); margoMicroFades(foot);
  let r1=cross(p2,s.n); let r2=cross(s.n,p1); let det=dot(p1,r1); let inv=1.0/select(det,1e-30,abs(det)<1e-30);
  let plane=margoMicroPlane(mm,(r1*c1.x+r2*c2.x)*inv/${toMm},(r1*c1.y+r2*c2.y)*inv/${toMm});
  let fam=array<vec3f,3>(plane[0]-s.n*dot(plane[0],s.n),plane[1]-s.n*dot(plane[1],s.n),plane[2]-s.n*dot(plane[2],s.n));
  let slope=fam[0]+fam[1]+fam[2]; let c=plane[3];`;
  return `  let w=i.position*${toMm}; let foot=max(length(dpdx(w)),length(dpdy(w))); margoMicroFades(foot);
  let g=pow(abs(margoSkinMesh),vec3f(4.0)); let k=g/max(g.x+g.y+g.z,1e-6);
  let px=margoMicroPlane(w.zy,vec3f(0.0,0.0,1.0),vec3f(0.0,1.0,0.0));
  let py=margoMicroPlane(w.xz,vec3f(1.0,0.0,0.0),vec3f(0.0,0.0,1.0));
  let pz=margoMicroPlane(w.xy,vec3f(1.0,0.0,0.0),vec3f(0.0,1.0,0.0));
  var fam:array<vec3f,3>;
  for (var f=0; f<3; f++) {let raw=px[f]*k.x+py[f]*k.y+pz[f]*k.z; fam[f]=raw-s.n*dot(raw,s.n);}
  let slope=fam[0]+fam[1]+fam[2]; let c=px[3]*k.x+py[3]*k.y+pz[3]*k.z;
  let mm=w.xy*k.z+w.zy*k.x+w.xz*k.y;`;
}
const microCode = (
  toMm: string,
  amplitude: string,
  sebum: string,
  space: 'world' | 'uv1' = 'world',
  group = 0,
  poreMap = false,
  relief: SkinReliefShares = skinReliefShares(),
) => `var<private> margoSebumWeight:f32;
var<private> margoPoreDensity:f32;
var<private> margoFadeFine:f32;
var<private> margoFadeCoarse:f32;
// Relief finer than a pixel is not drawn as bumps, which would shimmer: each scale fades as a pixel's footprint grows past
// it, pores and secondary lines from 0.02 to 0.1 mm, primary lines from 0.08 to 0.3 mm, and what they would have tilted
// widens the highlight instead (Toksvig, "Mipmapping Normal Maps", JGT 2005; Olano and Baker, "LEAN Mapping", I3D 2010).
fn margoMicroFades(foot:f32) {margoFadeFine=1.0-smoothstep(0.02,0.1,foot); margoFadeCoarse=1.0-smoothstep(0.08,0.3,foot);}
${
  poreMap
    ? `@group(${group}) @binding(140) var margoPoreMap:texture_2d<f32>;
@group(${group}) @binding(141) var margoPoreSampler:sampler;
`
    : ''
}
var<private> margoSebumRough:f32;
var<private> margoSkinSpread:f32;
fn margoMicroHash(p:vec2f)->f32 {let q=fract(p*vec2f(0.1031,0.1030)); let r=q+dot(q,q.yx+33.33); return fract((r.x+r.y)*r.x);}
fn margoMicroNoise(p:vec2f)->f32 {
  let i=floor(p); let f=fract(p); let u=f*f*(3.0-2.0*f);
  return mix(mix(margoMicroHash(i),margoMicroHash(i+vec2f(1.0,0.0)),u.x),mix(margoMicroHash(i+vec2f(0.0,1.0)),margoMicroHash(i+vec2f(1.0,1.0)),u.x),u.y);
}
// Pores: Gaussian dimples on a jittered grid (one per cell where the cell's hash allows), height -depth r e^(-d^2/r^2),
// whose slope is exact: 2 depth e d / r. Returns the slope (mm per mm) and how far into a pore the point is.
fn margoPores(mm:vec2f,cell:f32,seed:f32,presence:f32,rMin:f32,rSpan:f32,depth:f32)->vec3f {
  let p=mm/cell; let base=floor(p); var g=vec2f(0.0); var share=0.0;
  for (var j=-1; j<=1; j++) {
    for (var k=-1; k<=1; k++) {
      let c=base+vec2f(f32(k),f32(j)); let h1=margoMicroHash(c+vec2f(seed,0.0)); let h2=margoMicroHash(c+vec2f(seed+17.3,3.1));
      let h3=margoMicroHash(c+vec2f(seed+41.9,7.7));
      if (h3<presence) {
        let r=rMin+rSpan*h1*h2; let dd=mm-(c+vec2f(0.15+0.7*h1,0.15+0.7*h2))*cell; let e=exp(-dot(dd,dd)/(r*r));
        g+=dd*(2.0*depth*e/r); share=max(share,e);
      }
    }
  }
  return vec3f(g,share);
}
// The epidermis' furrows, two sizes of line crossing into a mesh of small plateaus. Primary lines, the only ones the eye
// sees, 0.8 to 1.1 mm apart in three directions, 13 micrometres deep, their plateaus domed toward them; secondary lines between
// them, 0.38 and 0.46 mm apart, 7 micrometres deep and 28 wide at their floor. The literature puts primary lines 20 to
// 100 micrometres deep and secondary ones 5 to 40 (reviewed in PMC9838641 and PMC11202021); facial lines are the
// shallowest, and at 30 the face read as cracked leather on frames, so its primaries sit below that range. Each family
// wanders and breaks into runs. Returns the height (mm) and the line share.
fn margoFurrows(mm:vec2f)->vec3f {
  let wob=(margoMicroNoise(mm*1.3+vec2f(3.1,7.7))-0.5)*0.9;
  let a=dot(mm,vec2f(0.866,0.5))/0.38+wob; let b=dot(mm,vec2f(-0.342,0.94))/0.46-wob*0.8;
  let la=exp(-pow((abs(fract(a+0.5)-0.5)*0.38)/0.028,2.0)); let lb=exp(-pow((abs(fract(b+0.5)-0.5)*0.46)/0.028,2.0));
  let runs=0.45+0.55*smoothstep(0.25,0.6,margoMicroNoise(mm*2.1+vec2f(-4.0,2.0)));
  let line=(la*0.9+lb*0.7)*runs*margoFadeFine;
  // Three families of primary lines about 60 degrees apart, wandering at two scales so the plateaus they leave are
  // uneven polygons, not a lattice; each line fades in and out along its length.
  let bend=(margoMicroNoise(mm*0.5+vec2f(9.2,-1.7))-0.5)*1.6+(margoMicroNoise(mm*1.9+vec2f(-2.4,5.5))-0.5)*0.2;
  let pa=dot(mm,vec2f(0.94,0.342))/0.8+bend; let pb=dot(mm,vec2f(-0.643,0.766))/0.95-bend*0.8;
  let pc=dot(mm,vec2f(-0.174,-0.985))/1.1+bend*0.6;
  let qa=margoGroove(pa,0.8)*smoothstep(0.3,0.7,margoMicroNoise(mm*0.9+vec2f(6.0,-3.0)));
  let qb=margoGroove(pb,0.95)*smoothstep(0.3,0.7,margoMicroNoise(mm*0.9+vec2f(-7.5,1.3)));
  let qc=margoGroove(pc,1.1)*smoothstep(0.35,0.75,margoMicroNoise(mm*0.9+vec2f(2.2,8.8)));
  let primary=max(max(qa,qb),qc)*margoFadeCoarse;
  return vec3f(-line*0.007,-primary.x*0.013,max(line,primary.y*0.35));
}
// One primary line's cross-section at x (in line spacings), spacing mm apart: a V floor about 0.09 mm wide inside a
// plateau that falls toward it from the middle of the cell, so the plateaus between lines are low domes and the floors
// meet as grooves (the raised polygonal plateaus of skin surface replicas reviewed in PMC9838641 and PMC11202021, and
// of CC0 macro photographs). A flat plateau cut by a narrow groove drew the face as crackle glaze, every line a thin
// crack with a lit rim. Returns the depth share (0 to 1) and the floor's share.
fn margoGroove(x:f32,spacing:f32)->vec2f {
  let d=abs(fract(x+0.5)-0.5)*spacing; let t=clamp(d/(spacing*0.5),0.0,1.0); let core=exp(-(d*d)/(0.045*0.045));
  let fall=1.0-t; return vec2f(0.3*core+0.7*fall*fall*fall,core);
}
// The skin's relief at a point, in millimetres: slope (x, y) and the pore and furrow shares (z, w), scaled by the
// region's pore density (0 to 1). Follicle openings about 200 to 300 a square centimetre on the face, most 0.04 to 0.1
// mm across (0.6 mm apart where present); a few enlarged pores 0.12 to 0.24 mm across, about 30 a square centimetre on
// the cheek and fewer elsewhere (Flament et al., CCID 8, 2015: 250 micrometre openings at 10 to 90 a square
// centimetre); finer pits 0.29 mm apart between them. Each pore is as deep as half its radius or less. Each family's
// slope is kept apart (pores, secondary lines, primary lines), since light under the skin blurs each by its own share.
// Returns the pores' slope and the secondary lines', then the primary lines' slope, the pore share and the line share.
fn margoDermal(mm:vec2f,density:f32)->array<vec4f,2> {
  let fine=density*margoFadeFine;
  let open=margoPores(mm,0.6,11.0,0.75*density,0.02,0.03,0.42*fine);
  let wide=margoPores(mm,1.7,29.0,0.85*density,0.06,0.06,0.5*fine);
  let small=margoPores(mm,0.29,53.0,0.45*density,0.018,0.014,0.3*fine);
  let big=vec3f(open.xy+wide.xy,max(open.z,wide.z));
  let e=0.006; let f0=margoFurrows(mm);
  let gx=(margoFurrows(mm+vec2f(e,0.0)).xy-f0.xy)/e; let gy=(margoFurrows(mm+vec2f(0.0,e)).xy-f0.xy)/e;
  return array<vec4f,2>(vec4f(big.xy+small.xy,gx.x,gy.x),vec4f(gx.y,gy.y,max(big.z,small.z*0.6)*fine,f0.z));
}
// One plane of the relief: each family's slope as a vector across the surface (each axis's gradient in the world given
// by ga and gb: pores, secondary lines, primary lines) and then (0, pore share, line share).
fn margoMicroPlane(mm:vec2f,ga:vec3f,gb:vec3f)->array<vec3f,4> {
  let c=margoDermal(mm,margoPoreDensity);
  return array<vec3f,4>(ga*c[0].x+gb*c[0].y,ga*c[0].z+gb*c[0].w,ga*c[1].x+gb*c[1].y,vec3f(0.0,c[1].z,c[1].w));
}
fn margoSkinMicro(i:Out,under:Surface)->Surface {
  var s=under;
  margoPoreDensity=${poreMap ? 'clamp(textureSample(margoPoreMap,margoPoreSampler,i.uv.xy).r,0.0,1.0)' : '1.0'};
${microLayout(space, toMm)}
  // Each scale already faded with the footprint (margoMicroFades); what faded widens the highlight below.
  let fade=margoFadeFine;
  // The specular lobe reflects at the surface and sees all of the relief; the diffuse light leaves after scattering
  // under it, which blurs each family by the profile (skinReliefShares): red sees 3% of the secondary lines' slope.
  margoSkinUnder=s.n;
  let rp=vec3f(${relief.pore.map(float).join(',')}); let rl=vec3f(${relief.line.map(float).join(',')});
  let rq=vec3f(${relief.primary.map(float).join(',')});
  margoSkinDiff=array<vec3f,3>((fam[0]*rp.x+fam[1]*rl.x+fam[2]*rq.x)*${amplitude},(fam[0]*rp.y+fam[1]*rl.y+fam[2]*rq.y)*${amplitude},
    (fam[0]*rp.z+fam[1]*rl.z+fam[2]*rq.z)*${amplitude});
  s.n=normalize(s.n-slope*${amplitude});
  let crevice=clamp(c.y*0.8+c.z*0.5,0.0,1.0)+0.06*(1.0-fade);
  // The light a groove's floor or a pore's floor cannot see, from their measured shapes: a furrow's floor sees cos(a)
  // of a cosine-weighted sky between walls rising at a = atan(depth / half width), 0.894 for a secondary line (7
  // micrometres deep, 14 to its floor's edge) and 0.961 for a primary one (13 and 45); a pore half as deep as it is wide
  // sees r^2 / (r^2 + d^2) = 0.8. The floor shares weight them (the larger, secondary loss for any line). The highlight
  // takes that loss (margoSkinCavity); it took 0.44 of a line floor's, as from a deep cavity.
  let hidden=c.y*${PORE_HIDDEN}+c.z*${LINE_HIDDEN};
  // Grooves and pores scatter more of their light back through the dermis than they reflect, so they read redder and
  // darker rather than grey (the lines of the reference macro photographs). That is diffuse light too, spread over the
  // profile like the slopes, so each colour keeps the family's share of it: drawn at full strength it ruled the skin
  // with a fine dark grid.
  s.base=vec4f(s.base.rgb*(vec3f(1.0)-(c.y*0.8*rp+c.z*0.5*rl)*vec3f(0.04,0.09,0.08)),s.base.a);
  s.roughness=clamp(s.roughness+crevice*0.12+(1.0-fade)*0.04*${amplitude},0.1,0.92);
  // The relief a pixel still draws turns the normal across that pixel, and a narrow lobe then lights single pixels white
  // beside dark ones (the specks a point light showed beside the nose). The normal's screen derivatives give that spread
  // as a variance, added to alpha squared and capped (geometric specular antialiasing: Kaplanyan, Hill, Patney and
  // Lefohn, "Filtering Distributions of Normals for Shading Antialiasing", HPG 2016; Tokuyoshi and Kaplanyan, "Improved
  // Geometric Specular Antialiasing", I3D 2019: pixel filter variance 0.25, cap 0.18).
  let dn1=dpdx(s.n); let dn2=dpdy(s.n); margoSkinSpread=min(0.5*(dot(dn1,dn1)+dot(dn2,dn2)),0.18);
  let rough2=s.roughness*s.roughness; s.roughness=min(sqrt(sqrt(rough2*rough2+margoSkinSpread)),0.92);
  // Pores and furrows see less of the light and the room: their share of the highlight goes (cavity specular occlusion,
  // Jimenez, Wu, Pesce and Jarabo, "Practical Realtime Strategies for Accurate Indirect Occlusion", SIGGRAPH 2016).
  margoSkinCavity=1.0-hidden;
  let oilPatch=margoMicroNoise(mm*0.38+vec2f(2.3,8.7))*0.65+margoMicroNoise(mm*1.15-vec2f(5.1,3.4))*0.35;
  margoSebumWeight=(0.45+0.55*oilPatch)*clamp(1.0-c.y*1.55-c.z*0.72,0.0,1.0)*${sebum};
  // The relief a pixel cannot draw widens the oil's narrow lobe as it widens the skin's (Toksvig 2005): the slopes'
  // variance adds to the lobe's alpha squared. Without it the sub-pixel pore rims flash single pixels white.
  let sebumAlpha=0.22-oilPatch*0.065; margoSebumRough=sqrt(sqrt(sebumAlpha*sebumAlpha*sebumAlpha*sebumAlpha+(1.0-fade)*0.035*${amplitude}+margoSkinSpread));
  margoSkinRoughness=s.roughness;
  return s;
}
fn margoSkinSebum(n:vec3f,v:vec3f,l:vec3f)->vec3f {
  let nl=clamp(dot(n,l),0.0,1.0);
  if (nl<=0.0 || margoSebumWeight<=0.001) {return vec3f(0.0);}
  let h=normalize(v+l); let nv=max(dot(n,v),0.001); let nh=clamp(dot(n,h),0.0,1.0); let vh=clamp(dot(v,h),0.0,1.0);
  let a=margoSebumRough*margoSebumRough; let a2=max(a*a,1e-5); let nxh=cross(n,h); let k=dot(nxh,nxh)+a2*nh*nh;
  let d=a2/max(3.14159265*k*k,1e-6); let g=0.5/max(nl*sqrt(nv*nv*(1.0-a2)+a2)+nv*sqrt(nl*nl*(1.0-a2)+a2),1e-5);
  return vec3f(d*g*(0.036+0.964*pow(1.0-vh,5.0))*nl*margoSebumWeight);
}
`;
// The sebum lobe: the oil on the plateaus between pores is a second, narrower highlight (lipid index about 1.47, so
// F0 0.036), broken into beads where pores and furrows cut it (Donner and Jensen 2005 and Jimenez et al. 2010 both
// light skin with two specular lobes).
// Light through thin skin (Jimenez, Whelan, Sundstedt and Gutierrez 2010): the back's irradiance is the front albedo
// times max(0.3 - n.l, 0) on the mesh normal (Eq. 10: the reversed normal stands for the back's, widened by 0.3 so the
// lit band does not end at the terminator), leaving through the depth by skinTransmittance, as a Lambert exitance. It
// takes the material's subsurface weight, colour, thickness and map, and like subsurface's own translucency it is the
// directional light's, added outside its shadow (the shadow map sees the lit side of the part the light passes through).
const through = (depth: string, profile: SkinDiffusion) =>
  `fn margoSkinThrough(i:Out,s:Surface,l:vec3f)->vec3f {
  let k=margoSurface.sss; let c=margoSurface.sssColor; let d=c.a*margoThickness(i)*${depth}; let d2=-d*d*0.5;
  let t=${
    Array.isArray(profile)
      ? (profile as SkinGaussians)
          .map(([v, r, g, b]) => `vec3f(${[r, g, b].map(float).join(',')})*exp(d2/${float(v)})`)
          .join('+')
      : `0.25*exp(-d/${vec3(burleyWidths(profile as SkinBurley))})+0.75*exp(-d/${vec3(burleyWidths(profile as SkinBurley).map((w) => 3 * w))})`
  };
  return k.x*s.base.rgb*c.rgb*t*max(0.3-dot(margoSkinMesh,l),0.0)/3.14159265*f.radiance.rgb*f.light.w;
}
`;
const statements =
  '  _=margoSkinMap;_=margoSkinSampler;_=margoSkinBands;margoSkinMesh=n; margoSkinCurve=margoSkinBend(n,i.position); margoSkinRoughness=s.roughness; margoSkinCavity=1.0; margoSkinUnder=vec3f(0.0); margoSkinDiff=array<vec3f,3>(vec3f(0.0),vec3f(0.0),vec3f(0.0));';
let published: [Texture, Texture] | undefined;
const float16 = {
  format: 'rgba16float',
  minFilter: 'linear',
  magFilter: 'linear',
} as const;
const makeTables = (profile: SkinDiffusion): [Texture, Texture] => [
  mipTexture(
    [
      {
        data: skinTable(tableSize, profile),
        width: tableSize,
        height: tableSize,
      },
    ],
    float16,
  ),
  mipTexture(
    [
      {
        data: skinAmbientBands(tableSize, profile),
        width: tableSize,
        height: 2,
      },
    ],
    float16,
  ),
];
const wrapCall = 'direct_light(s,v,l)+margoSubsurfaceWrap(s,l)',
  sssCall = 'margoSubsurface(i,s,v,l)';
/**
 * Skin with a diffusion profile, for faces and hands: light bleeds past shadow edges, red furthest, on thin and curved parts
 * more than on broad ones. Assign it through `Material.features` on a `PbrMaterial`, which keeps its `color`, `map`,
 * `normalMap` and `roughness`. Metalness is ignored. Lengths are real ones: pass `unitsPerMeter` for a model not in metres.
 */
export function skin(options: SkinOptions = {}): MaterialFeature {
  const {
    poreMap,
    unitsPerMeter = 1,
    thickness = 0.004,
    oil = 0,
    oilRoughness = 0.25,
    micro = 0,
    sebum = 0.36,
    microSpace = 'world',
    fuzz = 0,
    fuzzColor = [0.95, 0.86, 0.8],
    fuzzRoughness = 0.6,
  } = options;
  within(micro, -1e-9, 2, 'skin micro');
  if (poreMap !== undefined && (poreMap === null || typeof (poreMap as Texture).bind !== 'function'))
    throw new TypeError('skin poreMap must be a Texture');
  if (poreMap && !micro) throw new TypeError('skin poreMap needs micro above 0');
  within(sebum, -1e-9, 1, 'skin sebum');
  if (microSpace !== 'world' && microSpace !== 'uv1') throw new TypeError("skin microSpace must be 'world' or 'uv1'");
  within(fuzz, -1e-9, 1, 'skin fuzz');
  if (fuzzRoughness !== undefined && !(fuzzRoughness > 0 && fuzzRoughness <= 1))
    throw new RangeError('skin fuzzRoughness must be above 0 and at most 1');
  if (
    !Array.isArray(fuzzColor) ||
    fuzzColor.length !== 3 ||
    !fuzzColor.every((v) => typeof v === 'number' && v >= 0 && v <= 1)
  )
    throw new RangeError('skin fuzzColor must be three numbers from 0 to 1');
  if (typeof oil !== 'number' || !(oil >= 0 && oil <= 1)) throw new RangeError('skin oil must be from 0 to 1');
  within(oilRoughness, 0, 1, 'skin oilRoughness');
  within(unitsPerMeter, 0, Number.MAX_VALUE, 'skin unitsPerMeter');
  within(thickness, 0, Number.MAX_VALUE, 'skin thickness');
  const given = (['melanin', 'melaninBlend', 'hemoglobin', 'oxygenation'] as const).filter(
      (k) => options[k] !== undefined,
    ),
    physiology = given.length ? skinPhysiology(options) : undefined,
    toMm = 1000 / unitsPerMeter,
    burley: SkinBurley | undefined =
      options.radius === undefined
        ? undefined
        : {
            radius: (Array.isArray(options.radius) && options.radius.length === 3
              ? options.radius.map((r: number) => r * toMm)
              : options.radius) as [number, number, number],
            albedo: options.albedo,
          },
    profile: SkinDiffusion = burley ?? (physiology ? skinProfileOf(physiology) : skinPublishedProfile);
  if (burley) burleyWidths(burley);
  else if (options.albedo !== undefined) throw new TypeError('skin albedo needs a radius; pass radius with it');
  // The published table is shared; a physiology's own lives with this feature and goes with its last material.
  let own: [Texture, Texture] | undefined,
    relief: SkinReliefShares | undefined,
    users = 0;
  const scale = float(unitsPerMeter / 1000),
    depth = float((thickness * 1000) / unitsPerMeter),
    cached = new Map<string, string>();
  return {
    name: 'skin',
    serialization: () => ({
      unitsPerMeter,
      thickness,
      ...Object.fromEntries(given.map((k) => [k, options[k]])),
      ...(oil ? { oil, oilRoughness } : {}),
      ...(micro ? { micro, sebum, ...(microSpace === 'uv1' ? { microSpace } : {}) } : {}),
      ...(fuzz ? { fuzz, fuzzColor: [...fuzzColor], fuzzRoughness } : {}),
      ...(burley
        ? {
            radius: [...options.radius!],
            ...(options.albedo ? { albedo: [...options.albedo] } : {}),
          }
        : {}),
    }),
    shader(source, group) {
      const id = group + source;
      let out = cached.get(id);
      if (out !== undefined) return out;
      out = micro
        ? microCode(
            float(1000 / unitsPerMeter),
            float(micro),
            float(sebum),
            microSpace,
            group,
            !!poreMap,
            (relief ??= skinReliefShares(profile)),
          ) +
          code(group, scale, oil, oilRoughness * oilRoughness, fuzz, fuzzColor, fuzzRoughness * fuzzRoughness).replace(
            'return (1-fresnel)',
            'return margoSkinSebum(n,v,l)+(1-fresnel)',
          ) +
          shaded(source, 'margoSkinLight', `${statements} s=margoSkinMicro(i,s);`, 'skin')
        : code(group, scale, oil, oilRoughness * oilRoughness, fuzz, fuzzColor, fuzzRoughness * fuzzRoughness) +
          shaded(source, 'margoSkinLight', statements, 'skin');
      // With subsurface: the profile already carries light past the terminator, so its wrap goes, and light through
      // the part leaves by the skin profile in place of the generic translucency lobe.
      if (out.includes(sssCall))
        out =
          through(depth, profile) +
          out.replace(wrapCall, 'direct_light(s,v,l)').replace(sssCall, 'margoSkinThrough(i,s,l)');
      if (cached.size >= 16) cached.clear();
      cached.set(id, out);
      return out;
    },
    // The environment's diffuse light (EnvironmentLighting's spherical harmonics) goes through the profile too.
    lit: (source) => {
      const out = localShaded(source, 'margoSkinLight');
      return out.includes(iblDiffuse)
        ? ambientCode + out.replace(iblDiffuse, 'let irradiance = margoSkinIrradiance(sh, params, n);')
        : out;
    },
    bindings(device: GPUDevice) {
      const [table, bands] = physiology || burley ? (own ??= makeTables(profile)) : (published ??= makeTables(profile)),
        [view, sampler] = table.bind(device, false)!;
      const entries: GPUBindGroupEntry[] = [
        { binding: 130, resource: view },
        { binding: 131, resource: sampler },
        { binding: 132, resource: bands.bind(device, false)![0] },
      ];
      if (poreMap) {
        const [pores, poreSampler] = poreMap.bind(device, true) ?? whiteTexture(device, '2d');
        entries.push({ binding: 140, resource: pores }, { binding: 141, resource: poreSampler });
      }
      return entries;
    },
    attach() {
      users++;
    },
    detach() {
      if (--users > 0) return;
      own?.forEach((t) => t.dispose());
      own = undefined;
    },
  };
}
