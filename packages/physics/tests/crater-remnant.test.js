// largestRemnant (@margoengine/physics/crater): whether a fragment of a crater's spoil lands whole or as a heap, by
// Benz and Asphaug's (1999) dispersing energy for its radius against its kinetic energy per mass at the strike.
import test from 'node:test';
import assert from 'node:assert/strict';
import { largestRemnant } from '../dist/crater.js';

test("a slow small fragment lands whole; a fast large one as a heap; the threshold is Benz and Asphaug's", () => {
  // At Q = Q*_D the largest remnant is half the mass (their definition): Q*_D = 3,500 (R / 1 cm)^-0.38 J/kg.
  for (const size of [0.25, 1, 4, 12]) {
    const q = 3500 * (50 * size) ** -0.38,
      v = Math.sqrt(2 * q);
    assert.ok(Math.abs(largestRemnant(size, v) - 0.5) < 1e-9, `half at Q*_D for ${size} m`);
    // Past twice the threshold the linear law leaves nothing whole.
    assert.equal(largestRemnant(size, v * Math.sqrt(2.01)), 0);
    assert.equal(largestRemnant(size, 0), 1, 'resting, it is whole');
  }
  // Larger is weaker: at the same speed a 12 m clod keeps less of itself than a 0.25 m one.
  assert.ok(largestRemnant(12, 30) < largestRemnant(0.25, 30));
  // Spoil landing 550 m out (about 73 m/s at 45 degrees) shatters at every size the field holds; near the rim (about
  // 22 m/s) a 12 m block lands mostly whole.
  for (const size of [1, 4, 12]) assert.equal(largestRemnant(size, Math.sqrt(9.81 * 550)), 0, `${size} m far out`);
  assert.ok(largestRemnant(12, 22) > 0.5);
  for (const bad of [
    [0, 10],
    [-1, 10],
    [1, -1],
    [1, Number.NaN],
    [Infinity, 1],
  ])
    assert.throws(() => largestRemnant(...bad), /largestRemnant/);
  assert.throws(() => largestRemnant(1, 1, { exponent: 0.2 }), /largestRemnant/);
});
