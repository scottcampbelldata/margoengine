// ATMO-06's source interval: a source with `every` gathers what it receives into one parcel an interval, so a burst
// fits the world's capacity while it is in the air, and the mass is kept to rounding; without it nothing changes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AirborneParticles } from '../dist/airborne.js';
import { PhysicsWorld } from '../dist/world.js';

const rate = { num: 60, den: 1 };
async function run(every, capacity = 256) {
  const solver = await AirborneParticles.load();
  const source = { kind: 'mineral-dust', diameter: 2e-5, position: [0, 500, 0], rate: 1.5 };
  const world = new PhysicsWorld({ rate, seed: 5 }).add(solver, {
    capacity,
    sources: [every === undefined ? source : { ...source, every }],
  });
  world.advance(120);
  return { solver, world };
}

test('a source with an interval starts one parcel an interval holding the mass it received', async () => {
  const { solver } = await run(0.5);
  const parcels = solver.readParticles(),
    budget = solver.budget;
  assert.equal(parcels.length, 4, 'a parcel every half second over 2 s: at 0, 0.5, 1 and 1.5 s');
  assert.equal(budget.waiting > 0, true, 'the last half second waits for the next interval');
  const aloft = parcels.reduce((s, p) => s + p.mass, 0);
  assert.ok(Math.abs(aloft + budget.waiting - budget.supplied) < 1e-12 * budget.supplied);
  assert.ok(Math.abs(budget.supplied - 3) < 1e-9, `${budget.supplied} kg in 2 s at 1.5 kg/s`);
});

test('regression: a burst past the capacity waits and leaves late in one lump; an interval keeps it in time', async () => {
  // Every step a parcel: 120 steps' worth into 16 rows, so the rest waits at the source, to leave whenever a row frees.
  const full = await run(undefined, 16),
    spaced = await run(0.25, 16);
  assert.equal(full.solver.readParticles().length, 16);
  assert.ok(full.solver.budget.waiting > 0.8 * full.solver.budget.supplied, `${full.solver.budget.waiting} kg waits`);
  assert.equal(spaced.solver.readParticles().length, 8);
  // Only what came in since the last interval began waits: at most a quarter second at 1.5 kg/s.
  assert.ok(spaced.solver.budget.waiting <= 0.375 + 1e-9, `${spaced.solver.budget.waiting} kg waits`);
});

test('without the option, or at 0, the run is as it was; a bad interval is refused', async () => {
  const off = await run(undefined, 64),
    zero = await run(0, 64);
  assert.equal(zero.world.hash(), off.world.hash());
  await assert.rejects(() => run(-1), /source parcel interval/);
  await assert.rejects(() => run(Number.NaN), /source parcel interval/);
});
