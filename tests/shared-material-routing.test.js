import assert from 'node:assert/strict';
import test from 'node:test';
import { primitiveAfterOpaque } from '../packages/shared/material-routing.js';

test('a primitive goes after the opaque phase only when its effective extension says afterOpaque: true', () => {
  assert.equal(primitiveAfterOpaque({ material: { extension: { afterOpaque: true } } }), true);
  assert.equal(primitiveAfterOpaque({ material: {} }), false);
  assert.equal(primitiveAfterOpaque({ material: { extension: {} } }), false);
  assert.equal(primitiveAfterOpaque({ material: { extension: { afterOpaque: 'yes' } } }), false, 'only the boolean');
});
test('the primitive\'s own extension overrides its material\'s', () => {
  assert.equal(primitiveAfterOpaque({ extension: { afterOpaque: false }, material: { extension: { afterOpaque: true } } }), false);
  assert.equal(primitiveAfterOpaque({ extension: { afterOpaque: true }, material: {} }), true);
});
