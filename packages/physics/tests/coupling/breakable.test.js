// Breakable objects in a world (BREAK-01 through the framework): a striker solver's impacts field breaks a crate through
// BreakableSolver, which publishes the fragments as a field the striker reads back; the impact's momentum, delivered by
// the striker through bodyImpulses, is counted once; the same shot at any frame rate and through a snapshot; and the
// explosives' direct call (BlastSolver's `breakables`) conserves momentum when it is given the solver.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hostMath } from '../../../../scripts/check-pinned-math.mjs';
import {
  BreakableSolver,
  BreakableWorld,
  FRAGMENT_LAYOUT,
  FRAGMENT_WORDS,
  IMPACT_LAYOUT,
  IMPACT_WORDS,
  impactsField,
} from '../../dist/breakable.js';
import { BlastSolver, ExplosionSolver } from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { BODIES_FIELD, BODY_IMPULSES_FIELD, IMPULSE_WORDS, PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { effectBothWays, frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];

/** A test writer: at tick `at` it strikes body row `row` at `point` with impulse `j` (N s, along x) and energy `energy`. */
class Striker {
  constructor(shots, fragmentsField, rows = 4) {
    this.shots = shots;
    this.fragmentsField = fragmentsField;
    this.rows = rows;
    this.field = impactsField('striker');
    this.seen = 0;
  }
  describe() {
    return {
      id: 'striker',
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: this.field, access: 'write' },
        { field: BODIES_FIELD, access: 'read' },
        { field: BODY_IMPULSES_FIELD, access: 'accumulate' },
        { field: this.fragmentsField, access: 'read', optional: true },
      ],
    };
  }
  init(host) {
    this.host = host;
    this.ring = host.allocate('ring', this.rows * IMPACT_WORDS * 8, 'f64', IMPACT_LAYOUT);
    this.impulses = host.allocate('impulses', host.bodyRows() * IMPULSE_WORDS * 8, 'f64', 1);
    this.serial = host.allocate('serial', 8, 'f64', 1);
  }
  words(region) {
    return new Float64Array(this.host.memory.buffer, region.byteOffset, region.byteLength / 8);
  }
  step(context) {
    const impulses = this.words(this.impulses);
    impulses.fill(0);
    for (const shot of this.shots) {
      if (shot.at !== context.tick) continue;
      const serial = ++this.words(this.serial)[0];
      this.words(this.ring).set(
        [...shot.point, 1, 0, 0, shot.j, shot.energy ?? -1, shot.area ?? 0, shot.row, context.tick / 60, serial],
        ((serial - 1) % this.rows) * IMPACT_WORDS,
      );
      // The momentum is the writer's: through the body's centre here, so it turns nothing.
      if (shot.deliver !== false) impulses[shot.row * IMPULSE_WORDS] += shot.j;
    }
    const port = context.inputs.get(this.fragmentsField.name);
    this.seen = 0;
    if (port) {
      assert.equal(port.region.layout, FRAGMENT_LAYOUT);
      const rows = new Float64Array(this.host.memory.buffer, port.region.byteOffset, port.region.byteLength / 8);
      for (let o = 0; o < rows.length && rows[o] > 0; o += FRAGMENT_WORDS) this.seen++;
    }
  }
  exportPorts(tick) {
    return [
      { field: this.field.name, region: this.ring, tick, cell: [0, 0, 0] },
      { field: BODY_IMPULSES_FIELD.name, region: this.impulses, tick, cell: [0, 0, 0] },
    ];
  }
  importPorts() {}
  stateRegions() {
    return [this.ring, this.impulses, this.serial];
  }
  extraState() {
    return [];
  }
}

function make({ rate = { num: 60, den: 1 }, shots = [], crate = {}, preBreak = false, rows } = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const breakables = new BreakableWorld(physics);
  const body = breakables.add(null, {
    size: [1, 1, 1],
    density: 1000,
    cellCount: 12,
    seed: 5,
    bondStrength: 40,
    ...crate,
  });
  const solver = new BreakableSolver([impactsField('striker')]);
  const row = body.body.row;
  const striker = new Striker(
    shots.map((shot) => ({ row, ...shot })),
    solver.fragmentsField,
    rows,
  );
  if (preBreak) body.applyImpact([-0.5, 0, 0], [5000, 0, 0], 2);
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(striker)
    .add(solver, { breakables })
    .couple(['striker', 'rigid', 'breakable'], 'staggered');
  const made = { physics, breakables, body, solver, striker, world };
  world.made = made;
  return made;
}

/** The linear momentum of every piece of `body`, kg m/s. */
function momentum(body) {
  const p = [0, 0, 0];
  for (const piece of body.bodies) {
    const v = piece.linearVelocity;
    for (let k = 0; k < 3; k++) p[k] += piece.mass * v[k];
  }
  return p;
}

// An area whose radius (2 m) covers the crate, so every bond is loaded.
const HIT = { at: 6, point: [-0.5, 0, 0], j: 5000, energy: 12500, area: 4 * Math.PI };

test('an impact row breaks the crate, the fragments field lists the pieces, and the momentum is counted once', () => {
  const { breakables, body, solver, striker, world } = make({ shots: [HIT] });
  world.advance(5);
  assert.ok(!body.broken);
  assert.deepEqual(solver.counts, { impacts: 0, fragments: 0 });
  world.advance(30);
  assert.ok(body.broken, 'the crate broke');
  assert.equal(solver.counts.impacts, 1);
  assert.ok(solver.counts.fragments >= 2);
  // The fragments field: the live debris in id order, each row the body's own numbers.
  const rows = solver.fragmentRows();
  assert.equal(rows.length, breakables.debrisCount * FRAGMENT_WORDS, 'a zero id ends the list');
  const debris = [...breakables.debris].sort((a, b) => a.id - b.id);
  assert.ok(debris.length >= 2);
  let mass = 0;
  for (let k = 0; k < debris.length; k++) {
    const o = k * FRAGMENT_WORDS,
      f = debris[k];
    assert.equal(rows[o], f.id);
    assert.equal(rows[o + 1], body.id);
    assert.equal(rows[o + 2], f.body.row);
    assert.equal(rows[o + 3], f.mass);
    assert.equal(rows[o + 13], f.volume);
    assert.ok(rows[o + 14] > 0);
    mass += f.mass;
  }
  assert.equal(striker.seen, debris.length, 'the striker read the fragments back');
  // Momentum: the striker gave 5000 N s through bodyImpulses and the break added none. The pieces' masses come from
  // their own volumes (f32 in the kernel), so the sum holds to f32 rounding of each of up to 12 pieces: 12 * 2^-23.
  const p = momentum(body);
  assert.ok(Math.abs(p[0] - 5000) <= 5000 * 12 * 2 ** -23, `momentum ${p[0]} against 5000`);
  assert.ok(Math.abs(p[1]) <= 5000 * 12 * 2 ** -23 && Math.abs(p[2]) <= 5000 * 12 * 2 ** -23);
  assert.ok(Math.abs(mass - 1000) <= 1000 * 12 * 2 ** -23 || debris.length < body.bodies.length);
});

test('the energy tier reads the energy word; a row for another body row leaves the crate whole', () => {
  // Marble (Tavares 2022): a 0.1 m cube's median fracture energy is far under 1 kJ/kg, so 2.7 kg taking 30 kJ breaks.
  const crate = { size: [0.1, 0.1, 0.1], density: 2700, criterion: 'energy', fracture: 'marble', cellCount: 12 };
  const hit = { at: 6, point: [-0.05, 0, 0], j: 0, energy: 30000, deliver: false };
  const broke = make({ shots: [hit], crate });
  broke.world.advance(30);
  assert.ok(broke.body.broken, 'energy alone breaks the energy-tier crate');
  const missed = make({ shots: [{ ...hit, row: 999 }], crate });
  missed.world.advance(30);
  assert.ok(!missed.body.broken);
  assert.equal(missed.solver.counts.impacts, 1);
});

test('effect both ways: an impact reaches the breakables, and a break reaches the striker through the fragments field', () => {
  effectBothWays(
    (side) => make({ shots: side === 0 ? [HIT] : [], preBreak: side === 1 }).world,
    (world, side) => (side === 0 ? world.made.breakables.debrisCount : world.made.striker.seen),
  );
});

test('the same shot at 24, 30 and 60 frames a second, and through a snapshot and a seek', () => {
  frameRateIndependent((rate) => make({ rate, shots: [HIT] }).world);
  seekEqualsContinuous(() => make({ rate: { num: 24, den: 1 }, shots: [HIT] }).world);
});

test('a ring the writer laps before its rows are taken is refused, naming the fix', () => {
  // Three impacts in one tick into a ring of two rows.
  const { world } = make({ shots: [HIT, HIT, HIT].map((shot) => ({ ...shot, j: 1 })), rows: 2 });
  assert.throws(
    () => world.advance(30),
    (error) => error.code === 'state' && /lost rows.*longer ring/.test(error.message),
  );
});

test("the explosives' direct call: a blast given the solver as its breakables adds its impulse once (regression)", () => {
  const run = (target) => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
    const breakables = new BreakableWorld(physics);
    const body = breakables.add(null, {
      size: [1, 4, 4],
      position: [20, 0, 0],
      density: 100,
      cellCount: 12,
      seed: 5,
      bondStrength: 1,
    });
    const solver = new BreakableSolver();
    const source = new ExplosionSolver('charge');
    const blast = new BlastSolver(source.explosionsField);
    const given = [0, 0, 0];
    const taker = target === 'solver' ? solver : breakables;
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
      .add(new RigidSolver(), { physics })
      // 30 kg, so at 20 m (Z 6.4) the positive phase outweighs the charted negative one and the panel is pushed away.
      .add(source, { charges: [{ position: [0, 0, 0], time: 0.05, mass: 30 }] })
      .add(blast, {
        physics,
        breakables: {
          applyImpact(point, j, radius) {
            for (let k = 0; k < 3; k++) given[k] += j[k];
            taker.applyImpact(point, j, radius);
          },
        },
      })
      .add(solver, { breakables })
      .couple(['blast', 'rigid'], 'staggered');
    world.advance(20);
    return { body, given, p: momentum(body) };
  };
  const { body, given, p } = run('solver');
  assert.ok(body.broken, 'the blast broke the panel');
  assert.ok(given[0] > 0);
  // What the blast put into bodyImpulses is what the pieces carry: f32 rounding of up to 12 pieces over 20 steps.
  const bound = given[0] * 12 * 20 * 2 ** -23;
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(p[k] - given[k]) <= bound, `axis ${k}: ${p[k]} against ${given[k]}`);
});

test('an explosive that pushes the body itself refuses the BreakableWorld as its breakables, which would push it twice (KB-BREAK-BLASTTWICE1, regression)', () => {
  const made = () => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
    const breakables = new BreakableWorld(physics);
    breakables.add(null, { size: [1, 4, 4], position: [20, 0, 0], density: 100, cellCount: 12, seed: 5 });
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero }).add(new RigidSolver(), { physics });
    return { physics, breakables, world };
  };
  const charges = [{ position: [0, 0, 0], time: 0.05, mass: 1 }];
  const twice = (error) =>
    error.code === 'unsupported' && /BreakableWorld.*pushes.*BreakableSolver/.test(error.message);
  // The blast always delivers its loads through bodyImpulses.
  {
    const { physics, breakables, world } = made();
    const source = new ExplosionSolver('charge');
    world.add(source, { charges });
    assert.throws(() => world.add(new BlastSolver(source.explosionsField), { physics, breakables }), twice);
  }
  // Fragment hits push their bodies through bodyImpulses with carriers only; without them the world's push is the one.
  {
    const { physics, breakables, world } = made();
    assert.throws(
      () => world.add(new ExplosionSolver('charge', { carriers: true }), { charges, physics, breakables }),
      twice,
    );
  }
  {
    const { physics, breakables, world } = made();
    world.add(new ExplosionSolver('charge'), { charges, physics, breakables });
  }
  // The BreakableSolver adds no momentum, so both take it.
  {
    const { physics, breakables, world } = made();
    const solver = new BreakableSolver();
    const source = new ExplosionSolver('charge', { carriers: true });
    world
      .add(source, { charges, physics, breakables: solver })
      .add(new BlastSolver(source.explosionsField), { physics, breakables: solver })
      .add(solver, { breakables });
  }
});

test("the solver's state is computed with pinned maths: an impact's impulse and direction are the same on every host (regression)", () => {
  // applyImpact once took the impulse's size from the host's Math.hypot, which browsers round differently.
  const source = readFileSync(new URL('../../src/breakable/solver.ts', import.meta.url), 'utf8');
  assert.deepEqual(hostMath(source), []);
});

// A break placed for film (point 7): at a time on the world's clock and a place, from the solver's state.
const PLACED = { point: [-0.5, 0, 0], direction: [1, 0, 0], impulse: 5000, area: 4 * Math.PI };

test('a placed break lands in the step that reaches its time, with a push when asked', () => {
  for (const push of [false, true]) {
    const { world, body, solver } = make();
    solver.breakAt(0.25, PLACED, { push });
    world.advance(14);
    assert.ok(!body.broken, 'whole at 14 / 60 s');
    world.advance(15);
    assert.ok(body.broken, 'broken at 0.25 s');
    assert.equal(solver.counts.impacts, 1);
    world.advance(20);
    assert.equal(solver.counts.impacts, 1, 'it lands once');
    const p = momentum(body);
    // Without the push nothing moves; with it the pieces carry three quarters of the impulse (f32 in the kernel).
    const want = push ? 3750 : 0;
    assert.ok(Math.abs(p[0] - want) <= 3750 * 12 * 2 ** -23 && Math.abs(p[1]) + Math.abs(p[2]) <= 1e-3, `${p}`);
  }
});

test('placed breaks replay: the same at 24, 30 and 60 frames a second, through a seek, and from a snapshot taken before they land', () => {
  const placed = (rate, time) => {
    const made = make({ rate });
    made.solver.breakAt(time, PLACED, { push: true });
    // A second one, placed first in time by its time and not by its placing, on what the first left.
    made.solver.breakAt(time + 0.5, { ...PLACED, point: [0.5, 0, 0], impulse: 200 });
    return made.world;
  };
  frameRateIndependent((rate) => placed(rate, 0.5), { seconds: 2 });
  seekEqualsContinuous(() => placed({ num: 24, den: 1 }, 0.25));
  // A snapshot taken before the break lands carries the break: restored there, the run breaks as the unbroken run did.
  const continuous = placed({ num: 60, den: 1 }, 0.25);
  continuous.advance(40);
  const seeking = placed({ num: 60, den: 1 }, 0.25);
  seeking.advance(5);
  const saved = seeking.takeSnapshot();
  seeking.advance(10);
  seeking.restoreSnapshot(saved.bytes);
  assert.equal(seeking.hash(), saved.hash);
  seeking.advance(40);
  assert.ok(seeking.made.body.broken);
  assert.equal(seeking.hash(), continuous.hash(), 'the placed break replays from the snapshot');
});

test('a placed break out of range is refused, naming the fix', () => {
  const { solver } = make();
  const refused = (run, pattern) =>
    assert.throws(run, (error) => error.code === 'unsupported' && pattern.test(error.message));
  for (const bad of [-1, Number.NaN, Infinity]) {
    refused(() => solver.breakAt(bad, PLACED), /time of 0 s or more/);
    refused(() => solver.breakAt(1, { ...PLACED, impulse: bad }), /impulse or an energy above 0/);
    refused(() => solver.breakAt(1, { ...PLACED, area: bad }), /area of 0 or more/);
  }
  refused(() => solver.breakAt(1, { ...PLACED, point: [0, Number.NaN, 0] }), /finite point/);
  refused(() => solver.breakAt(1, { ...PLACED, impulse: 0 }), /impulse or an energy above 0/);
  refused(
    () => solver.breakAt(1, { ...PLACED, direction: undefined }, { push: true }),
    /needs a direction and an impulse/,
  );
  refused(() => solver.breakAt(1, { ...PLACED, bodyRow: 0 }, { push: true }), /leave bodyRow out/);
  // More than the region's first rows: it grows.
  for (let k = 0; k < 20; k++) solver.breakAt(100 + k, PLACED);
});
