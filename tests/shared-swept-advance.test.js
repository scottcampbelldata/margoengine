import assert from 'node:assert/strict';
import test from 'node:test';
import { advance, sweepSettings } from '../packages/shared/swept-advance.js';

// One shape sliding 10 m along x as time goes 0 to 1 (so a speed bound of 10 m per unit time), against walls at given x.
const slide = (colliders, { bound = 10, speeds = [bound] } = {}) => {
  let t = 0;
  return {
    count: speeds.length,
    speed: speeds,
    place: (time) => { t = time; },
    gap: (s, wall) => wall - 10 * t,
    pairs: undefined,
  };
};

test('settings default to no clearance, tolerance 1e-4 and 4096 steps', () => {
  assert.deepEqual(sweepSettings(undefined), { minClearance: 0, tolerance: 1e-4, maxSteps: 4096 });
  assert.deepEqual(sweepSettings({ minClearance: 0.2, tolerance: 1e-3, maxSteps: 8 }), { minClearance: 0.2, tolerance: 1e-3, maxSteps: 8 });
});

test('settings that cannot sweep are refused, each naming its rule', () => {
  for (const bad of [{ minClearance: -1 }, { minClearance: NaN }, { minClearance: Infinity }]) assert.throws(() => sweepSettings(bad), { message: /minClearance must be 0 or more/ });
  for (const bad of [{ tolerance: 0 }, { tolerance: -1 }, { tolerance: Infinity }]) assert.throws(() => sweepSettings(bad), { message: /tolerance must be above 0/ });
  for (const bad of [{ maxSteps: 0 }, { maxSteps: 1.5 }, { maxSteps: Infinity }, { maxSteps: '4' }]) assert.throws(() => sweepSettings(bad), { message: /maxSteps must be a positive integer/ });
});

test('a path that reaches a wall stops at the first touch: its time, the shape and the collider', () => {
  const r = advance(slide([5]), [5], 0, 1e-4, 100);
  assert.equal(r.clear, false);
  assert.equal(r.exhausted, false);
  assert.ok(Math.abs(r.time - 0.5) < 1e-4);
  assert.equal(r.shape, 0);
  assert.equal(r.collider, 0);
  assert.ok(r.clearance <= 1e-4);
  const second = advance(slide([5]), [20, 5], 0, 1e-4, 100);
  assert.equal(second.collider, 1, 'the collider that was hit, by its index');
});

test('a path that stays clear runs to time 1 and reports the least clearance it came to', () => {
  const r = advance(slide([20]), [20], 0, 1e-4, 100);
  assert.equal(r.clear, true);
  assert.equal(r.time, 1);
  assert.equal(r.clearance, 10);
  assert.ok(r.steps >= 2);
});

test('a minimum clearance counts as contact before the wall is touched', () => {
  const r = advance(slide([20]), [20], 10.5, 1e-4, 100);
  assert.equal(r.clear, false);
  assert.ok(Math.abs(r.time - 0.95) < 1e-4, 'the shape is 10.5 m from the wall at x = 9.5, time 0.95');
  const ok = advance(slide([20]), [20], 9, 1e-4, 100);
  assert.equal(ok.clear, true);
  assert.equal(ok.clearance, 1);
});

test('a speed bound above the true speed takes smaller steps; too few steps is reported as exhausted, not clear', () => {
  const r = advance(slide([5], { speeds: [1000] }), [5], 0, 1e-9, 3);
  assert.equal(r.exhausted, true);
  assert.equal(r.clear, false);
  assert.equal(r.steps, 3);
  const more = advance(slide([5], { speeds: [1000] }), [5], 0, 1e-6, 1000);
  assert.equal(more.clear, false);
  assert.ok(more.steps > 3 && Math.abs(more.time - 0.5) < 1e-3);
});

test('a shape that does not move is checked once at the start; one already inside is a hit at time 0', () => {
  const still = { count: 1, speed: [0], place() {}, gap: () => 3 };
  const r = advance(still, [0], 0, 1e-4, 10);
  assert.equal(r.clear, true);
  assert.equal(r.steps, 1);
  const inside = { count: 1, speed: [0], place() {}, gap: () => 0 };
  const hit = advance(inside, [0], 0, 1e-4, 10);
  assert.equal(hit.clear, false);
  assert.equal(hit.time, 0);
  assert.equal(hit.shape, 0);
});

test('shapes that move toward each other are checked as pairs, and a pair hit names the second shape as -2 - b', () => {
  let t = 0;
  const motion = { count: 2, speed: [5, 5], pairs: [0, 1], place: (time) => { t = time; }, gap: () => 100, pairGap: () => 10 - 10 * t };
  const r = advance(motion, [0], 0, 1e-4, 50);
  assert.equal(r.clear, false);
  assert.ok(Math.abs(r.time - 1) < 1e-3);
  assert.equal(r.shape, 0);
  assert.equal(r.collider, -3);
});

test('a gap that is not a number is refused, never read as clear', () => {
  const nan = { count: 1, speed: [1], place() {}, gap: () => NaN };
  assert.throws(() => advance(nan, [0], 0, 1e-4, 10), { message: /no finite clearance/ });
  const pair = { count: 2, speed: [1, 1], pairs: [0, 1], place() {}, gap: () => 5, pairGap: () => NaN };
  assert.throws(() => advance(pair, [0], 0, 1e-4, 10), { message: /pair of shapes gave no finite clearance/ });
});
