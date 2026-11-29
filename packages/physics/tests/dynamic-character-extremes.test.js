// DYN-07 point 5: the dynamic character at the ends of its range, a 5 cm toy to a 20 m giant, a balsa body to a
// steel one, over a long run: no NaN, no energy gain, and it settles; knocked flat it rights itself.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

await Physics.load();
const G = 9.81;

const world = (scale, density) => {
  const physics = new Physics(null);
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5 * scale, 0],
    colliders: { shape: 'box', halfExtents: [100 * scale, 0.5 * scale, 100 * scale], friction: 0.5 },
  });
  const radius = 0.3 * scale,
    halfHeight = 0.4 * scale,
    rest = radius + halfHeight,
    body = physics.addBody(null, {
      position: [0, rest + 0.5 * scale, 0],
      colliders: { shape: 'capsule', halfHeight, radius, density, friction: 0.5 },
    });
  return { physics, body, rest, character: physics.createDynamicCharacter(body) };
};
const energy = (body) => {
  const [vx, vy, vz] = body.linearVelocity;
  return body.mass * (0.5 * (vx * vx + vy * vy + vz * vz) + G * body.position[1]);
};
const finite = (body) =>
  [...body.position, ...body.rotation, ...body.linearVelocity, ...body.angularVelocity].every(Number.isFinite);

for (const scale of [0.05, 1, 20])
  for (const density of [1, 7850])
    test(`a ${scale} m-scale character of density ${density} drops, settles and never gains energy over 1,200 steps`, () => {
      const { physics, body, rest, character } = world(scale, density);
      const start = energy(body);
      let worst = -Infinity;
      for (let i = 0; i < 1200; i++) {
        character.update();
        physics.step();
        assert.ok(finite(body), `finite at step ${i}`);
        worst = Math.max(worst, energy(body) - start);
      }
      // Gravity and contact only: the energy can fall, never rise. The slack is float32 rounding of m g y.
      assert.ok(worst <= 1e-5 * Math.abs(start), `energy rose by ${worst} J from ${start} J`);
      assert.ok(Math.abs(body.position[1] - rest) < 0.02 * scale, `rests on the floor: ${body.position[1]} vs ${rest}`);
      assert.ok(character.grounded, 'grounded at rest');
      physics.dispose();
    });

// Below about 0.1 m the default 4 Hz upright spring cannot lift a fallen body against gravity: KB-PHYS-DYNCHARSMALL1.
for (const scale of [0.2, 20])
  test(`a ${scale} m-scale character knocked flat rights itself with nothing non-finite`, () => {
    const { physics, body, character } = world(scale, 1000);
    for (let i = 0; i < 60; i++) character.update(), physics.step();
    body.applyImpulse([body.mass * 6 * Math.sqrt(scale), 0, 0], [0, body.position[1] + 0.5 * scale, 0]);
    for (let i = 0; i < 1200; i++) {
      character.update();
      physics.step();
      assert.ok(finite(body), `finite at step ${i}`);
    }
    const [x, , z] = body.rotation;
    assert.ok(2 * Math.asin(Math.min(1, Math.hypot(x, z))) < 0.05, `upright again: ${body.rotation}`);
    physics.dispose();
  });
