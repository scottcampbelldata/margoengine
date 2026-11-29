import assert from 'node:assert/strict';
import test from 'node:test';
import { FoamSolver, shipBowWaterline } from '../dist/foam.js';
import { PhysicsWorld } from '../dist/world.js';

const gravity = 9.81;

test('the wedge criterion separates the observed flat-plate bow-wave regimes', () => {
  // Delhommeau et al. JFM 620 (2009), https://doi.org/10.1017/S002211200800462X.
  // The measured plate moved at 1.75 m/s at 0.2 m draft. At 10–20° the near-stem RMS wave fluctuations
  // were smaller than at 30–90°, with 25° intermediate. Bracket the predicted transition by the two
  // closest unambiguous tow angles. The model did not use these measurements to fit any coefficient.
  const wave = (entrance) => shipBowWaterline(1.75, gravity, { draft: 0.2, entrance });
  for (const entrance of [10, 15, 20]) assert.equal(wave(entrance).regime, 'overturning');
  for (const entrance of [30, 45, 60, 75, 90]) assert.equal(wave(entrance).regime, 'unsteady');
  assert.equal(wave(90).crestDistance, 0);
});

test('crest placement follows local draft and Froude similarity, with the limit at zero speed', () => {
  assert.deepEqual(shipBowWaterline(0, gravity, { draft: 0.2, entrance: 15 }), {
    regime: 'still',
    height: 0,
    crestDistance: 0,
  });
  const first = shipBowWaterline(3, gravity, { draft: 0.8, entrance: 20 });
  const scaled = shipBowWaterline(6, gravity, { draft: 3.2, entrance: 20 });
  assert.equal(first.regime, scaled.regime);
  assert(first.height > 0 && first.crestDistance > 0);
  assert.equal(scaled.height, 4 * first.height);
  assert.equal(scaled.crestDistance, 4 * first.crestDistance);
  const blunt = shipBowWaterline(3, gravity, { draft: 0.8, entrance: 45 });
  assert(blunt.height > first.height && blunt.crestDistance < first.crestDistance);
});

test('invalid waterline geometry or conditions say what to pass instead', () => {
  for (const [speed, g, shape] of [
    [3, 0, { draft: 0.8, entrance: 20 }],
    [NaN, gravity, { draft: 0.8, entrance: 20 }],
    [3, gravity, { draft: 0, entrance: 20 }],
    [3, gravity, { draft: 0.8, entrance: 91 }],
    [3, gravity, undefined],
  ]) {
    assert.throws(
      () => shipBowWaterline(speed, g, shape),
      (error) => error.code === 'unsupported' && error.message.includes('Pass a finite'),
    );
  }
});

function shipFoam({ entrance = 45, sternWidth, currentSpeed = 0 } = {}) {
  const spectrum = {
    frequencies: Float64Array.of(0.4, 0.5),
    directions: Float64Array.of(0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2),
    energy: new Float64Array(8),
    depth: Infinity,
    density: 1025,
  };
  const foam = new FoamSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(foam, {
    waves: { cell: [0, 0, 0], sample: () => spectrum },
    current: {
      medium: 'water',
      cell: [0, 0, 0],
      sample: () => ({ velocity: [currentSpeed, 0, 0], density: 1025, temperature: 288 }),
    },
    cells: [64, 20],
    cellSize: 0.25,
    ships: [
      {
        track: () => ({ position: [0, 0], velocity: [3, 0] }),
        length: 6,
        beam: 2,
        waterline: { draft: 0.8, entrance },
        ...(sternWidth !== undefined ? { sternWidth } : {}),
      },
    ],
  });
  world.advance(1);
  return foam;
}

test('the source uses actual bow entrance and stern waterline, with bow flow relative to water', () => {
  const blunt = shipFoam();
  const fine = shipFoam({ entrance: 15 });
  const narrowStern = shipFoam({ sternWidth: 0.5 });
  const waterRelativeRest = shipFoam({ currentSpeed: 3 });
  assert.ok(blunt.coverage(2.875, 0.125) > 0);
  assert.equal(fine.coverage(2.875, 0.125), 0, 'the crest of the fine bow starts farther aft');
  assert.ok(blunt.coverage(-3.875, 0.875) > 0);
  assert.equal(narrowStern.coverage(-3.875, 0.875), 0);
  assert.equal(waterRelativeRest.coverage(2.875, 0.125), 0);
  assert.equal(waterRelativeRest.coverage(-3.875, 0.125), 0);
});

test('shaped stern foam gives a continuous transverse profile with the transom width variance', () => {
  const foam = shipFoam();
  const along = 0.875;
  const half = (1 + along / 6) ** 0.2;
  const tail = Math.exp(-8);
  const fade = Math.exp(-1 / (60 * 150));
  // Analytic Gaussian with sigma² = half²/3, then one still-water decay step.
  for (const z of [0.125, 0.875, 1.375, 2.125]) {
    const expected = Math.fround(((Math.exp(-1.5 * (z / half) ** 2) - tail) / (1 - tail)) * fade);
    assert.equal(foam.coverage(-3 - along, z), expected);
    assert.equal(foam.coverage(-3 - along, -z), expected);
  }
  assert.equal(foam.coverage(-3 - along, 2.375), 0);
});
