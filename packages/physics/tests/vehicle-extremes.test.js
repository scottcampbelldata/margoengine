// DYN-04 point 5 (docs/physics-parity-bar.md P5): a vehicle at the edges of its documented range (docs/limits.md, "Vehicle
// extremes"). Masses from 10 g to 1,000 t, cars from 2 cm to 200 m long, springs from 0 to 100,000 per kilogram, dampers
// from 0 to 1,000, braking from 400 m/s, slopes to 80 degrees and ten-minute runs: no NaN, no energy gained, no blow-up;
// and an input outside the range is refused with a coded MargoError that names the fix.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics, Vehicle, pacejkaTyre } from '../dist/index.js';

await Physics.load();

const G = 9.81;

/** A 1.8 x 0.6 x 4 m box car scaled by `s`, of `mass` kg, on a floor tilted `slope` degrees about x. */
function scene({ s = 1, mass = 1200, wheel = {}, slope = 0, tyre = false, canSleep = false, hz = 60 } = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / hz }),
    a = (slope * Math.PI) / 180,
    tilt = [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5 * s, 0],
    rotation: tilt,
    colliders: { shape: 'box', halfExtents: [5000 * s, 0.5 * s, 5000 * s] },
  });
  const chassis = physics.addBody(null, {
    canSleep,
    // 1.3 s above the floor's surface along its normal, as 0.8 s above a level one.
    position: [0, -0.5 * s + 1.3 * s * Math.cos(a), 1.3 * s * Math.sin(a)],
    rotation: tilt,
    colliders: { shape: 'box', halfExtents: [0.9 * s, 0.3 * s, 2 * s], mass },
  });
  const car = Vehicle.car(physics, chassis, { wheel: { ...(tyre ? { tyre: pacejkaTyre() } : {}), ...wheel } });
  return { physics, chassis, car };
}

/** Steps `n` times with `input`, returning the chassis heights. Fails on the first pose that is not finite. */
function heights(world, n, input = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    world.car.setInput(input);
    world.physics.step();
    const p = world.chassis.position;
    assert.ok(p.every(Number.isFinite) && world.chassis.rotation.every(Number.isFinite), `finite at step ${i}`);
    out.push(p[1]);
  }
  return out;
}
/**
 * The scene of `options` at 60 Hz, or, when its suspension rings faster than a 60 Hz step can follow, the refusal checked (a
 * coded error naming the step that carries it) and the scene again at that step: the requested rates are never softened.
 */
function carried(options) {
  const world = scene(options);
  try {
    world.physics.step();
    return { world, hz: 60 };
  } catch (error) {
    assert.equal(error.name, 'MargoError');
    assert.equal(error.code, 'unsupported');
    const named = /fixedTimestep <= ([0-9.e+-]+) s.*by <= [0-9.e+-]+ .*errors#vehicles/.exec(error.message);
    assert.ok(named, error.message);
    world.physics.dispose();
    const hz = Math.ceil(1 / Number(named[1]));
    const again = scene({ ...options, hz });
    again.physics.step();
    return { world: again, hz };
  }
}
const spread = (values) => Math.max(...values) - Math.min(...values);
const upright = (chassis) => {
  const q = chassis.rotation;
  return 1 - 2 * (q[0] * q[0] + q[2] * q[2]); // the chassis up axis's y
};

test('bad wheel options and controls are refused with a coded error that names the fix', () => {
  const { physics, car } = scene();
  const coded = (option) => ({
    name: 'MargoError',
    code: 'unsupported',
    message: new RegExp(`${option}.*errors#vehicles`),
  });
  for (const [option, value] of [
    ['suspensionStiffness', -1],
    ['suspensionStiffness', NaN],
    ['suspensionCompression', -0.1],
    ['suspensionRelaxation', Infinity],
    ['maxSuspensionTravel', -1],
    ['frictionSlip', NaN],
    ['sideFrictionStiffness', -2],
    ['maxSuspensionForce', -5],
    ['maxSuspensionForce', NaN],
  ]) {
    const body = physics.addBody(null, {
      position: [10, 1, 0],
      colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2] },
    });
    assert.throws(
      () => new Vehicle(physics, body, { wheels: [{ position: [0, 0, 0], radius: 0.3, [option]: value }] }),
      coded(option),
    );
  }
  const free = physics.addBody(null, { position: [20, 1, 0], colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2] } });
  assert.doesNotThrow(
    () => new Vehicle(physics, free, { wheels: [{ position: [0, 0, 0], radius: 0.3, maxSuspensionForce: Infinity }] }),
  );
  for (const [field, value] of [
    ['engineForce', NaN],
    ['steering', Infinity],
    ['brake', -1],
  ]) {
    car[field] = value;
    assert.throws(() => physics.step(), { name: 'MargoError', code: 'state', message: /setInput.*errors#vehicles/ });
    car[field] = 0;
  }
  physics.step();
  physics.dispose();
});

test('a car of 10 g or 1,000 t rests at the same height, its suspension set per kilogram', () => {
  const rest = (mass) => heights(scene({ mass }), 600).at(-1);
  const reference = rest(1200);
  for (const mass of [0.01, 1, 40000, 1e6]) {
    // The springs, dampers and caps are per kilogram, so the rest height does not depend on the mass beyond rounding: f32
    // poses near 0.55 m resolve 6e-8 m.
    assert.ok(
      Math.abs(rest(mass) - reference) < 1e-6,
      `${mass} kg rests at ${rest(mass)} m, 1,200 kg at ${reference} m`,
    );
  }
});

test('a car from 2 cm to 200 m long settles and stays settled on its springs: no NaN, its motion never grows', () => {
  const refused = [];
  for (const s of [0.005, 0.01, 0.03, 0.1, 1, 10, 50]) {
    const { world, hz } = carried({ s }),
      n = 10 * hz,
      first = heights(world, n),
      settled = heights(world, n),
      later = heights(world, n);
    if (hz > 60) refused.push(s);
    // A mode that gains energy grows from one window to the next; a settled one does not, past f32 rounding of the pose (2^-23
    // of the height, doubled for a spread).
    const noise = 2 * 2 ** -23 * 0.8 * s;
    assert.ok(spread(later) <= spread(settled) + noise, `scale ${s}: ${spread(settled)} then ${spread(later)} m`);
    assert.ok(spread(later) <= spread(first) + noise, `scale ${s}: ${spread(first)} then ${spread(later)} m`);
    assert.ok(upright(world.chassis) > 0.9999, `scale ${s} stays upright`);
    // On its springs, its body's bottom (0.3 s below its centre) clear of the floor, at every size: a car too small for a 60 Hz
    // step is refused there and rides at the step the refusal names (docs/limits.md, "Vehicle extremes").
    assert.ok(later.at(-1) > 0.3 * s, `scale ${s} rides at ${later.at(-1) / s} of its size`);
    world.physics.dispose();
  }
  assert.ok(refused.includes(0.005) && !refused.includes(1), `refused at 60 Hz: ${refused}`);
});

test('springs from 0 to 100,000 per kilogram and dampers from 0 to 1,000 hold at their rates, at the step the refusal names', () => {
  for (const wheel of [
    { suspensionStiffness: 0 },
    { suspensionStiffness: 300 },
    { suspensionStiffness: 3000 },
    { suspensionStiffness: 1e5 },
    { suspensionCompression: 0, suspensionRelaxation: 0 },
    { suspensionCompression: 1000, suspensionRelaxation: 1000 },
    { suspensionStiffness: 1e5, suspensionCompression: 1000, suspensionRelaxation: 1000 },
  ]) {
    const { world, hz } = carried({ wheel }),
      settled = heights(world, 15 * hz).slice(5 * hz),
      later = heights(world, 10 * hz);
    const label = JSON.stringify(wheel);
    assert.ok(spread(later) <= spread(settled) + 1e-6, `${label}: ${spread(settled)} then ${spread(later)} m`);
    // Undamped springs keep the rock the drop gave them, a few degrees, neither growing nor dying; damped ones settle level.
    const level = wheel.suspensionRelaxation === 0 ? 0.99 : 0.9999;
    assert.ok(upright(world.chassis) > level, `${label} stays upright: ${upright(world.chassis)}`);
    world.physics.dispose();
  }
});

test('braking from up to 400 m/s never gains kinetic energy, with or without a tyre model', () => {
  for (const tyre of [false, true])
    for (const speed of [10, 100, 400]) {
      const world = scene({ tyre });
      heights(world, 120);
      world.chassis.setLinearVelocity([0, 0, speed]);
      let before = 0.5 * speed * speed;
      for (let i = 0; i < 1200; i++) {
        world.car.setInput({ brake: 1 });
        world.physics.step();
        const v = world.chassis.linearVelocity,
          w = world.chassis.angularVelocity,
          inertia = world.chassis.principalInertia,
          mass = world.chassis.mass,
          // Per kilogram; the turning part is bounded by its largest principal value.
          energy =
            0.5 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) +
            (0.5 * Math.max(...inertia) * (w[0] * w[0] + w[1] * w[1] + w[2] * w[2])) / mass;
        assert.ok(Number.isFinite(energy), `tyre ${tyre}, ${speed} m/s, step ${i}`);
        // The springs trade the chassis's weight with its bounce each step: g dt (the 0.16 m/s a step's gravity adds) at
        // the most of vertical speed, whose energy per kilogram is at most v g dt plus (g dt)^2 / 2 above the last step's.
        const v1 = Math.hypot(...v),
          step = G / 60;
        assert.ok(
          energy <= before + v1 * step + step * step,
          `tyre ${tyre}, ${speed} m/s, step ${i}: ${before} to ${energy} J/kg`,
        );
        before = Math.max(energy, 0.5 * (v1 - step) * (v1 - step));
      }
      assert.ok(Math.hypot(...world.chassis.linearVelocity) < speed, `tyre ${tyre} slows from ${speed} m/s`);
      world.physics.dispose();
    }
});

test('a braked car holds still on a slope its brakes can hold and falls asleep, and slides off a steeper one', () => {
  for (const slope of [0, 10, 20, 30]) {
    const world = scene({ slope, canSleep: true });
    heights(world, 300, { brake: 1 });
    const z = world.chassis.position[2];
    heights(world, 300, { brake: 1 });
    // The brakes and grip cancel what gravity adds over the coming step, so the car does not creep at all: f32 rounding of
    // the pose at most.
    assert.ok(
      Math.abs(world.chassis.position[2] - z) < 1e-5,
      `${slope} degrees: crept ${world.chassis.position[2] - z} m`,
    );
    assert.ok(world.chassis.sleeping, `${slope} degrees: asleep`);
    world.physics.dispose();
  }
  // 80 degrees is past the grip: the car slides and tumbles, and gravity's work pays for all its energy.
  const world = scene({ slope: 80 }),
    start = world.chassis.position[1];
  for (let i = 0; i < 600; i++) {
    world.car.setInput({ brake: 1 });
    world.physics.step();
    const v = world.chassis.linearVelocity,
      drop = start - world.chassis.position[1];
    assert.ok(
      0.5 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) <= G * drop + 0.5 * (G / 60) ** 2,
      `80 degrees, step ${i}`,
    );
  }
  world.physics.dispose();
});

test('ten minutes of driving in circles and ten parked stay finite and bounded', () => {
  const driving = scene({ tyre: true });
  let fastest = 0;
  for (let i = 0; i < 36000; i++) {
    driving.car.setInput({ throttle: 0.3, steer: 0.4 });
    driving.physics.step();
    fastest = Math.max(fastest, Math.hypot(...driving.chassis.linearVelocity));
  }
  assert.ok(
    driving.chassis.position.every(Number.isFinite) && upright(driving.chassis) > 0.99,
    'it keeps driving on its wheels',
  );
  // 0.3 of full throttle (0.4 g) against the grip of a circle: it holds a steady speed well under a free run's.
  assert.ok(fastest < 40, `fastest ${fastest} m/s`);
  driving.physics.dispose();
  const parked = scene(),
    first = heights(parked, 600).at(-1),
    last = heights(parked, 35400).at(-1);
  assert.ok(Math.abs(last - first) < 1e-5, `parked drifts ${last - first} m in ten minutes`);
  parked.physics.dispose();
});
