import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Physics } from '@margoengine/physics';
import { measureSupportLoad } from '../tools/shot/measure-support-load.mjs';

test('a massive load must rest on the intended support', async () => {
  await Physics.load();
  using physics = new Physics(null, { gravity: [0, -9.81, 0] });
  const shelf = physics.addBody(null, { type: 'fixed', colliders: { shape: 'box', halfExtents: [0.4, 0.05, 0.4] } });
  const other = physics.addBody(null, {
    type: 'fixed',
    position: [1.4, 0, 0],
    colliders: { shape: 'box', halfExtents: [0.4, 0.05, 0.4] },
  });
  const load = { mass: 78, radius: 0.1, start: [0, 0.31, 0] };
  const actual = measureSupportLoad(physics, shelf.colliders[0], load);
  assert.ok(Math.abs(actual.reactionNewtons - 78 * 9.81) < 8, JSON.stringify(actual));
  assert.ok(Math.abs(actual.position[1] - 0.15) < 0.005);
  assert.throws(() => measureSupportLoad(physics, other.colliders[0], load), /did not hold the load/);
});
