// Temperate broadleaves (@margoengine/procedural/broadleaves and /broadleaf-species), KB-PROCEDURAL-OAKBLOB1: the
// generated oak has limbs, leaf clusters and sky through its crown, where the old lobe mesh (generateTreeMesh
// 'broadleaf') was one closed green blob. Every bound is measured on the built mesh from orthographic views, with the
// crown width line written out here from Hemery's published table, so a mesh that drifts from its form fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BROADLEAF_SPECIES_IDS,
  broadleafCrownWidth,
  broadleafForm,
  broadleafLevels,
  generateBroadleafImposter,
  generateBroadleafMesh,
  parseBroadleafKey,
} from '../dist/broadleaves.js';
import * as species from '../dist/broadleaf-species.js';
import { generateTreeMesh } from '../dist/index.js';
import { AZIMUTHS, crownMeasures, view } from './fixtures/crown-view.js';

const extentOf = (f) => Math.max(f.height / 2, f.crownWidth / 2) * 1.05;
const partsOf = (m) => [{ geometry: m.trunk }, { geometry: m.canopy, atlas: m.atlas }];
const triangles = (...g) => g.reduce((s, x) => s + x.indices.length / 3, 0);

test('crown width follows the Hemery table of open-grown trees', () => {
  // https://gabrielhemery.com/blog/2011/06/15/how-big-will-this-tree-grow/ : crown diameter (m) at 0.1 and 0.7 m dbh.
  const table = {
    'english-oak': [2.5, 13.14],
    'european-beech': [2.52, 11.96],
  };
  for (const [sp, [small, large]] of Object.entries(table)) {
    assert.ok(Math.abs(broadleafCrownWidth(sp, 0.1) - small) < 0.02, `${sp} at 0.1 m`);
    assert.ok(Math.abs(broadleafCrownWidth(sp, 0.7) - large) < 0.02, `${sp} at 0.7 m`);
  }
  for (const sp of BROADLEAF_SPECIES_IDS)
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const f = broadleafForm(sp, { age });
      assert.ok(Math.abs(f.crownWidth - broadleafCrownWidth(sp, f.dbh, f.open)) < 1e-9);
      assert.ok(f.crownBase > 1 && f.crownBase < f.height * 0.5, `${sp} ${age}: crown base ${f.crownBase}`);
    }
});

// The old lobe crown measured the same way (8 azimuths by elevations 0, 10 and 30 degrees, mean of the views): hull gap
// 0.151, inner transparency 0.026 and bark 0.013 of the crown pixels. Closed lobes: it fails every bar of the next test,
// which is the defect.
const oldCrown = () => {
  const old = generateTreeMesh('broadleaf');
  let top = 0,
    base = Infinity,
    reach = 0;
  for (const g of [old.trunk, old.canopy])
    for (let k = 0; k < g.positions.length; k += 3) {
      top = Math.max(top, g.positions[k + 1]);
      reach = Math.max(reach, Math.hypot(g.positions[k], g.positions[k + 2]));
    }
  for (let k = 1; k < old.canopy.positions.length; k += 3) base = Math.min(base, old.canopy.positions[k]);
  return crownMeasures(
    [{ geometry: old.trunk }, { geometry: old.canopy, leaf: true }],
    Math.max(top / 2, reach) * 1.05,
    top / 2,
    base,
  );
};

// The photo band: five open-grown English oaks on Wikimedia Commons ("Category:Solitary Quercus robur"), each crown
// cropped, scaled to 400 px across (this view's cells), split leaf from sky by Otsu on the blue channel and measured
// with the same hull and 0.8-hull maths, rows below the crown base cut. Hull gap, then inner transparency:
// "Eiche bei Graditz, a.jpg" 0.100, 0.005; "Mehlinger Heide 1 (Hans Buch).jpg" 0.119, 0.041; "Stileiche Naturdenkmal
// Bindsachsen.jpg" 0.190, 0.081; "Quercus robur - alone tree.jpg" (upper crown) 0.181, 0.090; "20161005Quercus
// robur2.jpg" 0.181, 0.073. So gap 0.10 to 0.19 and inner up to 0.09; the bars are 0.10 to 0.20 and at most 0.10.
test('an oak crown has the sky inside its hull that photographed open-grown oaks have, and shows its limbs', () => {
  for (const seed of [1, 2, 3]) {
    const m = generateBroadleafMesh('english-oak', { seed }),
      c = crownMeasures(partsOf(m), extentOf(m.form), m.form.height / 2, m.form.crownBase);
    // Sky inside the silhouette's convex hull, and inside that hull shrunk to 0.8.
    assert.ok(c.gap >= 0.1 && c.gap <= 0.2, `seed ${seed}: hull gap ${c.gap}`);
    assert.ok(c.inner <= 0.1, `seed ${seed}: inner transparency ${c.inner}`);
    assert.ok(c.bark >= 0.02, `seed ${seed}: bark share ${c.bark}`);
  }
  // The old lobe crown's sky (0.151, 0.026) sits inside the photo band; it fails on its hidden limbs.
  const old = oldCrown();
  assert.ok(old.bark < 0.02, `old bark share ${old.bark}`);
});

test('a mature open-grown oak is wider than it is tall (Bean) and as wide as free-standing crowns (Coombes et al.)', () => {
  // Bean, Trees and Shrubs Hardy in the British Isles, Quercus robur: in open ground a crown wider than the tree is high,
  // 60 to 80 ft (18.3 to 24.4 m) fully grown, 100 ft or more close together. Coombes, Martin and Slater 2019: crown
  // diameter 24 to 27 times dbh in free-standing trees.
  const open = broadleafForm('english-oak', { open: 1, age: 'old' }),
    meadow = broadleafForm('english-oak'),
    forest = broadleafForm('english-oak', { open: 0, age: 'old' });
  assert.ok(open.height >= 18.3 && open.height <= 24.4, `open-grown old oak ${open.height} m`);
  assert.ok(forest.height > 26, `forest-grown old oak ${forest.height} m`);
  assert.ok(open.crownWidth / open.dbh >= 24 && open.crownWidth / open.dbh <= 27, `${open.crownWidth / open.dbh}`);
  assert.ok(meadow.crownWidth > meadow.height, `meadow oak ${meadow.crownWidth} m wide, ${meadow.height} m tall`);
  assert.ok(meadow.crownWidth > 1.3 * meadow.crownLength, `crown ${meadow.crownWidth} by ${meadow.crownLength} m`);
  // Hemery's line stays the default of broadleafCrownWidth and the forest end of the form.
  assert.ok(Math.abs(forest.crownWidth - broadleafCrownWidth('english-oak', forest.dbh)) < 1e-9);
  assert.ok(Math.abs(species.broadleafHeightAt('english-oak', 300) - forest.height) < 1e-9);
  assert.throws(() => broadleafForm('english-oak', { open: 1, height: 22 }), RangeError);
});

test('an oak forks into 4 to 7 limbs that stay single and thick to half the crown radius', () => {
  const counts = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const m = generateBroadleafMesh('english-oak', { seed }),
      sk = m.skeleton,
      half = m.form.crownWidth / 4,
      rho = (i) => Math.hypot(sk.positions[i * 3], sk.positions[i * 3 + 2]),
      // The limb a node belongs to: the ancestor whose parent is on the trunk.
      limbOf = (i) => {
        while (sk.levels[sk.parents[i]] !== 0) i = sk.parents[i];
        return i;
      },
      crossing = new Set();
    for (let i = 1; i < sk.parents.length; i++) {
      const p = sk.parents[i];
      // Branches over 4 cm radius crossing the cylinder at half the crown radius, outward.
      if ((sk.radii[i] + sk.radii[p]) / 2 > 0.04 && rho(p) < half && rho(i) >= half && sk.levels[i] >= 1)
        crossing.add(limbOf(i));
    }
    assert.ok(m.limbs >= 4 && m.limbs <= 7, `seed ${seed}: ${m.limbs} limbs`);
    assert.equal(crossing.size, m.limbs, `seed ${seed}: ${crossing.size} limbs cross the cylinder`);
    counts.add(m.limbs);
  }
  assert.ok(counts.size >= 3, 'the seeds give different limb counts');
});

test('radii follow the pipe model at every fork, and the stem has its diameter at breast height', () => {
  for (const sp of BROADLEAF_SPECIES_IDS)
    for (const age of ['pole', 'mature', 'old']) {
      const m = generateBroadleafMesh(sp, { age }),
        sk = m.skeleton,
        n = sk.parents.length,
        sum = new Float64Array(n),
        kids = new Int32Array(n);
      for (let i = 1; i < n; i++) {
        sum[sk.parents[i]] += sk.radii[i] ** 2.4;
        kids[sk.parents[i]]++;
      }
      let forks = 0;
      for (let i = 0; i < n; i++)
        if (kids[i] > 1 && sk.radii[i] > 0.02) {
          forks++;
          // r^n of the parent is the sum of its children's (n 2.4), within the small extra each section adds.
          assert.ok(Math.abs(sk.radii[i] ** 2.4 / sum[i] - 1) < 0.02, `${sp} ${age}: fork ${i}`);
        }
      assert.ok(forks > 10, `${sp} ${age}: ${forks} forks`);
      let breast = -1;
      for (let i = 0; i < n && (i === 0 || sk.levels[i] === 0); i++)
        if (Math.abs(sk.positions[i * 3 + 1] - 1.37) < 1e-6) breast = i;
      assert.ok(breast >= 0, `${sp} ${age}: a node at breast height`);
      assert.ok(Math.abs(2 * sk.radii[breast] - m.form.dbh) / m.form.dbh < 0.01, `${sp} ${age}: stem diameter`);
      // Orders only rise toward the twigs.
      for (let i = 1; i < n; i++) assert.ok(sk.levels[i] >= sk.levels[sk.parents[i]]);
    }
});

test('the built crown is the Hemery width, and the leaf area is a closed canopy leaf area index', () => {
  for (const seed of [1, 2, 3]) {
    const m = generateBroadleafMesh('english-oak', { seed }),
      f = m.form,
      ext = extentOf(f);
    let width = 0;
    for (const az of AZIMUTHS) {
      const image = view(partsOf(m), az, 0, ext, f.height / 2),
        cut = image.rowOf(f.crownBase);
      let lo = image.W,
        hi = -1;
      for (let y = 0; y < Math.min(cut, image.H); y++)
        for (let x = 0; x < image.W; x++)
          if (image.kind[y * image.W + x]) {
            lo = Math.min(lo, x);
            hi = Math.max(hi, x);
          }
      width += ((hi - lo + 1) * ext) / 200;
    }
    width /= AZIMUTHS.length;
    assert.ok(
      Math.abs(width - f.crownWidth) / f.crownWidth < 0.1,
      `seed ${seed}: crown ${width} m vs Hemery ${f.crownWidth}`,
    );
    // Leaf area over the ground area under the crown: Breda 2003's 4 to 6 for closed temperate canopies.
    const lai = m.leafArea / (Math.PI * (f.crownWidth / 2) ** 2);
    assert.ok(lai >= 4 && lai <= 6, `seed ${seed}: leaf area index ${lai}`);
    let top = 0;
    for (const g of [m.trunk, m.canopy])
      for (let k = 1; k < g.positions.length; k += 3) top = Math.max(top, g.positions[k]);
    assert.ok(Math.abs(top - f.height) < f.height * 0.08, `seed ${seed}: top ${top} vs ${f.height}`);
  }
});

// KB-SCATTER-LEAFBACKLIT1: the crown's own numbers for the sun's beam through it, which Scatter's crownLight takes.
test("a leafed crown's envelope holds its cards, and its extinction is Beer-Lambert's of the cards' own leaf area", () => {
  for (const id of BROADLEAF_SPECIES_IDS)
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const m = generateBroadleafMesh(id, { age }),
        { height, radius, extinction } = m.crown,
        [R, V] = radius,
        p = m.canopy.positions;
      let inside = 0,
        top = 0,
        reach = 0;
      for (let i = 0; i < p.length; i += 3) {
        if ((p[i] ** 2 + p[i + 2] ** 2) / (R * R) + (p[i + 1] - height) ** 2 / (V * V) <= 1) inside++;
        top = Math.max(top, p[i + 1]);
        reach = Math.max(reach, Math.hypot(p[i], p[i + 2]));
      }
      // The envelope is the masses' bounds, widened to the cards where a young crown's sprays reach past them.
      assert.ok(inside / (p.length / 3) > 0.85, `${id} ${age}: ${inside} of ${p.length / 3} card corners inside`);
      assert.ok(height - V > 0, `${id} ${age}: the envelope stands on the ground`);
      assert.ok(Math.abs(height + V - top) < 0.1 * top, `${id} ${age}: envelope top ${height + V}, cards ${top}`);
      assert.ok(Math.abs(R - reach) < 0.15 * reach, `${id} ${age}: envelope radius ${R}, cards reach ${reach}`);
      // extinction = G x clumping x leaf area / envelope volume, G 0.5 (Ross), Nilson's clumping inside 0 and 1.
      const clumping = (extinction * ((4 / 3) * Math.PI * R * R * V)) / (0.5 * m.leafArea);
      assert.ok(clumping > 0.3 && clumping < 1, `${id} ${age}: clumping ${clumping}`);
      // Nilson's clumping is (1 - exp(-t)) / t of a mass's mean chord depth t, two thirds of its diameter's.
      const t = (2 / 3) * m.crown.mass;
      assert.ok(Math.abs((1 - Math.exp(-t)) / t - clumping) < 1e-9, `${id} ${age}: mass depth ${m.crown.mass}`);
      // The sunflecks' size: a mass's diameter, under the crown's radius.
      assert.ok(m.crown.clump > 0.05 * R && m.crown.clump < R, `${id} ${age}: clump ${m.crown.clump} in radius ${R}`);
    }
  const levels = broadleafLevels('english-oak', { age: 'pole' });
  assert.deepEqual(levels.crown, generateBroadleafMesh('english-oak', { age: 'pole' }).crown, 'one tree, one crown');
  assert.equal(generateBroadleafMesh('english-oak', { condition: 'bare' }).crown, undefined);
  assert.equal(broadleafLevels('english-oak', { condition: 'bare' }).crown, undefined, 'no leaves, no crown light');
});

test('leaves are drawn their measured size: from pole age a card spans its species spray (KB-PROCEDURAL-OAKBLOB1)', () => {
  // A card sized from the crown width (0.065 of it, to 1 m) drew an old oak's leaves 3.5 times their 11 cm: a crown of
  // few large leaves that read as smooth blobs from a field away. The atlas draws a leaf `leaf[0] / spray` of a tile.
  for (const sp of BROADLEAF_SPECIES_IDS)
    for (const age of ['pole', 'mature', 'old']) {
      const m = generateBroadleafMesh(sp, { age }),
        p = m.canopy.positions,
        sides = [];
      for (let o = 0; o + 12 <= p.length; o += 12)
        sides.push(
          Math.hypot(p[o] - p[o + 3], p[o + 1] - p[o + 4], p[o + 2] - p[o + 5]),
          Math.hypot(p[o + 3] - p[o + 6], p[o + 4] - p[o + 7], p[o + 5] - p[o + 8]),
        );
      sides.sort((a, b) => a - b);
      const median = sides[sides.length >> 1],
        { spray, leaf } = species.BROADLEAF_SPECIES[sp];
      // The spray (crossed cards are 0.85 of it), never larger: only a sapling's crown takes smaller cards.
      assert.ok(median <= spray * 1.02 && median >= spray * 0.9, `${sp} ${age}: cards ${median} m, a ${spray} m spray`);
      // A spray holds several leaves across: at most a third of the card is one leaf.
      assert.ok(leaf[0] / spray <= 1 / 3, `${sp}: a ${leaf[0]} m leaf on a ${spray} m spray`);
      // The leaf area still fits the near ring's budget with the wood.
      assert.ok(triangles(m.trunk, m.canopy) <= 30000, `${sp} ${age}: ${triangles(m.trunk, m.canopy)} near triangles`);
    }
});

test('every light row of the atlas draws the leaves at their species albedo (KB-PROCEDURAL-OAKBLOB1)', () => {
  // The rows scaled one spray by 1, 0.7 and 0.45 by the card's light in the crown, and the leaves' own shade ran 0.75
  // to 1.05: the english oak's leaves drew 0.074 green against their measured 0.11, then the renderer lit them again,
  // so a crown's sunlit side read dark. Albedo is the leaf's; the light is the renderer's.
  const lin = (c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  for (const sp of BROADLEAF_SPECIES_IDS) {
    const { width, height, data } = generateBroadleafMesh(sp).atlas,
      { leaves } = species.BROADLEAF_SPECIES[sp],
      rows = [];
    for (let row = 0; row < 3; row++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = (row * height) / 8; y < ((row + 1) * height) / 8; y++)
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4,
            c = [lin(data[o]), lin(data[o + 1]), lin(data[o + 2])];
          // A drawn texel (the cut-out keeps alpha 0.5 and up) of leaf, not twig.
          if (data[o + 3] < 128 || !(c[1] > 1.3 * c[0])) continue;
          for (let k = 0; k < 3; k++) sum[k] += c[k];
          n++;
        }
      rows.push(sum.map((s) => s / n));
    }
    for (const [row, mean] of rows.entries())
      for (let k = 0; k < 3; k++)
        assert.ok(
          Math.abs(mean[k] / leaves[k] - 1) <= 0.03,
          `${sp} row ${row}: leaf mean ${mean.map((v) => v.toFixed(4))} against the species ${leaves}`,
        );
  }
});

test("the english oak's leaf albedo is its measured Quercus robur reflectance (KB-PROCEDURAL-OAKBLOB1)", async () => {
  // The oak drew [0.05, 0.11, 0.035], green over red 2.2 and twice the green a Quercus robur leaf reflects, so its crowns
  // read green over red 1.84 against 1.13 to 1.36 in photographs of solitary oaks.
  const { readFile } = await import('node:fs/promises');
  const { SpectralIntegrator } = await import('@margoengine/optics/spectrum');
  const { reflectance: s } = JSON.parse(
      await readFile(new URL('./fixtures/quercus-robur-leaf.json', import.meta.url), 'utf8'),
    ),
    measured = new SpectralIntegrator().color((nm) => {
      const x = (Math.min(780, Math.max(380, nm)) - 380) / 10,
        i = Math.min(39, Math.floor(x));
      return s[i] + (s[i + 1] - s[i]) * (x - i);
    }),
    { leaves } = species.BROADLEAF_SPECIES['english-oak'];
  for (let k = 0; k < 3; k++)
    assert.ok(Math.abs(leaves[k] - measured[k]) <= 5e-4, `oak ${leaves} against the measured ${measured}`);
  assert.ok(leaves[1] / leaves[0] < 1.6, `green over red ${leaves[1] / leaves[0]}`);
});

test("the black alder's leaf albedo is its measured Alnus glutinosa reflectance (KB-PROCEDURAL-ALDERLEAF1)", async () => {
  // The alder drew [0.035, 0.09, 0.03], green over red 2.57, from no measurement; the upper side of 18 measured
  // Alnus glutinosa leaves gives 1.37 and half again the red.
  const { readFile } = await import('node:fs/promises');
  const { SpectralIntegrator } = await import('@margoengine/optics/spectrum');
  const { reflectance: s } = JSON.parse(
      await readFile(new URL('./fixtures/alnus-glutinosa-leaf.json', import.meta.url), 'utf8'),
    ),
    measured = new SpectralIntegrator().color((nm) => {
      const x = (Math.min(780, Math.max(380, nm)) - 380) / 10,
        i = Math.min(39, Math.floor(x));
      return s[i] + (s[i + 1] - s[i]) * (x - i);
    }),
    { leaves } = species.BROADLEAF_SPECIES['black-alder'];
  for (let k = 0; k < 3; k++)
    assert.ok(Math.abs(leaves[k] - measured[k]) <= 5e-4, `alder ${leaves} against the measured ${measured}`);
  assert.ok(leaves[1] / leaves[0] < 1.6, `green over red ${leaves[1] / leaves[0]}`);
});

test('levels: triangle budgets fall at least threefold a ring, with a bounded work count', () => {
  const m = generateBroadleafMesh('english-oak'),
    l = broadleafLevels('english-oak'),
    tris = l.trunk.map((g, i) => triangles(g, l.canopy[i]));
  assert.equal(triangles(m.trunk, m.canopy), tris[0]);
  assert.ok(tris[0] <= 30000, `near ${tris[0]} triangles`);
  assert.ok(tris[1] <= 4000, `middle ${tris[1]} triangles`);
  // The far ring: 48 boards (16 clusters of three) and the stem.
  assert.equal(triangles(l.canopy[2]), 96);
  assert.equal(triangles(l.trunk[2]), triangles(generateBroadleafMesh('english-oak', { detail: 0 }).trunk));
  assert.ok(tris[0] > tris[1] * 3 && tris[1] > tris[2] * 3, `triangles ${tris}`);
  // Distance tests of the growth (point against node), no clock: a fixed bound for a mature oak.
  assert.ok(m.distanceTests > 1000 && m.distanceTests <= 5_000_000, `${m.distanceTests} distance tests`);
  assert.equal(l.textures.uvs[2], l.canopy[2].uvs);
  for (let r = 0; r < 3; r++) assert.equal(l.textures.uvs[r].length, (l.canopy[r].positions.length / 3) * 2);
  assert.deepEqual([l.textures.baseColor.width, l.textures.baseColor.height], [512, 1024]);
  assert.equal(l.textures.alphaCutoff, 0.5);
  // Soft far boards by default, drawn as coverage; binary with softAlpha false (KB-PROCEDURAL-OAKIMPOSTER1).
  assert.deepEqual(l.textures.alphaCoverage, [false, false, true]);
  assert.equal(l.textures.edgeFade, true);
  const board = l.textures.baseColor.data.subarray(512 * 512 * 4);
  let soft = 0;
  for (let q = 3; q < board.length; q += 4) if (board[q] > 0 && board[q] < 255) soft++;
  assert.ok(soft > 1000, `${soft} partly covered board texels`);
  const binary = broadleafLevels('english-oak', { softAlpha: false });
  assert.equal(binary.textures.alphaCoverage, undefined);
  assert.equal(binary.textures.edgeFade, undefined);
  assert.ok(
    binary.textures.baseColor.data.subarray(512 * 512 * 4).every((v, q) => q % 4 !== 3 || v === 0 || v === 255),
  );
});

// What a double-sided draw shows of each card from either side, along the card's own face normal: triangles on the
// same three vertices tie on depth and the last drawn wins (depthCompare greater-equal), and a back face (clockwise on
// screen, the geometric normal cross(b - a, c - a) pointing away) shades with its vertex normal flipped, as core does.
// A card reads true when the normal it shades with faces the viewer from both sides. Returns the views that do not.
function wrongSides(g) {
  const P = g.positions,
    N = g.normals,
    I = g.indices,
    tris = new Map(),
    geo = (t) => {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]],
        e = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]),
        f = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]);
      return [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    },
    dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  for (let t = 0; t < I.length; t += 3) {
    const key = [I[t], I[t + 1], I[t + 2]].sort((x, y) => x - y).join();
    tris.set(key, [...(tris.get(key) ?? []), t]);
  }
  let wrong = 0,
    views = 0;
  for (const drawn of tris.values()) {
    const t = drawn[0],
      g0 = geo(t),
      n = [0, 1, 2].map((k) => (N[I[t] * 3 + k] + N[I[t + 1] * 3 + k] + N[I[t + 2] * 3 + k]) / 3),
      last = geo(drawn[drawn.length - 1]);
    for (const side of [1, -1]) {
      const toViewer = g0.map((x) => x * side),
        front = dot(last, toViewer) > 0;
      views++;
      if (!(dot(n, toViewer) * (front ? 1 : -1) > 0)) wrong++;
    }
  }
  return { wrong, views };
}

test('a card or board lit from either side reads its true normal, one winding each (KB-PROCEDURAL-WINDING1)', () => {
  // Measured 2026-11-29 on whole-scene frames (docs/known-bugs.md): with both windings on a card's vertices the later,
  // flipped one won, and on most cards (10,644 of 14,496 views of the oak) the normal faced away from both sides.
  for (const sp of ['english-oak', 'black-alder']) {
    const l = broadleafLevels(sp, { seed: 1 });
    for (const r of [0, 1, 2]) {
      const g = l.canopy[r],
        { wrong, views } = wrongSides(g);
      assert.equal(wrong, 0, `${sp} ring ${r}: ${wrong} of ${views} views read the card's normal turned away`);
      assert.equal(views, (g.indices.length / 3) * 2, `${sp} ring ${r}: a triangle shares its vertices with another`);
      // The defect: the other winding drawn after each triangle, as the cards were built until then; it wins the depth
      // tie, so every card shows its normal turned away from both sides.
      const I = [];
      for (let t = 0; t < g.indices.length; t += 3)
        I.push(g.indices[t], g.indices[t + 1], g.indices[t + 2], g.indices[t], g.indices[t + 2], g.indices[t + 1]);
      assert.equal(wrongSides({ ...g, indices: I }).wrong, views, `${sp} ring ${r}: both windings`);
    }
  }
});

test('every species builds, at every age, leafed and bare', () => {
  for (const sp of BROADLEAF_SPECIES_IDS)
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const live = generateBroadleafMesh(sp, { age }),
        f = live.form;
      assert.ok(live.canopy.indices.length > 0 && live.trunk.indices.length > 0, `${sp} ${age}`);
      assert.ok(f.height > 1.4 && f.dbh > 0 && f.crownWidth > 0);
      // The crown's leaf area is its species' measured LAI (4 to 6), within 3 percent at every age: the card count
      // divides by a card's mean area, where taking it as cardSize^2 left every crown 8 percent short (the black
      // alder sapling 3.997 of 4.5).
      const lai = live.leafArea / (Math.PI * (f.crownWidth / 2) ** 2),
        measured = species.BROADLEAF_SPECIES[sp].lai;
      assert.ok(measured >= 4 && measured <= 6, `${sp}: species leaf area index ${measured}`);
      assert.ok(Math.abs(lai / measured - 1) <= 0.03, `${sp} ${age}: leaf area index ${lai} of ${measured}`);
      const bare = generateBroadleafMesh(sp, { age, condition: 'bare' });
      assert.equal(bare.canopy.indices.length, 0);
      assert.ok(bare.trunk.indices.length > 0);
      for (const g of [live.trunk, live.canopy]) assert.ok(g.positions.every(Number.isFinite));
    }
  assert.equal(broadleafLevels('european-beech', { condition: 'bare' }).textures, undefined);
  assert.equal(broadleafForm('english-oak', { height: 20 }).height, 20);
  const stout = broadleafForm('english-oak', { age: 100, open: 1 }),
    slim = broadleafForm('english-oak', { age: 100, open: 0 });
  assert.ok(stout.dbh > slim.dbh && stout.crownBase < slim.crownBase, 'open-grown oaks are stouter with lower limbs');
});

test('keys, forms and errors', () => {
  assert.deepEqual(parseBroadleafKey('procedural:european-beech/old'), {
    species: 'european-beech',
    age: 'old',
    condition: 'live',
  });
  assert.deepEqual(parseBroadleafKey('black-alder'), { species: 'black-alder', age: 'mature', condition: 'live' });
  assert.deepEqual(parseBroadleafKey('procedural:english-oak/bare'), {
    species: 'english-oak',
    age: 'mature',
    condition: 'bare',
  });
  // The generic key is the biome reference size, the pole oak (KB-BIOMES-BROADLEAFSIZE1).
  assert.deepEqual(parseBroadleafKey('procedural:broadleaf'), {
    species: 'english-oak',
    age: 'pole',
    condition: 'live',
  });
  for (const k of [
    'procedural:oak',
    'english-oak/young',
    'english-oak/old/x',
    'toString',
    'constructor/old',
    'conifer',
  ])
    assert.equal(parseBroadleafKey(k), undefined, k);
  assert.equal(species.BROADLEAF_AGES.mature, 120);
  assert.throws(() => broadleafForm('maple'), RangeError);
  assert.throws(() => broadleafForm('english-oak', { age: 0 }), RangeError);
  assert.throws(() => broadleafForm('english-oak', { age: 'ancient' }), RangeError);
  assert.throws(() => broadleafForm('english-oak', { height: 60 }), RangeError);
  assert.throws(() => broadleafForm('english-oak', { open: 2 }), RangeError);
  assert.throws(() => generateBroadleafMesh('english-oak', { detail: 3 }), RangeError);
  assert.throws(() => generateBroadleafMesh('english-oak', { condition: 'dead' }), RangeError);
  assert.throws(() => generateBroadleafMesh('english-oak', { seed: -1 }), RangeError);
  assert.throws(() => generateBroadleafMesh('english-oak', { atlasSize: 100 }), RangeError);
  assert.throws(() => generateBroadleafMesh('toString'), RangeError);
  assert.throws(() => generateBroadleafImposter(generateBroadleafMesh('english-oak'), { clusters: 3 }), RangeError);
  assert.throws(() => generateBroadleafImposter(generateBroadleafMesh('english-oak'), { clusters: 33 }), RangeError);
  assert.throws(
    () => generateBroadleafImposter(generateBroadleafMesh('english-oak', { condition: 'bare' })),
    RangeError,
  );
});

test('the same options give the same bytes, another seed another tree', () => {
  const a = generateBroadleafMesh('english-oak', { seed: 5 }),
    b = generateBroadleafMesh('english-oak', { seed: 5 }),
    c = generateBroadleafMesh('english-oak', { seed: 6 });
  assert.deepEqual(a.canopy.positions, b.canopy.positions);
  assert.deepEqual(a.trunk.positions, b.trunk.positions);
  assert.deepEqual(a.atlas.data, b.atlas.data);
  assert.deepEqual(a.skeleton.radii, b.skeleton.radii);
  assert.notDeepEqual(a.canopy.positions, c.canopy.positions);
  const l = broadleafLevels('english-oak', { seed: 5 }),
    k = broadleafLevels('english-oak', { seed: 5 });
  assert.deepEqual(l.textures.baseColor.data, k.textures.baseColor.data);
});
