// Forestry data and allometry of the northern Rockies conifers (`@margoengine/procedural/conifer-species`): the five
// timber trees of the 1910 Big Burn country, western white pine, western larch, western red cedar, Douglas-fir and grand
// fir. Plain numbers and small functions only, so the biome view can read crown heights without loading the meshes.
//
// Sources (papers and reports only; no code read):
// - Height from diameter: the logistic height-diameter equation of Wykoff, Crookston and Stage 1982, "User's guide to
//   the Stand Prognosis Model", USDA Forest Service INT-GTR-133, with the Inland Empire coefficients of Table 4.1.1 of
//   "Inland Empire (IE) Variant Overview, Forest Vegetation Simulator" (Keyser, USDA Forest Service FMSC, revised 2024):
//   HT = 4.5 + exp(B1 + B2 / (DBH + 1)), HT in feet, DBH in inches. The same overview's bark ratios (DIB / DOB, Table
//   4.1.2, after Wykoff et al. 1982) give each bark's thickness.
// - Crown width: Crookston's 2003 equation (IE overview, equation {4.4.3} and Table 4.4.1, codes 11903, 07303, 20203,
//   01703 and 24203): CW = a1 exp(a2 + a3 ln CL + a4 ln DBH + a5 ln HT + a6 ln BA), CW, CL (crown length) and HT in feet,
//   DBH in inches, BA the stand basal area in square feet per acre.
// - Growth form, shade tolerance, crown and bark: Burns and Honkala (technical coordinators) 1990, "Silvics of North
//   America, Volume 1, Conifers", USDA Agriculture Handbook 654 (the chapters on Pinus monticola, Larix occidentalis,
//   Thuja plicata, Pseudotsuga menziesii and Abies grandis), and Minore 1979, "Comparative autecological characteristics
//   of northwestern tree species: a literature review", USDA Forest Service PNW-GTR-87 (shade tolerance ranking: cedar
//   and grand fir tolerant, white pine and Douglas-fir intermediate, larch very intolerant). Live crown ratios fall with
//   age and rise with tolerance; the young and old values below are ours, inside the ranges those texts give.
// - Annual height growth and branch whorls: one whorl a year at the top of each year's growth unit (Hallé, Oldeman and
//   Tomlinson 1978, Tropical Trees and Forests: An Architectural Analysis; the Silvics chapters for each species'
//   whorled or irregular branching). Height with age follows the Chapman-Richards form (Richards 1959, "A flexible
//   growth function for empirical use", Journal of Experimental Botany 10(2)), its asymptote under the Wykoff
//   asymptote; rates are ours, set so dominant heights at 50 and 100 years sit inside the site index ranges of Silvics.
// - Shoot size (KB-PROCEDURAL-SHOOTSCALE1): needle lengths of Flora of North America Editorial Committee, Flora of North
//   America north of Mexico vol. 2 (1993): Pinus monticola 4 to 10 cm (as given by SEINet's FNA treatment,
//   https://swbiodiversity.org/seinet/taxa/index.php?taxon=Pinus%20monticola, and OregonFlora,
//   https://oregonflora.org/taxa/index.php?taxon=7306), Larix occidentalis 2 to 5 cm, Pseudotsuga menziesii 15 to 30 mm
//   (also C. J. Earle, The Gymnosperm Database, https://www.conifers.org/pi/Pseudotsuga_menziesii.php); Abies grandis
//   about 2 to 5 cm (Virginia Tech dendrology, https://dendro.cnre.vt.edu/dendrology/syllabus/factsheet.cfm?ID=183).
//   Thuja plicata bears scale leaves on flat sprays 15 to 50 cm long of a central shoot and 14 to 30 alternate lateral
//   shoots (Earle, The Gymnosperm Database, https://www.conifers.org/cu/Thuja_plicata.php).
// - Light through needles: measured needle reflectance and transmittance of the same genera, A. Hovi and M. Rautiainen,
//   "Leaf and needle spectra for 25 boreal tree species", Mendeley Data V1 (2022), https://doi.org/10.17632/nvgjcn5nsx.1,
//   CC BY 4.0, described in Hovi, Raitio and Rautiainen, "A spectral analysis of 25 boreal tree species", Silva Fennica
//   51(4), 7753 (2017); the genus means are in test/fixtures/needle-spectra.json, which the tests integrate again.
// - Needles clumped in shoots: the needle-to-shoot area ratio of the genus, gamma E = 0.25 / STAR, STAR the spherical
//   mean of a shoot's silhouette over its total needle area (P. Stenberg, "Correcting LAI-2000 estimates for the
//   clumping of needles in shoots of conifers", Agricultural and Forest Meteorology 79(1-2), 1996, 1-8,
//   https://doi.org/10.1016/0168-1923(95)02274-0), as compiled in ICP Forests Manual Part XVII, "Leaf Area
//   Measurements" (version 2020-2), Annex II: Douglas-fir 1.65 (J. M. Chen, A. Govind, O. Sonnentag, Y. Zhang, A. Barr
//   and B. Amiro, "Leaf area index measurements at Fluxnet-Canada forest sites", Agricultural and Forest Meteorology
//   140(1-4), 2006, 257-268, https://doi.org/10.1016/j.agrformet.2006.08.005); the true firs' mean of Abies alba 2.3,
//   A. amabilis 2.2 and A. balsamea 1.7; Pinus strobus' 1.4 and 1.9, the white pine of the same subsection; no larch
//   in the table, so the 0.16 STAR M. Therezien, S. Palmroth, R. Brady and R. Oren give for shoots without data
//   ("Estimation of light interception properties of conifer shoots by an improved photographic method and a 3D model
//   of shoot structure", Tree Physiology 27(10), 2007, 1375-1387, https://doi.org/10.1093/treephys/27.10.1375); the
//   cedar's flat scale-leaf sprays as leaves, 1.
//
// The Central Alps conifers (Norway spruce and its narrow high-elevation form, European larch, Swiss stone pine,
// mountain pine and silver fir) take the same forms, their numbers from European measurements (no code read):
// - Height from diameter and height with age: fitted here to the measured Swiss trees of M. Didion, A. Herold,
//   E. Thurig et al., "A dataset of 40'000 trees with section-wise measured stem diameter and branch volume from across
//   Switzerland", Scientific Data 11, 476 (2024), https://doi.org/10.1038/s41597-024-03336-7, data
//   https://doi.org/10.16904/envidat.486 (CC0; the felled sample trees of the Swiss yield and tariff studies, 310 to
//   2,000 m). Wykoff's form by least squares on ln(HT - 4.5) over 1 / (DBH + 1) for every tree of the species (Picea
//   abies 15,684 trees, 746 of them at 1,500 m and above for the high form; Larix decidua 1,629; Pinus cembra 224;
//   Pinus mugo 103; Abies alba 7,344). Chapman-Richards through the 75th percentile height of each 10-year age class
//   of 6 trees or more, the dominant height the Rockies curves follow (spruce, the high spruce, larch from 1,300 m and
//   fir); Pinus cembra, whose sample has three such classes, takes the least-squares curve of its 89 aged trees. The
//   binned medians are in test/fixtures/swiss-trees.json, which the tests hold the curves to.
// - Crown width: the Austrian National Forest Inventory models of R. Buchacher and T. Ledermann, "Interregional crown
//   width models for individual trees growing in pure and mixed stands in Austria", Forests 11(1), 114 (2020),
//   https://doi.org/10.3390/f11010114 (CC BY 4.0), Table 3: ln CW from ln DBH, H/D, crown ratio and elevation, so a
//   tree's crown narrows as it stands higher. Region, slope and mixture dummies are 0, but Norway spruce stands in a
//   pure spruce stand (sqrt PS_1 = 1, folded into its intercept and elevation term). Swiss stone pine takes the model's
//   'other conifers', which holds it. Fixed effects only: the median crown, no plot effect. Below the inventory's 5 cm
//   threshold a crown scales with height from the 5 cm tree's, its needles with it (conifer-foliage.ts).
// - Foliage: D. I. Forrester, I. H. H. Tachauer, P. Annighoefer et al., "Generalized biomass and leaf area allometric
//   equations for European tree species incorporating stand structure, tree age and climate", Forest Ecology and
//   Management 396 (2017), 160-175, https://doi.org/10.1016/j.foreco.2017.04.011, with its data set "Specific leaf
//   area, biomass equations and leaf area equations for European tree species", Mendeley Data V1,
//   https://doi.org/10.17632/4jytx9s44j.1 (CC BY 4.0): see conifer-foliage.ts.
// - Form: C. J. Earle, The Gymnosperm Database (https://www.conifers.org: Picea abies, Larix decidua, Pinus cembra,
//   Pinus mugo, Abies alba) for needle lengths, crowns and bark; the European Atlas of Forest Tree Species (J.
//   San-Miguel-Ayanz, D. de Rigo, G. Caudullo, T. Houston Durrant and A. Mauri, eds., Publications Office of the EU,
//   2016, CC BY) species chapters; T. Geburek, K. Robitschek and N. Milasowszky, "A tree of many faces: why are there
//   different crown types in Norway spruce (Picea abies [L.] Karst.)?", Flora 203 (2008), 126-133,
//   https://doi.org/10.1016/j.flora.2007.01.003 (the narrow, drooping-branched spruce of high elevations that sheds
//   snow); F.-K. Holtmeier, Mountain Timberlines (Springer, 2nd ed. 2009) for the tree line's open stands, crowns
//   kept to the ground and krummholz. Crown ratios, branch angles, droop, profiles, fills and bark albedos are ours,
//   inside the ranges those texts give.
// - Needles: the spruce, pine, fir and larch genus means of Hovi and Rautiainen 2022 as above; shoot clumping, ICP
//   Forests Manual Part XVII Annex II: Picea abies 1.6, 1.3 and 1.33 (untreated stands), Pinus sylvestris 1.8, 1.7,
//   1.6, 1.75 and 1.7, Abies alba 2.3; no larch, as for western larch.

/** The northern Rockies timber conifers and the Central Alps conifers. */
export type ConiferSpecies =
  | 'western-white-pine'
  | 'western-larch'
  | 'western-red-cedar'
  | 'douglas-fir'
  | 'grand-fir'
  | 'norway-spruce'
  | 'norway-spruce-high'
  | 'european-larch'
  | 'swiss-stone-pine'
  | 'mountain-pine'
  | 'silver-fir';
/** A season: a deciduous conifer (larch) greens in spring, darkens in summer, turns gold in autumn and stands bare. */
export type ConiferSeason = 'spring' | 'summer' | 'autumn' | 'winter';
/** Named ages: sapling 15, pole 40, mature 100 and old 250 years. */
export type ConiferAge = 'sapling' | 'pole' | 'mature' | 'old';

/** One species' measured and chosen numbers. Lengths in metres unless named otherwise. */
export interface ConiferSpeciesData {
  /** Latin name. */
  readonly latin: string;
  /** Wykoff height-diameter coefficients B1 and B2 (feet and inches), IE Table 4.1.1. */
  readonly wykoff: readonly [number, number];
  /** Crookston 2003 crown width coefficients a1 to a6, IE Table 4.4.1 (the Rockies species). */
  readonly crownWidth?: readonly [number, number, number, number, number, number];
  /**
   * Buchacher and Ledermann 2020 crown width coefficients (the Alps species): ln CW (m) = b0 + b1 ln DBH + b2 H/D +
   * b3 (H/D)^2 + b4 ln(H/D) + b5 CR + b6 CR^2 + b7 ln CR + b8 E + b9 E^2 + b10 E DBH + b11 E^2 DBH, DBH in cm, H/D
   * height over diameter both in cm, CR the crown ratio, E the elevation in hectometres.
   */
  readonly crownWidthAustria?: readonly number[];
  /** Elevation the species stands at by default, metres above sea level (the crown width's `elevation`). */
  readonly elevation?: number;
  /**
   * Krummholz: a shrub of one short stem whose limbs lie on the ground and turn up at their tips (mountain pine), its
   * crown `spread` times as wide as it is tall. Unset for an upright tree.
   */
  readonly krummholz?: { readonly spread: number };
  /**
   * A deciduous conifer's needle albedo by season, linear RGB (summer is `needles`), and the share of its summer
   * foliage the crown carries then. Winter is its bare twigs and spur shoots.
   */
  readonly deciduous?: {
    readonly spring: readonly [number, number, number];
    readonly autumn: readonly [number, number, number];
    readonly winter: readonly [number, number, number];
    readonly foliage: Readonly<Record<ConiferSeason, number>>;
  };
  /**
   * How irregular an old crown grows, 0 to 1: the share by which its branches' reach varies and some go missing
   * (Swiss stone pine's broken, flat-topped old crowns). Default 0.
   */
  readonly irregular?: number;
  /** Inside-bark over outside-bark diameter, IE Table 4.1.2: 1 minus it is the bark's share of the diameter. */
  readonly barkRatio: number;
  /** Chapman-Richards height growth: asymptote (m), rate (per year) and shape. */
  readonly growth: readonly [number, number, number];
  /**
   * Live crown ratio young (sapling) and old of a tree grown in a closed stand: it falls from one to the other with age
   * (time constant 45 years).
   */
  readonly crownRatio: readonly [number, number];
  /**
   * Live crown ratio young and old of a tree grown in the open, its sides in the sun all its life (`ConiferFormOptions
   * .open` 1): an open-grown tree keeps its lower branches far longer than a stand-grown one, a shade-tolerant spruce,
   * fir or stone pine to the ground (Holtmeier 2009; the photographs of open subalpine stands in
   * docs/clean-room.md). Each at least `crownRatio`'s; ours, inside those descriptions.
   */
  readonly openCrownRatio: readonly [number, number];
  /** Shade tolerance rank, 1 very intolerant to 5 very tolerant (Minore 1979). */
  readonly tolerance: number;
  /** True when branches come in annual whorls; false for spiralled, irregular branching (cedar). */
  readonly whorled: boolean;
  /** Main branches per whorl (or per year when not whorled). */
  readonly branchesPerWhorl: number;
  /**
   * Measured live branches per metre of stem in young trees, whorl and interwhorl together, and the ages in years the
   * count holds for (KB-PROCEDURAL-SAPLINGFILL1). Within those ages a growth unit stands that many a metre of its own
   * internode, at least `branchesPerWhorl`: the whorl's at its top, the rest between. Unset where no count is measured.
   */
  readonly youngBranches?: { readonly perMetre: number; readonly ages: readonly [number, number] };
  /** Branch insertion angle from the stem, degrees (90 horizontal). */
  readonly branchAngle: number;
  /** Tip droop as a share of branch length (cedar's J-shaped sweep, grand fir's drooping tips). */
  readonly droop: number;
  /** Crown profile exponent, young: radius = (1 - z)^e up the crown (1 a cone, below 1 fuller). */
  readonly profile: number;
  /** How flat or rounded the old crown's top grows: 1 stays conic, larger is more cylindrical with a blunt top. */
  readonly oldTop: number;
  /** Foliage fill of a branch spray, 0 to 1 (larch tufts sparse, grand fir dense). */
  readonly fill: number;
  /**
   * A needle's length, least and most, in metres (Flora of North America): the size in metres of the needle shoots the
   * near ring draws (KB-PROCEDURAL-SHOOTSCALE1). Absent for the cedar, whose scale leaves lie flat on its sprays.
   */
  readonly needleLength?: readonly [number, number];
  /** A flat scale-leaf spray's length, least and most, in metres (the cedar's, Earle): its fronds' length. */
  readonly sprayLength?: readonly [number, number];
  /**
   * The upright band across a branch over its flat spray's width: 0.45 for the flat sprays of Douglas-fir, grand fir and
   * cedar; 1 for larch, whose needles grow in tufts on short shoots that radiate all round the twig. Default 0.45.
   */
  readonly upright?: number;
  /** Butt flare: diameter at the ground over diameter at breast height. */
  readonly flare: number;
  /** Bark ridges round the stem (plates, furrows or fibrous strips). */
  readonly ridges: number;
  /** Bark spiral, radians of twist per metre (cedar's strips spiral). */
  readonly twist: number;
  /**
   * Needle albedo, linear RGB: the genus's measured directional-hemispherical reflectance (Hovi and Rautiainen 2022),
   * the cedar's from photographs.
   */
  readonly needles: readonly [number, number, number];
  /**
   * Sunlight through a needle: its transmittance over its reflectance, linear RGB (D65 white, CIE 1931 2 degree), as
   * `@margoengine/scatter`'s `leafTransmission` takes it. The measured mean of the species' genus (Hovi and Rautiainen
   * 2022); none for the cedar, whose scale leaves the data set does not hold.
   */
  readonly transmittance?: readonly [number, number, number];
  /**
   * Needles clumped in shoots: the needle-to-shoot area ratio gamma E, 0.25 over the shoot's spherical mean STAR (1 for
   * flat leaves). The sun's beam in a crown meets needle area at STAR, not the one quarter of a lone needle.
   */
  readonly shootClumping: number;
  /** Bark albedo, linear RGB. */
  readonly bark: readonly [number, number, number];
  /** Leader droops (cedar's nodding leader). */
  readonly noddingLeader: boolean;
}

/**
 * Every species' numbers. Needle albedos are the measured reflectance of the genus (the A side, Hovi and Rautiainen
 * 2022, the same genus means as `transmittance`, integrated to linear sRGB through `@margoengine/optics`
 * SpectralIntegrator; KB-PROCEDURAL-NEEDLECOLOUR1); the cedar's, whose scale leaves the data set does not hold, is ours
 * from field photographs. Bark albedos are ours, from field photographs under overcast light (the Silvics texts: white
 * pine's thin grey bark checked into small squares, larch's thick cinnamon plates, cedar's thin red-brown fibrous
 * strips, Douglas-fir's thick dark brown corky furrows, grand fir's smooth grey bark with resin blisters).
 */
export const CONIFER_SPECIES: Readonly<Record<ConiferSpecies, ConiferSpeciesData>> = Object.freeze({
  'western-white-pine': Object.freeze({
    latin: 'Pinus monticola',
    wykoff: [5.19988, -9.26718] as const,
    crownWidth: [1.0405, 1.2799, 0.11941, 0.42745, 0, -0.07182] as const,
    barkRatio: 0.964,
    growth: [50.5, 0.016, 1.35] as const,
    crownRatio: [0.85, 0.42] as const,
    openCrownRatio: [0.95, 0.65] as const,
    tolerance: 3,
    whorled: true,
    branchesPerWhorl: 5,
    branchAngle: 82,
    droop: 0.12,
    profile: 0.95,
    oldTop: 2.6,
    fill: 0.7,
    needleLength: [0.04, 0.1] as const,
    flare: 1.25,
    ridges: 16,
    twist: 0,
    needles: [0.0899, 0.1238, 0.0676] as const,
    // Measured pines (Pinus sylvestris, banksiana, contorta).
    transmittance: [0.4538, 0.4972, 0.2584] as const,
    // Shoot clumping: Pinus strobus, 1.4 and 1.9.
    shootClumping: 1.65,
    bark: [0.2, 0.19, 0.18] as const,
    noddingLeader: false,
  }),
  'western-larch': Object.freeze({
    latin: 'Larix occidentalis',
    wykoff: [4.97407, -6.78347] as const,
    crownWidth: [1.02478, 0.99889, 0.19422, 0.59423, -0.09078, -0.02341] as const,
    barkRatio: 0.851,
    growth: [40.5, 0.024, 1.4] as const,
    crownRatio: [0.78, 0.3] as const,
    openCrownRatio: [0.9, 0.55] as const,
    tolerance: 1,
    whorled: true,
    branchesPerWhorl: 4,
    branchAngle: 88,
    droop: 0.08,
    profile: 1,
    oldTop: 1.4,
    fill: 0.45,
    needleLength: [0.02, 0.05] as const,
    upright: 1,
    flare: 1.3,
    ridges: 11,
    twist: 0,
    needles: [0.0646, 0.0986, 0.0446] as const,
    // Measured larches (Larix sibirica, gmelinii, laricina).
    transmittance: [1.1331, 1.0301, 0.7953] as const,
    // Shoot clumping: no larch measured: 0.25 / 0.16.
    shootClumping: 1.5625,
    bark: [0.27, 0.12, 0.065] as const,
    noddingLeader: false,
  }),
  'western-red-cedar': Object.freeze({
    latin: 'Thuja plicata',
    wykoff: [4.89564, -8.39057] as const,
    crownWidth: [1.03597, 1.46111, 0.26289, 0.18779, 0, 0] as const,
    barkRatio: 0.95,
    growth: [37.5, 0.012, 1.25] as const,
    crownRatio: [0.92, 0.62] as const,
    openCrownRatio: [1, 0.9] as const,
    tolerance: 5,
    whorled: false,
    branchesPerWhorl: 2,
    branchAngle: 68,
    droop: 0.35,
    profile: 0.8,
    oldTop: 1.3,
    fill: 0.85,
    sprayLength: [0.15, 0.5] as const,
    flare: 1.9,
    ridges: 22,
    twist: 0.05,
    needles: [0.07, 0.16, 0.045] as const,
    // Shoot clumping: flat scale-leaf sprays.
    shootClumping: 1,
    bark: [0.3, 0.14, 0.08] as const,
    noddingLeader: true,
  }),
  'douglas-fir': Object.freeze({
    latin: 'Pseudotsuga menziesii var. glauca',
    wykoff: [4.81519, -7.29306] as const,
    crownWidth: [1.01685, 1.48372, 0.27378, 0.49646, -0.18669, -0.01509] as const,
    barkRatio: 0.867,
    growth: [34.5, 0.02, 1.35] as const,
    crownRatio: [0.86, 0.38] as const,
    openCrownRatio: [0.95, 0.7] as const,
    tolerance: 3,
    whorled: true,
    branchesPerWhorl: 4,
    // 8 to 21 live branches a vertical metre of main stem at 10 to 20 years (Ishii and Wilson 2001, from Maguire et al.
    // 1994, St. Clair 1994 and Kershaw and Maguire 1995): the middle of that range.
    youngBranches: { perMetre: 14.5, ages: [10, 20] as const },
    branchAngle: 75,
    droop: 0.2,
    profile: 0.85,
    oldTop: 1.9,
    fill: 0.75,
    needleLength: [0.015, 0.03] as const,
    flare: 1.35,
    ridges: 9,
    twist: 0,
    needles: [0.0685, 0.1024, 0.0378] as const,
    // Measured Douglas-fir (Pseudotsuga menziesii).
    transmittance: [0.8822, 0.866, 0.2899] as const,
    // Shoot clumping: Chen et al. 2006.
    shootClumping: 1.65,
    bark: [0.16, 0.1, 0.07] as const,
    noddingLeader: false,
  }),
  'grand-fir': Object.freeze({
    latin: 'Abies grandis',
    wykoff: [5.00233, -8.19365] as const,
    crownWidth: [1.0303, 1.14079, 0.20904, 0.38787, 0, 0] as const,
    barkRatio: 0.915,
    growth: [41.5, 0.018, 1.35] as const,
    crownRatio: [0.9, 0.55] as const,
    openCrownRatio: [1, 0.85] as const,
    tolerance: 4,
    whorled: true,
    branchesPerWhorl: 5,
    branchAngle: 86,
    droop: 0.25,
    profile: 0.85,
    oldTop: 2.1,
    fill: 0.9,
    needleLength: [0.02, 0.05] as const,
    flare: 1.3,
    ridges: 8,
    twist: 0,
    needles: [0.0589, 0.086, 0.0424] as const,
    // Measured firs (Abies balsamea, sibirica).
    transmittance: [0.5589, 0.6134, 0.2624] as const,
    // Shoot clumping: Abies alba, amabilis and balsamea.
    shootClumping: 2.0667,
    bark: [0.24, 0.23, 0.21] as const,
    noddingLeader: false,
  }),
  // The Central Alps. Wykoff and growth coefficients fitted to Didion et al. 2024 (see the header); crown widths from
  // Buchacher and Ledermann 2020 Table 3.
  'norway-spruce': Object.freeze({
    latin: 'Picea abies',
    wykoff: [5.03768, -7.77576] as const,
    // Pure spruce stand: intercept 0.052386 - 0.1657646 (sqrt PS_1), elevation 0.0112108 (sqrt PS_1 x ELEV).
    crownWidthAustria: [
      -0.1133786, 0.486831, -0.0031566, 0, 0, 0.6153011, -0.2123078, 0, 0.0112108, -0.0014439, 0.0003257, -0.0000151,
    ],
    elevation: 1300,
    // The Alps species' bark ratios are ours: thin scaly spruce, fir and pines, thick fissured larch.
    barkRatio: 0.92,
    growth: [37.0294, 0.029, 2.0256] as const,
    crownRatio: [0.9, 0.5] as const,
    openCrownRatio: [1, 0.9] as const,
    tolerance: 4,
    whorled: true,
    branchesPerWhorl: 5,
    branchAngle: 80,
    // Upper branches point up, lower ones droop (Earle).
    droop: 0.26,
    profile: 0.92,
    // The crown stays conic (Earle).
    oldTop: 1,
    // Dense brush of shoots: at 0.85 the outlines of a mature spruce left its crown open past Beer's gap.
    fill: 1,
    needleLength: [0.01, 0.025] as const,
    // Needles stand all round the shoot (Earle), a brush, not two ranks.
    upright: 1,
    flare: 1.35,
    ridges: 12,
    twist: 0,
    needles: [0.0825, 0.1158, 0.0699] as const,
    // Measured spruces (Picea abies, glauca, mariana).
    transmittance: [0.8099, 0.7405, 0.5365] as const,
    // Shoot clumping: Picea abies 1.6, 1.3 and 1.33.
    shootClumping: 1.41,
    // Orange-brown flaking bark turning grey-brown and scaly (Earle).
    bark: [0.2, 0.13, 0.09] as const,
    noddingLeader: false,
  }),
  'norway-spruce-high': Object.freeze({
    latin: 'Picea abies (subalpine narrow-crowned form)',
    // The 746 trees at 1,500 to 1,880 m.
    wykoff: [4.65044, -7.72054] as const,
    crownWidthAustria: [
      -0.1133786, 0.486831, -0.0031566, 0, 0, 0.6153011, -0.2123078, 0, 0.0112108, -0.0014439, 0.0003257, -0.0000151,
    ],
    elevation: 1850,
    barkRatio: 0.92,
    growth: [19.0354, 0.0312, 2.2331] as const,
    // Open stands near the tree line keep live branches nearly to the ground (Holtmeier 2009).
    crownRatio: [0.96, 0.75] as const,
    openCrownRatio: [1, 0.95] as const,
    tolerance: 4,
    whorled: true,
    branchesPerWhorl: 5,
    // Narrow, its branches hanging close along the stem to shed snow (Geburek et al. 2008).
    branchAngle: 84,
    droop: 0.42,
    profile: 1.15,
    oldTop: 1.15,
    fill: 1,
    needleLength: [0.01, 0.022] as const,
    upright: 1,
    flare: 1.4,
    ridges: 12,
    twist: 0,
    needles: [0.0825, 0.1158, 0.0699] as const,
    transmittance: [0.8099, 0.7405, 0.5365] as const,
    shootClumping: 1.41,
    bark: [0.19, 0.13, 0.095] as const,
    noddingLeader: false,
  }),
  'european-larch': Object.freeze({
    latin: 'Larix decidua',
    wykoff: [5.01907, -7.76361] as const,
    crownWidthAustria: [-0.4307885, 0.6384635, 0, -0.0000207, 0, 0, 0, 0.0987259, 0.046124, -0.0023145, 0, 0],
    elevation: 1800,
    // Thick fissured bark (Earle).
    barkRatio: 0.86,
    // From 1,300 m (1,078 trees).
    growth: [31.7552, 0.0389, 3.9895] as const,
    crownRatio: [0.8, 0.4] as const,
    openCrownRatio: [0.95, 0.7] as const,
    tolerance: 1,
    whorled: true,
    branchesPerWhorl: 4,
    // Thick downswept branches, ascending near their ends (Earle).
    branchAngle: 84,
    droop: 0.16,
    profile: 1,
    oldTop: 1.5,
    fill: 0.45,
    // 1.5 to 4 cm, in bunches of 20 to 40 on short shoots (European Atlas; Earle 2.5 to 3.5 cm).
    needleLength: [0.015, 0.04] as const,
    upright: 1,
    flare: 1.3,
    ridges: 10,
    twist: 0,
    needles: [0.0646, 0.0986, 0.0446] as const,
    transmittance: [1.1331, 1.0301, 0.7953] as const,
    shootClumping: 1.5625,
    // Fissured, reddish brown to grey (European Atlas, Earle).
    bark: [0.24, 0.13, 0.085] as const,
    // Light green in spring, darkening through summer, yellow before falling (Earle; European Atlas). The spring, autumn
    // and twig colours and the foliage shares are ours: no measured spectrum of spring or senescent larch needles found.
    deciduous: {
      spring: [0.09, 0.17, 0.045] as const,
      autumn: [0.42, 0.25, 0.03] as const,
      winter: [0.15, 0.115, 0.09] as const,
      foliage: { spring: 0.8, summer: 1, autumn: 0.9, winter: 0.25 },
    },
    noddingLeader: false,
  }),
  'swiss-stone-pine': Object.freeze({
    latin: 'Pinus cembra',
    wykoff: [4.64136, -8.84239] as const,
    // 'Other conifers' of Buchacher and Ledermann, which holds Pinus cembra.
    crownWidthAustria: [-0.8317729, 0.8211466, 0, 0, 0, 0, 0, 0.1951676, -0.0275227, 0, 0, 0],
    elevation: 1950,
    barkRatio: 0.93,
    growth: [20.0713, 0.0286, 2.83] as const,
    // Densely conical young, cylindrical, then very irregular (European Atlas); crowns to the ground at the tree line.
    crownRatio: [0.95, 0.68] as const,
    openCrownRatio: [1, 0.92] as const,
    tolerance: 3,
    whorled: true,
    branchesPerWhorl: 5,
    branchAngle: 72,
    droop: 0.04,
    profile: 0.75,
    oldTop: 2.8,
    fill: 0.88,
    irregular: 0.45,
    // Fives, 5 to 9 cm (Earle).
    needleLength: [0.05, 0.09] as const,
    upright: 0.8,
    flare: 1.45,
    ridges: 14,
    twist: 0,
    needles: [0.0899, 0.1238, 0.0676] as const,
    transmittance: [0.4538, 0.4972, 0.2584] as const,
    // Shoot clumping: Pinus sylvestris, 1.8, 1.7, 1.6, 1.75 and 1.7.
    shootClumping: 1.71,
    // Grey-brown, darkening, scaly and fissured (Earle).
    bark: [0.18, 0.16, 0.14] as const,
    noddingLeader: false,
  }),
  'mountain-pine': Object.freeze({
    latin: 'Pinus mugo subsp. mugo',
    // The 103 trees of Pinus mugo in Didion et al. (1,860 to 1,910 m): its stem's length against its diameter.
    wykoff: [4.61618, -6.88043] as const,
    elevation: 2000,
    barkRatio: 0.94,
    // A shrub 1 to 3 (5) m tall (Earle): ours, 1.8 m at 15 years and 2.8 m at 60.
    growth: [3.2, 0.03, 1.5] as const,
    crownRatio: [1, 0.97] as const,
    openCrownRatio: [1, 1] as const,
    tolerance: 1,
    whorled: true,
    branchesPerWhorl: 5,
    // Curved trunks and long limbs whose bases lie on the ground, up to 10 m out, tips turned up (Earle).
    branchAngle: 90,
    droop: -0.32,
    profile: 0.6,
    oldTop: 1.6,
    fill: 0.9,
    krummholz: { spread: 2.2 },
    // Pairs, 23 to 75 mm (Earle).
    needleLength: [0.023, 0.075] as const,
    upright: 0.8,
    flare: 1.2,
    ridges: 12,
    twist: 0,
    needles: [0.0899, 0.1238, 0.0676] as const,
    transmittance: [0.4538, 0.4972, 0.2584] as const,
    shootClumping: 1.71,
    // Thin, ash grey-brown to blackish grey (Earle).
    bark: [0.13, 0.12, 0.11] as const,
    noddingLeader: false,
  }),
  'silver-fir': Object.freeze({
    latin: 'Abies alba',
    wykoff: [4.94825, -7.57659] as const,
    crownWidthAustria: [1.4180761, 0.4629727, 0, 0, -0.2695577, 0, 0, 0, 0, -0.0012659, 0, 0],
    elevation: 1100,
    barkRatio: 0.93,
    growth: [33.6973, 0.0314, 2.4101] as const,
    crownRatio: [0.9, 0.5] as const,
    openCrownRatio: [1, 0.92] as const,
    tolerance: 5,
    whorled: true,
    branchesPerWhorl: 5,
    branchAngle: 87,
    droop: 0.12,
    profile: 0.85,
    // Pyramidal young, flat-topped with age (Earle).
    oldTop: 3,
    fill: 0.9,
    needleLength: [0.015, 0.03] as const,
    flare: 1.3,
    ridges: 8,
    twist: 0,
    needles: [0.0589, 0.086, 0.0424] as const,
    transmittance: [0.5589, 0.6134, 0.2624] as const,
    // Shoot clumping: Abies alba, 2.3.
    shootClumping: 2.3,
    // Smooth grey, becoming scaly (Earle): the 'white' fir.
    bark: [0.3, 0.3, 0.29] as const,
    noddingLeader: false,
  }),
});

/** The Central Alps conifers, in a fixed order. */
export const ALPS_CONIFER_IDS: readonly ConiferSpecies[] = Object.freeze([
  'norway-spruce',
  'norway-spruce-high',
  'european-larch',
  'swiss-stone-pine',
  'mountain-pine',
  'silver-fir',
] as ConiferSpecies[]);

/** The species, in a fixed order. */
export const CONIFER_SPECIES_IDS: readonly ConiferSpecies[] = Object.freeze(
  Object.keys(CONIFER_SPECIES) as ConiferSpecies[],
);
/** Years of each named age. */
export const CONIFER_AGES: Readonly<Record<ConiferAge, number>> = Object.freeze({
  sapling: 15,
  pole: 40,
  mature: 100,
  old: 250,
});

/** Options of {@link coniferForm}. */
export interface ConiferFormOptions {
  /** Age in years (1 to 600) or a named age. Default 'mature' (100 years). Ignored when `height` is given. */
  readonly age?: number | ConiferAge;
  /** Total height in metres, 1.5 up to just under the species' asymptote; overrides `age`. */
  readonly height?: number;
  /** Stand basal area for the crown width equation, square metres per hectare, 1 to 120. Default 34.4 (150 ft2/ac). */
  readonly basalArea?: number;
  /**
   * Elevation the tree stands at, metres above sea level, 0 to 3,000: an Alps species' crown narrows higher up
   * (Buchacher and Ledermann 2020). Default the species' own (`CONIFER_SPECIES[species].elevation`); the Rockies
   * species ignore it.
   */
  readonly elevation?: number;
  /** Season: what a deciduous conifer's crown carries (`deciduous`). Default 'summer'; evergreens ignore it. */
  readonly season?: ConiferSeason;
  /**
   * How open the tree grew, 0 to 1: 0 in a closed stand, its lower branches shed in the shade of its neighbours (the
   * species' `crownRatio`); 1 alone in the open, its crown kept far down the stem (`openCrownRatio`); between, its
   * crown base in between, as at a stand's edge, in the open clumps of a subalpine forest or a wooded pasture. The
   * crown width follows the longer crown (Buchacher and Ledermann's and Crookston's equations take its length).
   * Default 0.
   */
  readonly open?: number;
}

/** A tree's size and crown, from {@link coniferForm}. Lengths in metres. */
export interface ConiferForm {
  readonly species: ConiferSpecies;
  /** Age in years. */
  readonly age: number;
  /** Total height. */
  readonly height: number;
  /** Diameter outside bark at breast height (1.37 m, 4.5 ft). */
  readonly dbh: number;
  /** Live crown length over height. */
  readonly crownRatio: number;
  /** Live crown length. */
  readonly crownLength: number;
  /** Height of the crown base (the lowest live branch). */
  readonly crownBase: number;
  /** Crown width (the widest diameter of the crown). */
  readonly crownWidth: number;
  /** This year's height growth: the spacing of the newest whorls at the top. */
  readonly whorlSpacing: number;
  /** Bark thickness at breast height (one side). */
  readonly barkThickness: number;
  /** Elevation the crown width was taken at, metres (the species' default when not given). */
  readonly elevation?: number;
  /** The season, on a deciduous species. */
  readonly season?: ConiferSeason;
  /** Share of its summer needles the crown carries: 1, less on a deciduous species out of summer. */
  readonly foliage?: number;
}

/** A conifer's needles in a season: albedo (linear RGB), light through them, and the share of summer's it carries. */
export interface ConiferSeasonLeaf {
  readonly albedo: readonly [number, number, number];
  /** As `ConiferSpeciesData.transmittance`; undefined for bare twigs or a species with none measured. */
  readonly transmittance?: readonly [number, number, number];
  readonly foliage: number;
}

/**
 * A conifer's needles in a season: an evergreen's are its own all year; a larch greens light in spring, darkens in
 * summer, turns gold in autumn and stands as bare twigs and spur shoots in winter.
 * @example coniferSeasonLeaf('european-larch', 'autumn').albedo; // [0.42, 0.25, 0.03]
 */
export function coniferSeasonLeaf(species: ConiferSpecies, season: ConiferSeason = 'summer'): ConiferSeasonLeaf {
  const s = speciesData(species),
    d = s.deciduous;
  if (season !== 'spring' && season !== 'summer' && season !== 'autumn' && season !== 'winter')
    throw new RangeError("season must be 'spring', 'summer', 'autumn' or 'winter'.");
  if (!d || season === 'summer')
    return { albedo: s.needles, ...(s.transmittance ? { transmittance: s.transmittance } : {}), foliage: 1 };
  return {
    albedo: d[season],
    ...(season !== 'winter' && s.transmittance ? { transmittance: s.transmittance } : {}),
    foliage: d.foliage[season],
  };
}

const FT = 0.3048,
  IN = 0.0254,
  BH = 4.5 * FT;

const speciesData = (species: ConiferSpecies): ConiferSpeciesData => {
  const s = Object.hasOwn(CONIFER_SPECIES, species) ? CONIFER_SPECIES[species] : undefined;
  if (!s)
    throw new RangeError(
      `Unknown conifer species '${String(species)}'; pass one of ${CONIFER_SPECIES_IDS.join(', ')}.`,
    );
  return s;
};

/** Height in metres at `age` years (Chapman-Richards). */
export function coniferHeightAt(species: ConiferSpecies, age: number): number {
  const [a, k, p] = speciesData(species).growth;
  return BH + (a - BH) * (1 - Math.exp(-k * age)) ** p;
}

/**
 * Main branches a growth unit of `internode` metres stands in a tree `age` years old (KB-PROCEDURAL-SAPLINGFILL1): the
 * species' measured young count a metre (`youngBranches`) times the internode within its ages, at least the whorl's
 * `branchesPerWhorl`; else `branchesPerWhorl`.
 */
export function coniferBranchesPerUnit(species: ConiferSpecies, age: number, internode: number): number {
  const s = speciesData(species),
    young = s.youngBranches;
  if (!young || age < young.ages[0] || age > young.ages[1] || !(internode > 0)) return s.branchesPerWhorl;
  return Math.max(s.branchesPerWhorl, Math.round(young.perMetre * internode));
}

/** Height growth in metres per year at `age` years: the whorl spacing of that year's growth unit. */
export function coniferHeightGrowth(species: ConiferSpecies, age: number): number {
  const [a, k, p] = speciesData(species).growth,
    e = Math.exp(-k * age);
  return (a - BH) * p * (1 - e) ** (p - 1) * k * e;
}

/** Age in years at which the species reaches `height` metres (the inverse of {@link coniferHeightAt}). */
export function coniferAgeAt(species: ConiferSpecies, height: number): number {
  const [a, k, p] = speciesData(species).growth;
  if (!(height > BH && height < a))
    throw new RangeError(`Height must be above 1.37 m and below ${a} m for ${species}.`);
  return -Math.log(1 - ((height - BH) / (a - BH)) ** (1 / p)) / k;
}

/** Diameter at breast height in metres for a total height in metres (Wykoff 1982, inverted). */
export function coniferDiameter(species: ConiferSpecies, height: number): number {
  const [b1, b2] = speciesData(species).wykoff,
    ft = height / FT;
  if (ft <= 4.5 + 1e-6) return 0;
  const d = b2 / (Math.log(ft - 4.5) - b1) - 1;
  if (!(d > -1))
    throw new RangeError(`Height ${height} m is past the ${species} height-diameter asymptote; pass a lower height.`);
  // Below an inch the equation runs below breast height's own stem: a sapling a little over 1.37 m keeps a thin stem.
  return Math.max(0.005, d * IN);
}

/** Total height in metres for a breast-height diameter in metres (Wykoff 1982). */
export function coniferHeight(species: ConiferSpecies, dbh: number): number {
  const [b1, b2] = speciesData(species).wykoff;
  return (4.5 + Math.exp(b1 + b2 / (dbh / IN + 1))) * FT;
}

/**
 * Crown width in metres: `dbh`, `height` and `crownLength` in metres, `basalArea` in square metres per hectare,
 * `elevation` in metres above sea level. The Rockies species take Crookston 2003 (below 1 inch the width at 1 inch
 * scales with the diameter, as the IE variant does); the Alps species Buchacher and Ledermann 2020 at `elevation`
 * (default the species'), below 5 cm the 5 cm tree's width scaled by height; krummholz `spread` times its height.
 */
export function coniferCrownWidth(
  species: ConiferSpecies,
  dbh: number,
  height: number,
  crownLength: number,
  basalArea = 34.4,
  elevation?: number,
): number {
  const s = speciesData(species);
  if (s.krummholz) return s.krummholz.spread * height;
  if (s.crownWidthAustria) {
    const b = s.crownWidthAustria,
      e = (elevation ?? s.elevation ?? 1000) / 100,
      cr = Math.min(1, Math.max(0.05, crownLength / height)),
      at = (dcm: number, h: number) => {
        const hd = (h * 100) / dcm;
        return Math.exp(
          b[0] +
            b[1] * Math.log(dcm) +
            b[2] * hd +
            b[3] * hd * hd +
            b[4] * Math.log(hd) +
            b[5] * cr +
            b[6] * cr * cr +
            b[7] * Math.log(cr) +
            b[8] * e +
            b[9] * e * e +
            b[10] * e * dcm +
            b[11] * e * e * dcm,
        );
      };
    if (dbh >= 0.05) return at(dbh * 100, height);
    const h5 = coniferHeight(species, 0.05);
    return (at(5, h5) * Math.max(1.37, height)) / h5;
  }
  const [a1, a2, a3, a4, a5, a6] = s.crownWidth!,
    d = dbh / IN,
    ba = Math.max(1, basalArea / 0.229568),
    at = (di: number) =>
      a1 *
      Math.exp(
        a2 +
          a3 * Math.log(Math.max(1, crownLength / FT)) +
          a4 * Math.log(di) +
          a5 * Math.log(height / FT) +
          a6 * Math.log(ba),
      ) *
      FT;
  return d >= 1 ? at(d) : at(1) * Math.max(d, 0.2);
}

/**
 * Live crown ratio at `age` years, grown `open` (0 in a closed stand, the default, to 1 alone in the open; see
 * {@link ConiferFormOptions.open}).
 */
export function coniferCrownRatio(species: ConiferSpecies, age: number, open = 0): number {
  const s = speciesData(species),
    at = ([young, old]: readonly [number, number]) => old + (young - old) * Math.exp(-Math.max(0, age - 10) / 45),
    stand = at(s.crownRatio);
  return stand + (at(s.openCrownRatio) - stand) * Math.min(1, Math.max(0, open));
}

/**
 * A tree's size and crown at an age or a height: height from the growth curve, diameter from the Wykoff equation,
 * crown ratio by age, crown width from Crookston's equation (Rockies) or Buchacher and Ledermann's at its elevation
 * (Alps) and the top whorl spacing from the growth curve; on a deciduous species the season's share of its foliage.
 * @throws RangeError for an unknown species, age or height out of range.
 */
export function coniferForm(species: ConiferSpecies, options: ConiferFormOptions = {}): ConiferForm {
  const s = speciesData(species);
  const ba = options.basalArea ?? 34.4;
  if (!(typeof ba === 'number' && ba >= 1 && ba <= 120)) throw new RangeError('basalArea must be 1 to 120 m2/ha.');
  let age: number, height: number;
  if (options.height !== undefined) {
    height = options.height;
    if (!(typeof height === 'number' && height >= 1.5 && height <= s.growth[0] - 0.05))
      throw new RangeError(`height must be 1.5 to ${s.growth[0] - 0.05} m for ${species}.`);
    age = coniferAgeAt(species, height);
  } else {
    const named = options.age ?? 'mature';
    age = typeof named === 'string' ? CONIFER_AGES[named] : named;
    if (!(typeof age === 'number' && age >= 1 && age <= 600))
      throw new RangeError("age must be 1 to 600 years or 'sapling', 'pole', 'mature' or 'old'.");
    height = Math.max(1.5, coniferHeightAt(species, age));
  }
  const elevation = options.elevation ?? s.elevation,
    season = options.season ?? 'summer';
  if (elevation !== undefined && !(typeof elevation === 'number' && elevation >= 0 && elevation <= 3000))
    throw new RangeError('elevation must be 0 to 3,000 m.');
  const open = options.open ?? 0;
  if (!(typeof open === 'number' && open >= 0 && open <= 1)) throw new RangeError('open must be 0 to 1.');
  const leaf = coniferSeasonLeaf(species, season);
  const dbh = coniferDiameter(species, height),
    crownRatio = coniferCrownRatio(species, age, open),
    crownLength = crownRatio * height;
  return Object.freeze({
    ...(s.crownWidthAustria ? { elevation } : {}),
    ...(s.deciduous ? { season, foliage: leaf.foliage } : {}),
    species,
    age,
    height,
    dbh,
    crownRatio,
    crownLength,
    crownBase: height - crownLength,
    crownWidth: coniferCrownWidth(species, dbh, height, crownLength, ba, elevation),
    whorlSpacing: coniferHeightGrowth(species, age),
    barkThickness: (dbh * (1 - s.barkRatio)) / 2,
  });
}

/** What a conifer mesh key names: a species, an age and a condition. */
export interface ConiferKey {
  readonly species: ConiferSpecies;
  readonly age: ConiferAge;
  readonly condition: 'live' | 'snag' | 'burnt';
}

/**
 * Reads a conifer mesh key, with or without its `procedural:` prefix: `<species>` (mature and live),
 * `<species>/<age>` (sapling, pole, mature or old), `<species>/snag` and `<species>/burnt` (mature, dead), and the
 * generic `conifer-snag` and `burnt-trunk` (a Douglas-fir snag and burnt tree). Undefined for any other key.
 * @example parseConiferKey('procedural:western-larch/old'); // { species: 'western-larch', age: 'old', condition: 'live' }
 */
export function parseConiferKey(key: string): ConiferKey | undefined {
  if (typeof key !== 'string') return undefined;
  const name = key.startsWith('procedural:') ? key.slice(11) : key;
  if (name === 'conifer-snag') return { species: 'douglas-fir', age: 'mature', condition: 'snag' };
  if (name === 'burnt-trunk') return { species: 'douglas-fir', age: 'mature', condition: 'burnt' };
  const [species, rest, extra] = name.split('/');
  if (extra !== undefined || !Object.hasOwn(CONIFER_SPECIES, species)) return undefined;
  if (rest === undefined) return { species: species as ConiferSpecies, age: 'mature', condition: 'live' };
  if (rest === 'snag' || rest === 'burnt')
    return { species: species as ConiferSpecies, age: 'mature', condition: rest };
  if (Object.hasOwn(CONIFER_AGES, rest))
    return { species: species as ConiferSpecies, age: rest as ConiferAge, condition: 'live' };
  return undefined;
}
