// Soft limits: a joint with its own limit softness gives way past its edge as a spring of that frequency, and a rigid one does not.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

const swingOf = ([x, , z]) => Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (x * x + z * z))));

// The rod: 0.1 by 1 by 0.1 m at 10 kg/m^3, hung from its top end, pressed by 0.15 N m about z into a 0.4 rad cone.
const MASS = 0.1 * 1 * 0.1 * 10;
const INERTIA = (MASS * (0.1 * 0.1 + 1 * 1)) / 12 + MASS * 0.5 * 0.5;
const TORQUE = 0.15;
const EDGE = 0.4;
// What the cone's limit row measures past its edge (kernel joints.rs, cone_rows): the first-order distance
// (theta^2 - edge^2) / (2 theta) of a circular cone, which its spring holds at torque over stiffness.
const past = (theta) => (theta * theta - EDGE * EDGE) / (2 * theta);

function pressed(hertz, steps = 240, every = steps) {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const top = physics.addBody(null, { type: 'fixed', colliders: [] }),
    rod = physics.addBody(null, {
      position: [0, -0.5, 0],
      colliders: { shape: 'box', halfExtents: [0.05, 0.5, 0.05], density: 10 },
    }),
    joint = physics.addJoint(top, rod, { type: 'cone', anchorB: [0, 0.5, 0], axis: [0, -1, 0], swing: EDGE });
  if (hertz !== undefined) joint.setLimitSoftness(hertz, 1);
  // A steady torque into the limit, about the axis the cone's swing turns about.
  const read = [];
  for (let i = 1; i <= steps; i++) {
    rod.resetForces(false);
    rod.addTorque([0, 0, TORQUE]);
    physics.step();
    if (i % every === 0) read.push(swingOf(rod.rotation));
  }
  physics.dispose();
  return read;
}

test('a joint with its own limit softness gives way past its edge by torque over its spring, and a rigid one hardly', async () => {
  await Physics.load();
  const [rigid] = pressed();
  assert.ok(rigid - EDGE < 0.005, `rigid overshoot ${rigid - EDGE}`);
  // A limit that gives way as a spring of frequency omega about the rod's inertia I at its pivot comes to rest under a steady
  // torque tau at tau / (I omega^2): half the frequency, four times the give. Critically damped (zeta 1), it settles within
  // about 7 / omega, under 1 s at 1.5 Hz, so 3 s and 5 s read the same depth (KB-PHYS-SOFTLIMITAPPROACH1: a relaxing pass
  // took the spring's speed each substep, and the limit crept there over 40 s). A stiffness that did not scale with the
  // frequency squared misses the 1 percent bound at one of the two, and the ratio by far more than its 0.1.
  const give = {};
  for (const hertz of [3, 1.5]) {
    const [early, late] = pressed(hertz, 300, 60)
      .filter((_, i) => i === 2 || i === 4)
      .map(past);
    const spring = TORQUE / (INERTIA * (2 * Math.PI * hertz) ** 2);
    assert.ok(Math.abs(early - late) <= 1e-3 * late, `${hertz} Hz has not settled: ${early} at 3 s, ${late} at 5 s`);
    assert.ok(Math.abs(late / spring - 1) <= 0.01, `${hertz} Hz gives ${late} past its edge, its spring ${spring}`);
    give[hertz] = late;
  }
  assert.ok(Math.abs(give[1.5] / give[3] - 4) <= 0.1, `1.5 Hz gives ${give[1.5] / give[3]} times what 3 Hz does`);
});

test('limit softness checks its input, reads back, and 0 returns to a contact stiffness', async () => {
  await Physics.load();
  const physics = new Physics(null);
  const a = physics.addBody(null, { type: 'fixed', colliders: [] }),
    b = physics.addBody(null, { colliders: { shape: 'sphere', radius: 0.1 } }),
    joint = physics.addJoint(a, b, { type: 'cone', swing: 0.5 });
  joint.setLimitSoftness(4, 0.7);
  assert.deepEqual(
    joint.limitSoftness.map((x) => Math.round(x * 10) / 10),
    [4, 0.7],
  );
  joint.setLimitSoftness(0);
  assert.equal(joint.limitSoftness[0], 0);
  assert.throws(() => joint.setLimitSoftness(-1), { code: 'unsupported' });
  assert.throws(() => joint.setLimitSoftness(NaN), { code: 'unsupported' });
  assert.throws(() => joint.setLimitSoftness(3, 0), { code: 'unsupported' });
  physics.dispose();
});
