// KB-PROCEDURAL-SHOOTSCALE1: the valley's near conifers read as sparse fern fronds. The needle cut-out laid its shoots
// out in branch lengths, so a mature Douglas-fir's near spray was one 3.6 m frond whose needles reached 5.6 to 14 cm to
// a side, against 15 to 30 mm measured. The near ring now stands fronds a size in metres: each frond one triangle of
// the cut-out, as long as puts its needles' reach at the species' mean needle length, as many as Beer-Lambert's gap
// asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES, coniferLevels } from '../dist/conifers.js';
import { short } from './alps-known.js';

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
      for (const f of all) assert.ok(Math.abs(f.across / f.along - 1) < 0.05, `${species} ${age}: ${f.across} / ${f.along}`);
      assert.ok(r >= lo && r <= hi, `${species} ${age}: needles reach ${(r * 1000).toFixed(1)} mm, measured ${lo} to ${hi} m`);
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
  return { tris, frame: (stems * reachOut * reachOut * wide) / 2 * tris + tris };
}

test('life-size near fronds meet Beer-Lambert within the derived per-frame cost at every species and age', () => {
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of ['sapling', 'pole', 'mature', 'old']) {
      const levels = coniferLevels(species, { age }),
        { tris, frame } = frameTriangles(levels),
        { beer, gap, fronds: count } = levels.sprays;
      assert.ok(tris < 70000, `${species} ${age}: near ${tris} triangles`);
      assert.ok(frame < 300000, `${species} ${age}: a 2160-row frame's near ring ${Math.round(frame)} triangles`);
      // KB-PROCEDURAL-ALPSCROWN1: pinned in conifer-alps.test.js.
      if (!short('near', species, age))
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
