// DYN-04 point 1, piece 2: a vehicle keeps its tyres' tread deflections as state through their relaxation lengths (Pacejka 2012,
// section 7.2; Besselink, Schmeitz and Pacejka 2010, equations 19 to 22). A braked car on tyres stands on a slope instead of
// creeping down it (KB-PHYS-TYRECREEP1), the slip a tyre is given follows the first-order lag of the relaxation length, the car
// never gains energy, and a replay from a snapshot is the same bit for bit.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics, Vehicle, brushTyre, magicFormulaTyre, pacejkaTyre } from '../dist/index.js';

await Physics.load();

const G = 9.81;

/** The 1.8 x 0.6 x 4 m, 1,200 kg box car of vehicle-extremes.test.js on tyres, on a floor tilted `slope` degrees about x. */
function scene(slope, tyre, mass = 1200, gravityScale = 1, height = 1.3) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    a = (slope * Math.PI) / 180,
    tilt = [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    rotation: tilt,
    colliders: { shape: 'box', halfExtents: [5000, 0.5, 5000] },
  });
  const chassis = physics.addBody(null, {
    canSleep: true,
    gravityScale,
    position: [0, -0.5 + height * Math.cos(a), height * Math.sin(a)],
    rotation: tilt,
    colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass },
  });
  return { physics, chassis, car: Vehicle.car(physics, chassis, { wheel: { tyre } }) };
}
const braked = (world, n) => {
  for (let i = 0; i < n; i++) {
    world.car.setInput({ brake: 1 });
    world.physics.step();
  }
};

test('KB-PHYS-TYRECREEP1: a braked car on any tyre model holds still on 20 and 30 degrees and falls asleep', () => {
  for (const [name, make] of [
    ['pacejkaTyre', () => pacejkaTyre()],
    ['magicFormulaTyre', () => magicFormulaTyre()],
    ['brushTyre', () => brushTyre()],
  ])
    for (const slope of [20, 30]) {
      const world = scene(slope, make());
      braked(world, 300);
      const z = world.chassis.position[2];
      braked(world, 300);
      // Before the fix it crept down 20 degrees at 0.05 m/s: 0.25 m over these 5 s. Now f32 rounding of the pose at most.
      assert.ok(
        Math.abs(world.chassis.position[2] - z) < 1e-5,
        `${name}, ${slope} degrees: crept ${world.chassis.position[2] - z} m`,
      );
      assert.ok(world.chassis.sleeping, `${name}, ${slope} degrees: asleep`);
      world.physics.dispose();
    }
  // The steady slip (relaxation lengths of 0) keeps no deflection, so it still creeps: the state is what holds the car.
  const steady = scene(20, pacejkaTyre({ relaxationLength: { longitudinal: 0, lateral: 0 } }));
  braked(steady, 300);
  const z = steady.chassis.position[2];
  braked(steady, 300);
  assert.ok(steady.chassis.position[2] - z > 0.05, `the steady slip creeps ${steady.chassis.position[2] - z} m`);
  steady.physics.dispose();
});

test('a braked car on the Magic Formula tyre holds on grades of 12 and 15 per cent, as the NADS Taurus did', () => {
  // SAE 970563 (the NADS Ford Taurus validation) reports the braked car holding on 12 % and 15 % grades.
  for (const grade of [0.12, 0.15]) {
    const world = scene((Math.atan(grade) * 180) / Math.PI, magicFormulaTyre()),
      start = world.chassis.position[2];
    braked(world, 300);
    const z = world.chassis.position[2];
    braked(world, 300);
    assert.ok(
      Math.abs(world.chassis.position[2] - z) < 1e-5,
      `${grade * 100} %: crept ${world.chassis.position[2] - z} m`,
    );
    // Released from rest, it settles onto its tread deflection and suspension within a few centimetres of where it stood.
    assert.ok(Math.abs(z - start) < 0.05, `${grade * 100} %: settled ${z - start} m along the slope`);
    assert.ok(world.chassis.sleeping, `${grade * 100} %: asleep`);
    world.physics.dispose();
  }
});

test('a car held on its tyres never has more energy than it started with', () => {
  for (const slope of [10, 30]) {
    const world = scene(slope, magicFormulaTyre()),
      start = G * world.chassis.position[1];
    for (let i = 0; i < 600; i++) {
      world.car.setInput({ brake: 1 });
      world.physics.step();
      const v = world.chassis.linearVelocity,
        energy = 0.5 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) + G * world.chassis.position[1];
      // Kinetic and potential energy per kilogram (the tread's stored energy is not counted, so this is the stricter bound),
      // with the f32 pose's rounding and one step of gravity's lag.
      assert.ok(energy <= start + 0.5 * (G / 60) ** 2, `${slope} degrees, step ${i}: ${energy - start} J/kg gained`);
    }
    world.physics.dispose();
  }
});

test('the side slip a tyre is given follows the first-order lag of its relaxation length', () => {
  // A car rolling at 10 m/s is given a side speed of 0.5 m/s on tyres of a hundredth of a newton a radian per newton of nominal
  // load, with their lateral relaxation length kept at 0.45 m: the tyres barely change its motion, so the slip they are given is
  // the step response of sigma d(tan alpha)/ds + tan alpha = Vs / V by backward Euler, written here as the vehicle reads it: the
  // deflection the step starts with is what the last settled plus its weight of the side speed the chassis really ended it with,
  // tan(alpha_n) = (e_n + Vs dt) / (sigma + V dt), e settles to sigma e / (sigma + V dt), the weight sigma dt / (sigma + V dt).
  const dt = 1 / 60,
    tyre = magicFormulaTyre({
      combined: false,
      coefficients: { pKy1: -0.01 },
      lateralStiffness: (0.01 * 0.8 * 4000) / 0.45,
    }),
    world = scene(0, tyre, 1200, 1, 0.552);
  for (let i = 0; i < 120; i++) world.physics.step();
  world.chassis.setLinearVelocity([0, 0, 10]);
  for (let i = 0; i < 60; i++) world.physics.step();
  const sigmaOf = () => tyre.relaxationLength({ slipRatio: 0, slipAngle: 0, load: world.car.wheel(0).load }).lateral;
  let settled = 0,
    weight = (sigmaOf() * dt) / (sigmaOf() + 10 * dt),
    last = 0,
    ratio = 0;
  const v = world.chassis.linearVelocity;
  world.chassis.setLinearVelocity([0.5, v[1], v[2]]);
  for (let n = 1; n <= 40; n++) {
    const [Vs, , V] = world.chassis.linearVelocity;
    world.physics.step();
    const sigma = sigmaOf(),
      start = settled + weight * Vs,
      want = (start + Vs * dt) / (sigma + Math.abs(V) * dt),
      got = Math.abs(Math.tan(world.car.wheel(0).slipAngle));
    settled = (sigma * start) / (sigma + Math.abs(V) * dt);
    weight = (sigma * dt) / (sigma + Math.abs(V) * dt);
    // The step's own push and the chassis's turn change the side speed it ends with by under 1 % of it here.
    assert.ok(Math.abs(got - Math.abs(want)) <= 0.01 * Math.abs(want), `step ${n}: tan(alpha) ${got} against ${want}`);
    last = got;
    ratio = Math.abs(Vs / V);
  }
  // After 6.7 m, 15 relaxation lengths, the slip is the steady Vs / V of the chassis's own motion.
  assert.ok(Math.abs(last / ratio - 1) < 0.01, `the steady slip: ${last} against ${ratio}`);
  world.physics.dispose();
});

test('a replay from a snapshot and the motion state, deflections included, is the same bit for bit', () => {
  const a = scene(20, magicFormulaTyre());
  braked(a, 40);
  const snapshot = a.physics.takeSnapshot(),
    motion = new Float64Array(a.car.motionStateWords);
  a.car.writeMotionState(motion);
  braked(a, 120);
  const first = [a.physics.kernel.hash, ...a.chassis.position];
  a.physics.restoreSnapshot(snapshot);
  a.car.readMotionState(motion);
  braked(a, 120);
  assert.deepEqual([a.physics.kernel.hash, ...a.chassis.position], first);
  assert.equal(a.car.motionStateWords, 4 + 6 * 4, 'controls, still timer and six words a wheel');
  a.physics.dispose();
});
