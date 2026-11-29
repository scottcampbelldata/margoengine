// ATMO-06's deposit field: the mass parcels lay on the terrain bed, kg/m^2 at each vertex, its integral the ledger's
// deposited mass; opt-in, so a world without it keeps its state (and replay hash) as before.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AirborneParticles } from '../dist/airborne.js';
import { bedSurface, bedVertexAreas } from '../dist/earth.js';
import { PhysicsWorld } from '../dist/world.js';

const rate = { num: 60, den: 1 };
const shape = { columns: 20, rows: 20, width: 20, depth: 20, centre: [0, 0] };
const drops = Array.from({ length: 40 }, (_, i) => ({
  kind: 'mineral-dust',
  diameter: 6e-5,
  mass: 0.001 * (1 + (i % 7)),
  position: [-8 + (i % 8) * 2.1, 0.2 + (i % 3) * 0.1, -7 + Math.floor(i / 8) * 3.3],
}));

async function run(deposit, seconds = 12) {
  const solver = await AirborneParticles.load(deposit === undefined ? {} : { deposit });
  const world = new PhysicsWorld({ rate, seed: 3 }).add(solver, {
    capacity: 64,
    initial: drops,
    terrain: bedSurface(shape, new Float64Array(21 * 21)),
  });
  world.advance(seconds * 60);
  return { solver, world };
}

test('every kilogram laid down is in the field: its integral over the bed is the ledger, landed where it fell', async () => {
  const { solver } = await run(true),
    field = solver.deposited(),
    areas = bedVertexAreas(shape);
  assert.equal(solver.budget.airborne, 0, 'all down after 12 s');
  const total = drops.reduce((s, d) => s + d.mass, 0);
  assert.ok(Math.abs(solver.budget.deposited / total - 1) < 1e-12);
  const integral = field.reduce((s, v, k) => s + v * areas[k], 0);
  assert.ok(Math.abs(integral / solver.budget.deposited - 1) < 1e-12, `${integral} against ${solver.budget.deposited}`);
  // Still air: each drop falls straight down, so all of its mass sits on the vertices round its own (x, z).
  for (const [k, value] of field.entries()) {
    if (value === 0) continue;
    const row = k % 21,
      column = Math.floor(k / 21),
      x = -10 + column,
      z = -10 + row;
    assert.ok(
      drops.some((d) => Math.abs(d.position[0] - x) < 1 && Math.abs(d.position[2] - z) < 1),
      `vertex ${x}, ${z}`,
    );
  }
});

test('without the option nothing changes: the same parcels and ledger, no deposit region; with it, restore replays', async () => {
  const off = await run(undefined, 1),
    on = await run(true, 1),
    unset = await run(false, 1);
  assert.deepEqual(on.solver.budget, off.solver.budget);
  assert.deepEqual(on.solver.readParticles(), off.solver.readParticles());
  assert.equal(off.solver.stateRegions().length, 4);
  assert.equal(unset.world.hash(), off.world.hash(), 'deposit: false is the world as it was');
  assert.ok(!off.solver.describe().fields.some((f) => f.field.name === 'airborne:deposit'));
  assert.throws(() => off.solver.deposited(), /deposit: true/);
  // The field is state: a restore and the same steps give the same hash.
  const saved = on.world.takeSnapshot();
  on.world.advance(120);
  const expected = on.world.hash();
  on.world.restoreSnapshot(saved.bytes);
  on.world.advance(120);
  assert.equal(on.world.hash(), expected);
});

test('the deposit field needs the ground', async () => {
  const solver = await AirborneParticles.load({ deposit: true });
  assert.throws(() => new PhysicsWorld({ rate }).add(solver, { initial: drops }), /deposit field lies on the ground/);
});
