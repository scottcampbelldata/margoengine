import assert from 'node:assert/strict';
import test from 'node:test';
import { filmTime } from '../packages/shared/film-time.js';

const fail = (message) => { throw new RangeError(message); };
test('a finite time of 0 or more is returned as it is', () => {
  assert.equal(filmTime(0, fail, 'time'), 0);
  assert.equal(filmTime(12.5, fail, 'time'), 12.5);
});
test('a negative, infinite, NaN or non-number time goes to fail with the name of what it was', () => {
  for (const bad of [-0.001, Infinity, -Infinity, NaN, '3', null, undefined, {}])
    assert.throws(() => filmTime(bad, fail, 'seek time'), { name: 'RangeError', message: 'seek time must be 0 or more.' });
});
