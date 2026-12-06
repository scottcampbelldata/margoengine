// The Central Alps conifers (@margoengine/procedural/conifers and /conifer-species): each built from a seed, its height
// and diameter held to the measured Swiss trees (Didion et al. 2024, test/fixtures/swiss-trees.json), its crown to the
// Buchacher and Ledermann 2020 equations typed here again from their Table 3, the larch by season, the mountain pine as
// krummholz, and a dense crown's fronds bounded (KB-PROCEDURAL-FRONDSATURATE1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ALPS_CONIFER_IDS,
  CONIFER_SPECIES,
  coniferFoliageWeight,
  coniferForm,
  coniferHeight,
  coniferHeightAt,
  coniferLevels,
  coniferNeedleArea,
  coniferNeedleSurface,
  coniferSeasonLeaf,
  generateConiferMesh,
  parseConiferKey,
} from '../dist/conifers.js';

const swiss = JSON.parse(await readFile(new URL('./fixtures/swiss-trees.json', import.meta.url), 'utf8')).species;

// Buchacher and Ledermann 2020, Table 3: ln CW from DBH (cm), H/D (cm over cm), CR and ELEV (hm). Spruce in a pure
// spruce stand (sqrt PS_1 = 1); every region, slope and other mixture term 0.
const BUCHACHER = {
  spruce: (d, hd, cr, e) =>
    0.052386 +
    0.486831 * Math.log(d) -
    0.0031566 * hd +
    0.6153011 * cr -
    0.2123078 * cr * cr +
    0.0003257 * e * d -
    0.0014439 * e * e -
    0.0000151 * e * e * d -
    0.1657646 +
    0.0112108 * e,
  larch: (d, hd, cr, e) =>
    -0.4307885 +
    0.6384635 * Math.log(d) -
    0.0000207 * hd * hd +
    0.0987259 * Math.log(cr) +
    0.046124 * e -
    0.0023145 * e * e,
  fir: (d, hd, cr, e) => 1.4180761 + 0.4629727 * Math.log(d) - 0.2695577 * Math.log(hd) - 0.0012659 * e * e,
  other: (d, hd, cr, e) => -0.8317729 + 0.8211466 * Math.log(d) + 0.1951676 * Math.log(cr) - 0.0275227 * e,
};
const MODEL = {
  'norway-spruce': 'spruce',
  'norway-spruce-high': 'spruce',
  'european-larch': 'larch',
  'swiss-stone-pine': 'other',
  'silver-fir': 'fir',
};

test('each Alps conifer builds the same mesh from the same seed and another from another seed', () => {
  assert.deepEqual(ALPS_CONIFER_IDS, [
    'norway-spruce',
    'norway-spruce-high',
    'european-larch',
    'swiss-stone-pine',
    'mountain-pine',
    'silver-fir',
  ]);
  for (const sp of ALPS_CONIFER_IDS) {
    const a = generateConiferMesh(sp, { age: 'pole', seed: 7, detail: 1 }),
      b = generateConiferMesh(sp, { age: 'pole', seed: 7, detail: 1 }),
      c = generateConiferMesh(sp, { age: 'pole', seed: 8, detail: 1 });
    assert.deepEqual(a.canopy.positions, b.canopy.positions, sp);
    assert.deepEqual(a.trunk.positions, b.trunk.positions, sp);
    assert.notDeepEqual(a.canopy.positions, c.canopy.positions, sp);
    assert.deepEqual(parseConiferKey(`procedural:${sp}/old`), { species: sp, age: 'old', condition: 'live' });
  }
});

test('height follows the measured Swiss trees: diameter classes and dominant height by age', () => {
  for (const sp of ALPS_CONIFER_IDS) {
    // Tree-weighted mean deviation of the Wykoff curve from each diameter class's median height: within 8 percent for
    // the samples of over 1,000 trees, 15 for the high spruce (746), Swiss stone pine (224) and mountain pine (103),
    // whose trees scatter 11 to 14 percent about their curves (median relative error).
    let dev = 0,
      trees = 0;
    for (const [lo, hi, n, h] of swiss[sp].heightByDbh) {
      const at = coniferHeight(sp, (lo + hi) / 200);
      dev += n * Math.abs(at / h - 1);
      trees += n;
      // Each class of 50 trees or more within 20 percent; 30 for the Swiss stone pine, whose 224 trees jump from 7.9 m
      // at 10 to 20 cm to 17.4 m at 20 to 30 cm.
      if (n >= 50)
        assert.ok(
          Math.abs(at / h - 1) < (sp === 'swiss-stone-pine' ? 0.3 : 0.2),
          `${sp} ${lo}-${hi} cm: ${at.toFixed(1)} m vs ${h} m`,
        );
    }
    assert.ok(
      dev / trees < (swiss[sp].trees < 1000 ? 0.15 : 0.08),
      `${sp}: height-diameter off ${((100 * dev) / trees).toFixed(1)} percent`,
    );
  }
  // Dominant height (75th percentile of 10-year age classes of 30 trees or more) within 12 percent on the tree-weighted
  // mean. The Swiss stone pine's sample holds three such classes and the mountain pine's are upright trees, not the shrub.
  for (const sp of ['norway-spruce', 'norway-spruce-high', 'european-larch', 'silver-fir']) {
    let dev = 0,
      trees = 0;
    for (const [age, h, n] of swiss[sp].heightByAge)
      if (n >= 30) {
        dev += n * Math.abs(coniferHeightAt(sp, age) / h - 1);
        trees += n;
      }
    assert.ok(dev / trees < 0.12, `${sp}: dominant height off ${((100 * dev) / trees).toFixed(1)} percent`);
  }
  // The high-elevation spruce grows slower and stays lower than the montane one.
  for (const age of [40, 100, 250])
    assert.ok(coniferHeightAt('norway-spruce-high', age) < 0.7 * coniferHeightAt('norway-spruce', age));
});

test('crown width is Buchacher and Ledermann 2020 at the tree elevation, narrower higher up', () => {
  for (const [sp, model] of Object.entries(MODEL))
    for (const age of ['pole', 'mature', 'old'])
      for (const elevation of [900, 1500, 2100]) {
        const f = coniferForm(sp, { age, elevation }),
          d = f.dbh * 100,
          want = Math.exp(BUCHACHER[model](d, (f.height * 100) / d, f.crownRatio, elevation / 100));
        assert.ok(Math.abs(f.crownWidth / want - 1) < 1e-9, `${sp} ${age} ${elevation} m: ${f.crownWidth} vs ${want}`);
        assert.equal(f.elevation, elevation);
      }
  // The species' own elevation by default; a spruce at the tree line is narrower than in the montane forest.
  assert.equal(coniferForm('norway-spruce').elevation, CONIFER_SPECIES['norway-spruce'].elevation);
  const low = coniferForm('norway-spruce', { age: 'mature', elevation: 900 }),
    high = coniferForm('norway-spruce', { age: 'mature', elevation: 1900 });
  assert.ok(high.crownWidth < 0.85 * low.crownWidth, `${high.crownWidth} vs ${low.crownWidth}`);
  // The narrow high form: a smaller crown on a slenderer, lower tree, branches to the ground.
  const form = coniferForm('norway-spruce-high', { age: 'mature' }),
    montane = coniferForm('norway-spruce', { age: 'mature' });
  assert.ok(form.crownWidth / form.height > 0.15 && form.crownRatio > montane.crownRatio);
  assert.throws(() => coniferForm('norway-spruce', { elevation: 4000 }), RangeError);
  // Below the inventory's 5 cm a crown scales with height.
  const s1 = coniferForm('silver-fir', { height: 2 }),
    s2 = coniferForm('silver-fir', { height: 3 });
  assert.ok(Math.abs(s2.crownWidth / s1.crownWidth - 1.5) < 1e-9);
});

test('the larch greens in spring, darkens in summer, turns gold in autumn and stands bare in winter', () => {
  const summer = coniferSeasonLeaf('european-larch', 'summer'),
    spring = coniferSeasonLeaf('european-larch', 'spring'),
    autumn = coniferSeasonLeaf('european-larch', 'autumn'),
    winter = coniferSeasonLeaf('european-larch', 'winter');
  assert.deepEqual(summer.albedo, CONIFER_SPECIES['european-larch'].needles);
  assert.ok(spring.albedo[1] > summer.albedo[1] * 1.3, 'spring is lighter green');
  assert.ok(autumn.albedo[0] > autumn.albedo[1] && autumn.albedo[1] > autumn.albedo[2] * 4, 'autumn is gold');
  assert.equal(winter.transmittance, undefined);
  assert.ok(winter.foliage < 0.5 && summer.foliage === 1);
  const mesh = (season) => generateConiferMesh('european-larch', { age: 'mature', season, seed: 2, detail: 1 }),
    s = mesh('summer'),
    a = mesh('autumn'),
    w = mesh('winter');
  assert.deepEqual(a.needles, autumn.albedo);
  assert.equal(w.form.season, 'winter');
  // A winter crown carries a quarter of its summer foliage: its sprays narrower, its needle area a quarter.
  const area = (g) => {
    let sum = 0;
    const p = g.positions,
      I = g.indices;
    for (let t = 0; t < I.length; t += 3) {
      const [i, j, k] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3],
        e = [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]],
        f = [p[k] - p[i], p[k + 1] - p[i + 1], p[k + 2] - p[i + 2]];
      sum += Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2;
    }
    return sum;
  };
  assert.ok(area(w.canopy) < 0.7 * area(s.canopy), `winter ${area(w.canopy)} vs summer ${area(s.canopy)}`);
  assert.ok(Math.abs(coniferNeedleArea(w.form) / coniferNeedleArea(s.form) - 0.25) < 1e-9);
  // The imposter bakes the season's colour: gold in autumn.
  const mean = (lv) => {
    const d = lv.textures.baseColor.data,
      c = [0, 0, 0];
    let n = 0;
    for (let k = 0; k < d.length; k += 4)
      if (d[k + 3] > 200) {
        for (let i = 0; i < 3; i++) c[i] += d[k + i];
        n++;
      }
    return c.map((v) => v / n);
  };
  const gold = mean(coniferLevels('european-larch', { age: 'pole', season: 'autumn', imposterSize: 64 })),
    green = mean(coniferLevels('european-larch', { age: 'pole', season: 'summer', imposterSize: 64 }));
  assert.ok(gold[0] > gold[1] && green[1] > green[0], `autumn ${gold}, summer ${green}`);
  // An evergreen ignores the season.
  assert.deepEqual(
    generateConiferMesh('norway-spruce', { age: 'pole', season: 'winter', detail: 1 }).canopy.positions,
    generateConiferMesh('norway-spruce', { age: 'pole', detail: 1 }).canopy.positions,
  );
  assert.throws(() => coniferSeasonLeaf('european-larch', 'monsoon'), RangeError);
});

test('the mountain pine is krummholz: wider than tall, limbs on the ground turning up, nothing below it', () => {
  for (const age of ['sapling', 'mature', 'old']) {
    const mesh = generateConiferMesh('mountain-pine', { age, seed: 4 }),
      f = mesh.form;
    // A shrub 1 to 3 (5) m tall (Earle), its crown 2.2 times as wide.
    assert.ok(f.height >= 1.5 && f.height <= 3.5, `${age}: ${f.height} m`);
    assert.ok(Math.abs(f.crownWidth / f.height - 2.2) < 1e-9);
    let low = Infinity,
      reach = 0;
    for (const g of [mesh.canopy, mesh.trunk])
      for (let k = 0; k < g.positions.length; k += 3) {
        low = Math.min(low, g.positions[k + 1]);
        reach = Math.max(reach, Math.hypot(g.positions[k], g.positions[k + 2]));
      }
    assert.ok(low >= -0.05, `${age}: lowest point ${low}`);
    assert.ok(2 * reach > 1.5 * f.height, `${age}: spread ${2 * reach} m for ${f.height} m`);
  }
  // Its needles fill its crown as densely as a mature Swiss stone pine's.
  const pine = coniferForm('swiss-stone-pine', { age: 'mature' }),
    shrub = coniferForm('mountain-pine', { age: 'mature' }),
    cone = (Math.PI / 3) * (pine.crownWidth / 2) ** 2 * pine.crownLength,
    dome = (Math.PI * shrub.crownWidth ** 2 * shrub.height) / 6;
  assert.ok(Math.abs(coniferNeedleArea(shrub) / dome / (coniferNeedleArea(pine) / cone) - 1) < 1e-9);
});

// KB-PROCEDURAL-FRONDSATURATE1: a crown denser than its spray outlines can close (an old Norway spruce: Beer's gap
// 0.08, the outlines' about 0.12) tripled its fronds to 81 times Beer's count and kept them all, 2.4 million fronds
// (or overflowed the build's arrays); its middle ring grew boughs to 41 m, kept none and the next size was NaN.
test('a crown its outlines cannot close stops at saturation, and its middle ring stays near the near ring', () => {
  const old = coniferLevels('norway-spruce', { age: 'old', seed: 1 });
  assert.ok(old.sprays.fronds < 300000, `${old.sprays.fronds} fronds`);
  assert.ok(old.sprays.gap[0] < 0.14, `near gap ${old.sprays.gap[0]}`);
  assert.ok(Math.abs(old.sprays.gap[1] - old.sprays.gap[0]) < 0.05, `middle ${old.sprays.gap[1]}`);
  const mature = coniferLevels('norway-spruce', { age: 'mature', seed: 3 });
  assert.ok(Math.abs(mature.sprays.gap[1] - mature.sprays.gap[0]) < 0.05, `middle ${mature.sprays.gap}`);
  const mid = (mature.canopy[1].indices.length + mature.trunk[1].indices.length) / 3;
  assert.ok(mid > 1000 && mid <= 2000, `middle ring ${mid} triangles`);
});

// Forrester et al. 2017, Table A.5, typed again: equation 5 (d.b.h. in cm and age) for spruce, pines and the conifers
// equation for fir, equation 3 for larch; kg of dry needles.
test('needle weight is the Forrester et al. 2017 equation of its species at its diameter and age', () => {
  const eq5 = (b0, b, c, cf) => (d, age) => cf * Math.exp(b0 + b * Math.log(d) + c * Math.log(age)),
    want = {
      'norway-spruce': [eq5(-1.3741, 2.0258, -0.4916, 1.03874922140454), [17, 131]],
      'swiss-stone-pine': [eq5(-3.063, 1.849, -0.2065, 1.0310593500733), [12, 165]],
      'silver-fir': [eq5(-2.1641, 2.1126, -0.504, 1.02657376369801), [7.6, 262]],
      'european-larch': [(d) => 0.956852217638524 * Math.exp(-3.8849 + 1.7502 * Math.log(d)), [1, 1000]],
    };
  for (const [sp, [f, [young, old]]] of Object.entries(want))
    for (const d of [5, 20, 45])
      for (const age of [30, 90, 400]) {
        const kg = coniferFoliageWeight({ species: sp, dbh: d / 100, height: 20, age }),
          expect = f(d, Math.min(old, Math.max(young, age)));
        assert.ok(Math.abs(kg / expect - 1) < 1e-9, `${sp} ${d} cm ${age} y: ${kg} vs ${expect}`);
      }
  // An older spruce of the same diameter carries fewer needles.
  assert.ok(
    coniferFoliageWeight({ species: 'norway-spruce', dbh: 0.5, height: 30, age: 120 }) <
      coniferFoliageWeight({ species: 'norway-spruce', dbh: 0.5, height: 30, age: 40 }),
  );
});

// KB-PROCEDURAL-ALPSCROWN1: below the crown inventory's 5 cm the crown scaled with height while the needles followed
// Forrester's power law in d.b.h., so a 2 to 4 cm sapling's cone held up to 1.5 times the 5 cm tree's needle density
// (a larch sapling 8.9 m2 a m3, a Swiss stone pine's 10.1). Below 5 cm the tree is the 5 cm tree scaled (Pretzsch and
// Dieler 2012's constant scaling), crown and needles together: the needle area a cubic metre is the 5 cm tree's.
test('a tree below the 5 cm crown inventory holds the 5 cm tree needle density', () => {
  const cone = (f) => (Math.PI / 3) * (f.crownWidth / 2) ** 2 * f.crownLength;
  for (const sp of ALPS_CONIFER_IDS.filter((id) => !CONIFER_SPECIES[id].krummholz)) {
    const h5 = coniferHeight(sp, 0.05),
      at5 = coniferForm(sp, { height: h5 }),
      edge = (coniferFoliageWeight({ ...at5, dbh: 0.05 }) * coniferNeedleSurface(sp)) / cone(at5);
    for (const height of [1.6, 2.2, 0.5 * (1.6 + h5), h5 - 0.05]) {
      const f = coniferForm(sp, { height });
      assert.ok(f.dbh < 0.05, `${sp} ${height} m: ${f.dbh}`);
      assert.ok(
        Math.abs(coniferNeedleArea(f) / cone(f) / edge - 1) < 1e-6,
        `${sp} ${height} m: ${coniferNeedleArea(f) / cone(f)} vs ${edge}`,
      );
    }
    // Continuous through 5 cm: just above it the measured needles give the same density to within the step.
    const above = coniferForm(sp, { height: h5 + 0.05 });
    assert.ok(
      Math.abs(coniferNeedleArea(above) / cone(above) / edge - 1) < 0.03,
      `${sp}: ${coniferNeedleArea(above) / cone(above)} vs ${edge}`,
    );
  }
  // The two saplings that broke the needle density bound (8.9 and 10.1 a m3 of their mesh cones, then 1.01 to 1.15 of
  // the half width at the base) now hold their 5 cm tree's over the form's cone.
  for (const sp of ['european-larch', 'swiss-stone-pine']) {
    const f = generateConiferMesh(sp, { age: 'sapling' }).form,
      h5 = coniferHeight(sp, 0.05),
      at5 = coniferForm(sp, { height: h5 }),
      edge = (coniferFoliageWeight({ ...at5, dbh: 0.05 }) * coniferNeedleSurface(sp)) / cone(at5);
    assert.ok(f.dbh < 0.05, `${sp}: ${f.dbh}`);
    assert.ok(
      Math.abs(coniferNeedleArea(f) / cone(f) / edge - 1) < 1e-6,
      `${sp}: ${coniferNeedleArea(f) / cone(f)} vs ${edge}`,
    );
  }
});

// KB-PROCEDURAL-ALPSCROWN1: no whorl stood below breast height (the growth curve starts there), so a 2.3 m Swiss stone
// pine sapling's lower crown was empty, and Beer's frond count took the species' full frond size on branches shorter
// than it: the near ring left 0.95 open against Beer's 0.57.
test('a slow mountain sapling grows whorls below breast height and its fronds meet the crown gap', () => {
  const mesh = generateConiferMesh('swiss-stone-pine', { age: 'sapling' }),
    low = mesh.whorls.filter((h) => h > mesh.form.crownBase && h < 1.37);
  assert.ok(low.length >= 5, `${low.length} whorls under 1.37 m`);
  for (const species of ['swiss-stone-pine', 'european-larch', 'norway-spruce-high', 'mountain-pine']) {
    const { beer, gap } = coniferLevels(species, { age: 'sapling' }).sprays;
    assert.ok(Math.abs(gap[0] - beer) < 0.02, `${species}: near gap ${gap[0]} against ${beer}`);
  }
});
