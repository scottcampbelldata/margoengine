import assert from 'node:assert/strict';
import test from 'node:test';
import { pickLevel } from '../packages/shared/lod-pick.js';

// Levels 0 (finest) to 3 switch at 10, 20, 30 of the value; each level's band is 10 percent of its threshold.
const thresholds = [0, 10, 20, 30], bands = [0, 0.1, 0.1, 0.1];
const pick = (shown, value) => pickLevel(thresholds, bands, 0, 4, shown, value);
test('the plain pick is the coarsest level whose threshold the value has reached, equality counting', () => {
  assert.equal(pick(0, 0), 0);
  assert.equal(pick(0, 9.99), 0);
  assert.equal(pick(0, 10), 1);
  assert.equal(pick(0, 25), 2);
  assert.equal(pick(0, 1000), 3);
});
test('going coarser is never delayed, going finer waits for the value to leave the shown level\'s dead band', () => {
  assert.equal(pick(1, 20), 2);
  assert.equal(pick(2, 19), 2, 'inside the band of 20: 18 to 20');
  assert.equal(pick(2, 18), 2, 'the band edge holds');
  assert.equal(pick(2, 17.9), 1, 'below it the finer level shows');
  assert.equal(pick(3, 27.5), 3);
  assert.equal(pick(3, 26.9), 2);
});
test('an offset into the arrays and a count read the right thresholds', () => {
  const t = [999, 999, 0, 5, 50], b = [0, 0, 0, 0.2, 0];
  assert.equal(pickLevel(t, b, 2, 2, 0, 100), 1, 'count 2 stops at level 1');
  assert.equal(pickLevel(t, b, 2, 3, 0, 6), 1);
  assert.equal(pickLevel(t, b, 2, 3, 1, 4.1), 1, 'band of 5 at 0.2 holds down to 4');
  assert.equal(pickLevel(t, b, 2, 3, 1, 3.9), 0);
});
