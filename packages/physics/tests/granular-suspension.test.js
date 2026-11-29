// EARTH-02's suspension sink (beside its entrainment): a GranularFlowSolver loaded with a `suspension` field gives up the
// bulk depth a second each cell is asked, at most its depth, with its own velocity, and publishes its running totals as
// `suspendedField`; one loaded without it steps exactly as before the sink existed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { TerrainBed } from '../dist/earth.js';
import { GRANULAR_FLOW_WORDS, GranularFlowSolver } from '../dist/granular-flow.js';
import { PhysicsWorld, regionWords } from '../dist/world.js';

const shape = { columns: 16, rows: 8, width: 16, depth: 8, centre: [0, 0] };
const depth = Array.from({ length: 128 }, (_, i) => (i % 16 < 5 ? 1 : 0));

test('a flow without suspension replays as it did before the sink was added', async () => {
  // The hashes of these two runs on main before the sink (0ba6f407de), on a fixed bed and on a live TerrainBed.
  const hashes = [];
  for (const live of [false, true]) {
    const flow = await GranularFlowSolver.load({ liveTerrain: live }),
      world = new PhysicsWorld({ rate: { num: 30, den: 1 }, gravity: [0, -9.81, 0] });
    if (live) world.add(new TerrainBed(), { ...shape, elevations: (x) => -0.2 * x });
    world.add(flow, {
      grid: shape,
      depth,
      friction: 0.3,
      ...(live ? {} : { bed: Array.from({ length: 128 }, (_, i) => -0.2 * ((i % 16) - 8)) }),
    });
    world.advance(90);
    hashes.push(world.hash());
  }
  assert.deepEqual(hashes, ['97cd35f0ddbe7677', '8b112e13aa645ce9']);
});

/** A stand-in for the current above: asks every cell `rate` m/s. */
function asker(field, count, rate) {
  let region, host;
  return {
    describe: () => ({ id: 'asker', rate: 0, stableRate: () => 0, fields: [{ field, access: 'write' }] }),
    init(h) {
      host = h;
      region = h.allocate('asked', count * 8, 'f64', 1);
      regionWords(h.memory, region).fill(rate);
    },
    step() {},
    exportPorts: (tick) => [{ field: field.name, region, tick, cell: host.cell }],
    importPorts() {},
    stateRegions: () => [region],
    extraState: () => [],
  };
}

test('a layer gives up what it is asked, at its own speed, never more than it holds', async () => {
  const field = { name: 'asker:suspension', kind: 'uniformGrid', quantity: 'rate', unit: 'm/s', centring: 'cell' },
    make = async (asked) => {
      const flow = await GranularFlowSolver.load(asked ? { suspension: field } : {}),
        world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
      if (asked) world.add(asker(field, 128, 0.01));
      // A layer 1 m deep sliding at 0.5 m/s on a flat frictionless bed between walls.
      world.add(flow, { grid: shape, depth: 1, velocity: [0.5, 0], friction: 0, density: 1800 });
      return { flow, world };
    },
    sink = await make(true),
    twin = await make(false),
    m0 = sink.flow.mass;
  // One 1/60 s step, before a wave from either wall reaches the middle: the sink takes 0.01 m/s of depth and keeps the
  // speed the twin reaches.
  sink.world.advance(1);
  twin.world.advance(1);
  const a = sink.flow.sample(8, 4),
    b = twin.flow.sample(8, 4);
  assert.ok(Math.abs(a.depth - (b.depth - 0.01 / 60)) < 1e-12, `depth ${a.depth} against ${b.depth}`);
  assert.ok(Math.abs(a.discharge[0] / a.depth - b.discharge[0] / b.depth) < 1e-12, "its speed is the twin's");
  assert.ok(Math.abs(sink.flow.mass + sink.flow.suspended * 1800 - m0) < 1e-12 * m0, 'what it gave is what it lost');
  // Asked more than it holds, it gives all it has and no more.
  sink.world.advance(60 * 200);
  assert.equal(sink.flow.sample(8, 4).depth, 0);
  assert.ok(Math.abs(sink.flow.suspended - 128) < 1e-9, `${sink.flow.suspended} m^3 of 128`);
  assert.equal(GRANULAR_FLOW_WORDS, 4);
});
