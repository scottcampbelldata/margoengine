// KB-PROCEDURAL-SAPLINGFILL1: a sapling stood every annual whorl with `branchesPerWhorl` branches, a count with no
// source, so its few outlines could not hold Beer-Lambert's gap and the near fronds stacked in them. Where a species'
// young branch count is measured (Douglas-fir: 8 to 21 live branches a vertical metre of main stem at 10 to 20 years,
// Ishii and Wilson 2001 from Maguire et al. 1994, St. Clair 1994 and Kershaw and Maguire 1995), a growth unit stands
// that many a metre of its internode: the whorl's at its top and the rest between. The other species have no measured
// count yet and keep theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES, coniferBranchesPerUnit, coniferLevels } from '../dist/conifers.js';

test('KB-PROCEDURAL-SAPLINGFILL1: a young Douglas-fir stands its measured branches a metre of each growth unit', () => {
  const df = CONIFER_SPECIES['douglas-fir'];
  assert.deepEqual(df.youngBranches, { perMetre: 14.5, ages: [10, 20] });
  // 14.5 a metre of a 0.45 m internode: 7, the whorl's 4 and 3 between; never under the whorl's own.
  assert.equal(coniferBranchesPerUnit('douglas-fir', 15, 0.45), 7);
  assert.equal(coniferBranchesPerUnit('douglas-fir', 10, 0.2), 4);
  // Outside the measured ages, and for species with no measured count, the whorl's.
  assert.equal(coniferBranchesPerUnit('douglas-fir', 25, 0.45), 4);
  for (const id of ['western-white-pine', 'western-larch', 'grand-fir', 'western-red-cedar']) {
    assert.equal(CONIFER_SPECIES[id].youngBranches, undefined, id);
    assert.equal(coniferBranchesPerUnit(id, 15, 0.45), CONIFER_SPECIES[id].branchesPerWhorl, id);
  }
  // The 15-year sapling's near fronds spread over its interwhorl outlines: 371 meet its Beer gap where 404 did on the
  // whorls alone, and both rings still draw it.
  const sapling = coniferLevels('douglas-fir', { age: 'sapling' });
  assert.ok(sapling.sprays.fronds < 404, `${sapling.sprays.fronds} near fronds`);
  for (const gap of sapling.sprays.gap)
    assert.ok(Math.abs(gap - sapling.sprays.beer) < 0.002, `${gap} vs ${sapling.sprays.beer}`);
});
