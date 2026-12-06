// tools/shot/contact-intent.mjs: baked contact points become intent with the binary chunk byte for byte unchanged;
// receiver lists fold, rows lose their points, joints are written from data, and a joint that names no node or an
// animated part with no joint is a problem; a file it cannot read fails (exit 2), never converts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { convertFile, writeGLB } from '../tools/shot/contact-intent.mjs';

const doc = () => ({
  asset: { version: '2.0' },
  nodes: [
    { name: 'Body', extras: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': ['BogieF', 'BogieF', 'BogieR'], 'margo:contactPoints': [0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 0, 2, 0, 0, 0, -1, 0] } },
    { name: 'Window', extras: { 'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'Body', 'margo:contactPoints': [0, 0, 0, 1, 0, 0] } },
    { name: 'Bench', extras: { 'margo:collider': 'mesh', 'margo:contact': 'attached', margo: { contact: { instances: [
      { instance: 0, properties: { 'margo:contact': 'attached', 'margo:contactTarget': 'Floor', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } },
      { instance: 1, properties: { 'margo:contact': 'attached', 'margo:contactTarget': 'Floor', 'margo:contactPoints': [1, 0, 0, 0, -1, 0] } },
    ] } } } },
    { name: 'Door', extras: { 'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'Body', 'margo:contactPoints': [0, 0, 0, 1, 0, 0] } },
    { name: 'Wheel', extras: { 'margo:collider': 'mesh', 'margo:contact': 'rolling', 'margo:contactSurface': 'rail', 'margo:treads': [0, 0, 0, 0.4] } },
  ],
});
const bin = Uint8Array.from({ length: 64 }, (_, i) => (i * 37) & 255);
const glb = (json) => writeGLB(json, Uint8Array.from([64, 0, 0, 0, 0x42, 0x49, 0x4e, 0x00, ...bin]));
const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true))));

test('baked points become intent; the binary chunk is byte-identical; joints come from data', () => {
  const input = glb(doc());
  const { bytes, report } = convertFile(input, { Window: { joint: 'slide', axis: 1, range: [-0.45, 0], guide: 'Body' } });
  assert.deepEqual(report, { nodes: 3, rows: 2, joints: 1, problems: [] });
  const tail = (b) => b.subarray(20 + new DataView(b.buffer, b.byteOffset).getUint32(12, true));
  assert.deepEqual(tail(bytes), tail(input));
  const out = parse(bytes).nodes;
  assert.deepEqual(out[0].extras['margo:contactTarget'], ['BogieF', 'BogieR']);
  assert.equal(out[0].extras['margo:contactPoints'], undefined);
  assert.deepEqual(out[1].extras, { 'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'Body', 'margo:joint': 'slide', 'margo:jointAxis': 1, 'margo:jointRange': [-0.45, 0], 'margo:jointGuide': 'Body' });
  assert.deepEqual(out[2].extras.margo.contact.instances.map((r) => r.properties), [0, 1].map(() => ({ 'margo:contact': 'attached', 'margo:contactTarget': 'Floor' })));
  assert.deepEqual(out[4].extras, doc().nodes[4].extras);
});

test('known defects: a joint naming no node, a bad joint, an animated part with no joint; an unreadable file fails', () => {
  const animated = { ...doc(), animations: [{ channels: [{ target: { node: 3, path: 'translation' } }] }] };
  const { report } = convertFile(glb(animated), { Nowhere: { joint: 'slide', range: [0, 1] }, Body: { joint: 'twist', range: [0, 1] } });
  assert.deepEqual(report.problems, [
    'joint for Nowhere: no node of that name',
    'joint for Body: needs joint slide or hinge, axis 0 to 2 and a range [min, max]',
    'Door: animated, but no joint can be inferred; add it to the joints file',
  ]);
  assert.throws(() => convertFile(new Uint8Array(24)), /Not a glTF 2.0 GLB/);
  const run = spawnSync(process.execPath, ['tools/shot/contact-intent.mjs', 'no-such-file.glb', 'out.glb'], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /cannot run/);
});
