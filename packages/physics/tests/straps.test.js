import test from 'node:test';
import assert from 'node:assert/strict';
import { HangingStraps, equivalentLength } from '../dist/straps.js';

const g = 9.80665;
const near = (a, b, limit, what = '') =>
  assert.ok(Math.abs(a - b) <= limit, `${what} ${a} is not ${b} within ${limit}`);

test('an undamped strap swings with the exact small-angle pendulum period', () => {
  for (const length of [0.25, 0.4]) {
    const straps = new HangingStraps({ lengths: length, damping: 0 });
    straps.angles[0] = 0.01;
    let last = straps.angles[0],
      crossings = [];
    for (let i = 1; i <= 240 * 30; i++) {
      straps.step(1 / 240, [0, -g, 0]);
      const a = straps.angles[0];
      // Upward zero crossings, interpolated within the step.
      if (last < 0 && a >= 0) crossings.push((i - 1 + -last / (a - last)) / 240);
      last = a;
    }
    const period = (crossings.at(-1) - crossings[0]) / (crossings.length - 1),
      exact = 2 * Math.PI * Math.sqrt(length / g);
    near(period / exact, 1, 2e-4, `period of ${length} m`);
  }
});

test('under a steady acceleration a strap settles at atan(a / g), swinging back', () => {
  const a = 1.2,
    straps = new HangingStraps({ lengths: [0.3, 0.35], damping: 0.05 });
  // Speeding up: the felt gravity points down and back.
  for (let t = 0; t < 120; t += 1 / 60) straps.step(1 / 60, [0, -g, -a]);
  for (let i = 0; i < 2; i++) {
    near(straps.angles[i * 2], -Math.atan(a / g), 1e-9, `strap ${i} forward angle`);
    near(straps.angles[i * 2 + 1], 0, 1e-12, `strap ${i} side angle`);
  }
  // On a right-hand curve the felt gravity leans to the left (+x): the straps swing to +x.
  straps.settle([0.8, -g, 0]);
  near(straps.angles[1], Math.atan(0.8 / g), 1e-12, 'settled side angle');
  straps.step(1, [0.8, -g, 0]);
  near(straps.angles[1], Math.atan(0.8 / g), 1e-9, 'stays settled');
});

test('the equivalent length of a strap is I / (m r)', () => {
  near(equivalentLength(0.3, 1, 0.3, 0), 0.2, 1e-15, 'webbing alone: two thirds');
  near(equivalentLength(0.3, 0, 0.32, 1), 0.32, 1e-15, 'handle alone: its distance');
  const mixed = equivalentLength(0.25, 0.03, 0.3, 0.08);
  assert.ok(mixed > 0.25 && mixed < 0.3, `between the two: ${mixed}`);
});

test('straps are deterministic and frame-rate independent at whole steps', () => {
  const run = (rate) => {
    const straps = new HangingStraps({
      lengths: [0.3, 0.32, 0.34],
      damping: 0.03,
    });
    for (let i = 0; i < rate * 4; i++) straps.step(1 / rate, i < rate ? [0, -g, -1] : [0.5, -g, 1.5]);
    return [...straps.angles];
  };
  assert.deepEqual(run(60), run(60));
  assert.deepEqual(run(60), run(120));
});

test('strap errors say what to pass', () => {
  const fixes = (pattern) => (error) => {
    assert.ok(error instanceof RangeError, `${error.name}: ${error.message}`);
    assert.match(error.message, pattern);
    assert.match(error.message, /;/);
    return true;
  };
  assert.throws(() => new HangingStraps({ lengths: 0 }), fixes(/lengths/));
  assert.throws(() => new HangingStraps({ lengths: [0.3, -1] }), fixes(/lengths/));
  assert.throws(() => new HangingStraps({ lengths: 0.3, count: 0 }), fixes(/count/));
  assert.throws(() => new HangingStraps({ lengths: 0.3 }).step(-1, [0, -g, 0]), fixes(/delta/));
  assert.throws(() => new HangingStraps({ lengths: 0.3 }).step(1, [0, -g]), fixes(/gravity/));
  assert.throws(() => equivalentLength(0, 1, 1, 1), fixes(/strap/));
});

test('a curtain hinged on a rod along the car swings only about the rod: a grade or a brake leaves its top edge on it', () => {
  // A 2 degree grade and a brake give a fore-aft pull; a rod along the car (z) lets the part turn only side to side.
  const felt = [0.8, -g * Math.cos(0.035), g * Math.sin(0.035) + 1.5];
  const hinged = new HangingStraps({ lengths: 0.69, hinge: 'z' }),
    free = new HangingStraps({ lengths: 0.69 });
  for (const straps of [hinged, free]) for (let f = 0; f <= 48; f++) straps.seek(f / 24, felt);
  assert.equal(hinged.angles[0], 0);
  assert.notEqual(hinged.angles[1], 0);
  near(hinged.angles[1], free.angles[1], 1e-12, 'side');
  assert.ok(Math.abs(free.angles[0]) > 0.03, String(free.angles[0]));
  // The turn is about the rod (z) alone: a point on the rod 15 cm along it does not move.
  const [x, y, z, w] = hinged.rotationAt(0);
  near(Math.hypot(x, y), 0, 1e-15, 'off-axis part');
  assert.ok(Math.abs(z) > 0 && w < 1);
  const across = new HangingStraps({ lengths: 0.69, hinge: 'x' });
  across.seek(0, felt);
  assert.equal(across.angles[1], 0);
  assert.throws(() => new HangingStraps({ lengths: 0.69, hinge: 'y' }), RangeError);
});
