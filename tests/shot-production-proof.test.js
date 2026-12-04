import assert from 'node:assert/strict';
import test from 'node:test';
import { productionPreflight, productionProof } from '../tools/shot/production-proof.mjs';
import { parseShot, shotFrames } from '../tools/shot/shot-file.mjs';

const source = {
  format: 'margo-cutscene', version: 1, duration: 9, tracks: [],
  shot: {
    format: 'margo-shot', version: 1, id: 'spring-load', kind: 'long', from: 2, seconds: 6, fps: 30,
    size: [1920, 1080], page: { path: 'tools/shot/blank.html', engine: 'showcase.engine' },
  },
};

test('a moving production proof keeps the exact late-shot clock and physics pre-roll', () => {
  const proof = productionProof(source, { at: 5.8, seconds: 0.8 });
  assert.equal(proof.first, 156);
  assert.equal(proof.count, 24);
  assert.equal(source.shot.from, 2);
  const full = shotFrames(parseShot(source)).filter(frame => frame.kept !== null).slice(156);
  const checked = shotFrames(parseShot(proof.file));
  assert.equal(checked.filter(frame => frame.kept === null).length, 216);
  assert.deepEqual(checked.filter(frame => frame.kept !== null).map(frame => frame.time), full.map(frame => frame.time));
  assert.deepEqual(Object.keys(proof.file.shot.probes), ['before', 'during', 'after']);
});

test('a production proof cannot select a missing moment or fewer than three frames', () => {
  assert.throws(() => productionProof(source, { at: 6 }), /inside the source shot/);
  assert.throws(() => productionProof(source, { seconds: 0 }), /positive window/);
  assert.equal(productionProof(source, { at: 0, seconds: 0.01 }).count, 3);
});

test('preflight covers the original opening, middle and closing without rendering a full shot', () => {
  const plan = productionPreflight(source, { at: 3, seconds: 0.6 });
  assert.deepEqual(plan.reviewFrames, { opening: 0, middle: 90, closing: 179 });
  assert.deepEqual(plan.pictures.map(({ name, frame }) => [name, frame]), [['opening', 0], ['closing', 179]]);
  const original = shotFrames(parseShot(source)).filter(frame => frame.kept !== null);
  for (const { name, frame, file } of plan.pictures) {
    assert.deepEqual(file.shot.probes, { [name]: 0 });
    const window = shotFrames(parseShot(file));
    assert.equal(window.filter(item => item.kept === null).length, 60 + frame);
    assert.deepEqual(window.filter(item => item.kept !== null).map(item => item.time), [original[frame].time]);
    assert.deepEqual(file.shot.size, source.shot.size);
    assert.deepEqual(file.shot.page, source.shot.page);
  }
  assert.equal(plan.motion.count, 18);
  assert.equal(plan.motion.first + Math.round(plan.motion.file.shot.probes.during * 30), 90);
  assert.equal(source.shot.probes, undefined);
});

test('preflight includes a review frame inside the motion window as a look probe', () => {
  const plan = productionPreflight(source, { at: 2.9, seconds: 0.6 });
  assert.equal(plan.motion.first + Math.round(plan.motion.file.shot.probes.middle * 30), 90);
  assert.equal(plan.pictures.length, 2);
  assert.throws(() => productionPreflight(source, { at: 6 }), /inside the source shot/);
});
