import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRailBake } from '@margoengine/physics/rail';
import { lastTrainRailBake } from '../last-train-rail-bake.mjs';
import { SCHEDULE } from '../last-train-line.js';

// AGENTS.md rule 11: the bake job's module loads and sets up from the real library files (missing files fail).
test('last-train-rail-bake sets up every car from rail-spec.json placed by consist.json, keyed by its inputs', async () => {
  const commit = 'a'.repeat(40);
  const { options, key } = lastTrainRailBake({ commit });
  assert.equal(options.cars.length, 7);
  assert.equal(options.end, 2950 + 82);
  assert.equal(options.timetable.runs.length, SCHEDULE.runs.length);
  // The cars keep consist.json's spacing: each centre a car's offset behind the one before.
  const gaps = options.cars.slice(1).map((c, i) => options.cars[i].distance - c.distance);
  assert.deepEqual(gaps.map((g) => g.toFixed(2)), ['15.41', '17.76', '17.76', '17.76', '17.76', '17.76']);
  // Coupled at rest, front to rear, so the locomotive hauls the carriages (uncoupled, each needs its own traction).
  assert.deepEqual(options.couplers.map((c) => [c.front, c.rear, c.restDistance.toFixed(2), c.type]), gaps.map((g, i) => [i, i + 1, g.toFixed(2), 'buffers-and-chain']));
  const bake = await loadRailBake(options);
  assert.match(bake.runKey(0), /^[0-9a-f]{16}$/);
  assert.notEqual(lastTrainRailBake({ commit: 'b'.repeat(40) }).key, key);
});

test("Last Train's timetable asks no more of the train than its brakes and adhesion give (the bake job's findings)", async () => {
  const { options } = lastTrainRailBake({ commit: 'a'.repeat(40) });
  // The bake of 2026-12-06 found about 0.99 m/s^2 of braking and 0.6 m/s^2 of traction on the station's 5 per mille;
  // the eased station run keeps under both with a margin.
  let brake = 0, pull = 0;
  for (let t = 0; t <= options.end; t += 0.25) {
    const a = options.timetable.acceleration(t);
    brake = Math.min(brake, a), pull = Math.max(pull, a);
  }
  assert.ok(-brake <= 0.8 && pull <= 0.55, `peak braking ${-brake} and pull ${pull} m/s^2`);
});
