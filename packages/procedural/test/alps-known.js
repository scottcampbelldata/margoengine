// KB-PROCEDURAL-ALPSCROWN1 (open, docs/known-bugs.md): the Central Alps crowns that miss the package's crown bars.
// The slow mountain saplings (2 to 3 m at 15 years, their branches shorter than their species' fronds, their crowns
// narrower than the inventory's 5 cm trees) and the mountain pine's wide krummholz crown, whose spray outlines leave its
// cone more open than Beer-Lambert's gap, and the Swiss stone pine's mature column round the stem. The bars skip exactly
// these cases, by name; the fix removes them from here.
export const ALPS_SHORT = Object.freeze({
  near: ['norway-spruce-high sapling', 'european-larch sapling', 'swiss-stone-pine sapling', 'mountain-pine sapling', 'mountain-pine old'],
  middle: ['norway-spruce-high sapling', 'swiss-stone-pine sapling', 'mountain-pine sapling', 'mountain-pine mature', 'mountain-pine old'],
  column: ['swiss-stone-pine mature'],
  // Needle area a cubic metre over the bar's 8.
  density: ['european-larch sapling', 'swiss-stone-pine sapling'],
});
export const short = (kind, species, age) => ALPS_SHORT[kind].includes(`${species} ${age}`);
