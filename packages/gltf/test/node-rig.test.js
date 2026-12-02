// NodeRig: a loaded model's named parts moved from their rest poses in the file. Last Train turned its doors on their
// hinges, slid its windows and swung its curtains with its own quaternion code and rest map; the film now calls this.
// The expected poses are the film's old formulas, so the move keeps its numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeRig } from '../dist/scene.js';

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
const doc = {
  nodes: [
    { name: 'Door', translation: [1.295, 0.92, 7.9], rotation: [0, s, 0, s] },
    { name: 'Window', translation: [0, 1.8, 0] },
    { name: 'Curtain', translation: [-1.18, 2.86, 0.4], rotation: [0, -s, 0, s] },
  ],
};
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-12, `${a} != ${b}`));
// The film's old maths.
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const axisQ = (axis, a) => [
  axis[0] * Math.sin(a / 2),
  axis[1] * Math.sin(a / 2),
  axis[2] * Math.sin(a / 2),
  Math.cos(a / 2),
];
const rot = (q, v) => qmul(qmul(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);

test('a door turns on its hinge in its parent space from its rest pose, as the film did by hand', () => {
  const door = node('Door'),
    copy = node('Door');
  const rig = new NodeRig([{ nodes: [door], asset: { doc } }, { nodes: [copy] }]);
  const hinge = [1.295, 0.92, 7.56],
    r = axisQ([0, 1, 0], -1.45);
  rig.turn('Door', [0, 1, 0], -1.45, { hinge });
  near(door.q, qmul(r, [0, s, 0, s]));
  near(
    door.p,
    rot(r, [0, 0, 7.9 - 7.56]).map((v, i) => v + hinge[i]),
  );
  assert.deepEqual(copy.q, door.q, 'a name in two models moves in both');
  rig.turn('Door', [0, 1, 0], 0, { hinge });
  near(door.q, [0, s, 0, s]);
  near(door.p, [1.295, 0.92, 7.9], 'back at rest');
});

test("slide moves from rest; a local turn is about the node's own axes; unknown names do nothing", () => {
  const window = node('Window'),
    curtain = node('Curtain');
  const rig = new NodeRig([{ nodes: [window, curtain], asset: { doc } }]);
  rig.slide('Window', [0, -0.42, 0]);
  near(window.p, [0, 1.38, 0]);
  rig.turn('Curtain', [1, 0, 0], 0.3, { space: 'local' });
  near(curtain.q, qmul([0, -s, 0, s], axisQ([1, 0, 0], 0.3)));
  rig.turn('Nothing', [0, 1, 0], 1);
  assert.deepEqual(rig.rest('Nothing'), { position: [0, 0, 0], rotation: [0, 0, 0, 1] });
  assert.deepEqual(rig.names(), ['Window', 'Curtain']);
  assert.throws(() => rig.turn('Curtain', [1, 0, 0], 0.3, { space: 'local', hinge: [0, 0, 0] }), TypeError);
  assert.throws(() => new NodeRig([{}]), TypeError);
});

test('a curtain given no swing hangs plumb: its rest rotation, untouched', () => {
  const curtain = node('Curtain');
  new NodeRig([{ nodes: [curtain], asset: { doc } }]).rotate('Curtain', [0, 0, 0, 1]);
  assert.deepEqual(curtain.q, [0, -s, 0, s]);
  assert.equal(curtain.p, null, 'its place is not touched');
});
