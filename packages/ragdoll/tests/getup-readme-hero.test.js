// The README's "Getting up" example runs on hero.glb, the README runner's humanoid test figure with GetUpFromBack and
// GetUpFromFront clips (scripts/support/readme-humanoid.mjs, KB1867b). The runner only loads the page, so the get-up its
// example starts after 2 s is checked here: thrown backward the figure lies face up and gets up with GetUpFromBack,
// thrown forward it lies face down and gets up with GetUpFromFront, and either way it ends standing in Idle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ragdoll } from '../dist/index.js';
import { addGetUp } from '../dist/getup.js';
import { realRig } from './rig.js';
import { humanoidGLB } from '../../../scripts/support/readme-humanoid.mjs';

const hero = humanoidGLB({ naming: 'godot', getUp: true });

for (const [side, push] of [
  ['faceUp', -30],
  ['faceDown', 30],
])
  test(`the README hero gets up ${side === 'faceUp' ? 'from its back' : 'from its front'} with its own clip`, {
    timeout: 60_000,
  }, async () => {
    const rig = await realRig(hero, {
      states: {
        idle: 'Idle',
        back: 'GetUpFromBack',
        front: 'GetUpFromFront',
      },
    });
    try {
      rig.frames(1);
      const ragdoll = Ragdoll.attach(rig.physics, { root: rig.node('Hips') }),
        getUp = addGetUp(ragdoll, rig.animator, {
          faceUp: 'back',
          faceDown: 'front',
          then: 'idle',
        });
      rig.frames(5);
      ragdoll.activate();
      // The README's push: a kick at the head, backward (-z) for the back.
      ragdoll.part(rig.node('Head')).body.applyImpulse([0, 2, push]);
      rig.frames(150);
      const other = side === 'faceUp' ? 'faceDown' : 'faceUp';
      assert.ok(getUp.mismatch(side) < 0.6, `${side} clip fits the body within 0.6 rad (${getUp.mismatch(side)})`);
      assert.ok(getUp.mismatch(other) > 2, `the other clip does not fit (${getUp.mismatch(other)})`);
      const done = getUp.start();
      rig.frames(180);
      const result = await done;
      assert.equal(result.side, side);
      assert.equal(rig.animator.state, 'idle');
      const hips = rig.node('Hips').matrix;
      assert.ok(Math.abs(hips[13] - 0.95) < 0.02, `standing hips 0.95 m up (${hips[13]})`);
    } finally {
      rig.dispose();
    }
  });

test('hero.glb adds the two get-up clips; without getUp the figure keeps only Idle and Walk', () => {
  const doc = (bytes) =>
    JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
  assert.deepEqual(
    doc(hero).animations.map((a) => a.name),
    ['Idle', 'Walk', 'GetUpFromBack', 'GetUpFromFront'],
  );
  assert.deepEqual(
    doc(humanoidGLB({ naming: 'godot' })).animations.map((a) => a.name),
    ['Idle', 'Walk'],
  );
});
