// Strikes in a world (BREAK-05, the piece after the impacts ring): the ground is struck by the glance law, every strike
// is recorded in the strikes ring with its hole (Didion's void), a shot through a plank is turned by its faces, a
// lodged shot is carried by its body with the momentum shared as one body, and a tracked body's collision is listed.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BallisticsSolver,
  OAK,
  ROUND_SHOT,
  SEA_WATER,
  SETTLED_EARTH,
  SHOT_LAYOUT,
  SHOT_WORDS,
  STRIKE_LAYOUT,
  STRIKE_WORDS,
  WATER,
  airDrag,
  flightModel,
  holeRadius,
  passage,
  penetration,
  residualSpeed,
  ricochet,
} from '../../dist/ballistics.js';
import { BreakableSolver, BreakableWorld, impactsField } from '../../dist/breakable.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];
// A 12-pounder round shot (Ordnance Manual 1861: 12.3 lb, 4.52 in).
const BALL = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254, drag: ROUND_SHOT };
const R = BALL.diameter / 2;
// White oak with its water (USDA Wood Handbook, 2010, table 5-3a: 0.68 at 12% moisture).
const OAK_DENSITY = 760;
const DEG = Math.PI / 180;
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return 'none';
};
const record = (solver, n) => solver.strikeRecords().slice((n - 1) * STRIKE_WORDS, n * STRIKE_WORDS);
// The air's drag the solver hands the glance law for a ground strike's row: the flight's drag rate where it struck over
// its speed through the air (next to none at 80 km).
const THIN_AIR = flightModel(BALL, { altitude: 80000 });
const airAt = (row) => {
  const out = new Float64Array(6),
    rate = airDrag(
      THIN_AIR,
      [row[3], row[4], row[5], row[9] * row[12], row[10] * row[12], row[11] * row[12], row[19]],
      out,
    );
  return rate / Math.hypot(out[0], out[1], out[2]);
};

/** A ground at height 0 of `surface`, next to no air, and one shot coming down at `angle` below level at `speed`. */
function groundWorld({
  surface = SEA_WATER,
  speed = 300,
  angle = 4 * DEG,
  rate = { num: 60, den: 1 },
  strikes = 256,
  fidelity = 'high',
} = {}) {
  const solver = new BallisticsSolver('ballistics', {
    shots: [BALL],
    ground: 0,
    surface,
    strikes,
    air: { altitude: 80000 },
    fidelity,
  });
  const world = new PhysicsWorld({ rate }).add(solver);
  solver.fire(0, [0, 2 * Math.sin(angle), 0], [speed * Math.cos(angle), -speed * Math.sin(angle), 0]);
  world.made = { solver };
  return world;
}

test('a shot bounds off the sea as the glance law says, flies on, bounds again and at last goes under', () => {
  const world = groundWorld(),
    { solver } = world.made;
  assert.equal(solver.strikesField.name, 'ballistics:strikes');
  assert.equal(STRIKE_LAYOUT, 1);
  world.advance(1);
  assert.equal(solver.strikesRecorded, 1, 'it struck in the first step');
  const first = record(solver, 1),
    shot = solver.shotRows().slice(0, SHOT_WORDS);
  assert.deepEqual([first[0], first[1], first[2], first[18]], [1, 1, 4, -1], 'serial, shot, a bound off the ground');
  assert.equal(first[4], 0, 'it struck at the ground');
  // The same strike by the law itself, from the speed and the direction the record gives.
  const struck = first[12],
    angle = Math.asin(-first[10]),
    law = ricochet(SEA_WATER, BALL, struck, angle, 9.80665, airAt(first));
  assert.ok(Math.abs(struck - 300) < 0.1 && Math.abs(angle - 4 * DEG) < 1e-3, `struck at ${struck} m/s, ${angle} rad`);
  assert.equal(law.kind, 'ricochet');
  assert.ok(Math.abs(first[13] - law.speed) < 1e-9 * law.speed, 'the speed the law leaves it');
  assert.ok(Math.abs(Math.atan2(first[22], first[21]) - law.angle) < 1e-12, 'at the angle the law gives');
  assert.ok(Math.abs(first[6] - first[3] - law.travel) < 1e-9, 'it left where its bound ended');
  assert.ok(Math.abs(first[16] - law.depth) < 1e-9 * law.depth, `a furrow ${first[16]} m deep`);
  assert.ok(Math.abs(first[17] - 0.5 * BALL.mass * (struck ** 2 - law.speed ** 2)) < 1e-9 * first[17], 'energy lost');
  assert.equal(first[20], 0, 'water keeps no hole');
  assert.ok(first[14] > 0 && first[14] <= BALL.diameter, `a furrow ${first[14]} m wide`);
  assert.equal(shot[9], 1, 'it flies on');
  assert.ok(shot[6] > 0 && shot[3] > 0, 'upward, above the sea');
  // On it goes: each bound slower than the last, and the last strike leaves it under water, ended.
  world.advance(60 * 30);
  const n = solver.strikesRecorded;
  assert.ok(n >= 3, `${n} strikes`);
  let last = struck;
  for (let k = 1; k <= n; k++) {
    const row = record(solver, k);
    assert.equal(row[0], k);
    assert.ok(row[12] <= last + 1e-9 && row[13] < row[12], `strike ${k}: ${row[12]} to ${row[13]} m/s`);
    assert.equal(row[2], k < n ? 4 : 5, `strike ${k} is kind ${row[2]}`);
    last = row[13];
  }
  // It goes under still moving: a bound too low to lift it its radius no longer stops it dead at the surface.
  assert.ok(last > 0, `under at ${last} m/s`);
  const end = solver.shotRows().slice(0, SHOT_WORDS);
  assert.equal(end[9], 2, 'ended');
  assert.ok(end[3] <= 0, 'at or under the surface');
});

test("at fidelity 'fast' the world's strikes take the glance law's fast tier", () => {
  const world = groundWorld({ fidelity: 'fast' }),
    { solver } = world.made;
  world.advance(1);
  const first = record(solver, 1),
    [fast, high] = ['fast', 'high'].map((f) =>
      ricochet(SEA_WATER, BALL, first[12], Math.asin(-first[10]), 9.80665, airAt(first), f),
    );
  assert.equal(first[13], fast.speed, 'the speed the fast tier leaves it');
  assert.notEqual(fast.speed, high.speed);
});

test('a steep shot buries in earth at the depth the glance law gives, and its crater volume is its energy over the strength', () => {
  const world = groundWorld({ surface: SETTLED_EARTH, angle: 60 * DEG });
  const { solver } = world.made;
  world.advance(2);
  assert.equal(solver.strikesRecorded, 1);
  const row = record(solver, 1),
    shot = solver.shotRows().slice(0, SHOT_WORDS),
    law = ricochet(SETTLED_EARTH, BALL, row[12], Math.asin(-row[10]), 9.80665, airAt(row));
  assert.equal(law.kind, 'buried');
  assert.deepEqual([row[2], row[13], row[21], row[22], row[23]], [5, 0, 0, 0, 0], 'it stayed');
  assert.equal(shot[9], 2);
  // The row's direction and speed give the strike's velocity to rounding, so the law is called with the air to rounding.
  assert.ok(Math.abs(shot[3] + (law.depth - R)) < 1e-9 * law.depth, `its centre lies ${-shot[3]} m down`);
  assert.ok(law.depth > 0.8 && law.depth < 1.3, `about a metre into settled earth: ${law.depth}`);
  assert.ok(Math.abs(row[17] - 0.5 * BALL.mass * row[12] ** 2) < 1e-9 * row[17], 'all its energy');
  assert.ok(Math.abs(row[20] - row[17] / SETTLED_EARTH.strength) < 1e-12, "Didion's volume");
  assert.equal(row[14], BALL.diameter, 'the furrow is the whole ball wide');
});

test('the ground world is the same through a snapshot and a seek', () => {
  seekEqualsContinuous(() => groundWorld({ rate: { num: 24, den: 1 } }));
});

test("Didion's void: the ball's own radius where it stops, wider at the mouth, and its volume the energy over the strength", () => {
  const v = 450,
    deep = penetration(OAK, BALL, v).depth;
  assert.ok(Math.abs(holeRadius(OAK, BALL, v, deep) - R) < 1e-12);
  assert.ok(Math.abs(holeRadius(OAK, BALL, v) - R * Math.sqrt(1 + (OAK.inertia * v * v) / OAK.strength)) < 1e-15);
  // The void's volume by Simpson's rule down the path against the energy over the strength (Didion art. 183).
  const n = 2000;
  let volume = 0;
  for (let i = 0; i <= n; i++) {
    const r = holeRadius(OAK, BALL, v, (deep * i) / n);
    volume += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * Math.PI * r * r;
  }
  volume *= deep / n / 3;
  const want = (0.5 * BALL.mass * v * v) / OAK.strength;
  assert.ok(Math.abs(volume - want) < 1e-9 * want, `${volume} m^3 against ${want}`);
  assert.equal(
    code(() => holeRadius(WATER, BALL, v)),
    'unsupported',
  );
});

test('a plank in the glance law: thick is the half space bit for bit, thin lets the ball through turned toward the far face', () => {
  const half = ricochet(OAK, BALL, 450, 6 * DEG, 0),
    thick = passage(OAK, BALL, 450, 6 * DEG, 2);
  assert.deepEqual(thick, half);
  let last = 0;
  for (const angle of [80, 60, 45, 30]) {
    const r = passage(OAK, BALL, 450, angle * DEG, 0.3),
      metz = residualSpeed(OAK, BALL, 450, 0.3 / Math.sin(angle * DEG)),
      turn = -r.angle - angle * DEG;
    assert.equal(r.kind, 'through');
    // The stepped integral and the Metz law along the straight line agree on the speed to a few parts in a hundred.
    assert.ok(Math.abs(r.speed - metz) < 0.06 * metz, `${angle} degrees: ${r.speed} against ${metz}`);
    // Near square on there is next to no turn; a slanting shot is turned toward the far face's normal, the more the
    // more it slants.
    if (angle === 80) assert.ok(Math.abs(turn) < 0.05 * DEG, `80 degrees: turned ${turn / DEG} degrees`);
    else assert.ok(turn > last && turn < 5 * DEG, `${angle} degrees: turned ${turn / DEG} degrees toward the normal`);
    last = Math.max(turn, 0);
  }
  assert.equal(passage(OAK, BALL, 450, 45 * DEG, 5).kind, 'buried');
  assert.equal(
    code(() => passage(OAK, BALL, 450, 0.1, 0)),
    'unsupported',
  );
});

/** An oak block of `size` at `position`, bonded too hard to break, with the solvers; `shots` are [position, velocity]. */
function blockWorld({ size, position, shots, capacity = 4, rate = { num: 60, den: 1 } }) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const breakables = new BreakableWorld(physics);
  const body = breakables.add(null, {
    size,
    position,
    density: OAK_DENSITY,
    cellCount: 12,
    seed: 5,
    bondStrength: 1e9,
  });
  const breakable = new BreakableSolver([impactsField('ballistics')]);
  const solver = new BallisticsSolver('ballistics', {
    shots: [BALL],
    capacity,
    bodies: true,
    impacts: 16,
    strikes: 16,
    air: { gravity: zero, altitude: 80000 },
  });
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(solver, { physics, targets: [{ body: { row: body.body.row }, medium: OAK, breakable: body.id }] })
    .add(breakable, { breakables })
    .couple(['ballistics', 'rigid', 'breakable'], 'staggered');
  for (const [from, velocity] of shots) solver.fire(0, from, velocity);
  world.made = { physics, body, solver };
  return world;
}

test('a shot through a plank at 45 degrees leaves turned as its faces turn it, with the Metz speed, and the record holds its holes', () => {
  // The plank's near face is x = 10; the shot comes in at 45 degrees in the plane z = 0.
  const c = Math.SQRT1_2,
    world = blockWorld({
      size: [0.3, 4, 4],
      position: [10.15, 0, 0],
      shots: [
        [
          [10 - 2 * c, -2 * c, 0],
          [450 * c, 450 * c, 0],
        ],
      ],
    }),
    { solver, body } = world.made;
  world.advance(1);
  assert.equal(solver.strikesRecorded, 1);
  const row = record(solver, 1),
    shot = solver.shotRows().slice(0, SHOT_WORDS),
    struck = row[12],
    line = 0.3 / c;
  assert.deepEqual([row[2], row[18]], [1, body.body.row], 'through the plank');
  assert.ok(Math.abs(struck - 450) < 0.01);
  // Speed: the Metz law along the line (cells add at most a hair of gap each). Direction: the plank's own integral.
  const out = Math.hypot(shot[5], shot[6], shot[7]),
    metz = residualSpeed(OAK, BALL, struck, line),
    law = passage(OAK, BALL, struck, 45 * DEG, row[16] * c);
  assert.ok(Math.abs(out - metz) < 0.02 * metz, `left at ${out} m/s, the law ${metz}`);
  assert.ok(Math.abs(row[16] - line) < 0.01, `it passed ${row[16]} m of oak`);
  assert.ok(Math.abs(row[13] - out) < 1e-6 * out, 'the air at 80 km takes next to nothing after');
  assert.equal(law.kind, 'through');
  // The far face's normal is +x: the angle from the face is atan2(vx, vy), and it is steeper than it came.
  const left = Math.atan2(shot[5], shot[6]);
  assert.ok(Math.abs(left + law.angle) < 1e-9, `it left at ${left / DEG} degrees, the law ${-law.angle / DEG}`);
  assert.ok(left > 45.1 * DEG && left < 48 * DEG, 'turned toward the normal, by under three degrees');
  // The holes: Didion's void at the striking speed and at the speed left.
  assert.ok(Math.abs(row[14] - 2 * holeRadius(OAK, BALL, struck)) < 1e-12);
  assert.ok(Math.abs(row[15] - 2 * R * Math.sqrt(1 + (OAK.inertia * row[13] ** 2) / OAK.strength)) < 1e-12);
  assert.ok(row[14] > row[15] && row[15] > BALL.diameter);
  assert.ok(Math.abs(row[20] - row[17] / OAK.strength) < 1e-15);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(row[21 + k] - shot[5 + k]) < 1e-6 * out, `leaving velocity ${k}`);
  // Momentum, both axes: the plank has what the shot lost, turn and all.
  world.advance(4);
  const p = [0, 0];
  for (const piece of body.bodies) for (const k of [0, 1]) p[k] += piece.mass * piece.linearVelocity[k];
  for (const k of [0, 1]) {
    const lost = BALL.mass * (struck * c - shot[5 + k]);
    assert.ok(Math.abs(p[k] - lost) <= Math.abs(lost) * 2 ** -18, `axis ${k}: ${p[k]} against ${lost}`);
  }
});

test('a lodged shot is carried by its body: they share the momentum as one body, and it keeps its place as the block turns', () => {
  // Off centre (y = 0.5), so the block turns as well as moves.
  const world = blockWorld({
      size: [1.5, 2, 2],
      position: [10.75, 0, 0],
      capacity: 2,
      shots: [
        [
          [0, 0.5, 0],
          [450, 0, 0],
        ],
      ],
    }),
    { solver, body } = world.made,
    block = body.body,
    M = block.mass,
    m = BALL.mass;
  world.advance(3);
  const row = record(solver, 1),
    struck = row[12],
    deep = penetration(OAK, BALL, struck).depth;
  let shot = solver.shotRows().slice(0, SHOT_WORDS);
  assert.equal(SHOT_LAYOUT, 4);
  assert.deepEqual([row[2], shot[9], shot[10]], [2, 3, block.row], 'lodged, and carried by the block');
  assert.ok(Math.abs(row[16] - deep) < 2.4e-3, `it lodged ${row[16]} m in, the law ${deep}`);
  // One body of both masses: the block has m M / (M + m) of the striking speed, and the energy lost is the same share.
  const share = M / (M + m);
  assert.ok(Math.abs(block.mass * block.linearVelocity[0] - m * struck * share) < m * struck * 2 ** -18);
  assert.ok(Math.abs(row[17] - 0.5 * m * struck ** 2 * share) < 1e-6 * row[17]);
  const total = (M + m) * block.linearVelocity[0];
  assert.ok(
    Math.abs(total - m * struck) < m * struck * 2 ** -18,
    `block and shot hold ${total}, the shot had ${m * struck}`,
  );
  assert.ok(Math.hypot(...block.angularVelocity) > 0, 'the block turns');
  // Its place in the block's frame, now and a second on: the same, to the float32 of the kernel's pose.
  const local = () => {
    const [x, y, z, w] = block.rotation,
      o = block.position,
      // The row is the step's end by the body's velocity; the body object is the step's end by the kernel.
      d = [shot[2] - o[0], shot[3] - o[1], shot[4] - o[2]],
      // Turned back by the conjugate.
      t = [2 * (-y * d[2] + z * d[1]), 2 * (-z * d[0] + x * d[2]), 2 * (-x * d[1] + y * d[0])];
    return [
      d[0] + w * t[0] - y * t[2] + z * t[1],
      d[1] + w * t[1] - z * t[0] + x * t[2],
      d[2] + w * t[2] - x * t[1] + y * t[0],
    ];
  };
  const before = local(),
    x0 = shot[2];
  world.advance(63);
  shot = solver.shotRows().slice(0, SHOT_WORDS);
  const after = local();
  assert.equal(shot[9], 3);
  assert.ok(shot[2] > x0 + 0.4, `it has gone ${shot[2] - x0} m with the block`);
  for (let k = 0; k < 3; k++)
    assert.ok(Math.abs(after[k] - before[k]) < 1e-4, `axis ${k}: ${after[k]} against ${before[k]} in the block`);
  // At the block's velocity where it lies: its centre's, and its spin's about the centre.
  const com = block.worldCenterOfMass,
    w = block.angularVelocity,
    arm = [shot[2] - com[0], shot[3] - com[1], shot[4] - com[2]],
    there = block.linearVelocity[0] + w[1] * arm[2] - w[2] * arm[1];
  assert.ok(Math.abs(shot[5] - there) < 0.01, `it moves at ${shot[5]} m/s, the block there at ${there}`);
  // Its row is kept while another is free, and taken when none is.
  assert.equal(solver.fire(0, [0, 50, 0], [1, 0, 0]), 2);
  assert.equal(solver.shotRows()[SHOT_WORDS], 2);
  assert.equal(solver.shotRows()[9], 3);
  assert.equal(solver.fire(0, [0, 60, 0], [1, 0, 0]), 3);
  assert.equal(solver.shotRows()[0], 3, 'the lodged row is reused when every other is in flight');
  // And remove() ends a lodged shot.
  const again = blockWorld({ size: [1.5, 2, 2], position: [10.75, 0, 0], shots: [[zero, [450, 0, 0]]] });
  again.advance(3);
  assert.equal(again.made.solver.remove(1), true);
  assert.equal(again.made.solver.shotRows()[9], 2);
});

test("a tracked body's collision is recorded from its change of velocity, and its plain flight is not", () => {
  const gravity = [0, -9.80665, 0];
  const physics = new Physics(null, { gravity, fixedTimestep: 1 / 60 });
  const ball = physics.addBody(null, {
    position: [0, 50, 0],
    linearVelocity: [100, 0, 0],
    ccd: true,
    colliders: { shape: 'sphere', radius: R, mass: BALL.mass },
  });
  physics.addBody(null, {
    type: 'fixed',
    position: [30, 50, 0],
    colliders: { shape: 'box', halfExtents: [0.5, 20, 20] },
  });
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], bodies: true, strikes: 4 });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity })
    .add(new RigidSolver(), { physics })
    .add(solver)
    .couple(['ballistics', 'rigid'], 'staggered');
  solver.track(0, ball.row);
  world.advance(12);
  assert.equal(solver.strikesRecorded, 0, 'gravity and the drag are not strikes');
  world.advance(30);
  assert.equal(solver.strikesRecorded, 1, 'the wall is');
  const row = record(solver, 1);
  assert.deepEqual([row[1], row[2], row[18]], [1, 6, -1]);
  assert.ok(row[12] > 90 && row[12] < 100, `it struck at ${row[12]} m/s`);
  assert.ok(row[13] < row[12], `and left at ${row[13]}`);
  assert.ok(row[9] > 0.99, 'going +x');
  assert.ok(row[3] > 28 && row[3] < 30, `near the wall: x = ${row[3]}`);
  assert.ok(row[17] > 0, 'it lost energy');
});

test('refusals name the fix: a surface without a ground, bad rings, a strikes ring too short for a step', () => {
  for (const options of [
    { shots: [BALL], surface: WATER },
    { shots: [BALL], ground: 0, surface: { name: 'x', strength: -1, inertia: 1 } },
    { shots: [BALL], strikes: 1.5 },
    { shots: [BALL], strikes: 70000 },
  ])
    assert.equal(
      code(() => new BallisticsSolver('b', options)),
      'unsupported',
      JSON.stringify(options),
    );
  assert.equal(
    code(() => new BallisticsSolver('b', { shots: [BALL] }).strikeRecords()),
    'state',
  );
  // Two shots come down in one step on a ring of one row.
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], ground: 0, surface: SEA_WATER, strikes: 1 });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver);
  for (const z of [0, 5]) solver.fire(0, [0, 0.1, z], [300, -20, 0]);
  assert.equal(
    code(() => world.advance(1)),
    'state',
  );
});
