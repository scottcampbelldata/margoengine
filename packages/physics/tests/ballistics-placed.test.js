// BREAK-05 point 7, placed strikes: `fireAt` fires a shot at a placed world time, to the step's fraction, and
// `strikeAt` lays it by `aim` so it strikes a placed target at a placed time; both the same bits through a snapshot,
// a seek and the Rust kernel.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BallisticsSolver,
  FLIGHT_WORDS,
  M855_M4,
  OAK,
  ROUND_SHOT,
  SHOT_WORDS,
  STRIKE_WORDS,
  disperse,
  flightModel,
  stepFlight,
} from '../dist/ballistics.js';
import { loadBallisticsKernel } from '../dist/ballistics-kernel.js';
import { Physics } from '../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';
import { seekEqualsContinuous } from './coupling/harness.js';

await Physics.load();
// A 12-pounder round shot (Ordnance Manual 1861: 12.3 lb, 4.52 in).
const BALL = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254, drag: ROUND_SHOT };
const rate = { num: 60, den: 1 };
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return 'none';
};
const row = (solver, n = 0) => Array.from(solver.shotRows().subarray(n * SHOT_WORDS, (n + 1) * SHOT_WORDS));

/** A fixed oak wall 1 m thick whose near face is x = `face`, and a solver that records its strikes. */
function wallWorld(face = 100, kernel) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 });
  const wall = physics.addBody(null, {
    type: 'fixed',
    position: [face + 0.5, 3, 0],
    colliders: { shape: 'box', halfExtents: [0.5, 3, 3] },
  });
  const solver = new BallisticsSolver('ballistics', {
    shots: [BALL],
    bodies: true,
    impacts: 16,
    strikes: 16,
    ...(kernel ? { kernel } : {}),
  });
  const world = new PhysicsWorld({ rate })
    .add(new RigidSolver(), { physics })
    .add(solver, { physics, targets: [{ body: { row: wall.row }, medium: OAK }] })
    .couple(['ballistics', 'rigid'], 'staggered');
  world.made = { solver };
  return world;
}

test('a placed strike lands where and when it was placed, to the aim and the flight step', () => {
  const world = wallWorld(),
    { solver } = world.made,
    placed = solver.strikeAt(0, [0, 1.5, 0], [100, 1.5, 0], 1, 450);
  assert.equal(placed.serial, 1);
  assert.ok(Math.abs(placed.fires - (1 - placed.aim.time)) < 1e-15 && placed.fires > 0.7, `fires at ${placed.fires} s`);
  assert.equal(row(solver)[9], 4, 'it waits');
  world.advance(70);
  assert.equal(solver.strikesRecorded, 1);
  const r = solver.strikeRecords().subarray(0, STRIKE_WORDS);
  // The aim passes within its 0.01 m of the target; the flight it is fired into steps from another start, which
  // moves it by the Runge-Kutta error of a step (a micrometre here), and the time by that over the speed.
  const miss = Math.hypot(r[3] - 100, r[4] - 1.5, r[5]);
  assert.ok(miss < 0.01 + 1e-5, `struck ${miss} m from the target`);
  assert.ok(Math.abs(r[19] - 1) < (0.01 + 1e-5) / r[12], `struck at ${r[19]} s`);
  // A dispersed placed round leaves as disperse turns the aim, round n of the seed.
  const spread = solver.strikeAt(0, [0, 1.5, 0], [100, 1.5, 0], 3, 450, { dispersion: M855_M4, seed: 3, round: 5 });
  const out = row(solver, 1);
  assert.equal(out[0], spread.serial);
  assert.deepEqual(out.slice(5, 8), disperse(spread.aim.velocity, M855_M4, 3, 5));
});

test('a shot fired at a placed time flies the part of its step after it, bit for bit', () => {
  const air = {};
  const make = () => {
    const solver = new BallisticsSolver('ballistics', { shots: [BALL], ground: 0 });
    const world = new PhysicsWorld({ rate }).add(solver, undefined);
    return { world, solver };
  };
  // At a step's start it is the shot fired between the steps.
  const a = make(),
    b = make();
  a.world.advance(30);
  a.solver.fire(0, [0, 2, 0], [400, 20, 0]);
  b.solver.fireAt(0, [0, 2, 0], [400, 20, 0], 0.5);
  a.world.advance(40);
  b.world.advance(40);
  assert.deepEqual(row(b.solver), row(a.solver));
  // Inside a step: the flight law over the rest of that step from the muzzle, then whole steps.
  const c = make(),
    at = 0.5 + 0.3 / 60;
  c.solver.fireAt(0, [0, 2, 0], [400, 20, 0], at);
  c.world.advance(30);
  assert.equal(row(c.solver)[9], 4, 'not yet: its time is inside the next step');
  c.world.advance(31);
  const state = new Float64Array(FLIGHT_WORDS);
  state.set([0, 2, 0, 400, 20, 0, 0, 0]);
  stepFlight(flightModel(BALL, air), state, 0.5 + 1 / 60 - at);
  assert.deepEqual(row(c.solver).slice(2, 9), Array.from(state.subarray(0, 7)));
  // A placed time the world has passed, or no time, is refused; a waiting shot can be removed.
  assert.equal(
    code(() => c.solver.fireAt(0, [0, 2, 0], [1, 0, 0], 0.4)),
    'state',
  );
  assert.equal(
    code(() => c.solver.fireAt(0, [0, 2, 0], [1, 0, 0], Number.NaN)),
    'unsupported',
  );
  const waiting = c.solver.fireAt(0, [0, 2, 0], [1, 0, 0], 9);
  assert.equal(c.solver.remove(waiting), true);
  assert.equal(
    code(() => c.solver.strikeAt(0, [0, 1.5, 0], [100, 1.5, 0], 0.6, 450)),
    'state',
    'it would fire before now',
  );
});

test('a placed strike is the same through a snapshot and a seek, and on the Rust kernel', async () => {
  seekEqualsContinuous(() => {
    const world = wallWorld(40);
    world.made.solver.strikeAt(0, [0, 1.5, 0], [40, 1.5, 0], 0.6, 450);
    return world;
  });
  using kernel = await loadBallisticsKernel({ threads: 1 });
  const plain = wallWorld(40),
    fast = wallWorld(40, kernel);
  for (const world of [plain, fast]) {
    world.made.solver.fire(0, [0, 1.5, 1], [450, 0, 0]);
    world.made.solver.strikeAt(0, [0, 1.5, 0], [40, 1.5, 0], 0.6, 450);
    world.advance(48);
  }
  assert.deepEqual(row(fast.made.solver, 1), row(plain.made.solver, 1));
  assert.deepEqual(Array.from(fast.made.solver.strikeRecords()), Array.from(plain.made.solver.strikeRecords()));
  assert.equal(plain.made.solver.strikesRecorded, 2);
});
