// Last Train's ground rules for @margoengine/terrain/height-grid alpineGroundWeights (scene configuration): snow from
// 1,520 to 1,780 m on level ground (the film's season), rock where the normal's y falls from 0.68 to 0.5 (47 to 60
// degrees), snow shed where it falls from 0.58 to 0.38, 12 percent scree. Node-free of the page, so the ground parity
// check (last-train-ground-parity.mjs) reads the same rules.
const degrees = (ny) => (Math.acos(ny) * 180) / Math.PI;
export const GROUND = Object.freeze({
  rockSlope: [degrees(0.68), degrees(0.5)],
  snowline: [1520, 1780],
  aspect: 260,
  snowSlope: [degrees(0.58), degrees(0.38)],
  scree: 0.12,
});
