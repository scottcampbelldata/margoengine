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

/** The pond on the slope, 58 m a side, and the store's releases as one 4,000 t charge `gap` m from its nearest bank. */
const blasted = (gap) =>
  fauldMud({
    height,
    grid: { cells: 40, origin: [-50, -500], size: [400, 400] },
    outlet: [150, -190],
    toward: [150, -480],
    blasts: [
      { at: 0, at_: [150 - 15, -121 + gap], tnt: 2.2e6 },
      { at: 1.6, at_: [150 + 18, -121 + gap], tnt: 1.8e6 },
    ],
    pond: [150, -150],
  });

test("the store's blast cracks the pond's nearest bank inside the crater's plastic zone, and it pipes and breaches", async () => {
  const mud = await blasted(250);
  mud.seek(1);
  // The releases' energy-weighted centre is straight across from the bank's middle, 250 m off.
  const radius = mud.crater.crater(0).radius,
    gap = 250;
  assert.ok(gap < 2.5 * radius && gap > 1.5 * radius, `bank ${gap} m from the charge, crater radius ${radius} m`);
  assert.equal(mud.breach.read().phase, 'piping', 'cracked, it pipes from the shock on');
  mud.seek(1200);
  const s = mud.breach.read();
  assert.equal(s.phase, 'open', 'the pipe roof falls in and the breach opens');
  assert.ok(s.outflowVolume > 0.8 * FAULD_RESERVOIR.volume, `the pond let out ${s.outflowVolume} m^3`);
  assert.ok(mud.flow.inflowBudget.volume > 0, 'its water is mud on the slope');
});

test("beyond the crater's plastic zone the bank stands", async () => {
  const mud = await blasted(400);
  mud.seek(1);
  assert.ok(400 > 2.5 * mud.crater.crater(0).radius);
  mud.seek(120);
  assert.equal(mud.breach.read().phase, 'intact');
});

test('the blasted mud at a film second is the same reached in any order', async () => {
  const a = await blasted(250),
    b = await blasted(250);
  a.seek(60);
  const straight = a.world.hash();
  b.seek(90);
  b.seek(30);
  b.seek(60);
  assert.equal(b.world.hash(), straight);
});
