// The blast on a structure's faces (FIRE-04 into BREAK-02): a structure publishes its exposed faces in a `'<id>:faces'`
// field; the blast loads its body face by face (not as a box), applies each face's inward impulse at the face's centre, and
// writes each face's pressure, impulse, arrival and peak to its `'<id>:faceLoads'` field, at any frame rate and through a
// snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlastSolver,
  blastAt,
  chargeEnergy,
  ExplosionSolver,
  energyBudget,
  FACE_LAYOUT,
  FACE_WORDS,
  faceImpulse,
  facePressure,
  faceWave,
  facesField,
  freeAirEquivalent,
  reflectionCoefficient,
} from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0];
// 100 kg at 20 m (Z about 4): the positive phase outweighs the negative (past Z 8 the chart's negative impulse is the larger).
const charge = { position: [0, 0, 0], time: 0.05, mass: 100 };
const energy = freeAirEquivalent(energyBudget(chargeEnergy(100), 0));
const ambient = 101325,
  c0 = Math.sqrt(1.4 * 287.05 * 288.15);

/** The vector v turned by the inverse of the unit quaternion q (x, y, z, w). */
function unturn(q, v) {
  const [x, y, z, w] = [-q[0], -q[1], -q[2], q[3]],
    t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [
    v[0] + w * t[0] + (y * t[2] - z * t[1]),
    v[1] + w * t[1] + (z * t[0] - x * t[2]),
    v[2] + w * t[2] + (x * t[1] - y * t[0]),
  ];
}

/**
 * A stand-in for a structure: it writes its faces once, as BREAK-02's Structure does, given here in world axes for the
 * bodies' poses as made (`bodies`) and written in each body's frame (FACE_LAYOUT 2).
 */
class FacesWriter {
  constructor(id, faces, bodies = []) {
    this.id = id;
    this.field = facesField(id);
    this.faces = faces.map((f) => {
      const body = bodies.find((b) => b.row === f[0]);
      if (!body) return f;
      const q = body.rotation,
        p = body.position,
        c = unturn(q, [f[1] - p[0], f[2] - p[1], f[3] - p[2]]),
        n = unturn(q, [f[4], f[5], f[6]]);
      return [f[0], ...c, ...n, ...f.slice(7)];
    });
  }
  describe() {
    return { id: this.id, rate: 0, stableRate: () => 0, fields: [{ field: this.field, access: 'write' }] };
  }
  init(host) {
    this.host = host;
    this.region = host.allocate('faces', this.faces.length * FACE_WORDS * 8, 'f64', FACE_LAYOUT);
    new Float64Array(host.memory.buffer, this.region.byteOffset, this.faces.length * FACE_WORDS).set(this.faces.flat());
  }
  step() {}
  exportPorts(tick) {
    return [{ field: this.field.name, region: this.region, tick, cell: [0, 0, 0] }];
  }
  importPorts() {}
  stateRegions() {
    return [this.region];
  }
  extraState() {
    return [];
  }
}

// A building 8 m deep along the blast, 10 m wide, 6 m tall, its front 20 m from the charge, as one body.
const H = 6,
  W = 10,
  L = 8,
  x0 = 20;
function boxFaces(row) {
  const cx = x0 + L / 2;
  // [row, centre, normal, area, envelope, H, W, depth]
  return [
    [row, x0, 0, 0, -1, 0, 0, H * W, 0, H, W, L], // front
    [row, x0 + L, 0, 0, 1, 0, 0, H * W, 0, H, W, L], // rear
    [row, cx, 0, W / 2, 0, 0, 1, H * L, 0, H, W, L], // side
    [row, cx, 0, -W / 2, 0, 0, -1, H * L, 0, H, W, L], // side
    [row, cx, H / 2, 0, 0, 1, 0, W * L, 0, H, W, L], // roof
  ];
}

function make({ rate = { num: 60, den: 1 }, mass = 1e7 } = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const body = physics.addBody(null, {
    position: [x0 + L / 2, 0, 0],
    colliders: { shape: 'box', halfExtents: [L / 2, H / 2, W / 2], mass },
  });
  const writer = new FacesWriter('house', boxFaces(body.row), [body]);
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field });
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [charge] })
    .add(writer, {})
    .add(blast, { physics, groundHeight: null })
    .couple(['blast', 'rigid'], 'staggered');
  return { body, blast, world, faces: boxFaces(body.row) };
}

test("a structure's body loads through its faces: the impulses it took are the faces' own, the front's peak is reflected", () => {
  const { body, blast, world, faces } = make();
  world.advance(30);
  // The inward impulses so far, against the outward normals: the body's momentum.
  const pushed = [0, 0, 0],
    frontTaken = blast.faceLoad(0)[1];
  for (let i = 0; i < faces.length; i++)
    for (let k = 0; k < 3; k++) pushed[k] += -faces[i][4 + k] * blast.faceLoad(i)[1];
  const p = body.linearVelocity[0] * 1e7;
  assert.ok(p > 0, 'pushed away from the charge');
  for (let k = 0; k < 3; k++)
    assert.ok(
      Math.abs(body.linearVelocity[k] * 1e7 - pushed[k]) < 1e-6 * p,
      `body ${body.linearVelocity[k] * 1e7} N s against the faces' ${pushed[k]} on axis ${k}`,
    );
  assert.equal(blast.counts.loads, 0, 'not loaded as a box');
  assert.ok(blast.counts.faceLoads > 0);
  // Each face's total against face-load.ts on its own: the front at its centre, a side from its near edge across its span.
  const front = blastAt(energy, x0, {}, true);
  // The front where the body has carried it (the faces ride their body): its distance and incidence now.
  const at = [body.position[0] - L / 2, body.position[1], body.position[2]],
    r = Math.hypot(...at),
    frontWave = faceWave(blastAt(energy, r, {}, true), at[0] / r, H, W, 0, ambient, c0);
  const frontTotal = H * W * faceImpulse(frontWave, 1);
  // The front took that, and its first wave and peak are the reflected shock's at 20 m.
  const [, , arrival, peak] = blast.faceLoad(0);
  assert.ok(Math.abs(arrival - (0.05 + front.arrival)) < 1e-12);
  assert.ok(Math.abs(peak / front.reflected - 1) < 1e-9, `front peak ${peak} against ${front.reflected}`);
  // The sides cancel across.
  assert.ok(Math.abs(body.linearVelocity[2]) < 1e-9 * Math.abs(body.linearVelocity[0]));
  // The rear is reached later than the front, by the envelope's depth and the climb over its roof edge.
  assert.ok(blast.faceLoad(1)[2] > arrival + L / (2 * c0));
  assert.ok(
    // The face rode its body some way after its load was last worked out: within the chart's change over that drift.
    Math.abs(frontTaken - frontTotal) < (1e-9 + (5 * Math.hypot(at[0] - x0, at[1], at[2])) / r) * Math.abs(frontTotal),
    `front ${frontTaken} against ${frontTotal}`,
  );
});

test('the faces carry on at any frame rate and through a snapshot', () => {
  frameRateIndependent((rate) => make({ rate }).world, { seconds: 1 });
  seekEqualsContinuous(() => make({ rate: { num: 24, den: 1 } }).world);
});

test('faces must be faces fields, and their structure goes into the world first', () => {
  const coded = (error) => error?.code === 'unsupported' && error.message.includes('errors#explosives');
  const source = new ExplosionSolver('c3');
  assert.throws(() => new BlastSolver(source.explosionsField, 'b3', { faces: source.explosionsField }), coded);
  const physics = new Physics(null, { gravity: zero });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [charge] });
  assert.throws(
    () => world.add(new BlastSolver(source.explosionsField, 'b3', { faces: facesField('nobody') }), { physics }),
    (error) => error?.code === 'unsupported' || /nobody/.test(error?.message ?? ''),
  );
});

test('a building behind another is shielded, and its front reflects a second wave onto the first one across the gap', () => {
  // Two buildings in a row along x: the second's front is in the first's shadow.
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const front = physics.addBody(null, {
    position: [24, 0, 0],
    colliders: { shape: 'box', halfExtents: [4, 3, 5], mass: 1e7 },
  });
  const back = physics.addBody(null, {
    position: [44, 0, 0],
    colliders: { shape: 'box', halfExtents: [4, 3, 5], mass: 1e7 },
  });
  const shifted = (row, dx, env) =>
    boxFaces(row).map((f) => {
      const g = [...f];
      g[1] += dx;
      g[8] = env;
      return g;
    });
  const writer = new FacesWriter('row', [...shifted(front.row, 0, 0), ...shifted(back.row, 20, 1)], [front, back]);
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [charge] })
    .add(writer, {})
    .add(blast, { physics, groundHeight: null });
  world.advance(30);
  assert.ok(blast.counts.shadowed > 0);
  // The second building's front (row 5) peaks below what it would take in the open at 40 m.
  const open = blastAt(energy, 40, {}, true);
  assert.ok(blast.faceLoad(5)[3] < 0.9 * open.reflected, `${blast.faceLoad(5)[3]} against ${open.reflected}`);
  assert.ok(blast.faceLoad(5)[2] > 0.05 + open.arrival, 'it arrives later, round the edge');
  // Across the gap the second building's front faces the charge and reflects a wave back onto the first one's rear wall.
  assert.ok(blast.counts.reflections > 0);
  assert.ok(blast.counts.faceWaves >= 10);
});

function twoBuildings() {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const first = physics.addBody(null, {
    position: [24, 0, 0],
    colliders: { shape: 'box', halfExtents: [4, 3, 5], mass: 1e7 },
  });
  const second = physics.addBody(null, {
    position: [64, 0, 0],
    colliders: { shape: 'box', halfExtents: [4, 3, 5], mass: 1e7 },
  });
  const shifted = (row, dx, env) =>
    boxFaces(row).map((f) => {
      const g = [...f];
      g[1] += dx;
      g[8] = env;
      return g;
    });
  const writer = new FacesWriter('pair', [...shifted(first.row, 0, 0), ...shifted(second.row, 40, 1)], [first, second]);
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field });
  const world = new PhysicsWorld({ rate: { num: 240, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [charge] })
    .add(writer, {})
    .add(blast, { physics, groundHeight: null });
  return { world, blast };
}

test('work: a face costs nothing until a wave can have reached it', () => {
  const { world, blast } = twoBuildings();
  // A face is worked out once the shock could have reached it: its centre's distance less its building's height, width and
  // depth (all a bent or reflected path can save). Until then nothing is; while the shock is between the buildings only
  // the first building's five faces are.
  const bound = (r) => blastAt(energy, Math.max(r - (6 + 10 + 8), r * 1e-3), {}, true).arrival;
  const near = bound(20);
  const far = Math.min(...[60, 68, 64, 64, 64].map(bound));
  let frame = 0;
  while ((frame + 1) / 240 < 0.05 + near) world.advance(++frame);
  assert.equal(blast.counts.faceWaves, 0);
  let steps = 0;
  while ((frame + 1) / 240 < 0.05 + far) {
    const before = blast.counts.faceWaves;
    world.advance(++frame);
    // The blast steps finer than the frames while its wave is on the faces: at most five a step.
    const perFrame = Math.max(1, (60 * 2 ** world.levelOf('blast')) / 240);
    assert.ok(
      blast.counts.faceWaves - before <= 5 * perFrame,
      `frame ${frame}: ${blast.counts.faceWaves - before} face waves in ${perFrame} steps`,
    );
    steps++;
  }
  assert.ok(steps > 0 && blast.counts.faceWaves > 0);
});

test("sound and camera: the pressure behind a building is the bent wave's, and a series samples it", () => {
  const { world, blast } = twoBuildings();
  world.advance(240);
  // Straight behind the first building (in its shadow) and as far out to the side in the open.
  const behind = [34, 0, 0],
    open = [0, 0, 34];
  const peak = (point) => Math.max(...blast.pressureSeries(point, 0.05, 0.12, 20000));
  assert.ok(peak(behind) < 0.75 * peak(open), `behind ${peak(behind)} Pa, in the open ${peak(open)} Pa`);
  // In the open the series is the free blast's.
  assert.ok(Math.abs(peak(open) / blastAt(energy, 34, {}, true).overpressure - 1) < 0.02);
  const series = blast.pressureSeries(open, 0.05, 0.01, 1000);
  assert.equal(series.length, 10);
  assert.equal(series[3], Math.fround(blast.pressureAt(open, 0.05 + 3 / 1000)));
  assert.throws(
    () => blast.pressureSeries(open, 0, 0),
    (error) => error?.code === 'unsupported',
  );
});

function oneBody(colliders, rotation = [0, 0, 0, 1], extra = []) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const body = physics.addBody(null, { position: [20, 0, 0], rotation, colliders });
  const others = extra.map((o) => physics.addBody(null, o));
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [charge] })
    .add(blast, { physics, groundHeight: null })
    .couple(['blast', 'rigid'], 'staggered');
  world.advance(20);
  return { body, blast, others };
}

test('a rigid body loads on its own faces: a plate turned to the blast is pushed sideways, a sphere less than its box', () => {
  // A plate 4 m by 4 m and 0.2 m thick, turned 30 degrees about the vertical: its world-aligned box is symmetric, its
  // faces are not, so the blast pushes it across as well as away.
  const turn = Math.PI / 12;
  const plate = oneBody({ shape: 'box', halfExtents: [0.1, 2, 2], mass: 1e6 }, [
    0,
    Math.sin(turn),
    0,
    Math.cos(turn),
  ]).body;
  const [px, , pz] = plate.linearVelocity;
  assert.ok(px > 0 && Math.abs(pz) > 0.05 * px, `the turned plate: ${px}, ${pz}`);
  // A sphere 2 m across takes less than a cube 2 m across: its faces turn from the wave.
  const sphere = oneBody({ shape: 'sphere', radius: 1, mass: 1e6 }).body.linearVelocity[0];
  const cube = oneBody({ shape: 'box', halfExtents: [1, 1, 1], mass: 1e6 }).body.linearVelocity[0];
  assert.ok(sphere > 0 && sphere < cube, `sphere ${sphere}, cube ${cube}`);
});

test('a rigid body shields the one behind it and reflects onto the one in front', () => {
  const box = { shape: 'box', halfExtents: [0.5, 2, 2], mass: 1e6 };
  const alone = oneBody(box).body.linearVelocity[0];
  // A wall-sized body 5 m nearer the charge: the box behind it takes the bent wave.
  const { body, blast } = oneBody(box, undefined, [
    { type: 'dynamic', position: [15, 0, 0], colliders: { shape: 'box', halfExtents: [0.5, 4, 4], mass: 1e9 } },
  ]);
  assert.ok(blast.counts.shadowed > 0);
  assert.ok(body.linearVelocity[0] < 0.8 * alone, `behind ${body.linearVelocity[0]} against ${alone} alone`);
  // A wall-sized body 5 m beyond it faces the charge and reflects a wave back onto the box's rear.
  const reflected = oneBody(box, undefined, [
    { type: 'dynamic', position: [25, 0, 0], colliders: { shape: 'box', halfExtents: [0.5, 4, 4], mass: 1e9 } },
  ]);
  assert.ok(reflected.blast.counts.reflections > 0);
  assert.ok(reflected.body.linearVelocity[0] < alone, 'the echo pushes back on its rear');
});

test('an element shielded inside a structure, named by a row of no area, takes no free-air box load', () => {
  // Two small bodies far behind the charge's line of sight of nothing: one named by the structure in a row of no area (an
  // inner joist of a house), one not. The blast loads the second as a box in the free air, and leaves the first alone.
  const run = (named) => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 }),
      inner = physics.addBody(null, {
        position: [20, 0, 0],
        colliders: { shape: 'box', halfExtents: [0.5, 0.1, 2], mass: 50 },
      }),
      rows = named ? [[inner.row, 20, 0, 0, 0, 1, 0, 0, 0, 6, 10, 8]] : [[-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]],
      writer = new FacesWriter('house', rows, [inner]),
      source = new ExplosionSolver('charge'),
      blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field }),
      world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
        .add(new RigidSolver(), { physics })
        .add(source, { charges: [charge] })
        .add(writer, {})
        .add(blast, { physics, groundHeight: null })
        .couple(['blast', 'rigid'], 'staggered');
    world.advance(30);
    return Math.hypot(...inner.linearVelocity);
  };
  assert.ok(run(false) > 0.01, 'unnamed, it is pushed as a box in the free air');
  assert.equal(run(true), 0, "named by the structure's row of no area, it takes nothing");
});

test('regression: a wall face takes its reflected load as the wave arrives, not at the end of a 60 Hz step', () => {
  // A wall 15 m from 80 kg of TNT (lane A's report on a block wall: the blast stepped at 60 Hz whatever the world's rate,
  // so the face's whole positive phase came to it in one lump up to 16.7 ms late, and its pressure, read at the step's
  // end, was the tail's 0.6 kPa where the reflected peak is about 164 kPa).
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 960 });
  const body = physics.addBody(null, {
    position: [15.1, 0, 0],
    colliders: { shape: 'box', halfExtents: [0.1, 5, 10], mass: 1e9 },
  });
  // [row, centre, normal, area, envelope, H, W, depth]: a front 10 m high and 20 m wide, so its clearing is long.
  const writer = new FacesWriter('wall', [[body.row, 15, 0, 0, -1, 0, 0, 200, 0, 10, 20, 0.2]], [body]);
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field });
  const world = new PhysicsWorld({ rate: { num: 960, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [{ position: [0, 0, 0], time: 0.05, mass: 80 }] })
    .add(writer, {})
    .add(blast, { physics, groundHeight: null })
    .couple(['blast', 'rigid'], 'staggered');
  const e = freeAirEquivalent(energyBudget(chargeEnergy(80), 0)),
    point = blastAt(e, 15, {}, false),
    wave = faceWave(point, 1, 10, 20, 0, ambient, c0),
    positive = 200 * faceImpulse(wave, point.duration),
    arrive = 0.05 + point.arrival;
  let firstPressure = null,
    half = null;
  for (let f = 1; f <= Math.ceil(960 * (arrive + point.duration + 0.01)); f++) {
    world.advance(f);
    const t = f / 960,
      [pressure, impulse] = blast.faceLoad(0);
    if (firstPressure === null && t > arrive) firstPressure = pressure;
    if (half === null && t >= arrive + point.duration / 2) half = impulse;
  }
  // In the first millisecond after arrival the face is near the reflected peak, not the tail.
  assert.ok(firstPressure > 0.7 * point.reflected, `${firstPressure} Pa against the reflected ${point.reflected}`);
  // Halfway through the positive phase most of its impulse is in: with the step's end at most 1/960 s off.
  const due = 200 * faceImpulse(wave, point.duration / 2);
  assert.ok(Math.abs(half / due - 1) < 0.15, `${half} N s halfway against ${due}`);
  assert.ok(half < positive);
  // It stepped finely while the wave was on the face, and is back at 60 Hz once both phases have passed.
  world.advance(Math.ceil(960 * (arrive + point.duration + point.reflectedNegativeDuration + 2 / 60)));
  assert.equal(world.levelOf('blast'), 0);
});

test("regression: a moving wall's faces are placed from its live pose, so the blast pushes through its centre", () => {
  // A wall sliding sideways at 13.4 m/s, its one front face published once in its own frame. Read in world axes as
  // published, the face stood where the wall had been: a metre off its centre by the time the wave came, so the blast
  // spun the wall about its upright axis (FACE_LAYOUT 1).
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 960 });
  const body = physics.addBody(null, {
    position: [15.1, 0, 0],
    linearVelocity: [0, 0, 13.4],
    colliders: { shape: 'box', halfExtents: [0.1, 2, 2], mass: 2000 },
  });
  const writer = new FacesWriter('wall', [[body.row, 15, 0, 0, -1, 0, 0, 16, 0, 4, 4, 0.2]], [body]);
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field });
  const world = new PhysicsWorld({ rate: { num: 960, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [{ position: [0, 0, 0], time: 0.05, mass: 80 }] })
    .add(writer, {})
    .add(blast, { physics, groundHeight: null })
    .couple(['blast', 'rigid'], 'staggered');
  world.advance(Math.round(960 * 0.2));
  const j = blast.faceLoad(0)[1],
    spin = Math.hypot(...body.angularVelocity),
    // A metre off the centre of a 4 m square slab of 2,000 kg (I = m (h^2 + w^2) / 12 about its upright axis).
    offCentre = (j * 1) / ((2000 * (16 + 0.04)) / 12);
  assert.ok(j > 0 && body.linearVelocity[0] > 0, `pushed away from the charge (${j} N s)`);
  assert.ok(spin < 1e-3 * offCentre, `spin ${spin} rad/s against ${offCentre} from a face a metre off centre`);
});

test('a faces field of layout 1 is refused with the fix named', () => {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  class OldWriter extends FacesWriter {
    init(host) {
      this.host = host;
      this.region = host.allocate('faces', FACE_WORDS * 8, 'f64', 1);
    }
  }
  const writer = new OldWriter('old', [[-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]]),
    source = new ExplosionSolver('charge'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
      .add(new RigidSolver(), { physics })
      .add(source, { charges: [charge] })
      .add(writer, {});
  assert.throws(
    () => world.add(new BlastSolver(source.explosionsField, 'blast', { faces: writer.field }), { physics }),
    /layout 1 .*body's own frame/,
  );
});

test("a sealed front never clears: square to the wave it takes the chart's reflected impulse, more than a free wall", () => {
  // A wall 2.2 m high and 5 m wide 15 m from 80 kg of TNT on the ground (DDESB TP 20, Table 2-8: the reflected impulse).
  const e = freeAirEquivalent(energyBudget(chargeEnergy(80), 0)),
    point = blastAt(e, 15, {}, true),
    sealed = faceWave(point, 1, 2.2, 5, 0, ambient, c0, true),
    free = faceWave(point, 1, 2.2, 5, 0, ambient, c0);
  const taken = faceImpulse(sealed, point.duration);
  assert.ok(
    Math.abs(taken / point.reflectedImpulse - 1) < 1e-4,
    `${taken} Pa s against the chart's ${point.reflectedImpulse}`,
  );
  assert.equal(sealed.clearing, Infinity);
  // A free wall clears round its edges (here in 11.5 ms of the 13.8 ms pulse) and takes less.
  assert.ok(faceImpulse(free, point.duration) < taken, 'a free wall clears round its edges and takes less');
  // Its peak is the reflected pressure, its pulse the side-on pulse's length.
  assert.ok(Math.abs(facePressure(sealed, 0) / point.reflected - 1) < 1e-12);

  // In a world: the sealed envelope's front takes it whole; the same wall unsealed takes the relieved load.
  const run = (unrelieved) => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 960 });
    const body = physics.addBody(null, {
      position: [15.1, 1.1, 0],
      colliders: { shape: 'box', halfExtents: [0.1, 1.1, 2.5], mass: 1e12 },
    });
    const writer = new FacesWriter('wall', [[body.row, 15, 1.1, 0, -1, 0, 0, 11, 0, 2.2, 5, 0.2]], [body]);
    const source = new ExplosionSolver('charge');
    const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.field, unrelieved });
    const world = new PhysicsWorld({ rate: { num: 960, den: 1 }, gravity: zero })
      .add(new RigidSolver(), { physics })
      .add(source, { charges: [{ position: [0, 0, 0], time: 0.05, mass: 80 }] })
      .add(writer, {})
      .add(blast, { physics })
      .couple(['blast', 'rigid'], 'staggered');
    let most = 0;
    for (let f = 1; f <= 960 * 0.12; f++) {
      world.advance(f);
      most = Math.max(most, blast.faceLoad(0)[1]);
    }
    return most / 11;
  };
  const whole = run([0]),
    relieved = run([]),
    at = blastAt(e, Math.hypot(15, 1.1), {}, true),
    cr = reflectionCoefficient(at.overpressure, Math.atan2(1.1, 15)),
    chart = (at.reflectedImpulse * cr * at.overpressure) / at.reflected;
  assert.ok(Math.abs(whole / chart - 1) < 0.02, `sealed ${whole} Pa s against the chart's ${chart} at its incidence`);
  assert.ok(relieved < whole, `relieved ${relieved} against sealed ${whole}`);
  for (const bad of [[-1], [0.5], 'all'])
    assert.throws(
      () => new BlastSolver(new ExplosionSolver('c').explosionsField, 'b', { unrelieved: bad }),
      /unrelieved/,
    );
});
