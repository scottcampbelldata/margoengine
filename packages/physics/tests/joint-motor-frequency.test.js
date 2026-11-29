// A motor in the acceleration model (`frequency`, `dampingRatio`) rings at its stated frequency about the joint, for a body
// off the axis too: a door on its hinge swings about the hinge, so the spring's rate is per unit of what the hinge turns
// with its locks holding (the Schur complement of the locks), not per unit of the door's turn about its own centre. Before
// the fix a 1 m door's 1 Hz motor rang at 0.28 Hz (sqrt of 0.25 / 3.25, its inertia about its centre over the hinge's).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

await Physics.load();

const h = 1 / 60;

/** Steps until the door's turn speed first falls back through zero: half a period of an undamped spring from rest. */
function halfPeriod(offset, mass, dof) {
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    base = physics.addBody(null, { type: 'fixed', colliders: { shape: 'sphere', radius: 0.1 } }),
    door = physics.addBody(null, {
      position: [offset, 0, 0],
      colliders: { shape: 'box', halfExtents: [0.5, 0.05, 0.05], mass },
    }),
    joint = physics.addJoint(
      base,
      door,
      dof
        ? { type: 'generic', anchorB: [-offset, 0, 0], locked: ['linX', 'linY', 'linZ', 'angX', 'angY'] }
        : { type: 'revolute', axis: [0, 0, 1], anchorA: [0, 0, 0], anchorB: [-offset, 0, 0] },
    ),
    motor = { targetPosition: 0.2, frequency: 1, dampingRatio: 0 };
  if (dof) joint.setAxisMotor(dof, motor);
  else joint.setMotor(motor);
  let moving = false;
  for (let i = 1; i <= 600; i++) {
    physics.step();
    const w = door.angularVelocity[2];
    if (w > 1e-6) moving = true;
    else if (moving) {
      physics.dispose();
      return i * h;
    }
  }
  physics.dispose();
  return Infinity;
}

test('a frequency motor rings at its frequency about the hinge, whatever the body, its mass and its offset', () => {
  // Half of 1 s, within two steps (the crossing is read to a step, and the soft step shifts the frequency by (w h)^2 / 12).
  for (const [offset, mass, dof] of [
    [0, 3],
    [1, 3],
    [1, 30],
    [2.5, 0.5],
    [1, 3, 'angZ'],
  ]) {
    const half = halfPeriod(offset, mass, dof);
    assert.ok(Math.abs(half - 0.5) <= 2 * h, `${dof ?? 'hinge'} offset ${offset} m, ${mass} kg: half period ${half} s`);
  }
});
