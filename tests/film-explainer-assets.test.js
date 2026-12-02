// Last Train's six machines explainers (C8, C9, C12, C14, C15, C16) failed with 404s: the film loaded every asset as
// `<lane>margo/<id>.margo`, the stone-timber lane's layout, while the machines lane keeps one folder per asset, several
// parts in some. Every asset now has its own folder with an asset.json manifest (@margoengine/scenes/library), the
// explainers load through loadLibraryAsset, and check-inputs runs tools/library-index.mjs unresolvedAssetFolders on
// every folder they reference (packages/scenes/test/asset-manifest.test.js tests the check itself).
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXPLAINERS, explainerAssetFolders } from '../examples/showcase-films/last-train-explainers.js';

test('every explainer asset is referenced by its own folder, which the manifest check resolves', () => {
  const folders = explainerAssetFolders();
  assert.ok(folders.includes('alpine-railway/explainers/machines/c14-hydro-chain/'));
  assert.ok(folders.includes('alpine-railway/explainers/stone-timber/c10-avalanche-gallery/'));
  for (const spec of Object.values(EXPLAINERS))
    for (const [lane, id] of spec.assets) assert.ok(folders.includes(`${lane}${id}/`), `${id} is checked`);
  assert.ok(folders.every((f) => /^alpine-railway\/explainers\/(machines|stone-timber)\/[a-z0-9-]+\/$/.test(f)));
});
