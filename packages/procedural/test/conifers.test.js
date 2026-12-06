// Northern Rockies conifers (@margoengine/procedural/conifers and /conifer-species): every bound below is measured on
// the built meshes and checked against the forestry references the species data cites, with the equations written out
// here from the published tables (Wykoff, Crookston and Stage 1982 and Crookston 2003, in the FVS Inland Empire variant
// overview, Tables 4.1.1 and 4.4.1), so a wrong coefficient or a mesh that drifts from its form fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONIFER_SPECIES_IDS,
  coniferFoliageWeight,
  coniferForm,
  coniferHeightGrowth,
  coniferLevels,
  coniferNeedleArea,
  coniferNeedleSurface,
  generateConiferImposter,
  generateConiferMesh,
  parseConiferKey,
} from '../dist/conifers.js';
import * as species from '../dist/conifer-species.js';

const FT = 0.3048,
  IN = 0.0254;
// IE Table 4.1.1 (B1, B2) and Table 4.4.1 (a1..a6), typed from the overview.
const WYKOFF = {
    'western-white-pine': [5.19988, -9.26718],
    'western-larch': [4.97407, -6.78347],
    'douglas-fir': [4.81519, -7.29306],
    'grand-fir': [5.00233, -8.19365],
    'western-red-cedar': [4.89564, -8.39057],
  },
  CROOKSTON = {
    'western-white-pine': [1.0405, 1.2799, 0.11941, 0.42745, 0, -0.07182],
    'western-larch': [1.02478, 0.99889, 0.19422, 0.59423, -0.09078, -0.02341],
    'douglas-fir': [1.01685, 1.48372, 0.27378, 0.49646, -0.18669, -0.01509],
    'grand-fir': [1.0303, 1.14079, 0.20904, 0.38787, 0, 0],
    'western-red-cedar': [1.03597, 1.46111, 0.26289, 0.18779, 0, 0],
  };
// The bars below cite the Rockies' own tables (the IE variant, Silvics); the Alps species meet theirs in
// conifer-alps.test.js.
const ROCKIES = Object.keys(WYKOFF);
const wykoffHeight = (sp, dbh) => (4.5 + Math.exp(WYKOFF[sp][0] + WYKOFF[sp][1] / (dbh / IN + 1))) * FT;
const crookston = (sp, dbh, ht, cl, ba = 150) => {
  const [a1, a2, a3, a4, a5, a6] = CROOKSTON[sp];
  return (
    a1 *
    Math.exp(a2 + a3 * Math.log(cl / FT) + a4 * Math.log(dbh / IN) + a5 * Math.log(ht / FT) + a6 * Math.log(ba)) *
    FT
  );
};

// Measures a mesh: total height, crown base (lowest needle vertex), crown width (widest needles, twice the largest
// horizontal reach) and stem diameter at breast height (mean of the stem ring nearest 1.37 m).
function measure(mesh) {
  const near = mesh.form.dbh;
  const t = mesh.trunk.positions,
    c = mesh.canopy.positions;
  let top = 0,
    base = Infinity,
    reach = 0;
  for (let k = 0; k < t.length; k += 3) top = Math.max(top, t[k + 1]);
  for (let k = 0; k < c.length; k += 3) {
    top = Math.max(top, c[k + 1]);
    base = Math.min(base, c[k + 1]);
    reach = Math.max(reach, Math.hypot(c[k], c[k + 2]));
  }
  let sum = 0,
    n = 0;
  // The stem's own ring vertices at 1.37 m: within one diameter of the axis (a sapling's lowest limbs reach that height).
  for (let k = 0; k < t.length; k += 3)
    if (Math.abs(t[k + 1] - 1.37) < 1e-3 && Math.hypot(t[k], t[k + 2]) < near) {
      sum += Math.hypot(t[k], t[k + 2]);
      n++;
    }
  return { top, base, width: 2 * reach, dbh: (2 * sum) / n };
}

test('height and diameter follow the Wykoff height-diameter equation on the built stem, slender when young', () => {
  for (const sp of ROCKIES)
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const mesh = generateConiferMesh(sp, { age }),
        m = measure(mesh),
        f = mesh.form;
      assert.ok(Math.abs(m.top - f.height) / f.height < 0.03, `${sp} ${age}: mesh height ${m.top} vs ${f.height}`);
      // The stem's ring radius carries the bark ridges (mean below 1): within 8 percent of the form's diameter.
      assert.ok(Math.abs(m.dbh - f.dbh) / f.dbh < 0.08, `${sp} ${age}: stem ${m.dbh} m at 1.37 m vs ${f.dbh}`);
      assert.ok(Math.abs(wykoffHeight(sp, f.dbh) - f.height) < 0.01, `${sp} ${age}: Wykoff height of ${f.dbh} m`);
      const slenderness = f.height / f.dbh;
      // Height over diameter (m/m): young stand-grown stems 70 to 130, mature 45 to 80, old growth 20 to 45.
      const [lo, hi] = age === 'old' ? [20, 45] : age === 'mature' ? [45, 80] : [70, 130];
      assert.ok(
        slenderness > lo && slenderness < hi,
        `${sp} ${age}: H/D ${slenderness.toFixed(0)} outside ${lo}..${hi}`,
      );
    }
});

test('crown ratio: the built crown base matches the form, falls with age and follows shade tolerance', () => {
  const mature = {};
  for (const sp of ROCKIES) {
    let last = 1;
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const mesh = generateConiferMesh(sp, { age }),
        m = measure(mesh),
        f = mesh.form,
        built = (f.height - m.base) / f.height;
      // The lowest spray droops below its whorl: the built ratio sits at or a little above the form's.
      assert.ok(
        built >= f.crownRatio - 0.01 && built < f.crownRatio + 0.08,
        `${sp} ${age}: crown ratio ${built} vs ${f.crownRatio}`,
      );
      assert.ok(f.crownRatio < last, `${sp}: crown ratio falls with age`);
      last = f.crownRatio;
      if (age === 'mature') mature[sp] = f.crownRatio;
    }
  }
  // Minore 1979: larch very intolerant (shortest crown), white pine and Douglas-fir intermediate, grand fir and cedar
  // tolerant (longest); Silvics gives live crowns of a third of the height in mature larch stands.
  assert.ok(mature['western-larch'] < mature['douglas-fir'] && mature['western-larch'] < mature['western-white-pine']);
  assert.ok(mature['douglas-fir'] < mature['grand-fir'] && mature['western-white-pine'] < mature['grand-fir']);
  assert.ok(mature['grand-fir'] < mature['western-red-cedar']);
  for (const [sp, cr] of Object.entries(mature)) assert.ok(cr > 0.25 && cr < 0.75, `${sp}: mature crown ratio ${cr}`);
});

test('crown width: the built crown is the Crookston 2003 width for its diameter, height and crown length', () => {
  for (const sp of ROCKIES)
    for (const age of ['pole', 'mature', 'old']) {
      const mesh = generateConiferMesh(sp, { age }),
        f = mesh.form,
        cw = crookston(sp, f.dbh, f.height, f.crownLength),
        m = measure(mesh);
      assert.ok(Math.abs(f.crownWidth - cw) / cw < 0.01, `${sp} ${age}: form width ${f.crownWidth} vs Crookston ${cw}`);
      // Branch reach varies 0 to 15 percent per branch and sprays add their half width: within 25 percent.
      assert.ok(Math.abs(m.width - cw) / cw < 0.25, `${sp} ${age}: built crown ${m.width} m vs ${cw} m`);
      // Crown width over height: narrow spires, 0.1 to 0.45 (white pine and grand fir narrowest when mature).
      assert.ok(cw / f.height > 0.1 && cw / f.height < 0.45, `${sp} ${age}: width/height ${cw / f.height}`);
    }
});

test('branch whorls: one per year of height growth, wide apart low on a young tree and closer at the top', () => {
  for (const sp of ROCKIES) {
    const young = generateConiferMesh(sp, { age: 'sapling' }),
      // From the first annual whorl up: the lowest whorl is the crown base itself, where shading pruned the stem.
      gaps = young.whorls.slice(2).map((h, k) => h - young.whorls[k + 1]);
    assert.ok(gaps.length >= 4, `${sp}: ${gaps.length} whorl gaps`);
    for (let k = 0; k < gaps.length; k++) {
      // Annual leader growth of young northern Rockies conifers on good sites: 0.15 to 0.9 m a year (Silvics).
      assert.ok(gaps[k] > 0.15 && gaps[k] < 0.9, `${sp}: sapling whorl gap ${gaps[k]}`);
    }
    // Each gap is the growth curve's increment over that year (within the step's own curvature).
    const f = young.form,
      top = coniferHeightGrowth(sp, f.age - 1.5);
    assert.ok(Math.abs(gaps[gaps.length - 1] - top) / top < 0.15, `${sp}: top gap ${gaps[gaps.length - 1]} vs ${top}`);
    const old = generateConiferMesh(sp, { age: 'mature' }),
      w = old.whorls,
      // Five gaps each: the near ring's 48 whorls are an even pick by index of a mature tree's annual ones, so single
      // gaps alternate one and two years (KB-PROCEDURAL-SHOOTSCALE2).
      low = (w[6] - w[1]) / 5,
      high = (w[w.length - 1] - w[w.length - 6]) / 5;
    assert.ok(high < low, `${sp}: mature top whorls ${high} closer than the lowest ${low}`);
    assert.ok(old.form.whorlSpacing < f.whorlSpacing, `${sp}: height growth slows with age`);
  }
});

test('levels: near, middle and far fall in triangles; the far ring is an imposter that matches the near silhouette', () => {
  for (const sp of CONIFER_SPECIES_IDS) {
    const l = coniferLevels(sp, { age: 'pole' }),
      tris = l.canopy.map((g, i) => (g.indices.length + l.trunk[i].indices.length) / 3);
    assert.ok(tris[0] > tris[1] * 3 && tris[1] > tris[2] * 3, `${sp}: triangles ${tris}`);
    // Life-size fronds, the per-tree cost derived in docs/limits.md (at most 68,482, an old cedar; KB-PROCEDURAL-SHOOTSCALE2).
    assert.ok(tris[0] < 70000, `${sp}: near tree ${tris[0]} triangles`);
    // The far cards read the imposter's square: the top half of an image grown to twice its height (KB-PROCEDURAL-SHOOTSCALE3).
    const k = l.textures.baseColor.width / l.textures.baseColor.height;
    assert.deepEqual(
      [...l.textures.uvs[2]],
      [...l.canopy[2].uvs].map((v, i) => (i & 1 ? v * k : v)),
    );
    for (let r = 0; r < 3; r++) assert.equal(l.textures.uvs[r].length, (l.canopy[r].positions.length / 3) * 2);
    const near = generateConiferMesh(sp, { age: 'pole' }),
      imp = generateConiferImposter(near, { size: 128 }),
      m = measure(near);
    let top = 0;
    for (let k = 1; k < imp.geometry.positions.length; k += 3) top = Math.max(top, imp.geometry.positions[k]);
    assert.ok(Math.abs(top - m.top) < 1e-3, `${sp}: cards as tall as the tree`);
    assert.ok(imp.coverage > 0.05 && imp.coverage < 0.6, `${sp}: imposter coverage ${imp.coverage}`);
    // The solid strip's needle colour is opaque; the cut-out has both covered and empty texels.
    const d = imp.image.data,
      at = (x, y) => d[(y * 128 + x) * 4 + 3];
    assert.equal(at(Math.floor(imp.solidUv[0] * 128), Math.floor(imp.solidUv[1] * 128)), 255);
    assert.equal(at(1, 1), 0, 'the corner above the crown is cut out');
    // The stem reaches the ground in the bake, every species: baked where the stem spans at least two of the image's
    // texels (a texel is held when most of its samples are covered, so a 2.7 cm mountain pine stem leaves a 128 image's
    // 8 cm texels to the sky), the left half's bottom row is covered on the axis.
    let reach = 0;
    for (const g of [near.trunk, near.canopy])
      for (let k = 0; k < g.positions.length; k += 3)
        reach = Math.max(reach, Math.hypot(g.positions[k], g.positions[k + 2]));
    const butt = near.form.dbh * species.CONIFER_SPECIES[sp].flare,
      // A texel of the left half is 2 reach / (size / 2) wide.
      fine = 2 ** Math.ceil(Math.log2(Math.max(128, (2 * 4 * reach) / butt)));
    assert.ok(fine <= 1024, `${sp}: a ${butt} m stem needs a ${fine} image`);
    const ground = fine === 128 ? imp : generateConiferImposter(near, { size: fine }),
      g = ground.image;
    assert.equal(
      g.data[((g.height - 1) * g.width + g.width / 4) * 4 + 3],
      255,
      `${sp}: the stem at the ground is drawn`,
    );
  }
});

test('snags and burnt trees: no needles; a snag is broken off below the live height, a burnt tree keeps bare limbs', () => {
  for (const sp of CONIFER_SPECIES_IDS) {
    const live = generateConiferMesh(sp),
      snag = generateConiferMesh(sp, { condition: 'snag' }),
      burnt = generateConiferMesh(sp, { condition: 'burnt' });
    assert.equal(snag.canopy.indices.length, 0);
    assert.equal(burnt.canopy.indices.length, 0);
    const top = (g) => {
      let y = 0;
      for (let k = 1; k < g.positions.length; k += 3) y = Math.max(y, g.positions[k]);
      return y;
    };
    assert.ok(top(snag.trunk) < live.form.height * 0.85, `${sp}: snag top ${top(snag.trunk)}`);
    assert.ok(
      Math.abs(top(burnt.trunk) - live.form.height) < live.form.height * 0.05,
      `${sp}: a burnt tree keeps its top`,
    );
    assert.ok(burnt.trunk.indices.length > snag.trunk.indices.length, `${sp}: burnt limbs outnumber snag stubs`);
    const lv = coniferLevels(sp, { condition: 'burnt' });
    assert.equal(lv.textures, undefined, 'dead trees draw no imposter');
  }
});

test('keys, forms and errors', () => {
  assert.deepEqual(parseConiferKey('procedural:western-larch/old'), {
    species: 'western-larch',
    age: 'old',
    condition: 'live',
  });
  assert.deepEqual(parseConiferKey('grand-fir'), { species: 'grand-fir', age: 'mature', condition: 'live' });
  assert.deepEqual(parseConiferKey('procedural:douglas-fir/burnt'), {
    species: 'douglas-fir',
    age: 'mature',
    condition: 'burnt',
  });
  assert.equal(parseConiferKey('procedural:burnt-trunk').condition, 'burnt');
  assert.equal(parseConiferKey('procedural:conifer-snag').condition, 'snag');
  for (const k of ['procedural:conifer', 'douglas-fir/young', 'douglas-fir/old/x', 'toString', 'constructor/old'])
    assert.equal(parseConiferKey(k), undefined, k);
  assert.equal(coniferForm('douglas-fir', { height: 20 }).height, 20);
  assert.equal(species.CONIFER_AGES.mature, 100);
  assert.throws(() => coniferForm('spruce'), RangeError);
  assert.throws(() => coniferForm('douglas-fir', { age: 0 }), RangeError);
  assert.throws(() => coniferForm('douglas-fir', { height: 60 }), RangeError);
  assert.throws(() => coniferForm('douglas-fir', { basalArea: 0 }), RangeError);
  assert.throws(() => generateConiferMesh('douglas-fir', { detail: 3 }), RangeError);
  assert.throws(() => generateConiferMesh('douglas-fir', { condition: 'dead' }), RangeError);
  assert.throws(() => generateConiferMesh('toString'), RangeError);
  assert.throws(() => generateConiferImposter(generateConiferMesh('grand-fir'), { size: 100 }), RangeError);
  // Same options, same bytes.
  const a = generateConiferMesh('western-red-cedar', { seed: 5 }),
    b = generateConiferMesh('western-red-cedar', { seed: 5 });
  assert.deepEqual(a.canopy.positions, b.canopy.positions);
});

// Light through needles (2026-11-29): every conifer took a sycamore maple leaf's transmittance, though a needle is
// several times thicker than a broad leaf. Each species now holds its genus's measured value, transmittance over
// reflectance in linear RGB, integrated here again from the Hovi and Rautiainen 2022 genus means.
test('a conifer passes the sunlight its genus measured through needles, the cedar none of its own', async () => {
  const { readFile } = await import('node:fs/promises');
  const { SpectralIntegrator } = await import('@margoengine/optics/spectrum');
  const { groups } = JSON.parse(await readFile(new URL('./fixtures/needle-spectra.json', import.meta.url), 'utf8'));
  const integrator = new SpectralIntegrator();
  const colour = (spectrum) =>
    integrator.color((nm) => {
      const x = (Math.min(780, Math.max(380, nm)) - 380) / 10,
        i = Math.min(39, Math.floor(x));
      return spectrum[i] + (spectrum[i + 1] - spectrum[i]) * (x - i);
    });
  const genus = {
    'western-white-pine': 'pine',
    'western-larch': 'larch',
    'douglas-fir': 'douglasFir',
    'grand-fir': 'fir',
    'norway-spruce': 'spruce',
    'norway-spruce-high': 'spruce',
    'european-larch': 'larch',
    'swiss-stone-pine': 'pine',
    'mountain-pine': 'pine',
    'silver-fir': 'fir',
  };
  for (const id of CONIFER_SPECIES_IDS) {
    const held = species.CONIFER_SPECIES[id].transmittance;
    if (!genus[id]) {
      assert.equal(held, undefined, `${id}: no measured needle of its own`);
      continue;
    }
    const { reflectance, transmittance } = groups[genus[id]],
      r = colour(reflectance),
      t = colour(transmittance).map((v) => Math.max(v, 0)),
      measured = t.map((v, i) => v / r[i]);
    assert.ok(Object.isFrozen(species.CONIFER_SPECIES[id]));
    assert.ok(
      held.every((v, i) => Math.abs(v - measured[i]) <= 1e-3),
      `${id}: ${held} against ${measured.map((v) => v.toFixed(4))}`,
    );
    // A needle passes less than a broad leaf's 1.09, 1.17 in red and green, except the soft deciduous larch.
    if (genus[id] !== 'larch') assert.ok(held[0] < 1 && held[1] < 1, `${id}: ${held}`);
  }
});

// KB-PROCEDURAL-NEEDLECOLOUR1: the needle albedos came from photographs, greener than any measured needle (green over
// red 2.2 to 3.8, white pine's blue 0.1); each species with a measured genus now takes that genus's reflectance, the
// same Hovi and Rautiainen 2022 means its transmittance comes from.
test("a conifer's needle albedo is its genus's measured reflectance, the cedar's its own", async () => {
  const { readFile } = await import('node:fs/promises');
  const { SpectralIntegrator } = await import('@margoengine/optics/spectrum');
  const { groups } = JSON.parse(await readFile(new URL('./fixtures/needle-spectra.json', import.meta.url), 'utf8'));
  const integrator = new SpectralIntegrator();
  const colour = (spectrum) =>
    integrator.color((nm) => {
      const x = (Math.min(780, Math.max(380, nm)) - 380) / 10,
        i = Math.min(39, Math.floor(x));
      return spectrum[i] + (spectrum[i + 1] - spectrum[i]) * (x - i);
    });
  const genus = {
    'western-white-pine': 'pine',
    'western-larch': 'larch',
    'douglas-fir': 'douglasFir',
    'grand-fir': 'fir',
    'norway-spruce': 'spruce',
    'norway-spruce-high': 'spruce',
    'european-larch': 'larch',
    'swiss-stone-pine': 'pine',
    'mountain-pine': 'pine',
    'silver-fir': 'fir',
  };
  for (const id of CONIFER_SPECIES_IDS) {
    const { needles } = species.CONIFER_SPECIES[id];
    if (!genus[id]) continue;
    const measured = colour(groups[genus[id]].reflectance);
    assert.ok(
      needles.every((v, i) => Math.abs(v - measured[i]) <= 1e-4),
      `${id}: ${needles} against ${measured.map((v) => v.toFixed(4))}`,
    );
    assert.ok(needles[1] / needles[0] < 1.6, `${id}: green over red ${needles[1] / needles[0]}`);
  }
});

// KB-SCATTER-CONIFERBACKLIT1: a backlit conifer took no crownLight, so every spray on a crown's near side passed the
// whole beam and the crown flattened. A live tree now gives its cone and the measured extinction: STAR (0.25 over the
// genus's needle-to-shoot area ratio, ICP Forests Manual XVII Annex II) times its needle area density.
// KB-PROCEDURAL-CROWNGAP1: that density was one number for every species and size, the median of Massman's (1982)
// old-growth Douglas-firs. It is now each tree's own needle area over its cone: Brown's (1978, INT-197) foliage weight
// of dominants, written out here from his Tables 1, 3, 15 and 16, times the needles' total area a kilogram (Marshall and
// Monserud 2003 for the inland Douglas-fir and white pine, Berner and Law 2016 Table 2 for the rest).
const LB = 0.45359237;
const BROWN = {
  // Table 1 live crown weight (lb, d.b.h. in), its range top; Table 16 P1; Table 3 (height ft) and its range top;
  // Table 15 foliage share.
  'western-white-pine': [
    (d) => Math.exp(0.7276 + 1.5497 * Math.log(d)),
    43,
    (d) => 0.55 * Math.exp(-0.0345 * d),
    (h) => 0.3292 * h,
    11.5,
    0.52,
  ],
  'western-larch': [
    (d) => Math.exp(0.4373 + 1.6786 * Math.log(d)),
    35,
    (d) => 0.347 * Math.exp(-0.0434 * d),
    (h) => 0.1128 * h + 0.00813 * h * h,
    18,
    0.4,
  ],
  'western-red-cedar': [
    (d) => Math.exp(0.8815 + 1.6389 * Math.log(d)),
    37,
    (d) => 0.617 * Math.exp(-0.0233 * d),
    (h) => 0.04833 * h * h,
    10.1,
    0.62,
  ],
  'douglas-fir': [
    (d) => (d < 17 ? Math.exp(1.1368 + 1.5819 * Math.log(d)) : 1.0237 * d * d - 20.74),
    34,
    (d) => (d > 36 ? 0.227 : 0.484 * Math.exp(-0.021 * d)),
    (h) => Math.exp(-4.212 + 2.7168 * Math.log(h)),
    11.4,
    0.52,
  ],
  'grand-fir': [
    (d) => Math.exp(1.3094 + 1.6076 * Math.log(d)),
    40,
    (d) => (d > 36 ? 0.286 : 1 / (1.592 + 0.0529 * d)),
    (h) => 0.4284 * h,
    14,
    0.62,
  ],
};
// Total needle area a kilogram: projected x hemi-surface coefficient x 2 (Marshall and Monserud), or hemi-surface a gram
// of carbon x carbon share x 2 (Berner and Law).
const SURFACE = {
  'western-white-pine': 41.4 * 1.18 * 0.2,
  'western-larch': 309 * 0.4613 * 0.2,
  'western-red-cedar': 95 * 0.5103 * 0.2,
  'douglas-fir': 34.3 * 1.19 * 0.2,
  'grand-fir': 91 * 0.4887 * 0.2,
};

test("a tree's needle area is its species' measured foliage weight at its size times its needles' area", () => {
  // Brown's tables hold the Rockies species; the Alps species' Forrester equations are checked in conifer-alps.test.js.
  for (const id of ROCKIES) {
    const [crown, top, share, small, smallTop, smallShare] = BROWN[id];
    assert.ok(Math.abs(coniferNeedleSurface(id) - SURFACE[id]) < 1e-9, `${id}: ${coniferNeedleSurface(id)} m2/kg`);
    for (const d of [1, 2.8, 7.5, 17, 25, top]) {
      const kg = coniferFoliageWeight({ species: id, dbh: d * IN, height: 10 });
      assert.ok(Math.abs(kg - crown(d) * share(d) * LB) < 1e-9 * kg, `${id} ${d} in: ${kg} kg`);
    }
    // Past the sample's range the tree takes its end: no extrapolation of Brown's curves.
    const edge = coniferFoliageWeight({ species: id, dbh: top * IN, height: 30 });
    assert.equal(
      coniferFoliageWeight({ species: id, dbh: (top + 20) * IN, height: 45 }),
      edge,
      `${id}: past ${top} in`,
    );
    // Under 1 inch the height table and the small crowns' foliage share; past its range its end.
    for (const h of [5, 8]) {
      const kg = coniferFoliageWeight({ species: id, dbh: 0.5 * IN, height: h * FT });
      assert.ok(Math.abs(kg - small(h) * smallShare * LB) < 1e-9, `${id} ${h} ft: ${kg} kg`);
    }
    assert.equal(
      coniferFoliageWeight({ species: id, dbh: 0.9 * IN, height: (smallTop + 4) * FT }),
      small(smallTop) * smallShare * LB,
    );
    const area = coniferNeedleArea({ species: id, dbh: 10 * IN, height: 15 });
    assert.ok(Math.abs(area - crown(10) * share(10) * LB * SURFACE[id]) < 1e-9 * area);
  }
  // The thin deciduous larch carries less needle weight than Douglas-fir but more area (Brown sampled after the new
  // foliage, the larch in leaf; Berner and Law measured its fully expanded needles).
  const fir = { species: 'douglas-fir', dbh: 10 * IN, height: 15 },
    larch = { species: 'western-larch', dbh: 10 * IN, height: 15 };
  assert.ok(coniferFoliageWeight(larch) < 0.5 * coniferFoliageWeight(fir));
  assert.ok(coniferNeedleArea(larch) > coniferNeedleArea(fir));
});

// A live crown's cone from its species' profile (docs: conifers.ts `profile` and `crownLightOf`): the branch reach at
// relative crown height z over the widest, (1 - z^q)^p, q blunter with age, an old crown's lowest 15 percent pulled in
// by up to 0.3; each branch reaches 0.85 to 1.0 of it (0.925 on the mean). The base is the widest mean reach in the
// cone's lowest sixth (from `bottom`, its height 2 V), the top the least-squares line through the mean reach at 64 even
// heights with that base held.
function expectedCone(id, form, bottom, V) {
  const s = species.CONIFER_SPECIES[id],
    old = Math.min(1, Math.max(0, (form.age - 40) / 160)),
    q = 1 + (s.oldTop - 1) * old,
    raw = (z) => (1 - Math.min(1, z) ** q) ** s.profile * (old > 0 ? 1 - 0.3 * old * Math.max(0, 1 - z / 0.15) : 1);
  let max = 0;
  for (let k = 0; k <= 64; k++) max = Math.max(max, raw(k / 64));
  const reach = (z) => (0.925 * raw(z)) / max,
    band = Math.max(0, Math.min(1, ((2 * V) / 6 - (form.crownBase - bottom)) / form.crownLength));
  let a = 0;
  for (let k = 0; k <= 64; k++) a = Math.max(a, Math.min(0.925, reach((k / 64) * band)));
  let sz = 0,
    szz = 0,
    szr = 0;
  for (let k = 0; k < 64; k++) {
    const z = (k + 0.5) / 64;
    sz += z;
    szz += z * z;
    szr += z * reach(z);
  }
  return { radius: (a * form.crownWidth) / 2, tip: Math.min(1, Math.max(0, (a + (szr - a * sz) / szz) / a)) };
}

// The densest crown over its form's cone (the crown width's and length's), m2 of needle surface a m3: the smallest
// measured trees', the 5 cm trees of the crown inventory (a smaller tree holds its 5 cm tree's density,
// test/conifer-alps.test.js), the densest of every tree species' (a Swiss stone pine's 9.1; the krummholz shrub has no
// 5 cm tree).
const densest = () =>
  Math.max(
    ...CONIFER_SPECIES_IDS.filter((id) => !species.CONIFER_SPECIES[id].krummholz).map((id) => {
      const f = coniferForm(id, { height: species.coniferHeight(id, 0.05) });
      return (
        (coniferFoliageWeight({ ...f, dbh: 0.05 }) * coniferNeedleSurface(id)) /
        ((Math.PI / 3) * (f.crownWidth / 2) ** 2 * f.crownLength)
      );
    }),
  );

test("a live conifer's cone holds its sprays and dims the sun by its genus's shoots and its own needle density", () => {
  const densities = new Set(),
    densest5 = densest();
  const gamma = {
    'western-white-pine': 1.65,
    'western-larch': 0.25 / 0.16,
    'western-red-cedar': 1,
    'douglas-fir': 1.65,
    'grand-fir': 6.2 / 3,
    // ICP Forests Manual XVII Annex II: Picea abies 1.6, 1.3 and 1.33; Pinus sylvestris 1.8, 1.7, 1.6, 1.75 and 1.7;
    // Abies alba 2.3; no larch.
    'norway-spruce': (1.6 + 1.3 + 1.33) / 3,
    'norway-spruce-high': (1.6 + 1.3 + 1.33) / 3,
    'european-larch': 0.25 / 0.16,
    'swiss-stone-pine': (1.8 + 1.7 + 1.6 + 1.75 + 1.7) / 5,
    'mountain-pine': (1.8 + 1.7 + 1.6 + 1.75 + 1.7) / 5,
    'silver-fir': 2.3,
  };
  for (const id of CONIFER_SPECIES_IDS) {
    assert.ok(Math.abs(species.CONIFER_SPECIES[id].shootClumping - gamma[id]) < 1e-4, `${id} gamma E`);
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const m = generateConiferMesh(id, { age }),
        { height, radius, extinction, density, shape, clump, tip } = m.crown,
        [R, V] = radius,
        p = m.canopy.positions;
      assert.equal(shape, 'cone');
      const star = 0.25 / species.CONIFER_SPECIES[id].shootClumping,
        volume = ((2 * Math.PI * V) / 3) * R * R * (1 + tip + tip * tip);
      assert.ok(Math.abs(density - coniferNeedleArea(m.form) / volume) < 1e-9 * density, `${id} ${age}: ${density}`);
      assert.ok(Math.abs(extinction - star * density) < 1e-12, `${id} ${age}: extinction ${extinction}`);
      // Between the open old crowns and the densest measured sapling's (m2 of needle surface a m3): over its form's cone
      // no tree is denser than the densest 5 cm tree (before, a larch sapling's and a stone pine's crowns extrapolated
      // past the inventory, 8.9 and 10.1 over their mesh cones then). The mesh's cone is at least the crown long (it
      // runs from the lowest spray outline, at or under the crown base, to the top) and a frustum of base R holds at
      // least the pointed cone's volume, so over it a crown is at most that over (R / half width)^2: its base is the
      // branches' mean reach, under the half width (KB-PROCEDURAL-ALPSCROWN1).
      const bound = densest5 * (m.form.crownWidth / 2 / R) ** 2;
      assert.ok(density > 0.5 && density < bound, `${id} ${age}: density ${density} against ${bound}`);
      densities.add(density);
      // The frustum's radius over its base's at y (-1 the base, 1 the top) is 1 - k (1 + y), k = (1 - tip) / 2.
      const k = (1 - tip) / 2;
      let inside = 0,
        bottom = Infinity,
        top = 0;
      for (let i = 0; i < p.length; i += 3) {
        const y = (p[i + 1] - height) / V;
        if (y >= -1 - 1e-9 && y <= 1 && Math.hypot(p[i], p[i + 2]) / R <= 1 - k * (1 + y) + 1e-9) inside++;
        bottom = Math.min(bottom, p[i + 1]);
        top = Math.max(top, p[i + 1]);
      }
      // The cone runs from the lowest spray outline to the top, fitted to the crown profile (blunter with age), so most
      // sprays are in: a pointed cone held under half of an old crown's. The near ring's fronds stand inside the
      // outlines (KB-PROCEDURAL-SHOOTSCALE1), so its lowest frond is at or a little above the cone's base.
      assert.ok(
        bottom > height - V - 1e-6 && bottom - (height - V) < 0.05 * V,
        `${id} ${age}: cone base ${height - V}, sprays ${bottom}`,
      );
      assert.ok(Math.abs(height + V - m.form.height) < 1e-6, `${id} ${age}: cone tip ${height + V}`);
      assert.ok(top <= m.form.height + 0.3, `${id} ${age}: sprays top ${top}`);
      assert.ok(inside / (p.length / 3) > 0.8, `${id} ${age}: ${inside} of ${p.length / 3} spray corners inside`);
      // The cone's base is the mean reach of the branches in its lowest band, never past them (KB-PROCEDURAL-ALPSCROWN1:
      // the least-squares line's own intercept, 1.01 to 1.15 of the half width, outreached every branch), and its top
      // the least-squares line through the branches' reach with that base held, from the species' crown profile.
      const half = m.form.crownWidth / 2,
        cone = expectedCone(id, m.form, height - V, V);
      assert.ok(R <= 0.925 * half + 1e-9, `${id} ${age}: radius ${R} for half width ${half}`);
      assert.ok(Math.abs(R - cone.radius) < 1e-9 * R, `${id} ${age}: radius ${R}, the branches' ${cone.radius}`);
      assert.ok(Math.abs(tip - cone.tip) < 1e-9, `${id} ${age}: tip ${tip}, the line's ${cone.tip}`);
      assert.ok(tip >= 0 && tip < 1, `${id} ${age}: tip ${tip}`);
      if (age === 'old')
        assert.ok(tip > generateConiferMesh(id, { age: 'pole' }).crown.tip, `${id}: an old crown is blunter`);
      assert.equal(clump, Math.max(0.05, m.form.whorlSpacing), `${id} ${age}: clump ${clump}`);
    }
  }
  // One density for every species and size was the bug: each crown now has its own (compared whole: to three decimals a
  // white pine pole, 3.56147, and a European larch pole, 3.56131, read as one).
  assert.equal(densities.size, CONIFER_SPECIES_IDS.length * 4);
  const levels = coniferLevels('douglas-fir', { age: 'pole' });
  assert.deepEqual(levels.crown, generateConiferMesh('douglas-fir', { age: 'pole' }).crown, 'the near mesh gives it');
  for (const condition of ['snag', 'burnt']) {
    assert.equal(generateConiferMesh('douglas-fir', { condition }).crown, undefined, `${condition}: no needles`);
    assert.equal(coniferLevels('douglas-fir', { condition }).crown, undefined);
  }
});

test("a near conifer's sprays face a side camera as often on the crown's left as on its right", () => {
  // KB-PROCEDURAL-SPRAYFACING1: the upright cross band stands along its branch, so either side may be its front; one
  // fixed side made the fronts face the branch's clockwise side, and seen from +z the left of the crown showed fronts
  // on 0.54 to 0.69 of its triangles and the right on 0.25 to 0.44 (a 0.22 to 0.29 gap in every species). Alternated
  // from spray to spray the two halves measure within 0.03.
  for (const id of CONIFER_SPECIES_IDS)
    for (const seed of [1, 2, 3]) {
      const { positions: p, indices: ix } = generateConiferMesh(id, { age: 'mature', detail: 2, seed }).canopy,
        front = [0, 0],
        all = [0, 0];
      for (let t = 0; t < ix.length; t += 3) {
        const a = ix[t] * 3,
          b = ix[t + 1] * 3,
          c = ix[t + 2] * 3,
          x = p[a] + p[b] + p[c];
        if (p[a + 2] + p[b + 2] + p[c + 2] <= 0) continue;
        const side = x < 0 ? 0 : 1,
          nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
        all[side]++;
        if (nz > 0) front[side]++;
      }
      const gap = Math.abs(front[0] / all[0] - front[1] / all[1]);
      assert.ok(gap < 0.06, `${id} seed ${seed}: front share left ${front[0] / all[0]}, right ${front[1] / all[1]}`);
    }
});

// KB-PROCEDURAL-CROWNGAP1: a lower detail merges several annual whorls into one. Spreading a merged whorl's sprays over
// the annual whorls it replaced (each at a random one's height) left single-pixel sky between them near the horizon:
// rail-still speckle 36.3 / 24.2 ppm early / mid against 29.0 / 10.2 with every spray at its whorl's height, the only
// form at or under main's 29.5 / 12.1. Each whorl's sprays start at its own height, merged or not.
test("a merged whorl's sprays stand at its own height, not spread over the whorls it replaced", () => {
  // The whorled species, whose sprays each start with a hub row on the stem (the cedar's spiral takes the same path).
  for (const id of ['douglas-fir', 'western-larch', 'grand-fir', 'western-white-pine']) {
    const middle = generateConiferMesh(id, { age: 'pole', detail: 1 }),
      near = generateConiferMesh(id, { age: 'old', detail: 2 }),
      // The hub rows (u = 0, from the stem's axis) stand at their spray's base, their edges cupped at most 0.3 of the
      // hub's half width (under 20 cm here) below it: each hub vertex lies at most 20 cm under one of the mesh's whorls.
      // Spread, a merged whorl put its sprays up to half its span of annual whorls away (tens of centimetres to metres).
      strays = (mesh) => {
        const p = mesh.canopy.positions,
          uv = mesh.canopy.uvs;
        let n = 0,
          off = 0;
        for (let k = 0; k < uv.length; k += 2) {
          // The cupped hub rows' edges, off the axis, stand at their whorl (the rows on the axis are their centres).
          if (uv[k] !== 0 || (p[(k / 2) * 3] === 0 && p[(k / 2) * 3 + 2] === 0)) continue;
          const y = p[(k / 2) * 3 + 1];
          n++;
          // Positions are float32: about 4 micrometres a step at 30 m.
          if (!mesh.whorls.some((h) => y <= h + 1e-3 && y >= h - 0.2)) off++;
        }
        assert.ok(n > 0, `${id}: no hub rows`);
        return off;
      },
      annual = Math.round(middle.form.age) - 1;
    assert.ok(annual > 2 * middle.whorls.length, `${id}: ${annual} annual whorls over ${middle.whorls.length}`);
    assert.equal(strays(middle), 0, `${id}: middle hub vertices off their whorls`);
    assert.equal(strays(near), 0, `${id} old near: hub vertices off their whorls`);
  }
});

test("a live conifer's levels carry its shoots' size, the near ring's end on screen", () => {
  // The sky between neighbouring shoots on the near fronds, in metres; none on a dead tree or without the cut-out.
  // KB-PROCEDURAL-SHOOTSCALE1: before, the near sprays' shoots were laid out in branch lengths, so the gap was about a
  // centimetre on a pole tree and wider on an older tree's longer sprays (this test asserted that). The fronds are now a
  // size in metres from the species' needles, so the gap is the same at every age whose count fits the near ring's
  // triangles: a Douglas-fir's 4.4 mm (one texel of the cut-out at the cap, over a 0.62 m frond).
  const sapling = coniferLevels('douglas-fir', { age: 'sapling' }),
    pole = coniferLevels('douglas-fir', { age: 'pole' });
  assert.ok(pole.shoot > 0.003 && pole.shoot < 0.006, `pole ${pole.shoot}`);
  assert.ok(Math.abs(sapling.shoot / pole.shoot - 1) < 0.01, `sapling ${sapling.shoot}, pole ${pole.shoot}`);
  assert.equal(coniferLevels('douglas-fir', { age: 'pole', condition: 'snag' }).shoot, undefined);
  assert.equal(coniferLevels('douglas-fir', { age: 'pole', cutout: false }).shoot, undefined);
});

test("a conifer's far cards name their normal map baked about each card, so the crown light bends the face drawn (KB-PROCEDURAL-BOARDSPEC1)", () => {
  // Measured 2026-11-30 on the GPU (tele3 frames over a meadow of pole Douglas-firs and grand firs, radius 250 against
  // 3,000, each debug output over a frame drawing 1): the far cards bent the near sprays' crown blend by their side-on
  // baked normals, so 55 percent of a far Douglas-fir's pixels shaded facing away (n . v -0.06 against the near
  // ring's 0.56). Named as baked, they read 0.58 (11.7 percent away).
  const levels = coniferLevels('douglas-fir', { age: 'pole' });
  assert.ok(levels.textures?.normal, 'the far cards carry a normal map');
  assert.deepEqual(levels.textures.bakedNormals, [false, false, true]);
  // The near and middle sprays keep the crown blend: only the far ring is named.
  assert.equal(coniferLevels('douglas-fir', { condition: 'burnt' }).textures?.bakedNormals, undefined);
});

test("far conifer cards keep the near crown's cover from every side: whole-crown cards blended by view (KB-PROCEDURAL-CONIFERDENSE1)", () => {
  // Measured 2026-11-30 on the GPU (tele3 over a meadow of pole Douglas-firs and grand firs, about 150 m off): the far
  // cards covered 1.89 times the near ring's pixels and drew the crown's inside solid, every card carrying the whole
  // crown at full alpha. Three wedge cards (each the needles within 30 degrees of its plane) then held 0.71 to 0.98 of the
  // near crown's cover over views 0 to 60 degrees: the card seen edge on drew its wedge, the needles along the line of
  // sight, as a line. Now every card carries the whole crown and Scatter's `textures.blendCards` gives the two cards
  // nearest the view complementary shares of the pixels, linearly in angle (Jakulin 2000), each drawing its own alpha.
  // Seen orthographically, the near ring as drawn (its uvs into the image, alpha tested at 0.5 on level 0, all layers)
  // against the far cards as the shader draws them, over the crown's whole width and over its flanks (a tenth to three
  // tenths of the width). Blending every card's alpha as 1 - (1 - a)^w with shares |cos phi_i| / sum_j |cos phi_j|
  // kept the whole width (1.01 to 1.06) and thinned the flanks to 0.79 to 0.88 here and 0.54 on the GPU, whose filtered
  // alpha reads lower than the mean of the blended texels.
  const L = coniferLevels('douglas-fir', { age: 'pole' }),
    img = L.textures.baseColor,
    N = L.textures.blendCards?.[2],
    G = 384,
    H = 768;
  assert.deepEqual(L.textures.alphaCoverage, [true, true, true]);
  assert.deepEqual(L.textures.blendCards, [0, 0, 4]);
  let R = 0,
    top = 0;
  for (const g of [L.trunk[0], L.canopy[0]])
    for (let k = 0; k < g.positions.length; k += 3) {
      R = Math.max(R, Math.hypot(g.positions[k], g.positions[k + 2]));
      top = Math.max(top, g.positions[k + 1]);
    }
  const alphaAt = (u, v) =>
    img.data[
      (Math.min(img.height - 1, Math.floor(v * img.height)) * img.width +
        Math.min(img.width - 1, Math.floor(u * img.width))) *
        4 +
        3
    ] / 255;
  const draw = (parts, th, soft) => {
    const c = Math.cos(th),
      s = Math.sin(th),
      open = new Float32Array(G * H).fill(1);
    for (const [g, uv] of parts) {
      const P = g.positions,
        I = g.indices,
        Nm = g.normals;
      for (let t = 0; t < I.length; t += 3) {
        const X = [],
          Y = [];
        for (let j = 0; j < 3; j++) {
          const v = I[t + j];
          X.push(((P[v * 3] * c + P[v * 3 + 2] * s) / (2 * R) + 0.5) * G);
          Y.push((1 - P[v * 3 + 1] / top) * H);
        }
        const area = (X[1] - X[0]) * (Y[2] - Y[0]) - (Y[1] - Y[0]) * (X[2] - X[0]);
        if (Math.abs(area) < 1e-9) continue;
        // The card's share toward a viewer along (-s, 0, c), its normal at phi about the axis, as scatterCardWeight.
        const w = soft
          ? Math.max(
              0,
              1 -
                (Math.acos(Math.min(1, Math.abs(Math.cos(Math.atan2(Nm[I[t] * 3], Nm[I[t] * 3 + 2]) + th)))) * N) /
                  Math.PI,
            )
          : 1;
        for (let y = Math.max(0, Math.floor(Math.min(...Y))); y <= Math.min(H - 1, Math.ceil(Math.max(...Y))); y++)
          for (let x = Math.max(0, Math.floor(Math.min(...X))); x <= Math.min(G - 1, Math.ceil(Math.max(...X))); x++) {
            const px = x + 0.5,
              py = y + 0.5,
              w0 = ((X[1] - px) * (Y[2] - py) - (Y[1] - py) * (X[2] - px)) / area,
              w1 = ((X[2] - px) * (Y[0] - py) - (Y[2] - py) * (X[0] - px)) / area,
              w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            let a = 1;
            if (uv) {
              const [p, q, r] = [I[t], I[t + 1], I[t + 2]];
              a = alphaAt(
                w0 * uv[p * 2] + w1 * uv[q * 2] + w2 * uv[r * 2],
                w0 * uv[p * 2 + 1] + w1 * uv[q * 2 + 1] + w2 * uv[r * 2 + 1],
              );
            }
            const o = y * G + x;
            open[o] = soft ? Math.max(0, open[o] - w * a) : a >= 0.5 ? 0 : open[o];
          }
      }
    }
    const band = (x0, x1) => {
      let sum = 0,
        n = 0;
      for (let y = Math.ceil(H * 0.15); y < H * 0.7; y++)
        for (let x = Math.floor(x0 * G); x < x1 * G; x++) (sum += 1 - open[y * G + x]), n++;
      return sum / n;
    };
    return [band(0, 1), band(0.1, 0.3)];
  };
  const near = draw([[L.trunk[0]], [L.canopy[0], L.textures.uvs[0]]], 0, false);
  // Measured: whole width 0.94 to 1.01, flanks 0.79 to 1.01 (three whole cards: 0.88 and 0.63 at 30 degrees).
  for (let d = 0; d <= 60; d += 10) {
    const far = draw([[L.canopy[2], L.textures.uvs[2]]], (d * Math.PI) / 180, true);
    for (const [k, low, high, part] of [
      [0, 0.92, 1.05, 'whole width'],
      [1, 0.76, 1.05, 'flank'],
    ])
      assert.ok(
        far[k] / near[k] > low && far[k] / near[k] < high,
        `view ${d} degrees, ${part}: far ${far[k].toFixed(3)} against near ${near[k].toFixed(3)}`,
      );
  }
});

test("a conifer bake's texel length is the spread of the needle normals it averages, as the broadleaf bake's (KB-PROCEDURAL-BOARDSPEC1)", () => {
  // Stored at unit length, a far conifer's cards lost the spread of the sprays under each texel, so Scatter's
  // bakedNormals widened neither their sky reflection nor their sun highlight (the alder's boards had mirrored 1.19
  // times the near crown's sky for the same reason).
  const imp = generateConiferImposter(generateConiferMesh('douglas-fir', { age: 'pole' }), { size: 256 }),
    n = imp.normal,
    lengths = [];
  assert.ok(n, 'a normal map');
  for (let y = 0; y < n.height; y++)
    for (let x = 0; x < n.width / 2; x++) {
      const q = (y * n.width + x) * 4;
      if (imp.image.data[q + 3] >= 128) lengths.push(Math.hypot(...[0, 1, 2].map((j) => n.data[q + j] / 127.5 - 1)));
    }
  const mean = lengths.reduce((a, c) => a + c, 0) / lengths.length;
  assert.ok(lengths.length > 100, `covered texels ${lengths.length}`);
  assert.ok(Math.max(...lengths) < 1.01, `longest texel ${Math.max(...lengths)}`);
  assert.ok(mean > 0.5 && mean < 0.97, `mean texel length ${mean}`);
  assert.ok(
    lengths.some((x) => x > 0.99),
    'a texel whose samples agree stays unit',
  );
  // The solid right half stays flat and unit.
  const q = ((n.height - 1) * n.width + n.width - 1) * 4;
  assert.ok(Math.abs(Math.hypot(...[0, 1, 2].map((j) => n.data[q + j] / 127.5 - 1)) - 1) < 0.01);
});

test('a conifer bake shades a needle seen from behind as the near ring does, its face blended with the way out (KB-PROCEDURAL-CONIFERBAKEBACK1)', () => {
  // One needle plate in the bake's card plane, its front away from the bake's viewer (+z), its stored normal the even
  // blend of that front and the way out of its mass (+x). Scatter's crownLight draws it with the face it shows (+z)
  // blended with the way out, the stored normal mirrored about the face: (1, 0, 1) / sqrt 2. Flipping the stored normal
  // gave (-1, 0, 1) / sqrt 2, into the mass, and the far cards' n . l fell to 0.41 where the near ring's is 0.61.
  const s = Math.SQRT1_2,
    plate = {
      positions: new Float32Array([-1, 1, 0, 1, 1, 0, -1, 3, 0, 1, 3, 0]),
      normals: new Float32Array([s, 0, -s, s, 0, -s, s, 0, -s, s, 0, -s]),
      uvs: new Float32Array(8),
      indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
    },
    trunk = {
      positions: new Float32Array([-0.05, 0, 0, 0.05, 0, 0, 0, 3, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array(6),
      indices: new Uint32Array([0, 1, 2]),
    },
    imp = generateConiferImposter({ trunk, canopy: plate }, { size: 64 }),
    n = imp.normal,
    W = n.width;
  // A texel of the plate clear of the trunk: x at 3/4 of the left half, y a quarter down from the top (y = 2.25).
  const q = (Math.floor(n.height / 4) * W + Math.floor((3 * W) / 8)) * 4,
    v = [0, 1, 2].map((j) => n.data[q + j] / 127.5 - 1);
  assert.ok(imp.image.data[q + 3] >= 128, 'the plate covers the texel');
  assert.ok(
    Math.abs(v[0] - s) < 0.03 && Math.abs(v[1]) < 0.03 && Math.abs(v[2] - s) < 0.03,
    `texel normal ${v.map((x) => x.toFixed(3))}`,
  );
});
