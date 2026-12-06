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
