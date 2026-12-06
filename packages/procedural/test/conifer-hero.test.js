// The hero level (KB-LOOK-HEROTREE1): near a lens a conifer's flat needle cards become twigs and needles, keeping the
// cards' coverage, so the tree reads as needles at a metre and looks as the near ring does further off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { coniferLevels } from '../dist/conifers.js';
import { coniferHero, heroFocus, heroStand } from '../dist/conifer-hero.js';

const spruce = coniferLevels('norway-spruce', { age: 'pole', seed: 3 });

// Area of one face of every needle blade (the first triangle of each needle's pair).
const bladeArea = (parts) => {
  let a = 0;
  for (const g of parts)
    for (let t = 0; t < g.indices.length; t += 6) {
      const [i, j, k] = [g.indices[t], g.indices[t + 1], g.indices[t + 2]].map((v) => v * 3),
        P = g.positions,
        u = [P[j] - P[i], P[j + 1] - P[i + 1], P[j + 2] - P[i + 2]],
        v = [P[k] - P[i], P[k + 1] - P[i + 1], P[k + 2] - P[i + 2]];
      a += 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    }
  return a;
};

test('cards near the lens become twigs and needles; the rest of the crown keeps its cards', () => {
  const H = spruce.form.height,
    focus = [[spruce.form.crownWidth / 2, H * 0.5, 0]],
    hero = coniferHero(spruce, { focus, radius: 2 }),
    near = spruce.canopy[0];
  assert.ok(hero.cards > 50, `${hero.cards} cards replaced`);
  assert.equal(hero.canopyIndices.length, near.indices.length - hero.cards * 3, 'each replaced card leaves the canopy');
  assert.ok(hero.twigs.indices.length > hero.cards * 6, 'every card has its twig axis and laterals');
  // Real needles: of the species' length, on a spiral, at a needle count a shoot plausibly carries.
  assert.ok(hero.needleCount > hero.cards * 100, `${hero.needleCount} needles`);
  assert.ok(hero.perCentimetre > 3 && hero.perCentimetre < 40, `${hero.perCentimetre} needles a cm of shoot`);
  for (const g of hero.needles) {
    assert.ok(g.positions.length / 3 <= 5_000_000, 'a part fits a core Geometry');
    for (let q = 0; q < Math.min(200, g.positions.length / 15); q++) {
      const P = g.positions,
        o = q * 15,
        base = [(P[o] + P[o + 3]) / 2, (P[o + 1] + P[o + 4]) / 2, (P[o + 2] + P[o + 5]) / 2],
        l = Math.hypot(P[o + 12] - base[0], P[o + 13] - base[1], P[o + 14] - base[2]);
      assert.ok(l >= 0.0099 && l <= 0.0251, `needle ${q} is ${l} m, Picea abies 10 to 25 mm`);
    }
  }
  // Only cards within the radius go: a far focus replaces none.
  const none = coniferHero(spruce, { focus: [[100, 0, 100]], radius: 2 });
  assert.equal(none.cards, 0);
  assert.equal(none.canopyIndices.length, near.indices.length);
});

test("the needles cover what the replaced cards' cut-outs covered, so the crown's gap holds", () => {
  const H = spruce.form.height,
    hero = coniferHero(spruce, { focus: [[0, H * 0.5, 0]], radius: 1.5 }),
    P = spruce.canopy[0].positions,
    I = spruce.canopy[0].indices,
    kept = new Set();
  for (let t = 0; t < hero.canopyIndices.length; t += 3)
    kept.add(hero.canopyIndices[t] + ',' + hero.canopyIndices[t + 1]);
  let cards = 0;
  for (let t = 0; t < I.length; t += 3) {
    if (kept.has(I[t] + ',' + I[t + 1])) continue;
    const a = I[t] * 3,
      b = I[t + 1] * 3,
      c = I[t + 2] * 3,
      u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]],
      v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    cards += 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  }
  const ratio = bladeArea(hero.needles) / cards;
  // The cut-out covers 0.3 to 0.7 of its card at the ring's density: the needles' area sits in that share.
  assert.ok(ratio > 0.25 && ratio < 0.8, `needle area over card area ${ratio}`);
});

test('fascicles, tufts and bare spur shoots; the cedar keeps its scale-leaf sprays; errors', () => {
  const pine = coniferLevels('swiss-stone-pine', { age: 'pole', seed: 2 }),
    p = coniferHero(pine, { focus: [[0, pine.form.height * 0.6, 0]], radius: 2 });
  assert.ok(p.cards > 0 && p.needleCount % 5 === 0, 'stone pine needles in fives');
  const bare = coniferLevels('european-larch', { age: 'pole', season: 'winter', seed: 2 }),
    b = coniferHero(bare, { focus: [[0, bare.form.height * 0.6, 0]], radius: 2 });
  assert.ok(b.cards > 0 && b.needleCount > 0, 'a winter larch keeps its spur shoots');
  const P = b.needles[0].positions,
    tipLength = Math.hypot(P[12] - (P[0] + P[3]) / 2, P[13] - (P[1] + P[4]) / 2, P[14] - (P[2] + P[5]) / 2);
  assert.ok(tipLength < 0.006, `spur shoot ${tipLength} m`);
  const cedar = coniferLevels('western-red-cedar', { age: 'pole', seed: 2 }),
    c = coniferHero(cedar, { focus: [[0, cedar.form.height * 0.6, 0]], radius: 3 });
  assert.equal(c.cards, 0);
  assert.throws(() => coniferHero(spruce, { focus: [] }), RangeError);
  assert.throws(() => coniferHero(spruce, { focus: [[0, 0, 0]], radius: 0 }), RangeError);
});

test('heroFocus takes world points into the instance frame', () => {
  // Scaled 2, turned 90 degrees about y, at (10, 1, -4): column-major.
  const m = [0, 0, -2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 10, 1, -4, 1],
    [p] = heroFocus([[12, 3, -4]], m);
  assert.ok(Math.abs(p[0]) < 1e-9 && Math.abs(p[1] - 1) < 1e-9 && Math.abs(p[2] - 1) < 1e-9, `${p}`);
  assert.throws(() => heroFocus([[0, 0, 0]], new Array(16).fill(0)), RangeError);
});

test('heroStand picks the trees a camera path passes and clears them from their scatter', () => {
  // Three trees at x 0, 10 and 40 on z 0, scale 1 (the middle one 1.5), yaw 0; read twice, as two reads put together.
  const at = (x, s = 1) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, 0, 0, 1],
    one = [...at(0), ...at(10, 1.5), ...at(40)],
    transforms = Float32Array.from([...one, ...one]),
    // A lens path at 1.6 m height passing 4 m from the first tree's axis and 3 m from the middle one's.
    path = [
      [0, 1.6, 4],
      [5, 1.6, 4],
      [10, 1.6, 3],
    ],
    { heroes, clearings } = heroStand(transforms, path, { reach: 2, height: 20, radius: 2.5 });
  assert.equal(heroes.length, 2, 'the trees at 0 and 10, each once; not the one at 40');
  assert.deepEqual(
    clearings.map((c) => c.center),
    [
      [0, 0],
      [10, 0],
    ],
  );
  // The middle tree (scale 1.5) sees its path points in its own frame: 3 m off is 2 in its units.
  const mid = heroes[1].focus.find((p) => Math.abs(p[0]) < 1e-6);
  assert.ok(mid && Math.abs(mid[2] - 2) < 1e-6 && Math.abs(mid[1] - 1.6 / 1.5) < 1e-6, `${heroes[1].focus}`);
  // A path above the crowns passes none.
  assert.equal(heroStand(transforms, [[0, 40, 0]], { reach: 2, height: 20 }).heroes.length, 0);
  assert.throws(() => heroStand(new Float32Array(5), path, { reach: 2, height: 20 }), RangeError);
  assert.throws(() => heroStand(transforms, path, { reach: 0, height: 20 }), RangeError);
});

// An unbounded hero set stalled Last Train's page load (2026-12-02): `max` keeps the trees the lens passes nearest.
test('heroStand max keeps the trees the lens passes nearest, and no more', () => {
  const at = (x) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1],
    transforms = Float32Array.from([...at(0), ...at(10)]),
    // 4 m from the tree at 0, 1 m from the tree at 10.
    path = [
      [0, 1.6, 4],
      [10, 1.6, 1],
    ];
  assert.equal(heroStand(transforms, path, { reach: 2, height: 20 }).heroes.length, 2);
  const one = heroStand(transforms, path, { reach: 2, height: 20, max: 1 });
  assert.equal(one.heroes.length, 1);
  assert.equal(one.heroes[0].matrix[12], 10, 'the nearer tree');
  assert.deepEqual(
    one.clearings.map((c) => c.center),
    [[10, 0]],
    'its clearing, and only its',
  );
  assert.equal(heroStand(transforms, path, { reach: 2, height: 20, max: 0 }).heroes.length, 0);
  assert.throws(() => heroStand(transforms, path, { reach: 2, height: 20, max: 1.5 }), RangeError);
});
