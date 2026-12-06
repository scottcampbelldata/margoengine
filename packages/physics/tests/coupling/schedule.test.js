// The shared route, schedule and state layer (`@margoengine/physics/schedule`, docs/vehicle-library.md item 4): routes
// (rail, path, sea lane), the `margo-schedule` file read onto them, the one state, and a rail schedule read through it
// giving readRailSchedule's very numbers. No film code: Last Train's timetable is read as data on a made-up track.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { railTrack, readRailSchedule } from '@margoengine/physics/rail';
import {
  MARGO_SCHEDULE_SCHEMA,
  SCHEDULE_LIMITS,
  fromRailSchedule,
  pathRoute,
  railRoute,
  readSchedule,
  seaLane,
} from '@margoengine/physics/schedule';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
const straight = pathRoute([
  [0, 0, 0],
  [2000, 0, 0],
]);

test('a path route: arc length, frames and nearest, with a rounded corner tangent to both legs', () => {
  const route = pathRoute(
    [
      [0, 0, 0],
      [100, 0, 0],
      [100, 0, 100],
    ],
    { radius: 20 },
  );
  // Two legs of 100 m, each cut by the tangent 20 m, joined by a quarter circle of 20 m.
  near(route.length, 160 + (Math.PI / 2) * 20, 1e-9, 'length');
  const enter = route.at(80),
    mid = route.at(80 + (Math.PI / 4) * 20),
    leave = route.at(80 + (Math.PI / 2) * 20);
  assert.deepEqual([...enter.position].map((v) => +v.toFixed(9)), [80, 0, 0]);
  assert.deepEqual([...leave.position].map((v) => +v.toFixed(9)), [100, 0, 20]);
  near(Math.hypot(mid.position[0] - 80, mid.position[2] - 20), 20, 1e-9, 'on the arc');
  near(mid.forward[0], Math.SQRT1_2, 1e-9, 'forward x halfway round');
  near(mid.forward[2], Math.SQRT1_2, 1e-9, 'forward z halfway round');
  near(route.nearest([50, 3, -4]), 50, 1e-9, 'nearest on the first leg');
  near(route.nearest([100, 0, 60]), 80 + (Math.PI / 2) * 20 + 40, 1e-9, 'nearest on the second leg');
  // Past the end it runs straight on.
  near(route.at(route.length + 10).position[2], 110, 1e-9, 'past the end');
  assert.throws(() => pathRoute([[0, 0, 0]]), /two or more/);
  assert.throws(() => pathRoute([[0, 0, 0], [0, 5, 0]]), /one place in plan/);
});

test('a schedule stops exactly at its mark within the limits, dwells, departs and fires its events', () => {
  const file = {
    format: 'margo-schedule',
    version: 1,
    reference: 'the front of the made-up tram',
    marks: { halt: { at: 600 } },
    entries: [
      { name: 'away', start: { time: 0, at: 100, speed: 10 } },
      { name: 'halt', stop: { at: { mark: 'halt' }, dwell: 30 } },
      { name: 'doors', intent: { group: 'doors-left', open: true, at: { after: 'halt', plus: 2 } } },
      { intent: { group: 'doors-left', open: false, at: { after: 'leave', plus: -3 } } },
      { action: { who: 'guard', do: 'wave', at: { after: 'leave', plus: -5 }, until: { after: 'leave' } } },
      { name: 'leave', depart: { speed: 8 } },
      { damage: { what: 'pantograph', cause: 'ice', at: { passes: 900 } } },
    ],
  };
  const s = readSchedule(file, straight);
  const arrive = s.timeline.find((e) => e.kind === 'arrive');
  near(s.distance(arrive.time), 600, 1e-6, 'stands at the mark');
  assert.equal(s.speed(arrive.time), 0);
  // The default limits: braking from 10 m/s takes max(1.5 * 10 / decel, sqrt(6 * 10 / jerk)).
  const over = Math.max((1.5 * 10) / SCHEDULE_LIMITS.decel, Math.sqrt((6 * 10) / SCHEDULE_LIMITS.jerk));
  near(arrive.time, (600 - 100 - 5 * over) / 10 + over, 1e-6, 'arrival time');
  let peak = 0;
  for (let t = 0; t < arrive.time + 60; t += 0.01) peak = Math.max(peak, Math.abs(s.acceleration(t)));
  assert.ok(peak <= SCHEDULE_LIMITS.decel + 1e-9, `peak ${peak}`);
  const leave = s.timeline.find((e) => e.kind === 'depart');
  near(leave.time, arrive.time + 30, 1e-9, 'departs after the dwell');
  // Intents: closed before, open from arrival + 2 s, closed 3 s before leaving.
  assert.equal(s.intent('doors-left', arrive.time + 1).open, false);
  assert.deepEqual(s.intent('doors-left', arrive.time + 2), { open: true, since: arrive.time + 2, changes: 1 });
  assert.equal(s.intent('doors-left', leave.time - 2).open, false);
  assert.deepEqual(s.groups, ['doors-left']);
  assert.deepEqual(s.actions(leave.time - 1).map((a) => a.who), ['guard']);
  assert.deepEqual(s.actions(leave.time), []);
  const hit = s.damage(1e6)[0];
  near(s.distance(hit.time), 900, 1e-6, 'damage as it passes 900 m');
  assert.equal(s.damage(hit.time - 0.01).length, 0);
  assert.deepEqual(
    s.events(arrive.time, leave.time + 0.001).map((e) => e.kind),
    ['arrive', 'intent', 'action', 'intent', 'depart'],
  );
  // The one state: position on the route, speed, acceleration, stand.
  const state = s.state(arrive.time + 10);
  assert.equal(state.stopped, true);
  near(state.frame.position[0], 600, 1e-6, 'state position');
  assert.equal(state.run, 'away');
  const under = s.state(5);
  assert.equal(under.stopped, false);
  assert.equal(under.speed, 10);
  near(under.frame.position[0], 150, 1e-9, 'under way');
});

test('the schedule refuses what it cannot run, the entry named (fail closed)', () => {
  const base = (entries, extra = {}) => ({ format: 'margo-schedule', version: 1, reference: 'front', entries, ...extra });
  const go = { name: 'go', start: { time: 0, at: 0, speed: 20 } };
  const cases = [
    [{ ...base([go]), format: 'margo-rail-schedule' }, /format "margo-schedule"/],
    [base([go], { extra: 1 }), /unknown key "extra"/],
    [base([{ stop: { at: 10 } }]), /begin with a start/],
    [base([go, { stop: { at: 50 } }]), /entry 1: the stop is .* m too near/],
    [base([go, { stop: { at: 500 } }, { depart: { speed: 5 } }]), /give a depart time/],
    [base([go, { stop: { at: 500, over: 2 } }]), /over the limit/],
    [base([go, { speed: { to: 10, at: { after: 'nowhere' } } }]), /no earlier entry named "nowhere"/],
    [base([go, { stop: { at: { mark: 'pier' } } }]), /no mark "pier"/],
    [base([go, { start: { time: 0, at: 3, speed: 1 } }]), /another run also starts at 0 s/],
    [base([go, { depart: { speed: 4, at: 3 } }]), /under way; stop before/],
    [base([go, { speed: { to: 0, at: 1 } }, { speed: { to: 5, at: 2 } }]), /starts before the one before ends/],
    [base([go, { intent: { group: 'door', at: 1 } }]), /"open" is true or false/],
    [base([go, { speed: { to: 1, at: 1 }, stop: { at: 9 } }]), /exactly one of/],
    [base([go, { stop: { at: { chainage: 300 } } }]), /chainage needs a rail route/],
    [base([go, { damage: { what: 'hull', at: { passes: -50 } } }]), /never passes/],
  ];
  for (const [file, message] of cases) assert.throws(() => readSchedule(file, straight), message);
});

test('Last Train\'s rail timetable read through margo-schedule gives readRailSchedule\'s very numbers (0 m, 0 m/s)', () => {
  const json = JSON.parse(readFileSync(new URL('../../../../examples/showcase-films/last-train-timetable.json', import.meta.url), 'utf8'));
  // A made-up winding line long enough for every chainage, its chainage offset from distance so the marks matter.
  const track = railTrack(
    Array.from({ length: 1201 }, (_, i) => ({ centre: [4 * i, 0, 60 * Math.sin(i / 40)], chainage: 37 + 4.1 * i })),
  );
  const old = readRailSchedule(json, track),
    now = readSchedule(fromRailSchedule(json), railRoute(track));
  assert.deepEqual(now.names, old.names);
  for (let t = 0; t <= 3100; t += 0.37) {
    assert.equal(now.distance(t), old.timetable.distance(t), `distance at ${t}`);
    assert.equal(now.speed(t), old.timetable.speed(t), `speed at ${t}`);
    assert.equal(now.acceleration(t), old.timetable.acceleration(t), `acceleration at ${t}`);
  }
  assert.deepEqual(now.timetable.stands(), old.timetable.stands());
  // The film slots never key the motion: changing one keeps the key.
  const again = structuredClone(json);
  again.runs.at(-1).film = { seconds: 1 };
  assert.equal(readSchedule(fromRailSchedule(again), railRoute(track)).key(), now.key());
});

test('a sea lane: legs with width, depth and speed limit, the autopilot track, and a seaworthiness check', () => {
  const lane = seaLane({
    waypoints: [
      [0, 0],
      [4000, 0],
      [4000, 3000],
    ],
    radius: 600,
    width: 800,
    legs: [{ depth: 12 }, { depth: 7.5, speedLimit: 4 }],
  });
  assert.equal(lane.kind, 'sea');
  near(lane.length, 3400 + 2400 + (Math.PI / 2) * 600, 1e-6, 'two legs cut by their tangents plus the arc');
  assert.deepEqual(lane.track().waypoints, [
    [0, 0],
    [4000, 0],
    [4000, 3000],
  ]);
  assert.equal(lane.legAt(100), 0);
  assert.equal(lane.legAt(lane.length - 1), 1);
  assert.deepEqual(lane.check({ draught: 6, beam: 20 }), []);
  assert.match(lane.check({ draught: 7, beam: 20 }).join(), /leg 1: depth 7.5 m under the draught 7 m/);
  assert.match(lane.check({ draught: 5, beam: 900 }).join(), /leg 0: width 800 m narrower/);
  assert.throws(() => seaLane({ waypoints: [[0, 0], [1, 1]], legs: [] }), /one entry per leg/);
  // A schedule on the lane, by its marks.
  const s = readSchedule(
    {
      format: 'margo-schedule',
      version: 1,
      reference: 'midship',
      marks: { pier: { nearest: [4000, 0, 2600] } },
      entries: [{ start: { time: 0, at: 0, speed: 5 } }, { stop: { at: { mark: 'pier' }, dwell: 600 } }],
    },
    lane,
  );
  const stand = s.state(2000);
  assert.equal(stand.stopped, true);
  near(stand.frame.position[0], 4000, 1e-6, 'stands at the pier, x');
  near(stand.frame.position[2], 2600, 1e-6, 'stands at the pier, z');
});

test('the JSON Schema names every verb and file key the reader takes', () => {
  const entry = MARGO_SCHEDULE_SCHEMA.properties.entries.items;
  assert.deepEqual(Object.keys(entry.properties).sort(), ['action', 'change', 'damage', 'depart', 'film', 'intent', 'name', 'note', 'speed', 'start', 'stop']);
  assert.deepEqual(entry.oneOf.map((o) => o.required[0]).sort(), ['action', 'change', 'damage', 'depart', 'intent', 'speed', 'start', 'stop']);
  assert.deepEqual(Object.keys(MARGO_SCHEDULE_SCHEMA.properties).sort(), ['entries', 'format', 'limits', 'marks', 'reference', 'vehicle', 'version']);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(MARGO_SCHEDULE_SCHEMA)));
});
