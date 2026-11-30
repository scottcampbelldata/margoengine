// KB-LOADS-FIRSTWAKEQUAY: First Wake's authored departure swung the survey ship's stern into the quay.
import assert from 'node:assert/strict';
import test from 'node:test';
import { shipPath, shipPose } from '../examples/first-wake/timeline.js';
import { clearance as hullClearance } from './support/first-wake-hull.js';

const clearance = (time) => {
  const { position, rotation } = shipPose(time);
  return hullClearance(position, rotation[1]);
};

test('First Wake keeps the whole hull clear of the quay through the departure', () => {
  let worst = Infinity,
    when = 0;
  for (let tick = 0; tick <= 97 * 60; tick++) {
    const value = clearance(tick / 60);
    if (value < worst) [worst, when] = [value, tick / 60];
  }
  assert.ok(worst > 0.1, `the hull is ${worst.toFixed(2)} m from the quay at vessel time ${when.toFixed(2)} s`);
});

test('First Wake leaves the late course, and the cameras framed on it, unchanged', () => {
  assert.equal(shipPath(47)[1], 11.5 + 7.4 * shipEase((47 - 1.65 - 39) / 22));
  assert.equal(shipPath(80)[1], 11.5 + 7.4);
});

function shipEase(u) {
  const v = Math.max(0, Math.min(1, u));
  return v * v * (3 - 2 * v);
}
