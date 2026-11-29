// KB-PHYS-POSEROUND1 stage 3: what is written over the kernel (a character controller, a ray-cast car, a pulley) keeps working
// across origin shifts. Each scene runs twice, at home and built 2 km out under an origin of 2 km, the origin following the
// scene by 2 m grains past 4 m in both. The far run stores the same words as the home run whenever the attachment reads and writes
// scene points through the kernel's converting methods, so the two must agree to the rounding of a double add.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics, PulleyJoint, Vehicle } from '../dist/index.js';

const O = 2048;
const close = (a, b, what) => {
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) <= 1e-9, `${what}: ${a} against ${b}`);
};

async function twice(build, seconds, follow) {
  await Physics.load();
  const out = [];
  for (const far of [false, true]) {
    const physics = new Physics(null, far ? { origin: [O, 0, 0] } : {}),
      at = (p) => (far ? [p[0] + O, p[1], p[2]] : [...p]),
      scene = build(physics, at);
    let shifts = 0;
    for (let i = 0; i < seconds * 60; i++) {
      {
        const p = follow(scene),
          o = physics.origin,
          d = [0, 1, 2].map((k) => p[k] - o[k]);
        if (d.some((v) => Math.abs(v) > 4)) {
          physics.shiftOrigin(d.map((v) => (Math.abs(v) > 4 ? Math.round(v / 2) * 2 : 0)));
          shifts++;
        }
      }
      physics.step();
    }
    out.push({ scene, shifts, origin: physics.origin, home: (p) => (far ? [p[0] - O, p[1], p[2]] : p) });
  }
  return out;
}

test('a character controller walks across shifts as it walks at home', async () => {
  const [home, far] = await twice(
    (physics, at) => {
      physics.addBody(null, {
        type: 'fixed',
        position: at([0, -0.5, 0]),
        colliders: { shape: 'box', halfExtents: [60, 0.5, 4] },
      });
      const body = physics.addBody(null, {
        type: 'kinematicPosition',
        position: at([-24, 0.9, 0]),
        colliders: { shape: 'capsule', halfHeight: 0.5, radius: 0.3 },
      });
      const controller = physics.createCharacterController(body, {});
      physics.on('beforestep', () => controller.walk([6, 0, 0]));
      return { body, controller };
    },
    8,
    (s) => s.body.position,
  );
  assert.ok(far.shifts >= 2 && far.shifts === home.shifts, `${far.shifts} shifts`);
  assert.equal(far.scene.controller.grounded, home.scene.controller.grounded);
  close(far.home(far.scene.body.position), home.scene.body.position, 'walker');
  assert.ok(home.scene.body.position[0] > 20);
});

test('a ray-cast car drives across shifts as it drives at home', async () => {
  const [home, far] = await twice(
    (physics, at) => {
      physics.addBody(null, {
        type: 'fixed',
        position: at([0, -0.5, 0]),
        colliders: { shape: 'box', halfExtents: [200, 0.5, 50] },
      });
      const chassis = physics.addBody(null, {
        position: at([0, 1, 0]),
        colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 },
      });
      const car = Vehicle.car(physics, chassis);
      physics.on('beforestep', () => car.setInput({ throttle: 1, steer: 0 }));
      return { chassis, car };
    },
    6,
    (s) => s.chassis.position,
  );
  assert.ok(far.shifts >= 1 && far.shifts === home.shifts, `${far.shifts} shifts`);
  assert.ok(
    Math.abs(far.scene.car.speed - home.scene.car.speed) <= 1e-9,
    `${far.scene.car.speed} ${home.scene.car.speed}`,
  );
  close(far.home(far.scene.chassis.position), home.scene.chassis.position, 'chassis');
});

test('a pulley whose grounds are scene points swings across shifts as at home', async () => {
  const [home, far] = await twice(
    (physics, at) => {
      const a = physics.addBody(null, {
          position: at([-1, 1, 0]),
          colliders: { shape: 'sphere', radius: 0.2, mass: 3 },
        }),
        b = physics.addBody(null, {
          position: at([1, 1, 0]),
          linearVelocity: [9, 0, 0],
          colliders: { shape: 'sphere', radius: 0.2, mass: 1 },
        });
      new PulleyJoint(physics, a, b, { groundA: at([-1, 3, 0]), groundB: at([1, 3, 0]) });
      return { a, b };
    },
    4,
    (s) => s.b.position,
  );
  close(far.home(far.scene.a.position), home.scene.a.position, 'heavy side');
  close(far.home(far.scene.b.position), home.scene.b.position, 'light side');
  assert.ok(home.scene.a.position[1] < 1, 'the heavy side fell');
});
