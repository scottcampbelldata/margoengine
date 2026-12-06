// HullGirderSolver (Fitzgerald structure plan J3): a hull girder of stations breaks where, and when, the loads on it pass
// the steel's capacity, never at a set time. A simply supported beam under a rising weight breaks at mid-span when its
// sagging moment reaches the section's ultimate moment, at the time beam theory gives, and not at a weaker section where
// the moment is smaller; below the ultimate moment nothing breaks at any step rate; a halved step breaks the same
// station at the same time; the broken row opens a HullSolver opening bound to it; grounding and soil reactions reach the
// girder as point loads; a seek replays bit for bit. The signs at the loads-to-section boundary are checked first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveGirder } from '../../dist/crush.js';
import {
  addPointLoad,
  addWeight,
  addWrench,
  bendingUtilisation,
  HULL_STEEL_A,
  hullCollapse,
  hullGirderCapacity,
  hullGirderJoint,
  HullGirderSolver,
  stationEdges,
} from '../../dist/hull-girder.js';
import { Physics } from '../../dist/index.js';
import { HULL_BREACHES_FIELD, HULL_BREACH_WORDS, HullSolver } from '../../dist/seakeeping.js';
import { PhysicsWorld, regionWords, RigidSolver, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const G = 9.81;
const L = 100;
const EDGES = stationEdges(-L / 2, L / 2, 50); // 2 m stations, edge 25 at mid-span
const MID = 25;
const stated = { kind: 'stated', note: 'test section' };
const close = (got, want, relative, label) =>
  assert.ok(
    Math.abs(got - want) <= relative * Math.max(Math.abs(want), 1e-30),
    `${label}: ${got} against ${want} (relative ${relative})`,
  );

/** A thin-walled box girder, `half` m about its centre, sides given as [bottom, starboard, deck, port] thicknesses. */
function box(half, [bottom, starboard, deck, port]) {
  const panel = (name, start, end, thickness) => ({ name, start, end, thickness, source: stated });
  return {
    young: HULL_STEEL_A.young,
    poisson: HULL_STEEL_A.poisson,
    yield: HULL_STEEL_A.yield,
    frameSpacing: 0.9,
    panels: [
      panel('bottom', [half, -half], [-half, -half], bottom),
      // Section z is positive to port.
      panel('starboard side', [-half, -half], [-half, half], starboard),
      panel('deck', [-half, half], [half, half], deck),
      panel('port side', [half, half], [half, -half], port),
    ],
  };
}

const strong = box(0.5, [0.02, 0.02, 0.02, 0.02]);
const weak = box(0.5, [0.01, 0.01, 0.01, 0.01]);
const STRONG = hullGirderCapacity(strong, { count: 8 });
const WEAK = hullGirderCapacity(weak, { count: 8 });
/** Ultimate moment of a capacity in a direction (vertical, horizontal unit pair), N m. */
const ultimate = (capacity, vertical, horizontal = 0) =>
  1 / bendingUtilisation(capacity.envelope, vertical, horizontal); // float division

/** Weight w (N/m) over the whole length, simply supported at both ends. */
function supported(loads, w) {
  addWeight(loads, [{ mass: (w * L) / G, from: -L / 2, to: L / 2 }], { gravity: [0, -G, 0] });
  addPointLoad(loads, [-L / 2, -0.5, 0], [0, (w * L) / 2, 0]);
  addPointLoad(loads, [L / 2, -0.5, 0], [0, (w * L) / 2, 0]);
}

/** A world holding the girder alone, the beam's weight rising so its mid-span moment reaches `peak` x M_u at `at` s. */
function beam({ rate = { num: 60, den: 1 }, level = 0, peak = 1, at = 0.5, hold = Infinity, sections } = {}) {
  const world = new PhysicsWorld({ rate, gravity: [0, -G, 0], memory: worldMemory(false) });
  const girder = new HullGirderSolver({ rate: level });
  const sag = ultimate(STRONG, -1);
  const w = (t) => ((peak * sag) / ((L * L) / 8)) * (Math.min(t, hold) / at); // float division
  world.add(girder, {
    edges: EDGES,
    capacities: [STRONG, WEAK],
    sections,
    loads: ({ loads, time }) => supported(loads, w(time)),
  });
  return { world, girder, w, sag };
}

test('the loads and the section agree on signs: Mz is the vertical moment, My the horizontal one, about the centroid', () => {
  const { world, girder } = (() => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -G, 0], memory: worldMemory(false) });
    const girder = new HullGirderSolver();
    world.add(girder, {
      edges: EDGES,
      capacities: [STRONG],
      loads: ({ loads }) => {
        // Hogging: the ends weighed down, the middle lifted; the deck must be in tension.
        addPointLoad(loads, [-L / 2, 0, 0], [0, -1000, 0]);
        addPointLoad(loads, [L / 2 - 1e-9, 0, 0], [0, -1000, 0]);
        addPointLoad(loads, [0, 0, 0], [0, 2000, 0]);
        // The ends pushed to starboard (+z, body) and the middle to port: the hull bows out to port, so port is stretched.
        addPointLoad(loads, [-L / 2, 0, 0], [0, 0, 300]);
        addPointLoad(loads, [L / 2 - 1e-9, 0, 0], [0, 0, 300]);
        addPointLoad(loads, [0, 0, 0], [0, 0, -600]);
      },
    });
    return { world, girder };
  })();
  world.advance(1);
  const mid = girder.read(MID);
  close(mid.vertical, (1000 * L) / 2, 1e-12, 'hogging is positive vertical');
  close(mid.horizontal, (300 * L) / 2, 1e-12, 'port in tension is positive horizontal');
  // The section's own convention, from its Smith path: positive curvature towards port stretches the port fibres and
  // gives a positive horizontal moment; towards hogging it stretches the deck and gives a positive vertical one.
  const port = hullCollapse(strong, { direction: 'port', steps: 8, limit: 3 }).points[1];
  const hog = hullCollapse(strong, { direction: 'hogging', steps: 8, limit: 3 }).points[1];
  assert.ok(port.horizontal > 0 && Math.abs(port.vertical) < 1e-6 * port.horizontal);
  assert.ok(hog.vertical > 0 && Math.abs(hog.horizontal) < 1e-6 * hog.vertical);
  // So the solver's utilisation reads the port-in-tension ultimate, not the starboard one, on a lopsided section: a thin
  // starboard side buckles when port is stretched, so the two directions differ.
  const lopsided = box(0.5, [0.02, 0.004, 0.02, 0.02]);
  const capacity = hullGirderCapacity(lopsided, { count: 8 });
  const toPort = ultimate(capacity, 0, 1);
  const toStarboard = ultimate(capacity, 0, -1);
  assert.ok(toStarboard > 1.05 * toPort, `starboard ${toStarboard} against port ${toPort}`);
  const uPort = hullCollapse(lopsided, { direction: 'port' }).ultimate;
  const uStarboard = hullCollapse(lopsided, { direction: 'starboard' }).ultimate;
  assert.ok(uPort.horizontal > 0 && uStarboard.horizontal < 0);
  assert.ok(-uStarboard.horizontal > 1.05 * uPort.horizontal, 'port in tension buckles the thin starboard side');
  close(bendingUtilisation(capacity.envelope, uPort.vertical, uPort.horizontal), 1, 1e-12, 'port path on the envelope');
  close(bendingUtilisation(capacity.envelope, uStarboard.vertical, uStarboard.horizontal), 1, 1e-12, 'starboard path');
  // The centroid of a section placed with its keel at body y = -2 and centreline at z = 0.3 starboard.
  const placed = hullGirderCapacity(lopsided, { count: 8, keel: -2, centre: 0.3 });
  close(placed.centroid[0], -2 + placed.sectionCentroid[0], 1e-15, 'centroid y');
  close(placed.centroid[1], 0.3 - placed.sectionCentroid[1], 1e-15, 'centroid z: section z is port');
});

test('a beam loaded past its ultimate moment breaks at mid-span, at the time beam theory gives, not at a weaker section where the moment is smaller', () => {
  // Edge 5 (x = -40) has the weak section: its moment is 450 w against mid-span's 1250 w, 0.36 of it, and its capacity
  // about half, so it stays below 1.
  const sections = Array.from(EDGES, (_, k) => (k === 0 || k === EDGES.length - 1 ? -1 : k === 5 ? 1 : 0));
  const { world, girder, w } = beam({ sections, at: 0.49 });
  world.advance(28); // 0.4667 s
  const before = girder.read(MID);
  assert.equal(before.broken, false);
  close(before.vertical, -(w(28 / 60) * L * L) / 8, 1e-9, 'sagging moment wL^2/8');
  assert.ok(Math.abs(before.shearVertical) < 1e-9 * w(28 / 60) * L, 'no shear at mid-span');
  close(girder.read(1).shearVertical, (w(28 / 60) * L) / 2 - w(28 / 60) * 2, 1e-9, 'shear wL/2 less the first station');
  // To the end of the step after the break: the loads here are a static beam's, so once the halves are free (and,
  // in a ship, start to move) they are no longer the loads of anything real.
  world.advance(30);
  const breaks = girder.breaks();
  assert.equal(breaks.length, 1, JSON.stringify(breaks));
  assert.equal(breaks[0].edge, MID);
  assert.equal(breaks[0].mode, 'bending');
  close(breaks[0].time, 0.49, 1e-9, 'break time');
  assert.equal(breaks[0].tick, 29, 'in the step from 0.4833 to 0.5 s');
  const lighter = girder.read(5);
  assert.equal(lighter.broken, false);
  // Its peak is at the end of the breaking step (0.5 s), where the loads are taken.
  const peak = (0.36 * (0.5 / 0.49) * ultimate(STRONG, -1)) / ultimate(WEAK, -1);
  close(lighter.peakUtilisation, peak, 1e-9, 'weak section utilisation');
  assert.ok(lighter.peakUtilisation < 1);
  // With the mid-span broken each half is its own girder: its own loads' sum starts again past the break.
  assert.equal(girder.read(MID + 1).broken, false);
});

test('below the ultimate moment nothing breaks, at any step rate, ramped or applied at once', () => {
  for (const level of [0, 1, 2, 3]) {
    for (const at of [0.5, 1e-6]) {
      const { world, girder } = beam({ level, peak: 0.999, at, hold: at });
      world.advance(60);
      assert.equal(girder.breaks().length, 0, `level ${level}, ramp ${at}`);
      const peak = girder.read(MID).peakUtilisation;
      assert.ok(peak >= 0.998 && peak < 1, `level ${level}: peak ${peak}`);
    }
  }
});

test('a halved step breaks the same station at the same time', () => {
  const runs = [0, 1, 3].map((level) => {
    const { world, girder } = beam({ level, at: 0.37 });
    world.advance(23);
    return girder.breaks();
  });
  for (const run of runs) {
    assert.equal(run[0].edge, MID);
    close(run[0].time, 0.37, 1e-9, 'break time');
  }
});

test('grounding and soil reactions reach the girder as point loads, and the hull breaks over the rock', () => {
  // Uniform weight w on [-50, 50], held by a grounding reaction R1 at x = 20 (a crush contact force at the keel) and a
  // soil reaction R2 whose line of action is x = -40 (given as a wrench about the origin): R1 = 2W/3, R2 = W/3. The bow
  // overhang of 30 m hogs the hull over the rock: M = w 30^2 / 2 = 450 w; the largest sag between them is 222.2 w.
  const keel = -0.5;
  const ground = (loads, w) => {
    const W = w * L;
    addWeight(loads, [{ mass: W / G, from: -L / 2, to: L / 2 }], { gravity: [0, -G, 0] });
    addPointLoad(loads, [20, keel, 0], [0, (2 * W) / 3, 0]);
    addWrench(loads, [0, W / 3, 0], [0, 0, (-40 * W) / 3], [0, 0, 0], keel);
  };
  const hog = ultimate(STRONG, 1);
  const at = 0.61;
  const w = (t) => (hog / 450) * (t / at); // float division
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -G, 0], memory: worldMemory(false) });
  const girder = new HullGirderSolver();
  world.add(girder, { edges: EDGES, capacities: [STRONG], loads: ({ loads, time }) => ground(loads, w(time)) });
  world.advance(30);
  const t = 0.5;
  const moment = (x) => {
    // Hogging-positive moment of the part aft of x (closed form, supports at -40 and 20).
    const W = w(t) * L,
      part = w(t) * (x + 50);
    let m = -part * ((x + 50) / 2); // weight's moment about x: the weight acts aft of x, downward
    if (x > -40) m += (W / 3) * (x + 40);
    if (x > 20) m += ((2 * W) / 3) * (x - 20);
    return -m;
  };
  for (const k of [3, 5, 10, 17, 25, 35, 36, 45]) {
    const x = EDGES[k];
    close(girder.read(k).vertical, moment(x), 1e-9, `moment at x = ${x}`);
  }
  close(girder.read(35).vertical, 450 * w(t), 1e-9, 'hog over the rock');
  // The shear jumps by each reaction across its point: the soil's at x = -40, the rock's at x = 20.
  close(girder.read(6).shearVertical - girder.read(4).shearVertical, (w(t) * L) / 3 - 4 * w(t), 1e-9, 'soil jump');
  close(
    girder.read(36).shearVertical - girder.read(35).shearVertical,
    (2 * w(t) * L) / 3 - 2 * w(t),
    1e-9,
    'rock jump',
  );
  assert.ok(Math.abs(girder.read(EDGES.length - 1).vertical) < 1e-9 * 450 * w(t), 'balanced at the bow');
  world.advance(37);
  const breaks = girder.breaks();
  assert.equal(breaks.length, 1);
  assert.equal(breaks[0].edge, 35, 'breaks over the rock');
  close(breaks[0].time, at, 1e-9, 'when the hog reaches the ultimate moment');
});

test('a broken row opens the HullSolver opening bound to it', async () => {
  await Physics.load({ threads: false });
  const gravity = [0, -G, 0];
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity, memory: worldMemory(false) });
  const physics = new Physics(null, { arena: world.arena, gravity, fixedTimestep: 1 / 60 });
  try {
    const size = 0.2;
    const mesh = {
      vertices: Float64Array.from(
        [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
        (value) => value * size,
      ),
      indices: Uint32Array.from([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
      ]),
    };
    const body = physics.addBody(null, {
      position: [0, 0.1, 0],
      colliders: { shape: 'box', halfExtents: [size, size, size], mass: 16, sensor: true },
    });
    const girder = new HullGirderSolver();
    const hull = new HullSolver('hull', undefined, undefined, girder.seamField);
    const sag = ultimate(STRONG, -1);
    world.add(new RigidSolver(), { physics, capacity: physics.kernel.capacity });
    world.add(girder, {
      edges: EDGES,
      capacities: [STRONG],
      loads: ({ loads, time }) => supported(loads, (sag / ((L * L) / 8)) * (time / 0.5)), // float division
    });
    const width = 0.02;
    world.add(hull, {
      hulls: [
        {
          row: body.row,
          mesh,
          compartments: [{ mesh, permeability: 1 }],
          openings: [
            {
              from: 0,
              to: 'outside',
              centre: [0, -size, 0],
              normal: [0, -1, 0],
              width,
              height: width,
              discharge: 0.6,
              girderJoint: MID,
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
    world.couple(['rigid', girder.id, hull.id], 'staggered');
    const opening = () => {
      const values = regionWords(world.memory, world.fields.port(HULL_BREACHES_FIELD.name).region);
      return Array.from(values.slice(1, 1 + HULL_BREACH_WORDS));
    };
    world.advance(28);
    assert.equal(girder.read(MID).broken, false);
    assert.equal(opening()[8], 0, 'shut while the girder holds');
    world.advance(32);
    assert.equal(girder.read(MID).broken, true);
    close(opening()[8], width ** 2, 1e-12, 'open once its row breaks');
  } finally {
    physics.dispose();
  }
});

test('a seek replays the break bit for bit, at every presentation rate', () => {
  const make = (rate = { num: 24, den: 1 }) => beam({ rate, at: 0.75 }).world;
  frameRateIndependent(make);
  seekEqualsContinuous(() => make(), { at: 12, frames: 48 });
  const { world, girder } = beam({ rate: { num: 24, den: 1 }, at: 0.75 });
  world.advance(12);
  const saved = world.takeSnapshot();
  world.advance(48);
  const first = girder.breaks();
  world.restoreSnapshot(saved.bytes);
  assert.equal(girder.read(MID).broken, false, 'the restore takes the break back');
  world.advance(48);
  assert.deepEqual(girder.breaks(), first);
  assert.equal(first[0].edge, MID);
});

test('the hand-off seam bends the broken section with its own Smith elements', () => {
  const joint = hullGirderJoint(STRONG, {
    first: { body: 0, anchor: [0, 0, 0] },
    second: { body: 1, anchor: [0, 0, 0] },
    direction: { vertical: 2e6, horizontal: 0 },
    gaugeLength: 2,
    anchorStiffness: 1e9,
    failureStrain: 0.05,
  });
  assert.deepEqual(joint.axis, [0, -0, -1], 'hogging is the second part turning bow down about -z');
  assert.ok(resolveGirder(joint.fibers, 0), 'balanced at zero curvature, as GirderJointSolver asks');
  const path = hullCollapse(strong, { direction: 'hogging', steps: 8, limit: 3 });
  for (const k of [1, 4, 8]) {
    const point = path.points[k];
    close(resolveGirder(joint.fibers, point.curvature).bendingMoment, point.vertical, 1e-6, `moment at step ${k}`);
  }
  const port = hullGirderJoint(STRONG, { ...joint, direction: Math.PI / 2 });
  close(port.axis[1], -1, 1e-15, 'port in tension is the second part turning to starboard about -y');
});
