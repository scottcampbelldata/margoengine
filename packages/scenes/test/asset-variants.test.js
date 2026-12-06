// Named variants in an asset manifest: a historical vehicle is a selection of the base asset's declared options and
// parameters (`@margoengine/gltf/scene` AssetVariants applies it), not a new build. The manifest checks their shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { assetVariant, parseAssetManifest } from '@margoengine/scenes/library';

const manifest = (variants) => ({ format: 'margo-asset', version: 1, id: 'made-up-coach', parts: ['coach.gltf'], variants });

test('a manifest lists named variants; assetVariant gives the selection to apply', () => {
  const m = parseAssetManifest(
    manifest({ 'No. 12 (1931)': { preset: 'Series B (1931)', lamps: 'off' }, 'Short brake coach': { length: -1.2 } }),
    'coaches/made-up-coach',
  );
  assert.deepEqual(Object.keys(m.variants), ['No. 12 (1931)', 'Short brake coach']);
  assert.deepEqual(assetVariant(m, 'No. 12 (1931)'), { preset: 'Series B (1931)', lamps: 'off' });
  assert.deepEqual(assetVariant(m, 'Short brake coach'), { length: -1.2 });
  assert.throws(() => assetVariant(m, 'No. 13'), /no variant "No. 13"; its manifest lists No. 12 \(1931\), Short brake coach/);
  assert.equal(parseAssetManifest(manifest(undefined)).variants, undefined);
  assert.throws(() => assetVariant(parseAssetManifest(manifest(undefined)), 'x'), /lists none/);
});

test('variants of the wrong shape are refused, naming the asset and the field', () => {
  assert.throws(() => parseAssetManifest(manifest([])), /made-up-coach: variants must be an object/);
  assert.throws(() => parseAssetManifest(manifest({})), /variants must be an object/);
  assert.throws(() => parseAssetManifest(manifest({ ' padded': { length: 1 } })), /must be trimmed text/);
  assert.throws(() => parseAssetManifest(manifest({ a: {} })), /variants.a must be an object/);
  assert.throws(() => parseAssetManifest(manifest({ a: { length: Infinity } })), /variants.a.length/);
  assert.throws(() => parseAssetManifest(manifest({ a: { roof: '' } })), /variants.a.roof/);
  assert.throws(() => parseAssetManifest(manifest({ a: { preset: 3 } })), /a preset name/);
});
