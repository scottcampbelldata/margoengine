// KB-PROCEDURAL-MIDPLATES1: past the near ring's few metres the middle ring carried the crown out to 1,000 m in 12 tiers
// of whole sprays, solid plates a crown wide with sky between the tiers. The middle ring now stands the near ring's
// fronds one metric order up (boughs, drawn whole), on the near ring's outlines, as many as leave its cone the near
// ring's gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES, coniferLevels } from '../dist/conifers.js';

const AGES = ['sapling', 'pole', 'mature', 'old'];

// Each triangle's length along its longest edge, metres.
function longest(g) {
  const p = g.positions,
    I = g.indices,
    out = [];
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]].map((i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]),
      d = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
    out.push(Math.max(d(a, b), d(b, c), d(c, a)));
  }
  return out.sort((x, y) => x - y);
}

test('the middle ring meets the near ring gap with boughs under 2,000 triangles and a third of the near ring', () => {
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of AGES) {
      const levels = coniferLevels(species, { age }),
        tris = (i) => (levels.canopy[i].indices.length + levels.trunk[i].indices.length) / 3,
        { gap, boughs, breadth } = levels.sprays;
      assert.ok(tris(1) < 2000, `${species} ${age}: middle ${tris(1)} triangles`);
      assert.ok(tris(0) > 3 * tris(1), `${species} ${age}: near ${tris(0)}, middle ${tris(1)}`);
      assert.ok(Math.abs(gap[1] - gap[0]) < 0.004, `${species} ${age}: middle gap ${gap[1]} against ${gap[0]}`);
      assert.ok(boughs > 50, `${species} ${age}: ${boughs} boughs`);
      assert.deepEqual(breadth, [1, 1]);
    }
});

test('no middle-ring triangle is a crown-wide plate: the longest stays under half the crown width', () => {
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of AGES) {
      const levels = coniferLevels(species, { age }),
        w = longest(levels.canopy[1]),
        p90 = w[Math.floor(w.length * 0.9)];
      assert.ok(p90 < 0.5 * levels.form.crownWidth, `${species} ${age}: p90 ${p90} against crown ${levels.form.crownWidth}`);
    }
});

// Solid boughs cannot stand in for needles: from 5 to 30 m an overhead crown drew cones of opaque green shards. The
// middle ring's boughs draw the needle cut-out, alpha to coverage, like the near ring's fronds.
test('the middle ring draws its boughs through the needle cut-out, alpha to coverage', () => {
  for (const species of Object.keys(CONIFER_SPECIES)) {
    const levels = coniferLevels(species, { age: 'mature' }),
      { uvs, alphaCoverage } = levels.textures,
      u = uvs[1];
    assert.deepEqual(alphaCoverage, [true, true, false], species);
    let spread = 0;
    for (let k = 2; k < u.length; k += 2) spread = Math.max(spread, Math.abs(u[k] - u[0]) + Math.abs(u[k + 1] - u[1]));
    assert.ok(spread > 0.05, `${species}: middle uvs all on one texel (${spread})`);
  }
});
