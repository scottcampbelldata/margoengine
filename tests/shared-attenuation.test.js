import assert from 'node:assert/strict';
import test from 'node:test';
import { attenuationPower } from '../packages/shared/attenuation.js';

test('white transmits unchanged at every distance, including an infinite exponent where 1 ** Infinity is NaN', () => {
  assert.equal(attenuationPower(1, 0), 1);
  assert.equal(attenuationPower(1, 7.5), 1);
  assert.equal(attenuationPower(1, Infinity), 1);
  assert.ok(Number.isNaN(1 ** Infinity), 'the case it exists for');
});
test('other channels fall off as channel ** exponent, to 0 at an infinite distance', () => {
  assert.equal(attenuationPower(0.5, 3), 0.125);
  assert.equal(attenuationPower(0.5, 0), 1);
  assert.equal(attenuationPower(0, 2), 0);
  assert.equal(attenuationPower(0.25, Infinity), 0);
});
