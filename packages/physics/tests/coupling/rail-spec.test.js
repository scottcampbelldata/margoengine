import assert from 'node:assert/strict';
import test from 'node:test';
import { RailRun, RailSolver, railTrack, readRailSpec } from '@margoengine/physics/rail';
import { PhysicsWorld } from '@margoengine/physics/world';

const v = (value, unit, kind = 'typical', source = 'handbook') => ({ value, unit, kind, source });
// A made-up metre-gauge coach, every value sourced: what readRailSpec needs from any library vehicle.
const coach = () => ({
  modelledOn: 'a test coach',
  values: {
    tareMass: v(24600, 'kg', 'measured', 'class'),
    sprungMass: v(17000, 'kg'),
    bogieMass: v(1600, 'kg'),
    axleMass: v(1100, 'kg'),
    centreHeight: v(1.5, 'm'),
    bogiePivots: v([6, -6], 'm', 'geometry', 'asset'),
    bogieWheelbase: v(1.8, 'm', 'geometry', 'asset'),
    wheelRadius: v(0.35, 'm', 'geometry', 'asset'),
    driveTorque: v(0, 'N m', 'geometry', 'asset'),
    brakeTorque: { value: 2000, unit: 'N m', kind: 'typical', from: ['handbook', 'asset'], derived: 'test working' },
    conicity: v(0.05, ''),
    primaryStiffness: v(1.8e6, 'N/m'),
    primaryDamping: v(6000, 'N s/m'),
    secondaryStiffness: v(6.3e5, 'N/m'),
    secondaryDamping: v(29000, 'N s/m'),
  },
});
const file = (vehicles = { Coach: coach() }) => ({
  format: 'margo-rail-spec',
  version: 2,
  gauge: v('metre', '', 'measured', 'class'),
  sources: { handbook: { title: 'A handbook' }, asset: { title: 'the asset' }, class: { title: 'the class' } },
  vehicles,
});
const refused = (fn, vehicle, field, text) =>
  assert.throws(
    fn,
    (e) =>
      e.name === 'MargoError' &&
      e.code === 'state' &&
      e.vehicle === vehicle &&
      e.field === field &&
      text.test(e.message),
  );

test('readRailSpec builds a RailCarSpec from sourced values and counts the typical ones', () => {
  const spec = readRailSpec(file());
  assert.deepEqual(spec.vehicles, ['Coach']);
  assert.equal(spec.typical, 10);
  const car = spec.car('Coach');
  assert.equal(car.mass, 17000);
  assert.equal(car.gauge, 'metre');
  assert.deepEqual(
    car.bogies.map((b) => [b.at, b.mass, b.axles.map((a) => a.at)]),
    [
      [6, 1600, [0.9, -0.9]],
      [-6, 1600, [0.9, -0.9]],
    ],
  );
  assert.deepEqual(car.bogies[0].axles[0], {
    at: 0.9,
    wheelRadius: 0.35,
    mass: 1100,
    driveTorque: 0,
    brakeTorque: 2000,
  });
  // The spec runs on the solver as given.
  const track = railTrack(Array.from({ length: 101 }, (_, i) => ({ centre: [0, 0, 2 * i] })));
  const stand = new RailRun({ start: 0, from: 100, speed: 0 });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.80665, 0] });
  const rail = new RailSolver();
  world.add(rail, { cars: [{ ...car, track, distance: 100 }], schedule: { timetable: stand } });
  world.advance(30);
  assert.equal(rail.read(0).distance, 100);
  assert.deepEqual(rail.findings(), []);
});

test('a value with no source kind or no source is refused by vehicle and field', () => {
  const noKind = coach();
  delete noKind.values.conicity.kind;
  refused(() => readRailSpec(file({ Coach: noKind })), 'Coach', 'conicity', /no source kind/);
  const badKind = coach();
  badKind.values.conicity.kind = 'guessed';
  refused(() => readRailSpec(file({ Coach: badKind })), 'Coach', 'conicity', /no source kind/);
  const noSource = coach();
  delete noSource.values.primaryStiffness.source;
  refused(() => readRailSpec(file({ Coach: noSource })), 'Coach', 'primaryStiffness', /no source/);
  const unknown = coach();
  unknown.values.axleMass.source = 'nowhere';
  refused(() => readRailSpec(file({ Coach: unknown })), 'Coach', 'axleMass', /"nowhere" is not in the file's sources/);
  const noWorking = coach();
  delete noWorking.values.brakeTorque.derived;
  refused(() => readRailSpec(file({ Coach: noWorking })), 'Coach', 'brakeTorque', /derived/);
  const gauge = file();
  delete gauge.gauge.kind;
  refused(() => readRailSpec(gauge), '', 'gauge', /no source kind/);
});

test('a needed value that is absent, listed as missing or in the wrong unit refuses the vehicle, not the file', () => {
  const absent = coach();
  delete absent.values.centreHeight;
  const listed = coach();
  delete listed.values.secondaryDamping;
  listed.missing = ['secondaryDamping (no source found)'];
  const unit = coach();
  unit.values.primaryStiffness.unit = 'kN/m';
  const spec = readRailSpec(file({ Coach: coach(), Absent: absent, Listed: listed, Unit: unit }));
  assert.equal(spec.car('Coach').mass, 17000);
  refused(() => spec.car('Absent'), 'Absent', 'centreHeight', /absent/);
  refused(() => spec.car('Listed'), 'Listed', 'secondaryDamping', /listed as missing/);
  refused(() => spec.car('Unit'), 'Unit', 'primaryStiffness', /unit "kN\/m", expected "N\/m"/);
  refused(() => spec.car('Nope'), 'Nope', '', /no such vehicle/);
});

test('readRailSpec refuses a file of another format or version', () => {
  assert.throws(() => readRailSpec({ ...file(), format: 'other' }), /margo-rail-spec/);
  assert.throws(() => readRailSpec({ ...file(), version: 1 }), /version 1 is not read/);
});

test('an assumed value runs when it carries its reasoning, and is counted for upgrading', () => {
  const c = coach();
  c.values.centreHeight = {
    value: 1.45,
    unit: 'm',
    kind: 'assumed',
    assumed: 'body 3.6 m tall, heavy floor equipment: 40 % of height',
  };
  const spec = readRailSpec(file({ Coach: c }));
  assert.equal(spec.assumed, 1);
  assert.equal(spec.typical, 9);
  assert.equal(spec.car('Coach').centreHeight, 1.45);
  const bare = coach();
  bare.values.centreHeight = { value: 1.45, unit: 'm', kind: 'assumed' };
  refused(() => readRailSpec(file({ Coach: bare })), 'Coach', 'centreHeight', /reasoning/);
});

test('values that break a consistency check refuse the vehicle: mass sum, axle load, bounce frequency', () => {
  const sum = coach();
  sum.values.sprungMass = { value: 15000, unit: 'kg', kind: 'assumed', assumed: 'a wrong split' };
  const load = coach();
  load.values.axleLoad = v(6000, 'kg', 'measured', 'class');
  const soft = coach();
  soft.values.secondaryStiffness = { value: 2e4, unit: 'N/m', kind: 'assumed', assumed: 'far too soft' };
  const stiff = coach();
  stiff.values.secondaryStiffness = { value: 5e8, unit: 'N/m', kind: 'assumed', assumed: 'far too stiff' };
  stiff.values.primaryStiffness = { value: 5e8, unit: 'N/m', kind: 'assumed', assumed: 'far too stiff' };
  const spec = readRailSpec(file({ Sum: sum, Load: load, Soft: soft, Stiff: stiff }));
  refused(() => spec.car('Sum'), 'Sum', 'sprungMass', /sum to 22600 kg, not the tareMass of 24600 kg/);
  refused(() => spec.car('Load'), 'Load', 'axleLoad', /6150 kg on each axle is over the stated 6000 kg/);
  refused(() => spec.car('Soft'), 'Soft', 'secondaryStiffness', /outside 0.5 to 4 Hz/);
  refused(() => spec.car('Stiff'), 'Stiff', 'secondaryStiffness', /outside 0.5 to 4 Hz/);
});
