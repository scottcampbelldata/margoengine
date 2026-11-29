// KB-PHYS-POSEROUND1 stage 3: Physics.shiftOrigin, Physics.origin, the 'originshift' event and the `origin` option. A body far
// from the origin falls behind its own speed, as f32 poses 1 km out move in 6.1e-5 m grains: a box riding a deck at 17 m/s
// there slid 0.47 m a minute. With the world's zero kept under the deck the slip is the one at home.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';

const coded = (code) => (error) => error?.name === 'MargoError' && error.code === code;

/**
 * A deck driven at 17 m/s along x from `start`, a box resting on it at the deck's speed, for `seconds`; with `follow` the
 * origin is moved by 8 m grains whenever the deck is more than 16 m from it. Returns how far the box fell back along the
 * deck, and the shifts made.
 */
function ride(start, seconds, follow, origin) {
  const physics = new Physics(null, origin ? { origin } : {}),
    speed = 17,
    deck = physics.addBody(null, {
      type: 'kinematicPosition',
      position: [start, 0, 0],
      colliders: { shape: 'box', halfExtents: [6, 0.25, 4], friction: 0.5 },
    }),
    box = physics.addBody(null, {
      position: [start, 0.5, 0],
      linearVelocity: [speed, 0, 0],
      colliders: { shape: 'box', halfExtents: [0.25, 0.25, 0.25], friction: 0.5 },
    });
  let shifts = 0;
  const steps = Math.round(seconds * 60);
  for (let i = 1; i <= steps; i++) {
    if (follow) {
      const d = deck.position[0] - physics.origin[0];
      if (Math.abs(d) > 16) {
        physics.shiftOrigin([Math.round(d / 8) * 8, 0, 0]);
        shifts++;
      }
    }
    deck.setNextPosition([start + (speed * i) / 60, 0, 0]);
    deck.setNextVelocity([speed, 0, 0], [0, 0, 0]);
    physics.step();
  }
  return { slip: box.position[0] - deck.position[0], shifts, physics, box };
}

test('a box rides a deck at 17 m/s from 1 km and 100 km as it does at home once the origin follows it', async () => {
  await Physics.load();
  const home = ride(0, 60, true),
    far = ride(1000, 60, true, [1000, 0, 0]),
    farther = ride(100_000, 60, true, [100_000, 0, 0]),
    left = ride(1000, 60, false);
  assert.ok(home.shifts > 0 && far.shifts === home.shifts && farther.shifts === home.shifts, `${home.shifts} shifts`);
  // The regression: without the origin the box falls back 0.47 m in the minute.
  assert.ok(Math.abs(left.slip) > 0.3, `${left.slip} m without the origin`);
  assert.ok(Math.abs(home.slip) < 2.5e-3, `${home.slip} m at home`);
  // The far scenes store the same words as the home one, so their slips are the home slip's bits.
  assert.equal(far.slip, home.slip);
  assert.equal(farther.slip, home.slip);
});

test('a shift moves no body, fires originshift, and a restore brings the origin back', async () => {
  await Physics.load();
  const physics = new Physics(null);
  physics.addBody(null, {
    type: 'fixed',
    position: [1000, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [10, 0.5, 10] },
  });
  const ball = physics.addBody(null, { position: [1000.25, 0.5, 0], colliders: { shape: 'sphere', radius: 0.5 } });
  for (let i = 0; i < 90; i++) physics.step();
  const asleep = ball.sleeping,
    position = ball.position,
    pose = [...ball.pose],
    hits = physics.raycast([1000.25, 3, 0], [0, -1, 0], 10),
    saved = physics.takeSnapshot(),
    seen = [];
  physics.on('originshift', (event) => seen.push(event));
  assert.equal(physics.shiftOrigin([1000, 0, 0]), physics);
  assert.deepEqual(seen, [{ type: 'originshift', shift: [1000, 0, 0], origin: [1000, 0, 0] }]);
  assert.deepEqual(physics.origin, [1000, 0, 0]);
  // Every place moved toward the new zero by a whole number of its last places: exact.
  assert.deepEqual(ball.position, position);
  assert.deepEqual([...ball.pose], pose);
  assert.equal(ball.sleeping, asleep, 'a shift wakes nothing');
  assert.deepEqual(physics.raycast([1000.25, 3, 0], [0, -1, 0], 10), hits);
  for (let i = 0; i < 30; i++) physics.step();
  physics.restoreSnapshot(saved);
  assert.deepEqual(physics.origin, [0, 0, 0]);
  assert.deepEqual(seen[1], { type: 'originshift', shift: [-1000, 0, 0], origin: [0, 0, 0] });
  assert.deepEqual(ball.position, position);
});

test('the origin option starts a world there; stepAsync and step give the same bits', async () => {
  await Physics.load();
  const run = async (origin, step) => {
    const physics = new Physics(null, origin ? { origin } : {});
    physics.addBody(null, {
      type: 'fixed',
      position: [5000, 0, 0],
      colliders: { shape: 'box', halfExtents: [5, 0.5, 5] },
    });
    const box = physics.addBody(null, {
      position: [5000, 2, 0],
      rotation: [0.2, 0.1, 0, 0.9746794344808963],
      colliders: { shape: 'box', halfExtents: [0.5, 0.5, 0.5] },
    });
    for (let i = 0; i < 120; i++) await step(physics);
    return { position: box.position, kernel: physics.kernel };
  };
  const near = await run([5000, 0, 0], (p) => p.step()),
    asynchronous = await run([5000, 0, 0], (p) => p.stepAsync());
  assert.deepEqual(near.kernel.origin, [5000, 0, 0]);
  assert.deepEqual(asynchronous.position, near.position);
  assert.equal(asynchronous.kernel.hash, near.kernel.hash);
  // The stored pose is the scene pose less the origin.
  assert.equal(near.kernel.columns.positionX[1] + 5000, near.position[0]);
});

test('shiftOrigin refuses bad offsets, and a Physics a physics world steps', async () => {
  await Physics.load();
  const physics = new Physics(null);
  for (const bad of [
    [1, 2],
    [Number.NaN, 0, 0],
    [0, Infinity, 0],
  ])
    assert.throws(() => physics.shiftOrigin(bad), coded('unsupported'), String(bad));
  assert.throws(() => new Physics(null, { origin: [0, Number.NaN, 0] }), coded('unsupported'));
  const stepped = new Physics(null);
  new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics: stepped });
  assert.throws(() => stepped.shiftOrigin([8, 0, 0]), coded('unsupported'));
  assert.deepEqual(stepped.origin, [0, 0, 0]);
  const filtered = new Physics(null, {
    contactFilter: () => {
      filtered.shiftOrigin([8, 0, 0]);
      return true;
    },
  });
  filtered.addBody(null, { type: 'fixed', colliders: { shape: 'box', halfExtents: [1, 0.5, 1] } });
  filtered.addBody(null, { position: [0, 0.9, 0], colliders: { shape: 'sphere', radius: 0.5 } });
  assert.throws(() => filtered.step(), coded('state'));
});
