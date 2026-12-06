// Last Train hands its scene to the engine's per-frame contact check (AGENTS.md rule 11, the consumers of the contact
// API): the three film modules load in Node, and their one binding helper makes the drawn terrain the contact terrain
// and binds every model through @margoengine/gltf/physics, refusing a model without authored collision.
import test from 'node:test';
import assert from 'node:assert/strict';

test('the Last Train modules load and bind the terrain and models through the package API', async () => {
  const [film, explainers, graphics] = await Promise.all([
    import('../examples/showcase-films/last-train.js'),
    import('../examples/showcase-films/last-train-explainers.js'),
    import('../examples/showcase-films/last-train-graphics.js'),
  ]);
  assert.equal(typeof film.buildTrain, 'function');
  assert.equal(typeof explainers.mountExplainer, 'function');
  assert.ok(graphics.HOUSE);
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  const stream = { drawnHeightAt: () => 0, drawnHoleAt: () => false };
  await explainers.bindContacts(engine, { terrain: stream });
  assert.ok(
    globalThis[Symbol.for('margoengine.scene-terrain-contacts.v1')].get(engine),
    'the terrain is the contact terrain',
  );
  assert.throws(
    () => globalThis[Symbol.for('margoengine.verify-scene-contacts.v1')](engine),
    /No physical surfaces verified/,
  );
  // An untagged model stops the page at setup, naming it, rather than drawing unchecked.
  const model = { engine, primitives: [], nodes: [], asset: { doc: {} } };
  await assert.rejects(explainers.bindContacts(engine, { models: [model] }), /No collision surfaces in model/);
});
