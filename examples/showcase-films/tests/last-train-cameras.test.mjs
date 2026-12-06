// Last Train's camera check (last-train-cameras.mjs): the draft render that measures every camera of the full cut at
// its start, middle and end with @margoengine/cameras' sightClearance. Here, in Node: the check covers every camera,
// and a failing outside view fails it. The check itself renders (WebGPU), so it runs on the dev PC:
// `node examples/showcase-films/last-train-cameras.mjs --out=<folder> --record` writes last-train-camera-qa.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseShot } from '../../../tools/shot/shot-file.mjs';
import { checkShot, judge } from '../last-train-cameras.mjs';
import { cameraCheck, fullCut } from '../last-train-full.js';

test('the camera check draws every camera of the full cut, three probes each, as a valid shot', () => {
  const file = parseShot(JSON.stringify(checkShot())),
    cameras = new Set(fullCut().chapters.flatMap((c) => c.spans.map(([, , camera]) => camera).filter(Boolean)));
  for (const camera of cameras)
    assert.ok(
      cameraCheck().some(([, , c]) => c === camera),
      `${camera} is checked`,
    );
  const probes = Object.keys(file.shot.probes).filter((n) => n !== 'zz-end');
  assert.equal(probes.length, cameraCheck().length * 3);
});

test('a view that fails outside the train fails the check; inside the train only its own measures count', () => {
  const file = checkShot([
    [0, 4, 'A1'],
    [10, 14, 'A10'],
  ]);
  const at = (local, clear, inside) => ({ local, clear, inside, camera: 'x' });
  const all = [0.5, 2, 3.5, 4.5, 6, 7.5].map((t) => at(t, true, t > 4));
  assert.deepEqual(judge(file, all).failures, []);
  all[1] = at(2, false, false);
  all[4] = at(6, false, true);
  assert.deepEqual(
    judge(file, all).failures.map((f) => f.probe),
    ['00-a1-m'],
  );
});

test('the last camera check (the dev PC) found every outside view clear', () => {
  // last-train-camera-qa.json is written by `node examples/showcase-films/last-train-cameras.mjs --out=<folder>
  // --record`; a camera moved or re-timed since needs a new check before this passes again.
  const record = JSON.parse(readFileSync(new URL('../last-train-camera-qa.json', import.meta.url), 'utf8'));
  assert.equal(record.rows.length, cameraCheck().length * 3, 'the record is of the current camera check');
  const failing = record.rows
    .filter((r) => !r.clear && (!r.inside || r.toneFaults?.length))
    .map(
      (r) =>
        `${r.probe}: seen ${r.subject}, on screen ${r.onScreen}, foreground ${r.foreground}, lens ${r.lens}, height ${r.height}`,
    );
  assert.deepEqual(failing, []);
});

test('the film clamp keeps its bounds: A3 handed shot 2 its seconds through it and drew shot 1 (KB-FILM-SHOT2AIM1)', async () => {
  const { clamp } = await import('../film.js');
  assert.equal(clamp(20.5, 16, 27.99), 20.5);
  assert.equal(clamp(30, 16, 27.99), 27.99);
  assert.equal(clamp(2), 1);
  assert.equal(clamp(-1), 0);
});
