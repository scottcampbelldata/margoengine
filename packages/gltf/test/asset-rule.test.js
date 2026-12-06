// The library asset rule (FORMAT.md of @margoengine/blender, "Library assets: what an asset may and may not hold"):
// every forbidden kind of content raises its own coded finding, a clean vehicle asset and a character's clips pass,
// and the rule reads a document before load and after resolveMargoTags alike.
import assert from 'node:assert/strict';
import test from 'node:test';
import { assetRuleFindings, ASSET_ALLOWED_TAGS, ASSET_FORBIDDEN_TAGS } from '../dist/asset-entry.js';
import { resolveMargoTags } from '../dist/model-entry.js';

const codes = (doc) => assetRuleFindings(doc).map((f) => `${f.code} ${f.node} ${f.what}`);
const clean = () => ({
  nodes: [
    { name: 'body', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': 'bogie', 'margo:mass': 30000, 'margo:lod_coverage': 1 } },
    { name: 'door', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'body', 'margo:joint': 'slide', 'margo:jointAxis': 0, 'margo:jointRange': [-0.6, 0] } },
    { name: 'lamp', extras: { 'margo:light': 'spot', 'margo:intensity': 200 } },
    { name: 'curtain', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'body', 'margo:cloth': 'woolGabardine' } },
  ],
  scenes: [{ nodes: [0, 1, 2, 3], extras: { 'margo:contactModel': 'coach' } }],
});

test('a clean vehicle asset passes: intent, joints, cloth, colliders, mass, lamps and export hints', () => {
  assert.deepEqual(codes(clean()), []);
  // The builder's markers are not asset vocabulary: the converter turns them into joints and cloth.
  const marked = clean();
  Object.assign(marked.nodes[1].extras, { 'margo:moving': 1 });
  assert.deepEqual(codes(marked), ['asset-unknown-tag door margo:moving']);
});

test('each forbidden kind raises its own code naming the node and the tag', () => {
  const doc = clean();
  Object.assign(doc.nodes[0].extras, { 'margo:contactPoints': [0, 0, 0, 0, -1, 0], 'margo:ccd': true, 'margo:seatOffset': 0.02 });
  Object.assign(doc.nodes[1].extras, { 'margo:linearVelocity': [1, 0, 0], 'margo:embed': 0.1 });
  doc.nodes.push({ name: 'shotCam', camera: 0 });
  doc.scenes[0].extras['margo:film'] = 'last-train';
  assert.deepEqual(codes(doc).sort(), [
    'asset-contact-points body margo:contactPoints',
    'asset-per-film-value door margo:linearVelocity',
    'asset-per-film-value shotCam camera',
    'asset-seating-nudge door margo:embed',
    'asset-solver-tuning body margo:ccd',
    'asset-unknown-tag body margo:seatOffset',
    'asset-unknown-tag scene 0 margo:film',
  ]);
  assert.match(assetRuleFindings(doc).find((f) => f.code === 'asset-contact-points').message, /^body: 'margo:contactPoints' bakes contact points/);
});

test('keyframes moving a part and morph bakes on unskinned meshes fail; a skin clip and face weights pass', () => {
  const doc = clean();
  doc.nodes.push({ name: 'hips' }, { name: 'face', mesh: 0, skin: 0 }, { name: 'cloth', mesh: 0 });
  doc.skins = [{ joints: [4] }];
  doc.animations = [{
    channels: [
      { target: { node: 1, path: 'translation' } }, { target: { node: 1, path: 'translation' } },
      { target: { node: 0, path: 'rotation' } },
      { target: { node: 4, path: 'rotation' } }, { target: { node: 5, path: 'weights' } },
      { target: { node: 6, path: 'weights' } },
    ],
  }];
  assert.deepEqual(codes(doc), [
    'asset-keyframed-motion door translation',
    'asset-keyframed-motion body rotation',
    'asset-sim-bake cloth weights',
  ]);
});

test('the rule reads a resolved document: baked points survive resolveMargoTags as findings', () => {
  const doc = {
    nodes: [
      { name: 'ground', mesh: 0, extras: { 'margo:collider': 'mesh' } },
      { name: 'crate', mesh: 0, extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': 'ground', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } },
    ],
  };
  resolveMargoTags(doc, () => [{ vertices: [0, 0, 0, 1, 0, 0, 0, 0, 1], stride: 3 }]);
  assert.equal(doc.nodes[1].extras['margo:contactPoints'], undefined, 'resolved: the flat tag moved');
  assert.deepEqual(codes(doc), ['asset-contact-points crate margo:contactPoints']);
});

test('the allowed and forbidden lists do not overlap and every forbidden tag fails', () => {
  for (const tag of Object.keys(ASSET_FORBIDDEN_TAGS)) {
    assert.ok(!ASSET_ALLOWED_TAGS.includes(tag), tag);
    assert.equal(assetRuleFindings({ nodes: [{ name: 'n', extras: { [tag]: 1 } }] })[0].code, ASSET_FORBIDDEN_TAGS[tag]);
  }
});
