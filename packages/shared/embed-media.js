// Embedding media (packages/blender/FORMAT.md, "Embedding media"): the soft, granular or porous materials a part may
// pass into, each with the deepest any part may sit in it, in metres. A part passes into a medium only where it declares
// so, and only to the declared depth; every other crossing of posed surfaces is refused (posed-overlap.js).
//
// Each bound is the deepest real configuration of that medium a library part shows, sourced as follows:
// - ground: a set pole or post. The Rural Utilities Service rule of thumb embeds a pole 10 % of its length plus 0.61 m,
//   and California PUC General Order 95, Rule 49.1-C, tabulates setting depths up to 8 ft (2.44 m) in soil for an
//   80 ft pole. A mast footing in a library part stays within 2.5 m.
// - ballast: the ballast bed under a sleeper is at least 150 mm and up to 0.5 m on high-speed lines (Selig and Waters,
//   Track Geotechnology and Substructure Management, Thomas Telford, 1994; AREMA Manual, chapter 1), and the sleeper
//   itself is bedded in the crib to its top, about 0.2 m more (Esveld, Modern Railway Track, 2nd ed., 2001): 0.7 m.
// - gravel: a surfacing layer of the same aggregate as ballast, at most the ballast bound under a sleeper: 0.5 m.
// - sand, mud: bounded like a shallow footing in soft soil, 0.5 m (the depth Bekker's pressure-sinkage law, p = (k_c/b
//   + k_phi) z^n, reaches only for a buried object, not a vehicle: M. G. Bekker, Introduction to Terrain-Vehicle
//   Systems, University of Michigan Press, 1969).
// - snow: the seasonal snowpack at alpine stations rarely exceeds 2 m below 2,000 m (WSL Institute for Snow and
//   Avalanche Research SLF, snow climatology, https://www.slf.ch/en/snow/snow-and-climate-change).
// - water: the deepest ship draught, about 25 m (ultra-large crude carriers), rounded up: 30 m.
// - foliage: a stem or pole through a crown, at most half a large crown's width: 5 m.
// - upholstery: a padded seat compresses to about 40 % of a 100 mm cushion under load (ISO 2439:2008, flexible
//   cellular polymeric materials, indentation hardness at 40 % indentation): 0.04 m, for a frame edge pressing into
//   a cushion or a cover over its stuffing.
// - cloth: a textile layer on another (lace over moquette, a rug on a carpet) compresses within its pile, a few
//   millimetres for moquette and carpet pile: 0.005 m.
// The depth is measured on the part's edges inside the medium (posed-overlap.js): in a layered medium (ground to water)
// as how far below its free surface a point lies, up against gravity; in a soft one (foliage, upholstery, cloth) as the
// distance to the nearest surface, its side from the nearest face's normal (Baerentzen and Aanaes, "Signed distance
// computation using the angle weighted pseudonormal", IEEE TVCG 11(3), 2005, https://doi.org/10.1109/TVCG.2005.49).
// For a layer the deepest point of a face inside it lies on the face's boundary, so edges suffice; a face reaching
// deeper only in its middle, with no edge there, is under-measured (docs/limits.md).

/** The embedding media and the deepest any part may sit in each, in metres. */
export const EMBED_MEDIA = Object.freeze({
  ground: 2.5,
  ballast: 0.7,
  gravel: 0.5,
  sand: 0.5,
  mud: 0.5,
  snow: 2,
  water: 30,
  foliage: 5,
  upholstery: 0.04,
  cloth: 0.005,
});

// Words in a glTF material name that say what medium it draws (a default where the node has no `margo:medium`).
const WORDS = [
  ['upholstery', /^(moquette|moq|plush|velvet|velour|upholstery|cushion|cushions|padding|stuffing|foam)$/],
  ['cloth', /^(lace|linen|cloth|fabric|felt|carpet|rug|textile|antimacassar)$/],
  ['ballast', /^ballast$/],
  ['gravel', /^(gravel|shingle)$/],
  ['sand', /^sand$/],
  ['mud', /^mud$/],
  ['snow', /^snow$/],
  ['water', /^water$/],
  ['foliage', /^(foliage|leaf|leaves|hedge|needles|grass)$/],
  ['ground', /^(soil|earth|dirt|ground|turf)$/],
];

/** The medium a glTF material name draws, from its words (`Moquette_red` is upholstery), or undefined. */
export function mediumOfMaterialName(name) {
  if (typeof name !== 'string') return undefined;
  const words = name.toLowerCase().split(/[^a-z]+/);
  return WORDS.find(([, pattern]) => words.some((word) => pattern.test(word)))?.[0];
}

/**
 * What node `index` of a resolved glTF document declares about embedding: `{ medium, into, depth }` (each optional).
 * `medium` is its `margo:medium`, else the one medium every material of its mesh names; `into` the media it may pass
 * into (`margo:embedsIn`) and `depth` its own bound (`margo:embedDepth`), never past the medium's.
 */
export function embedOf(doc, index) {
  const node = doc?.nodes?.[index];
  const own = node?.extras?.margo?.embed ?? {};
  let medium = own.medium;
  if (medium === undefined) {
    const found = new Set(
      (doc.meshes?.[node?.mesh]?.primitives ?? []).map((p) => mediumOfMaterialName(doc.materials?.[p.material]?.name)),
    );
    if (found.size === 1) medium = [...found][0];
  }
  return { medium, into: own.into, depth: own.depth };
}
