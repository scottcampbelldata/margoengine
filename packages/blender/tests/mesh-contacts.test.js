import assert from 'node:assert/strict';
import test from 'node:test';
import { margoComponents } from '@margoengine/blender/components';

function bridge() {
  const nodes = ['Span', 'Pier'].map((name, mesh) => ({
    name,
    mesh,
    extras: { margo: { properties: { 'margo:collider': 'mesh', 'margo:contact': mesh ? 'fixed' : 'supported' } } },
  }));
  Object.assign(nodes[0].extras.margo.properties, {
    'margo:contactTarget': 'Pier',
    'margo:contactPoints': [0.125, 0, 0, 0, -1, 0],
  });
  const vertices = new Float32Array(60);
  vertices[40] = 0.125;
  return { document: { nodes }, geometry: [[{ vertices }], [{ vertices }]] };
}

test('Blender mesh-only structures load physics and resolve named contact points on the exported surface', () => {
  const asset = bridge();
  const { document, hasPhysics } = margoComponents(asset);
  assert.equal(hasPhysics, true);
  assert.deepEqual(document.extensionsUsed, ['KHR_physics_rigid_bodies']);
  assert.deepEqual(document.extras.margo, { worldAnchor: 1 });
  assert.deepEqual(document.nodes[0].extras.margo.contact, {
    mode: 'supported',
    samples: [{ primitive: 0, vertex: 2, target: { node: 1 }, direction: [0, -1, 0] }],
  });
  assert.equal(asset.document.extras, undefined);
});

test('Blender contact authoring rejects missing or ambiguous receivers, floating landmarks and duplicate fixed roots', () => {
  for (const mutate of [
    (a) => (a.document.nodes[1].name = 'Elsewhere'),
    (a) => a.document.nodes.push({ ...a.document.nodes[1] }),
    (a) => (a.document.nodes[0].extras.margo.properties['margo:contactPoints'][0] = 0.126),
    (a) => (a.document.nodes[1].extras.margo.properties['margo:trigger'] = true),
    (a) => a.document.nodes.push({ ...a.document.nodes[1], name: 'Other root' }),
  ]) {
    const asset = bridge();
    mutate(asset);
    assert.throws(() => margoComponents(asset), /fix the custom property in Blender/);
  }
});

test('adding a Blender mesh contact preserves existing physics materials and filters', () => {
  const asset = bridge();
  const imported = { restitution: 0.75 };
  asset.document.extensions = { KHR_physics_rigid_bodies: { physicsMaterials: [imported], collisionFilters: [{}] } };
  asset.document.nodes[0].extras.margo.properties['margo:friction'] = 0.25;
  const { document } = margoComponents(asset);
  assert.deepEqual(document.extensions.KHR_physics_rigid_bodies.collisionFilters, [{}]);
  assert.deepEqual(document.extensions.KHR_physics_rigid_bodies.physicsMaterials[0], imported);
  assert.equal(document.nodes[0].extensions.KHR_physics_rigid_bodies.collider.physicsMaterial, 1);
  assert.equal(document.extensions.KHR_physics_rigid_bodies.physicsMaterials[1].dynamicFriction, 0.25);
});

test('Blender dynamic contacts require an authored rigid hull swept on every step', () => {
  const asset = bridge();
  const tags = {
    'margo:collider': 'hull',
    'margo:body': 'dynamic',
    'margo:contact': 'dynamic',
    'margo:ccd': true,
    'margo:ccdEveryStep': true,
  };
  asset.document.nodes[0].extras.margo.properties = tags;
  const { document } = margoComponents(asset);
  assert.deepEqual(document.nodes[0].extras.margo.contact, { mode: 'dynamic' });
  assert.equal(document.nodes[0].extensions.KHR_physics_rigid_bodies.motion.extras.margo.ccdEveryStep, true);
  for (const overrides of [
    { 'margo:ccdEveryStep': false },
    { 'margo:collider': 'box' },
    { 'margo:contactTarget': 'Pier' },
  ]) {
    asset.document.nodes[0].extras.margo.properties = { ...tags, ...overrides };
    assert.throws(() => margoComponents(asset), /fix the custom property in Blender/);
  }
});
