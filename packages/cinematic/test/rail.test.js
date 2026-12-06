import test from 'node:test';
import assert from 'node:assert/strict';
import { RailConsist } from '../dist/rail.js';
import { RailRun, RailTimetable, RailTrack } from '@margoengine/physics/rail';

const near = (a, b, limit, what = '') =>
  assert.ok(Math.abs(a - b) <= limit, `${what} ${a} is not ${b} within ${limit}`);
const rotate = (v, q) => {
  const [x, y, z, w] = q,
    t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [0, 1, 2].map((i) => v[i] + w * t[i] + [y * t[2] - z * t[1], z * t[0] - x * t[2], x * t[1] - y * t[0]][i]);
};

/**
 * Top-of-rail points like a surveyed line's: 300 m straight on a 2 % grade, a 150 m radius right-hand curve rising at
 * 3 %, then straight and level, the grades joined by vertical curves of 2000 m radius, sampled every
 * 2 m of distance except where the samples of two survey pieces meet, 2.9 m
 * apart (the Last Train centreline has 13 such gaps).
 */
function line() {
  const points = [];
  let x = 0,
    z = 0,
    y = 1000,
    heading = 0,
    grade = 0.02;
  const gaps = new Set([40, 150, 151, 260]);
  for (let i = 0; i < 400; i++) {
    points.push([x, y, z]);
    const step = gaps.has(i) ? 2.9 : 2,
      curve = i >= 150 && i < 260 ? -step / 150 : 0,
      target = i < 150 ? 0.02 : i < 260 ? 0.03 : 0;
    heading += curve;
    x += step * Math.sin(heading);
    z += step * Math.cos(heading);
    grade += Math.max(-step / 2000, Math.min(step / 2000, target - grade));
    y += step * grade;
  }
  return points;
}
const points = line();
const cant = points.map((_, i) => (i >= 160 && i < 250 ? 0.05 : 0));

/** Height of the straight-segment line through the points (the swept rail mesh) under (x, z), nearest segment. */
function railHeight(x, z) {
  let best = Infinity,
    height = NaN;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i],
      b = points[i + 1],
      dx = b[0] - a[0],
      dz = b[2] - a[2],
      u = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz))),
      d = (a[0] + dx * u - x) ** 2 + (a[2] + dz * u - z) ** 2;
    if (d < best) (best = d), (height = a[1] + (b[1] - a[1]) * u);
  }
  return height;
}

test('the track has no step in height or grade between its points, and its distance is its length', () => {
  const track = new RailTrack({ points });
  for (let i = 1; i + 1 < points.length; i++) {
    const d = track.distances[i],
      before = track.at(d - 1e-7),
      after = track.at(d + 1e-7);
    for (let k = 0; k < 3; k++) {
      near(before.position[k], after.position[k], 1e-6, `position at point ${i}`);
      near(before.forward[k], after.forward[k], 1e-5, `direction at point ${i}`);
      near(track.at(d).position[k], points[i][k], 1e-9, `passes point ${i}`);
    }
  }
  // Distance along the curve is the arc length to a millimetre per 100 m, gaps included.
  let arc = 0;
  for (let s = 0; s < track.length; s += 0.05) {
    const a = track.at(s).position,
      b = track.at(Math.min(s + 0.05, track.length)).position;
    arc += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  near(arc, track.length, track.length * 1e-5, 'arc length');
});

test('the cant banks the track about its centreline, raising the left rail', () => {
  const track = new RailTrack({ points, cant }),
    f = track.at(track.distances[200]);
  // Across the rails the left one stands sin(cant) higher per metre, on the level part of the frame.
  near(-f.right[1], Math.sin(0.05) * Math.hypot(f.forward[0], f.forward[2]), 1e-12, 'cant');
  for (const v of [f.forward, f.up, f.right]) near(Math.hypot(...v), 1, 1e-12, 'unit');
  near(f.forward[0] * f.up[0] + f.forward[1] * f.up[1] + f.forward[2] * f.up[2], 0, 1e-12, 'square');
});

// Three vehicles: a Bo'Bo' locomotive and two bogie carriages, positions from the train's front buffer.
const vehicles = [
  { bogies: [-2.93, -10.13], axles: [1.2, -1.2], wheelRadius: 0.47, origin: -6.53 },
  { bogies: [-15.94, -27.94], axles: [0.9, -0.9], wheelRadius: 0.35, origin: -21.94 },
  { bogies: [-33.7, -45.7], axles: [0.9, -0.9], wheelRadius: 0.35 },
];
/** 15 m/s from 60 m, braking to a stand over 15 s from 36 s (all on the level): peak 1.5 m/s^2. */
const brake = new RailRun({ start: 0, from: 60, speed: 15, changes: [{ at: 36, over: 15, by: -15 }] });
const front = (t) => brake.distance(t);

test('every wheelset of every vehicle stays on the rail tops over the whole run while the bodies ride', () => {
  const track = new RailTrack({ points, cant }),
    consist = new RailConsist({ track, vehicles, run: brake, ride: { rider: 'seated', seed: 4 } });
  let worst = 0,
    roll = 0,
    pitch = 0,
    lift = 0;
  for (let t = 0; t < 54; t += 1 / 15) {
    consist.at(t);
    consist.vehicles.forEach((vehicle, k) => {
      roll = Math.max(roll, Math.abs(vehicle.ride.roll));
      if (t > 36.5 && t < 46) pitch = Math.max(pitch, vehicle.ride.pitch);
      vehicle.wheelsets.forEach((set, i) =>
        set.forEach((w, j) => {
          const s = front(t) + vehicles[k].bogies[i] + vehicles[k].axles[j],
            rail = track.at(s),
            axle = rotate([1, 0, 0], w.quaternion),
            // The wheel turns about its axle, so its lowest point is down the rail normal square to the axle.
            square = [0, 1, 2].map(
              (n) => rail.up[n] - (rail.up[0] * axle[0] + rail.up[1] * axle[1] + rail.up[2] * axle[2]) * axle[n],
            ),
            down = square.map((v) => (-vehicles[k].wheelRadius * v) / Math.hypot(...square)),
            left = rotate([0.5, 0, 0], w.quaternion);
          for (const side of [1, -1]) {
            // The tread's lowest point under each wheel, against the rail top under it.
            const contact = [0, 1, 2].map((n) => w.position[n] + down[n] + side * left[n]),
              top = [0, 1, 2].map((n) => rail.position[n] - side * 0.5 * rail.right[n]);
            for (let n = 0; n < 3; n++) worst = Math.max(worst, Math.abs(contact[n] - top[n]));
          }
          // Against the rail mesh (straight between the points): the axle's middle on the track centre.
          const middle = [0, 1, 2].map((n) => w.position[n] + down[n]);
          lift = Math.max(lift, Math.abs(middle[1] - railHeight(middle[0], middle[2])));
        }),
      );
    });
  }
  assert.ok(worst <= 0.002, `a wheel leaves its rail by ${worst} m`);
  assert.ok(lift <= 0.002, `a wheelset stands ${lift} m off the rail mesh`);
  // The bodies still ride: out of the curve on their springs, nose down when braking.
  assert.ok(roll > 0.015, `body roll ${roll} rad`);
  assert.ok(pitch > 0.0008, `body pitch when braking ${pitch} rad`);
});

test('the bogies follow the wheelsets, not the body, and the local poses rebuild the world ones', () => {
  const track = new RailTrack({ points, cant }),
    consist = new RailConsist({
      track,
      vehicles,
      run: new RailRun({ start: 0, from: 60, speed: 15 }),
      ride: { comfort: 6, seed: 1 },
    }).at(18),
    still = new RailConsist({ track, vehicles, run: new RailRun({ start: 0, from: 60, speed: 15 }), ride: null }).at(
      18,
    );
  consist.vehicles.forEach((vehicle, k) => {
    vehicle.bogies.forEach((bogie, i) => {
      for (let n = 0; n < 3; n++) near(bogie.position[n], still.vehicles[k].bogies[i].position[n], 1e-9, 'bogie');
      // parent * local = world, for the bogie on the body and each wheelset on its bogie.
      for (const [parent, child] of [[vehicle.body, bogie], ...vehicle.wheelsets[i].map((w) => [bogie, w])]) {
        const p = rotate(child.local.position, parent.quaternion),
          probe = rotate(rotate([0.3, -0.2, 0.9], child.local.quaternion), parent.quaternion),
          direct = rotate([0.3, -0.2, 0.9], child.quaternion);
        for (let n = 0; n < 3; n++) {
          near(parent.position[n] + p[n], child.position[n], 1e-9, 'local position');
          near(probe[n], direct[n], 1e-9, 'local rotation');
        }
      }
    });
    // The bogie frame stands at rail level under its pivot: its wheelsets sit at the wheel radius above it.
    const w = vehicle.wheelsets[0][0].local.position;
    near(w[1], vehicles[k].wheelRadius, 0.002, 'axle height in the bogie');
    near(w[2], vehicles[k].axles[0], 0.002, 'axle place in the bogie');
  });
});

test('uneven point spacing gives no lurch: constant speed on a straight level track keeps the body still', () => {
  const straight = [];
  for (let i = 0, z = 0; i < 200; i++, z += i % 17 === 0 ? 2.9 : 2) straight.push([0, 500, z]);
  const consist = new RailConsist({
    track: new RailTrack({ points: straight }),
    vehicles: [vehicles[1]],
    run: new RailRun({ start: 0, from: 40, speed: 12 }),
    ride: { comfort: 0, seed: 0 },
  });
  let pitch = 0;
  for (let t = 0; t < 20; t += 1 / 30) pitch = Math.max(pitch, Math.abs(consist.at(t).vehicles[0].ride.pitch));
  assert.ok(pitch < 1e-5, `the body pitches ${pitch} rad at constant speed`);
});

test('wheelsets turn by the distance rolled over their radius', () => {
  const consist = new RailConsist({
    track: new RailTrack({ points }),
    vehicles,
    run: new RailRun({ start: 0, from: 10, speed: 1 }),
    ride: null,
  });
  const turn = (t) => {
    const q = consist.at(t).vehicles[1].wheelsets[0][0].local.quaternion;
    return 2 * Math.atan2(q[0], q[3]);
  };
  const d = turn(0.2) - turn(0);
  near(d - 2 * Math.PI * Math.round(d / (2 * Math.PI)), 0.2 / 0.35, 1e-6, 'turn');
});

test('bad input is refused', () => {
  assert.throws(() => new RailTrack({ points: [[0, 0, 0]] }), RangeError);
  assert.throws(
    () =>
      new RailTrack({
        points: [
          [0, 0, 0],
          [0, 0, 0],
        ],
      }),
    RangeError,
  );
  assert.throws(() => new RailTrack({ points, cant: points.map(() => 1) }), RangeError);
  const track = new RailTrack({ points });
  assert.throws(
    () => new RailConsist({ track, vehicles: [{ bogies: [0] }], run: new RailRun({ start: 0, from: 0, speed: 0 }) }),
    RangeError,
  );
  assert.throws(
    () =>
      new RailConsist({ track, vehicles: [{ bogies: [-5, 5] }], run: new RailRun({ start: 0, from: 0, speed: 0 }) }),
    RangeError,
  );
  assert.throws(
    () => new RailConsist({ track, vehicles: [], run: new RailRun({ start: 0, from: 0, speed: 0 }) }),
    RangeError,
  );
  assert.throws(
    () =>
      new RailConsist({ track, vehicles, run: { distance: () => NaN, speed: () => 0, acceleration: () => 0 } }).at(0),
    RangeError,
  );
  assert.throws(() => track.at(Infinity), RangeError);
});

// A survey's chainage runs 2 m a point, but where two survey pieces meet the points stand 2.9 m apart.
const chainage = points.map((_, i) => 2 * i);
const surveyed = () =>
  new RailTrack({
    points,
    chainage,
    structures: [
      { type: 'tunnel', from: 400, to: 500 },
      { type: 'viaduct', from: 60, to: 120 },
      { type: 'station', from: 700, to: 760 },
    ],
  });

test('chainage maps to distance along the curve and back, across a survey gap and past either end', () => {
  const track = surveyed();
  for (const i of [0, 40, 41, 150, 152, 399])
    near(track.distanceAt(chainage[i]), track.distances[i], 1e-9, `point ${i}`);
  // Point 40 to 41 is a 2.9 m gap in 2 m of chainage: half its chainage is half its length.
  near(track.distanceAt(81), (track.distances[40] + track.distances[41]) / 2, 1e-9, 'inside the gap');
  for (const c of [-5, 0, 81, 333.3, 798, 805]) near(track.chainageAt(track.distanceAt(c)), c, 1e-9, `round trip ${c}`);
  near(track.distanceAt(-5), -5, 1e-12, 'before the start');
  near(track.distanceAt(808) - track.length, 10, 1e-9, 'past the end');
  assert.ok(track.length > 798 + 4 * 0.85, 'the gaps make the curve longer than its chainage');
});

test('structures are looked up by distance from their chainage, and cover fades in and out over its metres', () => {
  const track = surveyed(),
    tunnel = track.structureAt(track.distanceAt(450));
  assert.deepEqual([tunnel.type, tunnel.from, tunnel.to], ['tunnel', 400, 500]);
  near(tunnel.start, track.distanceAt(400), 1e-12, 'start');
  assert.deepEqual(
    track.structures.map((s) => s.type),
    ['viaduct', 'tunnel', 'station'],
  );
  assert.equal(track.structureAt(track.distanceAt(730)).type, 'station');
  assert.equal(track.structureAt(track.distanceAt(300)), null);
  assert.equal(track.structureAt(track.distanceAt(450), 'viaduct'), null);
  const at = (c, fade) => track.cover(track.distanceAt(c), 'tunnel', fade);
  near(at(400 - 10.01), 0, 0, 'before');
  near(at(400), 0.5, 1e-9, 'at the portal');
  near(at(450), 1, 0, 'inside');
  near(at(500 + 10.01), 0, 0, 'after');
  near(at(400, 0), 1, 0, 'no fade: in at the portal');
  near(at(399.99, 0), 0, 0, 'no fade: out before it');
  near(track.cover(track.distanceAt(450), 'viaduct'), 0, 0, 'another type');
  assert.throws(() => new RailTrack({ points, structures: [{ type: 'tunnel', from: 5, to: 1 }] }), RangeError);
  assert.throws(() => new RailTrack({ points, chainage: chainage.map((c, i) => (i === 9 ? 0 : c)) }), RangeError);
});

test('nearest finds the track under a point in plan, and curvature reads the curve with its sign', () => {
  const track = surveyed();
  for (const s of [12.3, 333.33, 470.5, 640]) {
    const f = track.at(s),
      off = [f.position[0] + 3 * f.right[0], f.position[1] + 5, f.position[2] + 3 * f.right[2]];
    near(track.nearest(off), s, 1e-4, `nearest ${s}`);
  }
  // Points 150 to 260 turn right at 150 m radius; before and after, straight.
  near(track.curvature(track.distances[200]), -1 / 150, 1 / 150 / 100, 'right-hand curve');
  near(track.curvature(track.distances[100]), 0, 1e-9, 'straight');
  near(track.curvature(track.distances[330]), 0, 1e-9, 'straight after');
  assert.throws(() => track.nearest([NaN, 0, 0]), RangeError);
  assert.throws(() => track.curvature(10, 0), RangeError);
});

test('a run brakes with no step in acceleration and its distance is the integral of its speed', () => {
  const run = new RailRun({ start: 100, from: 3378, speed: 12, changes: [{ at: 102, over: 10, by: -12 }] });
  near(run.distance(100), 3378, 0, 'from');
  near(run.speed(101), 12, 1e-12, 'before');
  near(run.speed(112), 0, 1e-12, 'stopped');
  // Stopping distance: 12 m/s for 2 s, then the brake's mean speed (6 m/s) for its 10 s.
  near(run.distance(130), 3378 + 24 + 60, 1e-9, 'stands');
  const h = 1e-4,
    accel = (t) => (run.speed(t + 1e-6) - run.speed(t - 1e-6)) / 2e-6;
  for (const t of [100.5, 102, 107, 112, 115])
    near((run.distance(t + h) - run.distance(t - h)) / (2 * h), run.speed(t), 1e-6, `v at ${t}`);
  near(accel(102), 0, 1e-6, 'eases in');
  near(accel(112), 0, 1e-6, 'eases out');
  near(accel(107), (-1.5 * 12) / 10, 1e-6, 'peak deceleration 1.5 by / over');
  assert.throws(() => new RailRun({ start: 0, from: 0, speed: 1, changes: [{ at: 0, over: 0, by: 1 }] }), RangeError);
  assert.throws(() => new RailRun({ start: 0, from: NaN, speed: 1 }), RangeError);
});

test('a timetable is on the last run started, the first before any', () => {
  const late = new RailRun({ start: 50, from: 900, speed: 6 }),
    early = new RailRun({ start: 0, from: 830, speed: 12 }),
    table = new RailTimetable([late, early]);
  assert.deepEqual(table.runs, [early, late]);
  assert.equal(table.run(-3), early);
  assert.equal(table.run(49.9), early);
  assert.equal(table.run(50), late);
  near(table.distance(10), 950, 1e-12, 'early run');
  near(table.distance(60), 960, 1e-12, 'late run');
  near(table.speed(60), 6, 0, 'late speed');
  assert.throws(() => new RailTimetable([]), RangeError);
  assert.throws(() => new RailTimetable([{ start: 0 }]), RangeError);
});

/** A level line: 200 m straight, a 150 m radius right-hand curve of 300 m, then straight; every 2 m. */
function curveLine() {
  const out = [];
  for (let i = 0, x = 0, z = 0, h = 0; i < 500; i++) {
    out.push([x, 400, z]);
    if (i >= 100 && i < 250) h -= 2 / 150;
    x += 2 * Math.sin(h);
    z += 2 * Math.cos(h);
  }
  return out;
}

test('one query by time: the train, every part with its velocity and acceleration, braking and deceleration', () => {
  const track = new RailTrack({ points: curveLine() }),
    run = new RailRun({ start: 5, from: 300, speed: 12, changes: [{ at: 20, over: 8, by: -12 }] }),
    consist = new RailConsist({ track, vehicles, run, ride: { rider: 'seated', comfort: 0 } });
  assert.throws(() => consist.at(4), RangeError);
  for (let t = 5; t < 32; t += 0.25) {
    consist.at(t);
    near(consist.distance, run.distance(t), 0, 'distance');
    near(consist.speed, run.speed(t), 0, 'speed');
    near(consist.acceleration, run.acceleration(t), 0, 'acceleration');
    assert.equal(consist.braking, run.speed(t) * run.acceleration(t) < 0);
    near(consist.deceleration, consist.braking ? -run.acceleration(t) : 0, 0, 'deceleration');
    for (const [k, vehicle] of consist.vehicles.entries())
      vehicle.wheelsets.forEach((set, i) =>
        set.forEach((w, j) => {
          const f = track.at(consist.distance + vehicles[k].bogies[i] + vehicles[k].axles[j]).forward;
          for (let n = 0; n < 3; n++) near(w.velocity[n], consist.speed * f[n], 1e-9, 'wheelset velocity');
          near(w.spinRate, consist.speed / vehicles[k].wheelRadius, 1e-12, 'spin rate');
        }),
      );
  }
  // Mid-curve at a steady 12 m/s: the centripetal acceleration v^2 / R = 0.96 m/s^2, square to the track.
  consist.at(10);
  const body = consist.vehicles[1].body,
    centripetal = Math.hypot(...body.acceleration);
  near(centripetal, 144 / 150, 0.02, 'v^2 / R');
  near(Math.hypot(...body.velocity), 12, 1e-9, 'speed');
});

test("the ride reads the run: a braking body feels the run's deceleration, and a coasting one none", () => {
  const straight = [];
  for (let i = 0; i < 400; i++) straight.push([0, 500, 2 * i]);
  const run = new RailRun({ start: 0, from: 100, speed: 15, changes: [{ at: 10, over: 10, by: -15 }] }),
    consist = new RailConsist({
      track: new RailTrack({ points: straight }),
      vehicles,
      run,
      ride: { rider: 'seated', comfort: 0 },
    });
  consist.at(5);
  near(consist.vehicles[1].felt[2], 0, 1e-9, 'coasting: nothing slides');
  consist.at(15);
  // A cup or a curtain is pushed forward by the deceleration (1.5 * 15 / 10 at mid-brake), less the body's small pitch.
  near(consist.vehicles[1].felt[2], consist.deceleration, 0.03, 'felt forward');
  near(consist.deceleration, 2.25, 1e-9, 'mid-brake');
});

test('designed cant balances a curve at its speed: no lateral push and a plumb curtain, roll is cant plus ride', () => {
  const points = curveLine(),
    v = 11,
    canted = new RailTrack({ points, designCant: { speed: v } }),
    flat = new RailTrack({ points }),
    run = new RailRun({ start: 0, from: 260, speed: v }),
    sample = (track) =>
      new RailConsist({ track, vehicles, run, ride: { rider: 'seated', comfort: 0 } }).at(14).vehicles[1];
  const balanced = sample(canted),
    unbalanced = sample(flat),
    // Equilibrium cant: atan(v^2 / (g R)) = 0.0822 rad, under EN 13803's 0.107 limit.
    design = Math.atan((v * v) / (9.80665 * 150));
  near(balanced.cant, design, 0.002, 'cant');
  near(balanced.lateral, 0, 0.03, 'no uncompensated lateral acceleration');
  // A curtain hangs along the felt gravity: plumb to the floor within 0.2 degrees.
  assert.ok(Math.abs(Math.atan2(balanced.felt[0], -balanced.felt[1])) < 0.0035, 'curtain plumb');
  // The body sits on its bogies' chord, so its cant is the track's averaged over the bogie spacing (within 1e-4).
  near(balanced.roll, balanced.cant + balanced.ride.roll, 2e-4, 'roll = cant + ride');
  // Without cant the same curve pushes 0.81 m/s^2 outwards in the track plane, 22.5 % more in the body rolled out on
  // its springs (Persson 2008), and the curtain swings out 5.8 degrees.
  near(unbalanced.lateral, ((v * v) / 150) * 1.225, 0.03, 'flat curve');
  assert.ok(Math.abs(Math.atan2(unbalanced.felt[0], -unbalanced.felt[1])) > 0.07);
  // A limit caps it: at 20 m/s the curve wants 0.265 rad.
  near(
    new RailTrack({ points, designCant: { speed: 20, max: 0.095 } }).at(500).right[1],
    -Math.sin(0.095),
    1e-6,
    'capped',
  );
  assert.throws(() => new RailTrack({ points, designCant: { speed: -1 } }), RangeError);
});

test('stands lists where a run and a timetable stand still', () => {
  const arrive = new RailRun({
    start: 100,
    from: 0,
    speed: 12,
    changes: [
      { at: 102, over: 10, by: -12 },
      { at: 158, over: 22, by: 11 },
    ],
  });
  assert.deepEqual(arrive.stands(), [{ from: 112, to: 158 }]);
  const parked = new RailRun({ start: 1000, from: 0, speed: 0 });
  assert.deepEqual(parked.stands(), [{ from: 1000, to: Infinity }]);
  assert.deepEqual(new RailTimetable([arrive, parked]).stands(), [
    { from: 112, to: 158 },
    { from: 1000, to: Infinity },
  ]);
  near(arrive.acceleration(107), -1.8, 1e-12, 'mid-brake');
  assert.equal(new RailTimetable([arrive]).start, 100);
});

test('grade reads the climb per metre of plan distance, positive uphill, and rejects a bad window', () => {
  // The test line climbs 2 % to 150 samples (300 m), then curves up at 3 %, then runs level.
  const track = new RailTrack({ points });
  near(track.grade(track.distances[60]), 0.02, 2e-4, 'first grade');
  near(track.grade(track.distances[200]), 0.03, 1e-3, 'curve at 3 %');
  near(track.grade(track.distances[360]), 0, 1e-4, 'level');
  // Going the other way along a line is downhill: the same points reversed.
  const back = new RailTrack({ points: points.toReversed() });
  near(back.grade(back.length - track.distances[60]), -0.02, 2e-4, 'reversed');
  assert.throws(() => track.grade(10, 0), RangeError);
  assert.throws(() => track.grade(Number.NaN), RangeError);
});

test('R-c: a consist posed from the rail solver bake: bodies carry the solved roll and pitch, wheels the solved spin', async () => {
  const { loadRailBake, RAIL_EXAMPLE_CAR, railTrack } = await import('@margoengine/physics/rail');
  // A 120 m radius curve, entered at 10 m/s and braked to 6 m/s.
  const track = railTrack(
    Array.from({ length: 151 }, (_, i) => {
      const a = (2 * i) / 120;
      return { centre: [120 * (1 - Math.cos(a)), 0, 120 * Math.sin(a)] };
    }),
  );
  const run = new RailRun({ start: 0, from: 60, speed: 10, changes: [{ at: 0.5, over: 3, by: -4 }] });
  // The example car with 8 kN m of brake on each axle, enough for the stop on dry rail.
  const bogies = RAIL_EXAMPLE_CAR.bogies.map((b) => ({
    ...b,
    axles: b.axles.map((a) => ({ ...a, brakeTorque: 8000 })),
  }));
  const cars = [60, 45].map((distance) => ({ ...RAIL_EXAMPLE_CAR, bogies, track, distance }));
  const bake = await loadRailBake({
    cars,
    couplers: [{ front: 0, rear: 1, restDistance: 15 }],
    timetable: run,
    end: 4,
  });
  const consist = new RailConsist({ bake });
  assert.throws(() => new RailConsist({ bake, run }), /pass no vehicles, run or ride/);
  for (const t of [0.5, 2, 3.7]) {
    consist.at(t);
    for (let k = 0; k < 2; k++) {
      const state = bake.read(k, t),
        pose = consist.vehicles[k];
      // The body's centre is the solver's, its up the solver's (roll and pitch on its springs).
      const centre = [0, 1, 2].map((n) => pose.body.position[n] + 1.05 * state.up[n]);
      for (let n = 0; n < 3; n++) near(centre[n], state.position[n], 1e-9, 'body centre');
      const up = rotate([0, 1, 0], pose.body.quaternion);
      for (let n = 0; n < 3; n++) near(up[n], state.up[n], 1e-9, 'body up');
      assert.equal(pose.bogies.length, 2);
      assert.equal(pose.wheelsets.flat().length, 4);
      pose.wheelsets.flat().forEach((w, j) => assert.equal(w.spin, state.wheelsets[j].angle));
      assert.equal(pose.distance, state.distance);
    }
    assert.equal(consist.distance, run.distance(t));
  }
  // The solver leans the body out of the curve: a roll the track's cant (0 here) does not give.
  consist.at(0.5);
  assert.ok(Math.abs(consist.vehicles[0].roll) > 1e-4);
  assert.equal(consist.vehicles[0].ride, null);
});

test('TrackCamera stands beside the line in its level frame, paces a train by time and aims at what the state gives', async () => {
  const { TrackCamera } = await import('../dist/rail.js');
  const track = new RailTrack({ points, cant });
  // Beside the line on the 150 m curve (canted 0.05 rad): 4 m to its right and 1.7 m up, square to the flattened
  // forward direction, never tipped by the cant.
  const d = 400,
    f = track.at(d),
    flat = Math.hypot(f.forward[0], f.forward[2]);
  const right = [-f.forward[2] / flat, 0, f.forward[0] / flat];
  const aim = (t) => track.at(100 + 5 * t).position;
  const side = new TrackCamera({ track, at: d, offset: [4, 1.7, 0], aim });
  side.at(3);
  [0, 1, 2].forEach((i) =>
    near(side.position[i], f.position[i] + 4 * right[i] + (i === 1 ? 1.7 : 0), 1e-9, `position ${i}`),
  );
  assert.deepEqual(Array.from(side.target), Array.from(aim(3)));
  // Right of travel: the cross product of forward and up (+x is the left of a vehicle facing +z).
  near(right[0] * f.forward[2] - right[2] * f.forward[0], -flat, 1e-9, 'right of forward');
  // Pacing: a function of time only, so a seek back and forth gives the same pose (no keyframes, no carried state).
  const pace = new TrackCamera({ track, at: (t) => 100 + 5 * t + 20, offset: [-6, 2, 0], aim });
  const first = Array.from(pace.at(7).position);
  pace.at(1);
  assert.deepEqual(Array.from(pace.at(7).position), first);
  const pose = { position: new Float64Array(3), target: new Float64Array(3) };
  assert.equal(pace.apply(pose, 7), pose);
  assert.deepEqual(Array.from(pose.position), first);
  // The ground keeps it at least its clearance up; off the track, a bad offset or aim fails.
  const low = new TrackCamera({
    track,
    at: d,
    offset: [4, 0, 0],
    aim,
    ground: () => f.position[1] + 10,
    clearance: 2,
  }).at(0);
  near(low.position[1], f.position[1] + 12, 1e-9, 'clearance');
  assert.throws(
    () => new TrackCamera({ track, at: track.length + 1, offset: [0, 1, 0], aim }).at(0),
    /keep it on the track/,
  );
  assert.throws(() => new TrackCamera({ track, at: 0, offset: [0, 1], aim }), /Invalid track camera/);
  assert.throws(
    () => new TrackCamera({ track, at: 0, offset: [0, 1, 0], aim: () => [NaN, 0, 0] }).at(0),
    /finite world point/,
  );
});
