import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRailBake } from '@margoengine/physics/rail';
import { lastTrainRailBake } from '../last-train-rail-bake.mjs';
import { SCHEDULE, bakedTrainState, railBake } from '../last-train-line.js';

// AGENTS.md rule 11: the bake job's module loads and sets up from the real library files (missing files fail).
test('last-train-rail-bake sets up every car from rail-spec.json placed by consist.json, keyed by its inputs', async () => {
  const commit = 'a'.repeat(40);
  const { options, key } = await lastTrainRailBake({ commit });
  assert.equal(options.cars.length, 7);
  assert.equal(options.end, 2950 + 82);
  assert.equal(options.timetable.runs.length, SCHEDULE.runs.length);
  // The cars keep consist.json's spacing: each centre a car's offset behind the one before.
  const gaps = options.cars.slice(1).map((c, i) => options.cars[i].distance - c.distance);
  assert.deepEqual(
    gaps.map((g) => g.toFixed(2)),
    ['15.41', '17.76', '17.76', '17.76', '17.76', '17.76'],
  );
  // Coupled at rest, front to rear, so the locomotive hauls the carriages (uncoupled, each needs its own traction).
  assert.deepEqual(
    options.couplers.map((c) => [c.front, c.rear, c.restDistance.toFixed(2), c.type]),
    gaps.map((g, i) => [i, i + 1, g.toFixed(2), 'buffers-and-chain']),
  );
  const bake = await loadRailBake(options);
  assert.match(bake.runKey(0), /^[0-9a-f]{16}$/);
  assert.notEqual((await lastTrainRailBake({ commit: 'b'.repeat(40) })).key, key);
});

test("Last Train's timetable asks no more of the train than its brakes and adhesion give (the bake job's findings)", async () => {
  const { options } = await lastTrainRailBake({ commit: 'a'.repeat(40) });
  // The bake of 2026-12-06 found about 0.99 m/s^2 of braking and 0.6 m/s^2 of traction on the station's 5 per mille;
  // the eased station run keeps under both with a margin.
  let brake = 0,
    pull = 0;
  for (let t = 0; t <= options.end; t += 0.25) {
    const a = options.timetable.acceleration(t);
    (brake = Math.min(brake, a)), (pull = Math.max(pull, a));
  }
  assert.ok(-brake <= 0.8 && pull <= 0.55, `peak braking ${-brake} and pull ${pull} m/s^2`);
});

test("Last Train's timetable keeps every car on the line (the bake job's rail-track-end of 2026-12-06)", async () => {
  const { options, track } = await lastTrainRailBake({ commit: 'a'.repeat(40) });
  const front = options.cars[0].distance - options.timetable.distance(options.timetable.start),
    rear = options.cars.at(-1).distance - options.timetable.distance(options.timetable.start);
  for (let t = options.timetable.start; t <= options.end; t += 0.25) {
    const s = options.timetable.distance(t);
    assert.ok(
      s + front <= track.length && s + rear >= 0,
      `at ${t} s the train spans ${s + rear} to ${s + front} m of ${track.length}`,
    );
  }
});

test('the rail probe poses every car of a bake and fails closed on a coupler off its rest spacing', async () => {
  const { RAIL_EXAMPLE_CAR, RailRun, railTrack } = await import('@margoengine/physics/rail');
  const { probeRailBake } = await import('../last-train-rail-probe.mjs');
  const track = railTrack(Array.from({ length: 101 }, (_, i) => ({ centre: [0, 0, 2 * i] })));
  const cars = [60, 45].map((distance) => ({ ...RAIL_EXAMPLE_CAR, track, distance }));
  const couplers = [{ front: 0, rear: 1, restDistance: 15 }];
  const bake = await loadRailBake({
    cars,
    couplers,
    timetable: new RailRun({ start: 0, from: 60, speed: 4 }),
    end: 1,
    rate: { num: 24, den: 1 },
  });
  const clean = probeRailBake(bake, couplers, 4);
  assert.deepEqual(clean.failures, []);
  assert.equal(clean.poses, 8);
  const planted = probeRailBake(bake, [{ ...couplers[0], restDistance: 16 }], 4);
  assert.equal(planted.failures.length, 4);
  assert.match(planted.failures[0], /coupler 0-1: -1\.000 m off rest/);
});

test('the page poses the train from the bake the job wrote: one key from the same inputs, and the body frame it reads', async () => {
  const { RAIL_EXAMPLE_CAR, RailRun, railTrack } = await import('@margoengine/physics/rail');
  const commit = 'c'.repeat(40);
  // The page computes the key with railBake (Web Crypto) from the files it fetches; the job wrote the file under the
  // same function's key, so the page finds it (a different commit is another bake).
  const job = await lastTrainRailBake({ commit });
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { assetLibraryRoot } = await import('../../../vite.config.mjs');
  const { RAIL_BAKE_FILES } = await import('../last-train-rail-bake.mjs');
  const json = (f) => JSON.parse(readFileSync(join(assetLibraryRoot(), f), 'utf8'));
  const page = await railBake({
    specFile: json(RAIL_BAKE_FILES.spec),
    consist: json(RAIL_BAKE_FILES.consist),
    track: job.track,
    commit,
  });
  assert.equal(page.key, job.key);
  // The body frame: its origin is the body's, +x is the left (minus right), toWorld turns body axes into the world.
  const track = railTrack(Array.from({ length: 101 }, (_, i) => ({ centre: [i, 0, 2 * i] })));
  const bake = await loadRailBake({
    cars: [{ ...RAIL_EXAMPLE_CAR, track, distance: 60 }],
    timetable: new RailRun({ start: 0, from: 60, speed: 4 }),
    end: 1,
    rate: { num: 24, den: 1 },
  });
  const state = bakedTrainState(bake),
    placed = state.at(-5).vehicles[0],
    frame = state.frame(placed);
  assert.equal(state.consist.time, 0, 'a time before the bake is posed at its start');
  assert.deepEqual(Array.from(frame.toWorld([0, 0, 0])), Array.from(placed.body.position));
  const left = frame.toWorld([1, 0, 0]).map((v, i) => v - placed.body.position[i]);
  left.forEach((v, i) => assert.ok(Math.abs(v + frame.right[i]) < 1e-12));
  assert.ok(Math.abs(Math.hypot(...frame.right) - 1) < 1e-12);
  assert.equal(frame.gravity, placed.felt);
});
