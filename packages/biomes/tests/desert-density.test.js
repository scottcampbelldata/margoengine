// Regression KB-FILMS-SOLARSTILLS1: the desert preset placed creosote bush at 60 per hectare, one every 167 m2, where
// measured Mojave stands hold 959 per hectare (Ackerman and Bamberg 1974, Rock Valley, Nevada; Woodell, Mooney and
// Hill 1969 counted 1 to 100 per 93 m2 plot, 108 to 10,750 per hectare, over eight localities).
import test from 'node:test';
import assert from 'node:assert/strict';
import { presets } from '../dist/presets.js';

test('the desert preset places creosote bush at a measured Mojave stand density', () => {
  const creosote = presets.desert.plants.find((p) => p.id === 'creosote');
  assert.ok(creosote, 'the desert preset carries creosote bush');
  assert.equal(creosote.density, 959, 'Rock Valley, Nevada: 959 plants per hectare');
  assert.ok(creosote.density >= 108 && creosote.density <= 10750, 'within the range Woodell et al. counted');
});
