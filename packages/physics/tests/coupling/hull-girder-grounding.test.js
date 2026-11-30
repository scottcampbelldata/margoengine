// The Six Fathom Shoal grounding theory (Fitzgerald structure plan J5): the hull's bottom stations meet the charted shoal
// through the CrushSolver's ground patches, and each step the crush's live contact rows reach the HullGirderSolver
// through `addBodyImpulse`, with the hull's own inertia balancing them, so the girder carries the grounding as the
// shear and bending it is. The scene is `fixtures/six-fathom-shoal.json` (NOAA depths, the ship's particulars, a stated
// approach, a proxy bottom and section). Checked here: `addBodyImpulse` against the rigid row it reads; the stations
// carry the contact impulse, the hull's momentum takes the same impulse, and the free hull's girder closes at its far
// end; the energy ledger (kinetic energy in = crush work + what the contact's implicit step dissipates + what remains,
// with the girder's elastic strain, which a rigid hull does not hold, measured beside it); halved steps converge on one
// strike; a seek replays it bit for bit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CrushSolver } from '../../dist/crush.js';
import { TerrainBed } from '../../dist/earth.js';
import {
  addBodyImpulse,
  addWeight,
  hullGirderCapacity,
  HullGirderSolver,
  sectionProperties,
  StationLoads,
  stationEdges,
} from '../../dist/hull-girder.js';
import { Physics } from '../../dist/index.js';
import {
  BODIES_FIELD,
  BODY_IMPULSES_FIELD,
  BODY_WORDS,
  IMPULSE_WORDS,
  PhysicsWorld,
  regionWords,
  RigidSolver,
  worldMemory,
} from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

const scene = JSON.parse(readFileSync(new URL('./fixtures/six-fathom-shoal.json', import.meta.url), 'utf8'));
const { shoal, ship, approach, bottom } = scene;
const L = ship.lengthBetweenPerpendiculars,
  B = ship.beam,
  D = ship.depth;
const MASS = ship.density * L * B * ship.draft * ship.blockCoefficient;
// The body's origin is its centre of mass at mid-depth; the keel is the plane y = -D / 2 in the body frame.
const KEEL = -D / 2;
// The hull's inertia is the girder's mass line's (M L^2 / 12 about y and z), so the girder's d'Alembert loads are the
// body's own; roll takes the box's.
const INERTIA = [(MASS * (B * B + D * D)) / 12, (MASS * L * L) / 12, (MASS * L * L) / 12];
const EDGES = stationEdges(-L / 2 - 0.5, L / 2 + 0.5, 72); // about 3 m stations, both end buckets empty
const LAST = EDGES.length - 1;
const SECONDS = 30;

/** The bed: the NCEI plateau with a Gaussian crest to the ENC least depth at the world origin (y up, water at 0). */
const bedShape = { columns: 120, rows: 40, width: 600, depth: 200, centre: [0, 0] };
const bedHeight = (x, z) =>
  -shoal.surroundDepth +
  (shoal.surroundDepth - shoal.leastDepth) * Math.exp(-(x * x + z * z) / (2 * shoal.crestRadius ** 2));

/** The proxy midship section of the scene config, as a HullSection (y up from the keel, z to port). */
function proxySection() {
  const s = scene.section;
  const source = { kind: 'proxy', note: s.source };
  const half = B / 2;
  const stiffened = { stiffener: s.stiffener, spacing: s.spacing, framing: 'longitudinal' };
  return {
    frameSpacing: s.frameSpacing,
    panels: [
      // Each stiffened panel runs so its stiffeners stand to its left, inside the box.
      { name: 'bottom', start: [-half, 0], end: [half, 0], thickness: s.bottomThickness, ...stiffened, source },
      { name: 'port side', start: [half, 0], end: [half, D], thickness: s.sideThickness, source },
      { name: 'deck', start: [half, D], end: [-half, D], thickness: s.deckThickness, ...stiffened, source },
      { name: 'starboard side', start: [-half, D], end: [-half, 0], thickness: s.sideThickness, source },
    ],
  };
}
const SECTION = proxySection();
const CAPACITY = hullGirderCapacity(SECTION, { count: 8, keel: KEEL });
const EI = (SECTION.young ?? 206e9) * sectionProperties(SECTION).inertia.vertical;

/** A vector turned by the unit quaternion [x, y, z, w], and taken back. */
const rotate = ([x, y, z, w], v) => {
  const tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
};
const unrotate = ([x, y, z, w], v) => rotate([-x, -y, -z, w], v);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const close = (got, want, relative, label) =>
  assert.ok(
    Math.abs(got - want) <= relative * Math.max(Math.abs(want), 1e-30),
    `${label}: ${got} against ${want} (relative ${relative})`,
  );

await Physics.load({ threads: false });

/**
 * The grounding world at `hz` steps a second: the TerrainBed shoal, the hull as a rigid body, its bottom stations as
 * continuous crush ground patches, and the girder whose load function takes the crush's contact row for the hull and
 * the hull's own inertia. `ledger` gathers, step by step, the contact impulse put on the stations (world axes), the
 * girder's peak vertical moment and elastic strain energy, and how far the far end is from closing.
 */
function grounding(hz = 60) {
  const zero = [0, 0, 0];
  const level = Math.log2(hz / 60);
  const world = new PhysicsWorld({ rate: { num: hz, den: 1 }, gravity: zero, memory: worldMemory(false) });
  const physics = new Physics(null, { arena: world.arena, gravity: zero, fixedTimestep: 1 / hz });
  // The keel at the stated trough below its draft, moving down; the bow station starts 20 m short of the crest.
  const hull = physics.addBody(null, {
    position: [-bottom.span / 2 - 20, -(ship.draft + approach.trough) - KEEL, 0],
    linearVelocity: [approach.speed, approach.heaveRate, 0],
    colliders: {
      shape: 'box',
      halfExtents: [L / 2, D / 2, B / 2],
      sensor: true,
      massProperties: { mass: MASS, centerOfMass: zero, principalInertia: INERTIA },
    },
  });
  const crush = new CrushSolver({ terrain: bedShape, rate: level });
  const capacity = physics.kernel.capacity;
  world.add(new TerrainBed(), { ...bedShape, elevations: bedHeight });
  world.add(new RigidSolver(), { physics, capacity });
  world.add(crush, {
    bodyCapacity: capacity,
    patches: [],
    groundPatches: Array.from({ length: bottom.stations }, (_, k) => ({
      body: hull.row,
      anchor: [-bottom.span / 2 + (k * bottom.span) / (bottom.stations - 1), KEEL, 0],
      normal: [0, -1, 0],
      material: bottom.material,
      response: 'continuous',
    })),
  });
  world.couple(['bed', 'rigid', crush.id], 'staggered');
  const ledger = { impulse: [0, 0, 0], peakMoment: 0, strain: 0, peakStrain: 0, closure: 0, sameTick: true };
  // Reading the crush's damage field orders the girder after the crush in each tick, so it sees this tick's contact.
  const girder = new HullGirderSolver({ rate: level, reads: [BODIES_FIELD, crush.damageField] });
  world.add(girder, {
    edges: EDGES,
    capacities: [CAPACITY],
    loads: ({ loads, context, h, tick }) => {
      ledger.sameTick &&= context.inputs.get(crush.damageField.name).tick === tick;
      const port = context.inputs.get(BODIES_FIELD.name);
      const bodies = regionWords(port.region.memory ?? world.memory, port.region);
      const reactions = crush.exportPorts(tick).find((p) => p.field === BODY_IMPULSES_FIELD.name).region;
      const contact = addBodyImpulse(loads, bodies, regionWords(world.memory, reactions), hull.row, h, KEEL);
      // The hull's own motion under that contact (nothing else pushes it here), as d'Alembert inertia on the mass line.
      const at = hull.row * BODY_WORDS;
      const rotation = [bodies[at + 3], bodies[at + 4], bodies[at + 5], bodies[at + 6]];
      addWeight(loads, [{ mass: MASS, from: -L / 2, to: L / 2 }], {
        gravity: zero,
        motion: {
          acceleration: contact.force.map((f) => f / MASS),
          angularVelocity: unrotate(rotation, [bodies[at + 13], bodies[at + 14], bodies[at + 15]]),
          angularAcceleration: contact.moment.map((m, i) => m / INERTIA[i]),
        },
      });
      const inWorld = rotate(rotation, contact.force);
      for (let i = 0; i < 3; i++) ledger.impulse[i] += inWorld[i] * h;
    },
  });
  let frame = 0;
  /** Steps on, and after each step adds the girder's elastic strain energy, the sum of M^2 dx / 2 EI. */
  const advance = (frames) => {
    for (let f = 0; f < frames; f++) {
      world.advance(++frame);
      let u = 0,
        peak = 0;
      for (let k = 1; k < LAST; k++) {
        const m = girder.read(k).vertical;
        u += (m * m * (EDGES[k + 1] - EDGES[k - 1])) / 2 / (2 * EI);
        peak = Math.max(peak, Math.abs(m));
      }
      ledger.strain = u;
      ledger.peakStrain = Math.max(ledger.peakStrain, u);
      ledger.peakMoment = Math.max(ledger.peakMoment, peak);
      const end = girder.read(LAST);
      ledger.closure = Math.max(ledger.closure, Math.abs(end.vertical), Math.abs(end.shearVertical) * L);
    }
  };
  return { world, physics, hull, crush, girder, ledger, advance };
}

const kinetic = (hull) => {
  const v = hull.linearVelocity,
    w = unrotate(hull.rotation, hull.angularVelocity);
  return (
    0.5 * MASS * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) +
    0.5 * (INERTIA[0] * w[0] ** 2 + INERTIA[1] * w[1] ** 2 + INERTIA[2] * w[2] ** 2)
  );
};

/** The whole pass over the shoal at `hz`: its ledgers, the crush records and the girder's peaks. */
function pass(hz) {
  const run = grounding(hz);
  const { physics, hull, crush, girder, ledger, advance } = run;
  try {
    const kineticIn = kinetic(hull),
      momentumIn = hull.linearVelocity.map((v) => v * MASS);
    advance(SECONDS * hz);
    const patches = Array.from({ length: bottom.stations }, (_, i) => crush.read(i));
    return {
      ...ledger,
      kineticIn,
      kineticOut: kinetic(hull),
      momentum: hull.linearVelocity.map((v, i) => v * MASS - momentumIn[i]),
      work: patches.reduce((s, p) => s + p.absorbedEnergy, 0),
      impacts: patches.reduce((s, p) => s + p.impacts, 0),
      peakUtilisation: Math.max(...Array.from({ length: EDGES.length }, (_, k) => girder.read(k).peakUtilisation)),
      breaks: girder.breaks(),
    };
  } finally {
    physics.dispose();
  }
}
const PASSES = new Map();
const passAt = (hz) => PASSES.get(hz) ?? PASSES.set(hz, pass(hz)).get(hz);

test('the shoal scene config holds the charted least depth, and still water clears it by the draft margin', () => {
  assert.equal(shoal.leastDepth, 9.6);
  assert.ok(shoal.surroundDepth > shoal.leastDepth);
  close(bedHeight(0, 0), -shoal.leastDepth, 1e-12, 'crest');
  close(shoal.leastDepth - ship.draft, 1.27, 1e-9, 'still-water clearance');
  assert.ok(approach.trough > shoal.leastDepth - ship.draft, 'the stated trough reaches the crest');
});

test("addBodyImpulse puts a rigid row's impulse on the stations in the body's axes, at its line of action", () => {
  // Row 1 of two: the body at p, turned 0.3 rad about z then 0.2 about x, its centre of mass off its origin.
  const bodies = new Float32Array(2 * BODY_WORDS);
  const impulses = new Float64Array(2 * IMPULSE_WORDS);
  const half = (a) => [Math.sin(a / 2), Math.cos(a / 2)];
  const [sz, cz] = half(0.3),
    [sx, cx] = half(0.2);
  const q = Array.from([cz * sx, -sz * sx, sz * cx, cz * cx], Math.fround); // about z, then about x (world)
  const p = [10, -3, 2],
    cBody = [4, 1, -0.5];
  const c = rotate(q, cBody).map((v, i) => v + p[i]);
  bodies.set([...p, ...q, ...c], BODY_WORDS);
  const J = [2e5, 3e7, -1e5],
    Lc = [4e6, -2e7, 9e8];
  impulses.set([...J, ...Lc], IMPULSE_WORDS);
  const h = 1 / 60;
  const loads = new StationLoads(EDGES);
  const got = addBodyImpulse(loads, bodies, impulses, 1, h, KEEL);
  // What the row holds, in f64: its own f32 pose (not exactly of unit length, so normalised) and centre.
  const raw = Array.from(bodies.subarray(BODY_WORDS + 3, BODY_WORDS + 7));
  const pose = raw.map((v) => v / Math.hypot(...raw));
  const centre = unrotate(
    pose,
    [0, 1, 2].map((i) => bodies[BODY_WORDS + 7 + i] - bodies[BODY_WORDS + i]),
  );
  const force = unrotate(pose, J).map((v) => v / h);
  const moment = unrotate(pose, Lc).map((v) => v / h);
  for (let i = 0; i < 3; i++) {
    close(got.force[i], force[i], 1e-12, `force ${i}`);
    close(got.moment[i], moment[i], 1e-12, `moment ${i}`);
    close(got.centre[i], centre[i], 1e-12, `centre ${i}`);
  }
  // The stations hold the force exactly, and its moment about the body's origin (c x F + M).
  const sum = (words, i) => words.reduce((s, v, k) => (k % 3 === i ? s + v : s), 0);
  const about = cross(centre, force).map((v, i) => v + moment[i]);
  for (let i = 0; i < 3; i++) {
    close(sum(loads.force, i), force[i], 1e-12, `station force ${i}`);
    close(sum(loads.torque, i), about[i], 1e-9, `station moment ${i}`);
  }
  // Placed where the line of action meets the keel plane: the bucket of that crossing holds it all.
  const line = cross(force, moment).map((v, i) => centre[i] + v / (force[0] ** 2 + force[1] ** 2 + force[2] ** 2));
  const x = line[0] + ((KEEL - line[1]) / force[1]) * force[0];
  const b = loads.bucket(x);
  for (let i = 0; i < 3; i++) close(loads.force[3 * b + i], force[i], 1e-12, `bucket ${b} force ${i}`);
  assert.throws(() => addBodyImpulse(loads, bodies, impulses, 2, h), /body row/);
  assert.throws(() => addBodyImpulse(loads, bodies, impulses, 1, 0), /step length/);
});

test('the crush contact rows reach the girder on the shoal: the stations carry the impulse the hull takes, and the free girder closes', () => {
  const run = passAt(60);
  assert.equal(run.sameTick, true, 'the girder reads the crush rows of its own tick');
  assert.ok(run.impacts >= 2, `the bottom strikes the crest (${run.impacts} impacts)`);
  // Impulse ledger: what the stations carried over the pass is what the hull's momentum took (f32 velocities).
  const scale = MASS * approach.speed;
  for (let i = 0; i < 3; i++)
    assert.ok(
      Math.abs(run.impulse[i] - run.momentum[i]) <= 1e-6 * scale,
      `axis ${i}: stations ${run.impulse[i]} against momentum ${run.momentum[i]}`,
    );
  assert.ok(run.impulse[1] > 1e7, `the shoal lifts the hull (${run.impulse[1]} N s)`);
  // A free hull in balance with its own inertia: the far end's moment and shear close to 2e-6 of the peak moment.
  assert.ok(run.closure <= 2e-6 * run.peakMoment, `closure ${run.closure} against peak ${run.peakMoment}`);
  // The girder decides: a break happens exactly when a station's utilisation reached 1.
  assert.equal(run.breaks.length > 0, run.peakUtilisation >= 1);
});

test('the energy ledger: kinetic energy in is crush work, the implicit contact step, and what remains; the girder strain is measured beside it', () => {
  const runs = [60, 120, 240].map(passAt);
  const loss = runs.map((r) => r.kineticIn - r.kineticOut - r.work);
  for (const [k, r] of runs.entries()) {
    assert.ok(r.work > 0, 'the bottom is crushed');
    assert.ok(loss[k] > 0 && loss[k] < 1.5e-3 * r.kineticIn, `step ${k}: unaccounted ${loss[k]} of ${r.kineticIn}`);
  }
  // What is left is the contact's backward Euler step, first order in h: it halves when the step halves.
  for (const k of [1, 2]) {
    const ratio = loss[k - 1] / loss[k];
    assert.ok(ratio > 1.8 && ratio < 2.2, `halving the step divides the loss by ${ratio}`);
  }
  // The girder's elastic strain a rigid hull does not hold: under half a percent of the kinetic energy at its peak.
  for (const r of runs) assert.ok(r.peakStrain < 5e-3 * r.kineticIn, `peak strain ${r.peakStrain}`);
});

test('halved steps converge on one strike: the peak moment and utilisation move by under 1 % from 120 to 240 Hz', () => {
  const [a, b, c] = [60, 120, 240].map(passAt);
  for (const key of ['peakMoment', 'peakUtilisation']) {
    close(c[key], b[key], 1e-2, `${key} 120 against 240 Hz`);
    assert.ok(Math.abs(c[key] - b[key]) < 0.6 * Math.abs(b[key] - a[key]), `${key} converges`);
  }
});

test('a seek replays the grounding bit for bit', () => {
  const made = [];
  try {
    seekEqualsContinuous(
      () => {
        const run = grounding(60);
        made.push(run.physics);
        return run.world;
      },
      { at: 30, frames: 90 },
    );
  } finally {
    for (const physics of made) physics.dispose();
  }
});
