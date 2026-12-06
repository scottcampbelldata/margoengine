// What one hero tree of Last Train's forest costs (KB-LOOK-HEROBUDGET1), measured in Node on the render machine: for
// every species and age the film plants, the tree's levels (`coniferLevels`, open 0, winter) and its hero level
// (`coniferHero`) for a lens that walks straight through the crown at eye height and one that passes the crown's edge,
// with the hero's triangles, vertices and CPU bytes (positions, normals and indices as built; core's Geometry keeps
// an interleaved copy, so a drawn hero holds about as much again).
//   node examples/showcase-films/last-train-hero-cost.mjs
import { performance } from 'node:perf_hooks';
import { coniferLevels } from '@margoengine/procedural/conifers';
import { coniferHero } from '@margoengine/procedural/conifer-hero';

const TREES = [
  ['norway-spruce', 'mature'],
  ['norway-spruce', 'old'],
  ['norway-spruce', 'pole'],
  ['silver-fir', 'mature'],
  ['silver-fir', 'pole'],
  ['norway-spruce-high', 'mature'],
  ['european-larch', 'mature'],
  ['european-larch', 'sapling'],
  ['swiss-stone-pine', 'mature'],
  ['mountain-pine', 'mature'],
];
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const bytesOf = (g) => g.positions.byteLength + g.normals.byteLength + g.indices.byteLength;
for (const [species, age] of TREES) {
  const levels = coniferLevels(species, { age, seed: 300, season: 'winter', open: 0 }),
    r = levels.form.crownWidth / 2;
  for (const [what, offset] of [
    ['through the crown', 0],
    ['past the crown edge', r],
  ]) {
    // 40 lens points 0.5 m apart: a line across the tree at eye height, `offset` from the trunk.
    const focus = Array.from({ length: 40 }, (_, i) => [offset, 1.6, -10 + i * 0.5]);
    const t = performance.now(),
      hero = coniferHero(levels, { focus, radius: 2.5 }),
      parts = [hero.twigs, ...hero.needles],
      triangles = parts.reduce((s, g) => s + g.indices.length / 3, 0),
      vertices = parts.reduce((s, g) => s + g.positions.length / 3, 0),
      bytes = parts.reduce((s, g) => s + bytesOf(g), 0);
    console.log(
      `${species} ${age} (height ${levels.form.height.toFixed(1)} m, crown ${levels.form.crownWidth.toFixed(1)} m), lens ${what}: ${hero.cards} cards, ${hero.needleCount} needles, ${triangles} triangles, ${vertices} vertices, ${mb(bytes)}, ${((performance.now() - t) / 1000).toFixed(2)} s, heap ${mb(process.memoryUsage().heapUsed)}, external ${mb(process.memoryUsage().arrayBuffers)}`,
    );
  }
}
console.log('hero cost done');
