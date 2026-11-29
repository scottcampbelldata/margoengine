// DYN-04 point 6 (docs/physics-parity-bar.md P5): what a vehicle costs, as counts that are the same on every machine
// (`vehicle.counts`). Each wheel makes one ground query a step, a ray or a swept cylinder, run by the kernel's
// bounding-volume tree, and a tyre model is called at most 84 times a wheel (three sweeps of two 14-step bisections), so
// the work grows with the wheels and nothing else: 64 cars cost 64 times one, each its own island for the kernel's
// threads (docs/limits.md, "Vehicle work counts"). A parked car does not yet fall asleep (KB-PHYS-VEHICLESLEEP1).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics, Vehicle, pacejkaTyre } from '../dist/index.js';

await Physics.load();

/** `n` cars in a row on a flat road; `wheel` goes to every wheel of each. */
function road(n, wheel = {}, options = {}) {
  const physics = new Physics(null);
  physics.addBody(null, { type: 'fixed', position: [0, -0.5, 0], colliders: { shape: 'box', halfExtents: [500, 0.5, 500] } });
  const cars = Array.from({ length: n }, (_, i) => {
    const chassis = physics.addBody(null, {
      position: [(i - n / 2) * 4, 0.8, 0],
      colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 },
      ...options,
    });
    return Vehicle.car(physics, chassis, { wheel });
  });
  return { physics, cars };
}

test('a car makes one ground query a wheel a step, ray or swept cylinder, and calls no tyre model without one', () => {
  for (const cast of ['ray', 'shape']) {
    const { physics, cars } = road(1, { cast });
    physics.on('beforestep', () => cars[0].setInput({ throttle: 1 }));
    for (let i = 0; i < 60; i++) {
      physics.step();
      assert.deepEqual(cars[0].counts, { casts: 4, tyreEvaluations: 0 }, `${cast}, step ${i}`);
    }
    physics.dispose();
  }
});

test('a tyre model is called at most 84 times a wheel a step, the same on every run, and not at all in the air', () => {
  const run = () => {
    const { physics, cars } = road(1, { tyre: pacejkaTyre() }),
      seen = [];
    physics.on('beforestep', () => cars[0].setInput({ throttle: 1, steer: 0.3 }));
    for (let i = 0; i < 120; i++) physics.step(), seen.push(cars[0].counts.tyreEvaluations);
    physics.dispose();
    return seen;
  };
  const a = run();
  assert.deepEqual(run(), a);
  assert.ok(a.every((n) => n <= 4 * 84) && a.slice(30).every((n) => n > 0), `${Math.min(...a)} to ${Math.max(...a)}`);
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    chassis = physics.addBody(null, { position: [0, 50, 0], colliders: { shape: 'box', halfExtents: [0.9, 0.3, 2], mass: 1200 } }),
    flying = Vehicle.car(physics, chassis, { wheel: { tyre: pacejkaTyre() } });
  flying.setInput({ throttle: 1 });
  physics.step();
  assert.deepEqual(flying.counts, { casts: 4, tyreEvaluations: 0 });
  physics.dispose();
});

test('64 cars cost 64 times one car, each in its own island', () => {
  const cost = (n) => {
    const { physics, cars } = road(n, { tyre: pacejkaTyre() }, { canSleep: false });
    physics.on('beforestep', () => cars.forEach((car) => car.setInput({ throttle: 1 })));
    for (let i = 0; i < 90; i++) physics.step();
    const sum = cars.reduce((s, car) => ({ casts: s.casts + car.counts.casts, tyre: s.tyre + car.counts.tyreEvaluations }), { casts: 0, tyre: 0 }),
      islands = physics.counts.islands;
    physics.dispose();
    return { ...sum, islands };
  };
  const one = cost(1),
    many = cost(64);
  assert.deepEqual(many, { casts: 64 * one.casts, tyre: 64 * one.tyre, islands: 64 * one.islands }, JSON.stringify({ one, many }));
});
