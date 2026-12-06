// DYN-03 point 1 (docs/physics-parity-bar.md P3): a ball joint's three turn limits are the twist about X and the two parts of
// the swing across it (Dobrowolski 2015), held exactly at any reach of the others, and the impulse and multibody tiers hold
// the same corner behind `physics.addJointTree`'s one `tier` option.
//
// The bounds. A torque presses a ball on an arm into the corner of all three limits; at rest each limit carries its share of
// it. A limit pressed past its edge pushes back as a soft row of 120 Hz (the standard tier's contacts), a spring of
// I w^2, w = 2 pi 120, so a torque |T| sinks a turn of inertia I by at most |T| / (I w^2): the twist, about the arm, turns the
// ball's own 0.036 kg m^2, 8.5e-5 rad under sqrt(3) N m; each swing part turns 1.036 kg m^2, 2.9e-6 rad, taken twice, as the
// two swing rows share their load at the corner. On the way in a limit is met at speed v and sinks at most v / w before it
// holds. A limit held on the wrong measure misses by far more: at this corner, twist 0.3 and swing (0.9, 0.5), the rotation
// vector's parts read (0.27, 0.97, 0.36), up to 0.14 rad off, which is where the rotation-vector limits of before stopped it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

await Physics.load();

const CORNER = { angX: 0.3, angY: 0.9, angZ: 0.5 };
const W = 2 * Math.PI * 120,
  T = Math.sqrt(3),
  SINK = { angX: T / (0.036 * W * W), angY: (2 * T) / (1.036 * W * W), angZ: (2 * T) / (1.036 * W * W) };

/** Twist about X and the swing's rotation vector across it, of a unit quaternion [x, y, z, w], the way the joint splits it. */
function swingTwist([x, y, z, w]) {
  if (w < 0) [x, y, z, w] = [-x, -y, -z, -w];
  const twist = 2 * Math.atan2(x, w);
  // Frame B's X in frame A.
  const ax = 1 - 2 * (y * y + z * z),
    ay = 2 * (x * y + w * z),
    az = 2 * (x * z - w * y),
    sine = Math.hypot(ay, az),
    phi = Math.atan2(sine, ax),
    g = sine > 1e-12 ? phi / sine : 1;
  return [twist, -az * g, ay * g];
}

/** A fixed post and a 1 kg ball of 0.3 m on a 1 m arm along X, joined at the origin by a ball joint limited to [-c, c] on each turn. */
function rig(physics) {
  const post = physics.addBody(null, { type: 'fixed', colliders: [] }),
    rod = physics.addBody(null, { position: [1, 0, 0], colliders: { shape: 'sphere', radius: 0.3, mass: 1 } });
  const limits = Object.fromEntries(Object.entries(CORNER).map(([k, c]) => [k, [-c, c]]));
  return {
    post,
    rod,
    link: { body: rod, joint: { type: 'spherical', anchorA: [0, 0, 0], anchorB: [-1, 0, 0], limits } },
  };
}

/** Presses the rod into the corner (+twist, +swing about Y, +swing about Z) and returns the largest overshoot and the rest. */
function press(tier) {
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    { post, rod, link } = rig(physics),
    tree = physics.addJointTree(post, [link], { tier });
  assert.equal(tree.tier, tier);
  assert.equal(tree.multibody === null, tier === 'impulse');
  rod.addTorque([1, 1, 1]);
  let over = 0,
    fastest = 0;
  for (let i = 0; i < 600; i++) {
    physics.step();
    const turn = swingTwist(rod.rotation);
    fastest = Math.max(fastest, Math.hypot(...rod.angularVelocity));
    ['angX', 'angY', 'angZ'].forEach((k, n) => (over = Math.max(over, Math.abs(turn[n]) - CORNER[k])));
  }
  return { over, fastest, rest: swingTwist(rod.rotation) };
}

for (const tier of ['impulse', 'multibody'])
  test(`a ball joint holds the corner of its twist and swing limits exactly, on the ${tier} tier`, () => {
    const { over, fastest, rest } = press(tier);
    ['angX', 'angY', 'angZ'].forEach((k, n) =>
      assert.ok(
        Math.abs(rest[n] - CORNER[k]) <= SINK[k],
        `${k} rests at ${rest[n]}, its limit ${CORNER[k]} within ${SINK[k]}`,
      ),
    );
    assert.ok(over <= fastest / W, `no turn passes its limit by more than v / w = ${fastest / W} (got ${over})`);
  });

test('the two tiers rest at the same corner, and a tier that is neither is refused with a coded error', () => {
  const a = press('impulse').rest,
    b = press('multibody').rest;
  a.forEach((v, n) => assert.ok(Math.abs(v - b[n]) <= 2 * Object.values(SINK)[n], `turn ${n}: ${v} against ${b[n]}`));
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    { post, link } = rig(physics);
  assert.throws(
    () => physics.addJointTree(post, [link], { tier: 'reduced' }),
    (e) => e.code === 'unsupported',
  );
});

test('a ball joint is the same state hash twice, and steps on to the same bits after a snapshot and restore', () => {
  const run = () => {
    const physics = new Physics(null, { gravity: [0, 0, 0] }),
      { post, rod, link } = rig(physics);
    physics.addJointTree(post, [link]);
    rod.addTorque([1, 1, 1]);
    for (let i = 0; i < 120; i++) physics.step();
    return physics;
  };
  const hashes = (physics, steps) => Array.from({ length: steps }, () => (physics.step(), physics.kernel.hash));
  const one = run(),
    two = run();
  assert.equal(one.kernel.hash, two.kernel.hash, 'two runs agree');
  const snapshot = one.takeSnapshot(),
    after = hashes(one, 60);
  one.restoreSnapshot(snapshot);
  assert.deepEqual(hashes(one, 60), after, 'restored, it steps on to the same bits');
});
