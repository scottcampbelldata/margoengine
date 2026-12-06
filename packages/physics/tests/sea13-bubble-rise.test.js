import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BubbleSolver, PARCEL_WORDS, SEA_VISCOSITY_KINEMATIC, riseSpeed } from '../dist/bubbles.js';
import { PhysicsWorld } from '../dist/world.js';

const gravity = 9.81;
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const rms = (values) => Math.sqrt(mean(values.map((v) => v * v)));

const figure = readFileSync(new URL('./fixtures/sea13-immobile-bubble-rise.csv', import.meta.url), 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.split(',').map(Number));
const groups = [
  { mixture: 0.001, left: 350, viscosity: 0.923e-3, density: 997 },
  { mixture: 0.01, left: 1615, viscosity: 1.045e-3, density: 992.6 },
].map(({ mixture, left, viscosity, density }) => ({
  density,
  nu: viscosity / density,
  observations: figure
    .filter(([x]) => x === mixture)
    .map(([, x, y]) => ({
      diameter: (0.4 + (0.8 * (x - left)) / 1068) / 1000,
      velocity: (0.2 * (761 - y)) / (761 - 72),
    })),
}));

// Basařová et al. 2019 Fig. 2 plots the 1986 Turton–Levenspiel model (Eq. 6). Solve force
// balance with bisection so the reference does not use the engine's derivative, seed or iteration.
function publishedSpeed(diameter, nu) {
  let lo = 0;
  let hi = (gravity * diameter * diameter) / (18 * nu);
  for (let step = 0; step < 52; step++) {
    const speed = (hi + lo) / 2;
    const re = (speed * diameter) / nu;
    const cd = (24 / re) * (1 + 0.173 * re ** 0.657) + 0.413 / (1 + 163000 * re ** -1.09);
    if (cd * speed * speed > (4 * gravity * diameter) / 3) hi = speed;
    else lo = speed;
  }
  return (hi + lo) / 2;
}

function measuredLimit({ nu, observations }) {
  const residuals = observations.map(({ diameter, velocity }) => publishedSpeed(diameter, nu) - velocity);
  const average = mean(residuals);
  const scatter = Math.sqrt((rms(residuals.map((v) => v - average)) ** 2 * residuals.length) / (residuals.length - 1));
  // Partly overlapping marker centres are uncertain to about 3 pixels. Propagate this
  // in both chart axes, separately from the spread of the measured velocity residuals.
  const diameterError = (3 * 0.0008) / 1068;
  const velocityError = (3 * 0.2) / (761 - 72);
  const diameterEffect = Math.max(
    ...observations.map(
      ({ diameter }) =>
        (publishedSpeed(diameter + diameterError, nu) - publishedSpeed(diameter - diameterError, nu)) / 2,
    ),
  );
  return rms(residuals) + Math.hypot(scatter, velocityError, diameterEffect);
}

test('SEA-13 terminal rise matches independently imaged immobile air bubbles', () => {
  assert.deepEqual(
    groups.map((g) => g.observations.length),
    [4, 7],
  );
  for (const [index, group] of groups.entries()) {
    const { observations, nu } = group;
    const error = rms(observations.map(({ diameter, velocity }) => riseSpeed(diameter / 2, gravity, nu) - velocity));
    const limit = measuredLimit(group);
    assert.ok(error <= limit, `mixture ${index}: RMSE ${error} m/s, measured limit ${limit} m/s`);
  }
});

test('SEA-13 world bubble parcels rise at the measured immobile-interface speeds', () => {
  // The second liquid's reported 1.053 mm²/s viscosity is close to the solver's seawater default
  // (1.050 mm²/s). The first liquid's viscosity cannot be chosen through this solver entry.
  const group = groups[1];
  assert.ok(Math.abs(group.nu - SEA_VISCOSITY_KINEMATIC) < 3e-9);
  const error = rms(
    group.observations.map(({ diameter, velocity }) => {
      const radius = diameter / 2;
      const bubbles = new BubbleSolver();
      const world = new PhysicsWorld({ rate: { num: 120, den: 1 }, gravity: [0, -gravity, 0] }).add(bubbles, {
        rate: 1,
        radii: [radius, radius * 2],
        density: group.density,
        sources: (time) => (time < 1 / 120 ? [{ position: [0, -0.2, 0], width: 0.01, depth: 0.01, rate: 1e-7 }] : []),
      });
      world.advance(1);
      const initial = bubbles.parcelData();
      assert.equal(initial.length, 2 * PARCEL_WORDS);
      const y = initial[1];
      world.advance(2);
      const second = bubbles.parcelData();
      assert.equal(second.length, initial.length);
      const speed = (second[1] - y) * 120;
      return speed - velocity;
    }),
  );
  const limit = measuredLimit(group);
  assert.ok(error <= limit, `live parcel RMSE ${error} m/s, measured limit ${limit} m/s`);
});
