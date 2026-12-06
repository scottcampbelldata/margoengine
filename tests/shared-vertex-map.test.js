import assert from 'node:assert/strict';
import test from 'node:test';
import { vertexValues } from '../packages/shared/vertex-map.js';

test('with no map the values are returned as they are', () => {
  const v = new Float32Array([1, 2, 3, 4]);
  assert.equal(vertexValues(v, 2, undefined), v);
});
test('a map gathers each local vertex\'s elements from the source vertex it names, in the source\'s array type', () => {
  const v = new Float32Array([0, 1, 10, 11, 20, 21, 30, 31]);
  const out = vertexValues(v, 2, new Uint32Array([3, 0, 2]));
  assert.ok(out instanceof Float32Array);
  assert.deepEqual([...out], [30, 31, 0, 1, 20, 21]);
  const joints = vertexValues(new Uint16Array([1, 2, 3, 4, 5, 6, 7, 8]), 4, [1]);
  assert.deepEqual([...joints], [5, 6, 7, 8]);
});
test('one gather is made per map and source, and a new source gets its own', () => {
  const map = new Uint32Array([1, 0]), a = new Float32Array([1, 2]), b = new Float32Array([3, 4]);
  const first = vertexValues(a, 1, map);
  assert.equal(vertexValues(a, 1, map), first);
  assert.notEqual(vertexValues(b, 1, map), first);
  assert.deepEqual([...vertexValues(b, 1, map)], [4, 3]);
});
test('a vertex past the end of the values is refused', () => {
  assert.throws(() => vertexValues(new Float32Array([1, 2, 3]), 2, new Uint32Array([0, 1])), { name: 'RangeError', message: /Part vertex out of range/ });
});
