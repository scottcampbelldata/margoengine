// BREAK-04 and BREAK-05's debug source and strike work counts: `BallisticsDebug` draws a solver's trails, strikes, holes
// and dispersion cones through `@margoengine/physics/debug-view`, and `strikeWork` counts each strike kind's work.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BallisticsDebug,
  BallisticsSolver,
  M855_M4,
  OAK,
  ROUND_SHOT,
  SEA_WATER,
  STRIKE_WORDS,
} from '../dist/ballistics.js';
import { PhysicsDebugView } from '../dist/debug-view.js';
import { Physics } from '../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';

await Physics.load();
const zero = [0, 0, 0];
// A 12-pounder round shot (Ordnance Manual 1861: 12.3 lb, 4.52 in).
const BALL = {
  mass: 12.3 * 0.45359237,
  diameter: 4.52 * 0.0254,
  drag: ROUND_SHOT,
};
const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return 'none';
};

/** An oak block of `half` extents at x = 10 + half[0], no gravity, next to no air, and the shots given. */
function plankWorld(half, shots) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const block = physics.addBody(null, {
    type: 'fixed',
    position: [10 + half[0], 0, 0],
    colliders: { shape: 'box', halfExtents: half },
  });
  const solver = new BallisticsSolver('ballistics', {
    shots: [BALL],
    bodies: true,
    impacts: 16,
    strikes: 16,
    air: { gravity: zero, altitude: 80000 },
  });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(solver, {
      physics,
      targets: [{ body: { row: block.row }, medium: OAK }],
    })
    .couple(['ballistics', 'rigid'], 'staggered');
  for (const [from, velocity] of shots) solver.fire(0, from, velocity);
  return { world, solver, physics };
}

test('strike work by kind: one cast along the line and one a collider, the glance law its steps, the same twice', () => {
  // Square on through 0.3 m of oak (kind 1) and into 1.5 m, where it lodges (kind 2): the Metz law is closed form.
  for (const [half, kind] of [
    [[0.15, 2, 2], 1],
    [[0.75, 2, 2], 2],
  ]) {
    const runs = [0, 1].map(() => {
      const { world, solver } = plankWorld(half, [
        [
          [9, 0, 0],
          [450, 0, 0],
        ],
      ]);
      world.advance(1);
      return solver.strikeWork;
    });
    assert.deepEqual(runs[0], runs[1], 'the same counts twice');
    const w = runs[0];
    assert.equal(w.length, 7);
    assert.deepEqual(w[kind], { strikes: 1, steps: 0, rays: 2 }, `kind ${kind}: ${JSON.stringify(w[kind])}`);
    for (let k = 0; k < 7; k++) if (k !== kind) assert.deepEqual(w[k], { strikes: 0, steps: 0, rays: 0 });
  }
  // A glance at 10 degrees off the face bounds off (kind 3) by the glance law's steps.
  const a = (10 * Math.PI) / 180,
    { world, solver } = plankWorld(
      [0.75, 2, 2],
      [
        [
          [10 - Math.sin(a), 1 - Math.cos(a), 0],
          [450 * Math.sin(a), 450 * Math.cos(a), 0],
        ],
      ],
    );
  world.advance(1);
  const row = solver.strikeRecords().subarray(0, STRIKE_WORDS);
  assert.equal(row[2], 3, 'it bounded off the oak');
  assert.equal(solver.strikeWork[3].strikes, 1);
  assert.ok(solver.strikeWork[3].steps > 0 && solver.strikeWork[3].rays === 2, JSON.stringify(solver.strikeWork[3]));
  // The sea: bounds (kind 4) by the glance law's steps, with no casts; the counts are the last step's alone.
  const sea = new BallisticsSolver('ballistics', {
    shots: [BALL],
    ground: 0,
    surface: SEA_WATER,
    air: { altitude: 80000 },
  });
  const ocean = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(sea);
  const d = (4 * Math.PI) / 180;
  sea.fire(0, [0, 2 * Math.sin(d), 0], [300 * Math.cos(d), -300 * Math.sin(d), 0]);
  ocean.advance(1);
  assert.equal(sea.strikeWork[4].strikes, 1);
  assert.ok(sea.strikeWork[4].steps > 0 && sea.strikeWork[4].rays === 0, JSON.stringify(sea.strikeWork[4]));
  ocean.advance(2);
  assert.equal(sea.strikeWork[4].strikes, 0, 'a step in the air strikes nothing');
});

test('the debug source draws trails, the strike in its colour, the holes and a cone at two sigma of jump', () => {
  const { world, solver, physics } = plankWorld(
    [0.15, 2, 2],
    [
      [
        [9, 0, 0],
        [450, 0, 0],
      ],
    ],
  );
  const muzzle = [0, 1, 0],
    direction = [900, 0, 0],
    debug = new BallisticsDebug(solver, {
      cones: [{ muzzle, direction, dispersion: M855_M4, range: 100 }],
    }),
    view = new PhysicsDebugView(physics, { world: false });
  view.add(debug);
  const before = view.collect();
  // One point of trail (no segment yet) and the cone: its axis, a 32-segment rim and 8 lines out to it.
  assert.equal(before.vertices.length / 6, 1 + 32 + 8);
  // The rim's right-most point is turned right (+z for +x) by 2 sigma of horizontal jump, at the range along the line.
  let most = -Infinity;
  for (let i = 0; i < before.vertices.length; i += 3) most = Math.max(most, before.vertices[i + 2]);
  const want = 100 * Math.sin(2 * M855_M4.horizontal);
  assert.ok(Math.abs(most - want) < 1e-5, `rim at ${most} m, want ${want}`);
  world.advance(1);
  const after = debug.debugRender(),
    n = after.vertices.length / 6;
  // Trail 1 segment; strike: the line in, the path through, the way out (3); holes: two 32-segment circles; the cone.
  assert.equal(n, 1 + 3 + 64 + 41, `${n} segments`);
  // The strike's path is drawn red (kind 1), from where it struck to where it left.
  const ring = solver.strikeRecords(),
    s = 1 * 6; // the second segment after the trail's one: the path
  assert.deepEqual(
    Array.from(after.vertices.subarray(s + 6, s + 12)),
    Array.from(Float32Array.from([ring[3], ring[4], ring[5], ring[6], ring[7], ring[8]])),
  );
  assert.deepEqual(Array.from(after.colors.subarray(8 * 2, 8 * 2 + 4)), [1, 0.25, 0.20000000298023224, 1]);
  // The mouth's circle has the hole's radius about the point struck.
  const c = 4 * 6,
    r = Math.hypot(after.vertices[c] - ring[3], after.vertices[c + 1] - ring[4], after.vertices[c + 2] - ring[5]);
  assert.ok(Math.abs(r - ring[14] / 2) < 1e-6, `mouth radius ${r}, hole ${ring[14] / 2}`);
  debug.clear();
  assert.equal(debug.debugRender().vertices.length / 6, 3 + 64 + 41, 'cleared trails start again');
});

test('the debug source refuses what it cannot draw, naming the fix', () => {
  const { solver } = plankWorld([0.15, 2, 2], []);
  const cone = {
    muzzle: [0, 0, 0],
    direction: [1, 0, 0],
    dispersion: M855_M4,
    range: 10,
  };
  assert.equal(
    code(() => new BallisticsDebug({})),
    'unsupported',
  );
  assert.equal(
    code(() => new BallisticsDebug(solver, { trails: 1 })),
    'unsupported',
  );
  assert.equal(
    code(() => new BallisticsDebug(solver, { marker: 0 })),
    'unsupported',
  );
  assert.equal(
    code(() => new BallisticsDebug(solver, { style: { kinds: [] } })),
    'unsupported',
  );
  for (const bad of [{ range: 0 }, { direction: [0, 0, 0] }, { sigmas: 11 }, { dispersion: { horizontal: 0.2 } }])
    assert.equal(
      code(() => new BallisticsDebug(solver, { cones: [{ ...cone, ...bad }] })),
      'unsupported',
    );
  const live = new BallisticsDebug(solver);
  live.cones = [{ ...cone, range: -1 }];
  assert.equal(
    code(() => live.debugRender()),
    'unsupported',
    'a live cone is checked as it is drawn',
  );
});
