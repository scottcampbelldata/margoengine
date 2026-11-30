// DYN-03 point 7 (docs/physics-parity-bar.md P3): placed events and target tracks on joints, for film. A track drives a
// hinge through its own capped motor: the hinge follows a keyed curve within the lag a critically damped spring with speed
// feed-forward leaves (about the curve's acceleration over (2 pi f)^2), never pushes past its cap, and replays bit for bit
// from a snapshot. Cues land on the step their time falls in: a break, a repair, limits, a motor, on and off.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { directJoints } from '../dist/joints.js';

await Physics.load();

const h = 1 / 60;

// A rotor on a hinge about z to a fixed base, no gravity: the hinge angle is the rotor's turn about z.
function hinge(options = {}) {
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    base = physics.addBody(null, { type: 'fixed', colliders: { shape: 'sphere', radius: 0.2 } }),
    rotor = physics.addBody(null, {
      position: [1, 0, 0],
      colliders: { shape: 'box', halfExtents: [0.5, 0.05, 0.05], mass: 3 },
    }),
    joint = physics.addJoint(base, rotor, {
      type: 'revolute',
      axis: [0, 0, 1],
      anchorA: [0, 0, 0],
      anchorB: [-1, 0, 0],
      ...options,
    });
  const angle = () => {
    const q = rotor.rotation;
    return 2 * Math.atan2(q[2], q[3]);
  };
  return { physics, base, rotor, joint, angle };
}

test('a smooth track: the hinge follows the keyed curve within its derived lag and rests on the last key', () => {
  const { physics, joint, angle } = hinge();
  const director = directJoints(physics),
    times = [0, 1, 2, 3],
    values = [0, 1.2, -0.4, 0.8],
    f = 5;
  director.track(joint, { times, values, frequency: f });
  // The curve's acceleration: the Hermite pieces of this curve peak below |a| = 6 rad/s^2 (checked below by differences).
  let worst = 0,
    peakAccel = 0;
  for (let i = 0; i < 200; i++) {
    physics.step();
    const t = (i + 1) * h;
    if (t <= 3) {
      const ref = sampleRef(times, values, t);
      worst = Math.max(worst, Math.abs(angle() - ref));
    }
  }
  for (let t = 0.005; t < 3; t += 0.005) {
    const a =
      (sampleRef(times, values, t + 0.005) - 2 * sampleRef(times, values, t) + sampleRef(times, values, t - 0.005)) /
      2.5e-5;
    peakAccel = Math.max(peakAccel, Math.abs(a));
  }
  // The lag of e'' + 2 w e' + w^2 e = x'' is at most |x''|max / w^2 with no overshoot at critical damping; the implicit step
  // adds one step's travel of the spring at most (|x'| h with |x'| < 2.5 rad/s here).
  const w = 2 * Math.PI * f,
    bound = peakAccel / (w * w) + 2.5 * h;
  assert.ok(worst < bound, `lag ${worst} over its bound ${bound} (peak acceleration ${peakAccel})`);
  assert.ok(worst > 1e-4, 'the hinge is driven by a motor, not placed on the curve');
  // After the last key the motor holds 0.8 at rest.
  assert.ok(Math.abs(angle() - 0.8) < 1e-3, `rests at ${angle()}`);
  physics.dispose();
});

test('a linear track meets every key; a capped track lags but never pushes past its cap', () => {
  const fast = hinge();
  directJoints(fast.physics).track(fast.joint, {
    times: [0, 0.5, 1],
    values: [0, 1, 1],
    interpolation: 'linear',
    frequency: 8,
  });
  for (let i = 0; i < 90; i++) fast.physics.step();
  assert.ok(Math.abs(fast.angle() - 1) < 2e-3, `linear track ends at ${fast.angle()}`);
  fast.physics.dispose();

  const capped = hinge(),
    cap = 0.05;
  directJoints(capped.physics).track(capped.joint, { times: [0, 0.5], values: [0, 1], maxForce: cap });
  let most = 0;
  for (let i = 0; i < 30; i++) {
    capped.physics.step();
    most = Math.max(most, Math.abs(capped.joint.torque[2]));
  }
  // The rotor's inertia about the hinge: a 1 x 0.1 x 0.1 box of 3 kg, its centre 1 m out: 3 (1 + 0.01) / 12 + 3.
  const inertia = (3 * 1.01) / 12 + 3;
  // From rest under at most `cap`, it turns at most cap t^2 / (2 I) in 0.5 s.
  const reach = (cap * 0.25) / (2 * inertia);
  assert.ok(capped.angle() <= reach * (1 + 1e-3), `capped track turned ${capped.angle()}, the cap allows ${reach}`);
  assert.ok(most <= cap * (1 + 1e-4), `motor torque ${most} over the cap ${cap}`);
  capped.physics.dispose();
});

test('cues land on their step: limits, a motor, a break with its event, a repair, off and on', () => {
  const { physics, joint, angle } = hinge();
  const director = directJoints(physics),
    breaks = [];
  physics.on('jointbreak', (event) => breaks.push([physics.stepCount, event.joint === joint]));
  director
    .cue(joint, { at: 0.25, motor: { targetVelocity: 2, damping: 1e4, model: 'force', maxForce: 50 } })
    .cue(joint, { at: 0.25, limits: [-0.5, 0.3] })
    .cue(joint, { at: 1, break: true })
    .cue(joint, { at: 1.5, repair: true })
    .cue(joint, { at: 2, enabled: false })
    .cue(joint, { at: 2.5, enabled: true });
  assert.equal(director.pendingCues().length, 6);
  for (let i = 0; i < 15; i++) physics.step();
  assert.equal(angle(), 0, 'nothing moves before the first cue at 0.25 s (step 15)');
  physics.step();
  assert.ok(angle() > 0, 'the motor cue runs at the start of step 15');
  for (let i = 0; i < 44; i++) physics.step();
  assert.ok(Math.abs(angle() - 0.3) < 2e-2, `the limit cue stops it at 0.3 (${angle()})`);
  assert.equal(joint.broken, false, 'the break cue at 1 s waits for step 60');
  physics.step();
  assert.equal(joint.broken, true, 'the break cue ran before step 60');
  assert.deepEqual(breaks, [[61, true]], 'one jointbreak, raised after the step it broke in');
  assert.deepEqual(joint.force, [0, 0, 0], 'a broken joint carries no load');
  for (let i = 0; i < 30; i++) physics.step();
  assert.equal(joint.broken, false, 'the repair cue at 1.5 s');
  for (let i = 0; i < 30; i++) physics.step();
  assert.equal(joint.enabled, false);
  for (let i = 0; i < 30; i++) physics.step();
  assert.equal(joint.enabled, true);
  assert.equal(director.pendingCues().length, 0);
  physics.dispose();
});

test('a directed shot replays bit for bit from a snapshot', () => {
  const run = () => {
    const { physics, joint, rotor } = hinge();
    directJoints(physics)
      .track(joint, { times: [0, 1, 2], values: [0, 1, -1] })
      .cue(joint, { at: 1.5, break: true });
    return { physics, rotor };
  };
  const a = run();
  for (let i = 0; i < 40; i++) a.physics.step();
  const snap = a.physics.takeSnapshot();
  for (let i = 0; i < 100; i++) a.physics.step();
  const first = [...a.rotor.position, ...a.rotor.rotation, ...a.rotor.angularVelocity];
  a.physics.restoreSnapshot(snap);
  for (let i = 0; i < 100; i++) a.physics.step();
  assert.deepEqual([...a.rotor.position, ...a.rotor.rotation, ...a.rotor.angularVelocity], first, 'after a restore');
  const b = run();
  for (let i = 0; i < 140; i++) b.physics.step();
  assert.deepEqual([...b.rotor.position, ...b.rotor.rotation, ...b.rotor.angularVelocity], first, 'a second world');
  a.physics.dispose();
  b.physics.dispose();
});

test('a cue or track the joint would refuse is refused when placed, with a coded error', () => {
  const { physics, joint } = hinge();
  const director = directJoints(physics);
  for (let i = 0; i < 10; i++) physics.step();
  const refused = (fn, pattern) => assert.throws(fn, (e) => e.code === 'unsupported' && pattern.test(e.message));
  refused(() => director.cue(joint, { at: 0.1, break: true }), /now .* or later/);
  refused(() => director.cue(joint, { at: Number.NaN, break: true }), /at is a time/);
  refused(() => director.cue(joint, { at: 1 }), /one action/);
  refused(() => director.cue(joint, { at: 1, break: true, repair: true }), /one action/);
  refused(() => director.cue(joint, { at: 1, motor: { dof: 'linX', targetVelocity: 1 } }), /locks linX/);
  refused(() => director.cue(joint, { at: 1, motor: { targetVelocity: Number.NaN } }), /targetVelocity/);
  refused(() => director.cue(joint, { at: 1, limits: [1, 0] }), /min <= max/);
  refused(() => director.cue(joint, { at: 1, enabled: 'yes' }), /true or false/);
  refused(() => director.track(joint, { times: [0, 0], values: [0, 1] }), /times rise/);
  refused(() => director.track(joint, { times: [0], values: [Number.POSITIVE_INFINITY] }), /finite/);
  refused(() => director.track(joint, { times: [0, 1], values: [0] }), /same length/);
  refused(() => director.track(joint, { times: [0], values: [0], frequency: -1 }), /frequency/);
  refused(() => director.track(joint, { times: [0], values: [0], interpolation: 'cubic' }), /interpolation/);
  assert.equal(director.pendingCues().length, 0);
  physics.dispose();
});

// The reference curve, written out here apart from the entry: cubic Hermite, Catmull-Rom slopes, zero at the ends.
function sampleRef(times, values, t) {
  const n = times.length - 1;
  if (t >= times[n]) return values[n];
  if (t <= times[0]) return values[0];
  let i = 0;
  while (times[i + 1] <= t) i++;
  const m = (k) => (k <= 0 || k >= n ? 0 : (values[k + 1] - values[k - 1]) / (times[k + 1] - times[k - 1]));
  const d = times[i + 1] - times[i],
    s = (t - times[i]) / d;
  return (
    (2 * s ** 3 - 3 * s ** 2 + 1) * values[i] +
    (s ** 3 - 2 * s ** 2 + s) * d * m(i) +
    (-2 * s ** 3 + 3 * s ** 2) * values[i + 1] +
    (s ** 3 - s ** 2) * d * m(i + 1)
  );
}

test("a joint's force is its island's, at the substeps the island steps at", () => {
  // A 10 kg block hung from a fixed body by a fixed joint, its island asked for 28 substeps on top of the world's 4: the
  // joint carries its weight. Its impulses are per substep of the island, 32 a step: read over the world's 4 the force
  // came out an eighth of the weight.
  for (const extra of [0, 28]) {
    const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60, substeps: 4 }),
      anchor = physics.addBody(null, { type: 'fixed', position: [0, 2, 0], colliders: [] }),
      block = physics.addBody(null, {
        position: [0, 1, 0],
        colliders: { shape: 'box', halfExtents: [0.1, 0.1, 0.1], mass: 10 },
      });
    block.additionalSubsteps = extra;
    const joint = physics.addJoint(anchor, block, { type: 'fixed', anchorA: [0, -1, 0] });
    for (let k = 0; k < 60; k++) physics.step(1 / 60);
    assert.ok(Math.abs(joint.force[1] - 98.1) < 0.5, `${extra} extra substeps: ${joint.force[1]} N against 98.1`);
    physics.dispose();
  }
});
