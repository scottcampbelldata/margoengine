// Last Train's camera check (last-train-cameras.mjs): the draft render that measures every camera of the full cut at
// its start, middle and end with @margoengine/cameras' sightClearance. Here, in Node: the check covers every camera,
// and a failing outside view fails it. The check itself renders (WebGPU), so it runs on the dev PC:
// `node examples/showcase-films/last-train-cameras.mjs --out=<folder> --record` writes last-train-camera-qa.json.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseShot } from '../../../tools/shot/shot-file.mjs';
import { checkShot, judge } from '../last-train-cameras.mjs';
import { cameraCheck, fullCut } from '../last-train-full.js';

test('the camera check draws every camera of the full cut, three probes each, as a valid shot', () => {
  const file = parseShot(JSON.stringify(checkShot())),
    cameras = new Set(fullCut().chapters.flatMap((c) => c.spans.map(([, , camera]) => camera).filter(Boolean)));
  for (const camera of cameras) assert.ok(cameraCheck().some(([, , c]) => c === camera), `${camera} is checked`);
  const probes = Object.keys(file.shot.probes).filter((n) => n !== 'zz-end');
  assert.equal(probes.length, cameraCheck().length * 3);
});

test('a view that fails outside the train fails the check; inside the train only its own measures count', () => {
  const file = checkShot([[0, 4, 'A1'], [10, 14, 'A10']]);
  const at = (local, clear, inside) => ({ local, clear, inside, camera: 'x' });
  const all = [0.5, 2, 3.5, 4.5, 6, 7.5].map((t) => at(t, true, t > 4));
  assert.deepEqual(judge(file, all).failures, []);
  all[1] = at(2, false, false);
  all[4] = at(6, false, true);
  assert.deepEqual(judge(file, all).failures.map((f) => f.probe), ['00-a1-m']);
});
