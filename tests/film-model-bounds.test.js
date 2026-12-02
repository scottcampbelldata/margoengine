// Last Train swung its curtains as 0.93 m drops, a number copied from build_train.py, after the carriages were rebuilt
// with 1.04 m curtains (KB-TRAIN-DOORHEIGHT1). The film now reads the drop from the curtain's own mesh bounds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { meshHeight } from '../examples/showcase-films/model-bounds.mjs';

const doc = {
  nodes: [{ name: 'CarA_Curtain_L1a', children: [1] }, { name: 'CarA_Curtain_L1a_geo', mesh: 0 }, { name: 'Empty' }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }, { attributes: { POSITION: 1 } }] }],
  accessors: [
    { min: [-0.15, -1.04, -0.05], max: [0.15, 0.0, 0.05] },
    { min: [-0.07, -0.65, -0.07], max: [0.07, 0.02, 0.07] },
  ],
};

test("a curtain's drop comes from its mesh's bounds, through the moving part's _geo child", () => {
  assert.ok(Math.abs(meshHeight(doc, 'CarA_Curtain_L1a') - 1.06) < 1e-12);
  assert.ok(Math.abs(meshHeight(doc, 'CarA_Curtain_L1a_geo') - 1.06) < 1e-12);
});

test('a node with no mesh, or a mesh without bounds, is refused', () => {
  assert.throws(() => meshHeight(doc, 'Empty'), RangeError);
  assert.throws(() => meshHeight(doc, 'Missing'), RangeError);
  assert.throws(() => meshHeight({ ...doc, accessors: [{}, {}] }, 'CarA_Curtain_L1a'), /bounds/);
});
