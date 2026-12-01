import assert from 'node:assert/strict';
import test from 'node:test';
import { CARD_LIMIT, buildSchedule, cameraPath, cardFade, cardSpan, clockHands, galleryGround, inrushDischarge, mastsInSpan, picked, rootPose } from '../last-train-motion.js';

test('a title or chapter card never stays on screen longer than 10 seconds', () => {
  assert.equal(CARD_LIMIT, 10);
  for (const card of ['title', 'chapter', 'lower-third', 'end']) {
    assert.deepEqual(cardSpan({ card, from: 40, to: 70 }), { from: 40, to: 50 });
    assert.deepEqual(cardSpan({ card, from: 40, to: 45 }), { from: 40, to: 45 });
    assert.equal(cardFade({ card, from: 40, to: 70 }, 55), 0, `${card} is gone after 10 s`);
    assert.ok(cardFade({ card, from: 40, to: 70 }, 45) > 0.99, `${card} holds inside its 10 s`);
  }
  // The count card carries a chart and may run as long as its narration.
  assert.deepEqual(cardSpan({ card: 'count', from: 0, to: 20 }), { from: 0, to: 20 });
  assert.throws(() => cardSpan({ card: 'title', from: 5, to: 5 }), RangeError);
});

test('a card comes in, holds and goes out inside its span', () => {
  const entry = { card: 'chapter', from: 10, to: 15 };
  assert.equal(cardFade(entry, 10), 0);
  assert.ok(cardFade(entry, 10.4) > 0 && cardFade(entry, 10.4) < 1);
  assert.equal(cardFade(entry, 12.5), 1);
  assert.ok(cardFade(entry, 14.6) < 1);
  assert.equal(cardFade(entry, 15), 0);
});

test('the graphics camera never stands still, at its keys or after the last one', () => {
  const path = cameraPath([
    [0, [0, 10, 20], [0, 0, 0], 40],
    [5, [5, 10, 18], [1, 0, 0], 40],
    [10, [5, 10, 18], [1, 0, 0], 40], // a repeated key would stop an eased path; this one keeps moving
  ]);
  const speed = (t) => {
    const a = path(t - 0.01).position, b = path(t + 0.01).position;
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.02;
  };
  for (let t = 0.05; t < 300; t += 0.25) assert.ok(speed(t) > 1e-3, `moving at ${t} s`);
  // Continuous through the last key into the drift.
  const before = path(9.999).position, after = path(10.001).position;
  assert.ok(Math.hypot(after[0] - before[0], after[2] - before[2]) < 0.01);
  // The drift keeps its distance above 60 percent and looks at the last target.
  const late = path(1000);
  assert.deepEqual(late.target, [1, 0, 0]);
  assert.ok(Math.hypot(late.position[0] - 1, late.position[1], late.position[2]) >= 0.6 * Math.hypot(4, 10, 18) - 1e-9);
});

test('an explainer builds its members in order, the last in place at the end', () => {
  const at = buildSchedule(['footing', 'post', 'cap'], 0, 10, { each: 2 });
  assert.deepEqual([...at(0).values()], [0, 0, 0]);
  const mid = at(5);
  assert.equal(mid.get('footing'), 1);
  assert.ok(mid.get('post') > 0 && mid.get('post') < 1);
  assert.equal(mid.get('cap'), 0);
  assert.deepEqual([...at(10).values()], [1, 1, 1]);
  assert.throws(() => buildSchedule(['a'], 5, 5), RangeError);
});

test('the station clock sweeps in 58.5 s, waits at twelve, then the minute jumps', () => {
  const start = 10 * 3600; // 10:00:00
  assert.equal(clockHands(0, start).second, 0);
  assert.ok(Math.abs(clockHands(29.25, start).second - Math.PI) < 1e-9, 'half way at 29.25 s');
  assert.equal(clockHands(59, start).second, 0, 'waiting at the top');
  assert.equal(clockHands(59, start).minute, 0);
  assert.ok(Math.abs(clockHands(60, start).minute - (2 * Math.PI) / 60) < 1e-9, 'the minute moved on at the impulse');
  assert.ok(Math.abs(clockHands(0, 13 * 3600).hour - Math.PI / 6 * 13 % (2 * Math.PI)) < 1e-9);
});

test('the gallery shot hides the masts standing on its 100 to 160 m of line, and the patterns pick names', () => {
  const masts = [{ name: 'mast_a', x: 90, z: 0 }, { name: 'mast_b', x: 120, z: 0 }, { name: 'mast_c', x: 165, z: 0 }];
  assert.deepEqual(mastsInSpan(masts, (x) => x), ['mast_b']);
  assert.deepEqual(picked(['Loco_Louvre_L1', 'Loco_Body', 'Loco_Door_R'], [/Louvre/, /Door/]), ['Loco_Louvre_L1', 'Loco_Door_R']);
});

test("C9's inrush eases from 0.8 to 0.3 m3/s over a minute, then to a trickle once the front has passed", () => {
  assert.equal(inrushDischarge(-1), 0);
  assert.ok(Math.abs(inrushDischarge(0) - 0.8) < 1e-12);
  assert.ok(Math.abs(inrushDischarge(60) - 0.3) < 1e-12);
  assert.ok(Math.abs(inrushDischarge(75) - 0.02) < 1e-12);
  assert.ok(Math.abs(inrushDischarge(500) - 0.02) < 1e-12);
  for (let t = 0; t < 100; t += 0.5) assert.ok(inrushDischarge(t + 0.5) <= inrushDischarge(t) + 1e-12, `never rises (${t} s)`);
});

test("C10's ground: the gallery roof where it stands, a gully above it, the input untouched", () => {
  const N = 5, cell = 10, origin = [0, 0], ground = new Float32Array(N * N).fill(100);
  const out = galleryGround({ ground, N, cell, origin }, {
    roof: (x, z) => (z === 0 && x >= 10 && x <= 30 ? 106 : null),
    gully: { from: [20, 10], dir: [0, 1], length: 100, depth: 10, width: 5 },
  });
  assert.equal(ground[0], 100);
  assert.equal(out[1], 106, 'the roof lifts the ground it stands on');
  assert.equal(out[0], 100, 'beside it the slope is as it was');
  assert.ok(out[2 * N + 2] < 100 - 4, 'the gully is cut along its axis');
  assert.ok(out[2 * N + 4] > out[2 * N + 2] + 3, 'and shallow off it');
  assert.deepEqual(rootPose({ root_gltf: { translation: [1, 2, 3], rotation: [0, 1, 0, 0] } }), { p: [1, 2, 3], q: [0, 1, 0, 0] });
  assert.deepEqual(rootPose({}), { p: [0, 0, 0], q: [0, 0, 0, 1] });
});
