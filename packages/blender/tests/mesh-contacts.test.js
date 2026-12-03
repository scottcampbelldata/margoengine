import assert from 'node:assert/strict';
import test from 'node:test';
import { margoComponents } from '@margoengine/blender/components';

function bridge() {
  const nodes = ['Span', 'Pier'].map((name, mesh) => ({
    name, mesh, extras: { margo: { properties: { 'margo:collider': 'mesh', 'margo:contact': mesh ? 'fixed' : 'supported' } } },
  }));
  Object.assign(nodes[0].extras.margo.properties, {
    'margo:contactTarget': 'Pier', 'margo:contactPoints': [.125,0,0,0,-1,0],
  });
  const vertices = new Float32Array(60);
  vertices[40] = .125;
  return { document: { nodes }, geometry: [[{vertices}], [{vertices}]] };
}

test('Blender mesh-only structures load physics and resolve named contact points on the exported surface', () => {
  const asset = bridge();
  const {document, hasPhysics} = margoComponents(asset);
  assert.equal(hasPhysics, true);
  assert.deepEqual(document.extensionsUsed, ['KHR_physics_rigid_bodies']);
  assert.deepEqual(document.extras.margo, {worldAnchor:1});
  assert.deepEqual(document.nodes[0].extras.margo.contact, {mode:'supported', samples:[
    {primitive:0,vertex:2,target:{node:1},direction:[0,-1,0]},
  ]});
  assert.equal(asset.document.extras, undefined);
});

test('Blender contact authoring rejects missing or ambiguous receivers, floating landmarks and duplicate fixed roots', () => {
  for (const mutate of [
    a=>a.document.nodes[1].name='Elsewhere',
    a=>a.document.nodes.push({...a.document.nodes[1]}),
    a=>a.document.nodes[0].extras.margo.properties['margo:contactPoints'][0]=.126,
    a=>a.document.nodes[1].extras.margo.properties['margo:trigger']=true,
    a=>a.document.nodes.push({...a.document.nodes[1],name:'Other root'}),
  ]) {
    const asset=bridge();
    mutate(asset);
    assert.throws(()=>margoComponents(asset), /fix the custom property in Blender/);
  }
});
