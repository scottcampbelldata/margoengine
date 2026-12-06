// The joints lane meets the schedule lane: a made-up tram's schedule (`@margoengine/physics/schedule`) opens its doors
// and lowers a window at a halt, and `@margoengine/gltf/scene` JointActuator poses the declared parts from the
// schedule's own intent state, with no film file and no time ramp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathRoute, readSchedule } from '@margoengine/physics/schedule';
import { JointActuator, JointRig } from '@margoengine/gltf/scene';

const travel = (type, axis, min, max) => ({ margo: { contact: { mode: 'attached', travel: { type, axis, min, max } } } });
const doc = {
  nodes: [
    { name: 'Door_R1', translation: [1.2, 0.4, 2], extras: travel('hinge', 1, -1.5, 0) },
    { name: 'Door_R2', translation: [1.2, 0.4, 6], extras: travel('hinge', 1, -1.5, 0) },
    { name: 'Window_2', translation: [1.25, 1.6, 4], extras: travel('slide', 1, -0.5, 0) },
  ],
};
const handle = (name) => ({ name, setQuaternion() { return this; }, setPosition() { return this; } });

test('a schedule opens a door group and lowers a window part way; the joints follow its events', () => {
  const line = pathRoute([[0, 0, 0], [700, 0, 0], [700, 0, 500]], { kind: 'road', radius: 80 });
  const tram = readSchedule({
    format: 'margo-schedule',
    version: 1,
    reference: 'the front of the tram',
    marks: { halt: { at: 600 } },
    entries: [
      { name: 'away', start: { time: 0, at: 0, speed: 0 } },
      { depart: { speed: 12, at: 2 } },
      { name: 'halt', stop: { at: { mark: 'halt' }, dwell: 25 } },
      { intent: { group: 'doors-right', open: true, at: { after: 'halt', plus: 1 } } },
      { intent: { group: 'window-2', open: true, to: 0.4, at: { after: 'halt' } } },
      { intent: { group: 'doors-right', open: false, at: { after: 'leave', plus: -4 } } },
      { name: 'leave', depart: { speed: 10 } },
    ],
  }, line);
  const rig = new JointRig([{ nodes: doc.nodes.map((n) => handle(n.name)), asset: { doc } }]);
  // The schedule itself is the source: the joints read its intent(group, t), as picture and sound read its state.
  const joints = new JointActuator(rig, tram, {
    groups: { 'doors-right': '/^Door_R/', 'window-2': ['Window_2'] },
  });
  const opened = tram.events(0, 1e6).find((e) => e.kind === 'intent' && e.group === 'doors-right' && e.open);
  const closed = tram.events(0, 1e6).find((e) => e.kind === 'intent' && e.group === 'doors-right' && !e.open);
  assert.ok(opened && closed && closed.time > opened.time + 5);
  // Closed until the schedule says so, fully open a few seconds later, closed again after the close event.
  assert.equal(joints.valueAt('Door_R1', opened.time - 0.01), 0);
  assert.equal(joints.valueAt('Door_R2', opened.time + 4), -1.5);
  assert.equal(joints.valueAt('Door_R1', closed.time + 5), 0);
  // The window goes 0.4 of its travel and stays there.
  assert.ok(Math.abs(joints.valueAt('Window_2', closed.time) + 0.2) < 1e-12);
  // The schedule's own state agrees with where the parts are heading.
  assert.equal(tram.intent('doors-right', opened.time + 4).open, true);
  assert.equal(tram.intent('doors-right', closed.time + 5).open, false);
});
