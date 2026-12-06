import assert from 'node:assert/strict';
import test from 'node:test';
import { pointMotion, pointVelocity } from '../packages/shared/point-motion.js';

const near = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const step = (v, f, dt, options, maxSpeed = Infinity) => pointVelocity(v, f, dt, pointMotion(options), maxSpeed, [0, 0, 0]);

test('settings default to a 1 kg point with no drag, still fluid and no turning limit; drag is per unit mass', () => {
  assert.deepEqual(pointMotion({}), { mass: 1, dragRate: 0, fluidVelocity: [0, 0, 0], maxLateralAcceleration: Infinity, minimumTurnRadius: 0 });
  const s = pointMotion({ mass: 4, dragFactor: 2, fluidVelocity: [1, 0, 0], maxLateralAcceleration: 3, minimumTurnRadius: 20 });
  assert.deepEqual([s.mass, s.dragRate, s.fluidVelocity, s.maxLateralAcceleration, s.minimumTurnRadius], [4, 0.5, [1, 0, 0], 3, 20]);
});

test('bad settings are refused before any state is written, naming the unit to pass', () => {
  assert.throws(() => pointMotion(null), { name: 'TypeError', message: /must be an object/ });
  assert.throws(() => pointMotion(5), { name: 'TypeError' });
  for (const mass of [0, -1, NaN, Infinity]) assert.throws(() => pointMotion({ mass }), { name: 'RangeError', message: /mass must be finite and positive; pass kilograms/ });
  for (const dragFactor of [-1, NaN, Infinity]) assert.throws(() => pointMotion({ dragFactor }), { name: 'RangeError', message: /drag factor/ });
  assert.throws(() => pointMotion({ mass: 1e-320, dragFactor: 1e10 }), { name: 'RangeError', message: /drag factor/ }, 'a drag rate that overflows');
  for (const fluidVelocity of [[1, 2], [NaN, 0, 0], null, [0, Infinity, 0]]) assert.throws(() => pointMotion({ fluidVelocity }), { name: 'RangeError', message: /fluid velocity must be finite/ });
  for (const bad of [{ maxLateralAcceleration: -1 }, { maxLateralAcceleration: '3' }, { minimumTurnRadius: -2 }, { minimumTurnRadius: Infinity }])
    assert.throws(() => pointMotion(bad), { name: 'RangeError', message: /turning limits must be nonnegative/ });
});

test('with no drag and no limits a force accelerates the point as F / m over the step', () => {
  const out = step([1, 0, -2], [6, 3, 0], 0.5, { mass: 3 });
  assert.deepEqual(out, [2, 0.5, -2]);
  const arr = [0, 0, 0];
  assert.equal(pointVelocity([0, 0, 0], [1, 0, 0], 1, pointMotion({}), Infinity, arr), arr, 'the result is written into out');
});

test('quadratic drag is integrated exactly: v / (1 + k |v| dt), and it acts on the velocity relative to the fluid', () => {
  near(step([10, 0, 0], [0, 0, 0], 1, { dragFactor: 0.1 })[0], 5);
  near(step([10, 0, 0], [0, 0, 0], 1, { mass: 2, dragFactor: 0.2 })[0], 5);
  const wind = step([14, 0, 0], [0, 0, 0], 1, { dragFactor: 0.1, fluidVelocity: [4, 0, 0] });
  near(wind[0], 4 + 10 / 2);
  assert.deepEqual(step([4, 0, 0], [0, 0, 0], 10, { dragFactor: 5, fluidVelocity: [4, 0, 0] }), [4, 0, 0], 'moving with the fluid stays put');
  assert.ok(step([3, 4, 0], [0, 0, 0], 1, { dragFactor: 0.1 })[1] / step([3, 4, 0], [0, 0, 0], 1, { dragFactor: 0.1 })[0] - 4 / 3 < 1e-12, 'drag keeps the direction');
});

test('the speed cap limits the speed relative to the fluid, keeping direction', () => {
  const v = step([0, 0, 0], [300, 400, 0], 1, {}, 100);
  near(Math.hypot(v[0], v[1]), 100);
  near(v[0] / v[1], 3 / 4);
  const flow = step([0, 0, 0], [30, 0, 0], 1, { fluidVelocity: [10, 0, 0] }, 5);
  near(flow[0], 10 + 5, 1e-12);
});

test('the lateral acceleration limit trims only the part of the force across the velocity', () => {
  const v = step([10, 0, 0], [20, 100, 0], 1, { maxLateralAcceleration: 5 });
  near(v[0], 30); near(v[1], 5);
  const under = step([10, 0, 0], [20, 3, 0], 1, { maxLateralAcceleration: 5 });
  near(under[1], 3);
  const rest = step([0, 0, 0], [0, 100, 0], 1, { maxLateralAcceleration: 5 });
  near(rest[1], 100, 1e-12);
});

test('the minimum turn radius bounds the lateral acceleration to v squared over r, and the tighter bound wins', () => {
  near(step([10, 0, 0], [0, 100, 0], 1, { minimumTurnRadius: 50 })[1], 2);
  near(step([10, 0, 0], [0, 100, 0], 1, { minimumTurnRadius: 50, maxLateralAcceleration: 1 })[1], 1);
  near(step([10, 0, 0], [0, 100, 0], 1, { minimumTurnRadius: 5, maxLateralAcceleration: 1000 })[1], 20);
});

test('a velocity that leaves the finite range is refused with what to change', () => {
  assert.throws(() => step([0, 0, 0], [1e308, 0, 0], 1e10, {}), { name: 'RangeError', message: /velocity is out of range; use finite simulation units/ });
});
