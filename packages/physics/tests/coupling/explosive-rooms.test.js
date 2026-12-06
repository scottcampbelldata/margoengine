// A blast filling a structure's rooms through their openings (FIRE-04, `BlastOptions.rooms`): the air through each opening
// as isentropic nozzle flow driven by the outside load at it, the room compressed adiabatically, its inner faces pushed out;
// checked on UFC 3-340-02's worked example and in a world, through a snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlastSolver,
  DISCHARGE_COEFFICIENT,
  ENVELOPE_WORDS,
  ExplosionSolver,
  envelopesField,
  FACE_LAYOUT,
  FACE_WORDS,
  facesField,
  fillRoom,
  INTERIOR_WORDS,
  VENT_WORDS,
  orificeCoefficient,
  ventMassFlow,
  ventsField,
} from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

await Physics.load();
const zero = [0, 0, 0],
  psi = 6894.757;

test("UFC 3-340-02's worked example: 9 ft^2 into 1,000 ft^3 under 3.5 psi falling to nothing in 55 ms", () => {
  // Example 2A-12 reads 1.41 psi inside at 27.5 to 33 ms by its leakage chart; nozzle flow at the measured sharp-edged
  // coefficient gives 1.45 psi at 32 ms (at Kirchhoff's constant 0.611, before 2026-12-05, 1.51 at 31 ms; the chart itself,
  // stepped finely, 1.26 psi at 35 ms).
  const area = 9 * 0.09290304,
    volume = 1000 * 0.028316847,
    outside = (t) => (t < 0.055 ? 3.5 * psi * (1 - t / 0.055) : 0),
    dt = 0.0005;
  let p = 0,
    peak = 0,
    at = 0;
  for (let t = 0; t < 0.1; t += dt) {
    p = fillRoom(volume, p, [{ area, from: outside(t), to: outside(t + dt) }], dt).pressure;
    if (p > peak) [peak, at] = [p, t + dt];
  }
  assert.ok(Math.abs(peak / (1.41 * psi) - 1) < 0.1, `${peak / psi} psi against UFC's 1.41`);
  assert.ok(at >= 0.0275 && at <= 0.035, `peak at ${1000 * at} ms against UFC's 27.5 to 33`);
  assert.ok(Math.abs(DISCHARGE_COEFFICIENT - Math.PI / (Math.PI + 2)) < 1e-15);
});

test('the flow chokes past the critical ratio, stops when the pressures meet, and a room rises to a steady push without overshoot', () => {
  const T = 288.15,
    choked = ventMassFlow(5e5, 1e5, T, 1, 1),
    // Choked: A p0 sqrt(g / (R T0)) (2 / (g + 1))^((g + 1) / (2 (g - 1))).
    closed = 5e5 * Math.sqrt(1.4 / (287.05 * T)) * (2 / 2.4) ** 3;
  assert.ok(Math.abs(choked / closed - 1) < 1e-12, `${choked} against ${closed}`);
  assert.equal(ventMassFlow(5e5, 4e5, T, 1, 1) < choked, true);
  assert.equal(ventMassFlow(1e5, 1e5, T, 1), 0);
  assert.equal(ventMassFlow(1e5, 2e5, T, 1), 0);
  let p = 0,
    last = 0;
  for (let i = 0; i < 400; i++) {
    p = fillRoom(10, p, [{ area: 0.1, from: 20000, to: 20000 }], 0.005).pressure;
    assert.ok(p >= last && p <= 20000 + 1e-6, `step ${i}: ${p} Pa`);
    last = p;
  }
  assert.ok(Math.abs(p - 20000) < 1, `${p} Pa after 2 s`);
  assert.throws(() => fillRoom(0, 0, [], 0.01), /volume/);
});

/**
 * A stand-in for a structure with a room: a heavy box body 15 m from the charge, its front (toward the charge) with a 1 m^2
 * window, a back wall whose inner face looks into the 40 m^3 room, all written once in the body's frame.
 */
class RoomWriter {
  constructor(body, { window = 1, room = [0, 40, 1, -1, 0, 0, 0, 0, 0, 0] } = {}) {
    this.id = 'house';
    this.body = body;
    this.window = window;
    this.room = room;
    this.fields = [facesField('house'), envelopesField('house'), ventsField('house')];
  }
  describe() {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: this.fields.map((field) => ({ field, access: 'write' })),
    };
  }
  init(host) {
    const write = (name, layout, rows) => {
      const region = host.allocate(name, rows.flat().length * 8, 'f64', layout);
      new Float64Array(host.memory.buffer, region.byteOffset, rows.flat().length).set(rows.flat());
      return region;
    };
    const r = this.body.row;
    // [row, offset, normal, area, envelope, H, W, depth]: the front outside, the back wall's inner face (into the room, -x).
    this.regions = [
      write('faces', FACE_LAYOUT, [
        [r, -2, 0, 0, -1, 0, 0, 20, 0, 4, 5, 4],
        [r, 1.9, 0, 0, -1, 0, 0, 20, -1, 0, 0, 0],
      ]),
      // [envelope, volume, vents, body row, box corners]: no box (its wall taken as a cube's face of its volume, no echoes).
      write('rooms', 1, [this.room]),
      // [envelope, body row, offset, outward normal, open area]: the window in the front.
      write('vents', 1, [[0, r, -2, 0, 0, -1, 0, 0, this.window]]),
    ];
  }
  step() {}
  exportPorts(tick) {
    return this.fields.map((field, i) => ({ field: field.name, region: this.regions[i], tick, cell: [0, 0, 0] }));
  }
  importPorts() {}
  stateRegions() {
    return this.regions;
  }
  extraState() {
    return [];
  }
}

function make({ window = 1, rate = 960, room } = {}) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 960 });
  const body = physics.addBody(null, {
    position: [17, 0, 0],
    colliders: { shape: 'box', halfExtents: [2, 2, 2.5], mass: 1e12 },
  });
  const writer = new RoomWriter(body, { window, ...(room ? { room } : {}) });
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: writer.fields[0], rooms: true });
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [{ position: [0, 0, 0], time: 0.05, mass: 80 }] })
    .add(writer, {})
    .add(blast, { physics, groundHeight: null })
    .couple(['blast', 'rigid'], 'staggered');
  return { world, blast, body };
}

test('a room fills through its window once the wave arrives, and its pressure pushes its inner face out', () => {
  const { world, blast } = make();
  let peak = 0,
    peakAt = 0,
    arrival = -1,
    integral = 0,
    most = 0,
    mostIntegral = 0;
  for (let f = 1; f <= 960 * 0.3; f++) {
    world.advance(f);
    const p = blast.interiorPressure(0);
    if (arrival < 0 && blast.faceLoad(0)[2] > 0) arrival = blast.faceLoad(0)[2];
    if (p > peak) [peak, peakAt] = [p, f / 960];
    integral += p / 960;
    // While the room fills the blast steps at 960 Hz, so the frames sample its pressure step by step.
    if (blast.faceLoad(1)[1] > most) [most, mostIntegral] = [blast.faceLoad(1)[1], integral];
  }
  const front = blast.faceLoad(0)[3];
  assert.ok(arrival > 0.05 && peakAt > arrival, `the room fills after the wave (${arrival} s), peaking at ${peakAt} s`);
  // A 1 m^2 window into 40 m^3 fills a few percent of the front's reflected peak in the pulse's 14 ms.
  assert.ok(peak > 0.01 * front && peak < 0.2 * front, `room ${peak} Pa against the front's ${front} Pa peak`);
  // The inner face (row 1) took the shock through the window and the room's pressure over its 20 m^2, pushing out of the
  // room (+x): never less than the fill alone, never the two added while the room is above ambient.
  assert.ok(most >= 20 * mostIntegral - 1e-6, `inner face ${most} N s against the fill's ${20 * mostIntegral}`);
  const face = blast.faceLoad(1);
  assert.ok(face[3] > peak, `the shock's ${face[3]} Pa reached the face before the fill's ${peak} Pa`);
  // Then the outside's negative phase draws the room down below the ambient and the push turns back.
  assert.ok(blast.faceLoad(1)[1] < most && integral < mostIntegral);
  // A closed room stays at the ambient.
  const shut = make({ window: 0 });
  shut.world.advance(960 * 0.3);
  assert.equal(shut.blast.interiorPressure(0), 0);
  assert.equal(INTERIOR_WORDS + ENVELOPE_WORDS + VENT_WORDS + FACE_WORDS, 34);
});

test('the rooms seek bit for bit through a snapshot', () => {
  seekEqualsContinuous(() => make().world, { frames: 120, at: 60, cap: 100000 });
});

test('rooms need the structure to write its rooms and openings', () => {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 }),
    source = new ExplosionSolver('charge');
  assert.throws(() => new BlastSolver(source.explosionsField, 'b', { rooms: true }), /faces fields/);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [{ position: zero, time: 1, mass: 1 }] });
  assert.throws(
    () =>
      world.add(new BlastSolver(source.explosionsField, 'b', { faces: facesField('none'), rooms: true }), { physics }),
    /none:faces/,
  );
  // The 3-word rooms of before the boxes no longer load, and a box with extent on some axes only is refused.
  assert.throws(() => make({ room: [0, 40, 1] }), /not rows of 10/);
  assert.throws(() => make({ room: [0, 40, 1, -1, 0, 0, 0, 1, 1, 0] }), /all three axes/);
  assert.throws(() => make({ room: [0, 40, 1.5, -1, 0, 0, 0, 0, 0, 0] }), /whole vent count/);
});

test("the fill's energy balances: the energy the inflow brings is the room's rise in internal energy", () => {
  // A 10 m^3 room through 0.05 m^2 under a steady 30 kPa push for 0.2 s, in steps: each step's inflow brings
  // cp T_up times the mass it adds, and the room, an ideal gas at fixed volume, stores V dp / (g - 1) of it.
  const volume = 10,
    area = 0.05,
    push = 30000,
    ambient = 101325,
    T = 288.15,
    up = ambient + push,
    Tup = T * (up / ambient) ** (0.4 / 1.4);
  let p = 0,
    brought = 0;
  for (let i = 0; i < 400; i++) {
    const dt = 0.0005,
      next = fillRoom(volume, p, [{ area, from: push, to: push }], dt).pressure;
    // The step's mass in, from the opening's own flow at the step's end (the backward Euler rule): its energy cp T_up m.
    brought += (1.4 / 0.4) * 287.05 * Tup * ventMassFlow(up, ambient + next, Tup, area) * dt;
    p = next;
  }
  const stored = (volume * p) / 0.4;
  assert.ok(Math.abs(brought / stored - 1) < 1e-6, `${brought} J brought against ${stored} J stored`);
  assert.ok(p > 0 && p < push);
});

test("the vent's flow coefficient is the one measured for sharp-edged orifices (NACA TN 1947), not a constant", () => {
  // Callaghan and Bowden (1949) measured thin-plate orifices from pressure ratio 1.15 to 3.2 at jet Reynolds numbers
  // 60,000 to 350,000, the flow over the isentropic: C = theta (0.948 + 4.83 / (Re 1e-4 + 53.8)), theta = 0.151 r + 0.44
  // to 2.09 and 0.060 r + 0.636 past it.
  const measured = (r, re) => (r <= 2.09 ? 0.151 * r + 0.44 : 0.06 * r + 0.636) * (0.948 + 4.83 / (re * 1e-4 + 53.8));
  for (const r of [1.15, 1.5, 1.89, 2.09, 2.5, 3.2])
    for (const re of [6e4, 1.5e5, 3.5e5]) assert.ok(Math.abs(orificeCoefficient(r, re) - measured(r, re)) < 1e-12);
  // It rises with the pressure ratio, a quarter above Kirchhoff's incompressible 0.611 by 3.2, and is held past it.
  assert.ok(orificeCoefficient(3.2, 3.5e5) > 1.3 * DISCHARGE_COEFFICIENT);
  assert.equal(orificeCoefficient(5, 3.5e5), orificeCoefficient(3.2, 3.5e5));
  // The vent flow takes it at its own jet's Reynolds number (a 1 cm^2 opening: about 60,000 and up), so its coefficient lies
  // between the measured range's low end and the large-Reynolds limit, theta times 0.948.
  const T = 288.15;
  for (const r of [1.15, 1.89, 3.2]) {
    const c = ventMassFlow(r * 1e5, 1e5, T, 1e-4) / ventMassFlow(r * 1e5, 1e5, T, 1e-4, 1),
      floor = (orificeCoefficient(r, 1e12) * 0.948) / (0.948 + 4.83 / (1e8 + 53.8));
    assert.ok(c >= floor - 1e-9 && c <= orificeCoefficient(r, 6e4) + 1e-9, `${r}: ${c}`);
  }
});
