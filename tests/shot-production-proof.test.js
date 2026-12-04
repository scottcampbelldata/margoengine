import assert from 'node:assert/strict';
import test from 'node:test';
import { productionProof } from '../tools/shot/production-proof.mjs';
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