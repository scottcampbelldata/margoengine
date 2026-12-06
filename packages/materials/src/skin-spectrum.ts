// Skin from what is in it, after the spectral model of Donner and Jensen ("A Spectral BSSRDF for Shading Human Skin",
// EGSR 2006): melanin, a blend of brown-black eumelanin and yellow-red pheomelanin (their Eq. 3 to 6), over a dermis
// that holds blood, oxy- and deoxy-hemoglobin (Eq. 7), with the reduced scattering of Eq. 8 (after Bashkatov et al.
// 2005) and the index 1.4 in the tissue, under a surface of stratum corneum (see `surface`). Their 0.25 mm epidermis
// is kept as the scattering of the top 0.25 mm, but only its top 0.075 mm, the measured epidermis (stratum corneum 18
// and cellular epidermis 57 micrometres on the forearm, Sandby-Moller, Poulsen and Wulf 2003; median 63 in 3,526
// forearms, Jonasson et al. 2023), holds the melanin. The 0.175 mm below it is papillary dermis, scattering as the
// epidermis does, with the tissue baseline and water and no blood (in vivo the upper 0.2 mm of dermis holds blood,
// median 1.1% in 3,526 forearms, Jonasson et al. 2023; put there unpackaged, its Soret band took 0.03 to 0.06 of
// reflectance from 400 to 440 nm that measured skin keeps, and with vessel packaging it broke the inner-arm fits, so
// it stays out, docs/limits.md). The blood's dermis, deep enough to count as endless, scatters half as much. Melanin
// spread through all 0.25 mm sent back, from inside the pigment, blue light that never met it twice: dark skin read
// grey, and fits made dark skin of pheomelanin, whose steeper spectrum (lambda^-4.75 against eumelanin's lambda^-3.33)
// hid it. With the melanin where it is, every skin group of the ISSA archive fits as mostly eumelanin, as chemistry
// finds it (74% in every skin colour, Del Bino et al. 2015). Hemoglobin's absorption is the measured molar extinction
// compiled by Prahl (OMLC, from Gratzer and Kollias), every 4 nm from 380 to 780 nm, at 150 g of hemoglobin a litre of
// blood. The rest of the tissue absorbs as the exponential term of the bloodless-skin baseline of Eq. 5 (after Jacques
// 1998) and, in both dermal layers, measured water (Pope and Fry 1997 to 720 nm, Segelstein 1981 above) at the 65% of Choudhury et al. 2010 (in Jacques
// 2013). The baseline's constant, 0.0244 / mm, is left out: it came from unpublished bloodless rat skin, and alone it is
// 2 to 7 times the whole dermal absorption measured in vivo from 650 to 700 nm in 3,526 forearms (Jonasson et al., JBO
// 2023, inverse Monte Carlo).
// The spectrum and colour are the exact transport of the three layers by adding and doubling (van de Hulst 1980; Prahl
// 1995): Henyey-Greenstein scattering with the anisotropy of van Gemert et al. 1989, g = 0.62 + 0.00029 lambda, scaled
// by delta-M (Wiscombe 1977), on Gauss nodes below the critical angle and Gauss-Radau nodes above it, under a normal
// beam through the surface. The surface is the stratum corneum, dry keratin of index 1.51 measured in vivo (Tearney et
// al. 1995), a film over the tissue's 1.4: it reflects 4.3% of a normal beam as a mirror, inside the 4 to 7% measured
// on skin of every colour (Scheuplein 1964; Anderson and Parrish 1981), and the BioSpec model's layers take it too
// (1.55; Krishnaswamy and Baranoski 2004). Donner and Jensen's single 1.4 reflects 2.8%: a spectrophotometer reads that
// mirror on top of the diffuse light, and on dark skin, whose diffuse blue is 2 to 3%, the missing 1.5% was a third of
// the blue it reads, so dark skin fitted with too little melanin and made up the red with deoxygenated blood (10% at
// 39% oxygen in the `dark` preset, where dermis holds about 1%).
// The shape of the light's spread (`skinFrequency`, `skinProfileOf`) is the multipole diffusion of Donner and Jensen
// ("Light Diffusion in Multi-Layered Translucent Materials", SIGGRAPH 2005) in the frequency domain, where layers add
// as in Kubelka and Munk, R = R1 + T1 R2 T2 / (1 - R1' R2) with T2 a layer's transmittance from below, at every
// spatial frequency; the top 0.25 mm, thinner than a free path in red, diffuses as one slab of its mean absorption. A point source at depth z sends a share 1/2 exp(-|z| sqrt(sigma_tr^2 + k^2)) of its light through
// a plane at frequency k (rad/mm), so a layer's reflectance and transmittance are sums over its poles in closed form,
// and at k = 0 they are the total reflectance, which for a half-space is the Rd of Jensen et al. (SIGGRAPH 2001). The
// spectrum goes to linear sRGB through the CIE 1931 standard observer under CIE illuminant D65 (the CIE's tables, read
// at the model's wavelengths) and the sRGB matrix (IEC 61966-2-1), each channel divided by its sum so that a flat
// reflectance r is the grey r. The profile is fitted with the Gaussians of d'Eon and Luebke (GPU Gems 3, 2007) and two
// narrower ones for the short reach of melanin-rich skin, by non-negative least squares on the frequency profile, where
// a Gaussian of variance v is exp(-v k^2 / 2).
/** What a skin is made of: the parameters of Donner and Jensen 2006 less its oil. */
export interface SkinPhysiology {
  /**
   * Volume fraction of melanin in the epidermis, 0 to 0.5 (measured skin: about 0.019 very light to 0.24 dark, see
   * `skinTones`; Jacques 1998 gives 1.3% to 43% melanosomes, light to dark). Default 0.025.
   */
  melanin?: number;
  /**
   * Share of the melanin that is eumelanin (brown-black), the rest pheomelanin (yellow-red), 0 to 1. Default 0.7 (human
   * epidermis holds about 74% eumelanin at every skin colour, Del Bino et al. 2015).
   */
  melaninBlend?: number;
  /**
   * Volume fraction of blood in the dermis below the papillary layer, 0.001 to 0.2. Default 0.013 (median 0.011 in the
   * upper dermis of 3,526 forearms, Jonasson et al. 2023; see `skinTones` for the fits).
   */
  hemoglobin?: number;
  /**
   * Share of the hemoglobin carrying oxygen, 0 to 1. Default 0.75 (Donner and Jensen; median 0.50, quartiles 0.41 and
   * 0.60, in forearms, Jonasson et al. 2023; see `skinTones` for the fits).
   */
  oxygenation?: number;
}
/** The six skin colour groups of the individual typology angle, lightest first (Chardon et al. 1991). */
export type SkinTone = 'veryLight' | 'light' | 'intermediate' | 'tan' | 'brown' | 'dark';
/**
 * A physiology for each skin colour group of the individual typology angle, ITA = atan((L* - 50) / b*): very light
 * above 55 degrees, light 41 to 55, intermediate 28 to 41, tan 10 to 28, brown -30 to 10, dark below -30 (Chardon,
 * Cretois and Hourseau 1991; Del Bino and Bernerd 2013). Each is fitted (not measured) by least squares on the mean
 * cheek spectrum, 400 to 700 nm every 20, and the mean colour of every record in its group of the International Skin
 * Spectra Archive (Lu, Xiao, Pointer et al., Scientific Data 2025, 2,511 cheeks of Caucasian, Chinese, Japanese, Thai,
 * Iraqi, Arabian, South Asian and African subjects, CC BY 4.0), together, a CIELAB unit weighing as 0.032 of
 * reflectance, as its d/8 instruments read it through an 8 mm port (`SkinInstrument`, the mirror reflection
 * `skinSurfaceReflectance` included), with the blend held at the 74% eumelanin of Del Bino et al. 2015 and blood and
 * oxygen inside their published ranges. Read that way each lands within 0.1 to 0.5 CIELAB units of its group's
 * measured colour, its spectrum within 0.010 rms (skin-measured.test.js). Every fit takes 1.5% to 2.6% blood, the
 * dark group 2.6% at 58% oxygen; `intermediate` and `tan` take the most oxygen the range allows (docs/limits.md). No
 * open spectra of Hispanic or Latino skin were found; Mexican adults' median ITA of 15.4 (PRODER 2019) falls in `tan`.
 */
export const skinTones: Readonly<Record<SkinTone, Readonly<Required<SkinPhysiology>>>> = Object.freeze({
  veryLight: Object.freeze({ melanin: 0.0186, melaninBlend: 0.74, hemoglobin: 0.0152, oxygenation: 0.903 }),
  light: Object.freeze({ melanin: 0.0281, melaninBlend: 0.74, hemoglobin: 0.0155, oxygenation: 0.964 }),
  intermediate: Object.freeze({ melanin: 0.0404, melaninBlend: 0.74, hemoglobin: 0.0169, oxygenation: 0.993 }),
  tan: Object.freeze({ melanin: 0.0588, melaninBlend: 0.74, hemoglobin: 0.015, oxygenation: 0.993 }),
  brown: Object.freeze({ melanin: 0.1082, melaninBlend: 0.74, hemoglobin: 0.0156, oxygenation: 0.93 }),
  dark: Object.freeze({ melanin: 0.2352, melaninBlend: 0.74, hemoglobin: 0.0257, oxygenation: 0.577 }),
});
/** Hemoglobin molar extinction in 1 / (cm M), oxy then deoxy, every 4 nm from 380 nm (Prahl, OMLC). */
const blood = [
  109564, 145232, 125420, 148668, 148100, 159544, 189740, 180004, 231612, 202124, 266232, 223296, 308716, 253368,
  422320, 287356, 500200, 321344, 521880, 363848, 480360, 407560, 376236, 461200, 283112, 500840, 214120, 552160,
  132820, 547040, 102580, 413280, 81444, 282724, 67044, 173320, 58864, 62640, 49496, 30698.8, 44480, 23388.8, 39807.2,
  19260.8, 34870.8, 17025.6, 31620, 15310, 28850.8, 14792.8, 26629.2, 14550, 25180.4, 15212.4, 24174.8, 15898, 23086.8,
  17469.6, 21850.4, 19041.2, 20932.8, 20862, 20418, 22803.6, 19996, 24745.2, 20150.4, 26936.8, 21001.6, 29263.2,
  24202.4, 31589.6, 29269.2, 34397.6, 35990, 37490, 43876, 40584, 49752, 43592, 53236, 46592, 52096, 49708, 46660,
  52496, 39675.2, 54080, 34476.8, 54540, 32613.2, 53788, 33915.6, 50572, 40172, 46948, 49172, 43340, 55540, 40092,
  50104, 37020, 34639.6, 34332.8, 19763.2, 31075.2, 10468.4, 25470, 5683.6, 19800, 3200, 14677.2, 2128, 12567.6, 1647.6,
  10477.6, 1364.4, 8591.2, 1110, 7344.8, 942, 6509.6, 774, 5906.8, 658.8, 5366.8, 561.2, 4930.8, 478.8, 4602.4, 442,
  4345.2, 405.2, 4088.4, 379.2, 3857.6, 356.8, 3642.64, 335.2, 3427.68, 319.6, 3226.56, 308.4, 3053.96, 298, 2881.4,
  290, 2708.84, 282, 2554.4, 277.6, 2407.92, 274.4, 2261.48, 274.4, 2115, 277.6, 2000.48, 282, 1897.56, 290, 1794.28,
  298, 1687.76, 308.4, 1583.52, 319.6, 1497.4, 332, 1411.32, 348, 1325.88, 364, 1244.44, 381.2, 1152.8, 398.8, 1102.2,
  418.8, 1101.76, 446, 1115.88, 473.2, 1207.4, 502.8, 1333.24, 533.2, 1515.32, 562, 1560.48, 586, 1548.52, 610, 1459.56,
  636.4, 1361.32, 663.6, 1262.44, 689.2, 1163.56, 710, 1075.44,
];
const count = blood.length / 2;
/** The wavelengths of `skinReflectance`, in nanometres: 380 to 780 every 4. */
export const skinWavelengths: readonly number[] = Array.from({ length: count }, (_, i) => 380 + 4 * i);
/** Pure water's absorption in 1 / cm every 20 nm from 380 nm: Pope and Fry 1997 to 720 nm, Segelstein 1981 above. */
const water = [
  0.000114, 0.0000663, 0.0000454, 0.0000635, 0.0000979, 0.000127, 0.000204, 0.000409, 0.000474, 0.000619, 0.000896,
  0.00222, 0.00276, 0.00311, 0.0041, 0.00465, 0.00624, 0.0123, 0.0248, 0.0261, 0.0227,
];
/** A table every `step` nm from 380 nm, read at `w` by straight lines. */
const read = (table: number[], step: number, w: number) => {
  const t = Math.min((w - 380) / step, table.length - 1.000001),
    i = Math.floor(t);
  return table[i] + (t - i) * (table[i + 1] - table[i]);
};
/**
 * The CIE 1931 standard observer, x, y and z, and CIE illuminant D65, every 4 nm from 380 nm: the CIE's 1 nm tables
 * (CIE 018:2019 Table 6, DOI 10.25039/CIE.DS.xvudnb9b; ISO/CIE 11664-2:2022 Table B.1, DOI 10.25039/CIE.DS.hjfjmt59;
 * CC BY-SA 4.0) read at these wavelengths, to five figures.
 */
const cie = [
  0.001368, 0.000039, 0.00645, 49.975, 0.0019958, 0.000057176, 0.0094145, 51.845, 0.0033008, 0.000093508, 0.015588,
  53.714, 0.00533, 0.00015149, 0.025203, 60.27, 0.0087514, 0.00024691, 0.041438, 71.512, 0.01431, 0.000396, 0.06785,
  82.755, 0.020748, 0.00057222, 0.09854, 86.247, 0.033881, 0.00094116, 0.1613, 89.74, 0.055023, 0.0015308, 0.26261,
  91.875, 0.086958, 0.0024548, 0.41621, 92.653, 0.13438, 0.004, 0.6456, 93.432, 0.19861, 0.0065462, 0.95944, 90.732,
  0.25878, 0.0097677, 1.2581, 88.032, 0.3049, 0.013583, 1.4948, 90.319, 0.33435, 0.018007, 1.6564, 97.592, 0.34828,
  0.023, 1.7471, 104.86, 0.34929, 0.028351, 1.7804, 109.72, 0.34181, 0.034521, 1.7792, 114.58, 0.33004, 0.041768, 1.764,
  117.17, 0.31403, 0.050244, 1.7336, 117.49, 0.2908, 0.06, 1.6692, 117.81, 0.26042, 0.070911, 1.5645, 116.63, 0.21841,
  0.083667, 1.3899, 115.45, 0.17333, 0.099046, 1.1878, 115.07, 0.13218, 0.11753, 0.9942, 115.5, 0.09564, 0.13902,
  0.81295, 115.92, 0.064581, 0.16272, 0.6521, 113.08, 0.041151, 0.19127, 0.52034, 110.23, 0.024144, 0.22673, 0.41618,
  108.92, 0.012162, 0.27018, 0.33486, 109.14, 0.0049, 0.323, 0.272, 109.35, 0.0022363, 0.38929, 0.22345, 108.73,
  0.0051748, 0.46339, 0.17923, 108.11, 0.015536, 0.54451, 0.13838, 107.2, 0.034815, 0.62935, 0.1039, 106, 0.06327, 0.71,
  0.07825, 104.79, 0.099456, 0.77784, 0.060788, 105.95, 0.14237, 0.83631, 0.047753, 107.11, 0.18914, 0.88496, 0.036936,
  107.03, 0.23832, 0.92373, 0.027712, 105.72, 0.2904, 0.954, 0.0203, 104.41, 0.34548, 0.97602, 0.014585, 104.26,
  0.40338, 0.99031, 0.010378, 104.12, 0.46434, 0.9981, 0.0073816, 103.24, 0.5283, 0.99986, 0.0053036, 101.62, 0.5945,
  0.995, 0.0039, 100, 0.66157, 0.98272, 0.0029348, 98.534, 0.72883, 0.96386, 0.0023094, 97.067, 0.79483, 0.9385,
  0.0019482, 96.225, 0.85793, 0.90701, 0.0017663, 96.007, 0.9163, 0.87, 0.00165, 95.788, 0.96722, 0.82758, 0.0014585,
  92.947, 1.0091, 0.78119, 0.001205, 90.106, 1.041, 0.73242, 0.0010494, 88.95, 1.0598, 0.68222, 0.00096864, 89.478,
  1.0622, 0.631, 0.0008, 90.006, 1.051, 0.57964, 0.00064544, 89.843, 1.0227, 0.52835, 0.0004354, 89.68, 0.97933,
  0.47803, 0.00028316, 89.219, 0.92319, 0.42908, 0.00022955, 88.459, 0.85445, 0.381, 0.00019, 87.699, 0.77295, 0.33282,
  0.00011685, 85.935, 0.6856, 0.28659, 0.000065, 84.171, 0.60111, 0.24489, 0.00003948, 83.371, 0.5226, 0.20816,
  0.000027653, 83.535, 0.4479, 0.175, 0.00002, 83.699, 0.37753, 0.14513, 0.000012133, 82.23, 0.31302, 0.11878,
  0.0000032, 80.761, 0.25612, 0.096189, 0, 80.064, 0.2071, 0.077121, 0, 80.139, 0.1649, 0.061, 0, 80.215, 0.12915,
  0.04755, 0, 81.04, 0.09969, 0.036564, 0, 81.865, 0.076804, 0.028077, 0, 81.479, 0.059807, 0.021801, 0, 79.882,
  0.04677, 0.017, 0, 78.284, 0.035405, 0.012835, 0, 74.859, 0.026345, 0.0095333, 0, 71.434, 0.0196, 0.0070854, 0,
  70.099, 0.014791, 0.0053431, 0, 70.854, 0.011359, 0.004102, 0, 71.609, 0.0086789, 0.0031341, 0, 72.705, 0.0066273,
  0.0023932, 0, 73.801, 0.0050526, 0.0018246, 0, 71.8, 0.0038339, 0.0013845, 0, 66.702, 0.0028993, 0.001047, 0, 61.604,
  0.0021966, 0.00079324, 0, 64.917, 0.0016601, 0.0005995, 0, 68.229, 0.0012463, 0.00045005, 0, 70.926, 0.00092874,
  0.00033538, 0, 73.006, 0.00069008, 0.0002492, 0, 75.087, 0.00051243, 0.00018505, 0, 70.489, 0.00038298, 0.0001383, 0,
  65.892, 0.00028889, 0.00010432, 0, 60.158, 0.00021917, 0.000079147, 0, 53.288, 0.00016615, 0.00006, 0, 46.418,
  0.00012585, 0.000045447, 0, 54.573, 0.000095394, 0.000034449, 0, 62.728, 0.000072313, 0.000026114, 0, 66.121,
  0.00005477, 0.000019779, 0, 64.752, 0.00004151, 0.00001499, 0, 63.383,
];
// Linear sRGB per wavelength: the sRGB matrix times the observer under D65, each channel divided by its sum (D65 white).
const toRgb = (() => {
  const rows = skinWavelengths.map((_, i) => {
      const [x, y, z, light] = cie.slice(4 * i, 4 * i + 4);
      return [
        light * (3.2406 * x - 1.5372 * y - 0.4986 * z),
        light * (-0.9689 * x + 1.8758 * y + 0.0415 * z),
        light * (0.0557 * x - 0.204 * y + 1.057 * z),
      ];
    }),
    white = [0, 1, 2].map((c) => rows.reduce((s, r) => s + r[c], 0));
  return rows.map((r) => r.map((v, c) => v / white[c]));
})();
/** Hemispherical internal reflectance of a boundary of relative index `n` (Egan and Hilgeman, as in Jensen et al. 2001). */
const internal = (n: number) => -1.44 / (n * n) + 0.71 / n + 0.668 + 0.0636 * n;
const boundary = (n: number) => (n === 1 ? 1 : (1 + internal(n)) / (1 - internal(n)));
interface Layer {
  absorb: number;
  scatter: number;
}
/** Reflectance from the entry face and transmittance to the far one, at frequency `k`, of a slab `depth` mm deep. */
function slab({ absorb, scatter }: Layer, depth: number, entry: number, far: number, k: number): [number, number] {
  const extinct = absorb + scatter,
    albedo = scatter / extinct,
    diffusion = 1 / (3 * extinct),
    source = 1 / extinct,
    q = Math.sqrt(3 * absorb * extinct + k * k),
    near = 2 * entry * diffusion,
    flux = (z: number) => Math.sign(z) * Math.exp(-q * Math.abs(z));
  if (depth === Infinity) return [(albedo / 2) * (flux(source) - flux(-2 * near - source)), 0];
  // The mirror images of the source in the two extrapolated boundaries repeat every 2 (depth + both distances).
  const period = 2 * (depth + near + 2 * far * diffusion);
  let r = 0,
    t = 0;
  for (let i = -8; i <= 8; i++) {
    const real = source + i * period,
      virtual = -2 * near - source + i * period;
    r += flux(real) - flux(virtual);
    t += flux(depth - real) - flux(depth - virtual);
  }
  return [(albedo / 2) * r, (albedo / 2) * t];
}
/**
 * Total diffuse reflectance of a half-space of a translucent material from its reduced scattering and absorption
 * coefficients (in any one unit of 1 / length) and its index: the dipole of Jensen, Marschner, Levoy and Hanrahan 2001.
 */
export function diffusionReflectance(scatter: number, absorb: number, ior = 1.4): number {
  if (!(scatter > 0) || !(absorb >= 0) || !(ior >= 1) || !Number.isFinite(scatter + absorb + ior))
    throw new RangeError('diffusionReflectance needs scatter above 0, absorb 0 or more and an ior of 1 or more');
  return slab({ absorb, scatter }, Infinity, boundary(ior), 1, 0)[0];
}
function fraction(v: unknown, low: number, high: number, label: string): number {
  if (typeof v !== 'number' || !(v >= low && v <= high))
    throw new RangeError(`skin ${label} must be from ${low} to ${high}; pass a fraction in that range`);
  return v;
}
/** The physiology with its defaults, checked. */
export function skinPhysiology(p: SkinPhysiology = {}): Required<SkinPhysiology> {
  if (typeof p !== 'object' || p === null)
    throw new TypeError('skin physiology must be an object such as { melanin: 0.05 }');
  return {
    melanin: fraction(p.melanin ?? 0.025, 0, 0.5, 'melanin'),
    melaninBlend: fraction(p.melaninBlend ?? 0.7, 0, 1, 'melaninBlend'),
    hemoglobin: fraction(p.hemoglobin ?? 0.013, 0.001, 0.2, 'hemoglobin'),
    oxygenation: fraction(p.oxygenation ?? 0.75, 0, 1, 'oxygenation'),
  };
}
function layers(p?: SkinPhysiology): { epidermis: Layer; papillary: Layer; dermis: Layer }[] {
  const { melanin, melaninBlend: blend, hemoglobin, oxygenation: oxygen } = skinPhysiology(p),
    // 2.303 e (150 g / l) / (64,500 g / mol) is in 1 / cm; a tenth of it per mm.
    perMm = (2.303 * 150) / 64500 / 10;
  return skinWavelengths.map((w, i) => {
    // Jacques's bloodless-tissue baseline less its constant (see the top of this file), and the dermis's water.
    const base = 8.53 * Math.exp(-(w - 154) / 66.2),
      wet = (0.65 * read(water, 20, w)) / 10,
      scatter = 14.74 * w ** -0.22 + 2.2e11 * w ** -4;
    return {
      epidermis: {
        absorb: melanin * (blend * 6.6e10 * w ** -3.33 + (1 - blend) * 2.9e14 * w ** -4.75) + (1 - melanin) * base,
        scatter,
      },
      papillary: { absorb: base + wet, scatter },
      dermis: {
        absorb:
          hemoglobin * perMm * (oxygen * blood[2 * i] + (1 - oxygen) * blood[2 * i + 1]) +
          (1 - hemoglobin) * base +
          wet,
        scatter: scatter / 2,
      },
    };
  });
}
/** The tissue's index and the stratum corneum's on top of it (see `surface`). */
const index = 1.4,
  corneum = 1.51;
/** Depths in millimetres: the melanin's epidermis and the papillary dermis under it, 0.25 mm together. */
const epidermis = 0.075,
  papillary = 0.175,
  // The diffusion's boundary under the same surface: its hemispherical reflectance for diffuse light from inside,
  // 2 int R(mu) mu dmu, by the midpoint rule on 4,000 cosines, in A = (1 + R) / (1 - R).
  air = (() => {
    let sum = 0;
    for (let i = 0; i < 4000; i++) sum += surface((i + 0.5) / 4000) * ((i + 0.5) / 4000);
    const r = (2 * sum) / 4000;
    return (1 + r) / (1 - r);
  })();
/**
 * Reflectance of the skin at frequency `k` (rad/mm), per wavelength. Diffusion cannot see layers thinner than a
 * transport mean free path (about 0.2 mm in red), and the epidermis (0.075 mm) and papillary dermis (0.175 mm) each
 * are: a point source a free path deep lands below them, and their profile turns negative. Here they diffuse as the
 * one 0.25 mm slab they scatter as, absorbing their thickness-weighted mean, over the dermis; the exact transport
 * below keeps them apart for the colour.
 */
function frequency(stack: ReturnType<typeof layers>, k: number): Float64Array {
  const top = epidermis + papillary;
  return Float64Array.from(stack, (l) => {
    const upper = {
        absorb: (epidermis * l.epidermis.absorb + papillary * l.papillary.absorb) / top,
        scatter: l.epidermis.scatter,
      },
      [r1, t1] = slab(upper, top, air, 1, k),
      [back, t2] = slab(upper, top, 1, air, k),
      [rd] = slab(l.dermis, Infinity, 1, 1, k);
    // Down through the top slab, back from the dermis, up again, with the light that bounces between them.
    return r1 + (t1 * rd * t2) / (1 - back * rd);
  });
}
const project = (spectrum: Float64Array): [number, number, number] => {
  const out: [number, number, number] = [0, 0, 0];
  spectrum.forEach((v, i) => {
    for (let c = 0; c < 3; c++) out[c] += v * toRgb[i][c];
  });
  return out;
};
/**
 * A spectrophotometer's view of skin: the radii, in millimetres, of the spot it reads and the spot it lights. Light
 * that enters inside the lit spot and leaves outside the read one is lost at the port's edge, and red light, which
 * spreads furthest, loses most.
 */
export interface SkinInstrument {
  /** Radius of the spot read, in mm, above 0 (a Konica Minolta CM-2600d with its 8 mm aperture reads 4). */
  aperture: number;
  /** Radius of the spot lit, in mm, at least `aperture`. Default `aperture` (the CM-2600d's 8 mm mask lights 5.5). */
  illuminated?: number;
}
/** Bessel J1 by the polynomials of Abramowitz and Stegun 9.4.4 and 9.4.6 (error below 1.3e-8 and 1.1e-8). */
function besselJ1(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 3) {
    const y = (x / 3) ** 2;
    return (
      x *
      (0.5 +
        y *
          (-0.56249985 + y * (0.21093573 + y * (-0.03954289 + y * (0.00443319 + y * (-0.00031761 + y * 0.00001109))))))
    );
  }
  const y = 3 / ax,
    f =
      0.79788456 +
      y * (0.00000156 + y * (0.01659667 + y * (0.00017105 + y * (-0.00249511 + y * (0.00113653 - y * 0.00020033))))),
    t =
      ax -
      2.35619449 +
      y * (0.12499612 + y * (0.0000565 + y * (-0.00637879 + y * (0.00074348 + y * (0.00079824 - y * 0.00029166)))));
  return (Math.sign(x) * f * Math.cos(t)) / Math.sqrt(ax);
}
/**
 * Share of the skin's diffuse light that a read spot of radius a inside a lit spot of radius b collects, per
 * wavelength: 2 (b / a) times the integral over k of J1(k a) J1(k b) F(k) / k, with F the frequency profile divided by
 * its value at 0 (the overlap of two discs in the Hankel domain), summed on frequencies from 0.002 to 80 rad/mm evenly
 * in their logarithm and divided by the same sum with F = 1, so that skin that does not spread loses nothing (good to
 * 0.2% against a fine sum).
 */
function portShare(
  stack: ReturnType<typeof layers>,
  { aperture, illuminated = aperture }: SkinInstrument,
): Float64Array {
  if (!(aperture > 0) || !(illuminated >= aperture) || !Number.isFinite(illuminated))
    throw new RangeError('a skin instrument needs an aperture above 0 and an illuminated radius at least as large');
  const zero = frequency(stack, 0),
    out = new Float64Array(stack.length);
  let total = 0;
  for (let k = 0.002; k < 80; k *= 1.03) {
    const weight = ((besselJ1(k * illuminated) * besselJ1(k * aperture)) / k) * (k * 0.03),
      at = frequency(stack, k);
    total += weight;
    for (let i = 0; i < out.length; i++) out[i] += (weight * at[i]) / zero[i];
  }
  return out.map((v) => v / total);
}
/**
 * Total diffuse reflectance of skin at each of `skinWavelengths`, its surface sheen left out. With an `instrument`,
 * what that spectrophotometer reads: the exact transport times the share its port collects (`SkinInstrument`).
 */
export function skinReflectance(physiology?: SkinPhysiology, instrument?: SkinInstrument): Float64Array {
  const stack = layers(physiology),
    total = transport(stack);
  if (instrument === undefined) return total;
  const share = portShare(stack, instrument);
  return total.map((v, i) => v * share[i]);
}
/**
 * The skin's frequency profile in linear sRGB at `k` rad/mm, each colour divided by its total: 1 at 0, falling as the
 * light spreads. The Hankel transform of the radial profile; tests compare it with measured and fitted profiles.
 */
export function skinFrequency(physiology: SkinPhysiology | undefined, k: number): [number, number, number] {
  const stack = layers(physiology),
    zero = project(frequency(stack, 0)),
    at = project(frequency(stack, k));
  return [at[0] / zero[0], at[1] / zero[1], at[2] / zero[2]];
}
/** The diffuse colour (albedo) of skin in linear sRGB: the `PbrMaterial` `color` that goes with `skin(physiology)`. */
export function skinColor(physiology?: SkinPhysiology): [number, number, number] {
  return project(skinReflectance(physiology));
}
/** The Gaussian variances, in square millimetres, a fitted profile may use: d'Eon and Luebke's six and two narrower. */
const variances = [0.0004, 0.0016, 0.0064, 0.0484, 0.187, 0.567, 1.99, 7.41];
/** Lawson and Hanson's non-negative least squares (Solving Least Squares Problems, 1974, ch. 23), for a few columns. */
function nonNegative(rows: number[][], b: number[]): number[] {
  const n = rows[0].length,
    x = new Array<number>(n).fill(0),
    held = new Set<number>(),
    solve = (cols: number[]) => {
      const k = cols.length,
        m = cols.map((a) => [
          ...cols.map((c) => rows.reduce((s, r) => s + r[a] * r[c], 0)),
          rows.reduce((s, r, i) => s + r[a] * b[i], 0),
        ]);
      for (let p = 0; p < k; p++) {
        let top = p;
        for (let r = p + 1; r < k; r++) if (Math.abs(m[r][p]) > Math.abs(m[top][p])) top = r;
        [m[p], m[top]] = [m[top], m[p]];
        for (let r = 0; r < k; r++)
          if (r !== p) {
            const f = m[r][p] / m[p][p];
            for (let c = p; c <= k; c++) m[r][c] -= f * m[p][c];
          }
      }
      return cols.map((_, a) => m[a][k] / m[a][a]);
    };
  for (let round = 0; round < 4 * n; round++) {
    const residual = b.map((v, i) => v - rows[i].reduce((s, a, j) => s + a * x[j], 0));
    let next = -1,
      best = 1e-12;
    for (let j = 0; j < n; j++) {
      const g = rows.reduce((s, r, i) => s + r[j] * residual[i], 0);
      if (!held.has(j) && g > best) [best, next] = [g, j];
    }
    if (next < 0) break;
    held.add(next);
    for (let inner = 0; inner < 4 * n; inner++) {
      const cols = [...held],
        z = solve(cols);
      if (z.every((v) => v > 0)) {
        x.fill(0);
        cols.forEach((c, a) => (x[c] = z[a]));
        break;
      }
      let step = 1;
      cols.forEach((c, a) => {
        if (z[a] <= 0) step = Math.min(step, x[c] / (x[c] - z[a]));
      });
      cols.forEach((c, a) => {
        x[c] += step * (z[a] - x[c]);
        if (x[c] <= 1e-14) {
          x[c] = 0;
          held.delete(c);
        }
      });
    }
  }
  return x;
}
/**
 * The diffusion profile of skin made of `physiology` as Gaussians: rows of a variance in square millimetres and the red,
 * green and blue weights, each colour's weights summing to 1, in the form of d'Eon and Luebke's fit. `skin(physiology)`
 * draws with it.
 */
export function skinProfileOf(physiology?: SkinPhysiology): [number, number, number, number][] {
  const stack = layers(physiology),
    zero = project(frequency(stack, 0)),
    // Spatial frequencies from 0.02 to 300 rad/mm, evenly in their logarithm.
    ks = Array.from({ length: 80 }, (_, i) => 0.02 * 15000 ** (i / 79)),
    values = ks.map((k) => project(frequency(stack, k))),
    weights = [0, 1, 2].map((c) => {
      const rows = ks.map((k) => variances.map((v) => Math.exp((-v * k * k) / 2))),
        b = values.map((v) => v[c] / zero[c]);
      // A heavy row holds the weights to a sum of 1, so the profile keeps all the light.
      rows.push(variances.map(() => 30));
      b.push(30);
      const w = nonNegative(rows, b),
        sum = w.reduce((s, v) => s + v, 0);
      return w.map((v) => v / sum);
    });
  return variances
    .map((v, j): [number, number, number, number] => [v, weights[0][j], weights[1][j], weights[2][j]])
    .filter(([, r, g, b]) => r + g + b > 0);
}

// The colour: exact transport through the three layers by adding and doubling. Matrices act on fluxes, entry [i][j] the
// flux leaving in direction i per unit of flux arriving from direction j, both cosines from the quadrature below.
const critical = Math.sqrt(1 - 1 / (index * index));
const legendre = (x: number, count: number) => {
  const p = [1, x];
  for (let l = 2; l < count; l++) p.push(((2 * l - 1) * x * p[l - 1] - (l - 1) * p[l - 2]) / l);
  return p.slice(0, count);
};
/** Gauss nodes on (0, critical) and Gauss-Radau nodes on (critical, 1], whose last node is the normal itself. */
const quadrature = (() => {
  const half = 5,
    mu: number[] = [],
    weight: number[] = [];
  for (let i = 1; i <= half; i++) {
    let t = Math.cos((Math.PI * (i - 0.25)) / (half + 0.5)),
      slope = 1;
    for (let k = 0; k < 50; k++) {
      const p = legendre(t, half + 1);
      slope = (half * (t * p[half] - p[half - 1])) / (t * t - 1);
      t -= p[half] / slope;
    }
    mu.push((critical * (t + 1)) / 2);
    weight.push(critical / ((1 - t * t) * slope * slope));
  }
  // Radau on [-1, 1] with +1 fixed: the other nodes are the roots of (P[n-1] - P[n]) / (1 - t), found by bisection.
  const span = (1 - critical) / 2,
    f = (t: number) => {
      const p = legendre(t, half + 1);
      return (p[half - 1] - p[half]) / (1 - t);
    };
  for (let k = 0; k < 4000; k++) {
    let lo = -1 + (2 * k) / 4001,
      hi = -1 + (2 * (k + 1)) / 4001;
    if (f(lo) * f(hi) > 0) continue;
    for (let s = 0; s < 60; s++) {
      const m = (lo + hi) / 2;
      if (f(lo) * f(m) <= 0) hi = m;
      else lo = m;
    }
    const p = legendre(hi, half);
    mu.push(critical + span * (hi + 1));
    weight.push((span * (1 + hi)) / (half * half * p[half - 1] * p[half - 1]));
  }
  mu.push(1);
  weight.push((span * 2) / (half * half));
  return { mu, weight };
})();
const size = quadrature.mu.length,
  terms = 2 * size,
  basis = quadrature.mu.map((m) => legendre(m, terms));
type Matrix = Float64Array;
function product(a: Matrix, b: Matrix): Matrix {
  const c = new Float64Array(size * size);
  for (let i = 0; i < size; i++)
    for (let k = 0; k < size; k++) {
      const v = a[i * size + k];
      for (let j = 0; j < size; j++) c[i * size + j] += v * b[k * size + j];
    }
  return c;
}
/** (I - a)^-1 b for b of `cols` columns, by Gauss-Jordan elimination with partial pivoting. */
function solve(a: Matrix, b: Matrix, cols = size): Matrix {
  const m = Float64Array.from(a, (v, i) => (i % (size + 1) === 0 ? 1 : 0) - v),
    x = Float64Array.from(b);
  for (let p = 0; p < size; p++) {
    let top = p;
    for (let r = p + 1; r < size; r++) if (Math.abs(m[r * size + p]) > Math.abs(m[top * size + p])) top = r;
    if (top !== p) {
      for (let c = 0; c < size; c++) [m[p * size + c], m[top * size + c]] = [m[top * size + c], m[p * size + c]];
      for (let c = 0; c < cols; c++) [x[p * cols + c], x[top * cols + c]] = [x[top * cols + c], x[p * cols + c]];
    }
    const pivot = m[p * size + p];
    for (let r = 0; r < size; r++) {
      const f = r === p ? 0 : m[r * size + p] / pivot;
      if (f === 0) continue;
      for (let c = p; c < size; c++) m[r * size + c] -= f * m[p * size + c];
      for (let c = 0; c < cols; c++) x[r * cols + c] -= f * x[p * cols + c];
    }
  }
  for (let r = 0; r < size; r++) for (let c = 0; c < cols; c++) x[r * cols + c] /= m[r * size + r];
  return x;
}
const anisotropy = (w: number) => 0.62 + 0.00029 * w;
/**
 * Reflection and transmission of a layer of reduced scattering `scatter` and absorption `absorb` (1 / mm), `depth` mm
 * deep (Infinity for a half-space), at wavelength `w`: Henyey-Greenstein scattering scaled by delta-M, started from a
 * layer 1e-5 deep in single scattering and doubled.
 */
function layerMatrices({ absorb, scatter }: Layer, depth: number, w: number): [Matrix, Matrix] {
  const g = anisotropy(w),
    cut = g ** terms,
    // The true scattering is scatter / (1 - g); delta-M moves the forward peak, a share `cut` of it, into the beam.
    s = (scatter / (1 - g)) * (1 - cut),
    albedo = s / (s + absorb),
    moments = Array.from({ length: terms }, (_, l) => (2 * l + 1) * ((g ** l - cut) / (1 - cut))),
    phase = (i: number, j: number, back: boolean) =>
      moments.reduce((sum, c, l) => sum + c * basis[i][l] * basis[j][l] * (back && l % 2 ? -1 : 1), 0),
    tau = depth * (s + absorb),
    steps = tau === Infinity ? 0 : Math.max(0, Math.ceil(Math.log2(tau / 1e-3))),
    thin = tau === Infinity ? 1e-3 : tau / 2 ** steps;
  let r = new Float64Array(size * size),
    t = new Float64Array(size * size);
  for (let i = 0; i < size; i++)
    for (let j = 0; j < size; j++) {
      const share = (quadrature.weight[i] * albedo * thin) / (2 * quadrature.mu[j]);
      r[i * size + j] = share * phase(i, j, true);
      t[i * size + j] = share * phase(i, j, false) + (i === j ? 1 - thin / quadrature.mu[i] : 0);
    }
  // Two equal layers: R' = R + T (I - R R)^-1 R T and T' = T (I - R R)^-1 T.
  const both = new Float64Array(2 * size * size);
  for (let step = 0; tau === Infinity ? step < 90 : step < steps; step++) {
    const rt = product(r, t);
    for (let i = 0; i < size; i++)
      for (let j = 0; j < size; j++) {
        both[i * 2 * size + j] = rt[i * size + j];
        both[i * 2 * size + size + j] = t[i * size + j];
      }
    const x = solve(product(r, r), both, 2 * size),
      next = new Float64Array(size * size);
    for (let i = 0; i < size; i++)
      for (let k = 0; k < size; k++) {
        const v = t[i * size + k];
        for (let j = 0; j < size; j++) {
          r[i * size + j] += v * x[k * 2 * size + j];
          next[i * size + j] += v * x[k * 2 * size + size + j];
        }
      }
    t = next;
    if (tau === Infinity && t.every((v) => Math.abs(v) < 1e-7)) break;
  }
  return [r, t];
}
/** Unpolarised Fresnel reflectance between indices `a` and `b` for light whose sine times index is `invariant`. */
function interface_(a: number, b: number, invariant: number): number {
  const ca = Math.sqrt(1 - (invariant / a) ** 2),
    cb = Math.sqrt(1 - (invariant / b) ** 2),
    s = (a * ca - b * cb) / (a * ca + b * cb),
    p = (a * cb - b * ca) / (a * cb + b * ca);
  return (s * s + p * p) / 2;
}
/**
 * Reflectance of skin's surface for light in the tissue at cosine `mu`, the same from air at the matching angle: the
 * stratum corneum, dry keratin of index 1.51 (Tearney et al. 1995), over tissue of 1.4, an incoherent film (18 um,
 * many wavelengths deep) between air and the tissue. At normal incidence it reflects 4.3% (Anderson and Parrish 1981
 * and Scheuplein 1964 measure 4 to 7% at every skin colour) where a bare 1.4 surface reflects 2.8%. The film adds no
 * total internal reflection (n sin theta is kept through it), so light escapes inside the same cone.
 */
function surface(mu: number): number {
  const invariant = Math.sqrt(1 - mu * mu) * index;
  if (invariant >= 1) return 1;
  const top = interface_(1, corneum, invariant),
    under = interface_(corneum, index, invariant);
  return top + ((1 - top) ** 2 * under) / (1 - top * under);
}
const inside = quadrature.mu.map(surface),
  normal = surface(1);
/**
 * The share of a normal beam that skin's surface reflects as a mirror, 0.0426: the stratum corneum's film (`surface`).
 * `skinReflectance` leaves it out; a d/8 or 8/h spectrophotometer with its specular port closed reads it on top.
 */
export const skinSurfaceReflectance: number = normal;
/** Diffuse reflectance of the skin at each wavelength: a normal beam enters, its mirror reflection left out. */
function transport(stack: ReturnType<typeof layers>): Float64Array {
  const top = new Float64Array(size * size);
  inside.forEach((v, i) => (top[i * size + i] = v));
  return Float64Array.from(stack, (l, k) => {
    const w = skinWavelengths[k],
      [r1, t1] = layerMatrices(l.epidermis, epidermis, w),
      [rp, tp] = layerMatrices(l.papillary, papillary, w),
      [rd] = layerMatrices(l.dermis, Infinity, w),
      // Down through a layer, back from what lies under it with every bounce between them, up again: the papillary
      // dermis over the dermis, then the epidermis over both.
      under = product(tp, solve(product(rd, rp), product(rd, tp))),
      r2 = rp.map((v, i) => v + under[i]),
      back = product(t1, solve(product(r2, r1), product(r2, t1))),
      r = r1.map((v, i) => v + back[i]),
      beam = new Float64Array(size * size);
    beam[(size - 1) * size] = 1 - normal;
    // Light coming up is partly reflected back down by the surface, again and again.
    const up = solve(product(r, top), product(r, beam));
    return inside.reduce((sum, v, i) => sum + (1 - v) * up[i * size], 0);
  });
}
