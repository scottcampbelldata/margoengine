// nodeBounds: a node's geometry box from the glTF document alone. Last Train swung its curtains as 0.93 m drops, a
// number copied from build_train.py, after the carriages were rebuilt with 1.04 m curtains (KB-TRAIN-DOORHEIGHT1); the
// drop is now read from the curtain's own bounds, through the empty Blender exports above its mesh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeBounds } from '../dist/scene.js';

const doc = {
  nodes: [
    { name: 'CarA_Curtain_L1a', translation: [1, 2.86, 0], children: [1] },
    { name: 'CarA_Curtain_L1a_geo', mesh: 0, scale: [1, 2, 1] },
    { name: 'Empty' },
    { name: 'Turned', rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], mesh: 0 },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }, { attributes: { POSITION: 1 } }] }],
  accessors: [
    { min: [-0.15, -0.52, -0.05], max: [0.15, 0.0, 0.05] },
    { min: [-0.07, -0.3, -0.07], max: [0.07, 0.01, 0.07] },
  ],
};
const near = (a, b, label = '') =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-12, `${label} ${v} != ${b[i]}`));

test("a node's box holds its descendants' meshes under their transforms, in the node's own space", () => {
  const { min, max } = nodeBounds(doc, 'CarA_Curtain_L1a');
  near(min, [-0.15, -1.04, -0.07]);
  near(max, [0.15, 0.02, 0.07]);
  assert.ok(Math.abs(max[1] - min[1] - 1.06) < 1e-12, 'the drop, rod to hem');
});

test("a node's own transform does not move its box: a mesh node gives its mesh's own box", () => {
  near(nodeBounds(doc, 'Turned').min, [-0.15, -0.52, -0.07]);
  near(nodeBounds(doc, 'CarA_Curtain_L1a_geo').min, [-0.15, -0.52, -0.07], 'its own scale is not in its own space');
});

test('a missing node, an empty subtree or a POSITION without bounds is refused', () => {
  assert.throws(() => nodeBounds(doc, 'Missing'), /no node named Missing/);
  assert.throws(() => nodeBounds(doc, 'Empty'), /no mesh/);
  assert.throws(() => nodeBounds({ ...doc, accessors: [{}, {}] }, 'Turned'), /min and max/);
});
