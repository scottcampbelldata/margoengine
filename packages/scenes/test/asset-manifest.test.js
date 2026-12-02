// The one asset layout: an asset's own folder with an asset.json manifest of its parts and data. Before it, Last Train's
// explainers guessed each lane's layout and the machines lane's assets (one folder each, several parts) answered 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASSET_MANIFEST, fetchAssetManifest, parseAssetManifest, parseLibrary } from '@margoengine/scenes/library';
import { indexLibrary } from '../../../tools/library-index.mjs';

const hydro = {
  format: 'margo-asset',
  version: 1,
  id: 'c14-hydro-chain',
  parts: ['c14-dam-penstock.margo', 'c14-powerhouse.margo', 'c14-yard-line.margo'],
  data: 'c14.json',
};

test('a manifest lists the parts and data of an asset in its folder, joined to the folder', () => {
  const m = parseAssetManifest(hydro, 'https://x.test/lib/rail/machines/c14-hydro-chain/');
  assert.equal(m.id, 'c14-hydro-chain');
  assert.deepEqual(m.parts, [
    'https://x.test/lib/rail/machines/c14-hydro-chain/c14-dam-penstock.margo',
    'https://x.test/lib/rail/machines/c14-hydro-chain/c14-powerhouse.margo',
    'https://x.test/lib/rail/machines/c14-hydro-chain/c14-yard-line.margo',
  ]);
  assert.equal(m.data, 'https://x.test/lib/rail/machines/c14-hydro-chain/c14.json');
  assert.equal(parseAssetManifest({ ...hydro, data: undefined }, 'f').data, undefined);
  assert.equal(ASSET_MANIFEST, 'asset.json');
});

test('a bad manifest is refused with the asset named', () => {
  assert.throws(() => parseAssetManifest({ id: 'x', parts: ['a.margo'] }), TypeError);
  assert.throws(() => parseAssetManifest({ ...hydro, id: '' }), RangeError);
  assert.throws(() => parseAssetManifest({ ...hydro, parts: [] }), { name: 'RangeError', message: /c14-hydro-chain/ });
  assert.throws(() => parseAssetManifest({ ...hydro, parts: ['../other/a.margo'] }), {
    name: 'RangeError',
    message: /inside/,
  });
  assert.throws(() => parseAssetManifest({ ...hydro, data: '/abs.json' }), RangeError);
});

test('fetchAssetManifest reads <folder>/asset.json, and a folder without one fails naming the URL', async () => {
  const seen = [];
  const fetch = async (url) => {
    seen.push(url);
    return url.includes('c14') ? { ok: true, json: async () => hydro } : { ok: false, status: 404 };
  };
  const m = await fetchAssetManifest('/lib/machines/c14-hydro-chain', { fetch });
  assert.equal(seen[0], '/lib/machines/c14-hydro-chain/asset.json');
  assert.equal(m.parts[1], '/lib/machines/c14-hydro-chain/c14-powerhouse.margo');
  await assert.rejects(fetchAssetManifest('/lib/stone/margo/', { fetch }), {
    name: 'RangeError',
    message: /\/lib\/stone\/margo\/asset\.json \(status 404\)/,
  });
});

test('the index tool lists a manifest folder at any depth as one model of its parts, which the index check accepts', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-manifest-'));
  try {
    const folder = join(root, 'rail', 'explainers', 'machines', 'c14-hydro-chain');
    mkdirSync(folder, { recursive: true });
    for (const p of hydro.parts) writeFileSync(join(folder, p), 'x'.repeat(4));
    writeFileSync(join(folder, 'c14.json'), '{}');
    writeFileSync(join(folder, 'asset.json'), JSON.stringify(hydro));
    const { index } = indexLibrary(root);
    const [asset] = index.assets;
    assert.equal(index.assets.length, 1);
    assert.equal(asset.id, 'c14-hydro-chain');
    assert.equal(asset.file, 'rail/explainers/machines/c14-hydro-chain/c14-dam-penstock.margo');
    assert.equal(asset.parts.length, 3);
    assert.equal(asset.data, 'rail/explainers/machines/c14-hydro-chain/c14.json');
    assert.equal(asset.bytes, 12);
    const library = parseLibrary(index, 'https://x.test/lib');
    assert.deepEqual(library.byId.get('c14-hydro-chain').parts, asset.parts);
    assert.throws(() => parseLibrary({ version: 1, assets: [{ ...asset, parts: ['other.margo'] }] }), /parts/);
    assert.throws(() => parseLibrary({ version: 1, assets: [{ ...asset, data: '../x.json' }] }), /data/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
