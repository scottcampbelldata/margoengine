import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TurbomachinerySolver,
  turbomachineryInletField,
  turbomachineryShaftSpeedField,
} from '../../dist/turbomachinery.js';
import { PhysicsWorld, regionWords } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const gamma = 1.4;
const gasConstant = 287.05;
const cp = (gamma * gasConstant) / (gamma - 1);
const exponent = gamma / (gamma - 1);
const cell = [-1_120_123_455, 290_456_002, -870_021_345];
const shift = [67_113, -80_105, 11_281];
const shifted = cell.map((value, axis) => value - shift[axis]);
const inletField = turbomachineryInletField('plant.inlet');
const shaftField = turbomachineryShaftSpeedField('plant.drive');

const inlet = { pressure: 109_200, temperature: 305, axialVelocity: 93, swirlVelocity: -12 };
const inletArea = 0.037;
const radius = 0.45;
const shaftSpeed = 210;

const stationBounds = {
  pressure: 2e-7,
  temperature: 1e-9,
  axialVelocity: 5e-8,
  swirlVelocity: 5e-8,
  density: 2e-11,
  totalPressure: 2e-7,
  totalTemperature: 1e-9,
  relativeMach: 2e-10,
};
const stationKeys = Object.keys(stationBounds);
const shaftKeys = ['speed', 'massFlow', 'torque', 'power', 'joules', 'angularImpulse'];

function close(actual, expected, bound, label) {
  assert.ok(Math.abs(actual - expected) <= bound, `${label}: ${actual} vs ${expected}, within ${bound}`);
}

function properties(p, t, vx, vt, bladeSpeed = 0) {
  const totalTemperature = t + (vx ** 2 + vt ** 2) / (2 * cp);
  return {
    pressure: p,
    temperature: t,
    axialVelocity: vx,
    swirlVelocity: vt,
    density: p / (gasConstant * t),
    totalPressure: p * (totalTemperature / t) ** exponent,
    totalTemperature,
    relativeMach: Math.hypot(vx, vt - bladeSpeed) / Math.sqrt(gamma * gasConstant * t),
  };
}

function checkStation(actual, expected, label) {
  for (const key of stationKeys) close(actual[key], expected[key], stationBounds[key], `${label} ${key}`);
}

// NASA SP-290, vol. I, Eq. 2-14. Manufacture the row area from a chosen
// subsonic exit instead of solving the production inverse mass-flow equation.
// In a constant-radius rotor, rothalpy fixes relative stagnation temperature.
function designRow(entry, massFlow, vx, vt, shaftRatio, retention) {
  const u = shaftSpeed * radius * shaftRatio;
  const inletRelativeKinetic = entry.axialVelocity ** 2 + (entry.swirlVelocity - u) ** 2;
  const outletRelativeKinetic = vx ** 2 + (vt - u) ** 2;
  const temperature = entry.temperature + (inletRelativeKinetic - outletRelativeKinetic) / (2 * cp);
  const pressure = retention * entry.pressure * (temperature / entry.temperature) ** exponent;
  const state = properties(pressure, temperature, vx, vt, u);
  const row = {
    area: massFlow / (state.density * vx),
    radius,
    exitAngle: Math.atan2(vt - u, vx),
    speedRatio: shaftRatio,
    relativePressureRetention: retention,
  };
  return { row, state };
}

function machine(swirl, retention = 1) {
  const start = properties(inlet.pressure, inlet.temperature, inlet.axialVelocity, inlet.swirlVelocity);
  const massFlow = start.density * inlet.axialVelocity * inletArea;
  const rotor = designRow(start, massFlow, 118, swirl, 1, retention);
  const stator = designRow(rotor.state, massFlow, 132, -7, 0, 1);
  const torque = -massFlow * radius * (rotor.state.swirlVelocity - start.swirlVelocity);
  return { start, rotor, stator, massFlow, torque, power: -torque * shaftSpeed };
}

for (const [name, swirl, retention, shaftSign] of [
  ['motor-driven rotor and a reversible stator', 73, 1, -1],
  ['work-extracting rotor with relative pressure loss', -63, 0.963, 1],
]) {
  test(`AERO-04 independently manufactured ${name} closes the station and shaft balances`, () => {
    const expected = machine(swirl, retention);
    const solver = new TurbomachinerySolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver, {
      inlet,
      inletArea,
      rows: [expected.rotor.row, expected.stator.row],
      shaftSpeed,
    });
    world.advance(15);
    checkStation(solver.station(0), expected.start, 'inlet');
    checkStation(solver.station(1), expected.rotor.state, 'rotor');
    checkStation(solver.station(2), expected.stator.state, 'stator');
    const shaft = solver.shaft();
    assert.equal(shaft.speed, shaftSpeed);
    assert.equal(Math.sign(shaft.torque), shaftSign);
    close(shaft.massFlow, expected.massFlow, 2e-9, 'mass rate');
    close(shaft.torque, expected.torque, 2e-8, 'torque on shaft');
    close(shaft.power, expected.power, 2e-6, 'power to gas');
    close(shaft.joules, expected.power * 0.25, 2e-6, 'integrated energy to gas');
    close(shaft.angularImpulse, expected.torque * 0.25, 2e-8, 'integrated shaft impulse');
    const experienced = [solver.station(0), solver.station(1), solver.station(2)];
    close(
      shaft.massFlow * cp * (experienced[2].totalTemperature - experienced[0].totalTemperature),
      shaft.power,
      2e-6,
      'Euler shaft work equals the absolute stagnation enthalpy change',
    );
    const rotorEntropy =
      cp * Math.log(experienced[1].temperature / experienced[0].temperature) -
      gasConstant * Math.log(experienced[1].pressure / experienced[0].pressure);
    close(rotorEntropy, -gasConstant * Math.log(retention), 2e-8, 'rotor entropy from relative pressure retention');
    close(experienced[2].totalPressure, experienced[1].totalPressure, 2e-7, 'reversible stator total pressure');
  });
}

// NASA Glenn mass-flow function at fixed stagnation state. Its maximum is M=1.
function fluxAt(mach, pressure0, temperature0) {
  const thermal = 1 + ((gamma - 1) * mach ** 2) / 2;
  return (
    (pressure0 / Math.sqrt(temperature0)) *
    Math.sqrt(gamma / gasConstant) *
    mach *
    thermal ** (-(gamma + 1) / (2 * (gamma - 1)))
  );
}

function codedChoke(error) {
  return error?.name === 'MargoError' && typeof error.code === 'string' && /chok|throat|sonic/i.test(error.message);
}

test('AERO-04 converges to the independent subsonic nozzle state and rejects a smaller-than-sonic throat', () => {
  const still = { ...inlet, swirlVelocity: 0 };
  const initial = properties(still.pressure, still.temperature, still.axialVelocity, 0);
  const massFlow = initial.density * inletArea * still.axialVelocity;
  const target = 0.97;
  const thermal = 1 + ((gamma - 1) * target ** 2) / 2;
  const outletTemperature = initial.totalTemperature / thermal;
  const outletPressure = initial.totalPressure / thermal ** exponent;
  const velocity = target * Math.sqrt(gamma * gasConstant * outletTemperature);
  const throat = massFlow / fluxAt(1, initial.totalPressure, initial.totalTemperature);
  const nozzle = new TurbomachinerySolver();
  const params = {
    inlet: still,
    inletArea,
    rows: [{ area: massFlow / fluxAt(target, initial.totalPressure, initial.totalTemperature), radius, exitAngle: 0 }],
  };
  const world = new PhysicsWorld().add(nozzle, params);
  world.advance(1);
  checkStation(nozzle.station(1), properties(outletPressure, outletTemperature, velocity, 0), 'contracting nozzle');
  assert.equal(nozzle.shaft().power, 0);
  assert.throws(
    () =>
      new PhysicsWorld().add(new TurbomachinerySolver(), {
        ...params,
        rows: [{ ...params.rows[0], area: 0.99 * throat }],
      }),
    codedChoke,
  );
});

class PlantSupply {
  constructor(sample) {
    this.sample = sample;
  }

  describe() {
    return {
      id: 'plant-supply',
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: inletField, access: 'write' },
        { field: shaftField, access: 'write' },
      ],
    };
  }

  init(host) {
    this.host = host;
    this.pressure = host.allocate(inletField.name, 32, 'f64', 1);
    this.speed = host.allocate(shaftField.name, 8, 'f64', 1);
    this.step({ tick: 0 });
  }

  step({ tick }) {
    const { state, speed } = this.sample(tick);
    regionWords(this.host.memory, this.pressure).set([
      state.pressure,
      state.temperature,
      state.axialVelocity,
      state.swirlVelocity,
    ]);
    regionWords(this.host.memory, this.speed)[0] = speed;
  }

  exportPorts(tick) {
    const { cell } = this.host;
    return [
      { field: inletField.name, region: this.pressure, tick, cell },
      { field: shaftField.name, region: this.speed, tick, cell },
    ];
  }

  importPorts() {}
  stateRegions() {
    return [this.pressure, this.speed];
  }
  extraState() {
    return [];
  }
}

const scheduled = (tick) => ({
  state: {
    pressure: inlet.pressure + 35 * tick,
    temperature: inlet.temperature - 0.042 * tick,
    axialVelocity: inlet.axialVelocity + 0.3 * (tick % 9),
    swirlVelocity: inlet.swirlVelocity + 0.2 * (tick % 7),
  },
  speed: shaftSpeed + 0.18 * tick,
});

function coupled(rate, sample = scheduled, params = {}) {
  const design = machine(73);
  const solver = new TurbomachinerySolver('turbomachinery', { inlet: inletField, shaft: shaftField });
  const world = new PhysicsWorld({ rate, cellSize: 1024 });
  world
    .add(new PlantSupply(sample), {}, cell)
    .add(solver, { inlet, inletArea, shaftSpeed, rows: [design.rotor.row, design.stator.row], ...params }, cell)
    .couple(['plant-supply', 'turbomachinery'], 'staggered');
  return { world, solver, rows: params.rows ?? [design.rotor.row, design.stator.row] };
}

function wordsOf(world, field) {
  const port = world.fields.port(field.name);
  assert.ok(port);
  assert.equal(port.region.layout, 1);
  assert.equal(port.region.type, 'f64');
  return regionWords(world.memory, port.region);
}

test('AERO-04 consumes time-varying signed inlet and shaft ports and publishes conservative station and shaft records', () => {
  const { world, solver, rows } = coupled({ num: 60, den: 1 });
  world.shiftOrigin(shift);
  let energy = 0;
  let impulse = 0;
  for (let frame = 1; frame <= 18; frame++) {
    world.advance(frame);
    const forcing = wordsOf(world, inletField);
    const speed = wordsOf(world, shaftField)[0];
    const prescribed = scheduled(frame - 1);
    assert.deepEqual(Array.from(forcing), [
      prescribed.state.pressure,
      prescribed.state.temperature,
      prescribed.state.axialVelocity,
      prescribed.state.swirlVelocity,
    ]);
    assert.equal(speed, prescribed.speed);
    const entering = properties(...forcing);
    const stations = [solver.station(0), solver.station(1), solver.station(2)];
    const shaft = solver.shaft();
    checkStation(stations[0], entering, 'published boundary input');
    assert.equal(shaft.speed, speed);
    const mass = entering.density * entering.axialVelocity * inletArea;
    close(shaft.massFlow, mass, 2e-9, 'inlet mass flow');
    for (let j = 1; j < 3; j++) {
      const station = stations[j];
      close(station.density * station.axialVelocity * rows[j - 1].area, mass, 2e-9, 'row mass flow');
    }
    const torque = -mass * radius * (stations[1].swirlVelocity - entering.swirlVelocity);
    close(shaft.torque, torque, 2e-8, 'rotor angular momentum flux on its shaft');
    close(
      shaft.power,
      mass * cp * (stations[2].totalTemperature - entering.totalTemperature),
      2e-6,
      'total shaft work',
    );
    energy += (-torque * speed) / 60;
    impulse += torque / 60;
    close(shaft.joules, energy, 2e-6, 'accepted work ledger');
    close(shaft.angularImpulse, impulse, 2e-8, 'accepted angular impulse ledger');

    assert.deepEqual(Array.from(world.fields.port(solver.flowField.name).cell), shifted);
    assert.deepEqual(Array.from(world.fields.port(solver.shaftField.name).cell), shifted);
    assert.deepEqual(
      Array.from(wordsOf(world, solver.flowField)),
      stations.flatMap((station) => stationKeys.map((key) => station[key])),
    );
    assert.deepEqual(
      Array.from(wordsOf(world, solver.shaftField)),
      shaftKeys.map((key) => shaft[key]),
    );
  }
  assert.ok(energy > 0 && impulse < 0);
});

test('AERO-04 uses the same shaft and gas history at 24, 30 and 60 fps and after a capped seek', () => {
  const make = (rate = { num: 24, den: 1 }) => coupled(rate).world.shiftOrigin(shift);
  frameRateIndependent(make);
  seekEqualsContinuous(make);
});

test('AERO-04 rejects a choking second row after a valid first row without mutating either published bank', () => {
  const throatInletArea = 0.08;
  const normal = { ...inlet, swirlVelocity: 0, axialVelocity: 95 };
  const bad = { ...normal, axialVelocity: 300 };
  const rows = [
    { area: throatInletArea, radius, exitAngle: 0 },
    { area: 0.06, radius, exitAngle: 0 },
  ];
  const analytic = properties(bad.pressure, bad.temperature, bad.axialVelocity, bad.swirlVelocity);
  const sonic = fluxAt(1, analytic.totalPressure, analytic.totalTemperature);
  const failedMass = analytic.density * bad.axialVelocity * throatInletArea;
  assert.ok(failedMass < rows[0].area * sonic && failedMass > rows[1].area * sonic);
  let fault;
  const faultCode = (error) => error?.name === 'MargoError' && typeof error.code === 'string';
  const { world, solver } = coupled(
    { num: 60, den: 1 },
    () => ({ state: fault === 'choke' ? bad : normal, speed: fault === 'shaft' ? NaN : 0 }),
    {
      inlet: normal,
      inletArea: throatInletArea,
      rows,
      shaftSpeed: 0,
    },
  );
  world.advance(3);
  assert.ok(solver.shaft().massFlow > 0);
  const accepted = () => ({
    flow: wordsOf(world, solver.flowField).slice(),
    shaft: wordsOf(world, solver.shaftField).slice(),
    state: [...solver.stateRegions(), ...solver.extraState()].map((area) => regionWords(world.memory, area).slice()),
  });
  const previous = accepted();
  const start = world.takeSnapshot();
  fault = 'choke';
  assert.throws(() => world.advance(4), codedChoke);
  assert.deepEqual(accepted(), previous);
  world.restoreSnapshot(start.bytes);
  fault = 'shaft';
  assert.throws(
    () => world.advance(4),
    (error) => faultCode(error) && /shaft|rate|speed/i.test(error.message),
  );
  assert.deepEqual(accepted(), previous);
  fault = undefined;
  world.restoreSnapshot(start.bytes).advance(5);
  const repaired = world.takeSnapshot().bytes;
  world.restoreSnapshot(start.bytes).advance(5);
  assert.deepEqual(world.takeSnapshot().bytes, repaired);
});

function similarRotor(scaledRadius) {
  const expected = machine(73);
  const areaFactor = (scaledRadius / radius) ** 2;
  const speed = (shaftSpeed * radius) / scaledRadius;
  const solver = new TurbomachinerySolver();
  const area = expected.rotor.row.area * areaFactor;
  const world = new PhysicsWorld({ rate: { num: 1, den: 1 } }).add(solver, {
    inlet,
    inletArea: inletArea * areaFactor,
    shaftSpeed: speed,
    rows: [{ ...expected.rotor.row, radius: scaledRadius, area }],
  });
  return {
    world,
    solver,
    state: expected.rotor.state,
    area,
    expectedFlow: expected.massFlow * areaFactor,
    expectedTorque: expected.torque * areaFactor * (scaledRadius / radius),
    expectedPower: expected.power * areaFactor,
  };
}

test('AERO-04 preserves blade-frame flow across geometrically similar 5 cm and 5 m annuli', (t) => {
  const cases = [0.05, 5].map(similarRotor);
  const observed = cases.map(({ world, solver, state, area, expectedFlow, expectedTorque, expectedPower }) => {
    world.advance(1);
    const shaft = solver.shaft();
    const station = solver.station(1);
    checkStation(station, state, 'similar annulus exit');
    close(shaft.massFlow, expectedFlow, 2e-9, 'scaled inlet mass flow');
    close(station.density * station.axialVelocity * area, expectedFlow, 2e-9, 'scaled exit mass flow');
    close(shaft.torque, expectedTorque, 2e-8, 'scaled shaft torque');
    close(shaft.power, expectedPower, 2e-6, 'scaled power to air');
    return { speed: shaft.speed, massFlow: shaft.massFlow, torque: shaft.torque, power: shaft.power };
  });
  const [small, large] = observed;
  close(large.massFlow / small.massFlow, 1e4, 2e-8, 'mass flow varies with annulus area');
  close(large.torque / small.torque, 1e6, 2e-6, 'shaft torque varies with area times radius');
  close(large.power / small.power, 1e4, 2e-8, 'gas power varies with annulus area at constant blade speed');
  close(small.speed / large.speed, 100, 2e-12, 'rotation speed varies inversely with radius');
  t.diagnostic(JSON.stringify(observed));
});

test('AERO-04 retains positive conservative throughput at an axial Mach far below machine epsilon', (t) => {
  const state = { ...inlet, swirlVelocity: 0, axialVelocity: 1e-14 };
  const mach = state.axialVelocity / Math.sqrt(gamma * gasConstant * state.temperature);
  // At this Mach the stagnation/static correction is far below a single f64 ULP.
  // The independent continuity limit for this 2:1 area expansion is exactly half the inlet velocity.
  assert.ok(mach < Number.EPSILON);
  const area = 2 * inletArea;
  const solver = new TurbomachinerySolver();
  new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(solver, { inlet: state, inletArea, rows: [{ area, radius, exitAngle: 0 }] })
    .advance(2);
  const outlet = solver.station(1);
  const expectedMass = (state.pressure / (gasConstant * state.temperature)) * inletArea * state.axialVelocity;
  assert.equal(outlet.temperature, state.temperature);
  close(outlet.pressure, state.pressure, 2e-7, 'near-static pressure');
  close(outlet.axialVelocity, state.axialVelocity / 2, 4e-28, 'nonzero axial continuity branch');
  close(outlet.density * outlet.axialVelocity * area, expectedMass, 1e-28, 'small positive continuity flux');
  close(solver.shaft().massFlow, expectedMass, 1e-28, 'small accepted mass rate');
  assert.equal(solver.shaft().power, 0);
  assert.equal(solver.shaft().angularImpulse, 0);
  t.diagnostic(JSON.stringify({ mach, exitMach: outlet.relativeMach, expectedMass }));
});

test('AERO-04 integrates an hour of accepted gas work and shaft impulse within the f64 summation bound', (t) => {
  const { world, solver, area, expectedFlow, expectedPower, expectedTorque } = similarRotor(0.05);
  const initial = solver.shaft();
  const seconds = 3600;
  const tickCount = seconds * 60;
  // Each accepted tick multiplies a constant rate by 1/60 and adds it to a sum.
  // The gamma bound allows those products, N additions and the final reference product.
  const u = Number.EPSILON / 2;
  const operations = (tickCount + 2) * u;
  const gammaSum = operations / (1 - operations);
  assert.equal(initial.joules, 0);
  assert.equal(initial.angularImpulse, 0);
  close(initial.power, expectedPower, 2e-6, 'constant preflight power');
  close(initial.torque, expectedTorque, 2e-8, 'constant preflight torque');
  world.advance(seconds);
  assert.equal(world.time, seconds);
  const shaft = solver.shaft();
  const outlet = solver.station(1);
  close(shaft.massFlow, expectedFlow, 2e-9, 'steady inlet continuity after 1 h');
  close(outlet.density * outlet.axialVelocity * area, expectedFlow, 2e-9, 'steady exit continuity after 1 h');
  assert.equal(shaft.power, initial.power);
  assert.equal(shaft.torque, initial.torque);
  const expectedEnergy = initial.power * seconds;
  const expectedImpulse = initial.torque * seconds;
  const energyBound = gammaSum * Math.abs(expectedEnergy);
  const impulseBound = gammaSum * Math.abs(expectedImpulse);
  close(shaft.joules, expectedEnergy, energyBound, 'one hour cumulative gas work');
  close(shaft.angularImpulse, expectedImpulse, impulseBound, 'one hour cumulative shaft impulse');
  t.diagnostic(
    JSON.stringify({
      tickCount,
      joules: shaft.joules,
      angularImpulse: shaft.angularImpulse,
      energyResidual: shaft.joules - expectedEnergy,
      impulseResidual: shaft.angularImpulse - expectedImpulse,
      energyBound,
      impulseBound,
    }),
  );
});
