// KB-PHYS-POSEROUND1 stage 4: `recenter` keeps the world's zero under the scene by itself. Off by default.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';

const coded = (code) => (error) => error?.name === 'MargoError' && error.code === code;

/** The deck repro of tests/origin.test.js, with the zero left to `recenter`. */
function ride(start, seconds, options) {
  const physics = new Physics(null, options),
    deck = physics.addBody(null, {
      type: 'kinematicPosition',
      position: [start, 0, 0],
      colliders: { shape: 'box', halfExtents: [6, 0.25, 4], friction: 0.5 },
    }),
    box = physics.addBody(null, {
      position: [start, 0.5, 0],
      linearVelocity: [17, 0, 0],
      colliders: { shape: 'box', halfExtents: [0.25, 0.25, 0.25], friction: 0.5 },
    });
  let shifts = 0;
  physics.on('originshift', () => shifts++);
  for (let i = 1; i <= seconds * 60; i++) {
    deck.setNextPosition([start + (17 * i) / 60, 0, 0]);
    deck.setNextVelocity([17, 0, 0], [0, 0, 0]);
    physics.step();
  }
  return { slip: box.position[0] - deck.position[0], shifts, physics, deck, box };
}

test('recenter: true keeps a box on a deck 1 km and 100 km out riding as it does at home', async () => {
  await Physics.load();
  const home = ride(0, 60, { recenter: true }),
    far = ride(1000, 60, { origin: [1000, 0, 0], recenter: true }),
    farther = ride(100_000, 60, { origin: [100_000, 0, 0], recenter: true }),
    off = ride(1000, 60, {});
  assert.ok(home.shifts > 50 && far.shifts === home.shifts && farther.shifts === home.shifts, `${home.shifts} shifts`);
  assert.ok(Math.abs(off.slip) > 0.3, `${off.slip} m with recenter off`);
  assert.ok(Math.abs(home.slip) < 2.5e-3, `${home.slip} m`);
  assert.equal(far.slip, home.slip);
  assert.equal(farther.slip, home.slip);
  // The zero stays within the radius of the scene's middle, on whole grains.
  const away = home.deck.position[0] - home.physics.origin[0];
  assert.ok(Math.abs(away) <= 16 + 17 / 60, `${away} m`);
  assert.equal(home.physics.origin[0] % 8, 0);
});

test('recenter is off by default and changes nothing when off', async () => {
  await Physics.load();
  const plain = ride(1000, 2, {}),
    off = ride(1000, 2, { recenter: false });
  assert.equal(plain.physics.recenter, false);
  assert.equal(plain.shifts, 0);
  assert.deepEqual(plain.physics.origin, [0, 0, 0]);
  assert.equal(off.physics.kernel.hash, plain.physics.kernel.hash);
});

test('recenter can follow one body, and be turned on and off', async () => {
  await Physics.load();
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const still = physics.addBody(null, { position: [0, 0, 0], colliders: { shape: 'sphere', radius: 0.5 } }),
    flier = physics.addBody(null, {
      position: [3, 0, 0],
      linearVelocity: [0, 0, 60],
      colliders: { shape: 'sphere', radius: 0.5 },
    });
  physics.recenter = { follow: flier, radius: 32, grain: 16 };
  assert.deepEqual(physics.recenter, { follow: flier, radius: 32, grain: 16 });
  for (let i = 0; i < 60; i++) physics.step();
  assert.ok(physics.origin[2] >= 32 && physics.origin[2] % 16 === 0, `${physics.origin}`);
  assert.equal(physics.origin[0], 0);
  assert.ok(Math.abs(flier.position[2] - physics.origin[2]) <= 32 + 1, 'the zero follows the flier');
  assert.deepEqual(still.position, [0, 0, 0], 'a body left behind keeps its scene place');
  physics.recenter = false;
  const origin = physics.origin;
  for (let i = 0; i < 60; i++) physics.step();
  assert.deepEqual(physics.origin, origin);
});

test('recenter refuses a grain that is not a power of two, a radius under it and a world-stepped Physics', async () => {
  await Physics.load();
  for (const recenter of [{ grain: 6 }, { grain: 0 }, { radius: 4, grain: 8 }, { follow: {} }])
    assert.throws(() => new Physics(null, { recenter }), coded('unsupported'), JSON.stringify(recenter));
  const physics = new Physics(null, { recenter: true });
  assert.throws(
    () => new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics }),
    coded('unsupported'),
  );
  const stepped = new Physics(null);
  new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics: stepped });
  assert.throws(() => {
    stepped.recenter = true;
  }, coded('unsupported'));
});
