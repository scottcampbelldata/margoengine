import test from 'node:test';
import assert from 'node:assert/strict';
import { Physics } from '@margoengine/physics';
import { probePassage } from '../tools/shot/probe-passage.mjs';

test('solid passage probe rejects a missing wall and a blocked opening using solver contact', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, 0, 0] });
  const wall = world.addBody(null, {
    type: 'fixed',
    position: [1, 0, 0],
    colliders: { shape: 'box', halfExtents: [0.05, 1, 1] },
  });
  const model = { bodies: [wall], sync() {} };
  const approach = {
    name: 'wall',
    start: [0, 0, 0],
    direction: [1, 0, 0],
    radius: 0.1,
    speed: 2,
    steps: 90,
    range: [0.8, 0.91],
    contact: true,
  };
  const opening = { ...approach, name: 'opening', direction: [0, 1, 0], range: [2.8, 3.2], contact: false };
  assert.equal(probePassage(world, model, [approach, opening]).length, 2);
  assert.throws(() => probePassage(world, model, [{ ...opening, direction: approach.direction }]), /traveled/);
  assert.throws(() => probePassage(world, model, [{ ...approach, direction: opening.direction }]), /traveled/);
});

test('a rebounding probe identifies the target and records its impact impulse', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, 0, 0] });
  const panel = world.addBody(null, {
    type: 'fixed',
    position: [1, 0, 0],
    colliders: { shape: 'box', halfExtents: [0.02, 1, 1], restitution: 1 },
  });
  const model = { bodies: [panel], sync() {} };
  const testCase = {
    name: 'rebound',
    start: [0, 0, 0],
    direction: [1, 0, 0],
    radius: 0.1,
    speed: 3,
    steps: 100,
    range: [0.82, 0.91],
    contact: true,
    receiver: '0',
  };
  const [result] = probePassage(world, model, [testCase]);
  assert.ok(result.impulse > 0);
  assert.equal(result.sweepReceiver, '0');
  assert.throws(() => probePassage(world, model, [{ ...testCase, receiver: 'another part' }]), /traveled/);
});
