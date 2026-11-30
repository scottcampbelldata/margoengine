// First Wake's survey ship as physics (./examples/first-wake/sea09.js): ShipSolver's ship with her sourced engines and
// thrusters leaves the berth, clears the quay and sails the film's line.
import assert from 'node:assert/strict';
import test from 'node:test';
import { shipVoyage } from '../examples/first-wake/sea09.js';
import { clearance } from './support/first-wake-hull.js';

// The level-sea voyage (a few seconds' work).
const end = 140,
  voyage = await shipVoyage({ end, seakeeping: false });

test('First Wake: the physics ship pushes off the quay with her bow and stern thrusters and keeps the hull clear of it', () => {
  // Before the bank regression held its hull range, her propeller's bank moment turned the bow onto the quay and she
  // ran along its face (KVLCC2's L/B 5.5, out of Vantorre et al.'s 6.0 to 7.3).
  let worst = Number.POSITIVE_INFINITY,
    when = 0;
  for (let tick = 0; tick <= end * 60; tick++) {
    const t = tick / 60,
      { position } = voyage.shipPose(t),
      value = clearance(position, voyage.shipHeading(t));
    if (value < worst) [worst, when] = [value, t];
  }
  assert.ok(worst > 0.1, `the hull is ${worst.toFixed(2)} m from the quay at vessel time ${when.toFixed(2)} s`);
  // Off the berth: 10 m out from her lines by vessel 60 s.
  assert.ok(voyage.waterlinePath(60)[1] - voyage.waterlinePath(0)[1] > 8, `${voyage.waterlinePath(60)}`);
});
