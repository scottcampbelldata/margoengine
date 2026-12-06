// One generic joint with limits on two or three of its turning axes at once: each axis stops at its own edge.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

function spin(axes, spinOf) {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const wall = physics.addBody(null, { type: 'fixed' });
  const body = physics.addBody(null, { colliders: { shape: 'sphere', radius: 0.3, mass: 1 } });
  const limits = {};
  for (const dof of axes) limits[dof] = [-0.3, 0.3];
  physics.addJoint(wall, body, { type: 'generic', locked: ['linX', 'linY', 'linZ'], limits });
  body.setAngularVelocity(spinOf);
  for (let i = 0; i < 90; i++) physics.step();
  const q = body.rotation;
  physics.dispose();
  return q;
}
// A turn of 0.3 rad about one axis has the quaternion component sin(0.15) about it.
const EDGE = Math.sin(0.15);
const near = (actual, expected, bound, message) =>
  assert.ok(Math.abs(actual - expected) <= bound, `${message}: ${actual} is not within ${bound} of ${expected}`);

test('limits on all three turning axes stop a spin about each at 0.3 rad, alone', async () => {
  await Physics.load();
  for (const [k, axis] of [
    [0, [3, 0, 0]],
    [1, [0, 3, 0]],
    [2, [0, 0, 3]],
  ]) {
    const q = spin(['angX', 'angY', 'angZ'], axis);
    near(q[k], EDGE, 0.01, `axis ${k} stops at its edge`);
    for (const other of [0, 1, 2].filter((j) => j !== k)) near(q[other], 0, 0.01, `axis ${other} stays put`);
  }
  // The same spin in the other direction stops at the other edge.
  const back = spin(['angX', 'angY', 'angZ'], [0, -3, 0]);
  near(back[1], -EDGE, 0.01, 'the minimum edge');
});

// The measures a ball joint's limits hold (kernel joints.rs, swing_twist_rows): q = swing twist, the twist about X is
// 2 atan2(q.x, q.w), and the swing is the rotation vector phi (X x a) / |X x a| that takes X to a, frame B's X in frame A.
// Quaternion parts are these measures only while the other turns are small (KB-PHYS-BALLLIMITREAD1).
function swingTwist([x, y, z, w]) {
  const a = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  const sine = Math.hypot(a[1], a[2]);
  const g = sine > 1e-9 ? Math.atan2(sine, a[0]) / sine : 1;
  return { twist: 2 * Math.atan2(x, w), swingY: -a[2] * g, swingZ: a[1] * g };
}
const times = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + bw * ax + ay * bz - az * by,
  aw * by + bw * ay + az * bx - ax * bz,
  aw * bz + bw * az + ax * by - ay * bx,
  aw * bw - ax * bx - ay * by - az * bz,
];
const about = (k, angle) => {
  const q = [0, 0, 0, Math.cos(angle / 2)];
  q[k] = Math.sin(angle / 2);
  return q;
};
// A stop within 0.02 rad of its 0.3 rad edge; a joint pushed 10 percent past it (0.33) misses by 0.03 and fails.
const STOP = 0.02;

test('the limit measures read a known swing and twist, and a joint 10 percent past its edge fails the stop', () => {
  for (const [twist, swing] of [
    [0.3, 0.3],
    [0.3, 0.33],
    [0.33, 0.3],
    [-0.3, 0.6],
  ]) {
    const read = swingTwist(times(about(1, swing), about(0, twist)));
    near(read.twist, twist, 1e-6, 'twist');
    near(read.swingY, swing, 1e-6, 'swing across Y');
    near(read.swingZ, 0, 1e-6, 'no swing across Z');
  }
  const past = swingTwist(times(about(1, 0.33), about(0, 0.33)));
  for (const measure of [past.twist, past.swingY])
    assert.ok(Math.abs(measure - 0.3) > STOP, `0.33 rad must miss the stop: ${measure}`);
});

test('limits on two axes hold both at once, and a free third turns freely', async () => {
  await Physics.load();
  const q = spin(['angX', 'angY'], [3, 3, 0]);
  const read = swingTwist(q);
  near(read.twist, 0.3, STOP, 'X (the twist) stops at its edge');
  near(read.swingY, 0.3, STOP, 'Y (the swing across Y) stops at its edge');
  const free = spin(['angX', 'angY'], [0, 0, 3]);
  // Z has no limit: three seconds at 3 rad/s is past half a turn, so the sine of half the angle is not the edge.
  assert.ok(Math.abs(free[2]) > 0.5 || Math.abs(free[3]) < 0.9, `a free axis keeps turning: ${free}`);
});
