import assert from 'node:assert/strict';
import { DfsphSolver } from '../dist/dfsph.js';
import { PhysicsWorld } from '../dist/world.js';

// Staat et al. (2017), Experiments in Fluids 58:2, figure 5. The brackets come from
// opposite signs in the published optical n=2 samples, not the fitted dashed curves.
// https://doi.org/10.1007/s00348-016-2284-8
const observed = process.argv.includes('--observed=millimetre')
  ? { radius: 1.5e-3, first: [0.0185438, 0.0187381], last: [0.0340775, 0.0342722] }
  : undefined;

// Rayleigh (1879), small-amplitude quadrupole mode: omega² = 8 sigma / (rho R³).
const tension = 0.07274;
const density = 1000;
const nominalRadius = 0.02;
const rate = 960;
const halfColumns = observed ? 16 : process.argv.includes('--refined') ? 12 : 8;
const spacing = nominalRadius / halfColumns;
const stretch = 1.04;
const transverse = 1 / Math.sqrt(stretch);
const points = [];
for (let x = -halfColumns; x < halfColumns; x++)
  for (let y = -halfColumns; y < halfColumns; y++)
    for (let z = -halfColumns; z < halfColumns; z++) {
      const xx = (x + 0.5) * spacing;
      const yy = (y + 0.5) * spacing;
      const zz = (z + 0.5) * spacing;
      if (Math.hypot(xx, yy, zz) <= nominalRadius)
        points.push({ position: [xx * stretch, yy * transverse, zz * transverse] });
    }
const particleVolume = spacing ** 3;
const conservedVolume = points.length * particleVolume;
const radius = Math.cbrt((3 * conservedVolume) / (4 * Math.PI));
const period = (2 * Math.PI) / Math.sqrt((8 * tension) / (density * radius ** 3));
// Preserve the capillary time and Ohnesorge number in the co-moving free-fall frame.
// This runs the microscopic period on the same resolved world-clock lattice.
const scale = observed ? radius / observed.radius : 1;
const timeToPhysical = 1 / (scale * Math.sqrt(scale));
const extent = 4 * nominalRadius;
const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity: [0, 0, 0] });
const liquid = await DfsphSolver.load(world.memory, { rate: 4 });
world.add(liquid, {
  profile: 'accurate',
  particles: points,
  spacing,
  density,
  surfaceTension: tension,
  viscosity: 1e-6 * Math.sqrt(scale),
  friction: 0,
  bounds: [
    [-extent, -extent, -extent],
    [extent, extent, extent],
  ],
});

const storage = new Float32Array(points.length * 3);
function anisotropy() {
  liquid.positions(storage);
  let moment = 0;
  for (let i = 0; i < storage.length; i += 3)
    moment += storage[i] ** 2 - (storage[i + 1] ** 2 + storage[i + 2] ** 2) / 2;
  return moment / (radius ** 2 * points.length);
}

let previous = anisotropy();
const crossings = [];
const crossingCount = observed ? 3 : 2;
for (let frame = 1; frame <= Math.ceil(2 * rate * period) && crossings.length < crossingCount; frame++) {
  world.advance(frame);
  const current = anisotropy();
  if (previous * current < 0) crossings.push((frame - 1 + previous / (previous - current)) / rate);
  previous = current;
}
assert.equal(
  crossings.length,
  crossingCount,
  'The shape did not cross its axisymmetric reference as often as requested.',
);
assert.ok(Math.abs(liquid.mass - density * conservedVolume) <= Number.EPSILON);
const computedPeriod = (crossings.at(-1) - crossings[0]) * (crossingCount === 2 ? 2 : 1);
const scored = observed && {
  observedRadiusMetres: observed.radius,
  observedFrequencyHz: [1 / (observed.last[1] - observed.first[0]), 1 / (observed.last[0] - observed.first[1])],
  computedFrequencyHz: 1 / (computedPeriod * timeToPhysical),
  rayleighFrequencyHz: 1 / (period * timeToPhysical),
};
console.log(
  JSON.stringify(
    {
      particles: points.length,
      radiusMetres: radius,
      massKilograms: liquid.mass,
      surfaceTension: tension,
      rayleighPeriodSeconds: period,
      crossingSeconds: crossings,
      simulatedPeriodSeconds: computedPeriod,
      ratio: computedPeriod / period,
      ...(scored || {}),
    },
    null,
    2,
  ),
);
if (scored) {
  const [lower, upper] = scored.observedFrequencyHz;
  assert.ok(
    scored.computedFrequencyHz >= lower && scored.computedFrequencyHz <= upper,
    'The simulation frequency falls outside the independent optical crossing brackets.',
  );
}
