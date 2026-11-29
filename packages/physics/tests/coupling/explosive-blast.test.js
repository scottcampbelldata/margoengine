// The blast in a world (FIRE-04 reading FIRE-05): a charge in the ExplosionSolver's explosions field loads a rigid box with
// the reflected positive-phase impulse over its face, at any frame rate and through a snapshot, and gives the overpressure
// at a point for sound and camera shake.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlastSolver,
  blastAt,
  chargeEnergy,
  dragImpulseSoFar,
  ExplosionSolver,
  energyBudget,
  freeAirEquivalent,
  overpressureAt,
  reflectionCoefficient,
} from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];
const charge = { position: [0, 0, 0], time: 0.05, mass: 1 };

function make({ rate = { num: 60, den: 1 }, breakables, mass = 100 } = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const box = physics.addBody(null, {
    position: [20, 0, 0],
    colliders: { shape: 'box', halfExtents: [0.5, 2, 2], mass },
  });
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField);
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [charge] })
    .add(blast, { physics, breakables })
    .couple(['blast', 'rigid'], 'staggered');
  return { box, blast, world, physics };
}

test('the box takes the reflected excess on its front face and the drag; the side-on pushes on front and back cancel', () => {
  const loads = [];
  // A box heavy enough not to move during the positive phase, so the impulse is the law's at 20 m.
  const { box, blast, world } = make({ mass: 1e4, breakables: { applyImpact: (_p, j) => loads.push(j) } });
  // Read it once the negative phase is over (0.15 s), before a body this slow falls asleep.
  world.advance(10);
  const energy = freeAirEquivalent(energyBudget(chargeEnergy(1), 0));
  const point = blastAt(energy, 20, {}, true);
  // The box's face toward the charge is 4 m by 4 m and clears in 4 S / ((1 + S/G) c0) = 11.8 ms, after the positive phase:
  // it keeps the whole reflected excess. The side-on pressure (positive and negative) reaches the back face a transit time
  // later and cancels the front's by the end; the drag stays.
  const cr = reflectionCoefficient(point.overpressure, 0);
  const expected = 16 * ((cr - 1) * point.impulse + dragImpulseSoFar(point, Infinity));
  assert.ok(point.duration < 8 / (2 * Math.sqrt(1.4 * 287.05 * 288.15)));
  const v = box.linearVelocity;
  assert.ok(Math.abs(v[0] * 1e4 - expected) < 1e-4 * expected, `box ${v[0] * 1e4} N s against ${expected}`);
  assert.ok(Math.abs(v[1]) < 1e-9 && Math.abs(v[2]) < 1e-9);
  assert.ok(Math.abs(blast.counts.impulse - expected) < 1e-4 * expected);
  assert.ok(blast.counts.loads >= 1);
  const pushed = loads.reduce((a, j) => a + j[0], 0);
  // The breakable target took each step's impulse on the box as it went: together the box's momentum.
  assert.ok(
    Math.abs(pushed - v[0] * 1e4) < 1e-4 * expected,
    `the breakable target took ${pushed} against ${v[0] * 1e4}`,
  );
  // The overpressure at a point: zero before the shock, the Friedlander value after.
  const at = [0, 0, 30];
  const p30 = blastAt(energy, 30, {}, true);
  assert.equal(blast.pressureAt(at, 0.05 + p30.arrival * 0.99), 0);
  const t = 0.05 + p30.arrival + 0.3 * p30.duration;
  assert.ok(Math.abs(blast.pressureAt(at, t) - overpressureAt(p30, 0.3 * p30.duration)) < 1e-9 * p30.overpressure);
});

test('a light box that moves away during the pulse gets the whole impulse once: its front is never counted twice', () => {
  // 400 kg behind the 16 m^2 face: it moves off at about 0.7 m/s.
  const { box, world } = make({ mass: 400 });
  world.advance(60);
  const energy = freeAirEquivalent(energyBudget(chargeEnergy(1), 0));
  const point = blastAt(energy, 20, {}, true);
  const full =
    16 * ((reflectionCoefficient(point.overpressure, 0) - 1) * point.impulse + dragImpulseSoFar(point, Infinity));
  const got = box.linearVelocity[0] * 400;
  // Counted once: a front counted twice would take nearly twice the impulse. Receding during the pulse it takes a little
  // less than a fixed box would (the drag falls with the relative wind, and it meets the wave later), never more.
  assert.ok(got < full && got > 0.9 * full, `${got} against ${full}`);
});

test("an air burst's Mach stem pushes a low box along the ground; above the triple point the box meets the waves from above and below", () => {
  // 1 kg of TNT 1.59 W^(1/3) up; boxes 6 W^(1/3) away, below and above the triple point (0.97 W^(1/3) there).
  const scale = Math.cbrt(chargeEnergy(1) / 4.184e6);
  const run = (y) => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
    const box = physics.addBody(null, {
      position: [6 * scale, y, 0],
      colliders: { shape: 'box', halfExtents: [0.1, 0.1, 0.1], mass: 50 },
    });
    const source = new ExplosionSolver('charge');
    const blast = new BlastSolver(source.explosionsField);
    new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
      .add(new RigidSolver(), { physics })
      .add(source, { charges: [{ position: [0, 1.59 * scale, 0], time: 0.05, mass: 1 }] })
      .add(blast, { physics, groundHeight: 0 })
      .couple(['blast', 'rigid'], 'staggered')
      .advance(12);
    return box.linearVelocity;
  };
  const low = run(0.3 * scale),
    high = run(2.5 * scale);
  assert.ok(low[0] > 0 && Math.abs(low[1]) < 1e-6 * low[0], `the stem's push is along the ground: ${low}`);
  assert.ok(Math.abs(high[1]) > 0.05 * Math.abs(high[0]), `above the stem the push has a vertical part: ${high}`);
});

test('the blast steps the same at 24, 30 and 60 frames a second, and a snapshot re-runs it bit for bit', () => {
  frameRateIndependent((rate) => make({ rate }).world, { seconds: 1 });
  seekEqualsContinuous(() => make({ rate: { num: 24, den: 1 } }).world);
});

test('a blast solver needs the explosions field and the Physics, and says so', () => {
  const coded = (error) => error?.code === 'unsupported' && error.message.includes('errors#explosives');
  assert.throws(() => new BlastSolver({ name: 'x', kind: 'particleSet' }), coded);
  const source = new ExplosionSolver('c2');
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(source, { charges: [charge] });
  assert.throws(() => world.add(new BlastSolver(source.explosionsField, 'b2'), {}), coded);
});
