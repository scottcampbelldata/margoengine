import assert from 'node:assert/strict';
import test from 'node:test';
import { RAIL_EXAMPLE_CAR, RAIL_GAUGES, RailRun, RailSolver, railTrack, RailTrack } from '@margoengine/physics/rail';
import { PhysicsWorld } from '@margoengine/physics/world';

const RATE = { num: 60, den: 1 };
const G = 9.80665;
const GRAVITY = [0, -G, 0];
const straight = (length = 400, slope = 0) =>
  railTrack(Array.from({ length: length / 2 + 1 }, (_, i) => ({ centre: [0, slope * 2 * i, 2 * i] })));
const curve = (radius, length = 300) =>
  railTrack(
    Array.from({ length: length / 2 + 1 }, (_, i) => {
      const a = (2 * i) / radius;
      return { centre: [radius * (1 - Math.cos(a)), 0, radius * Math.sin(a)] };
    }),
  );
const axle = (at, wheelRadius, mass, driveTorque = 0, brakeTorque = 0) => ({
  at,
  wheelRadius,
  mass,
  driveTorque,
  brakeTorque,
});
const suspension = {
  conicity: 0.045,
  primaryStiffness: 2.5e6,
  primaryDamping: 25000,
  secondaryStiffness: 1.2e6,
  secondaryDamping: 60000,
};
// A 2-8-0 Consolidation's engine: a one-axle pony truck ahead of four coupled 1.42 m drivers.
const consolidation = (coupled = true) => ({
  ...suspension,
  mass: 60000,
  gauge: 'standard',
  centreHeight: 1.9,
  bogies: [
    { at: 4.6, mass: 1500, axles: [axle(0, 0.42, 1200)] },
    { at: -0.6, mass: 9000, coupled, axles: [-2.3, -0.77, 0.77, 2.3].map((at) => axle(at, 0.71, 2600, 60000, 20000)) },
  ],
});
// A Mallet (2-6-6-2): a pony truck, two swivelling engine units of three coupled drivers each, a trailing truck.
const mallet = {
  ...suspension,
  mass: 110000,
  gauge: 'standard',
  centreHeight: 2,
  bogies: [
    { at: 9, mass: 1500, axles: [axle(0, 0.42, 1200)] },
    { at: 4, mass: 8000, coupled: true, axles: [-1.6, 0, 1.6].map((at) => axle(at, 0.71, 2600, 40000, 15000)) },
    { at: -3.5, mass: 8000, coupled: true, axles: [-1.6, 0, 1.6].map((at) => axle(at, 0.71, 2600, 40000, 15000)) },
    { at: -8.5, mass: 1500, axles: [axle(0, 0.42, 1200)] },
  ],
};

function world(params) {
  const w = new PhysicsWorld({ rate: RATE, gravity: GRAVITY });
  const rail = new RailSolver();
  w.add(rail, params);
  return { w, rail };
}

test('R-b2: side rods turn coupled drivers as one while they slip, and the static loads carry the whole engine', () => {
  const track = straight();
  const { w, rail } = world({ cars: [{ ...consolidation(), track, distance: 100, wetness: 1 }] });
  rail.setControls(0, { drive: 1 });
  let slipping = false;
  for (let frame = 1; frame <= 90; frame++) {
    w.advance(frame);
    const s = rail.read(0);
    const drivers = s.wheelsets.slice(1);
    for (const d of drivers)
      assert.equal(d.angularVelocity, drivers[0].angularVelocity, 'coupled drivers share one spin');
    slipping ||= drivers[0].angularVelocity * 0.71 - s.speed > 0.5;
  }
  assert.ok(slipping, '240 kN of torque on wet rail slips the drivers');
  assert.deepEqual(rail.record(0), { offset: 0, words: 20 + 2 * 6 + 5 * 6, bogies: 2, axles: 5 });
  // At rest: the wheel reactions carry every kilogram of the engine.
  const rest = world({ cars: [{ ...consolidation(false), track, distance: 100 }] });
  rest.w.advance(240);
  const s = rest.rail.read(0);
  const load = s.wheelsets.reduce((sum, wheel) => sum + wheel.leftLoad + wheel.rightLoad, 0);
  const mass = 60000 + 1500 + 1200 + 9000 + 4 * 2600;
  assert.ok(Math.abs(load - mass * G) < 0.002 * mass * G, `${load} N carries ${mass * G} N`);
  assert.ok(s.wheelsets[1].leftLoad > s.wheelsets[0].leftLoad, 'the drivers carry more than the pony truck');
});

test('R-b2: an articulated engine swivels each engine unit through a curve; cars lay out one after another', () => {
  const track = curve(150);
  const { w, rail } = world({
    cars: [
      { ...mallet, track, distance: 120, speed: 8 },
      { ...RAIL_EXAMPLE_CAR, track, distance: 100, speed: 8 },
    ],
    couplers: [{ front: 0, rear: 1, restDistance: 20, type: 'knuckle' }],
  });
  w.advance(300);
  const s = rail.read(0);
  assert.equal(s.derailment, false);
  assert.equal(s.bogieYaw.length, 4);
  assert.equal(s.wheelsets.length, 8);
  // Each engine unit swivels against the track tangent under it and the flanges guide it round.
  assert.ok(Math.abs(s.bogieYaw[1]) > 1e-4 && Math.abs(s.bogieYaw[2]) > 1e-4);
  assert.ok(s.lateralForce > 0);
  assert.deepEqual(rail.record(1), { offset: 20 + 4 * 6 + 8 * 6, words: 56, bogies: 2, axles: 4 });
  assert.equal(rail.read(1).derailment, false);
});

test('R-b2: a named gauge sets the wheel contact base, standard 1435 mm on a 1500 mm base', () => {
  assert.equal(RAIL_GAUGES.standard, 1.435);
  assert.equal(RAIL_GAUGES['three-foot'], 0.914);
  const track = curve(100);
  const roll = (gauge) => {
    const { w, rail } = world({ cars: [{ ...RAIL_EXAMPLE_CAR, gauge, track, distance: 42, speed: 10 }] });
    w.advance(120);
    return rail.read(0).roll;
  };
  // The sprung roll goes as 1 / (contact base)^2 (EN 13803's 1500 mm cant base for standard gauge).
  const ratio = roll(1.435) / roll('standard');
  assert.ok(Math.abs(ratio - (1.5 / 1.435) ** 2) < 0.03, `${ratio}`);
  assert.throws(() => roll('bogus'), /rail gauge of standard/);
});

test('R-b2: a library spec fails closed on any missing vehicle value, by name', () => {
  const track = straight();
  const fails = (car, pattern) => assert.throws(() => world({ cars: [{ ...car, track, distance: 100 }] }), pattern);
  const { mass, ...noMass } = RAIL_EXAMPLE_CAR;
  assert.equal(mass, 24000);
  fails(noMass, /carbody mass; a vehicle spec has no default/);
  const { conicity, ...noConicity } = RAIL_EXAMPLE_CAR;
  assert.equal(conicity, 0.045);
  fails(noConicity, /its conicity/);
  const wheel = { ...RAIL_EXAMPLE_CAR.bogies[0].axles[0], wheelRadius: undefined };
  fails(
    { ...RAIL_EXAMPLE_CAR, bogies: [{ ...RAIL_EXAMPLE_CAR.bogies[0], axles: [wheel] }, RAIL_EXAMPLE_CAR.bogies[1]] },
    /bogie 0 axle 0 wheel radius/,
  );
  const engine = consolidation();
  engine.bogies[1].axles[2] = { ...engine.bogies[1].axles[2], wheelRadius: 0.7 };
  fails(engine, /coupled axles one wheel radius/);
  fails({ ...RAIL_EXAMPLE_CAR, bogies: [RAIL_EXAMPLE_CAR.bogies[0]] }, /two or more bogies/);
  const many = { ...RAIL_EXAMPLE_CAR.bogies[0], axles: Array.from({ length: 16 }, (_, i) => axle(i * 0.1, 0.35, 650)) };
  fails({ ...RAIL_EXAMPLE_CAR, bogies: [many, { ...many, at: 3.3 }] }, /at most 31 axles/);
});

test('R-b2: a rack pinion climbs a 20% grade on the rack with no adhesion limit, and gives nothing off it', () => {
  const track = new RailTrack({
    points: Array.from({ length: 201 }, (_, i) => [0, 0.2 * 2 * i, 2 * i]),
    structures: [{ type: 'rack', from: 100, to: 300 }],
  });
  const pinion = { ...axle(0, 0.35, 650, 30000, 30000), rack: { pinionRadius: 0.35 } };
  const rackCar = {
    ...RAIL_EXAMPLE_CAR,
    bogies: RAIL_EXAMPLE_CAR.bogies.map((b) => ({
      ...b,
      axles: [...b.axles.map((a) => ({ ...a, driveTorque: 0, brakeTorque: 0 })), pinion],
    })),
    wetness: 1,
  };
  const climb = (from) => new RailRun({ start: 0, from, speed: 3, changes: [] });
  const on = world({ cars: [{ ...rackCar, track, distance: 120 }], schedule: { timetable: climb(120) } });
  on.w.advance(20 * 60);
  assert.deepEqual(on.rail.findings(), [], 'on the rack the pinions lift the train up a grade adhesion cannot');
  assert.ok(on.rail.read(0).rackForce > 0.15 * 31900 * G);
  const off = world({ cars: [{ ...rackCar, track, distance: 20 }], schedule: { timetable: climb(20) } });
  off.w.advance(10 * 60);
  assert.ok(off.rail.findings().some((f) => f.code === 'rail-traction' && f.available === 0));
  // The same climb on wet rail by adhesion alone (every axle driven) is an adhesion finding.
  const adhesionCar = {
    ...RAIL_EXAMPLE_CAR,
    bogies: RAIL_EXAMPLE_CAR.bogies.map((b) => ({ ...b, axles: b.axles.map((a) => ({ ...a, driveTorque: 30000 })) })),
    wetness: 1,
  };
  const slip = world({ cars: [{ ...adhesionCar, track, distance: 120 }], schedule: { timetable: climb(120) } });
  slip.w.advance(5 * 60);
  assert.ok(slip.rail.findings().some((f) => f.code === 'rail-adhesion'));
  // Free running: the rack brake holds the train on the grade; off the rack it runs back.
  const hold = (distance) => {
    const { w, rail } = world({ cars: [{ ...rackCar, track, distance }] });
    rail.setControls(0, { brake: 1 });
    w.advance(120);
    return rail.read(0).distance - distance;
  };
  assert.ok(Math.abs(hold(150)) < 0.01);
  assert.ok(hold(30) < -1);
});
