// The shared route, schedule and state layer (`@margoengine/physics/schedule`, docs/vehicle-library.md item 4): routes
// (rail, path, sea lane), the `margo-schedule` file read onto them, the one state, and a rail schedule read through it
// giving readRailSchedule's very numbers. No film code: Last Train's timetable is read as data on a made-up track.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { railTrack, readRailSchedule } from '@margoengine/physics/rail';
import { importGeoJSON } from '@margoengine/road/geojson';
import {
  MARGO_SCHEDULE_SCHEMA,
  speedLimitAt,
  SCHEDULE_LIMITS,
  fromRailSchedule,
  networkPath,
  networkRoute,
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
  assert.deepEqual(s.intent('doors-left', arrive.time + 2), { open: true, to: 1, since: arrive.time + 2, changes: 1 });
  assert.deepEqual(s.intent('never', 1e6), { open: false, to: 0, since: -Infinity, changes: 0 });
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
    [base([go, { intent: { group: 'window', open: true, to: 1.5, at: 1 } }]), /"to" is how far open, 0 to 1/],
    [base([go, { intent: { group: 'window', open: true, to: 0, at: 1 } }]), /close the group instead/],
    [base([go, { intent: { group: 'window', open: false, to: 0.3, at: 1 } }]), /a closing goes "to" 0/],
    [base([go, { intent: { group: 'window', open: true, at: 1, over: 4 } }]), /unknown key "over"/],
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
      entries: [{ start: { time: 0, at: 0, speed: 5 } }, { speed: { to: 4, at: { passes: 3000 } } }, { stop: { at: { mark: 'pier' }, dwell: 600 } }],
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
  assert.deepEqual(Object.keys(MARGO_SCHEDULE_SCHEMA.properties).sort(), ['entries', 'format', 'limits', 'marks', 'place', 'places', 'reference', 'vehicle', 'version']);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(MARGO_SCHEDULE_SCHEMA)));
});

test('an intent opens partly: `to` is how far open, the state gives it, and closing returns it to 0', () => {
  const s = readSchedule(
    {
      format: 'margo-schedule',
      version: 1,
      reference: 'front',
      entries: [
        { start: { time: 0, at: 0, speed: 0 } },
        { intent: { group: 'window-3', open: true, to: 0.4, at: 10 } },
        { intent: { group: 'window-3', open: true, at: 20 } },
        { intent: { group: 'window-3', open: false, at: 30 } },
      ],
    },
    straight,
  );
  assert.deepEqual(s.intent('window-3', 5), { open: false, to: 0, since: -Infinity, changes: 0 });
  assert.deepEqual(s.intent('window-3', 12), { open: true, to: 0.4, since: 10, changes: 1 });
  assert.deepEqual(s.intent('window-3', 25), { open: true, to: 1, since: 20, changes: 2 });
  assert.deepEqual(s.intent('window-3', 31), { open: false, to: 0, since: 30, changes: 3 });
  assert.deepEqual(s.events(0, 100).filter((e) => e.kind === 'intent').map((e) => e.to), [0.4, 1, 0]);
});

test('a network route: the shortest way through a graph, one-way roads kept, via places, and refusals', () => {
  // A square block, 100 m sides, with a long detour; the east side (1 -> 2) is one-way northward.
  const network = {
    nodes: [
      [0, 0, 0],
      [100, 0, 0],
      [100, 0, 100],
      [0, 0, 100],
      [50, 0, -300],
    ],
    roads: [
      { from: 0, to: 1 },
      { from: 1, to: 2, direction: 'forward' },
      { from: 2, to: 3 },
      { from: 3, to: 0 },
      { from: 0, to: 4 },
      { from: 4, to: 1 },
    ],
  };
  const path = networkPath(network, 0, 2);
  assert.ok([[0, 1, 2], [0, 3, 2]].some((n) => n.join() === path.nodes.join()), path.nodes.join());
  near(path.length, 200, 1e-9, 'two sides');
  // Against the one-way: 2 -> 1 goes round by 3, 0 (300 m), not down the east side.
  assert.deepEqual(networkPath(network, 2, 1).nodes, [2, 3, 0, 1]);
  assert.deepEqual(networkPath(network, 2, 1, { anyDirection: true }).nodes, [2, 1]);
  // Via a far place, and from a world point (its nearest node).
  assert.deepEqual(networkPath(network, [1, 0, 2], 1, { via: [4] }).nodes, [0, 4, 1]);
  const route = networkRoute(network, 0, 2, { radius: 10, via: [1] });
  assert.equal(route.kind, 'road');
  assert.deepEqual(route.nodes, [0, 1, 2]);
  near(route.length, 180 + (Math.PI / 2) * 10, 1e-9, 'rounded corner');
  const s = readSchedule({ format: 'margo-schedule', version: 1, reference: 'front axle', entries: [{ start: { time: 0, at: 0, speed: 5 } }] }, route);
  near(s.state(10).frame.position[0], 50, 1e-9, 'runs on the road');
  assert.throws(() => networkPath({ nodes: network.nodes, roads: [{ from: 0, to: 1, direction: 'reverse' }] }, 0, 1), /no way from node 0 to node 1 keeping one-way roads/);
  assert.throws(() => networkPath(network, 0, 9), /node 9, not in the network/);
  assert.throws(() => networkPath({ nodes: network.nodes, roads: [{ from: 0, to: 7 }] }, 0, 1), /road 0 joins nodes that are not in the network/);
  assert.throws(() => networkPath(network, 0, 0), /one place/);
});

test('a GeoJSON road through @margoengine/road importGeoJSON becomes a route a schedule stops on', () => {
  // Three streets in local metres; Back Street is the long way round (a custom projection); Main Street is one-way eastward.
  const doc = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', id: 'main', properties: { highway: 'residential', oneway: 'yes' }, geometry: { type: 'LineString', coordinates: [[0, 0], [300, 0], [600, 0]] } },
      { type: 'Feature', id: 'mill', properties: { highway: 'residential' }, geometry: { type: 'LineString', coordinates: [[600, 0], [600, 400]] } },
      { type: 'Feature', id: 'back', properties: { highway: 'residential' }, geometry: { type: 'LineString', coordinates: [[0, 0], [-100, 0], [-100, 400], [600, 400]] } },
    ],
  };
  const network = importGeoJSON(doc, { project: ([x, z]) => [x, 0, z] });
  const route = networkRoute(network, [0, 0, 0], [600, 0, 400], { radius: 20 });
  // East along Main Street (one-way, the short way), then up Mill Lane: 1000 m less the corner's cut.
  near(route.length, 1000 - 40 + Math.PI * 10, 1e-6, 'Main Street and Mill Lane');
  // Back the other way the one-way sends it the long way, by Back Street (1200 m).
  const back = networkPath(network, [600, 0, 400], [0, 0, 0]);
  near(back.length, 1200, 1e-6, 'Back Street');
  assert.ok(back.points.every((p) => !(p[2] === 0 && p[0] > 0)), 'never down Main Street against its one-way');
  const s = readSchedule(
    {
      format: 'margo-schedule',
      version: 1,
      reference: 'the bus front',
      marks: { mill: { nearest: [600, 0, 200] } },
      entries: [{ start: { time: 0, at: 0, speed: 10 } }, { stop: { at: { mark: 'mill' }, dwell: 20 } }],
    },
    route,
  );
  const stand = s.state(200);
  assert.equal(stand.stopped, true);
  near(stand.frame.position[0], 600, 1e-6, 'at the Mill Lane stop, x');
  near(stand.frame.position[2], 200, 1e-6, 'at the Mill Lane stop, z');
});

test('a schedule keeps to its route\'s speed limits: per-leg limits, a sea lane\'s, and the run and place named when it does not', () => {
  // 0-400 m at 20 m/s allowed, 400-800 m at 10, then none.
  const road = pathRoute([[0, 0, 0], [400, 0, 0], [800, 0, 0], [1600, 0, 0]], { limits: [20, 10, null] });
  assert.equal(speedLimitAt(road, 100), 20);
  assert.equal(speedLimitAt(road, 400), 10, 'a boundary takes the lower');
  assert.equal(speedLimitAt(road, 900), Infinity);
  const file = (entries) => ({ format: 'margo-schedule', version: 1, reference: 'front', entries });
  const ok = readSchedule(
    file([
      { name: 'go', start: { time: 0, at: 0, speed: 18 } },
      { speed: { to: 10, at: { passes: 200 } } },
      { speed: { to: 25, at: { passes: 800 } } },
    ]),
    road,
  );
  let worst = 0;
  for (let t = 0; t < 120; t += 0.01) worst = Math.max(worst, Math.abs(ok.speed(t)) - speedLimitAt(road, ok.distance(t)));
  assert.ok(worst <= 1e-9, `within the limits everywhere: ${worst}`);
  // Slowing too late: still above 10 m/s at 400 m.
  assert.throws(
    () => readSchedule(file([{ name: 'go', start: { time: 0, at: 0, speed: 18 } }, { speed: { to: 10, at: { passes: 395 } } }]), road),
    /run "go": .* m\/s at .* s, 40\d\.\d m along the route, is over the 10\.00 m\/s limit from 400\.0 to 800\.0 m/,
  );
  // A stretch far shorter than a second's travel is still seen.
  const blip = pathRoute([[0, 0, 0], [1000, 0, 0]], { limits: [{ from: 500, to: 500.5, speed: 5 }] });
  assert.throws(() => readSchedule(file([{ start: { time: 0, at: 0, speed: 30 } }]), blip), /limit from 500\.0 to 500\.5 m/);
  // A sea lane's leg limit is a route limit.
  const lane = seaLane({ waypoints: [[0, 0], [2000, 0], [4000, 0]], legs: [{}, { speedLimit: 4 }] });
  assert.deepEqual(lane.limits, [{ from: 2000, to: 4000, speed: 4 }]);
  assert.throws(() => readSchedule(file([{ start: { time: 0, at: 0, speed: 6 } }]), lane), /over the 4\.00 m\/s limit/);
  assert.throws(() => pathRoute([[0, 0, 0], [1, 0, 0]], { limits: [1, 2] }), /one limit per leg/);
  assert.throws(() => pathRoute([[0, 0, 0], [1, 0, 0]], { limits: [{ from: 0, to: 1, speed: 0 }] }), /speed above 0/);
});

test('a network route carries each road\'s limit the way it is driven, from OSM maxspeed through importGeoJSON', () => {
  const doc = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { highway: 'primary', maxspeed: '30 mph', 'maxspeed:backward': '20 mph' }, geometry: { type: 'LineString', coordinates: [[0, 0], [500, 0]] } },
      { type: 'Feature', properties: { highway: 'residential', 'maxspeed:type': 'GB:nsl_restricted' }, geometry: { type: 'LineString', coordinates: [[500, 0], [500, 300]] } },
    ],
  };
  const network = importGeoJSON(doc, { project: ([x, z]) => [x, 0, z] });
  const mph = 0.44704;
  const out = networkRoute(network, [0, 0, 0], [500, 0, 300], { radius: 10 });
  assert.equal(out.limits.length, 2);
  near(out.limits[0].speed, 30 * mph, 1e-12, 'Main Road along its way');
  near(out.limits[0].to, out.limits[1].from, 1e-9, 'the corner splits at its middle');
  const back = networkRoute(network, [500, 0, 300], [0, 0, 0]);
  near(back.limits.at(-1).speed, 20 * mph, 1e-12, 'against its way, maxspeed:backward');
  // A bus at the limits runs; one at 15 m/s (33.6 mph) is refused on the 30 mph road.
  const go = (speed) => ({ format: 'margo-schedule', version: 1, reference: 'bus front', entries: [{ start: { time: 0, at: 0, speed } }, { stop: { at: 750 } }] });
  assert.doesNotThrow(() => readSchedule(go(13), out));
  assert.throws(() => readSchedule(go(15), out), /over the 13\.41 m\/s limit/);
  assert.throws(() => networkPath({ nodes: [[0, 0, 0], [1, 0, 0]], roads: [{ from: 0, to: 1, speedLimit: -3 }] }, 0, 1), /speedLimit is m\/s above 0/);
});

test('a schedule names its places: legs resolve to metres, the motion and its key are unchanged, bad legs refuse', () => {
  const base = { format: 'margo-schedule', version: 1, reference: 'midship', marks: { gate: { at: 600 } }, entries: [{ start: { time: 0, at: 0, speed: 0 } }, { depart: { speed: 6, at: 2 } }] };
  const plain = readSchedule(base, straight);
  assert.deepEqual(plain.places, [], 'a file that names no places has none');
  const placed = readSchedule({ ...base, places: [{ place: 'quay' }, { place: 'bay', from: { mark: 'gate', plus: 100 }, era: '1910' }, { place: 'sea', from: 1500 }] }, straight);
  assert.deepEqual(placed.places.map((l) => [l.place, l.from, l.era]), [['quay', 0, null], ['bay', 700, '1910'], ['sea', 1500, null]]);
  assert.equal(placed.distance(40), plain.distance(40), 'places never change the motion');
  assert.equal(placed.key(), plain.key(), 'nor a bake key');
  assert.deepEqual(readSchedule({ ...base, place: 'quay' }, straight).places.map((l) => [l.place, l.from]), [['quay', 0]]);
  const bad = [
    [{ place: 'a', places: [{ place: 'a' }] }, /not both/],
    [{ places: [] }, /one or more legs/],
    [{ places: [{ place: 'a' }, { place: 'b', from: 0 }] }, /not after the leg before/],
    [{ places: [{ place: 'a', from: 10 }] }, /first leg starts at 10 m/],
    [{ places: [{ place: 'a' }, { place: 'b', from: 9000 }] }, /outside the route/],
    [{ places: [{ place: 'a' }, { place: 'b', from: { mark: 'nope' } }] }, /no mark "nope"/],
    [{ places: [{ place: '' }] }, /id of a place/],
    [{ places: [{ place: 'a', extra: 1 }] }, /unknown key "extra"/],
    [{ places: [{ place: 'a', era: 3 }] }, /era is a non-empty string/],
    [{ place: 7 }, /id of a place/],
  ];
  for (const [extra, message] of bad) assert.throws(() => readSchedule({ ...base, ...extra }, straight), message);
  assert.ok(MARGO_SCHEDULE_SCHEMA.properties.places && MARGO_SCHEDULE_SCHEMA.properties.place, 'the schema lists them');
});
