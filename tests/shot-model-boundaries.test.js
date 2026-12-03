import assert from 'node:assert/strict';
import { inspectModelContacts } from '../tools/shot/inspect-model-contacts.mjs';
import { test } from 'node:test';
import { joinGLB, splitGLB } from '@margoengine/exporters';
import { bakeModelBoundaries, blenderGeometry } from '../tools/shot/bake-model-boundaries.mjs';

test('a boundary bake keeps real contact vertices and the encoded geometry', () => {
  const xyz = new Float32Array([1, 0, 0, 0, 0, 1, 0.25, 0, 0.25]);
  const document = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: xyz.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: xyz.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 0, 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      { name: 'Deck', mesh: 0, extras: { margo: { properties: { 'margo:contact': 'fixed' } } } },
      {
        name: 'Foot',
        mesh: 0,
        extras: {
          margo: {
            properties: {
              'margo:contact': 'supported',
              'margo:contactTarget': 'Deck',
              'margo:contactPoints': [0.25, 0, 0.25, 0, -1, 0],
            },
          },
        },
      },
    ],
    scenes: [{ nodes: [0, 1] }],
    scene: 0,
  };
  const bin = new Uint8Array(xyz.buffer);
  const source = joinGLB({ json: document, bin, chunks: [] });
  const baked = bakeModelBoundaries(source);
  assert.equal(baked.meshNodes, 2);
  const parts = splitGLB(baked.bytes);
  assert.deepEqual(parts.bin, bin);
  assert.equal(blenderGeometry(parts)[0][0].vertices.length, 60);
  const foot = parts.json.nodes[1];
  assert.equal(foot.extras.margo.contact.samples[0].vertex, 2);
  assert.equal(foot.extensions.KHR_physics_rigid_bodies.collider.geometry.mesh, 0);
  assert.deepEqual(foot.extras.margo.surface.surfaces[0].positions, 0);

  for (const node of document.nodes) node.extras = { ...node.extras.margo.properties };
  const stock = bakeModelBoundaries(joinGLB({ json: document, bin, chunks: [] }));
  assert.deepEqual(splitGLB(stock.bytes), parts);
});

test('contact inspection rejects a plan with zero physical probes', async () => {
  await assert.rejects(inspectModelContacts('.', []), /Missing structural probe models/);
  await assert.rejects(inspectModelContacts('.', [{ asset: 'ladder', cases: [] }]), /at least one probe/);
});
