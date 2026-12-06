import assert from 'node:assert/strict';
import test from 'node:test';
import { margoComponents } from '../dist/components.js';

const baseTags = { 'margo:collider': 'mesh', 'margo:contact': 'fixed' };
const propTags = {
  'margo:collider': 'mesh',
  'margo:contact': 'supported',
  'margo:contactTarget': 'Floor',
  'margo:contactPoints': [0, 0, 0, 0, -1, 0],
};

function fixture(floorExtras, crateExtras) {
  return {
    document: {
      asset: { version: '2.0' },
      nodes: [
        { mesh: 0, name: 'Floor', extras: floorExtras },
        { mesh: 1, name: 'Crate', extras: crateExtras },
      ],
    },
    geometry: [[{ vertices: new Float32Array(20) }], [{ vertices: new Float32Array(20) }]],
  };
}

test('stock Blender contact tags produce the same solver metadata as add-on tags', () => {
  const floor = { ...baseTags, author: 'Workshop' };
  const crate = {
    ...propTags,
    margo: { custom: 'keep', properties: { 'margo:contactPoints': [...propTags['margo:contactPoints']] } },
  };
  const raw = fixture(floor, crate);
  const converted = margoComponents(raw).document;
  const addon = fixture(
    { author: 'Workshop', margo: { properties: baseTags } },
    { margo: { custom: 'keep', properties: propTags } },
  );
  assert.deepEqual(converted, margoComponents(addon).document);
  assert.equal(converted.extras.margo.worldAnchor, 0);
  assert.deepEqual(converted.nodes[1].extras.margo.contact, {
    mode: 'supported',
    samples: [{ primitive: 0, vertex: 0, target: { node: 0 }, direction: [0, -1, 0] }],
  });
  assert.equal(raw.document.nodes[0].extras['margo:contact'], 'fixed');
  assert.equal(raw.document.nodes[0].extras.margo, undefined);
});

test('conflicting or malformed stock Blender tags fail with the object name', () => {
  assert.throws(
    () => margoComponents(fixture({ ...baseTags, margo: { properties: { 'margo:contact': 'attached' } } }, {})),
    /Floor.*margo:contact.*agreement/,
  );
  assert.throws(
    () => margoComponents(fixture({ ...baseTags, margo: { properties: [] } }, {})),
    /Floor.*extras\.margo\.properties/,
  );
});
