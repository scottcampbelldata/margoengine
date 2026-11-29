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
  faceWave,
  facesField,
  freeAirEquivalent,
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

/** A stand-in for a structure: it writes the six faces of a box body once, as BREAK-02's Structure does each step. */
class FacesWriter {
  constructor(id, faces) {
    this.id = id;
    this.field = facesField(id);
    this.faces = faces;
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
  const writer = new FacesWriter('house', boxFaces(body.row));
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
  const pushed = [0, 0, 0];
  let frontTaken = 0;
  for (let f = 1; f <= 30; f++) {
    world.advance(f);
    frontTaken += blast.faceLoad(0)[1];
    // The inward impulses each step, against the outward normals: the body's momentum.
    for (let i = 0; i < faces.length; i++)
      for (let k = 0; k < 3; k++) pushed[k] += -faces[i][4 + k] * blast.faceLoad(i)[1];
  }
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
  const front = blastAt(energy, x0);
  const frontWave = faceWave(front, 1, H, W, 0, ambient, c0);
  const frontTotal = H * W * faceImpulse(frontWave, 1);
  // The front took that, and its first wave and peak are the reflected shock's at 20 m.
  const [, , arrival, peak] = blast.faceLoad(0);
  assert.ok(Math.abs(arrival - (0.05 + front.arrival)) < 1e-12);
  assert.ok(Math.abs(peak / front.reflected - 1) < 1e-9, `front peak ${peak} against ${front.reflected}`);
  // The sides cancel across.
  assert.ok(Math.abs(body.linearVelocity[2]) < 1e-9 * Math.abs(body.linearVelocity[0]));
  // The rear is reached later than the front, by the envelope's depth and the climb over its roof edge.
  assert.ok(blast.faceLoad(1)[2] > arrival + L / (2 * c0));
  assert.ok(Math.abs(frontTaken - frontTotal) < 1e-9 * Math.abs(frontTotal), `front ${frontTaken} against ${frontTotal}`);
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
  const front = physics.addBody(null, { position: [24, 0, 0], colliders: { shape: 'box', halfExtents: [4, 3, 5], mass: 1e7 } });
  const back = physics.addBody(null, { position: [44, 0, 0], colliders: { shape: 'box', halfExtents: [4, 3, 5], mass: 1e7 } });
  const shifted = (row, dx, env) =>
    boxFaces(row).map((f) => {
      const g = [...f];
      g[1] += dx;
      g[8] = env;
      return g;
    });
  const writer = new FacesWriter('row', [...shifted(front.row, 0, 0), ...shifted(back.row, 20, 1)]);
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
  const open = blastAt(energy, 40);
  assert.ok(blast.faceLoad(5)[3] < 0.9 * open.reflected, `${blast.faceLoad(5)[3]} against ${open.reflected}`);
  assert.ok(blast.faceLoad(5)[2] > 0.05 + open.arrival, 'it arrives later, round the edge');
  // Across the gap the second building's front faces the charge and reflects a wave back onto the first one's rear wall.
  assert.ok(blast.counts.reflections > 0);
  assert.ok(blast.counts.faceWaves >= 10);
});
