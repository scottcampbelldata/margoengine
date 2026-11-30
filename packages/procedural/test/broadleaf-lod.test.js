// Broadleaf levels of detail (@margoengine/procedural/broadleaves): the middle and far rings keep the near tree's
// coverage and colour from every side, as the conifer rule has it (test/conifer-lod.test.js): within the near tree's own
// change when it is turned 45 degrees about its trunk. Aggregate geometry is simplified by stratified pruning on
// visibility: each foliage mass keeps cards in proportion to what it shows, one card a cell of equal visibility, its size
// solved so the mass shows as much as before (Cook, Halstead, Planck and Ryu 2007, "Stochastic simplification of
// aggregate detail"; Neubert, Pirk, Deussen and Dachsbacher 2011). It keeps at most half the near cards and a wood
// budget. Every fourth card grown at one width failed it on the open-grown oak: at 2.25 times the side the coverage was
// 9.0 percent off, at 1.9 the coverage passed and the luminance was 7.5. The far ring is a billboard cloud (Decoret,
// Durand, Sillion and Dorsey 2003; Behrendt, Colditz, Franzke, Kopf and Deussen 2005): 16 clusters of near cards, three
// crossed boards each with its own albedo bake, one size solved per tree, and the stem as its own wood
// (KB-PROCEDURAL-OAKIMPOSTER1, docs/known-bugs.md).
//
// Every ring is drawn with the occlusion term of the view (`occlude`): the boards sit at their clusters' depth and bake
// albedo only. The three-card imposter it replaced baked a view-depth shade and was drawn without the term; a copy of it
// (fixtures/three-card-imposter.js) and deliberately broken far rings are kept below as defects the measure must fail.
// Every ring's wood is drawn in its species' own bark, from BROADLEAF_SPECIES, the table biomes draws the trunks with and
// the boards bake their limbs from (Scott, 2026-11-29). Until then the wood was drawn in the view's default bark, the
// oak's, so the alder's near tree was lighter than the alder biomes draws and its far ring, baked in the alder's bark,
// read 1.5 to 2.2 percent darker in this test alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BROADLEAF_SPECIES,
  broadleafLevels,
  generateBroadleafImposter,
  generateBroadleafMesh,
} from '../dist/broadleaves.js';
import { AZIMUTHS, ELEVATIONS, pixelCover, view } from './fixtures/crown-view.js';
import { litView } from './fixtures/lit-view.js';
import { NO_STEM, threeCardImposter } from './fixtures/three-card-imposter.js';

// Coverage and mean luminance inside the reference view's row span (its outline, row by row). An image of n by n samples
// a pixel (soft boards, drawn as alpha to coverage draws them) counts each pixel's covered share and mean.
function measure(image, outline) {
  const n = image.samples ?? 1,
    at = (y, x, k) => (y * n + Math.floor(k / n)) * image.W + x * n + (k % n);
  let inside = 0,
    covered = 0,
    sum = 0;
  for (let y = 0; y < outline.H; y++) {
    let lo = -1,
      hi = -1;
    for (let x = 0; x < outline.W; x++)
      if (outline.kind[y * outline.W + x]) {
        if (lo < 0) lo = x;
        hi = x;
      }
    for (let x = lo; lo >= 0 && x <= hi; x++) {
      inside++;
      for (let k = 0; k < n * n; k++) {
        const i = at(y, x, k);
        if (image.kind[i]) {
          covered += 1 / (n * n);
          sum += image.lum[i] / (n * n);
        }
      }
    }
  }
  return { coverage: covered / inside, luminance: sum / inside };
}

const CASES = [
  ['english-oak', 1],
  ['english-oak', 2],
  ['english-oak', 3],
  ['black-alder', 1],
  ['black-alder', 2],
  ['black-alder', 3],
];

// Each board (four vertices, twelve indices) scaled about its own centre.
function boardsAt(g, s) {
  const P = Float32Array.from(g.positions);
  for (let f = 0; f < P.length; f += 12)
    for (let a = 0; a < 3; a++) {
      const m = (P[f + a] + P[f + 3 + a] + P[f + 6 + a] + P[f + 9 + a]) / 4;
      for (let i = 0; i < 4; i++) P[f + i * 3 + a] = m + (P[f + i * 3 + a] - m) * s;
    }
  return { ...g, positions: P };
}

// The atlas with the boards' texels (its lower half) scaled by `k` in linear light, stored back as 8-bit sRGB.
const lin = (b) => {
  const v = b / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const srgb = (c) => Math.round(255 * Math.min(1, c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
function boardsLit(image, k) {
  const data = Uint8Array.from(image.data);
  for (let i = image.width ** 2 * 4; i < data.length; i += 4)
    for (let a = 0; a < 3; a++) data[i + a] = srgb(lin(data[i + a]) * k);
  return { ...image, data };
}

// Per case, per view: [near, middle, far, then the defects the far ring's measure must fail], each measured inside the
// near outline. Built once a case for every test below.
const cache = new Map();
function measures(species, seed) {
  const key = `${species} ${seed}`;
  if (cache.has(key)) return cache.get(key);
  const l = broadleafLevels(species, { seed }),
    f = l.form,
    radius = (f.crownWidth / 2) * 1.1,
    extent = Math.max(f.height / 2, radius) * 1.05,
    image = l.textures.baseColor,
    // Today's three-card imposter, baked from the same near mesh over the bare leaf atlas.
    leafAtlas = {
      width: image.width,
      height: image.height,
      data: Uint8Array.from(image.data).fill(0, image.width ** 2 * 4),
    },
    mesh = { trunk: l.trunk[0], canopy: l.canopy[0], form: f, atlas: leafAtlas },
    cards = threeCardImposter(mesh),
    flat = threeCardImposter(mesh, { shade: false }),
    // Every ring is drawn with the view's occlusion term, its wood in the species' own bark.
    albedo = BROADLEAF_SPECIES[species].bark,
    // Soft board alpha (the default far ring's, and its defects') is seen 4 by 4 samples a pixel, faded edge-on as
    // Scatter draws it (`textures.edgeFade`).
    ring = (trunk, canopy, atlas = image, soft = atlas !== leafAtlas) =>
      Object.assign(
        [
          { geometry: trunk, albedo, occlude: true },
          { geometry: canopy, atlas, occlude: true, soft, edgeFade: soft, keep: l.textures.normal },
        ],
        { samples: soft ? 4 : 1 },
      ),
    rings = [
      ring(l.trunk[0], l.canopy[0], image, false),
      ring(l.trunk[1], l.canopy[1], image, false),
      ring(l.trunk[2], l.canopy[2]),
      ring(NO_STEM, cards.geometry, cards.image, false),
      ring(NO_STEM, flat.geometry, flat.image, false),
      ring(l.trunk[2], boardsAt(l.canopy[2], 0.5)),
      ring(NO_STEM, l.canopy[2]),
      ring(l.trunk[2], l.canopy[2], boardsLit(image, 0.978)),
    ],
    results = ELEVATIONS.map((el) =>
      AZIMUTHS.map((az) => {
        const views = rings.map((parts) => view(parts, az, el, extent, f.height / 2, radius, parts.samples));
        return views.map((v) => measure(v, views[0]));
      }),
    ),
    out = { l, results };
  cache.set(key, out);
  return out;
}
const MIDDLE = 1,
  FAR = 2,
  THREE_CARDS = 3,
  THREE_CARDS_ALBEDO = 4,
  HALF_BOARDS = 5,
  WITHOUT_STEM = 6,
  DARKER_BOARDS = 7;

// The rule: a ring's worst change over the 24 views against the near tree's own change when turned 45 degrees about
// its trunk, its largest over the eight turns and three elevations.
function rule(results, ring, key) {
  let own = 0,
    worst = 0;
  for (const views of results)
    views.forEach((each, k) => (own = Math.max(own, Math.abs(views[(k + 1) % 8][0][key] / each[0][key] - 1))));
  for (const views of results)
    for (const each of views) worst = Math.max(worst, Math.abs(each[ring][key] / each[0][key] - 1));
  return { worst, own, pass: worst <= own };
}
const fails = (results, ring) => !(rule(results, ring, 'coverage').pass && rule(results, ring, 'luminance').pass),
  pct = (x) => (x * 100).toFixed(2);

// The far ring's bias: its mean change over the 24 views, held within three standard errors of that mean, the bound
// taken from the spread of the far ring as built (its sample standard deviation over the views, over the square root
// of their number). The size solve centres the far ring (KB-PROCEDURAL-OAKBLOB1), so its worst view sits well inside
// the 45 degree bar and a ring evenly a few percent darker or shorter still passes that bar; the mean shows it.
function bias(results, ring, key) {
  const change = (r) => results.flat().map((each) => each[r][key] / each[0][key] - 1),
    mean = (d) => d.reduce((a, b) => a + b, 0) / d.length,
    built = change(FAR),
    m = mean(built),
    sd = Math.sqrt(built.reduce((a, b) => a + (b - m) ** 2, 0) / (built.length - 1)),
    shift = mean(change(ring));
  return {
    mean: shift,
    bound: (3 * sd) / Math.sqrt(built.length),
    pass: Math.abs(shift) <= (3 * sd) / Math.sqrt(built.length),
  };
}
// The far ring's measure: the 45 degree bar on coverage and luminance, and the bias bound on both.
const farFails = (results, ring) =>
  fails(results, ring) || !bias(results, ring, 'coverage').pass || !bias(results, ring, 'luminance').pass;

test('the middle ring keeps the near coverage and colour from every side, within a 45 degree turn of the near tree', () => {
  // Measured 2026-11-29 with each crown at its species' leaf area index (worst of 24 views, then the near tree's own
  // 45 degree change): english-oak seed 1 coverage 2.74 of 5.69 percent, luminance 4.24 of 5.69; seed 2 2.11 of 4.51
  // and 2.65 of 4.77; seed 3 3.13 of 3.41 and 4.62 of 5.33. Black alder (about 3,280 near cards, its middle wood at
  // most 1,500 triangles, 621 to 739 middle cards): seed 1 2.76 of 3.86 and 3.65 of 4.42; seed 2 2.52 of 3.90 and 3.27
  // of 5.55; seed 3 2.35 of 4.98 and 3.06 of 3.28. With the LAI's added cards the near tree's own change fell (alder
  // seed 3's luminance from 5.21 to 3.28) and the middle ring's independent draws missed it (3.67 there, 4.51 once the
  // budget was spent exactly): each cell picked one card at random, so a cell of sunlit and inner cards drew all one or
  // the other and a mass's light swung view to view. The cells now draw as a Latin hypercube over their cards in light
  // order, the kept card is the one of the drawn light whose face follows the cell's, standing at that light's seen
  // centre; the per-view luminance spread fell from 1.95 to 1.1 to 1.3 percent. With a quarter of the near cards and
  // all its first-order wood the alder failed on all three seeds (KB-PROCEDURAL-OAKIMPOSTER1). With every atlas row
  // at the leaves' albedo (KB-PROCEDURAL-OAKBLOB1 (2), coverage unchanged) the luminance reads: oak 3.29 of 6.11, 3.36
  // of 5.93, 2.65 of 4.17; alder 3.72 of 3.74, 2.80 of 5.18, 3.53 of 4.12 (seed 1 the closest).
  for (const [species, seed] of CASES) {
    const { results } = measures(species, seed);
    for (const key of ['coverage', 'luminance']) {
      const { worst, own } = rule(results, MIDDLE, key);
      assert.ok(
        worst <= own,
        `${species} seed ${seed}: middle ${key} differs by ${pct(worst)}%, a 45 degree turn by ${pct(own)}%`,
      );
    }
  }
});

test('the middle ring is the same for the same seed and stays under 4,000 triangles with its wood', () => {
  const a = broadleafLevels('english-oak', { seed: 2 }),
    b = broadleafLevels('english-oak', { seed: 2 });
  assert.deepEqual(a.canopy[1].positions, b.canopy[1].positions);
  assert.deepEqual(a.canopy[1].uvs, b.canopy[1].uvs);
  assert.ok((a.canopy[1].indices.length + a.trunk[1].indices.length) / 3 <= 4000);
  // The middle ring keeps min(800, floor((4,000 - its wood triangles) / 4) - 4, ceil(near cards / 2)) cards, two
  // triangles a card, one winding. This oak grows 5,644 near cards (its species' LAI over 0.8 m spray cards of mean area
  // 0.92 of a side squared, KB-PROCEDURAL-OAKBLOB1), so half is 2,822; its 660 triangles of middle wood leave
  // floor(3,340 / 4) - 4 = 831. The 800 cap binds: one in 7.1. With 1 m cards from the crown width it was one in 4.5.
  const near = a.canopy[0].indices.length / 6,
    wood = a.trunk[1].indices.length / 3,
    budget = Math.min(800, Math.floor((4000 - wood) / 4) - 4, Math.ceil(near / 2));
  assert.equal(budget, 800, `near ${near} cards, middle wood ${wood} triangles`);
  assert.equal(a.canopy[1].indices.length / 6, budget);
  assert.ok(near / budget > 4, `near over middle cards ${near / budget}`);
});

test('every middle ring spends exactly its card budget, never over the cap', () => {
  // The budget is shared among the foliage masses by largest remainder and every cell of the visibility split draws a
  // card. Rounding each mass's share alone kept 801 cards on english-oak seeds 1 and 3 (over the 800 cap) and 799 on
  // seed 2; a split that left a side more cells than visible cards kept 719 of black alder seed 3's 739, the rest
  // scaled up to fill in for them.
  for (const [species, seed] of CASES) {
    const l = broadleafLevels(species, { seed }),
      near = l.canopy[0].indices.length / 6,
      wood = l.trunk[1].indices.length / 3,
      budget = Math.min(800, Math.floor((4000 - wood) / 4) - 4, Math.ceil(near / 2));
    assert.equal(l.canopy[1].indices.length / 6, budget, `${species} seed ${seed}`);
  }
});

test('a tree of many limbs keeps its middle wood to 1,500 triangles, thinnest first-order ends first, still joined', () => {
  // Black alder seed 2 grew 2,918 triangles of first-order wood, which left its middle ring 266 cards.
  const l = broadleafLevels('black-alder', { seed: 2 }),
    wood = l.trunk[1].indices.length / 3,
    cards = l.canopy[1].indices.length / 6;
  assert.ok(wood <= 1500 && wood > 1000, `middle wood ${wood} triangles`);
  assert.ok(cards >= 450, `middle cards ${cards}`);
  assert.ok((l.canopy[1].indices.length + l.trunk[1].indices.length) / 3 <= 4000);
  // An oak under the budget keeps all its first-order wood.
  const oak = broadleafLevels('english-oak', { seed: 1 });
  assert.equal(oak.trunk[1].indices.length / 3, 722);
});

test('the far ring keeps the near coverage and colour from every side, within a 45 degree turn of the near tree', () => {
  // Measured 2026-11-29 with each crown at its species' leaf area index and each cluster's boards their own size, solved
  // over 32 views: english-oak seed 1 coverage 1.82 of 5.69, luminance 2.38 of 5.69; seed 2 2.11 of 4.51 and 2.87 of
  // 4.77; seed 3 2.78 of 3.41 and 2.41 of 5.33. Black alder seed 1 3.44 of 3.86 and 3.18 of 4.42; seed 2 3.19 of 3.90
  // and 3.43 of 5.55; seed 3 2.30 of 4.98 and 2.93 of 3.28. With one size for the tree alder seed 3 read 3.30 of 3.28:
  // the LAI's added cards made the near tree turn more evenly, and one size matched the views' sum, not each view (its
  // worst view at 30 degrees up, 2.7 percent over in coverage). 24 clusters instead read 1.1 percent dark on average
  // and boards on the clusters' principal normal axes 4.26 of 3.28.
  // Before, with the leaves at their measured size (KB-PROCEDURAL-OAKBLOB1), soft boards seen 4 by 4
  // samples a pixel as Scatter draws them (alpha and colour once a pixel, the colour premultiplied; worst of 24 views,
  // then the near tree's own 45 degree change, percent): english-oak seed 1 coverage 2.26 of 6.45, luminance 2.74 of
  // 7.60; seed 2 2.76 of 4.91 and 3.78 of 4.61; seed 3 2.69 of 4.69 and 3.39 of 5.29. Black alder seed 1 2.52 of 3.12
  // and 2.97 of 4.64; seed 2 2.55 of 3.59 and 3.20 of 5.76; seed 3 2.00 of 5.04 and 2.30 of 4.27. Mean coverage change
  // -0.47 to 0.11: the size solve reads each board's alpha as Scatter does, filtered at its screen rate. Point-sampled
  // at full resolution it read the alder's fine holes as covered and left its far ring 3.38 of 3.12 (seed 1) and 3.71
  // of 3.59 (seed 2). Before the measured leaf size: english-oak seed 1 coverage 2.84 of 5.28, luminance 3.77 of 4.71;
  // seed 2 2.69 of 4.48 and 3.70 of 4.81; seed 3 2.38 of 4.50 and 3.08 of 7.70. Black alder seed 1 coverage 3.62 of
  // 5.00, luminance 5.08 of 5.68; seed 2 3.59 of 3.87 and 3.33 of 5.33; seed 3 3.36 of 7.31 and 2.96 of 5.21; it read
  // mostly under the near. Colour filtered without the
  // premultiply took alder seed 1 to 6.72 of 5.68 (the empty texels' fill mixed in). Per sample, before:
  // oak 2.42, 2.36, 2.09 coverage and 2.99, 3.24, 2.31 luminance; alder 3.40, 3.26, 2.47 and 3.96, 3.18, 2.48. The binary boards before them:
  // oak 3.04, 1.91, 2.20 coverage and 3.70, 4.30, 2.69 luminance; alder 4.51, 3.30, 3.30 and 3.66, 3.74, 3.38. With every ring's wood in the oak's bark the alder's luminance read 5.80 of
  // 5.42 (a fail), 4.62 of 5.05 and 3.73 of 5.16. The three-card imposter it replaced: oak 7.1 to 8.5 coverage, alder
  // 10.5 to 16.2. With every atlas row at the leaves' albedo (KB-PROCEDURAL-OAKBLOB1 (2), coverage unchanged) the
  // luminance reads: oak 1.75 of 6.11, 2.87 of 5.93, 2.10 of 4.17; alder 2.88 of 3.74, 4.17 of 5.18, 2.40 of 4.12.
  for (const [species, seed] of CASES) {
    const { results } = measures(species, seed);
    for (const key of ['coverage', 'luminance']) {
      const { worst, own } = rule(results, FAR, key);
      assert.ok(
        worst <= own,
        `${species} seed ${seed}: far ${key} differs by ${pct(worst)}%, a 45 degree turn by ${pct(own)}%`,
      );
      const b = bias(results, FAR, key);
      assert.ok(
        b.pass,
        `${species} seed ${seed}: far ${key} off by ${pct(b.mean)}% on average, bound ${pct(b.bound)}%`,
      );
    }
  }
});

test('guard: the three-card imposter the far ring replaced still fails the far ring measure, baked shade or not', () => {
  // It failed all six cases under its own measure (coverage 7.1 to 16.2 percent, luminance 10.0 to 12.0). Drawn with
  // the view's occlusion term and the species' bark as every ring now is: coverage the same, luminance 14.0 to 22.1
  // percent with its baked shade and 10.6 to 16.5 with albedo only, so the failure is the three cards, not a doubled
  // shade.
  for (const [species, seed] of CASES) {
    const { results } = measures(species, seed);
    for (const ring of [THREE_CARDS, THREE_CARDS_ALBEDO]) {
      const c = rule(results, ring, 'coverage'),
        y = rule(results, ring, 'luminance');
      assert.ok(
        fails(results, ring),
        `${species} seed ${seed}: three cards (${ring === THREE_CARDS ? 'shaded' : 'albedo'}) pass: coverage ${pct(c.worst)} of ${pct(c.own)}, luminance ${pct(y.worst)} of ${pct(y.own)}`,
      );
    }
  }
});

test('guard: a far ring with its boards at half size fails, and so does one without its stem where the bole shows', () => {
  for (const [species, seed] of CASES) {
    const { results } = measures(species, seed);
    // Half-size boards: about 60 percent short on coverage.
    assert.ok(fails(results, HALF_BOARDS), `${species} seed ${seed}: half-size boards pass`);
    // No stem: the alder's long bare bole leaves it 12.9 to 15.7 percent short on coverage. The open-grown oak's short
    // bole under its low crown is about 1 percent of the outline (3.4 against its own 5.28), so its stem is checked by
    // its bytes in the next test.
    if (species === 'black-alder') assert.ok(fails(results, WITHOUT_STEM), `${species} seed ${seed}: no stem passes`);
  }
});

test('guard: a far ring a little too dark fails', () => {
  // Boards 2.2 percent darker in linear light (2.7 percent in luminance once stored as 8-bit sRGB), about the drift of
  // the bark colour that made the alder's far ring miss before the wood took its species' bark. Under the dark-biased
  // ring the size solve gave before (KB-PROCEDURAL-OAKBLOB1) the 45 degree bar alone caught it: alder seed 1 read 5.93
  // of 5.68 and oak seed 2 4.92 of 4.81. With the far ring centred its worst view stays inside the bar on five cases
  // (oak seed 2 4.10 of 4.61), so the measure's bias bound must catch it. Measured 2026-11-29, mean luminance change
  // over the 24 views against three standard errors of the built ring's: oak seeds 1 to 3 -2.97 of 0.69, -1.84 of
  // 0.83 and -2.73 of 0.70; alder -2.70 of 0.88, -2.65 of 0.91 and -2.25 of 0.81. As built: oak -0.41, 0.73, -0.17;
  // alder -0.30, -0.31, 0.15.
  for (const [species, seed] of CASES) {
    const { results } = measures(species, seed),
      y = rule(results, DARKER_BOARDS, 'luminance'),
      b = bias(results, DARKER_BOARDS, 'luminance');
    assert.ok(
      farFails(results, DARKER_BOARDS),
      `${species} seed ${seed}: darker boards pass, luminance ${pct(y.worst)} of ${pct(y.own)}, mean ${pct(b.mean)} of ${pct(b.bound)}`,
    );
    assert.ok(
      !b.pass && b.mean < 0,
      `${species} seed ${seed}: darker boards inside the bias bound, ${pct(b.mean)} of ${pct(b.bound)}`,
    );
  }
});

// The far ring's wood texels: the texels of its boards (the image's lower half) that no leaf sample reaches. A texel is
// wood alone when its colour stays the same with the leaf atlas painted black and painted white, alpha kept, so the
// boards and their tiles are the same; the far ring as built must be the bake of that atlas byte for byte. Returns each
// wood texel's sRGB colour as a key and how many texels hold it.
function woodTexels(l, image, form = l.form) {
  const S = image.width,
    painted = (rgb) => {
      const data = Uint8Array.from(image.data).fill(0, S * S * 4);
      if (rgb !== undefined) for (let i = 0; i < S * S * 4; i += 4) data[i] = data[i + 1] = data[i + 2] = rgb;
      return { width: S, height: image.height, data };
    },
    bake = (rgb) =>
      generateBroadleafImposter({ trunk: l.trunk[0], canopy: l.canopy[0], form, atlas: painted(rgb), stem: l.trunk[2] })
        .image.data,
    [own, black, white] = [bake(), bake(0), bake(255)],
    colours = new Map();
  for (let q = S * S * 4; q < own.length; q += 4) {
    if (!own[q + 3]) continue;
    let wood = true;
    for (let k = 0; k < 3; k++) if (black[q + k] !== own[q + k] || white[q + k] !== own[q + k]) wood = false;
    if (!wood) continue;
    const key = `${own[q]},${own[q + 1]},${own[q + 2]}`;
    colours.set(key, (colours.get(key) ?? 0) + 1);
  }
  return { image: own, colours };
}
const barkKey = (species) => BROADLEAF_SPECIES[species].bark.map(srgb).join(',');

test('guard: the far boards bake their wood in the species own bark, never another species bark', () => {
  // The defect class: the boards baking their limbs from a bark other than the species' own, as the alder's boards did
  // from the view's default (the oak's) until 2026-11-29. Through the 45 degree bar it showed only by luminance, which
  // soft boards weigh by each limb's share of its texel: the oak's bark in the alder's boards read 4.14 of 5.68, 5.28 of
  // 5.33 and 4.85 of 5.21 (seeds 1 to 3), inside the bar. So the wood texels are checked against the bark itself: every
  // one must hold the species' own bark in 8-bit sRGB (black alder 80,69,63; english oak 85,77,69), whatever share of
  // the texel the limb covers. Measured 2026-11-29: alder seed 1 7,503 wood texels, oak seed 1 5,300, every one exact.
  for (const [species, seed] of CASES) {
    const l = broadleafLevels(species, { seed }),
      image = l.textures.baseColor,
      { image: baked, colours } = woodTexels(l, image),
      own = barkKey(species),
      other = barkKey(species === 'black-alder' ? 'english-oak' : 'black-alder'),
      wood = [...colours.values()].reduce((a, b) => a + b, 0);
    assert.notEqual(own, other);
    assert.deepEqual(baked, image.data, `${species} seed ${seed}: the far ring is not the bake of its own leaf atlas`);
    assert.ok(wood >= 1000, `${species} seed ${seed}: ${wood} wood texels`);
    assert.deepEqual([...colours.keys()], [own], `${species} seed ${seed}: wood texels ${[...colours]}, bark ${own}`);
  }
  // The defect itself: the alder's boards baked as the oak's. Every wood texel then holds the oak's bark, none the
  // alder's, so the check above fails it however little of each texel the limbs cover.
  const l = broadleafLevels('black-alder', { seed: 1 }),
    { colours } = woodTexels(l, l.textures.baseColor, { ...l.form, species: 'english-oak' });
  assert.deepEqual([...colours.keys()], [barkKey('english-oak')]);
});

test('the far ring is 16 clusters of three boards in the lower half of the image, the stem its wood', () => {
  const { l } = measures('english-oak', 1),
    imp = l.canopy[2],
    image = l.textures.baseColor,
    S = image.width;
  // 48 boards, one winding on four vertices each.
  assert.equal(imp.indices.length / 3, 96);
  assert.equal(imp.positions.length / 3, 192);
  assert.equal(l.textures.uvs[2], imp.uvs);
  // The stem is the far ring's wood: the detail 0 trunk of the same tree.
  const stem = generateBroadleafMesh('english-oak', { seed: 1, detail: 0 }).trunk;
  assert.deepEqual(l.trunk[2].positions, stem.positions);
  assert.deepEqual(l.trunk[2].indices, stem.indices);
  assert.equal(l.trunk[2].indices.length / 3, 70);
  // Every board's uvs fall in the lower half, and its tile holds both covered and empty texels.
  for (let q = 0; q < imp.uvs.length; q += 8) {
    let u0 = 1,
      u1 = 0,
      v0 = 1,
      v1 = 0;
    for (let k = 0; k < 4; k++) {
      const u = imp.uvs[q + k * 2],
        v = imp.uvs[q + k * 2 + 1];
      assert.ok(v >= 0.5 && v <= 1 && u >= 0 && u <= 1, `board ${q / 8} uv ${u}, ${v}`);
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    let covered = 0,
      empty = 0;
    for (let y = Math.round(v0 * image.height); y < Math.round(v1 * image.height); y++)
      for (let x = Math.round(u0 * S); x < Math.round(u1 * S); x++) {
        const a = image.data[(y * S + x) * 4 + 3];
        if (a === 255) covered++;
        else if (a === 0) empty++;
      }
    assert.ok(covered > 0 && empty > 0, `board ${q / 8}: ${covered} covered, ${empty} empty`);
  }
  // The top half is the leaf atlas, untouched.
  const leaves = generateBroadleafMesh('english-oak', { seed: 1 }).atlas.data;
  assert.deepEqual(image.data.subarray(0, S * S * 4), leaves.subarray(0, S * S * 4));
  // The same seed gives the same bytes.
  const again = broadleafLevels('english-oak', { seed: 1 });
  assert.deepEqual(again.canopy[2].positions, imp.positions);
  assert.deepEqual(again.canopy[2].uvs, imp.uvs);
  assert.deepEqual(again.canopy[2].indices, imp.indices);
  assert.deepEqual(again.textures.baseColor.data, image.data);
});

// Lit views for the far boards' normal map (fixtures/lit-view.js): albedo luminance times max(0, n . sun), the normal
// as a double-sided textured draw decodes it. Inside the near outline, like `measure`.
function litMeasure(image, outline) {
  let inside = 0,
    sum = 0;
  for (let y = 0; y < outline.H; y++) {
    let lo = -1,
      hi = -1;
    for (let x = 0; x < outline.W; x++)
      if (outline.kind[y * outline.W + x]) {
        if (lo < 0) lo = x;
        hi = x;
      }
    for (let x = lo; lo >= 0 && x <= hi; x++, inside++)
      if (image.kind[y * outline.W + x]) sum += image.lum[y * outline.W + x];
  }
  return sum / inside;
}

test('the far boards carry the near shading normals per texel: sunlit, the far crown stays nearer the near tree than with one normal a corner', () => {
  // Measured 2026-11-29 (24 views, worst change and mean ratio against the near tree, percent): english-oak seed 1,
  // sun overhead: per-texel normals 27.9 and 1.031, one normal a corner (radial, `normals: false`) 173.3 and 2.014;
  // sun 40 degrees up from the side: 67.8 and 1.134 against 173.9 and 1.643. Black alder seed 1: overhead 17.6 and
  // 0.953 against 148.2 and 2.074; side 57.1 and 1.064 against 262.5 and 1.547. The near tree's own 45 degree change is
  // 10.9 (overhead) and 178 (side, where turning the tree turns it against the sun): with the sun overhead the far ring
  // still misses that bound (KB-PROCEDURAL-OAKIMPOSTER1, docs/known-bugs.md).
  for (const [species, seed] of [
    ['english-oak', 1],
    ['black-alder', 1],
  ]) {
    const { l } = measures(species, seed),
      flat = broadleafLevels(species, { seed, normals: false }),
      f = l.form,
      radius = (f.crownWidth / 2) * 1.1,
      extent = Math.max(f.height / 2, radius) * 1.05,
      albedo = BROADLEAF_SPECIES[species].bark,
      t = l.textures,
      rings = [
        [
          { geometry: l.trunk[0], albedo },
          { geometry: l.canopy[0], atlas: t.baseColor, normal: t.normal },
        ],
        [
          { geometry: l.trunk[2], albedo },
          { geometry: l.canopy[2], atlas: t.baseColor, normal: t.normal },
        ],
        [
          { geometry: flat.trunk[2], albedo },
          { geometry: flat.canopy[2], atlas: flat.textures.baseColor },
        ],
      ];
    for (const sun of [
      [0, 1, 0],
      [0.5, 0.6, 0.62],
    ]) {
      const worst = [0, 0],
        mean = [0, 0];
      for (const el of ELEVATIONS)
        for (const az of AZIMUTHS) {
          const v = rings.map((parts) => litView(parts, az, el, extent, f.height / 2, sun)),
            near = litMeasure(v[0], v[0]);
          for (const r of [0, 1]) {
            const ratio = litMeasure(v[r + 1], v[0]) / near;
            worst[r] = Math.max(worst[r], Math.abs(ratio - 1));
            mean[r] += ratio / (ELEVATIONS.length * AZIMUTHS.length);
          }
        }
      const at = `${species} seed ${seed}, sun ${sun}: worst ${pct(worst[0])} vs ${pct(worst[1])}%, mean ${mean.map((m) => m.toFixed(3))}`;
      assert.ok(worst[0] < worst[1], at);
      assert.ok(Math.abs(mean[0] - 1) < Math.abs(mean[1] - 1), at);
    }
  }
});

test('the far bake shades a leaf card seen from behind with its seen face and way out, not into its mass (KB-PROCEDURAL-BAKEBACK1)', () => {
  // The bake flipped a back face's stored normal (the blend of its face and its way out), which leans into the mass;
  // the near crown shades it with the seen face blended with the way out (Scatter's scatterCrownSide). Mirrored, the
  // covered oak and alder texels lean further out of their board's baked side: mean z 0.598 to 0.637 for the oak,
  // 0.604 to 0.650 for the alder (seed 1).
  for (const [species, least] of [
    ['english-oak', 0.62],
    ['black-alder', 0.63],
  ]) {
    const { l } = measures(species, 1),
      n = l.textures.normal,
      b = l.textures.baseColor;
    let z = 0,
      covered = 0;
    for (let q = n.width * n.width * 4; q < n.data.length; q += 4)
      if (b.data[q + 3] === 255) covered++, (z += (n.data[q + 2] / 255) * 2 - 1);
    assert.ok(z / covered > least, `${species}: mean baked z ${(z / covered).toFixed(4)}`);
  }
});

test('the far normal map is the atlas size, flat over the leaf half, and off with normals: false', () => {
  const { l } = measures('english-oak', 1),
    n = l.textures.normal,
    b = l.textures.baseColor;
  assert.deepEqual([n.width, n.height], [b.width, b.height]);
  for (let q = 0; q < n.width * n.width * 4; q += 4)
    assert.deepEqual([...n.data.subarray(q, q + 4)], [128, 128, 255, 255]);
  // Every covered board texel's normal faces the board's baked side (z above the midpoint).
  let covered = 0;
  for (let q = n.width * n.width * 4; q < n.data.length; q += 4)
    if (b.data[q + 3] === 255) covered++, assert.ok(n.data[q + 2] >= 128, `texel ${q / 4}`);
  assert.ok(covered > 1000);
  // KB-PROCEDURAL-BOARDSPEC1: a texel's length is its samples' mean resultant length, 1 where they agree, so the spread
  // of the leaves it averages reaches the draw (Scatter's baked rings widen the sky's lobe by it). Unit texels bunched
  // the alder's board reflections and mirrored 1.19 times the near crown's sky.
  const lengths = [];
  for (let q = n.width * n.width * 4; q < n.data.length; q += 4)
    if (b.data[q + 3] === 255) lengths.push(Math.hypot(...[0, 1, 2].map((j) => n.data[q + j] / 127.5 - 1)));
  const meanLength = lengths.reduce((a, c) => a + c, 0) / lengths.length;
  assert.ok(Math.max(...lengths) < 1.01, `longest texel ${Math.max(...lengths)}`);
  assert.ok(meanLength > 0.6 && meanLength < 0.97, `mean texel length ${meanLength}`);
  assert.ok(lengths.filter((x) => x > 0.99).length > 0, 'a texel whose samples agree stays unit');
  const off = broadleafLevels('english-oak', { seed: 1, normals: false });
  assert.equal(off.textures.normal, undefined);
  // Without the normal map there are no edge-fade thresholds, so the one board size is solved without the fade: the
  // same boards about the same centres.
  assert.equal(off.textures.edgeFade, undefined);
  // KB-PROCEDURAL-BOARDSPEC1: the far boards' map is baked about each board, so Scatter bends the face drawn there.
  assert.deepEqual(l.textures.bakedNormals, [false, false, true]);
  assert.equal(off.textures.bakedNormals, undefined);
  const P = off.canopy[2].positions,
    Q = l.canopy[2].positions;
  assert.equal(P.length, Q.length);
  for (let f = 0; f < P.length; f += 12)
    for (let a = 0; a < 3; a++) {
      const mean = (X) => (X[f + a] + X[f + 3 + a] + X[f + 6 + a] + X[f + 9 + a]) / 4;
      assert.ok(Math.abs(mean(P) - mean(Q)) < 1e-5, `board ${f / 12}`);
    }
});

// Partly covered pixels (1 to 15 of 16 samples) inside the near outline, a share of the outline's pixels, near ring and
// far ring, from each of the 24 views of 4 by 4 samples a pixel; and the share of the covered leaf samples whose face
// is edge-on (|cos| under 0.1), the worst view's. `far` holds the far ring's options: `softAlpha`, and `edgeFade`
// (default true where the levels have it) to draw the far ring without the fade.
const nearCache = new Map(),
  shareCache = new Map();
function partialShares(species, seed, options = {}) {
  const at = `${species} ${seed} ${options.softAlpha ?? true} ${options.edgeFade ?? true}`;
  if (!shareCache.has(at)) shareCache.set(at, measureShares(species, seed, options));
  return shareCache.get(at);
}
function measureShares(species, seed, { softAlpha = true, edgeFade = true }) {
  const far = broadleafLevels(species, { seed, softAlpha }),
    f = far.form,
    radius = (f.crownWidth / 2) * 1.1,
    extent = Math.max(f.height / 2, radius) * 1.05,
    albedo = BROADLEAF_SPECIES[species].bark,
    draw = (l, r, soft, fade) =>
      view(
        [
          { geometry: l.trunk[r], albedo },
          { geometry: l.canopy[r], atlas: l.textures.baseColor, soft, edgeFade: fade, keep: l.textures.normal },
        ],
        az,
        el,
        extent,
        f.height / 2,
        radius,
        4,
      );
  let az = 0,
    el = 0;
  const key = `${species} ${seed}`;
  if (!nearCache.has(key)) {
    const near = broadleafLevels(species, { seed }),
      views = [];
    for (el of ELEVATIONS) for (az of AZIMUTHS) views.push(draw(near, 0, false, false));
    nearCache.set(key, views);
  }
  const fade = edgeFade && (far.textures.edgeFade ?? false),
    out = { near: [], far: [], edgeOn: { near: 0, far: 0 } };
  let k = 0;
  for (el of ELEVATIONS)
    for (az of AZIMUTHS) {
      const nv = nearCache.get(key)[k++],
        fv = draw(far, 2, softAlpha, fade),
        a = pixelCover(nv),
        b = pixelCover(fv);
      let inside = 0,
        pn = 0,
        pf = 0;
      for (let y = 0; y < 400; y++) {
        let lo = -1,
          hi = -1;
        for (let x = 0; x < 400; x++)
          if (a[y * 400 + x]) {
            if (lo < 0) lo = x;
            hi = x;
          }
        for (let x = lo; lo >= 0 && x <= hi; x++) {
          inside++;
          if (a[y * 400 + x] > 0 && a[y * 400 + x] < 16) pn++;
          if (b[y * 400 + x] > 0 && b[y * 400 + x] < 16) pf++;
        }
      }
      out.near.push(pn / inside);
      out.far.push(pf / inside);
      for (const [side, v] of [
        ['near', nv],
        ['far', fv],
      ]) {
        let leaf = 0,
          edge = 0;
        for (let i = 0; i < v.kind.length; i++)
          if (v.kind[i] === 1) {
            leaf++;
            if (v.facing[i] < 0.1) edge++;
          }
        out.edgeOn[side] = Math.max(out.edgeOn[side], edge / leaf);
      }
    }
  return out;
}

const SEEDS = [1, 2, 3],
  SOFT_SPECIES = ['english-oak', 'black-alder'];
// The near tree's own spread of the partly covered share over the 24 views and the three seeds, per species.
const spread = (rows) => {
  const all = rows.flatMap((s) => s.near);
  return [Math.min(...all), Math.max(...all)];
};
const outside = (s, [lo, hi]) => s.far.filter((p) => p < lo || p > hi).length;

test('soft far boards keep the partly covered pixels of the near crown in every view, seen 4 by 4 samples a pixel (KB-PROCEDURAL-OAKIMPOSTER1)', () => {
  // A gap smaller than a board texel (11 cm on the oak, 4.7 cm on the alder) lights its share of a pixel. The bar (the
  // edge-fade ruling, 2026-11-29): every far view's partly covered share inside the near tree's own spread over the 24
  // views and seeds 1 to 3. Measured 2026-11-29, near spread and far range: english-oak 0.100 to 0.153, far 0.112 to
  // 0.146, 0.102 to 0.136, 0.107 to 0.145 (means 0.123, 0.117, 0.125 against 0.126, 0.116, 0.124); black-alder 0.288
  // to 0.349, far 0.289 to 0.344, 0.280 to 0.319, 0.293 to 0.339.
  for (const species of SOFT_SPECIES) {
    const rows = SEEDS.map((seed) => partialShares(species, seed)),
      range = spread(rows);
    rows.forEach((s, i) =>
      assert.equal(
        outside(s, range),
        0,
        `${species} seed ${SEEDS[i]}: far ${s.far.map((p) => p.toFixed(4)).join(' ')} against ${range.map((p) => p.toFixed(4)).join(' to ')}`,
      ),
    );
  }
});

test('the faded far boards draw no more edge-on leaf than the near tree in any view; un-faded boards draw more (the streaks)', () => {
  // A board seen edge-on drew its texels stretched into light streaks. Worst view's share of covered leaf samples on a
  // face under |cos| 0.1, 2026-11-29: english-oak seed 1 near 0.0131, faded 0.0030, un-faded 0.0159; black-alder seed
  // 1 near 0.0138, faded 0.0049, un-faded 0.0255.
  for (const species of SOFT_SPECIES)
    for (const seed of SEEDS) {
      const faded = partialShares(species, seed),
        plain = partialShares(species, seed, { edgeFade: false }),
        at = `${species} seed ${seed}: near ${faded.edgeOn.near.toFixed(4)}, faded ${faded.edgeOn.far.toFixed(4)}, un-faded ${plain.edgeOn.far.toFixed(4)}`;
      assert.ok(faded.edgeOn.far <= faded.edgeOn.near, at);
      assert.ok(plain.edgeOn.far > faded.edgeOn.near, at);
    }
});

test('guard: binary far boards (softAlpha false) fail the partial bar in most views: their sub-texel gaps close into solid cores', () => {
  // The coverage-matched cut of 2 by 2 samples, the bake until soft alpha: every view under the near spread on both
  // species, seeds 1 to 3 (2026-11-29; oak far 0.048 to 0.080, alder 0.223 to 0.271), the dark cores the far ring showed
  // in the meadow frames.
  for (const species of SOFT_SPECIES) {
    const range = spread(SEEDS.map((seed) => partialShares(species, seed)));
    for (const seed of SEEDS) {
      const s = partialShares(species, seed, { softAlpha: false });
      assert.ok(outside(s, range) >= 20, `${species} seed ${seed}: far ${s.far.map((p) => p.toFixed(4)).join(' ')}`);
    }
  }
});
