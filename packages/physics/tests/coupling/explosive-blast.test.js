// The blast in a world (FIRE-04 reading FIRE-05): a charge in the ExplosionSolver's explosions field loads a rigid box with
// the reflected positive-phase impulse over its face, at any frame rate and through a snapshot, and gives the overpressure
// at a point for sound and camera shake.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlastSolver,
  blastAt,
  chargeEnergy,
  faceImpulse,
  faceWave,
  ExplosionSolver,
  energyBudget,
  freeAirEquivalent,
  GROUND_LOAD_WORDS,
  groundLoad,
  overpressureAt,
} from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];
const charge = { position: [0, 0, 0], time: 0.05, mass: 1 };

function make({ rate = { num: 60, den: 1 }, breakables, mass = 100, distance = 20 } = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const box = physics.addBody(null, {
    position: [distance, 0, 0],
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

test('a box loads on its faces as face-load.ts loads each: the front reflected, the back side-on, the sides cancelling', () => {
  const loads = [];
  // A box heavy enough not to move during the positive phase, so the impulse is the law's at 20 m.
  const { box, blast, world } = make({ mass: 1e4, breakables: { applyImpact: (_p, j) => loads.push(j) } });
  // Read it once the negative phase is over (0.15 s), before a body this slow falls asleep.
  world.advance(10);
  const energy = freeAirEquivalent(energyBudget(chargeEnergy(1), 0));
  // Its faces as face-load.ts takes them on their own: the 4 m by 4 m front at 19.5 m (the reflected pulse, both phases,
  // relieved by the rarefactions from its sides and top), the back at 20.5 m with the side-on pulse and UFC's drag; the
  // sides push across and cancel. At Z 16 the front's relieved push and the back's nearly cancel, the net a few percent of
  // either (Rigby 2014 measured a whole wall's net impulse turning negative near Z 15), so the box's momentum is held to
  // the faces' own impulses: a thousandth of the larger of them.
  const ambient = 101325,
    c0 = Math.sqrt(1.4 * 287.05 * 288.15);
  const front = faceWave(blastAt(energy, 19.5, {}, true), 1, 2, 4, 0, ambient, c0);
  const back = faceWave(blastAt(energy, 20.5, {}, true), -1, 2, 4, 0, ambient, c0);
  const expected = 16 * (faceImpulse(front, 10) - faceImpulse(back, 10)),
    scale = 16 * Math.max(Math.abs(faceImpulse(front, 10)), Math.abs(faceImpulse(back, 10)));
  const v = box.linearVelocity;
  assert.ok(Math.abs(v[0] * 1e4 - expected) < 1e-3 * scale, `box ${v[0] * 1e4} N s against ${expected}`);
  assert.ok(Math.abs(v[1]) < 1e-9 && Math.abs(v[2]) < 1e-9);
  assert.ok(blast.counts.loads >= 1);
  const pushed = loads.reduce((a, j) => a + j[0], 0);
  // The breakable target took each step's impulse on the box as it went: together the box's momentum.
  assert.ok(Math.abs(pushed - v[0] * 1e4) < 1e-4 * scale, `the breakable target took ${pushed} against ${v[0] * 1e4}`);
  // The overpressure at a point: zero before the shock, the Friedlander value after.
  const at = [0, 0, 30];
  const p30 = blastAt(energy, 30, {}, true);
  assert.equal(blast.pressureAt(at, 0.05 + p30.arrival * 0.99), 0);
  const t = 0.05 + p30.arrival + 0.3 * p30.duration;
  assert.ok(Math.abs(blast.pressureAt(at, t) - overpressureAt(p30, 0.3 * p30.duration)) < 1e-9 * p30.overpressure);
});

test('a light box that moves away during the pulse gets the whole impulse once: its front is never counted twice', () => {
  // 400 kg behind the 16 m^2 face, 10 m off (at 20 m its relieved front and its back nearly cancel, leaving too little to
  // tell once from twice): it moves during the pulse.
  const { box, world } = make({ mass: 400, distance: 10 });
  world.advance(60);
  const energy = freeAirEquivalent(energyBudget(chargeEnergy(1), 0));
  const ambient = 101325,
    c0 = Math.sqrt(1.4 * 287.05 * 288.15);
  const front = faceWave(blastAt(energy, 9.5, {}, true), 1, 2, 4, 0, ambient, c0);
  const back = faceWave(blastAt(energy, 10.5, {}, true), -1, 2, 4, 0, ambient, c0);
  const fixed = 16 * (faceImpulse(front, 10) - faceImpulse(back, 10));
  const got = box.linearVelocity[0] * 400;
  // Counted once: a front counted twice would take nearly twice the impulse. Moving during the pulse it meets the waves a
  // little later and the wind a little weaker than a fixed box does: within 10 % of it, never twice.
  assert.ok(Math.abs(got - fixed) < 0.1 * Math.abs(fixed), `${got} against ${fixed}`);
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

test('the blast publishes its load over the ground once a charge goes off, as groundLoad gives it, and seeks it', () => {
  const grid = { origin: [-50, -50], cell: 10, columns: 10, rows: 10 },
    height = (x, z) => 0.01 * x - 0.02 * z;
  const build = () => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
    const source = new ExplosionSolver('charge');
    const blast = new BlastSolver(source.explosionsField, 'blast', { ground: { grid, height } });
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
      .add(new RigidSolver(), { physics })
      .add(source, { charges: [charge] })
      .add(blast, { physics })
      .couple(['blast', 'rigid'], 'staggered');
    return { world, blast };
  };
  const { world, blast } = build();
  // Before the charge: nothing over the ground.
  world.advance(1);
  assert.deepEqual(blast.groundLoadAt(5, 5), [0, 0, 0, -1, 0, 0, 0]);
  world.advance(5);
  // After: each cell as groundLoad gives it from the explosions row.
  const budget = energyBudget(chargeEnergy(1), 0),
    expected = groundLoad(
      [{ position: charge.position, time: charge.time, air: budget.air, ground: budget.ground }],
      grid,
      height,
    );
  for (const [x, z] of [
    [5, 5],
    [-45, 35],
    [25, -15],
  ]) {
    const c = Math.floor((x + 50) / 10) + 10 * Math.floor((z + 50) / 10);
    assert.deepEqual(
      blast.groundLoadAt(x, z),
      Array.from(expected.subarray(c * GROUND_LOAD_WORDS, (c + 1) * GROUND_LOAD_WORDS)),
    );
  }
  assert.ok(blast.groundLoadAt(5, 5)[1] > 0 && blast.groundLoadAt(5, 5)[3] > charge.time);
  assert.equal(blast.groundLoadAt(60, 0), null);
  assert.ok(blast.describe().fields.some((f) => f.field.name === 'blast:ground-load' && f.access === 'write'));
  // A blast without a grid has none, and a bad grid is refused at once.
  assert.throws(() => make().blast.groundLoadAt(0, 0), /ground/);
  assert.throws(
    () => new BlastSolver(new ExplosionSolver('c').explosionsField, 'b', { ground: { grid: { ...grid, cell: 0 } } }),
    /grid/,
  );
  seekEqualsContinuous(() => build().world, { frames: 12, at: 2, cap: 100000 });
});
