// The camera check's plan and verdicts (tools/shot/camera-check.mjs), in Node: a valid shot file with three probes a
// span for any page, and a failing outside view or a tone fault inside fails the check.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkShot, judge } from '../tools/shot/camera-check.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';

test('checkShot: a draft shot file of any page, three probes a span and one frame more', () => {
  const file = parseShot(
    JSON.stringify(
      checkShot(
        [
          [0, 4, 'A1'],
          [10, 16, 'B2'],
        ],
        { id: 'any-film-cameras', path: 'examples/any.html', cut: 'cameras' },
      ),
    ),
  );
  assert.equal(file.shot.page.path, 'examples/any.html');
  assert.equal(file.shot.page.query.cut, 'cameras');
  assert.deepEqual(Object.keys(file.shot.probes), [
    '00-a1-s',
    '00-a1-m',
    '00-a1-e',
    '01-b2-s',
    '01-b2-m',
    '01-b2-e',
    'zz-end',
  ]);
});

test('judge: an outside view that is not clear fails; inside, only a tone fault does', () => {
  const file = checkShot(
    [
      [0, 4, 'A1'],
      [10, 14, 'A10'],
    ],
    { id: 'any', path: 'any.html', cut: 'c' },
  );
  const m = (local, clear, inside) => ({ local, clear, inside, camera: 'x' });
  const all = [0.5, 2, 3.5, 4.5, 6, 7.5].map((t) => m(t, true, t > 4));
  assert.deepEqual(judge(file, all).failures, []);
  all[4] = m(6, false, true);
  assert.deepEqual(judge(file, all).failures, [], 'inside framing is not judged');
  assert.deepEqual(
    judge(file, all, { '01-a10-m': { dark: 0.9, lowerDark: 1, clear: false, faults: ['exposure'] } }).failures.map(
      (f) => f.probe,
    ),
    ['01-a10-m'],
  );
});
