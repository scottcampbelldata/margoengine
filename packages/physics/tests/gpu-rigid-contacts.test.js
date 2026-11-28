import assert from 'node:assert/strict';
import test from 'node:test';
import { loadGpuRigidContactResponse } from '@margoengine/physics/gpu-rigid';

const contact = await loadGpuRigidContactResponse();
const step = 1 / 60;
const restitution = 0.5;

function overlappingSpheres() {
  return Float32Array.of(0, 0.125, -0.25, 0.5, 0.75, 0.125, -0.25, 0.5);
}

function roundoff(actual, expected) {
  const tolerance = 8 * Number.EPSILON * Math.max(1, Math.abs(expected));
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected);
}

function codedState(fix) {
  return (error) => {
    assert.equal(error.name, 'MargoError');
    assert.equal(error.code, 'state');
    assert.match(error.message, fix);
    assert.match(error.message, /errors#gpu-rigid/);
    return true;
  };
}

test('an unequal-mass sphere contact conserves momentum and loses only normal kinetic energy', () => {
  const velocities = Float64Array.of(3, 1.125, -0.25, -1, -0.75, 0.5);
  const masses = Float64Array.of(1, 3);
  const result = contact.resolve(overlappingSpheres(), velocities, masses, Uint32Array.of(0, 1), restitution);
  // Normal momentum is zero and restitution makes the separation speed 2 m/s.
  const expected = Float64Array.of(-1.5, 1.125, -0.25, 0.5, -0.75, 0.5);
  assert.equal(result.testedPairs, 1);
  assert.equal(result.appliedImpulses, 1);
  assert.deepEqual(result.velocities, expected);

  const momentum = (input, axis) => masses[0] * input[axis] + masses[1] * input[axis + 3];
  const kinetic = (input) => (masses[0] * input[0] ** 2 + masses[1] * input[3] ** 2) / 2;
  for (let axis = 0; axis < 3; axis++) assert.equal(momentum(result.velocities, axis), momentum(velocities, axis));
  assert.equal(result.velocities[3] - result.velocities[0], restitution * (velocities[0] - velocities[3]));
  assert.equal(kinetic(velocities) - kinetic(result.velocities), 4.5);
  const inelastic = contact.resolve(overlappingSpheres(), velocities, masses, Uint32Array.of(0, 1));
  assert.deepEqual(inelastic.velocities, Float64Array.of(0, 1.125, -0.25, 0, -0.75, 0.5));
});

test('separating, sliding, and non-overlapping candidates leave velocity unchanged', () => {
  const spheres = Float32Array.of(
    0,
    0,
    0,
    0.5,
    0.75,
    0,
    0,
    0.5,
    0,
    4,
    0,
    0.5,
    0.75,
    4,
    0,
    0.5,
    0,
    8,
    0,
    0.5,
    1.25,
    8,
    0,
    0.5,
  );
  const velocities = Float64Array.of(-1, 0.125, 0, 2, -0.125, 0, 0.5, -2, 0.25, 0.5, 2, -0.25, 3, 0.25, 0, -1, 0, 0.5);
  const result = contact.resolve(
    spheres,
    velocities,
    Float64Array.of(1, 2, 3, 4, 1, 3),
    Uint32Array.of(0, 1, 2, 3, 4, 5),
    restitution,
  );
  assert.equal(result.testedPairs, 3);
  assert.equal(result.appliedImpulses, 0);
  assert.deepEqual(result.velocities, velocities);
});

test('candidate errors preserve caller inputs, and detached velocity outputs allow exact reuse', () => {
  const spheres = overlappingSpheres();
  const velocities = Float64Array.of(3, 1.125, -0.25, -1, -0.75, 0.5);
  const masses = Float64Array.of(1, 3);
  const pairs = Uint32Array.of(0, 1);
  const inputs = [spheres, velocities, masses, pairs];
  const initial = inputs.map((view) => view.slice());
  const first = contact.resolve(...inputs, restitution);
  assert.notEqual(first.velocities.buffer, velocities.buffer);
  const expected = first.velocities.slice();
  first.velocities[0] = 99;

  const bad = Uint32Array.of(0, 1, 0, 2);
  const beforeFailure = bad.slice();
  assert.throws(
    () => contact.resolve(spheres, velocities, masses, bad, restitution),
    codedState(/valid pair indices/i),
  );
  assert.deepEqual(bad, beforeFailure);
  const coincident = spheres.slice();
  coincident.copyWithin(4, 0, 3);
  assert.throws(
    () => contact.resolve(coincident, velocities, masses, pairs, restitution),
    codedState(/separate coincident sphere centres/i),
  );
  assert.deepEqual(inputs, initial);
  const retried = contact.resolve(...inputs, restitution);
  assert.deepEqual(retried, { velocities: expected, testedPairs: 1, appliedImpulses: 1 });
  assert.deepEqual(inputs, initial);
});

test('plane CCD reports a half-step hit and advances the reflected motion for the remaining step', () => {
  const sphere = Float64Array.of(0.5, 0.25, -0.5, 0.125, 0.75, -15, -0.375, 2);
  const initial = sphere.slice();
  const result = contact.sweepPlane(sphere, 1, 1, 0, step, restitution);
  assert.equal(result.hitTime, 1 / 120);
  assert.deepEqual(Array.from(result.velocity), [0.75, 7.5, -0.375]);
  const expected = [0.5 + 0.75 * step, 0.1875, -0.5 - 0.375 * step];
  for (let i = 0; i < 3; i++) roundoff(result.position[i], expected[i]);
  assert.equal(result.wallImpulse, -45);
  assert.equal(result.wallImpulse + sphere[7] * (result.velocity[1] - sphere[5]), 0);
  assert.deepEqual(sphere, initial);
  assert.deepEqual(contact.sweepPlane(sphere, 1, 1, 0, step, restitution), result);

  const ceiling = Float64Array.of(0.5, -0.5, 0.25, 0.125, 0.75, -0.375, 15, 2);
  const reflected = contact.sweepPlane(ceiling, 2, -1, 0.5, step, restitution);
  assert.equal(reflected.hitTime, 1 / 120);
  assert.deepEqual(Array.from(reflected.velocity), [0.75, -0.375, -7.5]);
  roundoff(reflected.position[0], expected[0]);
  roundoff(reflected.position[1], expected[2]);
  roundoff(reflected.position[2], 0.5 - expected[1]);
  assert.equal(reflected.wallImpulse, 45);
});

test('plane CCD bounds its domain and resolves an inward hit at the exact starting boundary', () => {
  const penetrated = Float64Array.of(0.5, 0.0625, -0.5, 0.125, 0, -4, 0, 2);
  const initial = penetrated.slice();
  assert.throws(
    () => contact.sweepPlane(penetrated, 1, 1, 0, step, restitution),
    codedState(/put the sphere on or above the plane along its normal/i),
  );
  assert.deepEqual(penetrated, initial);

  const touching = penetrated.slice();
  touching[1] = touching[3];
  const result = contact.sweepPlane(touching, 1, 1, 0, step, restitution);
  assert.equal(result.hitTime, 0);
  assert.deepEqual(Array.from(result.velocity), [0, 2, 0]);
  roundoff(result.position[1], 0.125 + 2 * step);
  assert.equal(result.wallImpulse, -12);

  const above = Float64Array.of(0.5, 0.5, -0.5, 0.125, 0.75, -15, -0.375, 2);
  const fly = contact.sweepPlane(above, 1, 1, 0, step, restitution);
  assert.equal(fly.hitTime, null);
  assert.equal(fly.wallImpulse, 0);
  assert.deepEqual(Array.from(fly.velocity), [0.75, -15, -0.375]);
  roundoff(fly.position[1], 0.5 - 15 * step);
});
