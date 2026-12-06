// A ridden ship's hatch covers on their own rig (`RideCoverSolver`, `ShipRide` `hatchCovers`): a world steps one rigid
// solver, so the covers' steel runs in a world of its own that this solver steps at 60 Hz by the world's time, its state
// carried in the world's own regions. Held here: the same shot at 30, 60 and 120 frames a second gives the same state, a
// snapshot restored and re-run matches an uninterrupted run (the rig is put back with it), and the cover's rows read the
// same as the HatchCoverSolver it runs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { RideCoverSolver } from '../../dist/ship-ride.js';
import { rampPressure, STRUCTURAL_MATERIALS } from '../../dist/structure.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load({ threads: false });

const cover = {
  length: 3.4,
  width: 6.4,
  plate: 0.012,
  opening: 3,
  stiffener: { height: 0.1, thickness: 0.01, spacing: 0.8 },
  material: STRUCTURAL_MATERIALS.shipGradeA,
};
// Up past its 21 kPa resting capacity within a second of settling.
const make = (rate = { num: 60, den: 1 }) => {
  const solver = new RideCoverSolver('covers', [0, -9.81, 0], [{ cover, centre: [0, 0, 0], pressure: rampPressure(60_000, { from: 0.5 }) }]);
  return { solver, world: new PhysicsWorld({ rate }).add(solver, {}) };
};

test('the covers on their own rig give the same state at any frame rate', () => {
  frameRateIndependent((rate) => make(rate).world, { seconds: 1, rates: [30, 60, 120] });
});

test('a restored snapshot puts the rig back, and the re-run matches the uninterrupted run', () => {
  seekEqualsContinuous(() => make().world, { frames: 60, at: 20 });
});

test('its rows are its cover solver: it gives way under the ramp past what it carries', () => {
  const { solver, world } = make();
  world.advance(30);
  assert.equal(solver.read(0).broken, false, 'whole while the pressure is under what it carries');
  let at = 0;
  for (let f = 31; f <= 180 && !at; f++) if ((world.advance(f), solver.read(0).broken)) at = f / 60;
  const s = solver.read(0);
  assert.ok(s.broken && s.mode !== 'intact', `it gives way within 3 s: ${JSON.stringify(s)}`);
  assert.ok(60_000 * (at - 0.5) > 21_000, `past what it carries at rest: ${60_000 * (at - 0.5)} Pa at ${at} s`);
});
