// Joints that break: a load past the limit ends the joint, once, with an event; below it the joint holds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

function hang(options) {
  const physics = new Physics(null);
  const anchor = physics.addBody(null, { type: 'fixed' });
  const weight = physics.addBody(null, {
    position: [0, -2, 0],
    colliders: { shape: 'sphere', radius: 0.25, mass: 10 },
  });
  const joint = physics.addJoint(anchor, weight, { type: 'spherical', anchorB: [0, 2, 0], ...options });
  return { physics, anchor, weight, joint };
}

test('a hanging weight of 98.1 N breaks a 50 N joint, once, and holds under a 200 N one', async () => {
  await Physics.load();
  const broken = hang({ breakForce: 50 });
  const events = [];
  broken.physics.on('jointbreak', (e) => events.push(e));
  for (let i = 0; i < 120; i++) broken.physics.step();
  assert.equal(broken.joint.broken, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].joint, broken.joint);
  assert.equal(events[0].bodyB, broken.weight);
  assert.ok(broken.weight.position[1] < -10, `falls free: ${broken.weight.position[1]}`);
  const held = hang({ breakForce: 200 });
  for (let i = 0; i < 240; i++) held.physics.step();
  assert.equal(held.joint.broken, false);
  assert.ok(Math.abs(held.weight.position[1] + 2) < 0.01, `holds: ${held.weight.position[1]}`);
  broken.physics.dispose();
  held.physics.dispose();
});

test('a soft joint breaks too: its locks hold by spring rows, and their load is what breaks it', async () => {
  await Physics.load();
  // The same 98.1 N weight on a ball joint gone soft (4 Hz): its sliding locks are spring rows now, which carry the load.
  const soft = (breakForce) => {
    const rig = hang({ breakForce, softness: { hertz: 4, damping: 1 } });
    for (let i = 0; i < 240; i++) rig.physics.step();
    return rig;
  };
  const weak = soft(50),
    strong = soft(200);
  assert.equal(weak.joint.broken, true, 'a 50 N soft joint breaks under 98.1 N');
  assert.ok(weak.weight.position[1] < -10, `and the weight falls free: ${weak.weight.position[1]}`);
  assert.equal(strong.joint.broken, false, 'a 200 N soft joint holds');
  // It sags g / omega^2 = 15.5 mm and holds there.
  const sag = 9.81 / (2 * Math.PI * 4) ** 2;
  assert.ok(Math.abs(strong.weight.position[1] + 2 + sag) < 0.003, `holds at its sag: ${strong.weight.position[1]}`);
  // Broken at once by a limit below any load, as a solver that judges its own failure does.
  const now = soft(1e6);
  now.joint.setBreakLimits(1e-30, 1e-30);
  now.physics.step();
  assert.equal(now.joint.broken, true, 'a soft joint whose limits drop below its load breaks on the next step');
  for (const rig of [weak, strong, now]) rig.physics.dispose();
});

test('a torque limit counts the angular rows: a beam held level by a fixed joint', async () => {
  await Physics.load();
  const build = (breakTorque) => {
    const physics = new Physics(null);
    const wall = physics.addBody(null, { type: 'fixed' });
    const beam = physics.addBody(null, { position: [2, 0, 0], colliders: { shape: 'sphere', radius: 0.25, mass: 10 } });
    const joint = physics.addJoint(wall, beam, { type: 'fixed', anchorA: [0, 0, 0], anchorB: [-2, 0, 0], breakTorque });
    return { physics, joint, beam };
  };
  // 10 kg at 2 m: about 196 N m.
  const weak = build(100),
    strong = build(400);
  for (let i = 0; i < 120; i++) {
    weak.physics.step();
    strong.physics.step();
  }
  assert.equal(weak.joint.broken, true);
  assert.equal(strong.joint.broken, false);
  weak.physics.dispose();
  strong.physics.dispose();
});

test('a broken joint lets its bodies collide, repair puts it back, and limits check their input', async () => {
  await Physics.load();
  const { physics, anchor, weight, joint } = hang({ breakForce: 50 });
  assert.deepEqual(joint.breakLimits, [50, Infinity]);
  for (let i = 0; i < 10; i++) physics.step();
  assert.equal(joint.broken, true);
  joint.setBreakLimits(Infinity);
  joint.repair();
  assert.equal(joint.broken, false);
  weight.setPosition([0, -2, 0]);
  weight.setLinearVelocity([0, 0, 0]);
  for (let i = 0; i < 120; i++) physics.step();
  assert.ok(Math.abs(weight.position[1] + 2) < 0.05, `held again: ${weight.position[1]}`);
  assert.throws(() => joint.setBreakLimits(0), { code: 'unsupported' });
  assert.throws(() => joint.setBreakLimits(10, -1), { code: 'unsupported' });
  assert.throws(() => physics.addJoint(anchor, weight, { type: 'spherical', breakForce: NaN }), {
    code: 'unsupported',
  });
  physics.dispose();
});

test('breaking is deterministic', async () => {
  await Physics.load();
  const run = () => {
    const { physics } = hang({ breakForce: 60 });
    for (let i = 0; i < 200; i++) physics.step();
    const hash = physics.kernel.hash;
    physics.dispose();
    return hash;
  };
  assert.equal(run(), run());
});
