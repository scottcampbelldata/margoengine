// The guest cap (tools/shot/film.mjs checkGuestSeconds): an edit's explainer and graphic spans may run at most 300 s
// (Scott, 2026-12-05); the rest of a cut is the film's own footage. A synthetic edit, no film files.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkGuestSeconds, guestSeconds } from '../tools/shot/guest-cap.mjs';
import { compileCut, editFile } from '../tools/shot/edit-compiler.mjs';

const edit = (explainer, graphic, film) => ({
  fps: 24,
  picture: [
    { footage: 'f', from: 0, to: film },
    { footage: 'e', from: 0, to: explainer, explainer: 'X', placeholder: { footage: 'f', from: 0, to: explainer } },
    { footage: 'g', from: 0, to: graphic, graphic: true },
  ],
});

test('guest cap: explainer and graphic seconds count, film seconds do not', () => {
  assert.equal(guestSeconds(edit(100, 50, 900)), 150);
  assert.equal(checkGuestSeconds(edit(200, 100, 9)), 300, 'exactly the cap passes');
});

test('guest cap: over the cap, or a bad cap, fails closed', () => {
  assert.throws(() => checkGuestSeconds(edit(200, 100.5, 9)), /over the 300 s cap/);
  assert.throws(() => checkGuestSeconds(edit(10, 10, 9), 15), /over the 15 s cap/);
  for (const bad of [0, -1, NaN, Infinity, '300', false])
    assert.throws(() => checkGuestSeconds(edit(1, 1, 1), bad), RangeError, String(bad));
});

test('guest cap: editFile marks graphic spans so the cap sees them', () => {
  const cut = compileCut({
    fps: 24,
    chapters: [{ name: 'One', rows: [[1, ['W', 'G']]] }],
    slotOf: () => 8,
    lead: 0,
    cardLead: 0,
    parse: (t) =>
      t === 'G'
        ? { kind: 'graphic', graphic: 'g', at: 0, weight: 1 }
        : { kind: 'film', camera: 'W', window: null, weight: 1 },
    windowOf: () => ({ name: 'w', key: 'w', range: [0, 100] }),
    timeless: () => false,
    footageId: () => 'g-footage',
    footage: 'film',
  });
  const file = editFile(cut);
  assert.ok(file.picture.some((s) => s.graphic === true));
  assert.ok(Math.abs(guestSeconds(file) - 4) < 0.1);
});
