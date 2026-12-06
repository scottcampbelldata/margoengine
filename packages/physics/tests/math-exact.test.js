// The step path uses no `Math` (step-path.test.js), so the few functions it needs come from comparison and exact
// arithmetic alone: min, max, round, pow2 and isPowerOfTwo of packages/physics/src/step-math.ts. Each must give what its
// `Math` namesake gives, on whole sweeps, so that replacing the call changes no step.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isPowerOfTwo, max, min, pow2, round } from '../src/step-math.ts';

const same = (a, b, what) => assert.ok(Object.is(a, b) || (a === b && a === 0), `${what}: ${a} is not ${b}`);
const values = [0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 0.4999999999999999, 0.49999999999999994, 0.5000000000000001, -0.4999999999999999, -0.5000000000000001, 1e-300, -1e-300, 4503599627370495.5, 4503599627370496, 9007199254740993, 1e308, -1e308, 123456.5, -123456.5, 0.1, 0.9, -0.1, -0.9, 7, -7, 0];

test('round gives what Math.round gives, halves up, on exact halves, near halves and large values', () => {
  for (const v of values) same(round(v), Math.round(v) + 0, `round(${v})`);
  let seed = 7;
  const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 20000; i++) {
    const v = (next() - 0.5) * 2 ** Math.floor(next() * 40);
    same(round(v), Math.round(v) + 0, `round(${v})`);
    const half = Math.floor(v) + 0.5;
    same(round(half), Math.round(half) + 0, `round(${half})`);
  }
  assert.ok(Number.isNaN(round(Number.NaN)));
  assert.equal(round(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
});

test('min and max pick by comparison and pass NaN on, as Math does', () => {
  for (const a of [-3, -0.5, 0, 2, 1e300, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY])
    for (const b of [-3, -0.5, 0, 2, 1e300, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
      assert.equal(min(a, b), Math.min(a, b));
      assert.equal(max(a, b), Math.max(a, b));
    }
  for (const nan of [min(Number.NaN, 1), min(1, Number.NaN), max(Number.NaN, 1), max(1, Number.NaN)]) assert.ok(Number.isNaN(nan));
});

test('pow2 and isPowerOfTwo are exact for every power of two a step uses, and refuse the rest', () => {
  for (let n = 0; n <= 1023; n++) assert.equal(pow2(n), 2 ** n, `2^${n}`);
  for (let n = -1074; n <= 1023; n++) assert.equal(isPowerOfTwo(2 ** n), true, `2^${n}`);
  for (const v of [0, -1, -2, 3, 6, 0.75, 1.0000000000000002, 2.0000000000000004, 1e300, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) assert.equal(isPowerOfTwo(v), false, `${v}`);
});
