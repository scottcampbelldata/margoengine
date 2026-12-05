import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { joinGLB, splitGLB } from '@margoengine/exporters';
import { auditContacts, missFamilies } from '../tools/shot/contact-audit.mjs';
import { tagModelContacts } from '../tools/shot/contact-tag.mjs';

/** A floor, a box on it and a box on that, as one GLB; `lift` raises the top box after tagging. */
async function stack(lift) {
  const bin = new Uint8Array(228);
  new Float32Array(bin.buffer, 0, 12).set([-2, 0, -2, -2, 0, 2, 2, 0, -2, 2, 0, 2]);
  new Uint16Array(bin.buffer, 48, 6).set([0, 1, 2, 1, 3, 2]);
  new Float32Array(bin.buffer, 60, 24).set([
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5,
  ]);
  new Uint16Array(bin.buffer, 156, 36).set([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [[0, 48], [48, 12], [60, 96], [156, 72]].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-2, 0, -2], max: [2, 0, 2] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, 0, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }, { primitives: [{ attributes: { POSITION: 2 }, indices: 3 }] }],
    nodes: [
      { name: 'Set', children: [1, 2, 3] },
      { name: 'Floor', mesh: 0 },
      { name: 'Base', mesh: 1 },
      { name: 'Top', mesh: 1, translation: [0, 0.5, 0] },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  const tagged = splitGLB((await tagModelContacts(joinGLB({ json, bin, chunks: [] }))).bytes);
  tagged.json.nodes[3].translation[1] += lift;
  return joinGLB(tagged);
}

test('the contact audit loads a GLB on the CPU and lists every missed contact with its gap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    const seated = join(dir, 'seated.glb'), lifted = join(dir, 'lifted.glb');
    writeFileSync(seated, await stack(0));
    writeFileSync(lifted, await stack(0.04));
    const ok = await auditContacts([seated]);
    assert.equal(ok.surfaces, 3);
    assert.deepEqual(ok.misses, []);
    const { misses } = await auditContacts([lifted]);
    assert.ok(misses.length > 1, 'every sample of the lifted box is listed, not only the first');
    assert.ok(misses.every((m) => m.name === 'Top' && m.mode === 'supported' && Math.abs(m.gap - 0.04) < 1e-3));
    assert.match(misses[0].message, /^Missing supported contact at Top vertex \d+ .*gap 0\.0400 m/);
    assert.deepEqual(missFamilies(misses), [['Top', misses.length]]);
    await assert.rejects(auditContacts([]), /Name at least one model/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
