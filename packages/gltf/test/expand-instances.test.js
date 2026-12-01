// expandInstances: a mesh's instanced copies as one triangle list (Last Train expanded instances by hand twice, for the
// walker's walls and the light bake's occluders; audit 2026-12-01 item 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandInstances } from '../dist/pbr-instancing.js';

const tri = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const move = (x, s = 1) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, 0, 0, 1];

test('expandInstances: each instance a moved copy, its indices offset by the copies before it', () => {
  const { positions, indices } = expandInstances(tri, [0, 1, 2], [...move(5), ...move(-2, 2)]);
  assert.deepEqual(Array.from(positions), [5, 0, 0, 6, 0, 0, 5, 1, 0, -2, 0, 0, 0, 0, 0, -2, 2, 0]);
  assert.deepEqual(Array.from(indices), [0, 1, 2, 3, 4, 5]);
});

test('expandInstances: no instances gives the mesh itself; broken arrays are refused', () => {
  assert.deepEqual(Array.from(expandInstances(tri, [0, 1, 2]).positions), tri);
  assert.throws(() => expandInstances(tri, [0, 1]), RangeError);
  assert.throws(() => expandInstances(tri, [0, 1, 2], [1, 2, 3]), RangeError);
});
