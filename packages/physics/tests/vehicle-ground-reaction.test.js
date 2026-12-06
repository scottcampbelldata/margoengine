// DYN-04 point 4 (docs/physics-parity-bar.md P5): the ground's reaction is on by default. A wheel pushes what it stands on
// with the opposite of every impulse it takes (Newton's third law) and reads its slip against that ground's own surface
// velocity, so a car on a free deck, a light plank or a moving platform conserves momentum and gains no energy, across
// ground-to-car mass ratios of 1/1,000 to 10 (docs/limits.md, "Arcade car and vehicle debug lines").
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics, Vehicle } from '../dist/index.js';

await Physics.load();

const speed = (b) => Math.hypot(...b.linearVelocity),
  finite = (...bodies) =>
    bodies.every((b) => [...b.position, ...b.linearVelocity, ...b.angularVelocity].every(Number.isFinite));

/** A 1200 kg car on a `mass` kg deck lying on a floor that takes no push along it. */
function onDeck(mass, options = {}) {
  const physics = new Physics(null);
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [400, 0.5, 400], friction: 0, frictionCombine: 'min' },
  });
  const deck = physics.addBody(null, {
      position: [0, 0.25, 0],
      colliders: { shape: 'box', halfExtents: [20, 0.25, 150], mass, friction: 1 },
      canSleep: false,
    }),
    chassis = physics.addBody(null, {
      position: [0, 1.3, 0],
      colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 },
      canSleep: false,
    }),
    car = Vehicle.car(physics, chassis, options);
  return { physics, deck, chassis, car };
}

test('on by default: a car driving off a free deck pushes it back, the pair keeping zero momentum', () => {
  for (const mass of [12000, 1200, 120]) {
    const { physics, deck, chassis, car } = onDeck(mass);
    physics.on('beforestep', () => car.setInput({ throttle: 1 }));
    for (let i = 0; i < 120; i++) physics.step();
    const along = chassis.mass * chassis.linearVelocity[2] + deck.mass * deck.linearVelocity[2],
      each = chassis.mass * Math.abs(chassis.linearVelocity[2]);
    assert.ok(chassis.linearVelocity[2] > 1, `${mass} kg deck: the car drove off (${chassis.linearVelocity[2]} m/s)`);
    assert.ok(deck.linearVelocity[2] < 0, `${mass} kg deck: the deck went back (${deck.linearVelocity[2]} m/s)`);
    // Zero to f32 rounding of the momentum each side carries.
    assert.ok(Math.abs(along) < 1e-5 * each + 0.05, `${mass} kg deck: car plus deck ${along} kg m/s of ${each}`);
  }
});

test('a parked car on a free deck from 1/10 to 10 times its mass comes to rest and gains no energy', () => {
  for (const mass of [12000, 1200, 120]) {
    const { physics, deck, chassis } = onDeck(mass),
      energy = () =>
        0.5 * chassis.mass * speed(chassis) ** 2 +
        0.5 * deck.mass * speed(deck) ** 2 +
        chassis.mass * 9.81 * chassis.position[1];
    for (let i = 0; i < 240; i++) physics.step();
    const settled = energy(),
      at = chassis.position;
    let most = settled;
    for (let i = 0; i < 2400; i++) physics.step(), (most = Math.max(most, energy()));
    assert.ok(finite(deck, chassis));
    // Nothing above the settled energy beyond f32 rounding of the chassis's 1200 kg m g h. (A chassis held by its wheels
    // reads 7/16 g dt down at 8 substeps while it stands still, KB-PHYS-VEHICLEREST1, the same at both ends.)
    assert.ok(
      most - settled < 1e-5 * chassis.mass * 9.81 * chassis.position[1] + 1e-3,
      `${mass} kg deck: rose ${most - settled} J`,
    );
    const moved = Math.hypot(...chassis.position.map((v, i) => v - at[i]));
    assert.ok(speed(deck) < 1e-3 && moved < 1e-4, `${mass} kg deck: ${speed(deck)} m/s, the car moved ${moved} m`);
  }
});

test('a car parked on a plank of 1.2 kg to 12 t on the road rests as it would on the road, and drives off it', () => {
  const rest = (plank) => {
    const physics = new Physics(null);
    physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: { shape: 'box', halfExtents: [200, 0.5, 200] },
    });
    const board =
        plank &&
        physics.addBody(null, {
          position: [0, 0.05, 0],
          colliders: { shape: 'box', halfExtents: [1.5, 0.05, 3], mass: plank },
          canSleep: false,
        }),
      chassis = physics.addBody(null, {
        position: [0, 1.1 + (plank ? 0.1 : 0), 0],
        colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 },
        canSleep: false,
      }),
      car = Vehicle.car(physics, chassis);
    for (let i = 0; i < 600; i++) physics.step();
    const height = chassis.position[1] - (plank ? 0.1 : 0),
      sank = board ? 0.05 - board.position[1] : 0,
      still = board ? speed(board) : 0;
    let throttle = 0;
    physics.on('beforestep', () => car.setInput({ throttle }));
    throttle = 1;
    for (let i = 0; i < 180; i++) physics.step();
    return { height, sank, still, drove: chassis.position[2], ok: finite(chassis, ...(board ? [board] : [])) };
  };
  const road = rest(0);
  for (const plank of [1.2, 12, 120, 1200, 12000]) {
    const r = rest(plank);
    assert.ok(r.ok, `${plank} kg plank went non-finite`);
    // The car rests on the plank as on the road, lower by exactly what the plank sinks into the road under its weight (the
    // soft contact's give, about the car's weight over the plank's mass times (2 pi 120 Hz)^2: 2.4 cm for 1.2 kg).
    assert.ok(Math.abs(road.height - r.height - r.sank) < 1e-5, `${plank} kg plank: ${JSON.stringify({ r, road })}`);
    assert.ok(r.still < 1e-2, `${plank} kg plank creeps at ${r.still} m/s`);
    assert.ok(r.drove > 0.5 * road.drove, `${plank} kg plank: drove ${r.drove} m, on the road ${road.drove} m`);
  }
});

test('a braked car rides a moving platform, reading its slip against the platform, and not with the reaction off', () => {
  const ride = (groundReaction) => {
    const physics = new Physics(null),
      platform = physics.addBody(null, {
        type: 'kinematicVelocity',
        position: [0, -0.25, 0],
        colliders: { shape: 'box', halfExtents: [20, 0.25, 200] },
      }),
      chassis = physics.addBody(null, {
        position: [0, 0.8, 0],
        colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 },
        canSleep: false,
      }),
      car = Vehicle.car(physics, chassis, groundReaction === undefined ? {} : { groundReaction });
    physics.on('beforestep', () => car.setInput({ brake: 1 }));
    for (let i = 0; i < 120; i++) physics.step();
    platform.setLinearVelocity([0, 0, 2]);
    for (let i = 0; i < 240; i++) physics.step();
    return chassis.linearVelocity[2];
  };
  assert.ok(Math.abs(ride() - 2) < 0.02, `default: ${ride()} m/s on a 2 m/s platform`);
  assert.ok(Math.abs(ride(false)) < 0.2, `off: ${ride(false)} m/s, held to the world`);
});

test('groundReaction: false still leaves what the wheels stand on unpushed', () => {
  const { physics, deck, car } = onDeck(20000, { groundReaction: false });
  physics.on('beforestep', () => car.setInput({ throttle: 1 }));
  for (let i = 0; i < 120; i++) physics.step();
  assert.ok(Math.abs(deck.linearVelocity[2]) < 1e-3, `${deck.linearVelocity[2]} m/s`);
});

test('a car driving on a free deck replays bit for bit from a snapshot, the deck read from its poses', () => {
  const { physics, chassis, car } = onDeck(1200),
    drive = (steps) => {
      for (let i = 0; i < steps; i++) car.setInput({ throttle: 1, steer: Math.sin(i / 15) }), physics.step();
    };
  drive(100);
  const snapshot = physics.takeSnapshot(),
    motion = new Float64Array(car.motionStateWords);
  car.writeMotionState(motion);
  drive(60);
  const first = [physics.kernel.hash, ...chassis.position];
  physics.restoreSnapshot(snapshot);
  car.readMotionState(motion);
  drive(60);
  assert.deepEqual([physics.kernel.hash, ...chassis.position], first);
});
