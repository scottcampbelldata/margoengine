// Hatch covers that fail through their own steel (BREAK-02, `HatchCoverSolver`, Fitzgerald structure plan J4): a plate strip
// collapses at the closed-form plastic pressures 8 M_p / L^2 resting on its bearings and 16 M_p / L^2 built in; connection
// sections carry a stiffener's true plastic moment; the Fitzgerald's cover stays under 200 elements; clamps change how
// the cover gives way; and a cover that gives way opens the hold through the HullSolver's girderJoint opening.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { HULL_BREACHES_FIELD, HULL_BREACH_WORDS, HullSolver } from '../../dist/seakeeping.js';
import {
  FITZGERALD_HATCH_COVER,
  HATCH_COVER_STEEL,
  HatchCoverSolver,
  hatchCover,
  hatchCoverCapacity,
  rampPressure,
  STRUCTURAL_MATERIALS,
  StructureSolver,
  stiffenedSection,
  uniformPressure,
} from '../../dist/structure.js';
import { PhysicsWorld, regionWords, RigidSolver, worldMemory } from '../../dist/world.js';
import { energyNeverRises, frameRateIndependent, rigidEnergy, seekEqualsContinuous } from './harness.js';

await Physics.load({ threads: false });

const G = [0, -9.81, 0];
const SETTLE = 0.5;

/** A world with the covers in it; `pressure` per cover. */
function make(covers, { rate = 60 } = {}) {
  const physics = new Physics(null, { gravity: G, fixedTimestep: 1 / rate, substeps: 32 }),
    solver = new HatchCoverSolver('covers'),
    world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity: G }).add(new RigidSolver(), { physics });
  world.add(solver, { physics, covers, settle: SETTLE });
  return { physics, solver, world };
}

/** Advances until `done()` or `seconds` pass; returns the time it stopped. */
function run(world, seconds, done, rate = 60) {
  for (let frame = 1; frame <= seconds * rate; frame++) {
    world.advance(frame);
    if (done()) return frame / rate;
  }
  return Infinity;
}

// A stocky strip (span over thickness 25): it collapses before its sag is a tenth of its thickness, so the closed forms'
// small-deflection mechanism holds; two elements put the joints where the hinges form. Frictionless on its bearings, as
// the simply supported closed form takes it.
const strip = {
  length: 1.1,
  width: 0.5,
  plate: 0.04,
  opening: 1.0,
  bearing: 0.01,
  segments: 2,
  material: { ...HATCH_COVER_STEEL, friction: 0 },
};

test('a plate strip resting on its bearings collapses at 8 M_p / L^2', () => {
  const capacity = hatchCoverCapacity({ ...strip, edges: 'resting' }, 9.81),
    mp = (235e6 * 0.5 * 0.04 * 0.04) / 4,
    L = 1.0 + 0.01;
  assert.ok(Math.abs(capacity.plasticMoment - mp) < 1e-9 * mp);
  assert.ok(Math.abs(capacity.resting - ((8 * mp) / (L * L * 0.5) - 7850 * 9.81 * 0.04)) < 1e-6);
  const rate = 50000,
    { physics, solver, world } = make([
      { cover: { ...strip, edges: 'resting' }, centre: [0, 1, 0], pressure: rampPressure(rate, { from: SETTLE }) },
    ]);
  try {
    const mid = solver.joints(0).span[0];
    assert.ok(solver.structure.interfaces[mid].stiffness > 0.99, "the joint keeps the steel's stiffness");
    const t = run(world, 30, () => solver.structure.interfaces[mid].state !== 'intact');
    const pressure = rate * (t - SETTLE);
    assert.ok(
      Math.abs(pressure - capacity.resting) < 0.03 * capacity.resting,
      `the middle yielded at ${pressure} Pa against ${capacity.resting}`,
    );
  } finally {
    physics.dispose();
  }
});

test('a built-in plate strip collapses at 16 M_p / L^2, the ends yielding first', () => {
  // Four elements: the mechanism (both ends and the middle hinged) forms at the closed-form load. Four rigid links share the
  // moments with the ends and the middle equal (k c / 2a each, the discrete chain's own solution), so which of them yields
  // first is rounding there: the order is checked on eight, whose ends carry about twice the middle's moment, as the
  // continuous beam's qL^2/12 and qL^2/24.
  const cover = { ...strip, length: 1.0, opening: 0.9, edges: 'fixed', segments: 4 },
    capacity = hatchCoverCapacity(cover, 9.81),
    rate = 100000,
    { physics, solver, world } = make([{ cover, centre: [0, 1, 0], pressure: rampPressure(rate, { from: SETTLE }) }]);
  try {
    const span = solver.joints(0).span,
      // The strip's joints at -L/4, 0 and L/4, then the two built-in ends.
      mid = span[1],
      ends = [span[3], span[4]];
    const t = run(world, 30, () => {
      const f = solver.structure.interfaces;
      return f[mid].state !== 'intact' && ends.every((i) => f[i].state !== 'intact');
    });
    const pressure = rate * (t - SETTLE);
    assert.ok(
      Math.abs(pressure - capacity.builtIn) < 0.03 * capacity.builtIn,
      `the mechanism formed at ${pressure} Pa against ${capacity.builtIn}`,
    );
  } finally {
    physics.dispose();
  }
  const fine = { ...cover, segments: 8 },
    ramp = make([{ cover: fine, centre: [0, 1, 0], pressure: rampPressure(rate, { from: SETTLE }) }]);
  try {
    const span = ramp.solver.joints(0).span,
      // The joints at -3L/8 ... 3L/8 (the middle the fourth), then the ends.
      mid = span[3],
      ends = [span[7], span[8]];
    let middleThen = null;
    run(ramp.world, 30, () => {
      const f = ramp.solver.structure.interfaces;
      if (ends.every((i) => f[i].state !== 'intact')) middleThen = f[mid];
      return middleThen !== null;
    });
    assert.ok(middleThen !== null, 'the ends yielded');
    assert.equal(middleThen.state, 'intact', 'the middle has not yet');
    assert.ok(
      middleThen.moment < 0.7 * middleThen.plasticMoment,
      `the middle carries ${middleThen.moment} N m of its ${middleThen.plasticMoment} as the ends hinge`,
    );
  } finally {
    ramp.physics.dispose();
  }
});

test("a stiffener's section gives its joint the T's plastic modulus, not the bounding rectangle's", () => {
  // A 794 mm plate of 7.94 mm over one 195 x 12.7 mm bar: the plastic neutral axis lies in the plate.
  const s = stiffenedSection(0.79375, 0.0079375, { height: 0.195, thickness: 0.0127, offsets: [0] }),
    ap = 0.79375 * 0.0079375,
    ab = 0.195 * 0.0127,
    yp = (ap + ab) / 2 / 0.79375,
    z = (0.79375 * yp * yp) / 2 + (0.79375 * (0.0079375 - yp) ** 2) / 2 + ab * (0.0079375 + 0.195 / 2 - yp);
  assert.ok(Math.abs(s.plastic[1] - z) < 1e-12);
  assert.ok(s.plastic[1] < s.plastic[0], 'it bends about its horizontal axis first');
  // The rectangle of the same bounding box would be (0.794 x 0.203^2 / 4), seven times too strong.
  assert.ok((0.79375 * 0.2029375 ** 2) / 4 > 7 * s.plastic[1]);
});

test("the Fitzgerald's cover is under 200 elements and its proxy stiffeners meet the rule's 4 ft head", () => {
  const model = hatchCover(FITZGERALD_HATCH_COVER);
  assert.ok(model.elements.length < 200, `${model.elements.length} elements`);
  // 46 CFR 45.145: 250 lb/ft^2, stress at most a 4.25th of the ultimate, deflection at most 0.0028 of the span.
  const q = 250 * 47.880259,
    s = 0.79375,
    L = model.span,
    one = stiffenedSection(s, 0.0079375, { height: 0.195, thickness: 0.0127, offsets: [0] }),
    moment = (q * s * L * L) / 8;
  assert.ok(moment / one.elastic[1] <= 400e6 / 4.25, 'stress within the rule');
  assert.ok((5 * q * s * L ** 4) / (384 * 210e9 * one.inertia[1]) <= 0.0028 * L, 'deflection within the rule');
  // 10 mm shallower fails the stress rule: the proxy is the rule's least bar, not a guess.
  const less = stiffenedSection(s, 0.0079375, { height: 0.185, thickness: 0.0127, offsets: [0] });
  assert.ok(moment / less.elastic[1] > 400e6 / 4.25);
  const mass = model.elements.reduce((m, e) => {
    if (e.fixed) return m;
    const [x, y, z] = e.halfExtents;
    return m + 8 * x * y * z * e.material.density;
  }, 0);
  assert.ok(Math.abs(mass - 6350) < 1, `the cover weighs ${mass} kg, the NTSB's 14,000 lb`);
});

/** The pressure at which the cover gives way under a ramp (negative lifts it), and how. */
function giveWay(edges, rate, seconds = 40) {
  const cover = { ...FITZGERALD_HATCH_COVER, edges },
    { physics, solver, world } = make([{ cover, centre: [0, 1, 0], pressure: rampPressure(rate, { from: SETTLE }) }]);
  try {
    const t = run(world, seconds, () => solver.read(0).broken);
    return { pressure: rate * (t - SETTLE), state: solver.read(0) };
  } finally {
    physics.dispose();
  }
}

test("the Fitzgerald's clamped cover tears under a head at its closed-form mechanism", () => {
  const capacity = hatchCoverCapacity(FITZGERALD_HATCH_COVER),
    clamped = giveWay('clamped', 4000);
  // It gives way once its middle has hinged and turned its rotation capacity: never before the mechanism, and close to it
  // (the rule-minimum proxy stiffeners make a cover that holds 5.3 m of water, past the NTSB's 12.5 ft).
  assert.equal(clamped.state.mode, 'torn');
  assert.ok(
    clamped.pressure >= 0.97 * capacity.resting && clamped.pressure <= 1.25 * capacity.resting,
    `torn at ${clamped.pressure} Pa against the mechanism's ${capacity.resting}`,
  );
});

test('clamps on against clamps off: a loose cover lifts at its own weight, a clamped one holds', () => {
  const capacity = hatchCoverCapacity({ ...FITZGERALD_HATCH_COVER, edges: 'resting' }),
    // The hold's air, pressed by the water coming in, pushes up on the cover.
    loose = giveWay('resting', -2000, 10),
    clamped = giveWay('clamped', -4000, 20);
  assert.equal(loose.state.mode, 'lifted');
  assert.ok(
    -loose.pressure >= capacity.weight && -loose.pressure < 1.5 * capacity.weight,
    `the loose cover lifted at ${-loose.pressure} Pa against its weight's ${capacity.weight}`,
  );
  assert.ok(-clamped.pressure > 20 * capacity.weight, `the clamped cover gave way at ${-clamped.pressure} Pa`);
});

test('a cover that gives way opens the hold through the hull opening on its row', async () => {
  const gravity = G,
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity, memory: worldMemory(false) }),
    physics = new Physics(null, { arena: world.arena, gravity, fixedTimestep: 1 / 60 }),
    size = 0.2,
    mesh = {
      vertices: Float64Array.from(
        [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
        (value) => value * size,
      ),
      indices: Uint32Array.from([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
      ]),
    },
    capacity = physics.kernel.capacity,
    hullBody = physics.addBody(null, {
      position: [50, 0.1, 0],
      colliders: { shape: 'box', halfExtents: [size, size, size], mass: 16, sensor: true },
    }),
    covers = new HatchCoverSolver('covers'),
    hull = new HullSolver('hull', undefined, undefined, covers.coversField);
  // A cover held up by its pressure field's ramp; the hull's hold opens to the sea below through the cover's row.
  world.add(new RigidSolver(), { physics, capacity });
  world.add(covers, {
    physics,
    covers: [
      { cover: { ...strip, edges: 'resting' }, centre: [0, 5, 0], pressure: rampPressure(100000, { from: SETTLE }) },
    ],
    settle: SETTLE,
  });
  world.add(hull, {
    hulls: [
      {
        row: hullBody.row,
        mesh,
        compartments: [{ mesh, permeability: 1 }],
        openings: [
          {
            from: 0,
            to: 'outside',
            centre: [0, -size, 0],
            normal: [0, -1, 0],
            width: 0.02,
            height: 0.02,
            girderJoint: 0,
          },
        ],
      },
    ],
    sea: { density: 1000, elevation: () => 0, pressure: (_x, y) => Math.max(0, -9810 * y) },
    gravity,
    addedMass: false,
    radiation: false,
    drag: false,
    rollDamping: false,
  });
  world.couple(['rigid', covers.id, hull.id], 'staggered');
  const opening = () =>
    regionWords(world.memory, world.fields.port(HULL_BREACHES_FIELD.name).region).slice(1, 1 + HULL_BREACH_WORDS);
  try {
    world.advance(30);
    assert.equal(covers.read(0).broken, false);
    assert.equal(opening()[8], 0, 'shut while the cover holds');
    let frame = 30;
    while (!covers.read(0).broken && frame < 60 * 30) world.advance(++frame);
    assert.equal(covers.read(0).broken, true, 'the cover gave way');
    world.advance(frame + 5);
    assert.ok(Math.abs(opening()[8] - 0.02 ** 2) < 1e-12, 'the hold opening is open');
    assert.ok(opening()[9] < 0, 'water flows into the hold');
  } finally {
    physics.dispose();
  }
});

test('the covers replay bit for bit from a snapshot', () => {
  const { physics, solver, world } = make([
    { cover: { ...strip, edges: 'clamped' }, centre: [0, 1, 0], pressure: uniformPressure(6000) },
  ]);
  try {
    world.advance(20);
    const saved = world.takeSnapshot();
    world.advance(80);
    const hash = world.hash(),
      state = solver.read(0);
    world.restoreSnapshot(saved.bytes);
    world.advance(80);
    assert.equal(world.hash(), hash);
    assert.deepEqual(solver.read(0), state);
  } finally {
    physics.dispose();
  }
});

// Regression: StructureSolver bounded a joint's springs by a mean inertia, 2 m |h|^2 / 9, which overstates a thin plate
// element's least inertia threefold; its springs then rang past the soft step and the strip's swing grew without end.
test('a thin steel plate cantilever stands still under its own weight at the default substeps', () => {
  const physics = new Physics(null, { gravity: G, fixedTimestep: 1 / 60 }),
    structure = new StructureSolver('thin'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: G }).add(new RigidSolver(), { physics });
  // Eight 275 x 10 x 500 mm steel plates face to face along x, the first held: a plate cantilever.
  world.add(structure, {
    physics,
    elements: Array.from({ length: 8 }, (_, k) => ({
      position: [0.1375 + 0.275 * k, 1, 0],
      halfExtents: [0.1375, 0.005, 0.25],
      material: STRUCTURAL_MATERIALS.steelS275,
      fixed: k === 0,
    })),
  });
  try {
    // The tip's swing in the second second and in the sixth: a stable joint's ringing dies away, a ringing one grows.
    const swing = [
      [Infinity, -Infinity],
      [Infinity, -Infinity],
    ];
    for (let frame = 1; frame <= 360; frame++) {
      world.advance(frame);
      const k = frame > 60 && frame <= 120 ? 0 : frame > 300 ? 1 : -1;
      if (k < 0) continue;
      const y = structure.bodies[7].position[1];
      swing[k][0] = Math.min(swing[k][0], y);
      swing[k][1] = Math.max(swing[k][1], y);
    }
    const [early, late] = swing.map(([low, high]) => high - low);
    // Before the fix the swing grew from 0.21 m to over 20 m (the strip flailed loose); now it dies away.
    assert.ok(late < 0.75 * early, `the tip swings ${early} m, then ${late} m`);
  } finally {
    physics.dispose();
  }
});

// The coupling harness (docs/physics-framework.md, section 10): a cover steps at the world's fixed 1/120 s whatever the
// presentation clock, so the same cover gives the same state at 24, 30 and 60 frames a second, replays from a snapshot bit
// for bit, and, with no pressure on it, its kinetic plus potential energy only falls as it settles (its steel and bearings dissipate).
test('a hatch cover meets the coupling harness', () => {
  const step = 1 / 120,
    worlds = [],
    model = (rate = { num: 24, den: 1 }, pressure = rampPressure(20000, { from: 0.25 })) => {
      const physics = new Physics(null, { gravity: G, fixedTimestep: step, substeps: 8 }),
        solver = new HatchCoverSolver('covers'),
        world = new PhysicsWorld({ rate, gravity: G }).add(new RigidSolver(), { physics });
      world.add(solver, {
        physics,
        covers: [{ cover: { ...strip, edges: 'resting' }, centre: [0, 1, 0], pressure }],
        settle: SETTLE,
      });
      world.cover = solver;
      world.physics = physics;
      worlds.push(world);
      return world;
    };
  try {
    frameRateIndependent((rate) => model(rate));
    seekEqualsContinuous(() => model(), { at: 6, frames: 24 });
    // The full window: the cover settles onto its bearings over its first frames and then stands still, asleep once the
    // kernel finds it at rest. Its energy is read from the motion its poses make (rigidEnergy says why).
    energyNeverRises(
      () => model(undefined, () => 0),
      (world) => rigidEnergy(world.cover.structure.bodies, G, step),
    );
  } finally {
    for (const w of worlds) w.physics.dispose();
  }
});

// A pressure that does not change does not wake a cover at rest. It used to: the solver pushed every element every step
// with a wake, so the kernel put the resting cover to sleep and the next step woke it again, its contacts handing it
// kinetic energy (7e-8 J on this strip) that no force made.
test('a hatch cover at rest under a pressure that does not change falls asleep and stays asleep', () => {
  const { physics, solver, world } = make([
      { cover: { ...strip, edges: 'resting' }, centre: [0, 1, 0], pressure: () => 0 },
    ]),
    elements = solver.structure.bodies.filter((b) => b.type === 'dynamic');
  try {
    let asleep = 0;
    for (let frame = 1; frame <= 180; frame++) {
      world.advance(frame);
      if (asleep)
        assert.ok(
          elements.every((b) => b.sleeping),
          `frame ${frame}: asleep since frame ${asleep}, and still`,
        );
      else if (elements.every((b) => b.sleeping)) asleep = frame;
    }
    assert.ok(asleep > 0, 'the cover falls asleep at rest');
  } finally {
    physics.dispose();
  }
});
