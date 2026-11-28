import assert from 'node:assert/strict';
import test from 'node:test';
import { bedSurface } from '../../dist/earth.js';
import { ShallowWaterSolver } from '../../dist/hydro.js';
import { PhysicsWorld } from '../../dist/world.js';

const rate = { num: 60, den: 1 };
const dt = 1 / 60;
const cell = [-7, 3, -9];
const layout = { columns: 9, rows: 5, width: 1.125, depth: 0.625, centre: [0, 0] };
const runoffField = {
  name: 'signed-test-runoff',
  kind: 'uniformGrid',
  quantity: 'outletDischarge',
  unit: 'm^3/s',
  centring: 'cell',
};

function inputError(fix) {
  return (error) => {
    assert.equal(error.name, 'MargoError');
    assert.equal(error.code, 'state');
    assert.match(error.message, /errors#physics-shallow-water/);
    assert.match(error.message, fix);
    return true;
  };
}

function waterPort(water, arena, tick) {
  const [{ region }] = water.exportPorts(tick);
  return new Float32Array(arena.memory.buffer, region.byteOffset, region.byteLength / 4).slice();
}

test('signed weather and mapped borrowed runoff leave water, bed and publication intact on refusal', (t) => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 3 });
  const foreign = new Float64Array(memory.buffer, 64, 3);
  foreign.set([0.006, 0, 0.034]);
  const input = {
    field: runoffField.name,
    tick: 0,
    cell: [-9, 4, -7],
    region: { name: runoffField.name, type: 'f64', layout: 1, byteOffset: 64, byteLength: 24, memory },
  };
  let errorMode = '';
  let lateCalls = 0;
  let grew = false;
  const cases = [false, true].map((offset) => {
    const world = new PhysicsWorld({ rate });
    const elevations = new Float64Array(60);
    const bed = bedSurface(layout, elevations, cell);
    const water = new ShallowWaterSolver('water', {
      field: runoffField,
      outlets: [{ sourceCell: 2, position: [0, 0] }],
    });
    t.after(() => water[Symbol.dispose]());
    const rain = {
      cell: offset ? [-8, 5, -10] : cell,
      timeScale: 4,
      sample(x, y, z, time) {
        if (offset) {
          assert.ok(x >= 2.5 && x <= 3.5);
          assert.ok(y < -5.99 && y > -6.01);
          assert.ok(z > 2.7 && z < 3.3);
          if (!grew) {
            grew = true;
            world.arena.memory.grow(1);
            memory.grow(1);
          }
        }
        if (!offset && time > dt + 0.006) lateCalls++;
        const invalid = !offset && errorMode === 'late rain' && time > dt + 0.006;
        return { rain: { rate: invalid ? Number.NaN : 40 } };
      },
    };
    world.add(water, { bed, depth: 0.25, roughness: 0, rain, fieldCellSize: 3, timeScale: 4 }, cell);
    return { world, water, elevations };
  });
  const ctx = { tick: 0, level: 0, cell, seed: 1, inputs: new Map([[runoffField.name, input]]) };
  for (const { water } of cases) water.step(ctx, dt);
  assert.equal(grew, true);
  assert.deepEqual(cases[0].world.takeSnapshot().bytes, cases[1].world.takeSnapshot().bytes);
  const { world, water, elevations } = cases[0];
  const prior = world.takeSnapshot();
  const sample = water.sample(0, 0);
  const budget = water.budget;
  const published = waterPort(water, world.arena, 0);
  assert.ok(budget.inflow > 0);
  assert.ok(water.work.substeps > 2);

  errorMode = 'late rain';
  const ctx2 = { ...ctx, tick: 1 };
  assert.throws(() => water.step(ctx2, dt), inputError(/nonnegative liquid rain rate/));
  assert.ok(lateCalls > 0);
  const rise = new Float64Array(memory.buffer, 64, 3);
  rise[2] = Number.NaN;
  errorMode = '';
  assert.throws(() => water.step(ctx2, dt), inputError(/finite nonnegative runoff/));
  rise[2] = 0.034;
  const misaligned = { ...input, region: { ...input.region, byteOffset: 67 } };
  assert.throws(
    () => water.step({ ...ctx2, inputs: new Map([[runoffField.name, misaligned]]) }, dt),
    inputError(/in their owning memory/),
  );
  elevations[59] = Number.NaN;
  assert.throws(() => water.step(ctx2, dt), inputError(/finite bed elevations/));
  elevations[59] = 0;
  assert.deepEqual(world.takeSnapshot().bytes, prior.bytes);
  assert.deepEqual(water.sample(0, 0), sample);
  assert.deepEqual(water.budget, budget);
  assert.deepEqual(waterPort(water, world.arena, 0), published);

  for (const { water } of cases) water.step(ctx2, dt);
  assert.deepEqual(world.takeSnapshot().bytes, cases[1].world.takeSnapshot().bytes);
  const second = waterPort(water, world.arena, 1);
  assert.notDeepEqual(second, published);
  world.restoreSnapshot(prior.bytes);
  assert.deepEqual(waterPort(water, world.arena, 0), published);
  water.step(ctx2, dt);
  assert.deepEqual(waterPort(water, world.arena, 1), second);
});

test('matching signed air and water motion gives zero stress while opposing air slows the current', () => {
  const make = (air) => {
    const world = new PhysicsWorld({ rate });
    const bed = bedSurface(layout, new Float64Array(60), cell);
    const water = new ShallowWaterSolver();
    world.add(
      water,
      {
        bed,
        depth: 1,
        roughness: 0,
        sides: { minX: 'periodic', maxX: 'periodic', minZ: 'periodic', maxZ: 'periodic' },
        velocity: () => [3, -2],
        wind: { medium: 'air', cell, sample: () => ({ velocity: air, density: 1.2, temperature: 288.15 }) },
      },
      cell,
    );
    world.advance(4);
    return water.sample(0, 0);
  };
  assert.deepEqual(make([3, 0, -2]).velocity, [3, -2]);
  const slower = make([-3, 0, 2]);
  assert.ok(slower.velocity[0] < 3);
  assert.ok(slower.velocity[1] > -2);
  assert.equal(slower.depth, 1);
});
