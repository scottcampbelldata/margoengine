// The burst Hanbury reservoir's mud on film time (scenes/fauld-mud.ts over HYDRO-05 and EARTH-02): nothing moves before the
// blast cuts the bank, the reservoir's water runs down the slope as mud after it, and the mud at a film second is the same
// reached in any order, so the shot scrubs back as well as on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FAULD_RESERVOIR, fauldMud } from '../dist/fauld-blast.js';

/** A valley side falling 6 m in 100 m to the south, with a shallow trough down its middle. */
const height = (x, z) => 60 + 0.06 * z + 0.002 * (x - 150) * (x - 150) * 0.05;
const make = () =>
  fauldMud({
    height,
    grid: { cells: 40, origin: [-50, -500], size: [400, 400] },
    outlet: [150, -140],
    toward: [150, -480],
    at: 5,
  });

test('the reservoir holds until the blast cuts its bank, then runs down the slope as mud', async () => {
  const mud = await make();
  mud.seek(4);
  assert.equal(mud.breach.read().phase, 'intact');
  assert.equal(mud.flow.inflowBudget.volume, 0);
  mud.seek(400);
  const s = mud.breach.read();
  assert.equal(s.phase, 'open');
  assert.ok(s.outflowVolume > 0.8 * FAULD_RESERVOIR.volume, `the reservoir let out ${s.outflowVolume} m^3`);
  // Every cubic metre the breach sent is mud on the slope (none has left the grid), with what it picked up.
  const held = mud.flow.mass / 1800;
  assert.ok(Math.abs(held - mud.flow.inflowBudget.volume - mud.flow.entrained) < 1e-6 * held, `held ${held}`);
  // The mud has moved off from the breach toward the works.
  const near = mud.flow.sample(20, 35).depth,
    down = mud.flow.sample(20, 20).depth;
  assert.ok(down > 0, `mud halfway down: ${down} m (at the breach ${near} m)`);
});

test('the mud at a film second is the same reached in any order', async () => {
  const a = await make(),
    b = await make();
  a.seek(60);
  const straight = a.world.hash();
  b.seek(90);
  b.seek(30);
  b.seek(60);
  assert.equal(b.world.hash(), straight);
  assert.equal(b.time, 60);
});
