// clamp keeps the bounds it is given and defaults to 0..1 (a film's one-argument clamp dropped shot 2's bounds and
// drew shot 1, KB-FILM-SHOT2AIM1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clamp } from '../dist/mathutils.js';

test('clamp: bounds when given, 0 to 1 without', () => {
  assert.equal(clamp(20.5, 16, 27.99), 20.5);
  assert.equal(clamp(30, 16, 27.99), 27.99);
  assert.equal(clamp(2), 1);
  assert.equal(clamp(-1), 0);
  assert.equal(clamp(0.25), 0.25);
});
