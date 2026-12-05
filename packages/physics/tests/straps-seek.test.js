// HangingStraps.seek and rotationAt, and LooseObject: the moving-vehicle parts a film used to drive in its own code
// (Last Train's curtains and the cup on the compartment table), now one source of truth in @margoengine/physics/straps.
// The numbers are the film's own: these tests replay its old frame loop and compare. A curtain at rest hangs plumb.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HangingStraps, LooseObject } from '../dist/straps.js';

const g = 9.80665;
// A ride's felt gravity over 6 s at 24 frames a second: a curve's side pull, a brake, then level again.
const felt = (t) => [1.2 * Math.sin(t * 0.7), -g, t > 3 && t < 4.5 ? 2.2 : -0.3 * Math.sin(t)];
const frames = Array.from({ length: 145 }, (_, k) => k / 24);

/** The film's old loop (last-train.js before the move): the same pendulums and the same cup, by hand. */
function oldLoop(times) {
  const straps = new HangingStraps({ lengths: 0.69, count: 2, damping: 0.08 });
  straps.settle([0, -g, 0]);
  let last = -1,
    slide = 0,
    speed = 0;
  const out = [];
  for (const t of times) {
    const gravity = felt(t),
      dt = last < 0 || t < last || t - last > 0.25 ? 0 : t - last;
    if (dt > 0) {
      straps.step(dt, gravity);
      const along = gravity[2];
      if (speed !== 0 || Math.abs(along) > 0.15 * g) {
        const friction = -Math.sign(speed || along) * 0.12 * g;
        speed += (along + friction) * dt;
        if (Math.sign(speed) !== Math.sign(along) && Math.abs(along) < 0.15 * g) speed = 0;
        slide = Math.min(0.09, Math.max(-0.02, slide + speed * dt));
        if (slide === 0.09 || slide === -0.02) speed = 0;
      }
    } else if (t < last || last < 0) {
      straps.settle(gravity);
      slide = 0;
      speed = 0;
    }
    last = t;
    out.push([...straps.angles, slide]);
  }
  return out;
}

test('seek and LooseObject give the film loop the same numbers frame by frame', () => {
  const straps = new HangingStraps({ lengths: 0.69, count: 2, damping: 0.08 }),
    cup = new LooseObject({ stops: [-0.02, 0.09] });
  const now = frames.map((t) => {
    const gravity = felt(t);
    straps.seek(t, gravity);
    cup.seek(t, gravity[2]);
    return [...straps.angles, cup.position];
  });
  assert.deepEqual(now, oldLoop(frames));
  assert.ok(
    now.some((r) => r[4] > 0.01),
    'the brake slid the cup',
  );
});

test('a curtain at rest hangs plumb: settled on plain gravity its turn is the identity', () => {
  const straps = new HangingStraps({ lengths: 0.69, count: 3 });
  straps.seek(0, [0, -g, 0]);
  for (let i = 0; i < 3; i++) assert.deepEqual(straps.rotationAt(i), [0, 0, 0, 1]);
  // Kept at rest for a second: still plumb.
  for (let k = 1; k <= 24; k++) straps.seek(k / 24, [0, -g, 0]);
  for (let i = 0; i < 3; i++)
    for (const [k, v] of straps.rotationAt(i).entries()) assert.ok(Math.abs(v - [0, 0, 0, 1][k]) < 1e-12);
});

test('rotationAt turns the bob as the angles say: towards +z (forward) and +x (left)', () => {
  const straps = new HangingStraps({ lengths: 1 });
  straps.angles[0] = 0.3; // forward
  const [x, y, z, w] = straps.rotationAt(0);
  // The pivot-to-bob vector (0, -1, 0) turned: forward by 0.3 rad.
  const v = [0, -1, 0],
    u = [x, y, z],
    t = [2 * (u[1] * v[2] - u[2] * v[1]), 2 * (u[2] * v[0] - u[0] * v[2]), 2 * (u[0] * v[1] - u[1] * v[0])];
  const r = [
    v[0] + w * t[0] + u[1] * t[2] - u[2] * t[1],
    v[1] + w * t[1] + u[2] * t[0] - u[0] * t[2],
    v[2] + w * t[2] + u[0] * t[1] - u[1] * t[0],
  ];
  assert.ok(Math.abs(r[2] - Math.sin(0.3)) < 1e-12 && Math.abs(r[1] + Math.cos(0.3)) < 1e-12, `bob at ${r}`);
  straps.angles[0] = 0;
  straps.angles[1] = 0.2; // left
  const q = straps.rotationAt(0);
  assert.ok(Math.abs(q[2] - Math.sin(0.1)) < 1e-12, 'about the forward axis');
  assert.throws(() => straps.rotationAt(1), RangeError);
});

test('a seek back, or a jump on of more than the gap, hangs the straps at rest along the gravity of that moment', () => {
  const straps = new HangingStraps({ lengths: 0.69 });
  straps.seek(0, [0, -g, 0]);
  straps.seek(0.1, [3, -g, 0]);
  assert.notEqual(straps.angles[1], Math.atan2(3, g), 'a frame on: it swings towards the pull');
  straps.seek(5, [3, -g, 0]);
  assert.ok(Math.abs(straps.angles[1] - Math.atan2(3, g)) < 1e-12, 'jumped on: it hangs along the felt gravity');
  straps.seek(1, [0, -g, 2]);
  assert.ok(Math.abs(straps.angles[0] - Math.atan2(2, g)) < 1e-12);
  assert.throws(() => straps.seek(NaN, [0, -g, 0]), RangeError);
  assert.throws(() => new LooseObject({ staticFriction: 0.1, kineticFriction: 0.2 }), RangeError);
});

test('a clock that starts before 0 (a train placed before the line) steps frame to frame, not reset every frame', () => {
  const straps = new HangingStraps({ lengths: 0.69 });
  const cup = new LooseObject({ staticFriction: 0.15, kineticFriction: 0.12, stops: [-0.02, 0.09] });
  straps.seek(-66, [0, -g, 0]);
  straps.seek(-65.9, [3, -g, 0]);
  assert.notEqual(straps.angles[0], Math.atan2(3, g), 'a frame on from -66: it swings, it is not reset');
  cup.seek(-66, 0);
  cup.seek(-65.96, 3);
  cup.seek(-65.92, 3);
  assert.ok(cup.speed !== 0 || cup.position !== 0, 'a pull on a negative clock moves the cup');
});
