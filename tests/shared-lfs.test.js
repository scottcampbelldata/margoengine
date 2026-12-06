import assert from 'node:assert/strict';
import test from 'node:test';
import { rejectLFSPointer } from '../packages/shared/lfs.js';

const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n';
test('a Git LFS pointer, as text or as bytes, is refused with the file name and the fix', () => {
  for (const data of [pointer, new TextEncoder().encode(pointer)])
    assert.throws(() => rejectLFSPointer(data, 'models/tower.glb'), (e) => e.code === 'failed' && /models\/tower\.glb is a Git LFS pointer file/.test(e.message) && /git lfs pull/.test(e.message));
});
test('real data, short data and a near miss pass', () => {
  assert.doesNotThrow(() => rejectLFSPointer('{"asset":{"version":"2.0"}}', 'a.gltf'));
  assert.doesNotThrow(() => rejectLFSPointer(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), 'a.glb'));
  assert.doesNotThrow(() => rejectLFSPointer('version https://git-lf', 'short'));
  assert.doesNotThrow(() => rejectLFSPointer(new Uint8Array(0), 'empty'));
  assert.doesNotThrow(() => rejectLFSPointer('version https://git-lfX.github.com', 'near'));
});
