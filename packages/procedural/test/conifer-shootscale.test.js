// KB-PROCEDURAL-SHOOTSCALE1: the valley's near conifers read as sparse fern fronds. The needle cut-out laid its shoots
// out in branch lengths, so a mature Douglas-fir's near spray was one 3.6 m frond whose needles reached 5.6 to 14 cm to
// a side, against 15 to 30 mm measured. The near ring now stands fronds a size in metres: each frond one triangle of
// the cut-out, as long as puts its needles' reach at the species' mean needle length, as many as Beer-Lambert's gap
// asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES, coniferLevels } from '../dist/conifers.js';

// The cut-out's needle reach at a shoot's base and widest half width, in branch lengths (conifer-cutout.ts).
const REACH = 0.034,
  HALF = 0.34;

// The near ring's fronds: triangles from the hub's end (along 0.14, both edges) to the tip (along 1), each as its
// length from its base's width, its length from base to tip, and its area.
function fronds(levels) {
  const g = levels.canopy[0],
    p = g.positions,
    u = g.uvs,
    out = [];
  const at = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  for (let t = 0; t < g.indices.length; t += 3) {
    const v = [g.indices[t], g.indices[t + 1], g.indices[t + 2]],
      tip = v.filter((i) => u[i * 2] > 0.999),
      base = v.filter((i) => Math.abs(u[i * 2] - 0.14) < 1e-6);
    if (tip.length !== 1 || base.length !== 2) continue;
    const [a, b] = base.map(at),
      c = at(tip[0]),
      m = [0, 1, 2].map((k) => (a[k] + b[k]) / 2),
      e = [0, 1, 2].map((k) => b[k] - a[k]),
      f = [0, 1, 2].map((k) => c[k] - a[k]),
      area = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2;
    out.push({ across: Math.hypot(...e) / (2 * HALF), along: Math.hypot(...c.map((x, k) => x - m[k])) / 0.86, area });
  }
  return out;
}

// The needles' reach to a side, metres: the median over the fronds by area.
function reach(levels) {
  const all = fronds(levels).sort((x, y) => x.along - y.along),
    total = all.reduce((s, f) => s + f.area, 0);
  let sum = 0;
  for (const f of all) if ((sum += f.area) >= total / 2) return REACH * levels.sprays.density * f.along;
  return 0;
}

test('the near fronds are flat and a size in metres: their needles reach the species measured needle length', () => {
  for (const [species, ages] of [
    ['douglas-fir', ['sapling', 'pole', 'mature']],
    ['grand-fir', ['sapling', 'pole', 'mature', 'old']],
    ['western-larch', ['pole', 'mature', 'old']],
    ['western-white-pine', ['mature', 'old']],
  ]) {
    const [lo, hi] = CONIFER_SPECIES[species].needleLength;
    for (const age of ages) {
      const levels = coniferLevels(species, { age }),
        all = fronds(levels),
        r = reach(levels);
      assert.ok(all.length > 50, `${species} ${age}: ${all.length} fronds`);
      // One flat triangle of the cut-out: as long from its base's width as from base to tip.
      for (const f of all)
        assert.ok(Math.abs(f.across / f.along - 1) < 0.05, `${species} ${age}: ${f.across} / ${f.along}`);
      assert.ok(
        r >= lo && r <= hi,
        `${species} ${age}: needles reach ${(r * 1000).toFixed(1)} mm, measured ${lo} to ${hi} m`,
      );
    }
  }
  // The same size at every age (KB-PROCEDURAL-SHOOTSCALE2: no triangle budget grows them): a pole, a mature and an old
  // Douglas-fir within 5 percent.
  const pole = reach(coniferLevels('douglas-fir', { age: 'pole' }));
  for (const age of ['mature', 'old']) {
    const r = reach(coniferLevels('douglas-fir', { age }));
    assert.ok(Math.abs(r / pole - 1) < 0.05, `pole ${pole}, ${age} ${r}`);
  }
  // The cedar's fronds are its flat scale-leaf sprays, 15 to 50 cm long measured, at every age.
  for (const age of ['sapling', 'pole', 'mature', 'old']) {
    const all = fronds(coniferLevels('western-red-cedar', { age })),
      mid = all.map((f) => f.along).sort((a, b) => a - b)[all.length >> 1];
    assert.ok(mid >= 0.15 && mid <= 0.5, `cedar ${age}: fronds ${mid} m`);
  }
});

// The derivation in docs/limits.md (KB-PROCEDURAL-SHOOTSCALE2): the near ring ends where the sky between its shoots
// falls under a pixel, so on a 2160-row 45 degree 16:9 frame it holds the trees within shoot / pixel of the camera, at
// most as many as the enforced 120 m2/ha basal area or closed crowns stand, plus the one beside the camera.
function frameTriangles(levels, rows = 2160, fov = 45) {
  const f = levels.form,
    tris = (levels.canopy[0].indices.length + levels.trunk[0].indices.length) / 3,
    stems = Math.min(120 / ((Math.PI * f.dbh ** 2) / 4) / 1e4, 1 / (Math.PI * (f.crownWidth / 2) ** 2)),
    reachOut = levels.shoot / ((fov * Math.PI) / 180 / rows),
    wide = 2 * Math.atan((Math.tan((fov * Math.PI) / 360) * 16) / 9);
  return { tris, frame: ((stems * reachOut * reachOut * wide) / 2) * tris + tris };
}

// The near ring's triangle bound, derived from its crown (KB-PROCEDURAL-ALPSCROWN1). It catches a runaway solve, never
// caps a correct crown. Beer-Lambert's count for fronds lying at random in the crown's cone: N mean fronds of one-sided
// area a, their cut-out 0.645 needles at its cap and seen at half their area on the mean over directions (G = 0.5),
// give the crown's extinction k over its volume V, so N = 2 k V / (0.645 a): the fronds needed to leave the crown's
// envelope its Beer gap. Fronds stand on their sprays, not at random, so they overlap their neighbours and a crown
// needs more of them (1 / the clumping index, Nilson 1971): the builds need 1.3 to 4.7 times N (an old Norway spruce
// 4.7), and a sapling whose few branch outlines stack its fronds up to 9.7 (a western larch's, KB-PROCEDURAL-SAPLINGFILL1,
// open). The bound is FROND_MARGIN = 20, about twice the most any build needs, times N, plus the ring's other triangles
// (hubs, stem and limbs): no correct crown is capped by it (an old Norway spruce's 61,909 near triangles against its
// 244,296). A solve that runs away exceeds it: the frond tripling that kept 81 times N (KB-PROCEDURAL-FRONDSATURATE1).
const FROND_MARGIN = 20;
function nearBound(levels) {
  const all = fronds(levels),
    c = levels.crown,
    area = all.reduce((s, f) => s + f.area, 0) / Math.max(1, all.length),
    volume = ((2 * Math.PI * c.radius[1]) / 3) * c.radius[0] ** 2 * (1 + c.tip + c.tip ** 2),
    beer = (2 * c.extinction * volume) / (0.645 * area),
    tris = (levels.canopy[0].indices.length + levels.trunk[0].indices.length) / 3;
  return { tris, fronds: all.length, beer, bound: FROND_MARGIN * beer + tris - all.length };
}

test('life-size near fronds meet Beer-Lambert within the derived per-frame cost at every species and age', () => {
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const levels = coniferLevels(species, { age }),
        { tris, frame } = frameTriangles(levels),
        { bound } = nearBound(levels),
        { beer, gap, fronds: count } = levels.sprays;
      assert.ok(
        tris <= bound,
        `${species} ${age}: near ${tris} triangles against the crown's bound ${Math.round(bound)}`,
      );
      assert.ok(frame < 300000, `${species} ${age}: a 2160-row frame's near ring ${Math.round(frame)} triangles`);
      assert.ok(Math.abs(gap[0] - beer) < 0.02, `${species} ${age}: near gap ${gap[0]} against ${beer}`);
      assert.equal(count, fronds(levels).length, `${species} ${age}: fronds`);
    }
});

// KB-PROCEDURAL-SHOOTSCALE2: with 24 whorls an old cedar's 144 branch outlines could not cover its crown, so its
// life-size fronds stacked about ten deep in them: 611,667 against Beer-Lambert's 51,615 for random ones.
test('an old cedar meets its gap with life-size fronds near Beer-Lambert count, not stacked in too few outlines', () => {
  const levels = coniferLevels('western-red-cedar', { age: 'old' });
  assert.ok(levels.sprays.fronds < 80000, `${levels.sprays.fronds} fronds`);
  assert.ok(Math.abs(levels.sprays.gap[0] - levels.sprays.beer) < 0.02, `gap ${levels.sprays.gap[0]}`);
});

// The bound catches the bug class it is for, runaway frond counts: a broken solve that triples a correct crown's fronds
// pass after pass as KB-PROCEDURAL-FRONDSATURATE1's did, three passes (27 times) or four (81), is over it, for the
// densest crowns and a sapling.
test('the near ring bound is exceeded by a broken solve that runs its fronds away', () => {
  const stacked = (levels, depth) => {
    const g = levels.canopy[0],
      u = g.uvs,
      extra = [];
    for (let t = 0; t < g.indices.length; t += 3) {
      const v = [g.indices[t], g.indices[t + 1], g.indices[t + 2]];
      if (v.some((i) => u[i * 2] > 0.999)) for (let d = 1; d < depth; d++) extra.push(...v);
    }
    return {
      ...levels,
      canopy: [{ ...g, indices: Uint32Array.from([...g.indices, ...extra]) }, ...levels.canopy.slice(1)],
    };
  };
  for (const [species, age, depth] of [
    ['norway-spruce', 'old', 27],
    ['western-red-cedar', 'old', 27],
    ['douglas-fir', 'sapling', 81],
  ]) {
    const levels = coniferLevels(species, { age }),
      { bound } = nearBound(levels),
      broken = nearBound(stacked(levels, depth));
    assert.ok(
      broken.tris > bound,
      `${species} ${age} x${depth}: ${broken.tris} triangles inside the bound ${Math.round(bound)}`,
    );
  }
});
