// Joints as data: a moving part's declared travel binds it, so nothing outside the asset passes an axis, a hinge point
// or a range, and scheduled open and close events drive it on a minimum-jerk path that seeks exactly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JointRig, JointActuator, ShipJoints, jointIntents } from '../dist/scene.js';

const node = (name) => ({
  name,
  q: null,
  p: null,
  setQuaternion(q) {
    this.q = [...q];
    return this;
  },
  setPosition(p) {
    this.p = [...p];
    return this;
  },
});
const s = Math.SQRT1_2;
const travel = (type, axis, min, max) => ({ margo: { contact: { mode: 'attached', travel: { type, axis, min, max } } } });
const doc = {
  nodes: [
    // A door hung on its local Y, its frame turned 90 degrees about Y in the car.
    { name: 'Door', translation: [1.3, 0.9, 7.9], rotation: [0, s, 0, s], extras: travel('hinge', 1, 0, 1.6) },
    // A drop window sliding down its local Y, mounted turned about X, scaled 2 along its axis.
    { name: 'Window', translation: [0, 1.8, 0], rotation: [s, 0, 0, s], scale: [1, 2, 1], extras: travel('slide', 1, -0.45, 0) },
    { name: 'Hatch_lod0', translation: [0, 3, 0], extras: travel('hinge', 0, -1.2, 0) },
    { name: 'Hatch_lod1', translation: [0, 3, 0], extras: travel('hinge', 0, -1.2, 0) },
    { name: 'Roof', translation: [0, 4, 0] },
  ],
};
const model = () => {
  const nodes = doc.nodes.map((n) => node(n.name));
  return { nodes, asset: { doc }, by: Object.fromEntries(nodes.map((n) => [n.name, n])) };
};
const near = (a, b, eps = 1e-12) => [a].flat().forEach((v, i) => assert.ok(Math.abs(v - [b].flat()[i]) < eps, `${a} != ${b}`));
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const rot = (q, v) => qmul(qmul(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);

test('the rig binds every declared travel: closed is the rest pose in range, open the far end', () => {
  const rig = new JointRig([model()]);
  assert.deepEqual(rig.joints().map((j) => [j.name, j.type, j.axis, j.closed, j.open]), [
    ['Door', 'hinge', 1, 0, 1.6],
    ['Window', 'slide', 1, 0, -0.45],
    ['Hatch_lod0', 'hinge', 0, 0, -1.2],
    ['Hatch_lod1', 'hinge', 0, 0, -1.2],
  ]);
  assert.throws(() => rig.travel('Roof'), RangeError);
});

test('a hinge turns about its declared local axis through its origin: rest x joint(v), as the contact sweep checks', () => {
  const m = model(), rig = new JointRig([m]);
  rig.set('Door', 0.7);
  const half = 0.35;
  near(m.by.Door.q, qmul([0, s, 0, s], [0, Math.sin(half), 0, Math.cos(half)]));
  assert.equal(m.by.Door.p, null, 'a hinge about the node origin leaves its position');
});

test('a slide moves along its declared local axis, turned by its rest rotation and stretched by its scale', () => {
  const m = model(), rig = new JointRig([m]);
  rig.setOpen('Window', 1);
  const off = rot([s, 0, 0, s], [0, -0.45 * 2, 0]);
  near(m.by.Window.p, [off[0], 1.8 + off[1], off[2]]);
  assert.equal(rig.value('Window'), -0.45);
});

test('a value outside the declared range throws, since the contact sweep never checked it', () => {
  const rig = new JointRig([model()]);
  assert.throws(() => rig.set('Door', 1.7), /outside its declared hinge range 0 to 1.6/);
  assert.throws(() => rig.set('Door', -0.01), RangeError);
  assert.throws(() => rig.setOpen('Door', 1.2), RangeError);
  assert.throws(() => rig.set('Nothing', 0), /no declared joint/);
});

test('a moving part posed by a matrix, or a malformed travel, is refused at binding', () => {
  const bad = { nodes: [{ name: 'M', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], extras: travel('hinge', 0, 0, 1) }] };
  assert.throws(() => new JointRig([{ nodes: [node('M')], asset: { doc: bad } }]), /not a matrix/);
  const odd = { nodes: [{ name: 'M', extras: travel('twist', 0, 0, 1) }] };
  assert.throws(() => new JointRig([{ nodes: [node('M')], asset: { doc: odd } }]), /hinge or slide/);
});

test('the physics joint lines its frames up at rest along the declared axis with the declared limits', () => {
  const rig = new JointRig([model()]);
  const j = rig.physicsJoint('Door');
  assert.equal(j.type, 'revolute');
  near(j.anchorA, [1.3, 0.9, 7.9]);
  // frame x is the part's local Y: the axis seen from the parent is rest rotation x local Y.
  near(rot(j.frameB, [1, 0, 0]), [0, 1, 0], 1e-15);
  near(rot(j.frameA, [1, 0, 0]), rot([0, s, 0, s], [0, 1, 0]), 1e-15);
  assert.deepEqual(j.limits, [0, 1.6]);
  const w = rig.physicsJoint('Window');
  assert.equal(w.type, 'prismatic');
  assert.deepEqual(w.limits, [-0.9, 0]);
  near(rot(rig.physicsJoint('Hatch_lod0').frameB, [1, 0, 0]), [1, 0, 0]);
});

test('an open change moves on a minimum-jerk path: still at both ends, half way at mid time, peak speed 15/8 mean', () => {
  const rig = new JointRig([model()]);
  // 1.6 rad at a 1.5 rad/s peak: 2 s.
  const a = new JointActuator(rig, [{ at: 2, group: 'Door', action: 'open' }], { speed: { hinge: 1.5 } });
  assert.equal(a.valueAt('Door', 1.9), 0);
  near(a.valueAt('Door', 3), 0.8, 1e-12);
  near(a.valueAt('Door', 4), 1.6, 1e-12);
  assert.equal(a.valueAt('Door', 9), 1.6);
  const dt = 1e-6, v = (a.valueAt('Door', 3 + dt) - a.valueAt('Door', 3 - dt)) / (2 * dt);
  near(v, (1.875 * 1.6) / 2, 1e-6);
  const v0 = (a.valueAt('Door', 2 + dt) - a.valueAt('Door', 2)) / dt;
  assert.ok(Math.abs(v0) < 1e-9, `starts at rest: ${v0}`);
});

test("a move takes the time the part's peak speed allows: the schedule never gives a duration", () => {
  const rig = new JointRig([model()]);
  const a = new JointActuator(rig, [{ at: 0, group: 'Window', action: 'open' }], { speed: { slide: 0.5 } });
  const T = (1.875 * 0.45) / 0.5;
  near(a.valueAt('Window', T / 2), -0.225, 1e-12);
  assert.equal(a.valueAt('Window', T), -0.45);
});

test('an interrupting close re-plans from the moving part with continuous position, speed and acceleration', () => {
  const rig = new JointRig([model()]);
  const a = new JointActuator(rig, [
    { at: 0, group: 'Door', action: 'open' },
    { at: 1, group: 'Door', action: 'close' },
  ], { speed: { hinge: 1.5 } });
  const h = 1e-4, x = (t) => a.valueAt('Door', t);
  const vel = (t) => (x(t + h) - x(t - h)) / (2 * h);
  near(x(1 - 1e-9), x(1), 1e-8);
  near(vel(1 - 2 * h), vel(1 + 2 * h), 1e-3);
  // It carries on opening for a moment, then closes, and ends at rest closed.
  assert.ok(x(1.1) > x(1));
  assert.equal(x(3), 0);
  assert.equal(x(5), 0);
});

test('a re-planned move that would carry past an end stop is held at the stop', () => {
  const rig = new JointRig([model()]);
  // Opening fast, then told to open fully again from near the end: the plan overshoots, the stop holds it.
  const a = new JointActuator(rig, [
    { at: 0, group: 'Door', action: 'open' },
    { at: 0.3, group: 'Door', action: 'set', to: 1 },
  ], { speed: { hinge: 6 } });
  for (let t = 0; t <= 4; t += 0.01) assert.ok(a.valueAt('Door', t) <= 1.6 && a.valueAt('Door', t) >= 0);
});

test('a pose is a function of the time alone: seeking backwards gives the same pose', () => {
  const m = model(), rig = new JointRig([m]);
  const a = new JointActuator(rig, [{ at: 1, group: 'Door', action: 'open' }]);
  a.apply(2.4);
  const q = [...m.by.Door.q];
  a.apply(3.5).apply(0.2).apply(2.4);
  assert.deepEqual(m.by.Door.q, q);
});

test('intent groups: named lists, /patterns/ and a LOD base name move every member', () => {
  const m = model(), rig = new JointRig([m]);
  const a = new JointActuator(rig, [
    { at: 0, group: 'Hatch', action: 'open' },
    { at: 0, group: 'openings', action: 'set', to: 0.5 },
  ], { groups: { openings: '/^(Door|Window)$/' } });
  assert.deepEqual(a.members('Hatch'), ['Hatch_lod0', 'Hatch_lod1']);
  a.apply(5);
  assert.equal(rig.value('Hatch_lod0'), -1.2);
  assert.equal(rig.value('Hatch_lod1'), -1.2);
  near(rig.value('Door'), 0.8);
  near(rig.value('Window'), -0.225);
});

test('initial fractions set where a group starts before its first event', () => {
  const rig = new JointRig([model()]);
  const a = new JointActuator(rig, [{ at: 5, group: 'Window', action: 'close' }], { initial: { Window: 1 } });
  assert.equal(a.valueAt('Window', 0), -0.45);
  assert.equal(a.valueAt('Window', 8), 0);
});

test('bad events, groups and options are refused when the schedule is read, not mid-film', () => {
  const rig = new JointRig([model()]);
  const make = (events, options) => () => new JointActuator(rig, events, options);
  assert.throws(make([{ at: 0, group: 'Nope', action: 'open' }]), /neither an intent group/);
  assert.throws(make([{ at: NaN, group: 'Door', action: 'open' }]), /finite time/);
  assert.throws(make([{ at: 0, group: 'Door', action: 'swing' }]), /open, close or set/);
  assert.throws(make([{ at: 0, group: 'Door', action: 'set', to: 2 }]), /0 to 1/);
  assert.throws(make([{ at: 0, group: 'Door', action: 'open', to: 1 }]), /set row only/);
  assert.throws(make([{ at: 0, group: 'Door', action: 'open', duration: 2 }]), /no duration; how fast a part moves is the asset's/);
  assert.throws(make([], { groups: { g: '/^Wheel/' } }), /no declared moving part/);
  assert.throws(make([], { groups: { g: ['Roof'] } }), /not a declared moving part/);
  assert.throws(make([], { groups: { g: 'Door' } }), /written "\/pattern\/"/);
  assert.throws(make([], { speed: { hinge: 0 } }), /positive finite/);
});

test("a vehicle schedule's resolved intent events drive the parts as they are; its other events are skipped", () => {
  const rig = new JointRig([model()]);
  const a = new JointActuator(rig, [
    { kind: 'arrive', time: 9, name: 'halt', distance: 600 },
    { kind: 'intent', time: 10, name: null, group: 'Window', open: true, to: 0.4 },
    { kind: 'intent', time: 30, name: null, group: 'Window', open: false, to: 0 },
    { kind: 'action', time: 11, name: null, who: 'guard', do: 'wave', until: 20, where: null },
  ]);
  assert.equal(a.valueAt('Window', 9.9), 0);
  near(a.valueAt('Window', 20), -0.18);
  assert.equal(a.valueAt('Window', 40), 0);
  assert.throws(() => new JointActuator(rig, [{ kind: 'intent', time: 0, group: 'Window', open: false, to: 0.5 }]), /closed with "to" 0/);
});

test('any source with intent(group, t) drives the parts; earlier changes are found by asking just before each since', () => {
  const rig = new JointRig([model()]);
  // A stub schedule: the door group opens at 2 s and is closed again at 2.5 s, mid-swing.
  const changes = [[2, 1], [2.5, 0]];
  let asked = 0;
  const source = {
    intent(group, t) {
      asked++;
      if (group !== 'doors') return { open: false, to: 0, since: -Infinity, changes: 0 };
      const done = changes.filter(([at]) => at <= t);
      const last = done.at(-1);
      return last ? { open: last[1] > 0, to: last[1], since: last[0], changes: done.length } : { open: false, to: 0, since: -Infinity, changes: 0 };
    },
  };
  const a = new JointActuator(rig, source, { groups: { doors: ['Door'] }, speed: { hinge: 1.5 } });
  const rows = new JointActuator(rig, jointIntents([{ at: 2, group: 'doors', action: 'open' }, { at: 2.5, group: 'doors', action: 'close' }]),
    { groups: { doors: ['Door'] }, speed: { hinge: 1.5 } });
  for (const t of [1, 2.2, 2.5, 2.7, 3.1, 9]) near(a.valueAt('Door', t), rows.valueAt('Door', t), 1e-12);
  assert.ok(a.valueAt('Door', 2.5001) > a.valueAt('Door', 2.5), 'still swinging open when the close comes');
  assert.equal(a.valueAt('Door', 9), 0);
  assert.ok(asked > 0);
  // A seek backwards after a later query gives the same value.
  const early = a.valueAt('Door', 2.3);
  a.valueAt('Door', 9);
  assert.equal(a.valueAt('Door', 2.3), early);
});

test('a source state out of shape, or one whose changes do not fall going back, is refused', () => {
  const rig = new JointRig([model()]);
  const bad = (state) => new JointActuator(rig, { intent: () => state }, { groups: { doors: ['Door'] } });
  assert.throws(() => bad({ open: true, to: 2, since: 1, changes: 1 }).valueAt('Door', 3), /a state/);
  // A change dated after the time asked for is out of shape too.
  assert.throws(() => bad({ open: true, to: 1, since: 1, changes: 1 }).valueAt('Door', 3), /a state/);
  const stuck = new JointActuator(rig, { intent: (g, t) => ({ open: true, to: 1, since: t, changes: 1 }) }, { groups: { doors: ['Door'] } });
  assert.throws(() => stuck.valueAt('Door', 3), /do not fall/);
  assert.throws(() => new JointActuator(rig, { intent: () => ({}), groups: ['ramp'] }), /neither an intent group/);
  assert.throws(() => new JointActuator(rig, {}), /intent\(group, time\)/);
});

// A made-up ship's moving parts: a rudder on its local Y, a screw on its local X with a whole turn of range, and one
// that may not be a screw, its range short of a turn.
const shipDoc = {
  nodes: [
    { name: 'Rudder', translation: [-20, -2, 0], extras: travel('hinge', 1, -0.62, 0.62) },
    { name: 'Screw_lod0', translation: [-18, -2.5, 0], extras: travel('hinge', 0, 0, 2 * Math.PI) },
    { name: 'Screw_lod1', translation: [-18, -2.5, 0], extras: travel('hinge', 0, -Math.PI, Math.PI) },
    { name: 'Stub', translation: [-18, -2.5, 0], extras: travel('hinge', 0, 0, 3) },
    { name: 'Gangway', translation: [0, 2, 5], extras: travel('slide', 0, 0, 4) },
  ],
};
const shipModel = () => {
  const nodes = shipDoc.nodes.map((n) => node(n.name));
  return { nodes, asset: { doc: shipDoc }, by: Object.fromEntries(nodes.map((n) => [n.name, n])) };
};
/** A stand-in for ShipSolver: status(index) as its last step left it. */
const solver = (rudder, shaft) => ({ calls: [], status(index) { this.calls.push(index); return { rudder, shaft }; } });

test("ShipJoints poses the rudder and screw from the solver's status alone, the screw wrapped into its declared turn", () => {
  const m = shipModel(), rig = new JointRig([m]);
  const ships = solver(-0.3, 5.5);
  new ShipJoints(rig, ships, { index: 2, rudder: 'Rudder', propeller: ['Screw_lod0', 'Screw_lod1'] }).apply();
  assert.deepEqual(ships.calls, [2]);
  assert.equal(rig.value('Rudder'), -0.3);
  assert.equal(rig.value('Screw_lod0'), 5.5);
  near(rig.value('Screw_lod1'), 5.5 - 2 * Math.PI);
  // The rudder turns about its local Y: half the angle in the quaternion's Y and W.
  near(m.by.Rudder.q, [0, Math.sin(-0.15), 0, Math.cos(-0.15)]);
  // Both levels of detail of the screw show one pose.
  near(m.by.Screw_lod0.q.map(Math.abs), m.by.Screw_lod1.q.map(Math.abs));
});

test("ShipJoints refuses parts that cannot follow the ship: a slide, a screw short of a turn, a rudder past its stops, no solver", () => {
  const rig = new JointRig([shipModel()]);
  assert.throws(() => new ShipJoints(rig, solver(0, 0), { rudder: 'Gangway' }), /is a hinge, not a slide/);
  assert.throws(() => new ShipJoints(rig, solver(0, 0), { propeller: 'Stub' }), /range is a whole turn/);
  assert.throws(() => new ShipJoints(rig, solver(0, 0), { rudder: 'Mast' }), RangeError);
  assert.throws(() => new ShipJoints(rig, solver(0, 0), {}), /name a rudder or a propeller/);
  assert.throws(() => new ShipJoints(rig, {}, { rudder: 'Rudder' }), /status\(index\)/);
  assert.throws(() => new ShipJoints(rig, solver(0, 0), { index: -1, rudder: 'Rudder' }), /whole number/);
  // The solver's rudder past the part's declared stops is the asset's fault, named, never clamped away.
  assert.throws(() => new ShipJoints(rig, solver(0.7, 0), { rudder: 'Rudder' }).apply(), /outside its declared hinge range/);
  // A solver from before the shaft angle (no `shaft`) is refused rather than drawn still.
  assert.throws(() => new ShipJoints(rig, { status: () => ({ rudder: 0 }) }, { propeller: 'Screw_lod0' }).apply(), /finite rudder and shaft/);
});
