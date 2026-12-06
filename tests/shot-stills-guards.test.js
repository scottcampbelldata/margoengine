// The guards a shot's stills pass before anyone judges them (tools/shot/stills.mjs, docs/shots.md, Stills): a mean
// display luma range for the shot's time of day (shot.stillLuma). The round 14 Fitzgerald dusk stood white, mean luma
// 0.86 to 0.92 (KB-FITZ-DUSKWHITE1), and nothing failed it until a person looked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { meanLuma, stillLumaFaults } from '../tools/shot/stills.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';

const flat = (r, g, b, width = 4, height = 2) => ({
  width,
  height,
  data: Uint8Array.from({ length: width * height * 4 }, (_, i) => [r, g, b, 255][i % 4]),
});

test('meanLuma is the Rec. 709 luma of the coded values, 0 to 1', () => {
  assert.ok(Math.abs(meanLuma(flat(255, 255, 255)) - 1) < 1e-12);
  assert.equal(meanLuma(flat(0, 0, 0)), 0);
  assert.ok(Math.abs(meanLuma(flat(255, 0, 0)) - 0.2126) < 1e-12);
  assert.ok(Math.abs(meanLuma(flat(0, 255, 0)) - 0.7152) < 1e-12);
  assert.ok(Math.abs(meanLuma(flat(0, 0, 255)) - 0.0722) < 1e-12);
  assert.throws(() => meanLuma({ width: 2, height: 2, data: new Uint8Array(4) }), TypeError);
});

test('a still outside its time of day luma fails, one line a still; no range, no fault', () => {
  const stills = { open: { luma: 0.9 }, end: { luma: 0.2 }, dark: { luma: 0.01 } };
  assert.deepEqual(stillLumaFaults(stills, [0.06, 0.4]), [
    'open: mean luma 0.900 outside [0.06, 0.4]',
    'dark: mean luma 0.010 outside [0.06, 0.4]',
  ]);
  assert.deepEqual(stillLumaFaults(stills, null), []);
  assert.deepEqual(stillLumaFaults({ open: {} }, [0, 1]), ['open: mean luma NaN outside [0, 1]'], 'no luma is a fault');
});

test('shot.stillLuma is [low, high] within 0 to 1, or null', () => {
  const shot = (stillLuma) => ({
    format: 'margo-cutscene',
    version: 1,
    duration: 1,
    tracks: [
      { type: 'camera', id: 'c', path: 'linear', keys: [{ time: 0, position: [0, 1, 5], target: [0, 0, 0], fov: 50 }] },
    ],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: 's',
      seconds: 1,
      page: { path: 'x.html', engine: 'e', apply: 'a' },
      stillLuma,
    },
  });
  assert.deepEqual(parseShot(shot([0.06, 0.4])).shot.stillLuma, [0.06, 0.4]);
  assert.equal(parseShot(shot(null)).shot.stillLuma, null);
  for (const bad of [[0.4, 0.06], [0, 1.5], [-0.1, 0.5], [0.2], 'dusk', [0.1, Number.NaN]])
    assert.throws(() => parseShot(shot(bad)), /stillLuma/, JSON.stringify(bad));
});

test('every Fitzgerald shot carries its time of day range, which the round 14 white dusk fails', () => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const file = JSON.parse(
      readFileSync(new URL(`../tools/shot/shots/fitzgerald-fz00${n}.json`, import.meta.url), 'utf8'),
    );
    const night = /\bnight\b/.test(file.shot.about);
    assert.deepEqual(file.shot.stillLuma, night ? [0.03, 0.3] : [0.06, 0.4], file.shot.id);
  }
  // fz001 r14b open and end measured 0.898 and 0.904; round 10's dusk 0.14.
  assert.equal(stillLumaFaults({ open: { luma: 0.898 }, end: { luma: 0.904 } }, [0.06, 0.4]).length, 2);
  assert.deepEqual(stillLumaFaults({ open: { luma: 0.14 } }, [0.06, 0.4]), []);
});
