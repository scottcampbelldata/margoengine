import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadRailBake,
  RAIL_EXAMPLE_CAR,
  RailRun,
  RailSolver,
  RailTimetable,
  railTrack,
  readRailSchedule,
} from '@margoengine/physics/rail';
import { PhysicsWorld } from '@margoengine/physics/world';

const RATE = { num: 60, den: 1 };
const GRAVITY = [0, -9.80665, 0];
const track = railTrack(Array.from({ length: 301 }, (_, i) => ({ centre: [0, 0, 2 * i] })));
// A car with brakes strong enough that only the rail limits the stop (12 kN m on each of four 0.35 m wheels).
const torques = (driveTorque, brakeTorque = 12000) => ({
  bogies: RAIL_EXAMPLE_CAR.bogies.map((b) => ({
    ...b,
    axles: b.axles.map((a) => ({ ...a, driveTorque, brakeTorque })),
  })),
});
const car = (distance, extra = {}) => ({ ...RAIL_EXAMPLE_CAR, ...torques(6000), track, distance, ...extra });
// 15 m/s, then braking to a stand over 12 s: peak deceleration 1.5 * 15 / 12 = 1.875 m/s^2.
const stop = new RailRun({ start: 0, from: 60, speed: 15, changes: [{ at: 2, over: 12, by: -15 }] });

function run(params, seconds) {
  const world = new PhysicsWorld({ rate: RATE, gravity: GRAVITY });
  const rail = new RailSolver();
  world.add(rail, params);
  world.advance(seconds * 60);
  return rail;
}

test('R-b: a scheduled car follows its run exactly on dry rail and the wheels roll with it', () => {
  const rail = run({ cars: [car(60)], schedule: { timetable: stop } }, 8);
  const state = rail.read(0);
  assert.equal(state.distance, stop.distance(8));
  assert.equal(state.speed, stop.speed(8));
  assert.deepEqual(rail.findings(), []);
  for (const w of state.wheelsets) assert.ok(Math.abs(w.angularVelocity * 0.35 - state.speed) < 0.05 * state.speed);
  assert.ok(state.longitudinalForce < 0, 'the brakes, through the wheels, slow the car');
  assert.throws(() => rail.setControls(0, { brake: 1 }), /scheduled/);
});

test('R-b: braking harder than wet rail allows is a coded finding naming run, time, car and shortfall', () => {
  const wet = run({ cars: [car(60, { wetness: 1 })], schedule: { timetable: stop } }, 14);
  const findings = wet.findings().filter((f) => f.code === 'rail-adhesion');
  assert.ok(findings.length > 0, 'the wet stop is caught');
  const f = findings[0];
  assert.equal(f.run, 0);
  assert.equal(f.car, 0);
  assert.ok(f.time > 2 && f.until < 14 && f.until >= f.time);
  assert.ok(f.shortfall > 0 && f.required < 0 && Math.abs(f.required) - f.available === f.shortfall);
  // Never clamped: the car still stands where the timetable says.
  assert.equal(wet.read(0).distance, stop.distance(14));
});

test('R-b: a schedule that runs a car past the end of its track is a rail-track-end finding, not an adhesion miss', () => {
  // 15 m/s from 560 m on a 600 m track: the car's centre passes the end after about 2.7 s.
  const off = run({ cars: [car(560)], schedule: { timetable: new RailRun({ start: 0, from: 560, speed: 15 }) } }, 4);
  const findings = off.findings();
  assert.equal(findings[0]?.code, 'rail-track-end');
  assert.equal(findings[0].available, track.length);
  assert.ok(findings[0].time > 2.6 && findings[0].time < 2.8 && findings[0].required > track.length);
  return loadRailBake({
    cars: [car(560)],
    timetable: new RailRun({ start: 0, from: 560, speed: 15 }),
    end: 4,
    rate: RATE,
  }).then((bake) =>
    assert.throws(
      () => bake.read(0, 1),
      /rail-track-end on car 0 at 2\.[67]\d\d s, at 6\d\d\.\d m on a 600\.0 m track/,
    ),
  );
});

test('R-b: couplers carry the traction to unpowered cars and a weak coupler is a finding; types set limits', () => {
  const pull = new RailRun({ start: 0, from: 100, speed: 0, changes: [{ at: 0, over: 10, by: 10 }] });
  const cars = [car(100), car(85, torques(0)), car(70, torques(0))];
  const couplers = [
    { front: 0, rear: 1, restDistance: 15, tensionLimit: 30000 },
    { front: 1, rear: 2, restDistance: 15 },
  ];
  const rail = run({ cars, couplers, schedule: { timetable: pull } }, 6);
  const tension = rail.findings().filter((f) => f.code === 'rail-coupler-tension');
  assert.ok(tension.length === 1 && tension[0].coupler === 0 && tension[0].available === 30000);
  assert.ok(rail.read(1).couplerForce > 0, 'the trailing car is pulled');
  assert.throws(
    () => run({ cars: cars.slice(0, 2), couplers: [{ front: 0, rear: 1, restDistance: 15, type: 'link-and-pin' }] }, 0),
    /link-and-pin coupler its slack/,
  );
});

test('R-b: the per-run bake reads any time in any order, exact along the track, and refuses a schedule it cannot run', async () => {
  const timetable = new RailTimetable([
    stop,
    new RailRun({ start: 20, from: 400, speed: 0, changes: [{ at: 21, over: 8, by: 8 }] }),
  ]);
  const bake = await loadRailBake({
    cars: [car(60), car(45)],
    couplers: [{ front: 0, rear: 1, restDistance: 15 }],
    timetable,
    end: 26,
  });
  const late = bake.read(1, 24.31);
  const early = bake.read(0, 5.017);
  assert.deepEqual(bake.read(1, 24.31), late);
  assert.equal(early.distance, timetable.distance(5.017));
  assert.equal(late.distance, timetable.distance(24.31) - 15);
  assert.equal(late.speed, timetable.speed(24.31));
  const again = await loadRailBake({
    cars: [car(60), car(45)],
    couplers: [{ front: 0, rear: 1, restDistance: 15 }],
    timetable,
    end: 26,
  });
  assert.deepEqual(again.read(0, 5.017), early);
  const wet = await loadRailBake({ cars: [car(60, { wetness: 1 })], timetable: stop, end: 14 });
  assert.throws(
    () => wet.read(0, 1),
    (e) => e.code === 'failed' && e.findings.some((f) => f.code === 'rail-adhesion'),
  );
});

test('R-c2: a rail bake is keyed by the track content, not its length: two surveys of one length bake apart', async () => {
  // Straight, and the same 600 m bent into a gentle S: one length, two tracks.
  const bent = railTrack(
    Array.from({ length: 301 }, (_, i) => ({ centre: [i > 150 ? 0.5 : 0, 0, 0] })).map((p, i) => ({
      centre: [p.centre[0] * Math.sin(i / 30), 0, 2 * i],
    })),
  );
  assert.notEqual(bent.key, track.key);
  assert.equal(
    railTrack(Array.from({ length: 301 }, (_, i) => ({ centre: [0, 0, 2 * i] }))).key,
    track.key,
    'the same survey keys the same',
  );
  const cruise = new RailRun({ start: 0, from: 60, speed: 5 });
  const bakeOn = async (t) =>
    (await loadRailBake({ cars: [{ ...RAIL_EXAMPLE_CAR, track: t, distance: 60 }], timetable: cruise, end: 0.5 })).bake(
      0,
    ).key;
  const shorter = railTrack(
    Array.from({ length: 301 }, (_, i) => ({ centre: [0, 0, 2 * i] })).map((p, i) => ({
      centre: [p.centre[0], i === 150 ? 1e-9 : 0, p.centre[2]],
    })),
  );
  assert.equal(Math.abs(shorter.length - track.length) < 1e-6, true, 'one length to the micrometre');
  assert.notEqual(await bakeOn(shorter), await bakeOn(track));
});

test('R-c2: a rail bake encodes to bytes and reads back bit for bit without simulating; a stale bake is refused', async () => {
  const timetable = new RailTimetable([
    stop,
    new RailRun({ start: 20, from: 400, speed: 0, changes: [{ at: 21, over: 8, by: 8 }] }),
  ]);
  const options = { cars: [car(60), car(45)], couplers: [{ front: 0, rear: 1, restDistance: 15 }], timetable, end: 26 };
  const bake = await loadRailBake(options);
  const bytes = bake.encode();
  const read = await loadRailBake({ ...options, baked: bytes });
  for (const [c, t] of [
    [0, 5.017],
    [1, 24.31],
    [0, 19.99],
  ])
    assert.deepEqual(read.read(c, t), bake.read(c, t));
  assert.equal(read.bake(1).key, bake.runKey(1));
  // Anything the bake depends on changed (here the second car's brakes) makes it stale: refused, never read.
  const changed = { ...options, cars: [car(60), car(45, torques(6000, 11000))] };
  assert.throws(
    () => new (Object.getPrototypeOf(read).constructor)({ ...changed, baked: bytes }),
    (e) => e.code === 'state' && /run 0 is stale/.test(e.message),
  );
  await assert.rejects(
    loadRailBake({ ...options, timetable: stop, end: 14, baked: bytes }),
    /holds 2 runs; this timetable has 1/,
  );
  await assert.rejects(loadRailBake({ ...options, baked: new Uint8Array(16) }), /not a rail bake/);
});

test('readRailSchedule reads a margo-rail-schedule file onto a track and refuses a bad one by run', () => {
  const file = {
    format: 'margo-rail-schedule',
    version: 1,
    reference: 'the front buffer',
    marks: { gate: { nearest: [3, 50, 101] } },
    runs: [
      { name: 'late', start: 40, chainage: { mark: 'gate', plus: -10 }, speed: 5, film: { seconds: 30 } },
      { name: 'stop', start: 0, chainage: 60, speed: 15, changes: [{ at: 2, over: 12, by: -15 }] },
    ],
  };
  const read = readRailSchedule(file, track);
  assert.deepEqual(read.names, ['stop', 'late']);
  assert.ok(Math.abs(read.marks.gate - 101) < 1e-6);
  assert.equal(read.timetable.runs[0].distance(20), stop.distance(20));
  assert.ok(Math.abs(read.timetable.distance(40) - 91) < 1e-6);
  const bad = (change, pattern) => assert.throws(() => readRailSchedule(change(structuredClone(file)), track), pattern);
  bad((f) => ((f.version = 2), f), /version 1/);
  bad((f) => (delete f.reference, f), /reference/);
  bad((f) => ((f.runs[0].chainage.mark = 'nowhere'), f), /run 0 "late": no mark "nowhere"/);
  bad((f) => ((f.runs[1].speed = undefined), f), /run 1 "stop": give a finite/);
  bad((f) => ((f.runs[1].seconds = 3), f), /unknown key "seconds"/);
  bad((f) => ((f.runs[1].start = 40), f), /also starts at 40/);
  bad((f) => ((f.runs[1].changes[0].over = 0), f), /run 1 "stop": Invalid speed change/);
});
