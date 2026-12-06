// The vehicle kit (`@margoengine/vehicles/kit`): spec provenance fails closed, parts land on their sockets with their
// footprints checked, the output is deterministic, passes the library asset rule and the asset manifest reader, carries
// LODs named for intent inheritance, instances fine parts, and wears each numbered instance differently.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildVehicle, parseVehicleSpec, placeParts } from '../dist/kit.js';
import { assetRuleFindings } from '@margoengine/gltf/asset';
import { parseAssetManifest } from '@margoengine/scenes/library';
import { testBody, testParts, testSpec } from './fixtures/test-caboose.js';

const font = readFileSync(new URL('../../text/tests/fixtures/fonts/SourceSans3-Regular.ttf', import.meta.url));
const parts = testParts();
const build = (spec = testSpec()) => buildVehicle(spec, { body: testBody(), parts, font });
const glbJson = (glb) => JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true))));
const first = build();

test('parseVehicleSpec fails closed on a value without provenance, by name', () => {
  const spec = testSpec();
  assert.equal(parseVehicleSpec(spec).id, 'test-caboose-17');
  const cases = [
    [{ ...spec, dims: { gauge: { value: 1.435, unit: 'm', kind: 'measured' } } }, /dims.gauge.source/],
    [{ ...spec, dims: { gauge: { value: 1.435, unit: 'm', kind: 'measured', source: 'nowhere' } } }, /dims.gauge.source/],
    [{ ...spec, dims: { len: { value: 9, unit: 'm', kind: 'assumed' } } }, /dims.len.assumed/],
    [{ ...spec, dims: { len: { value: 9, unit: 'm', kind: 'geometry' } } }, /dims.len.from/],
    [{ ...spec, dims: { len: { value: 'long', unit: 'm', kind: 'typical', source: 'cbd' } } }, /dims.len.value/],
    [{ ...spec, livery: { ...spec.livery, colors: { base: 'red' } } }, /livery.colors.base/],
    [{ ...spec, wear: { class: 'rail-steam', maintenance: 'spotless' } }, /wear.maintenance/],
    [{ ...spec, parts: [{ part: 'step', at: 'a', along: [[0, 0, 0], [1, 0, 0]], spacing: 1 }] }, /exactly one/],
    [{ ...spec, sources: {} }, /sources/],
  ];
  for (const [bad, why] of cases)
    assert.throws(() => parseVehicleSpec(bad), (e) => e.name === 'MargoError' && why.test(e.message) && /margoengine.com\/errors/.test(e.message));
});

test('placeParts mounts parts on sockets, mirrors them, and refuses spacing closer than a footprint', () => {
  const placed = placeParts(testSpec(), testBody(), parts, { seed: 1, misalign: 0 });
  const truck = placed.find((p) => p.name === 'truck-front');
  assert.deepEqual(truck.t.map((v) => +v.toFixed(6)), [3, 0, 0], 'the truck mount (0.9 up) sits on the body socket (0.9 up)');
  const grab = placed.filter((p) => p.name.startsWith('grab-front'));
  assert.equal(grab.length, 2);
  assert.ok(Math.abs(grab[0].t[2] + grab[1].t[2]) < 1e-9, 'the mirror is across the centreline');
  assert.equal(placed.filter((p) => p.part.id === 'rivet').length, 2 * 32, '9.3 m at 0.3 m, both ends');
  assert.throws(
    () => placeParts({ parts: [{ part: 'step', along: [[0, 0, 0], [2, 0, 0]], spacing: 0.2 }] }, testBody(), parts, { seed: 1, misalign: 0 }),
    /closer than its 0.45 m footprint/,
  );
  assert.throws(() => placeParts({ parts: [{ part: 'nope', at: 'smokejack' }] }, testBody(), parts, { seed: 1, misalign: 0 }), /not in the part library/);
  assert.throws(() => placeParts({ parts: [{ part: 'step', at: 'nowhere' }] }, testBody(), parts, { seed: 1, misalign: 0 }), /socket 'nowhere'/);
});

test('buildVehicle is deterministic and writes a library asset the rule and the manifest reader accept', () => {
  const again = build();
  assert.deepEqual(again.glb, first.glb, 'same spec, same bytes');
  const manifest = parseAssetManifest(JSON.parse(first.files['asset.json']), 'lib/test');
  assert.deepEqual(manifest.parts, ['lib/test/test-caboose-17.glb']);
  assert.equal(manifest.data, 'lib/test/test-caboose-17.vehicle.json');
  assert.ok(first.files['test-caboose-17.spec.json'], 'the class spec hook is written');
  const doc = glbJson(first.glb);
  assert.deepEqual(assetRuleFindings(doc), []);
  const names = doc.nodes.map((n) => n.name);
  for (const level of [0, 1, 2]) assert.ok(names.includes(`carbody_lod${level}`));
  assert.ok(names.includes('proxy_lod3'));
  assert.ok(!names.some((n) => /^rivets.*_lod1$/.test(n)), 'fine parts leave LOD1');
  assert.ok(!names.includes('grab-front_lod2'), 'detail parts leave LOD2');
  const truck0 = doc.nodes.find((n) => n.name === 'truck-front_lod0'),
    truck1 = doc.nodes.find((n) => n.name === 'truck-front_lod1');
  assert.equal(truck0.extras['margo:mass'], 1800, 'intent on LOD0');
  assert.equal(truck1.extras, undefined, 'LOD members inherit intent from LOD0');
  const rivets = doc.nodes.filter((n) => n.name.startsWith('rivets'));
  assert.equal(new Set(rivets.map((n) => n.mesh)).size, 1, 'every rivet instances one mesh');
  for (const n of doc.nodes.filter((x) => x.mesh !== undefined))
    for (const p of doc.meshes[n.mesh].primitives) {
      assert.ok(p.attributes.COLOR_0 !== undefined, `${n.name} carries wear masks`);
      assert.ok(p.attributes.TEXCOORD_0 !== undefined, `${n.name} carries metre UVs`);
    }
  const [t0, t1, t2, t3] = first.report.triangles;
  assert.ok(t0 > t1 && t1 > t2 && t2 > t3, `LOD triangles fall: ${first.report.triangles}`);
  assert.ok(first.report.patches >= 1, 'average upkeep has patched panels');
  const asset = JSON.parse(first.files['asset.json']);
  assert.equal(asset.imperfections.format, 'margo-wear');
  assert.equal(asset.imperfections.stats.fingerprint, first.wear.stats.fingerprint);
});

test('each numbered instance wears differently, and well-kept is cleaner than worn', () => {
  const other = build(testSpec('18'));
  assert.notEqual(other.wear.stats.fingerprint, first.wear.stats.fingerprint);
  assert.notEqual(other.wear.seed, first.wear.seed);
  const kept = build(testSpec('17', 'well-kept')).wear.stats.mean,
    worn = build(testSpec('17', 'worn')).wear.stats.mean;
  for (const c of [0, 1, 2, 3]) assert.ok(worn[c] > kept[c], `channel ${c}: worn ${worn[c]} > kept ${kept[c]}`);
});

test('buildVehicle stops on an aborted signal and names a missing lettering panel or font', () => {
  const controller = new AbortController();
  controller.abort();
  assert.throws(() => buildVehicle(testSpec(), { body: testBody(), parts, font, signal: controller.signal }), { name: 'AbortError' });
  assert.throws(() => buildVehicle(testSpec(), { body: testBody(), parts }), /pass the font/);
  const spec = testSpec();
  spec.livery.lettering = [{ text: 'X', panel: 'tender_side' }];
  assert.throws(() => buildVehicle(spec, { body: testBody(), parts, font }), /Lettering panel 'tender_side'/);
});
