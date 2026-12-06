import assert from 'node:assert/strict';
import test from 'node:test';
import { validateVector } from '../packages/shared/validate-vector.js';

test('three finite numbers in an array, Float32Array or Float64Array pass, up to 1e100 either way', () => {
  for (const v of [[1, 2, 3], new Float64Array([1, 2, 3]), new Float32Array([1, 2, 3]), [1e100, -1e100, 0]])
    assert.doesNotThrow(() => validateVector(v));
});
test('the wrong shape is a TypeError naming the vector', () => {
  for (const bad of [[1, 2], [1, 2, 3, 4], new Float64Array(2), 5, null, undefined, 'abc', {}])
    assert.throws(() => validateVector(bad, 'axis'), { name: 'TypeError', message: 'axis must have three components' });
  assert.throws(() => validateVector([1, 2]), { message: 'vector must have three components' });
});
test('a non-number, NaN, infinity or a magnitude past 1e100 is a RangeError', () => {
  for (const bad of [[1, 2, '3'], [NaN, 0, 0], [0, Infinity, 0], [0, 0, -Infinity], [1.0000001e100, 0, 0], [0, -1.1e100, 0], new Float64Array([0, 0, NaN]), new Float32Array([0, 0, Infinity])])
    assert.throws(() => validateVector(bad, 'target'), { name: 'RangeError', message: 'target must be finite with magnitude at most 1e100' });
});
