// A live conifer's total needle surface area from its size (KB-PROCEDURAL-CROWNGAP1): the measured foliage weight of
// dominant and codominant trees of each species, times each species' measured needle surface area per unit dry weight.
//
// - Foliage weight: J. K. Brown, "Weight and density of crowns of Rocky Mountain conifers", USDA Forest Service Research
//   Paper INT-197, 1978, https://research.fs.usda.gov/treesearch/40118 (trees felled or climbed and limbed in western
//   Montana and northern Idaho, April to October after the new foliage had grown, so the larch is in leaf; ovendry
//   weights). Trees over 1 inch d.b.h.: live crown weight from d.b.h. alone, Table 1 (pounds, inches), times the
//   foliage share of the live crown P1, Table 16. Trees under 1 inch: live crown weight from height, Table 3 (feet), times
//   the foliage share of Table 15. Both are printed equations, not read off a chart. Outside each equation's sample
//   range the tree takes the range's end (Brown warns past about 40 inches); a smaller tree's height table holds below.
// - Needle area per weight, total (both sides) area per kilogram of dry needles, from the population nearest Brown's:
//   Douglas-fir and western white pine from J. D. Marshall and R. A. Monserud, "Foliage height influences specific leaf
//   area of three conifer species", Canadian Journal of Forest Research 33(1), 2003, 164-170,
//   https://doi.org/10.1139/x02-158 (66 trees felled in northern Idaho, inland Douglas-fir var. glauca, whole crowns in
//   quarters, the species means 34.3 and 41.4 cm2 projected a gram); projected to hemi-surface by the coefficients
//   B. Berner and B. E. Law use (Douglas-fir 1.19, Barclay and Goodman; Pinus 1.18, Law et al.), doubled for both sides.
//   Western larch, western red cedar and grand fir from Berner and Law, "Plant traits, productivity, biomass and soil
//   properties from forest sites in the Pacific Northwest, 1999-2014", Scientific Data 3, 160002, 2016,
//   https://doi.org/10.1038/sdata.2016.2, Table 2 (CC BY 4.0): hemi-surface area per gram of carbon times the leaf
//   carbon share, doubled. Cross-check: Berner and Law's own Douglas-fir (Oregon and northern California) gives 12.2 m2 a
//   kilogram, 1.5 times the inland 8.2, and their white pine 10.4 against 9.8.
//
// The Central Alps species: foliage mass from d.b.h. and age, Forrester et al. 2017 equation 5 (Mendeley Data
// 10.17632/4jytx9s44j.1, CC BY 4.0, Table A.5): kg = CF exp(ln b0 + b ln d + c ln age), d in cm, for Picea abies (892
// trees, d 1 to 76.4 cm, 17 to 131 years), Pinus sylvestris standing in for the Swiss stone and mountain pines, which
// the table does not hold (716, 1 to 61.7 cm, 12 to 165 years), and its 'Conifers' equation for Abies alba, which has
// none of its own (3,135, 1 to 86.3 cm, 7.6 to 262 years): at a given diameter an older tree carries fewer needles,
// and equation 3 (d.b.h. alone) gave an old spruce twice the foliage of equation 5. Larix decidua takes equation 3 (132
// trees, 4 to 90 cm): its equation 5 sample is 20 to 28 years old. Past a sample's largest tree or oldest age the tree
// takes its end; below the smallest the power law in d runs on, and below the crown inventory's 5 cm a tree's needles
// fill its crown at the 5 cm tree's needle area density (constant scaling, `coniferNeedleArea`). Needle area per weight from the same data set's Table A.1 (projected): Picea abies 4.9 m2 a kilogram (the
// median of its 17 trees of 20 years and more), Larix decidua 11.65 (the median of its 46 trees of 20 years and more),
// Pinus cembra 4.6 (M.-H. Li, N. Krauchi and others, the mean of its four), Pinus sylvestris 4.21 for mountain pine
// (the median of its 28 trees of 20 years and more), Abies alba 5.85 (Withington et al. 2006); projected to all sides as
// above, Berner and Law's 1.18 for pines and 1.19 for the others, doubled.
// A krummholz shrub (mountain pine) is many limbs on one short stem, so its stem's diameter says little of its needles:
// it holds the needle area density of a mature Swiss stone pine's crown cone (ours: the nearest upright pine of the tree
// line), over the half ellipsoid its crown fills, its width across and its height up.
import {
  CONIFER_SPECIES,
  coniferCrownWidth,
  coniferForm,
  coniferHeight,
  type ConiferForm,
  type ConiferSpecies,
} from './conifer-species.js';

const LB = 0.45359237,
  IN = 0.0254,
  FT = 0.3048;

/**
 * Forrester et al. 2017 equation 5 (3 without age): ln b0, b (ln d), CF, the sample's least and largest d.b.h. in cm,
 * and c (ln age) with the sample's youngest and oldest ages.
 */
interface Forrester {
  readonly forrester: readonly [number, number, number, number, number, number?, number?, number?];
  readonly surface: number;
}

const SPRUCE = [-1.3741, 2.0258, 1.03874922140454, 1, 76.4, -0.4916, 17, 131] as const,
  PINE = [-3.063, 1.849, 1.0310593500733, 1, 61.7, -0.2065, 12, 165] as const;

const ALPS: Readonly<Record<string, Forrester>> = {
  'norway-spruce': { forrester: SPRUCE, surface: 4.9 * 1.19 * 2 },
  'norway-spruce-high': { forrester: SPRUCE, surface: 4.9 * 1.19 * 2 },
  'european-larch': { forrester: [-3.8849, 1.7502, 0.956852217638524, 4, 90], surface: 11.65 * 1.19 * 2 },
  'swiss-stone-pine': { forrester: PINE, surface: 4.6 * 1.18 * 2 },
  'mountain-pine': { forrester: PINE, surface: 4.21 * 1.18 * 2 },
  'silver-fir': { forrester: [-2.1641, 2.1126, 1.02657376369801, 1, 86.3, -0.504, 7.6, 262], surface: 5.85 * 1.19 * 2 },
};

interface Foliage {
  /** Brown Table 1: live crown weight (lb) from d.b.h. (in), and its sample's d.b.h. range top. */
  readonly crown: (d: number) => number;
  readonly top: number;
  /** Brown Table 16: foliage share P1 of the live crown at d.b.h. (in). */
  readonly share: (d: number) => number;
  /** Brown Table 3: live crown weight (lb) of a tree under 2 inches from its height (ft), and its range top. */
  readonly small: (h: number) => number;
  readonly smallTop: number;
  /** Brown Table 15: the foliage share of a crown of 1 inch d.b.h. and less. */
  readonly smallShare: number;
  /** Total needle surface per dry weight, m2 per kg. */
  readonly surface: number;
}

const FOLIAGE: Readonly<Record<string, Foliage>> = {
  'western-white-pine': {
    crown: (d) => Math.exp(0.7276 + 1.5497 * Math.log(d)),
    top: 43,
    share: (d) => 0.55 * Math.exp(-0.0345 * d),
    small: (h) => 0.3292 * h,
    smallTop: 11.5,
    smallShare: 0.52,
    // Marshall and Monserud: 41.4 cm2 projected a gram x 1.18 x 2.
    surface: (41.4 * 1.18 * 2) / 10,
  },
  'western-larch': {
    crown: (d) => Math.exp(0.4373 + 1.6786 * Math.log(d)),
    top: 35,
    share: (d) => 0.347 * Math.exp(-0.0434 * d),
    small: (h) => 0.1128 * h + 0.00813 * h * h,
    smallTop: 18,
    smallShare: 0.4,
    // Berner and Law: 309 cm2 hemi-surface a gram of carbon, 46.13% carbon, both sides.
    surface: (309 * 0.4613 * 2) / 10,
  },
  'western-red-cedar': {
    crown: (d) => Math.exp(0.8815 + 1.6389 * Math.log(d)),
    top: 37,
    share: (d) => 0.617 * Math.exp(-0.0233 * d),
    small: (h) => 0.04833 * h * h,
    smallTop: 10.1,
    smallShare: 0.62,
    // Berner and Law: 95 cm2 a gram of carbon, 51.03% carbon (3 samples).
    surface: (95 * 0.5103 * 2) / 10,
  },
  'douglas-fir': {
    // Brown gives two: the logarithmic below 17 inches, the quadratic from 17 (they meet within 1 lb there).
    crown: (d) => (d < 17 ? Math.exp(1.1368 + 1.5819 * Math.log(d)) : 1.0237 * d * d - 20.74),
    top: 34,
    share: (d) => (d > 36 ? 0.227 : 0.484 * Math.exp(-0.021 * d)),
    small: (h) => Math.exp(-4.212 + 2.7168 * Math.log(h)),
    smallTop: 11.4,
    smallShare: 0.52,
    // Marshall and Monserud: 34.3 cm2 projected a gram x 1.19 x 2.
    surface: (34.3 * 1.19 * 2) / 10,
  },
  'grand-fir': {
    crown: (d) => Math.exp(1.3094 + 1.6076 * Math.log(d)),
    top: 40,
    share: (d) => (d > 36 ? 0.286 : 1 / (1.592 + 0.0529 * d)),
    small: (h) => 0.4284 * h,
    smallTop: 14,
    smallShare: 0.62,
    // Berner and Law: 91 cm2 a gram of carbon, 48.87% carbon.
    surface: (91 * 0.4887 * 2) / 10,
  },
};

/** Dry needle weight of a live dominant tree of this size, kilograms (Brown 1978; Forrester et al. 2017 for the Alps). */
export function coniferFoliageWeight(
  form: Pick<ConiferForm, 'species' | 'dbh' | 'height'> & { readonly age?: number },
): number {
  const alps = ALPS[form.species];
  if (alps) {
    const [b0, b, cf, lo, hi, c = 0, young = 1, old = 1] = alps.forrester,
      d = Math.min(hi, form.dbh * 100),
      aged = c * Math.log(Math.min(old, Math.max(young, form.age ?? (young + old) / 2)));
    // Below the sample's smallest tree the power law runs on (a seedling's needles fall with its stem).
    return d >= lo
      ? cf * Math.exp(b0 + b * Math.log(d) + aged)
      : cf * Math.exp(b0 + b * Math.log(lo) + aged) * (d / lo) ** b;
  }
  const f = FOLIAGE[form.species],
    d = form.dbh / IN;
  if (!(d >= 1)) return f.small(Math.min(f.smallTop, Math.max(0, form.height / FT))) * f.smallShare * LB;
  const at = Math.min(f.top, d);
  return f.crown(at) * f.share(at) * LB;
}

/** Total (all-sided) needle surface area per kilogram of dry needles, m2. */
export function coniferNeedleSurface(species: ConiferSpecies): number {
  return (ALPS[species] ?? FOLIAGE[species]).surface;
}

/**
 * A live dominant tree's total needle surface area, square metres: its foliage weight times its needles' area, times
 * the share of its summer foliage it carries (`form.foliage`, a deciduous larch's season).
 */
export function coniferNeedleArea(
  form: Pick<ConiferForm, 'species' | 'dbh' | 'height' | 'foliage'> & {
    readonly crownWidth?: number;
    readonly crownLength?: number;
    readonly elevation?: number;
    readonly age?: number;
  },
): number {
  if (CONIFER_SPECIES[form.species]?.krummholz && form.crownWidth !== undefined)
    return krummholzDensity() * ((Math.PI * form.crownWidth * form.crownWidth * form.height) / 6) * (form.foliage ?? 1);
  // Below the crown inventory's 5 cm the crown is the 5 cm tree's scaled by height (`coniferCrownWidth`); its needles
  // scale with it, filling its cone at the 5 cm tree's needle area density (KB-PROCEDURAL-ALPSCROWN1).
  if (ALPS[form.species] && form.dbh < SMALLEST && form.crownWidth !== undefined && form.crownLength !== undefined)
    return smallDensity(form.species, form.elevation) * cone(form.crownWidth, form.crownLength) * (form.foliage ?? 1);
  return coniferFoliageWeight(form) * coniferNeedleSurface(form.species) * (form.foliage ?? 1);
}

/**
 * The smallest tree of the Alps' crown width inventory (Buchacher and Ledermann 2020: d.b.h. 5 cm and over). Below it
 * neither crown width nor, for the larch (Forrester et al. 2017: 4 cm and over), needle weight is measured, and the
 * two extrapolations met badly: the crown scaled with height while the needles followed the power law in d.b.h., so a
 * 2 to 4 cm sapling's cone held up to 1.5 times the 5 cm tree's needle density (a larch sapling 8.9 m2 a m3, a Swiss
 * stone pine's 10.1, against 4.5 and 7.4 at 5 cm). A tree below the smallest measured one is that tree under constant
 * morphological scaling, the first assumption of allometric scaling (H. Pretzsch and J. Dieler, "Evidence of variant
 * intra- and interspecific scaling of tree crown structure and relevance for allometric theory", Oecologia 169(3),
 * 2012, 637-649, https://doi.org/10.1007/s00442-011-2240-5; G. B. West, J. H. Brown and B. J. Enquist, Science 276,
 * 1997, 122-126): crown and foliage scale together, so the needle area a cubic metre of crown is the 5 cm tree's.
 */
const SMALLEST = 0.05;
const cone = (width: number, length: number) => (Math.PI / 3) * (width / 2) ** 2 * length;
const small = new Map<string, number>();
function smallDensity(species: ConiferSpecies, elevation?: number): number {
  const id = `${species} ${elevation ?? ''}`;
  let d = small.get(id);
  if (d === undefined) {
    // The 5 cm tree: its form at the height the Wykoff curve gives 5 cm, its d.b.h. exactly 5 cm.
    const at = coniferForm(species, {
        height: coniferHeight(species, SMALLEST),
        ...(elevation === undefined ? {} : { elevation }),
      }),
      tree = { ...at, dbh: SMALLEST };
    d =
      (coniferFoliageWeight(tree) * coniferNeedleSurface(species)) /
      cone(coniferCrownWidth(species, SMALLEST, at.height, at.crownLength, 34.4, elevation), at.crownLength);
    small.set(id, d);
  }
  return d;
}

let pineDensity = 0;
// Needle area a cubic metre of a mature Swiss stone pine's crown cone.
function krummholzDensity(): number {
  if (!pineDensity) {
    const pine = coniferForm('swiss-stone-pine', { age: 'mature' }),
      r = pine.crownWidth / 2;
    pineDensity = coniferNeedleArea(pine) / ((Math.PI / 3) * r * r * pine.crownLength);
  }
  return pineDensity;
}
