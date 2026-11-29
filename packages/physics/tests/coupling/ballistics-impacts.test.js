// Terminal ballistics in a world (BREAK-05 with BREAK-04 and BREAK-01 through the framework): a BallisticsSolver's point
// masses strike the kernel's colliders, the Metz law and the glance law say what is left of them, the momentum lost
// goes to the struck body through bodyImpulses, the strike is written to the impacts ring the real BreakableSolver
// reads, and the pieces it lists in its fragments field are struck as the stuff they were broken from.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AL_6061_T6511,
  BallisticsSolver,
  LIMESTONE,
  OAK,
  ROUND_SHOT,
  SHOT_WORDS,
  passageTime,
  penetration,
  plate,
  residualSpeed,
  ricochet,
} from '../../dist/ballistics.js';
import { BreakableSolver, BreakableWorld, IMPACT_LAYOUT, IMPACT_WORDS, impactsField } from '../../dist/breakable.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { effectBothWays, frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];
// A 12-pounder round shot (Ordnance Manual 1861: 12.3 lb, 4.52 in).
const BALL = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254, drag: ROUND_SHOT };
// White oak: specific gravity 0.68 at 12% moisture (USDA Forest Products Laboratory, Wood Handbook, 2010, table 5-3a),
// so 0.68 * 1.12 * 1000 kg/m^3 with its water.
const OAK_DENSITY = 760;
// Limestone: 2,600 kg/m^3 (the middle of the 2,300 to 2,700 of building limestones).
const LIMESTONE_DENSITY = 2600;

/**
 * A wall of `size` at `position` in a world with no gravity, the BallisticsSolver, the RigidSolver and the real
 * BreakableSolver. `shots` are [position, velocity] pairs fired before the first step.
 */
function make({
  rate = { num: 60, den: 1 },
  size = [0.3, 2, 2],
  position = [10, 0, 0],
  medium = OAK,
  density = OAK_DENSITY,
  shots = [
    [
      [0, 0, 0],
      [450, 0, 0],
    ],
  ],
  preBreak = false,
  fragments = true,
  impacts = 16,
  crate = {},
  fidelity,
} = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const breakables = new BreakableWorld(physics);
  const body = breakables.add(null, { size, position, density, cellCount: 12, seed: 5, bondStrength: 40, ...crate });
  const breakable = new BreakableSolver([impactsField('ballistics')]);
  const solver = new BallisticsSolver('ballistics', {
    shots: [BALL],
    bodies: true,
    impacts,
    // No gravity and next to no air (80 km up), so a speed read after a strike is the speed the strike left.
    air: { gravity: zero, altitude: 80000 },
    ...(fidelity ? { fidelity } : {}),
    ...(fragments ? { fragments: breakable.fragmentsField } : {}),
  });
  const row = body.body.row;
  if (preBreak) body.applyImpact([position[0] - size[0] / 2, 0, 0], [5000, 0, 0], 4);
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(solver, { physics, targets: [{ body: { row }, medium, breakable: body.id }] })
    .add(breakable, { breakables })
    .couple(['ballistics', 'rigid', 'breakable'], 'staggered');
  for (const [from, velocity] of shots) solver.fire(0, from, velocity);
  const made = { physics, breakables, body, breakable, solver, world, row };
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

test("a round shot goes through an oak wall by the Metz law, breaks it, and its lost momentum is the wall's", () => {
  const { body, breakable, solver, world, row } = make();
  assert.equal(solver.impactsField.name, impactsField('ballistics').name);
  assert.deepEqual(solver.impactsField, impactsField('ballistics'), "BREAK-01's descriptor");
  world.advance(1);
  assert.equal(solver.strikes, 0, 'not there yet');
  world.advance(2);
  assert.equal(solver.strikes, 1, 'one strike for the wall, whatever cells it is made of');
  const impact = solver.impactRows().slice(0, IMPACT_WORDS);
  assert.equal(solver.impactRows().length, 16 * IMPACT_WORDS);
  assert.equal(IMPACT_LAYOUT, 1);
  // The row: the face struck, the line of flight, and the body.
  assert.ok(Math.abs(impact[0] - 9.85) < 1e-5 && Math.abs(impact[1]) < 1e-9 && Math.abs(impact[2]) < 1e-9);
  assert.deepEqual([impact[3], impact[4], impact[5]], [1, 0, 0]);
  assert.equal(impact[9], row);
  assert.equal(impact[11], 1);
  assert.ok(impact[10] > 0 && impact[10] < 0.5);
  assert.ok(Math.abs(impact[8] - (Math.PI * BALL.diameter ** 2) / 4) < 1e-15);
  // The speed left is the law's for 0.3 m of oak at the striking speed, which the row's impulse gives back. The
  // thickness is summed over the wall's cells along the line: each adds at most two hairs (1e-4 m) of rounding, so
  // with up to 12 cells the thickness is 0.3 m to 2.4 mm, and the speed left moves by under 1 m/s either way over it.
  const shot = solver.shotRows().slice(0, SHOT_WORDS);
  assert.equal(shot[9], 1, 'still flying');
  const struck = impact[6] / BALL.mass + Math.hypot(shot[5], shot[6], shot[7]);
  assert.ok(Math.abs(struck - 450) < 0.01, `it struck at ${struck} m/s`);
  const through = Math.hypot(shot[5], shot[6], shot[7]);
  const low = residualSpeed(OAK, BALL, struck, 0.3024),
    high = residualSpeed(OAK, BALL, struck, 0.2976);
  assert.ok(low > 300 && high - low < 2);
  assert.ok(through >= low && through <= high, `left with ${through} m/s; the law gives ${low} to ${high}`);
  // The energy word is the kinetic energy the shot lost in the wall.
  assert.ok(Math.abs(impact[7] - 0.5 * BALL.mass * (struck ** 2 - through ** 2)) < 1e-6 * impact[7]);
  world.advance(30);
  // Momentum: what the shot lost, the wall's pieces carry (f32 in the kernel, up to 12 pieces).
  const p = momentum(body);
  assert.ok(Math.abs(p[0] - impact[6]) <= impact[6] * 12 * 2 ** -22, `the wall carries ${p[0]} of ${impact[6]} N s`);
  assert.ok(Math.abs(p[1]) + Math.abs(p[2]) <= impact[6] * 1e-5);
  // The time in the wall is the law's.
  assert.ok(passageTime(OAK, BALL, struck, through) > 0.3 / struck);
  // The real BreakableSolver took the row and broke the wall.
  assert.equal(breakable.counts.impacts, 1);
  assert.ok(body.broken, 'the wall broke');
  assert.ok(solver.work >= 1);
});

test("a shot through an aluminium plate takes the solver's tier: the cavity law by default, its closed form at 'fast'", () => {
  const al = plate(AL_6061_T6511);
  for (const fidelity of [undefined, 'high', 'fast']) {
    // Two cells, so the thickness along the line is 20 mm to four hairs (0.4 mm), a few m/s of speed left.
    const { solver, world } = make({
      size: [0.02, 2, 2],
      medium: al,
      density: 2710,
      crate: { cellCount: 2 },
      fidelity,
    });
    world.advance(3);
    assert.equal(solver.strikes, 1);
    const impact = solver.impactRows().slice(0, IMPACT_WORDS),
      shot = solver.shotRows().slice(0, SHOT_WORDS),
      through = Math.hypot(shot[5], shot[6], shot[7]),
      struck = impact[6] / BALL.mass + through,
      tier = fidelity ?? 'high',
      low = residualSpeed(al, BALL, struck, 0.0204, tier),
      high = residualSpeed(al, BALL, struck, 0.02, tier);
    assert.ok(through >= low && through <= high, `${tier}: left with ${through} m/s; the law gives ${low} to ${high}`);
  }
  // The two ranges do not overlap: the cavity law leaves about 261 m/s, the closed form 248.
  assert.ok(residualSpeed(al, BALL, 450, 0.0204) > residualSpeed(al, BALL, 450, 0.02, 'fast'));
  assert.throws(
    () => new BallisticsSolver('ballistics', { shots: [BALL], fidelity: 'medium' }),
    (e) => e.code === 'unsupported' && /'high' or 'fast'/.test(e.message),
  );
});

test('a shot lodges in oak thicker than the law lets it go: it stays at the depth, and block and shot hold all it had', () => {
  const { body, solver, world } = make({ size: [1.5, 2, 2], position: [10.75, 0, 0], crate: { bondStrength: 1e9 } });
  world.advance(30);
  const shot = solver.shotRows().slice(0, SHOT_WORDS),
    impact = solver.impactRows().slice(0, IMPACT_WORDS);
  assert.equal(shot[9], 3, 'lodged: the block carries it from here');
  // The block and the shot it carries go on as one body, so the block takes M / (M + m) of the shot's momentum.
  const share = body.body.mass / (body.body.mass + BALL.mass),
    struck = impact[6] / BALL.mass / share,
    deep = penetration(OAK, BALL, struck);
  assert.ok(deep.depth > 0.9 && deep.depth < 1.2, `Didion's oak stops a 12-pounder at 450 m/s in about a metre`);
  // Where it stopped: the face at x = 10 plus the depth. Cells along the way add at most a hair of gap each.
  // The block has moved on since, and the shot with it.
  const lies = shot[2] - (body.body.position[0] - 10.75);
  assert.ok(Math.abs(lies - (10 + deep.depth)) < 2.4e-3, `it lies at ${lies}, the law says ${10 + deep.depth}`);
  assert.ok(Math.abs(struck - 450) < 0.01, `it struck at ${struck} m/s`);
  assert.ok(Math.abs(impact[7] - 0.5 * BALL.mass * struck ** 2 * share) < 1e-9 * impact[7], 'the energy of one body');
  assert.ok(!body.broken);
  // Block and shot together hold all the shot had.
  const p = momentum(body),
    all = p[0] / share;
  assert.ok(
    Math.abs(all - BALL.mass * struck) <= BALL.mass * struck * 2 ** -20,
    `${all} against ${BALL.mass * struck}`,
  );
  assert.ok(Math.abs(shot[5] - p[0] / body.body.mass) < 1e-6, 'the shot moves with the block');
});

test('a shot striking limestone at a low angle bounds off as the glance law says, and the slab takes the difference', () => {
  // 6 degrees below a slab's top face (y = 0), in the plane z = 0.
  const angle = (6 * Math.PI) / 180,
    v = [400 * Math.cos(angle), -400 * Math.sin(angle), 0];
  const { body, solver, world } = make({
    size: [8, 1, 4],
    position: [10, -0.5, 0],
    medium: LIMESTONE,
    density: LIMESTONE_DENSITY,
    shots: [[[10 - 5 * Math.cos(angle), 5 * Math.sin(angle), 0], v]],
    crate: { bondStrength: 1e9 },
  });
  world.advance(1);
  const impact = solver.impactRows().slice(0, IMPACT_WORDS),
    shot = solver.shotRows().slice(0, SHOT_WORDS);
  assert.equal(solver.strikes, 1);
  assert.equal(shot[9], 1, 'it flies on');
  assert.ok(shot[6] > 0, 'upward now');
  // The same strike by the law itself: the direction word gives the angle it struck at, the momentum its speed.
  const struckAngle = Math.asin(-impact[4]);
  assert.ok(Math.abs(struckAngle - angle) < 1e-3);
  const out = Math.hypot(shot[5], shot[6], shot[7]);
  // The striking speed, from the impulse: |m (v_in - v_out)|, with v_in along the direction word.
  const jx = impact[6],
    solve = (speed) => {
      const r = ricochet(LIMESTONE, BALL, speed, struckAngle, 0);
      return { r, j: BALL.mass * Math.hypot(speed * impact[3] - shot[5], speed * impact[4] - shot[6]) };
    };
  let speed = 400;
  for (let i = 0; i < 20; i++) speed += (jx - solve(speed).j) / BALL.mass;
  assert.ok(Math.abs(speed - 400) < 0.01, `struck at ${speed}`);
  const { r } = solve(speed);
  assert.equal(r.kind, 'ricochet');
  assert.ok(Math.abs(out - r.speed) < 1e-6 * r.speed, `left at ${out}, the law gives ${r.speed}`);
  assert.ok(Math.abs(Math.atan2(shot[6], shot[5]) - r.angle) < 1e-6, 'at the angle the law gives');
  assert.ok(out < speed, 'slower than it came');
  assert.ok(Math.abs(impact[7] - 0.5 * BALL.mass * (speed ** 2 - out ** 2)) < 1e-6 * impact[7]);
  world.advance(4);
  // Momentum, both axes: the slab has what the shot lost.
  const p = momentum(body);
  for (const [k, lost] of [
    [0, BALL.mass * (speed * impact[3] - shot[5])],
    [1, BALL.mass * (speed * impact[4] - shot[6])],
  ])
    assert.ok(Math.abs(p[k] - lost) <= Math.abs(lost) * 2 ** -18 + 1e-6, `axis ${k}: ${p[k]} against ${lost}`);
  // It struck off centre, so the slab turns.
  assert.ok(Math.hypot(...body.body.angularVelocity) > 0, 'the slab turns');
});

test('an off-centre strike turns the body: angular momentum about its centre is the impulse times its arm', () => {
  // A hit 0.5 m above the centre of a block too strong to break.
  const { body, solver, world } = make({
    shots: [
      [
        [0, 0.5, 0],
        [450, 0, 0],
      ],
    ],
    crate: { bondStrength: 1e9 },
  });
  world.advance(6);
  const impact = solver.impactRows().slice(0, IMPACT_WORDS);
  assert.equal(solver.strikes, 1);
  const w = body.body.angularVelocity;
  // Lz = (r x J)z = -y Jx about the centre; the box's Izz = m (x^2 + y^2) / 12 for size [0.3, 2, 2].
  const mass = body.body.mass,
    izz = (mass * (0.3 ** 2 + 2 ** 2)) / 12;
  assert.ok(Math.abs(mass - OAK_DENSITY * 1.2) < 1e-3 * mass, 'the wall weighs what oak weighs');
  assert.ok(
    Math.abs(w[2] * izz - -0.5 * impact[6]) < 1e-3 * 0.5 * impact[6],
    `Lz ${w[2] * izz} against ${-0.5 * impact[6]}`,
  );
});

test('effect both ways: a shot breaks the wall, and a break reaches the shots through the fragments field', () => {
  // A slow shot in every world strikes without breaking; the fast one (side 0) breaks; a broken wall (side 1) is
  // struck piece by piece.
  const slow = [
    [9.8, 0.2, 0.3],
    [1, 0, 0],
  ];
  effectBothWays(
    (side) =>
      make({
        shots:
          side === 0
            ? [
                slow,
                [
                  [0, 0, 0],
                  [450, 0, 0],
                ],
              ]
            : [slow],
        preBreak: side === 1,
      }).world,
    (world, side) => (side === 0 ? world.made.breakables.debrisCount : world.made.solver.shotRows()[2]),
    { frames: 30 },
  );
  // The pieces are oak because the fragments field says whose they are: without it the shot flies through them.
  const run = (fragments) => {
    const made = make({ preBreak: true, fragments, shots: [] });
    made.world.advance(2);
    // At the centre of a piece that is not the wall's own body row (that one is a target by itself), from 1 m short.
    const piece = made.body.bodies.find((body) => body.row !== made.row).position;
    made.solver.fire(0, [piece[0] - 1, piece[1], piece[2]], [300, 0, 0]);
    made.world.advance(8);
    return made;
  };
  const read = run(true),
    blind = run(false);
  assert.ok(read.body.broken && blind.body.broken);
  assert.ok(read.solver.strikes >= 1, 'a piece was struck');
  assert.equal(blind.solver.strikes, 0, 'unlisted pieces are flown through');
});

test('the same strike at 24, 30 and 60 frames a second, and through a snapshot and a seek', () => {
  frameRateIndependent((rate) => make({ rate }).world);
  seekEqualsContinuous(() => make({ rate: { num: 24, den: 1 } }).world);
});

test('nothing gains energy: every strike across speeds and thicknesses leaves less than came', () => {
  for (const speed of [5, 60, 200, 450, 900])
    for (const thick of [0.02, 0.3, 3]) {
      const { body, solver, world } = make({
        size: [thick, 2, 2],
        position: [10 + thick / 2, 0, 0],
        shots: [
          [
            [9, 0, 0],
            [speed, 0, 0],
          ],
        ],
        crate: { bondStrength: 1e9 },
      });
      world.advance(Math.ceil(120 / speed) + 6);
      const shot = solver.shotRows().slice(0, SHOT_WORDS),
        impact = solver.impactRows().slice(0, IMPACT_WORDS);
      assert.equal(solver.strikes, 1, `${speed} m/s into ${thick} m`);
      for (const word of [...shot, ...impact]) assert.ok(Number.isFinite(word));
      const out = Math.hypot(shot[5], shot[6], shot[7]),
        wall = body.body.linearVelocity[0];
      const before = 0.5 * BALL.mass * speed ** 2,
        after = 0.5 * BALL.mass * out ** 2 + 0.5 * body.body.mass * wall ** 2;
      assert.ok(after <= before, `${speed} m/s into ${thick} m: ${after} J from ${before} J`);
      assert.ok(impact[7] >= 0 && impact[7] <= before);
    }
});

test('refusals name the fix: impacts without bodies or a Physics, a bad target, a ring too short for a step', () => {
  const refused = (run, code, pattern) =>
    assert.throws(
      run,
      (error) => error.code === code && pattern.test(error.message) && /errors#ballistics/.test(error.message),
    );
  refused(() => new BallisticsSolver('b', { shots: [BALL], impacts: 4 }), 'unsupported', /bodies: true/);
  refused(() => new BallisticsSolver('b', { shots: [BALL], bodies: true, impacts: 1.5 }), 'unsupported', /1 to 65,536/);
  refused(
    () => new BallisticsSolver('b', { shots: [BALL], bodies: true, impacts: 4, fragments: impactsField('x') }),
    'unsupported',
    /fragmentsField/,
  );
  refused(
    () => new BallisticsSolver('b', { shots: [BALL], fragments: new BreakableSolver().fragmentsField }),
    'unsupported',
    /pass impacts/,
  );
  const physics = new Physics(null, { gravity: zero });
  const world = () =>
    new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero }).add(new RigidSolver(), { physics });
  const solver = () => new BallisticsSolver('b', { shots: [BALL], bodies: true, impacts: 4 });
  refused(() => world().add(solver()), 'unsupported', /world\.add\(solver, \{ physics, targets \}\)/);
  refused(
    () => world().add(solver(), { physics, targets: [{ body: { row: 0 }, medium: {} }] }),
    'unsupported',
    /\{ body, medium \}/,
  );
  refused(
    () => world().add(solver(), { physics, otherwise: { strength: -1, inertia: 1 } }),
    'unsupported',
    /otherwise/,
  );
  refused(() => new BallisticsSolver('b', { shots: [BALL] }).impactRows(), 'state', /not in a world|writes no impacts/);
  // Two shots striking in one step into a ring of one row.
  const lapped = make({
    impacts: 1,
    shots: [
      [
        [9.8, 0, 0],
        [450, 0, 0],
      ],
      [
        [9.8, 0.5, 0],
        [450, 0, 0],
      ],
    ],
  });
  refused(() => lapped.world.advance(2), 'state', /more impacts rows/);
});
