// tools/shot/install-asset.mjs: an asset lands in the library byte for byte (SHA-256 checked) and is queued for the NAS;
// a missing file or a folder outside the library fails, never installs.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installAsset, installAssets, sha256File } from '../tools/shot/install-asset.mjs';

test('install-asset copies into the library with a matching SHA-256 and queues the NAS copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'install-asset-'));
  try {
    const file = join(root, 'train-intent.glb');
    writeFileSync(file, Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31) & 255)));
    const library = join(root, 'library'),
      outbox = join(root, 'outbox');
    const done = await installAsset(file, 'alpine-railway/train/train-film', {
      library,
      nas: 'YouTube Assets/Blender/blender-library/alpine-railway/train/train-film',
      outbox,
    });
    assert.equal(done.sha256, await sha256File(file));
    assert.deepEqual(readFileSync(done.path), readFileSync(file));
    assert.deepEqual(
      readdirSync(join(library, 'alpine-railway/train/train-film')),
      ['train-intent.glb'],
      'no hidden file left',
    );
    assert.deepEqual(readFileSync(done.queued), readFileSync(file));
    await assert.rejects(installAsset(join(root, 'none.glb'), 'x', { library }), /no file at/);
    await assert.rejects(installAsset(file, '../outside', { library }), /inside the library/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("install-asset installs an asset folder's files together, and none when one is missing", async () => {
  const root = mkdtempSync(join(tmpdir(), 'install-assets-'));
  try {
    const a = join(root, 'asset.json'),
      b = join(root, 'part.glb');
    writeFileSync(a, '{"format":"margo-asset"}');
    writeFileSync(b, Buffer.from([1, 2, 3]));
    const library = join(root, 'library');
    const done = await installAssets([a, b], 'track/kit/sleeper/x', { library });
    assert.deepEqual(
      done.map((d) => d.path),
      [join(library, 'track/kit/sleeper/x/asset.json'), join(library, 'track/kit/sleeper/x/part.glb')],
    );
    await assert.rejects(installAssets([a, join(root, 'gone.glb')], 'track/kit/sleeper/y', { library }), /no file at/);
    assert.throws(() => readdirSync(join(library, 'track/kit/sleeper/y')), /ENOENT/, 'nothing installed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
