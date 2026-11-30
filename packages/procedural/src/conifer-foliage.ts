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
import type { ConiferForm, ConiferSpecies } from './conifer-species.js';

const LB = 0.45359237,
  IN = 0.0254,
  FT = 0.3048;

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

const FOLIAGE: Readonly<Record<ConiferSpecies, Foliage>> = {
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

/** Dry needle weight of a live dominant tree of this size, kilograms (Brown 1978). */
export function coniferFoliageWeight(form: Pick<ConiferForm, 'species' | 'dbh' | 'height'>): number {
  const f = FOLIAGE[form.species],
    d = form.dbh / IN;
  if (!(d >= 1)) return f.small(Math.min(f.smallTop, Math.max(0, form.height / FT))) * f.smallShare * LB;
  const at = Math.min(f.top, d);
  return f.crown(at) * f.share(at) * LB;
}

/** Total (all-sided) needle surface area per kilogram of dry needles, m2. */
export function coniferNeedleSurface(species: ConiferSpecies): number {
  return FOLIAGE[species].surface;
}

/** A live dominant tree's total needle surface area, square metres: its foliage weight times its needles' area. */
export function coniferNeedleArea(form: Pick<ConiferForm, 'species' | 'dbh' | 'height'>): number {
  return coniferFoliageWeight(form) * coniferNeedleSurface(form.species);
}
