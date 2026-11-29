// DYN-04 point 7 (docs/physics-parity-bar.md P5): placed events, control tracks and a path to follow on a vehicle, for film.
// Each goes through the car's own controls or a real impulse, lands on the step its time falls in, layers by start time,
// and replays bit for bit from a snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { Drivetrain, Vehicle, directVehicle, pacejkaTyre } from '../dist/vehicles.js';

await Physics.load();

/** The arcade car on a flat floor, settled, facing +Z. */
function scene({ drivetrain, floor = true } = {}) {
  const physics = new Physics(null);
  if (floor)
    physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: { shape: 'box', halfExtents: [500, 0.5, 500] },
    });
  const chassis = physics.addBody(null, {
    canSleep: false,
    position: [0, 0.8, 0],
    colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 },
  });
  const car = Vehicle.car(physics, chassis, drivetrain ? { drivetrain, wheel: { tyre: pacejkaTyre() } } : {});
  for (let i = 0; i < 60; i++) physics.step();
  return { physics, chassis, car };
}
const steps = (physics, n) => {
  for (let i = 0; i < n; i++) physics.step();
};

test('a throttle track sets the throttle at the middle of each step it covers, and cues land on their step', () => {
  const { physics, car } = scene(),
    director = directVehicle(car),
    t0 = director.time;
  director.track('throttle', { times: [t0, t0 + 1], values: [0, 1], interpolation: 'linear' });
  director.cue({ at: t0 + 2, input: { brake: 1 } });
  for (let i = 0; i < 60; i++) {
    physics.step();
    assert.ok(Math.abs(car.engineForce / car.maxEngineForce - (i + 0.5) / 60) < 1e-12, `throttle at step ${i}`);
  }
  steps(physics, 60);
  assert.equal(car.engineForce, car.maxEngineForce, 'after its last key the track holds its last value');
  assert.equal(car.brake, 0);
  const moving = car.speed;
  assert.ok(moving > 3, `the throttle drove the car: ${moving} m/s`);
  physics.step();
  assert.equal(car.brake, car.maxBrakeForce, 'the brake cue at 2 s lands on the step starting then');
  assert.equal(car.engineForce, car.maxEngineForce, 'a cue sets only the controls it names');
  steps(physics, 240);
  assert.ok(car.speed < moving, 'the brakes slow it through the tyres, against the throttle');
  physics.dispose();
});

test('the source that started last wins each control, and release hands control back to the program', () => {
  const { physics, car } = scene(),
    director = directVehicle(car),
    t0 = director.time;
  director
    .cue({ at: t0, input: { steer: 0.5, throttle: 0.3 } })
    .track('steer', { times: [t0 + 0.5, t0 + 1], values: [-1, -1] })
    .cue({ at: t0 + 1.5, release: true });
  steps(physics, 10);
  assert.equal(car.steering, 0.5 * car.maxSteeringAngle);
  steps(physics, 30);
  assert.equal(car.steering, -car.maxSteeringAngle, 'the later track takes the steer');
  assert.equal(car.engineForce, 0.3 * car.maxEngineForce, 'and leaves the throttle to the cue');
  steps(physics, 25);
  assert.equal(car.steering, 0.5 * car.maxSteeringAngle, 'past its last key the track hands the steer back to the cue');
  steps(physics, 25);
  car.setInput({ steer: 0.25 });
  physics.step();
  assert.equal(car.steering, 0.25 * car.maxSteeringAngle, 'released: the program steers');
  assert.equal(director.pendingCues().length, 0);
  physics.dispose();
});

test('following a closed circle holds the line and the speed through the tyres', () => {
  const { physics, chassis, car } = scene(),
    R = 30,
    path = Array.from({ length: 72 }, (_, i) => {
      const a = (i / 72) * 2 * Math.PI;
      return [R - R * Math.cos(a), 0, R * Math.sin(a)];
    });
  directVehicle(car).follow(path, { speed: 8, loop: true });
  steps(physics, 60 * 30);
  let worst = 0,
    slowest = Infinity,
    fastest = 0;
  for (let i = 0; i < 60 * 15; i++) {
    physics.step();
    const p = chassis.position;
    worst = Math.max(worst, Math.abs(Math.hypot(p[0] - R, p[2]) - R));
    slowest = Math.min(slowest, car.speed);
    fastest = Math.max(fastest, car.speed);
  }
  // Pure pursuit's steady state on a circle is the circle itself (r = R: the arc of curvature 2 sin(alpha) / L through the
  // rear axle meets a goal L along a circle of radius r only when r = R). The 72-gon path's chords sit inside the circle by
  // up to R (1 - cos(2.5 degrees)) = 0.029 m, and the chassis centre rides 1.4 m ahead of the rear axle, which moves it out
  // by sqrt(R^2 + 1.4^2) - R = 0.033 m: 0.1 m holds both with room for the tyres' slip.
  assert.ok(worst < 0.1, `off the circle by ${worst} m`);
  // The speed hold is full throttle at 2 m/s of error; holding 8 m/s on a level road takes under 5% throttle, so it settles
  // under 0.1 m/s short and, a proportional hold with no overshoot, never above.
  assert.ok(slowest > 7.9 && fastest <= 8, `speed ${slowest} to ${fastest} m/s`);
  physics.dispose();
});

test('an open path ends braked to a stop at its end', () => {
  const { physics, chassis, car } = scene();
  directVehicle(car).follow(
    [
      [0, 0, 0],
      [0, 0, 40],
      [20, 0, 60],
    ],
    { speed: 10 },
  );
  steps(physics, 60 * 20);
  const p = chassis.position,
    end = Math.hypot(p[0] - 20, p[2] - 60);
  assert.ok(Math.abs(car.speed) < 0.05, `stopped: ${car.speed} m/s`);
  // It plans the stop at 0.3 g and brakes fully from 5 cm short of the end with its rear axle, which `Vehicle.car` sets 1.4 m
  // (0.7 of the half length) behind the chassis centre: the centre stops 1.4 m past the end, within the 5 cm.
  assert.ok(Math.abs(end - 1.4) < 0.05, `${end} m from the end`);
  physics.dispose();
});

test('an impulse cue is a real impulse on the chassis, and a gear cue shifts the drivetrain', () => {
  const a = scene({ floor: false }),
    b = scene({ floor: false });
  directVehicle(a.car).cue({ at: a.physics.stepCount / 60, impulse: [0, 0, 1200] });
  a.physics.step();
  b.physics.step();
  const dv = a.chassis.linearVelocity[2] - b.chassis.linearVelocity[2];
  assert.ok(Math.abs(dv - 1) < 1e-5, `1,200 N s on 1,200 kg: ${dv} m/s`);
  a.physics.dispose();
  b.physics.dispose();
  const { physics, car } = scene({ drivetrain: new Drivetrain({ axles: [{ wheels: [2, 3] }], automatic: false }) });
  directVehicle(car).cue({ at: physics.stepCount / 60 + 0.5, gear: 3 });
  steps(physics, 30);
  assert.equal(car.drivetrain.gear, 1);
  physics.step();
  assert.equal(car.drivetrain.gear, 3);
  physics.dispose();
});

test('cues, tracks and paths out of range are refused when placed, with a coded error', () => {
  const { physics, car } = scene(),
    director = directVehicle(car),
    now = director.time;
  const coded = { name: 'MargoError', code: 'unsupported', message: /errors#vehicles/ };
  for (const bad of [
    { at: now - 1, input: { brake: 1 } },
    { at: NaN, input: {} },
    { at: now },
    { at: now, input: {}, release: true },
    { at: now, input: { throttle: 2 } },
    { at: now, input: { brake: -0.1 } },
    { at: now, gear: 2 },
    { at: now, impulse: [0, NaN, 0] },
  ])
    assert.throws(() => director.cue(bad), coded, JSON.stringify(bad));
  for (const [axis, track] of [
    ['gas', { times: [0], values: [0] }],
    ['brake', { times: [now, now + 1], values: [0, 2] }],
    ['steer', { times: [now + 1, now], values: [0, 0] }],
    ['steer', { times: [], values: [] }],
    ['throttle', { times: [now], values: [0], interpolation: 'step' }],
  ])
    assert.throws(() => director.track(axis, track), coded, axis);
  for (const [path, options] of [
    [[[0, 0, 0]], { speed: 1 }],
    [
      [
        [0, 0, 0],
        [0, 0, 0],
      ],
      { speed: 1 },
    ],
    [
      [
        [0, 0, 0],
        [0, 0, 1],
      ],
      { speed: -1 },
    ],
    [
      [
        [0, 0, 0],
        [0, 0, 1],
      ],
      { speed: 1, lookahead: 0 },
    ],
  ])
    assert.throws(() => director.follow(path, options), coded);
  assert.throws(() => directVehicle(car), { name: 'MargoError', code: 'state' }, 'one director a vehicle');
  director.dispose();
  assert.throws(() => director.cue({ at: now, release: true }), { name: 'MargoError', code: 'state' });
  assert.doesNotThrow(() => directVehicle(car).dispose());
  physics.dispose();
});

test('a directed shot replays bit for bit from a snapshot and in a second world', () => {
  const run = () => {
    const world = scene(),
      t0 = world.physics.stepCount / 60;
    directVehicle(world.car)
      .follow(
        [
          [0, 0, 0],
          [0, 0, 30],
          [15, 0, 50],
          [40, 0, 50],
        ],
        { speed: 12 },
      )
      .track('brake', { times: [t0 + 3, t0 + 3.4, t0 + 4], values: [0, 1, 0] })
      .cue({ at: t0 + 2, impulse: [600, 0, 0], point: [0, 1, 0] });
    return world;
  };
  const a = run();
  steps(a.physics, 100);
  const snapshot = a.physics.takeSnapshot(),
    motion = new Float64Array(a.car.motionStateWords);
  a.car.writeMotionState(motion);
  steps(a.physics, 300);
  const first = [a.physics.kernel.hash, a.car.wheel(0).rotation, a.car.speed];
  a.physics.restoreSnapshot(snapshot);
  a.car.readMotionState(motion);
  steps(a.physics, 300);
  assert.deepEqual([a.physics.kernel.hash, a.car.wheel(0).rotation, a.car.speed], first, 'after a restore');
  const b = run();
  steps(b.physics, 400);
  assert.deepEqual([b.physics.kernel.hash, b.car.wheel(0).rotation, b.car.speed], first, 'a second world');
  a.physics.dispose();
  b.physics.dispose();
});
