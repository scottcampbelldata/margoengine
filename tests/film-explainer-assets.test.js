// Last Train's six machines explainers (C8, C9, C12, C14, C15, C16) failed with 404s: the film loaded every asset as
// `<lane>margo/<id>.margo`, the stone-timber lane's layout, while the machines lane keeps one folder per asset, several
// parts in some. Every asset now has its own folder with an asset.json manifest (@margoengine/scenes/library), the
// explainers load through it, and check-inputs names any folder a film references that the layout cannot resolve.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { unresolvedAssets } from '../examples/showcase-films/check-inputs.mjs';
import { EXPLAINERS, explainerAssetFolders } from '../examples/showcase-films/last-train-explainers.js';

const manifest = (id, parts, data) =>
  JSON.stringify({ format: 'margo-asset', version: 1, id, parts, ...(data ? { data } : {}) });

test('an asset resolves from its folder and manifest, parts and data; the old layouts and missing files do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-library-'));
  try {
    const put = (path, text = '') => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    // A machines asset in three parts and a stone-timber asset with its data: both in the one layout.
    const hydro = 'lane/machines/c14-hydro-chain/';
    for (const part of ['c14-dam-penstock.margo', 'c14-powerhouse.margo', 'c14-yard-line.margo']) put(hydro + part);
    put(
      hydro + 'asset.json',
      manifest('c14-hydro-chain', ['c14-dam-penstock.margo', 'c14-powerhouse.margo', 'c14-yard-line.margo']),
    );
    const gallery = 'lane/stone/c10-avalanche-gallery/';
    put(gallery + 'c10-avalanche-gallery.margo');
    put(gallery + 'c10-avalanche-gallery.json', '{}');
    put(
      gallery + 'asset.json',
      manifest('c10-avalanche-gallery', ['c10-avalanche-gallery.margo'], 'c10-avalanche-gallery.json'),
    );
    // The stone-timber lane's old layout (margo/<id>.margo, no folder of its own), a part that is not there, a bad manifest.
    put('lane/old/margo/c4a-centring.margo');
    const broken = 'lane/machines/c8-tunnelling-rig/';
    put(broken + 'c8-rig.margo');
    put(broken + 'asset.json', manifest('c8-tunnelling-rig', ['c8-rig.margo', 'c8-spoil-train.margo']));
    put('lane/machines/c12-rotary-plough/asset.json', '{"id":"c12"}');

    assert.deepEqual(unresolvedAssets(root, [hydro, gallery]), []);
    const bad = unresolvedAssets(root, ['lane/old/c4a-centring/', broken, 'lane/machines/c12-rotary-plough/']);
    assert.deepEqual(
      bad.map((b) => b.folder),
      ['lane/old/c4a-centring/', broken, 'lane/machines/c12-rotary-plough/'],
    );
    assert.match(bad[0].why, /no asset\.json/);
    assert.match(bad[1].why, /c8-spoil-train\.margo/);
    assert.match(bad[2].why, /margo-asset/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('every explainer asset is referenced by its own folder, which the manifest check resolves', () => {
  const folders = explainerAssetFolders();
  assert.ok(folders.includes('alpine-railway/explainers/machines/c14-hydro-chain/'));
  assert.ok(folders.includes('alpine-railway/explainers/stone-timber/c10-avalanche-gallery/'));
  for (const spec of Object.values(EXPLAINERS))
    for (const [lane, id] of spec.assets) assert.ok(folders.includes(`${lane}${id}/`), `${id} is checked`);
  assert.ok(folders.every((f) => /^alpine-railway\/explainers\/(machines|stone-timber)\/[a-z0-9-]+\/$/.test(f)));
});
