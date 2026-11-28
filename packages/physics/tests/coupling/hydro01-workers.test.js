import assert from 'node:assert/strict';
import test from 'node:test';
import { bedSurface } from '../../dist/earth.js';
import { ShallowWaterSolver, SURFACE_WATER_FIELD } from '../../dist/hydro.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { expectedHydroWork, followHydro, hydroCases, hydroCell } from '../fixtures/hydro01-workers.mjs';

for (const [kind, { columns, rows, dry }] of Object.entries(hydroCases)) {
  test(`water's paired RK2 stages preserve scalar fluxes, sources and signed replay in the ${kind} case`, async () => {
    const scalar = await followHydro(kind, 0);
    const { physical } = scalar.accepted;
    const { initialVolume, volume, budget } = physical;
    assert.deepEqual(physical.cell, hydroCell);
    assert.deepEqual(scalar.accepted, scalar.replay);
    assert.ok(budget.inflow > 0 && budget.rain > 0);
    assert.equal(budget.out === 0, dry);
    assert.ok(Math.abs(volume - (initialVolume + budget.inflow + budget.rain - budget.out)) < 5e-13 * initialVolume);
    assert.ok(physical.accepted[0].some((value, row) => row % 3 === 1 && Math.abs(value) > 0.002));
    assert.ok(physical.accepted[0].some((value, row) => row % 3 === 2 && Math.abs(value) > 0.002));
    if (dry) assert.ok(physical.wet > physical.initialWet + columns);

    for (const [threads, shared] of [
      [1, false],
      [1, true],
      [2, true],
      [4, true],
    ]) {
      const { accepted, replay } = await followHydro(kind, threads, shared);
      assert.deepEqual(accepted.snapshot, scalar.accepted.snapshot);
      assert.deepEqual(accepted.physical, physical);
      assert.deepEqual(accepted, replay);
      for (const [{ substeps, native }, original] of accepted.work.map((work, i) => [work, scalar.accepted.work[i]])) {
        assert.equal(substeps, original.substeps);
        assert.ok(substeps > 1, 'The fixture must exercise repeated predictor and corrector barriers.');
        assert.deepEqual(native, expectedHydroWork(columns * rows, substeps, threads));
        assert.ok(native.workers.every((worker) => worker.pairedPredictorRows > 0 && worker.pairedCorrectorRows > 0));
      }
      console.log(`HYDRO-01 ${kind} ${threads}/${shared}`, accepted.snapshot.hash, accepted.work.at(-1).native);
    }
  });
}

test('late water forcing rejection preserves the accepted field, state and native stage work', async () => {
  const bed = bedSurface({ columns: 5, rows: 3, width: 5, depth: 3, centre: [2.5, 1.5] }, new Float64Array(24));
  const world = new PhysicsWorld({ memory: worldMemory(true) });
  const water = await ShallowWaterSolver.load({ threads: 4 });
  let calls = 0;
  let reject = false;
  try {
    world.add(water, {
      bed,
      depth: 0.5,
      inflows: [
        {
          position: [0.5, 0.5],
          discharge: () => {
            if (++calls === 2 && reject) return NaN;
            return 0.013;
          },
        },
      ],
    });
    world.advance(2);
    const readAccepted = () => ({
      state: water.stateRegions().map((region) => regionWords(world.memory, region).slice()),
      port: regionWords(world.memory, world.fields.port(SURFACE_WATER_FIELD.name).region).slice(),
      work: water.readNativeWork(),
    });
    const accepted = readAccepted();
    const checkpoint = world.takeSnapshot();
    assert.ok(accepted.work.predictorRows > 0);
    reject = true;
    calls = 0;
    assert.throws(() => world.advance(3), /inflow.*NaN.*#physics-shallow-water/is);
    assert.equal(calls, 2, 'Reject during the second evaluation, after a successful native predictor.');
    assert.deepEqual(readAccepted(), accepted);

    reject = false;
    world.restoreSnapshot(checkpoint.bytes);
    world.advance(3);
    const recovered = readAccepted();
    world.restoreSnapshot(checkpoint.bytes);
    world.advance(3);
    assert.deepEqual(readAccepted(), recovered);
    assert.notDeepEqual(recovered.state, accepted.state);
  } finally {
    if (water[Symbol.dispose]) water[Symbol.dispose]();
    else water.close?.();
  }
});
