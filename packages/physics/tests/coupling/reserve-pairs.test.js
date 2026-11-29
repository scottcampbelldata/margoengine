// A rigid world's snapshots fit each other only at one pair capacity, and a pile of bodies coming into contact doubles the
// pair rows inside a step, so a snapshot keyed before the pile could not be restored after it. `kernel.reservePairs`
// grows the pair rows first: the keyed snapshot restores and replays bit for bit, and the reserve changes no result.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load();

/** 600 boxes falling in a 10 by 6 by 10 lattice onto the ground: well over 1,024 pairs once they pile. */
function pile(reserve) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [20, 0.5, 20] },
  });
  const bodies = [];
  for (let i = 0; i < 10; i++)
    for (let j = 0; j < 6; j++)
      for (let k = 0; k < 10; k++)
        bodies.push(
          physics.addBody(null, {
            position: [i * 0.42 - 2, 0.25 + j * 0.42, k * 0.42 - 2],
            colliders: { shape: 'box', halfExtents: [0.2, 0.2, 0.2] },
          }),
        );
  if (reserve) physics.kernel.reservePairs(reserve);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }).add(new RigidSolver(), {
    physics,
  });
  return { physics, world, bodies };
}

const positions = (rig) => rig.bodies.flatMap((b) => [...b.position]);

test('a snapshot keyed before a pile restores after it once the pairs are reserved, and the reserve changes nothing', () => {
  const plain = pile(0);
  const before = plain.physics.kernel.pairRows;
  plain.world.advance(90);
  assert.ok(plain.physics.kernel.pairCount > 1024, `the pile made ${plain.physics.kernel.pairCount} pairs`);
  // Unreserved, the pair rows grew inside a step, and the first snapshot no longer fits.
  const unreserved = pile(0),
    key = unreserved.world.takeSnapshot();
  unreserved.world.advance(90);
  assert.throws(() => unreserved.world.restoreSnapshot(key.bytes), /does not fit/);
  // Reserved: the same pile, bit for bit, and the first snapshot restores and replays.
  const reserved = pile(8192),
    first = reserved.world.takeSnapshot();
  reserved.world.advance(90);
  assert.deepEqual(positions(reserved), positions(plain), 'the reserve changes no body');
  const end = reserved.world.hash();
  reserved.world.restoreSnapshot(first.bytes);
  reserved.world.advance(90);
  assert.equal(reserved.world.hash(), end, 'restored to the start and run again: the same bits');
  assert.ok(before >= 0);
  assert.throws(() => reserved.physics.kernel.reservePairs(-1), /pairs/);
});
