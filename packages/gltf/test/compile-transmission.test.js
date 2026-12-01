// KB-GHOST-COMPILE1: model.compile() on a model with KHR_materials_transmission threw "Cannot read properties of
// undefined (reading 'depth')": compile's context has no colour and no scene target, and shared/msaa.js sceneTarget
// matched undefined === undefined and then read the absent target's depth (the transmission hook's `takes`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneTarget } from '../../shared/msaa.js';

test('sceneTarget finds no target on a context that has neither a target nor a colour (compile)', () => {
  assert.equal(sceneTarget({ device: {}, format: 'rgba8unorm' }), undefined);
  assert.equal(sceneTarget({ color: undefined, depth: undefined }), undefined);
});
