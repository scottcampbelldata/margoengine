import assert from 'node:assert/strict';
import test from 'node:test';
import { fractalOptions } from '../packages/shared/fractal.js';

test('the defaults are 5 octaves, lacunarity 2, gain 0.5, frequency 1', () => {
  assert.deepEqual(fractalOptions({}), [5, 2, 0.5, 1]);
});
test('given settings come back in the order octaves, lacunarity, gain, frequency', () => {
  assert.deepEqual(fractalOptions({ octaves: 3, lacunarity: 2.2, gain: 0.4, frequency: 0.25 }), [3, 2.2, 0.4, 0.25]);
  assert.deepEqual(fractalOptions({ octaves: 1 })[0], 1);
  assert.deepEqual(fractalOptions({ octaves: 16 })[0], 16);
});
test('octaves outside 1 to 16 or not whole, and non-finite settings, are refused', () => {
  for (const bad of [{ octaves: 0 }, { octaves: 17 }, { octaves: 2.5 }, { octaves: NaN }, { lacunarity: Infinity }, { gain: NaN }, { frequency: -Infinity }, { gain: '0.5' }])
    assert.throws(() => fractalOptions(bad), { name: 'RangeError', message: /Invalid fractal options/ });
});
