import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

test('opt-in CCD sweeps motion shorter than the thickness threshold', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, 0, 0] });
  const colliders = { shape: 'box', halfExtents: [0.5, 0.5, 0.5] };
  const ordinary = world.addBody(null, { position: [0, 0, 0], linearVelocity: [1, 0, 0], ccd: true, colliders });
  const audited = world.addBody(null, {
    position: [0, 2, 0],
    angularVelocity: [0, 0, 1],
    ccd: true,
    ccdEveryStep: true,
    colliders,
  });
  world.step();
  assert.ok(Math.abs(audited.rotation[2]) > 0);
  assert.equal(ordinary.ccdActive, false);
  assert.equal(audited.ccdActive, true);
  assert.equal(audited.ccdEveryStep, true);
  audited.ccdEveryStep = false;
  world.step();
  assert.equal(audited.ccdActive, false);
  audited.ccdEveryStep = true;
  world.step();
  assert.equal(audited.ccdActive, true);
});
