// Exterior ballistics in a world (BREAK-04 through the framework): BallisticsSolver flies point masses by the flight law,
// reads ATMO-01's wind from the BoundaryLayerSolver's samples field, takes a shot from FIRE-05's gun, and gives a
// kernel body with continuous collision (DYN-01) the air's drag through bodyImpulses, reading its state back from
// `bodies`. The same shots at any frame rate and through a snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundaryLayerWind } from '@margoengine/weather/boundary-layer';
import {
  BallisticsSolver,
  FLIGHT_WORDS,
  ROUND_SHOT,
  SHOT_LAYOUT,
  SHOT_WORDS,
  airDrag,
  flightModel,
  machTable,
  stepFlight,
} from '../../dist/ballistics.js';
import { BoundaryLayerSolver } from '../../dist/boundary-layer.js';
import { fireGun } from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';
import { effectBothWays, energyNeverRises, frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];
// A 12-pounder round shot (Ordnance Manual 1861: 12.3 lb, 4.52 in).
const BALL = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254, drag: ROUND_SHOT };
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return 'none';
};

test('a point mass in the world is the flight law, step for step, and ends at the ground', () => {
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], ground: 0 });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver);
  const serial = solver.fire(0, [0, 1.5, 0], [450, 30, 0]);
  assert.equal(serial, 1);
  world.advance(60);
  const f = flightModel(BALL),
    s = new Float64Array(FLIGHT_WORDS);
  s.set([0, 1.5, 0, 450, 30, 0, 0]);
  let path = 0;
  for (let i = 0; i < 60; i++) {
    const before = [s[0], s[1], s[2]];
    stepFlight(f, s, 1 / 60);
    path += Math.hypot(s[0] - before[0], s[1] - before[1], s[2] - before[2]);
  }
  const row = solver.shotRows().slice(0, SHOT_WORDS);
  assert.deepEqual([...row.subarray(2, 9)], [...s.subarray(0, 7)], 'position, velocity and time of flight');
  assert.equal(row[15], 0, 'a point mass has no spin');
  assert.deepEqual([row[0], row[1], row[9], row[10]], [1, 0, 1, -1]);
  assert.ok(Math.abs(row[11] - path) < 1e-9 * path, 'path length');
  assert.ok(solver.work >= 1, 'work is counted');
  // It comes down: ended on the ground, between the last point above it and the first below.
  world.advance(60 * 12);
  const down = solver.shotRows().slice(0, SHOT_WORDS);
  assert.equal(down[9], 2);
  assert.equal(down[3], 0);
  assert.ok(down[2] > 1000 && down[2] < 2500, `range ${down[2].toFixed(0)} m`);
  // Its row is free again, and the serial goes on.
  assert.equal(solver.fire(0, [0, 1, 0], [1, 0, 0]), 2);
  assert.equal(solver.shotRows()[0], 2);
  assert.equal(solver.shotsField.name, 'ballistics:shots');
  assert.equal(SHOT_LAYOUT, 3);
});

test('a spinning shot in the world is the modified point mass, step for step, its spin in word 15', () => {
  const bullet = {
    mass: 0.01,
    diameter: 0.0078,
    spin: {
      twist: -0.25,
      axialInertia: 7e-8,
      lift: machTable('C_La', [0], [2.3]),
      overturning: machTable('C_Ma', [0], [2.9]),
      spinDamping: machTable('C_lp', [0], [-0.012]),
    },
  };
  const solver = new BallisticsSolver('ballistics', { shots: [bullet], ground: 0 });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver);
  solver.fire(0, [0, 1.5, 0], [800, 10, 0]);
  const p0 = ((2 * Math.PI) / -0.25) * Math.sqrt(800 * 800 + 10 * 10);
  assert.equal(solver.shotRows()[15], p0, 'fired with the spin its twist gives');
  world.advance(60);
  const f = flightModel(bullet),
    s = new Float64Array(FLIGHT_WORDS);
  s.set([0, 1.5, 0, 800, 10, 0, 0, p0]);
  for (let i = 0; i < 60; i++) stepFlight(f, s, 1 / 60);
  const row = solver.shotRows().slice(0, SHOT_WORDS);
  assert.deepEqual([...row.subarray(2, 9), row[15]], [...s], 'position, velocity, time and spin');
  // A left-hand twist drifts left (-z, seen along +x), and the air has taken some of its spin.
  assert.ok(row[4] < 0 && row[15] > p0 && row[15] < 0, `z ${row[4]} spin ${row[15]}`);
});

test("ATMO-01's wind reaches the shot through the samples field, and the shot is the flight law in that wind", async () => {
  const run = async (windy) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero, memory: worldMemory(false) });
    const wind = await BoundaryLayerSolver.load();
    // The wind blows along +x; the shot flies along +z, level at the height of a row of samples, with no gravity.
    const profile = new BoundaryLayerWind({ speed: windy ? 12 : 1e-9, roughness: 0.03, turbulence: false });
    const grid = { cells: [2, 3, 2], origin: [-10, 5, 0], spacing: [20, 5, 400] };
    world.add(wind, { profile: profile.profile, grid });
    const solver = new BallisticsSolver('ballistics', {
      shots: [BALL],
      air: { gravity: zero },
      wind: { field: wind.sampleField, ...grid },
    });
    world.add(solver);
    solver.fire(0, [0, 10, 0], [0, 0, 300]);
    world.advance(60);
    const at = wind.sample(0, 10, 0, 0).velocity;
    const row = solver.shotRows().slice(0, SHOT_WORDS);
    wind[Symbol.dispose]();
    return { row, at };
  };
  const calm = await run(false),
    windy = await run(true);
  assert.ok(windy.at[0] > 5, `the profile's wind at 10 m is ${windy.at[0]} m/s`);
  // The same shot by the flight law in that one wind vector: the samples at its height carry it exactly.
  const f = flightModel(BALL, { gravity: zero, wind: [windy.at[0], windy.at[1], windy.at[2]] }),
    s = new Float64Array(FLIGHT_WORDS);
  s.set([0, 10, 0, 0, 0, 300, 0]);
  for (let i = 0; i < 60; i++) stepFlight(f, s, 1 / 60);
  for (let k = 0; k < 6; k++)
    assert.ok(
      Math.abs(windy.row[2 + k] - s[k]) <= 1e-9 * Math.max(1, Math.abs(s[k])),
      `word ${k}: ${windy.row[2 + k]} vs ${s[k]}`,
    );
  // Downwind of the calm shot by McCoy's lag rule, W (T - X / u0), within 2% (the rule is for a flat fire).
  const drift = windy.row[2] - calm.row[2],
    lag = windy.at[0] * (1 - windy.row[4] / 300);
  assert.ok(drift > 0 && Math.abs(drift / lag - 1) < 0.02, `drift ${drift} m against the lag rule's ${lag} m`);
  // A field that is not a samples field is refused.
  assert.equal(
    code(
      () =>
        new BallisticsSolver('b', {
          shots: [BALL],
          wind: { field: { name: 'x', kind: 'uniformGrid' }, cells: [1, 1, 1], origin: zero, spacing: [1, 1, 1] },
        }),
    ),
    'unsupported',
  );
});

test("FIRE-05's gun hands its shot over at the muzzle velocity it computed", () => {
  const IN = 0.0254,
    LB = 0.45359237;
  const firing = fireGun({
    bore: 6 * IN,
    travel: (6100 / (Math.PI * 9)) * IN,
    chamber: 730 * IN ** 3,
    shotMass: 100 * LB,
    charge: 13.25 * LB,
    web: 0.15 * IN,
  });
  const shell = { mass: 100 * LB, diameter: 6 * IN };
  const solver = new BallisticsSolver('ballistics', { shots: [shell] });
  new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver);
  solver.fireGun(0, firing, [1, 2, 3], [0, 3, 4], [5, 0, 0]);
  const row = solver.shotRows();
  assert.deepEqual([...row.subarray(2, 5)], [1, 2, 3]);
  const v = firing.shotVelocity;
  assert.ok(v > 600 && v < 700, `the 6-in. gun's ${v} m/s`);
  for (const [k, want] of [5, 0.6 * v, 0.8 * v].entries())
    assert.ok(Math.abs(row[5 + k] - want) < 1e-9 * v, `velocity ${k}`);
  assert.equal(
    code(() => solver.fireGun(0, { shotVelocity: 0 }, zero, [1, 0, 0])),
    'unsupported',
  );
  assert.equal(
    code(() => solver.fireGun(0, firing, zero, zero)),
    'unsupported',
  );
});

/** A world with a kernel ball flying at `speed` with continuous collision, tracked by the solver or not. */
function bodyWorld({ rate = { num: 60, den: 1 }, tracked = true, speed = 400, extra = false } = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const ball = physics.addBody(null, {
    position: [0, 50, 0],
    linearVelocity: [speed, 0, 0],
    ccd: true,
    colliders: { shape: 'sphere', radius: BALL.diameter / 2, mass: BALL.mass },
  });
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], air: { gravity: zero }, bodies: true });
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(solver)
    .couple(['ballistics', 'rigid'], 'staggered');
  if (tracked) solver.track(0, ball.row);
  if (extra) solver.fire(0, [0, 20, 0], [300, 40, 10]);
  world.made = { physics, ball, solver };
  return world;
}

test('a kernel body with continuous collision is flown by the kernel and slowed by the air, both ways', () => {
  // Solver to body: the tracked ball is slower than the untracked one. Body to solver: the shots field lists the
  // kernel's own velocity for it, so a faster ball reads faster there.
  effectBothWays(
    (side) => bodyWorld({ tracked: side !== -1, speed: side === 1 ? 500 : 400 }),
    (world, side) => (side === 0 ? world.made.ball.linearVelocity[0] : world.made.solver.shotRows()[5]),
  );
  const still = bodyWorld({ tracked: false });
  still.advance(12);
  assert.equal(still.made.ball.linearVelocity[0], 400, 'an untracked ball keeps its speed in a world with no gravity');
  // Against the flight law as a point mass: the kernel takes the drag as one impulse a step, exact for a drag
  // constant k = c / v held through the step, where the law's Runge-Kutta step follows k as the drag coefficient
  // changes with the Mach number (the ball crosses the speed of sound here). A step's error is therefore at most the
  // relative change of k across it times half that step's loss; the drag contracts errors, so their sum bounds the
  // whole. The kernel's float32 velocity adds a rounding of 2^-24 of the speed a step.
  const world = bodyWorld();
  world.advance(60);
  const { ball, solver } = world.made;
  const f = flightModel(BALL, { gravity: zero }),
    s = new Float64Array(FLIGHT_WORDS),
    out = new Float64Array(6);
  s.set([0, 50, 0, 400, 0, 0, 0]);
  let bound = 60 * 400 * 2 ** -24;
  for (let i = 0; i < 60; i++) {
    const v0 = s[3],
      k0 = airDrag(f, s, out) / v0;
    stepFlight(f, s, 1 / 60);
    bound += (Math.abs(airDrag(f, s, out) / s[3] / k0 - 1) * (v0 - s[3])) / 2;
  }
  const lost = 400 - s[3];
  assert.ok(lost > 20 && bound < 0.01 * lost, `the law takes ${lost} m/s in a second (bound ${bound})`);
  const v = ball.linearVelocity[0];
  assert.ok(Math.abs(v - s[3]) < bound, `the kernel ball at ${v} m/s, the law at ${s[3]} m/s (bound ${bound})`);
  // The field carries the body: its row, its velocity (one step behind the kernel's), its time and its path.
  const row = solver.shotRows().slice(0, SHOT_WORDS);
  assert.equal(row[10], ball.row);
  assert.ok(row[5] <= 400 && row[5] >= v, `listed velocity ${row[5]}`);
  assert.ok(
    Math.abs(row[8] - 1) < 1e-12 && row[11] > s[0] * 0.99 && row[11] < 400,
    `time ${row[8]} s, path ${row[11]} m`,
  );
  // The body is taken away: its shot ends.
  world.made.physics.removeBody(ball);
  world.advance(62);
  assert.equal(solver.shotRows()[9], 2);
  assert.equal(
    code(() => solver.track(0, -1)),
    'unsupported',
  );
  assert.equal(
    code(() => new BallisticsSolver('b', { shots: [BALL] }).track(0, 0)),
    'state',
  );
});

test('the drag only ever takes energy from a tracked body, at any speed in range', () => {
  for (const speed of [1, 30, 340, 1500]) {
    energyNeverRises(
      () => bodyWorld({ speed }),
      (world) => world.made.ball.linearVelocity.reduce((sum, v) => sum + v * v, 0),
      { frames: 30 },
    );
  }
  // The lightest shot the flight law takes, in steps five times its drag time: stopped, never turned round (the
  // share c dt / (1 + c dt) is below 1).
  const light = { mass: 0.003, diameter: 0.05 };
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const body = physics.addBody(null, {
    linearVelocity: [900, 0, 0],
    ccd: true,
    colliders: { shape: 'sphere', radius: 0.025, mass: 0.003 },
  });
  const solver = new BallisticsSolver('ballistics', { shots: [light], air: { gravity: zero }, bodies: true });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(solver)
    .couple(['ballistics', 'rigid'], 'staggered');
  solver.track(0, body.row);
  let last = 900;
  for (let frame = 1; frame <= 30; frame++) {
    world.advance(frame);
    const v = body.linearVelocity[0];
    assert.ok(v >= 0 && v <= last && Number.isFinite(v), `frame ${frame}: ${v} m/s after ${last}`);
    last = v;
  }
  assert.ok(last < 30, `it has all but stopped: ${last} m/s`);
});

test('the same shots at 24, 30 and 60 frames a second, and through a snapshot and a seek', () => {
  frameRateIndependent((rate) => bodyWorld({ rate, extra: true }));
  seekEqualsContinuous(() => bodyWorld({ rate: { num: 24, den: 1 }, extra: true }));
});

test('refusals name the fix: bad options, bad shots, a full field, a solver outside a world', () => {
  for (const options of [
    { shots: [] },
    { shots: [BALL], capacity: 0 },
    { shots: [BALL], capacity: 1e6 },
    { shots: [BALL], ground: Number.NaN },
    { shots: [{ mass: -1, diameter: 0.1 }] },
    {
      shots: [BALL],
      wind: { field: { name: 'w:samples', kind: 'uniformGrid' }, cells: [0, 1, 1], origin: zero, spacing: [1, 1, 1] },
    },
  ])
    assert.equal(
      code(() => new BallisticsSolver('ballistics', options)),
      'unsupported',
      JSON.stringify(options),
    );
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], capacity: 2 });
  assert.equal(
    code(() => solver.fire(0, zero, zero)),
    'state',
    'not in a world yet',
  );
  new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver);
  assert.equal(
    code(() => solver.fire(1, zero, zero)),
    'unsupported',
  );
  assert.equal(
    code(() => solver.fire(0, [0, Number.NaN, 0], zero)),
    'unsupported',
  );
  solver.fire(0, zero, [1, 0, 0]);
  const second = solver.fire(0, zero, [1, 0, 0]);
  assert.equal(
    code(() => solver.fire(0, zero, [1, 0, 0])),
    'state',
    'both rows are in flight',
  );
  assert.equal(solver.remove(second), true);
  assert.equal(solver.remove(second), false);
  assert.equal(solver.fire(0, zero, [1, 0, 0]), 3, 'the ended row is reused');
});
