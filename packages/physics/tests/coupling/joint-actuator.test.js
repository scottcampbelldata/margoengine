// DYN-03 point 4 (docs/physics-parity-bar.md P3), the joint side of LIFE-07 <-> DYN-03 "actuator force and load"
// (docs/physics-solvers.md): an actuator drives a joint axis with a capped motor torque and reads back the joint's load
// (`joint.torque`) and speed, both ways each step. The motor is internal to the two bodies, so their angular and linear
// momentum stay zero; each body gains the torque impulse; the load read back is the torque put in. With a DC motor's
// torque-speed line (tau = stall (1 - w / free)) closing the loop through the joint's speed, the speed follows the line's
// own discrete solution step for step.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';

await Physics.load();

const h = 1 / 60;
// Spheres of radius 0.5: I = 2/5 m r^2, so 0.6 kg m^2 for the 6 kg stator and 0.2 for the 2 kg rotor about any axis.
const STATOR = 0.6;
const ROTOR = 0.2;
const REDUCED = (STATOR * ROTOR) / (STATOR + ROTOR); // 0.15: the inertia the motor's relative turn sees

function drive() {
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    stator = physics.addBody(null, { colliders: { shape: 'sphere', radius: 0.5, mass: 6 } }),
    rotor = physics.addBody(null, { position: [0, 0, 1.2], colliders: { shape: 'sphere', radius: 0.5, mass: 2 } }),
    // A velocity target the motor never reaches, so it always pushes with the whole of its cap.
    joint = physics.addJoint(stator, rotor, {
      type: 'revolute',
      axis: [0, 0, 1],
      anchorA: [0, 0, 0.6],
      anchorB: [0, 0, -0.6],
      motor: { targetVelocity: 1e3, damping: 1e6, model: 'force', maxForce: 0 },
    });
  const momentum = () => {
    const a = stator.angularVelocity,
      b = rotor.angularVelocity,
      va = stator.linearVelocity,
      vb = rotor.linearVelocity;
    return {
      angular: [0, 1, 2].map((k) => STATOR * a[k] + ROTOR * b[k]),
      linear: [0, 1, 2].map((k) => 6 * va[k] + 2 * vb[k]),
      relative: b[2] - a[2],
    };
  };
  const torque = (cap) => joint.setMotor({ targetVelocity: 1e3, damping: 1e6, model: 'force', maxForce: cap });
  return { physics, stator, rotor, joint, momentum, torque };
}

test('a constant actuator torque: each body gains its impulse, the momentum stays zero, the load reads the torque', () => {
  const { physics, stator, rotor, joint, momentum, torque } = drive();
  torque(0.5);
  for (let i = 0; i < 60; i++) physics.step(h);
  // 0.5 N m for 1 s: 0.5 kg m^2/s each way, so the rotor turns at 2.5 rad/s and the stator back at 0.8333.
  assert.ok(Math.abs(rotor.angularVelocity[2] - 2.5) < 1e-4, `rotor ${rotor.angularVelocity[2]}`);
  assert.ok(Math.abs(stator.angularVelocity[2] + 0.5 / STATOR) < 1e-4, `stator ${stator.angularVelocity[2]}`);
  const m = momentum();
  for (const k of [0, 1, 2]) {
    assert.ok(Math.abs(m.angular[k]) < 1e-5, `angular momentum ${m.angular}`);
    assert.ok(Math.abs(m.linear[k]) < 1e-6, `linear momentum ${m.linear}`);
  }
  assert.ok(Math.abs(joint.torque[2] - 0.5) < 1e-4, `load ${joint.torque}`);
  physics.dispose();
});

test("a DC motor on the joint, two-way: torque from the joint speed in, load and speed out, on the line's own solution", () => {
  const { physics, joint, momentum, torque } = drive();
  const stall = 0.6,
    free = 8; // N m at rest, rad/s at no load
  let w = 0,
    expected = 0;
  for (let k = 0; k < 120; k++) {
    const tau = stall * (1 - w / free); // the actuator's torque at the speed it read
    torque(tau);
    physics.step(h);
    expected += (h * stall * (1 - expected / free)) / REDUCED; // the same line, stepped exactly
    w = momentum().relative; // the joint's speed back to the actuator
    assert.ok(Math.abs(joint.torque[2] - tau) < 1e-4 * stall, `step ${k}: load ${joint.torque[2]} against ${tau}`);
  }
  // 120 steps: w = free (1 - (1 - h stall / (I free))^120) = 7.9946 rad/s; the motor nears its no-load speed.
  const closed = free * (1 - (1 - (h * stall) / (REDUCED * free)) ** 120);
  assert.ok(Math.abs(expected - closed) < 1e-9);
  // The kernel's float32: one rounding (2^-24) of the speed a step, 120 steps: 120 * 6e-8 * 8 rad/s = 6e-5.
  assert.ok(Math.abs(w - closed) < 120 * 2 ** -24 * free, `speed ${w} against ${closed}`);
  const m = momentum();
  for (const k of [0, 1, 2]) assert.ok(Math.abs(m.angular[k]) < 1e-5, `angular momentum ${m.angular}`);
  physics.dispose();
});
