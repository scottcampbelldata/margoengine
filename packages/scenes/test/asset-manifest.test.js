// The one asset layout: an asset's own folder with an asset.json manifest of its parts and data. Before it, Last Train's
// explainers guessed each lane's layout and the machines lane's assets (one folder each, several parts) answered 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ASSET_MANIFEST,
  fetchAssetManifest,
  loadLibraryAsset,
  parseAssetManifest,
  parseLibrary,
} from '@margoengine/scenes/library';
import { indexLibrary, unresolvedAssetFolders } from '../../../tools/library-index.mjs';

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

    assert.deepEqual(unresolvedAssetFolders(root, [hydro, gallery]), []);
    const bad = unresolvedAssetFolders(root, ['lane/old/c4a-centring/', broken, 'lane/machines/c12-rotary-plough/']);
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

test('loadLibraryAsset loads every part through the given loader, together, and the data JSON', async () => {
  const fetch = async (url) =>
    url === '/lib/c14-hydro-chain/asset.json'
      ? { ok: true, json: async () => hydro }
      : url.endsWith('c14.json')
        ? { ok: true, json: async () => ({ root_gltf: [1, 2, 3] }) }
        : { ok: false, status: 404 };
  const loaded = [];
  const asset = await loadLibraryAsset(
    '/lib/c14-hydro-chain/',
    async (url) => (loaded.push(url), { url, asset: { doc: {} } }),
    {
      fetch,
    },
  );
  assert.equal(asset.id, 'c14-hydro-chain');
  assert.deepEqual(
    asset.models.map((m) => m.url),
    hydro.parts.map((p) => `/lib/c14-hydro-chain/${p}`),
  );
  assert.deepEqual(asset.data, { root_gltf: [1, 2, 3] });
  await assert.rejects(
    loadLibraryAsset('/lib/other/', async () => 1, { fetch }),
    /\/lib\/other\/asset\.json/,
  );
  const noData = async (url) =>
    url.endsWith('asset.json') ? { ok: true, json: async () => hydro } : { ok: false, status: 404 };
  await assert.rejects(
    loadLibraryAsset('/lib/c14-hydro-chain/', async () => 1, { fetch: noData }),
    /c14\.json answered 404/,
  );
  await assert.rejects(loadLibraryAsset('/lib/c14-hydro-chain/', null, { fetch }), TypeError);
});

test('loadLibraryAsset holds every part to the library asset rule, excusing only declared exceptions', async () => {
  const manifest = (extra = {}) => ({ format: 'margo-asset', version: 1, id: 'coach', parts: ['coach.glb'], ...extra });
  const serve = (m) => async (url) =>
    url.endsWith('asset.json') ? { ok: true, json: async () => m } : { ok: false, status: 404 };
  const baked = async () => ({
    asset: { doc: { nodes: [{ name: 'door', extras: { 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } }] } },
  });
  // A finding fails the load with its code, the part and the node.
  await assert.rejects(
    loadLibraryAsset('/lib/coach/', baked, { fetch: serve(manifest()) }),
    (error) =>
      error.code === 'asset-rule' && /coach\.glb: door: 'margo:contactPoints' bakes contact points/.test(error.message),
  );
  // A part with no document to read fails closed rather than passing unchecked.
  await assert.rejects(
    loadLibraryAsset('/lib/coach/', async () => 'opaque', { fetch: serve(manifest()) }),
    { code: 'asset-rule-unchecked' },
  );
  // A declared exception names its gap row and is reported back.
  const excused = { code: 'asset-contact-points', node: 'door', gap: 'KB-CONTACT-INTENT-REST1' };
  const asset = await loadLibraryAsset('/lib/coach/', baked, { fetch: serve(manifest({ exceptions: [excused] })) });
  assert.deepEqual(asset.exceptions, [excused]);
  // An exception by tag covers that tag on every node.
  const byTag = { code: 'asset-contact-points', what: 'margo:contactPoints', gap: 'KB-CONTACT-INTENT-REST1' };
  assert.equal(
    (await loadLibraryAsset('/lib/coach/', baked, { fetch: serve(manifest({ exceptions: [byTag] })) })).models.length,
    1,
  );
  // A stale exception fails, and one without a gap row is refused.
  await assert.rejects(
    loadLibraryAsset('/lib/coach/', async () => ({ asset: { doc: {} } }), {
      fetch: serve(manifest({ exceptions: [excused] })),
    }),
    /matches nothing; remove it/,
  );
  assert.throws(
    () => parseAssetManifest(manifest({ exceptions: [{ code: 'asset-contact-points', node: 'door' }] })),
    /gap row/,
  );
  assert.throws(
    () => parseAssetManifest(manifest({ exceptions: [{ code: 'asset-contact-points', gap: 'KB-X' }] })),
    /a node or a what/,
  );
});

test('a manifest carries checked library metadata: kind, rail fields, licence, imperfection seed and certification', async () => {
  const { RAIL_KINDS, MAINTENANCE_PRESETS, ASSET_LICENCES } = await import('@margoengine/scenes/library');
  const coach = {
    format: 'margo-asset',
    version: 1,
    id: 'rhb-coach',
    parts: ['coach.glb'],
    meta: {
      kind: 'coach',
      class: 'B 2251',
      power: 'none',
      era: [1929, 1960],
      region: 'CH',
      owner: 'RhB',
      gauge: 'metre',
      coupler: 'buffers-chain',
      skins: ['green', 'red'],
      tags: ['alpine', 'wooden-seats'],
      spec: 'rail-spec.json',
      source: { title: 'Coach', author: 'A. Maker', url: 'https://x.test/coach', licence: 'CC-BY-4.0' },
      imperfection: { seed: 4026531840, maintenance: 'fair', serviceYears: 12 },
      certification: { result: 'pass', engine: 'abcdef1', date: '2026-12-06T00:00:00Z' },
    },
  };
  const m = parseAssetManifest(coach, 'lib/rhb-coach');
  assert.equal(m.meta.kind, 'coach');
  assert.equal(m.meta.spec, 'lib/rhb-coach/rail-spec.json');
  assert.deepEqual(m.meta.era, [1929, 1960]);
  assert.ok(Object.isFrozen(m.meta) && Object.isFrozen(m.meta.tags));
  assert.ok(
    RAIL_KINDS.includes('caboose') && MAINTENANCE_PRESETS.includes('museum') && ASSET_LICENCES.includes('CC0-1.0'),
  );
  assert.equal(parseAssetManifest({ ...hydro, meta: { kind: 'prop' } }, 'f').meta.kind, 'prop');
  const refused = (meta, field) =>
    assert.throws(
      () => parseAssetManifest({ ...coach, meta: { ...coach.meta, ...meta } }),
      new RegExp(`meta\.${field}`),
    );
  refused({ kind: 'Coach' }, 'kind');
  refused({ era: [1960, 1929] }, 'era');
  refused({ gauge: -1 }, 'gauge');
  refused({ spec: undefined }, 'spec');
  refused({ tags: ['Alpine'] }, 'tags');
  refused({ skins: ['a', 'a'] }, 'skins');
  refused({ source: { ...coach.meta.source, licence: 'CC-BY-NC-4.0' } }, 'source');
  refused({ imperfection: { seed: -1, maintenance: 'fair' } }, 'imperfection');
  refused({ imperfection: { seed: 1, maintenance: 'shiny' } }, 'imperfection');
  refused({ certification: { result: 'pass', engine: 'main', date: 'today' } }, 'certification');
  refused({ colour: 'red' }, 'colour');
  assert.throws(() => parseAssetManifest({ ...coach, meta: { ...coach.meta, spec: '../x.json' } }), /spec/);
});
