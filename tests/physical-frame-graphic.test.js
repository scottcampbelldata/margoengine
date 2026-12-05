// tools/shot/physical-frame.mjs without a bound physical model: a frame passes only when every drawn mesh is one a
// package registered as visual-only (an explainer graphic); an unregistered mesh or an empty frame fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPhysicalFrame } from '../tools/shot/physical-frame.mjs';
import { setVisualMesh } from '../packages/shared/visual-mesh.js';

test('a graphic-only frame is verified by its visual meshes; anything else fails closed', () => {
  const engine = { store: { hidden: [false, false], parents: [-1, -1] }, scene: { meshes: new Map() } };
  assert.throws(() => checkPhysicalFrame(engine), /Missing solver boundary verifier/);
  const card = { id: 0, name: 'card', geometry: {} }, prop = { id: 1, name: 'prop', geometry: {} };
  engine.scene.meshes.set(0, card);
  setVisualMesh(card, '@margoengine/materials/graphic', 'graphic');
  assert.equal(checkPhysicalFrame(engine), 1);
  engine.scene.meshes.set(1, prop);
  assert.throws(() => checkPhysicalFrame(engine), /drawn mesh prop/);
  engine.store.hidden[1] = true;
  assert.equal(checkPhysicalFrame(engine), 1);
  assert.throws(() => setVisualMesh({}, 'film', 'graphic'), /owning @margoengine package/);
});
