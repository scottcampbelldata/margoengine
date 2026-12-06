import assert from 'node:assert/strict';
import test from 'node:test';
import { joinGLB, readAccessor, splitGLB } from '@margoengine/exporters';
import { bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '@margoengine/gltf/physics';
import { composeMatrix } from '@margoengine/math/mat4';
import { Physics } from '@margoengine/physics';
import { clearMeshSource, setMeshSource } from '../packages/shared/mesh-source.js';
import { blenderGeometry } from '../tools/shot/bake-model-boundaries.mjs';
import { tagFoundationSeat, tagModelContacts } from '../tools/shot/contact-tag.mjs';
import { checkPhysicalFrame as checkFrame } from '../tools/shot/physical-frame.mjs';
import { verifyScatterContacts } from '@margoengine/scatter/contact-check';
// The tool's own reference to the package verifier, as the render realm imports it.
const checkPhysicalFrame = (engine) =>
  checkFrame(engine, undefined, undefined, false, { scene: verifyGLTFSceneContacts, scatter: verifyScatterContacts });

function model(gap = 0) {
  const bin = new Uint8Array(228);
  const floor = new Float32Array(bin.buffer, 0, 12);
  floor.set([-2, 0, -2, -2, 0, 2, 2, 0, -2, 2, 0, 2]);
  new Uint16Array(bin.buffer, 48, 6).set([0, 1, 2, 1, 3, 2]);
  const box = new Float32Array(bin.buffer, 60, 24);
  box.set([
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    0.5,
  ]);
  new Uint16Array(bin.buffer, 156, 36).set([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 12 },
      { buffer: 0, byteOffset: 60, byteLength: 96 },
      { buffer: 0, byteOffset: 156, byteLength: 72 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 8, type: 'VEC3' },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
      { primitives: [{ attributes: { POSITION: 2 }, indices: 3 }] },
    ],
    nodes: [
      { name: 'Set', children: [1, 2, 3], translation: [6, 2, -3] },
      { name: 'Floor', mesh: 0 },
      { name: 'Base', mesh: 1 },
      { name: 'Top', mesh: 1, translation: [0, 0.5 + gap, 0] },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return joinGLB({ json, bin, chunks: [] });
}

test('automatic GLB contact tagging finds the anchor and a two-step support path in world space', async () => {
  const bytes = model();
  const tagged = await tagModelContacts(bytes);
  assert.equal(tagged.anchor, 'Floor');
  assert.equal(tagged.taggedMeshes, 3);
  const { json, bin } = splitGLB(tagged.bytes);
  assert.deepEqual(bin, splitGLB(bytes).bin);
  assert.equal(json.extras.margo.worldAnchor, 1);
  assert.deepEqual(json.nodes[1].extras.margo.contact, { mode: 'fixed' });
  for (const [index, target] of [
    [2, 1],
    [3, 2],
  ]) {
    const { mode, samples } = json.nodes[index].extras.margo.contact;
    assert.equal(mode, 'supported');
    assert.ok(samples.length > 1);
    assert.ok(samples.every((sample) => sample.target.node === target && sample.vertex < 4));
  }
  const again = await tagModelContacts(tagged.bytes);
  assert.deepEqual(splitGLB(again.bytes).json, json);

  // The render gate sees these same authored indices and verifies witnesses on the posed solver colliders.
  const parts = splitGLB(tagged.bytes);
  const geometry = blenderGeometry(parts);
  const engine = {
    store: { hidden: [false, false, false, false], parents: [-1, 0, 0, 0], tick() {} },
    scene: { meshes: new Map(), plugins: new Map() },
  };
  const rendered = { engine, root: { name: 'Set' }, asset: { doc: json }, primitives: [] };
  for (const [i, definition] of json.nodes.entries()) {
    if (definition.mesh === undefined) continue;
    const translation = json.nodes[0].translation.map((value, axis) => value + (definition.translation?.[axis] ?? 0));
    const node = {
      id: i,
      name: definition.name,
      matrix: composeMatrix(translation, [0, 0, 0, 1], [1, 1, 1], new Float32Array(16)),
    };
    const [primitive] = json.meshes[definition.mesh].primitives;
    const part = {
      node,
      nodeIndex: i,
      vertices: geometry[definition.mesh][0].vertices,
      indices: Uint32Array.from(readAccessor(parts, primitive.indices).values),
      definition: primitive,
    };
    rendered.primitives.push(part);
    engine.scene.meshes.set(i, node);
    setMeshSource(node, { model: rendered, primitives: [part] });
  }
  using physics = new Physics(null);
  const binding = bindGLTFCollisionSurfaces(rendered, physics);
  try {
    assert.equal(await checkPhysicalFrame(engine), 3);
    const bearing = json.nodes[2].extras.margo.contact.samples;
    json.nodes[2].extras.margo.contact.samples = [
      { primitive: 0, vertex: 4, target: { node: 3 }, direction: [0, -1, 0] },
    ];
    assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact at Base/);
    json.nodes[2].extras.margo.contact.samples = bearing;
    rendered.primitives[2].node.matrix[13] += 0.012;
    assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact at Top/);
  } finally {
    binding.dispose();
    for (const node of engine.scene.meshes.values()) clearMeshSource(node);
  }
});

test('automatic GLB contact tagging refuses gaps, overlap and an ambiguous world anchor', async () => {
  await assert.rejects(tagModelContacts(model(0.02)), /No unique world anchor/);
  await assert.rejects(tagModelContacts(model(0.02), { anchor: 'Floor' }), /support path.*Top/);
  await assert.rejects(tagModelContacts(model(-0.02), { anchor: 'Floor' }), /interpenetrate/);
  await assert.rejects(tagModelContacts(model(-0.5), { anchor: 'Floor' }), /interpenetrate/);
});

test('separate certified models share a real foundation and reject a gap or penetration', async () => {
  const slab = splitGLB(model()),
    tower = splitGLB(model());
  slab.json.nodes[0].children = [1];
  slab.json.nodes[1].mesh = 1;
  slab.json.nodes[1].translation = [0, -0.5, 0];
  slab.json.extras = { margo: { contactModel: 'foundation' } };
  tower.json.nodes[0].children = [2, 3];
  const foundation = (await tagModelContacts(joinGLB(slab))).bytes;
  const source = (await tagModelContacts(joinGLB(tower), { anchor: 'Base' })).bytes;
  const seated = await tagFoundationSeat(source, { foundation, model: 'foundation' });
  const { json, bin } = splitGLB(seated.bytes);
  const formerAnchor = json.nodes[2].extras.margo.contact;
  assert.equal(json.extras.margo.worldAnchor, undefined);
  assert.equal(formerAnchor.mode, 'supported');
  assert.ok(formerAnchor.samples.length >= 2);
  assert.ok(formerAnchor.samples.every((sample) => sample.target.model === 'foundation' && sample.target.node === 1));
  assert.deepEqual(bin, splitGLB(source).bin);
  assert.equal(json.nodes[3].extras.margo.contact.samples[0].target.node, 2);

  for (const [y, message] of [
    [2.02, /No verified foundation bearing/],
    [1.98, /interpenetrate/],
  ]) {
    const offset = splitGLB(source);
    offset.json.nodes[0].translation[1] = y;
    await assert.rejects(tagFoundationSeat(joinGLB(offset), { foundation, model: 'foundation' }), message);
  }

  const engine = { store: { hidden: [], tick() {} }, scene: { meshes: new Map(), plugins: new Map() } };
  using physics = new Physics(null);
  await assert.rejects(
    tagFoundationSeat(source, { foundation, model: 'other' }),
    /disagrees with its authored contact model name/,
  );
  const bindings = [
    [foundation, 'unnamed upload'],
    [seated.bytes, 'tower'],
  ].map(([bytes, name]) => {
    const parts = splitGLB(bytes),
      geometry = blenderGeometry(parts);
    const doc = parts.json;
    const rendered = { engine, root: { name }, asset: { doc }, primitives: [] };
    for (const index of doc.nodes[0].children) {
      const definition = doc.nodes[index],
        id = engine.scene.meshes.size;
      const position = doc.nodes[0].translation.map((value, axis) => value + (definition.translation?.[axis] ?? 0));
      const node = {
        id,
        name: definition.name,
        matrix: composeMatrix(position, [0, 0, 0, 1], [1, 1, 1], new Float32Array(16)),
      };
      const primitive = doc.meshes[definition.mesh].primitives[0];
      const part = {
        node,
        nodeIndex: index,
        vertices: geometry[definition.mesh][0].vertices,
        indices: Uint32Array.from(readAccessor(parts, primitive.indices).values),
        definition: primitive,
      };
      rendered.primitives.push(part);
      engine.scene.meshes.set(id, node);
      engine.store.hidden[id] = false;
      setMeshSource(node, { model: rendered, primitives: [part] });
    }
    return { binding: bindGLTFCollisionSurfaces(rendered, physics), doc };
  });
  try {
    assert.equal(await checkPhysicalFrame(engine), 3);
    const receiver = bindings[0].doc.extras.margo;
    receiver.contactModel = 'changed identity';
    assert.throws(
      () => checkPhysicalFrame(engine),
      /Unresolved \w+ contact at Base vertex \d+: target .* is not a drawn receiver/,
    );
    receiver.contactModel = 'foundation';
    const base = [...engine.scene.meshes.values()].find((node) => node.name === 'Base');
    base.matrix[13] += 0.02;
    assert.throws(() => checkPhysicalFrame(engine), /Missing supported contact at Base/);
  } finally {
    for (const { binding } of bindings) binding.dispose();
    for (const node of engine.scene.meshes.values()) clearMeshSource(node);
  }
});

test('a downward support witness cannot use a board above it as its bearing', async () => {
  const parts = splitGLB(model());
  const { json } = parts;
  json.nodes[0].children = [2, 3];
  const input = joinGLB(parts);
  await assert.rejects(tagModelContacts(input, { anchor: 'Top' }), /support path.*Base/);
  const contact = {
    mode: 'supported',
    samples: [{ primitive: 0, vertex: 4, target: { node: 3 }, direction: [0, -1, 0] }],
  };
  json.nodes[2].extras = { margo: { contact } };
  await assert.rejects(tagModelContacts(joinGLB(parts), { anchor: 'Top' }), /Missing authored contact on Base/);
  contact.mode = 'attached';
  contact.samples[0].direction = [0, 1, 0];
  const attachment = await tagModelContacts(joinGLB(parts), { anchor: 'Top' });
  assert.equal(attachment.taggedMeshes, 2);
});
