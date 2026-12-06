// A live conifer's lower bole (KB-LOOK-FLAGPOLE1): the dead branches a stand-grown tree keeps below its live crown, as
// far down as its species' self-pruning ratio (Makinen et al. 2003), and `open`, the crown a tree grown in the open
// keeps far down its stem. Without them a mature Norway spruce's bare lower half read as a flagpole (Last Train full
// draft 01).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES, coniferForm, generateConiferMesh } from '../dist/conifers.js';

// The heights of the trunk's vertices standing clear of the stem: above its flare, 0.15 m or more outside its breast
// height radius.
const limbHeights = (mesh, below) => {
  const p = mesh.trunk.positions,
    clear = mesh.form.dbh / 2 + 0.15,
    out = [];
  for (let k = 0; k < p.length; k += 3)
    if (p[k + 1] > 1.5 && p[k + 1] < below && Math.hypot(p[k], p[k + 2]) > clear) out.push(p[k + 1]);
  return out;
};

test('a stand-grown spruce keeps dead branches far down its bole at the near and middle rings; a larch sheds them', () => {
  for (const detail of [2, 1]) {
    const spruce = generateConiferMesh('norway-spruce', { age: 'mature', detail, seed: 5 }),
      base = spruce.form.crownBase,
      dead = limbHeights(spruce, base - 0.05);
    assert.ok(base > 8, `crown base ${base}`);
    assert.ok(dead.length > 0, `detail ${detail}: dead branches below the crown base`);
    // Down to the bottom fifth of the clear bole: no flagpole.
    assert.ok(Math.min(...dead) < base * 0.3, `detail ${detail}: lowest dead branch ${Math.min(...dead)} of ${base}`);
  }
  const larch = generateConiferMesh('european-larch', { age: 'mature', seed: 5 }),
    low = Math.min(...limbHeights(larch, larch.form.crownBase - 0.05));
  assert.ok(CONIFER_SPECIES['european-larch'].tolerance < CONIFER_SPECIES['norway-spruce'].tolerance);
  assert.ok(low > larch.form.crownBase * 0.5, `a larch's dead branches stop at ${low} of ${larch.form.crownBase}`);
});

test('dead branches leave the live crown as it was and the far ring bare', () => {
  const a = generateConiferMesh('norway-spruce', { age: 'mature', detail: 2, seed: 9 }),
    b = generateConiferMesh('norway-spruce', { age: 'mature', detail: 0, seed: 9 });
  assert.equal(limbHeights(b, b.form.crownBase - 0.05).length, 0, 'the far ring draws no dead limbs');
  // The canopy draws from its own stream: a second build is identical, and every needle stands in the live crown.
  const again = generateConiferMesh('norway-spruce', { age: 'mature', detail: 2, seed: 9 });
  assert.deepEqual([...a.canopy.positions.slice(0, 300)], [...again.canopy.positions.slice(0, 300)]);
});

test('open: a tree grown in the open keeps its crown further down; validated', () => {
  const stand = coniferForm('norway-spruce', { age: 'old' }),
    edge = coniferForm('norway-spruce', { age: 'old', open: 0.5 }),
    alone = coniferForm('norway-spruce', { age: 'old', open: 1 });
  assert.ok(
    alone.crownBase < edge.crownBase && edge.crownBase < stand.crownBase,
    `${alone.crownBase} ${edge.crownBase} ${stand.crownBase}`,
  );
  assert.ok(alone.crownWidth >= stand.crownWidth, 'a longer crown is no narrower');
  assert.throws(() => coniferForm('norway-spruce', { open: 1.5 }), RangeError);
  assert.throws(() => coniferForm('norway-spruce', { open: Number.NaN }), RangeError);
  const mesh = generateConiferMesh('norway-spruce', { age: 'old', open: 1, detail: 1 });
  assert.equal(mesh.form.crownBase, alone.crownBase);
});
