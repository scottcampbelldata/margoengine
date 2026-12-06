// A structure's room for a blast to fill (BREAK-02 with FIRE-04's leakage): a brick house publishes its walls' inner faces
// as the room's (their envelope word -1 - id), its volume and its windows as vents, each glazed by a pane that breaks at its
// breaking pressure and opens its vent as it does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ENVELOPE_WORDS } from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import {
  brickHouse,
  brickHouseConnections,
  brickHouseEnclosure,
  STRUCTURAL_MATERIALS,
  STRUCTURE_ENVELOPE_WORDS,
  STRUCTURE_FACE_WORDS,
  STRUCTURE_VENT_WORDS,
  StructureSolver,
} from '../../dist/structure.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load();

/** A one-storey house 5 by 4 m (glazed unless `glazing` is false), its room, and a world it stands in. */
function house(glazing) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    options = {
      centre: [0, 0, 0],
      width: 5,
      depth: 4,
      storeys: 1,
      ...(glazing === false ? { glazing } : {}),
    },
    elements = brickHouse(options),
    enclosure = brickHouseEnclosure(options),
    structure = new StructureSolver('house'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
      .add(structure, {
        physics,
        elements,
        connections: brickHouseConnections(options),
        ground: 0,
        enclosure,
        envelope: 3,
      })
      .add(new RigidSolver(), { physics });
  return { physics, structure, world, elements, enclosure };
}

/** The room's published row and its vents' rows, read from the structure's fields' regions through `faces()`'s host. */
const fields = (structure) => ({
  envelope: structure.room(),
  vents: structure.ventRows(),
});

test("a house publishes its walls' inner faces as its room's, its volume and its windows as vents", () => {
  const { structure, enclosure } = house(),
    rows = structure.faces(),
    { min, max } = enclosure.interior,
    inside = (p) => [0, 1, 2].every((k) => p[k] > min[k] && p[k] < max[k]);
  let inner = 0,
    outer = 0;
  for (let k = 0; k < rows.length; k += STRUCTURE_FACE_WORDS) {
    if (rows[k + 7] === 0) continue;
    const c = [rows[k + 1], rows[k + 2], rows[k + 3]],
      n = [rows[k + 4], rows[k + 5], rows[k + 6]],
      step = [c[0] + 0.01 * n[0], c[1] + 0.01 * n[1], c[2] + 0.01 * n[2]];
    if (rows[k + 8] === -1 - 3) {
      inner++;
      // An inner face looks into the room and carries no envelope sizes.
      assert.ok(inside(step), `inner face at ${c} looks into the room`);
      assert.deepEqual([rows[k + 9], rows[k + 10], rows[k + 11]], [0, 0, 0]);
    } else {
      outer++;
      assert.equal(rows[k + 8], 3);
      assert.ok(!inside(step), `outer face at ${c} looks out`);
    }
  }
  assert.ok(inner > 20 && outer > 20, `${inner} inner and ${outer} outer faces`);
  // The room: 4.55 by 3.55 m inside the walls, 2.7 m high. Its vents: the four windows, glazed so not open yet, and a breach
  // for each element of the envelope, shut while it stands.
  const { envelope, vents } = fields(structure),
    count = vents.length / STRUCTURE_VENT_WORDS,
    open = (rows) => rows.reduce((sum, _, k) => (k % STRUCTURE_VENT_WORDS === 8 ? sum + rows[k] : sum), 0);
  assert.equal(envelope.length, STRUCTURE_ENVELOPE_WORDS);
  assert.ok(Math.abs(envelope[1] - 4.55 * 3.55 * 2.7) < 1e-9, `volume ${envelope[1]}`);
  assert.deepEqual([envelope[0], envelope[2]], [3, count]);
  // Fixed in the world (-1), with its interior box: what the blast's echoes and opening share read (FIRE-04's layout).
  assert.equal(envelope[3], -1);
  const box = [0, 1, 2].map((i) => envelope[7 + i] - envelope[4 + i]).sort((x, y) => x - y);
  assert.ok(
    Math.abs(box[0] - 2.7) < 1e-9 && Math.abs(box[1] - 3.55) < 1e-9 && Math.abs(box[2] - 4.55) < 1e-9,
    `box ${box}`,
  );
  assert.equal(STRUCTURE_ENVELOPE_WORDS, ENVELOPE_WORDS);
  assert.ok(count > 4 + 20, `${count} vents`);
  assert.equal(open(vents), 0, 'nothing open while the panes and walls stand');
  // Each window moves with the wall element it is cut in (a body row), each breach stands fixed in the world (-1).
  for (let k = 0; k < count; k++) {
    const row = vents.slice(k * STRUCTURE_VENT_WORDS, (k + 1) * STRUCTURE_VENT_WORDS);
    assert.equal(row[0], 3);
    assert.ok(Math.abs(Math.hypot(row[5], row[6], row[7]) - 1) < 1e-9, 'a unit normal');
    if (k < 4) assert.ok(row[1] >= 0, `window ${k} moves with its wall`);
    else assert.equal(row[1], -1, `breach ${k} stands in the world`);
  }
  // Unglazed, the windows are open from the start: 4 of 1.44 m^2.
  assert.ok(Math.abs(open(fields(house(false).structure).vents) - 4 * 1.44) < 1e-9);
});

test('a pane breaks at its breaking pressure, lets go of its frame and opens its vent', () => {
  const { physics, structure, world, elements, enclosure } = house(),
    breaks = STRUCTURAL_MATERIALS.glassAnnealed.glazing.breaks,
    pane = elements.findIndex((e) => e.material.glazing),
    vent = enclosure.vents.findIndex(
      (v) => Math.hypot(v.centre[0] - elements[pane].position[0], v.centre[1] - elements[pane].position[1]) < 0.1,
    ),
    n = enclosure.vents[vent].normal,
    area = enclosure.vents[vent].width * enclosure.vents[vent].height;
  world.advance(72);
  // A pressure on the pane's outer face, rising slowly beside the pane's own ringing (a quarter of its breaking pressure a
  // second, 0.4 percent a frame): inward, against n.
  let broke = null;
  for (let frame = 73; frame <= 72 + 60 * 8 && broke === null; frame++) {
    const p = breaks * 0.25 * ((frame - 72) / 60);
    structure.bodies[pane].resetForces().addForce([-n[0] * p * area, -n[1] * p * area, -n[2] * p * area]);
    world.advance(frame);
    if (fields(structure).vents[vent * STRUCTURE_VENT_WORDS + 8] > 0) broke = p;
  }
  assert.ok(broke !== null, 'the pane broke');
  assert.ok(Math.abs(broke / breaks - 1) < 0.05, `broke at ${broke} Pa against ${breaks}`);
  assert.equal(fields(structure).vents[vent * STRUCTURE_VENT_WORDS + 8], area, 'its vent is open');
  void physics;
});

test('an element of the envelope thrown from its place opens its breach, the hole it leaves', () => {
  const { structure, world, elements } = house(),
    vents = () => structure.ventRows(),
    count = vents().length / STRUCTURE_VENT_WORDS;
  world.advance(72);
  // Throw a brick of the front wall's bottom course (element 0, on the envelope) far from its place.
  const before = vents();
  assert.ok(!elements[0].material.glazing);
  structure.bodies[0].applyImpulseAtPoint([0, 0, -4000], structure.bodies[0].position);
  world.advance(72 + 60);
  const after = vents();
  let opened = 0;
  for (let k = 4; k < count; k++) {
    assert.equal(before[k * STRUCTURE_VENT_WORDS + 8], 0, 'shut while it stood');
    if (after[k * STRUCTURE_VENT_WORDS + 8] > 0) opened++;
  }
  assert.ok(opened >= 1, `${opened} breaches opened`);
  // The windows stay shut: their panes still stand.
  for (let k = 0; k < 4; k++) assert.equal(after[k * STRUCTURE_VENT_WORDS + 8], 0);
});
