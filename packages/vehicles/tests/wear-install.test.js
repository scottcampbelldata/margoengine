// KB-WEAR-LOAD1: nothing installed the scan layers when a kit .glb loaded, so its COLOR_0 wear masks showed as a colour
// tint. installWear gives every material the layered() stack of its own substrate.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Texture } from '@margoengine/materials/texture';
import { installWear, polyHavenScans, wearScanIds } from '../dist/wear-install.js';
import { WEAR_SCANS } from '../dist/wear.js';

const texture = () =>
  new Texture({ data: new Uint8Array(4), width: 1, height: 1 }, { wrapS: 'repeat', wrapT: 'repeat', mipmaps: false });
function scans() {
  const asked = [],
    made = new Map();
  const source = async (id) => {
    asked.push(id);
    const maps = { map: texture(), normalMap: texture(), heightMap: texture() };
    made.set(id, maps);
    return maps;
  };
  return { source, asked, made };
}
// A loaded kit model as gltf/pbr gives it: each primitive's material record keeps its glTF extras.
const record = (name, substrate) => ({
  name,
  extras: substrate ? { substrate } : undefined,
  base: [1, 1, 1, 1],
  factors: [1, 0, 1, 1],
  emission: [0, 0, 0],
  settings: [0, 0.5, 0, 0],
  maps: [],
});
const model = (...records) => ({
  primitives: records.map((material) => ({ material })),
  root: { engine: {} },
  disposed: false,
});

test('installWear gives each material the scan layers of its own substrate, loading each scan once', async () => {
  const wood = record('painted-wood-0', 'painted-wood'),
    iron = record('bare-iron-1', 'bare-iron'),
    glass = record('glass-2', 'glass'),
    m = model(wood, iron, wood, glass),
    s = scans();
  const installed = await installWear(m, { scans: s.source });
  assert.deepEqual(installed.materials, { 'painted-wood': 1, 'bare-iron': 1, glass: 1 });
  assert.equal(new Set(s.asked).size, s.asked.length, 'each scan is asked for once');
  assert.deepEqual(
    new Set(s.asked),
    new Set([WEAR_SCANS.grime, WEAR_SCANS.fade, WEAR_SCANS['wear:wood'], WEAR_SCANS['wear:metal']]),
  );
  const layersOf = (r) => r.shading.features[0].layers;
  // Wood: fade, grime, wear (peeling paint scan), soot. Bare iron: no fade, its wear is the rust scan. Glass: grime and soot only.
  assert.deepEqual(
    layersOf(wood).map((l) => l.vertexChannel),
    ['a', 'r', 'g', 'b'],
  );
  assert.deepEqual(
    layersOf(iron).map((l) => l.vertexChannel),
    ['r', 'g', 'b'],
  );
  assert.deepEqual(
    layersOf(glass).map((l) => l.vertexChannel),
    ['r', 'b'],
  );
  assert.equal(layersOf(wood)[2].map, s.made.get(WEAR_SCANS['wear:wood']).map);
  assert.equal(layersOf(iron)[1].map, s.made.get(WEAR_SCANS['wear:metal']).map);
  for (const r of [wood, iron, glass]) {
    const used = new Set(
      layersOf(r).flatMap((l) => [l.map, l.normalMap, l.heightMap, l.metalRoughnessMap].filter(Boolean)),
    );
    assert.ok(used.size <= 9, `${r.name} reads ${used.size} textures, within layered()'s 9`);
    assert.ok(
      layersOf(r).every((l) => l.tiling[0] === 0.5),
      'one repeat every 2 m of metre UVs',
    );
  }
  installed.dispose();
  assert.equal(wood.shading, undefined, 'dispose gives the material back its own shading');
});

test('installWear fails closed, changing nothing, on a material without a substrate or a scan that does not load', async () => {
  const wood = record('painted-wood-0', 'painted-wood'),
    s = scans();
  await assert.rejects(installWear(model(wood, record('proxy')), { scans: s.source }), /"proxy" has no wear substrate/);
  assert.equal(wood.shading, undefined);
  assert.equal(s.asked.length, 0, 'nothing loads before every material is checked');
  await assert.rejects(
    installWear(model(wood), {
      scans: async () => {
        throw new Error('404');
      },
    }),
    /did not load: 404/,
  );
  await assert.rejects(installWear(model(wood), { scans: async () => ({}) }), /has no colour map/);
  assert.equal(wood.shading, undefined);
  const aborted = AbortSignal.abort();
  await assert.rejects(installWear(model(wood), { scans: s.source, signal: aborted }), { name: 'AbortError' });
});

test('wearScanIds and polyHavenScans resolve the library files', async () => {
  assert.equal(wearScanIds('canvas').wear, WEAR_SCANS['wear:canvas']);
  assert.equal(wearScanIds('brass').wear, WEAR_SCANS['wear:metal']);
  const urls = [];
  const source = polyHavenScans((id) => `https://library.test/big-burn-1910/textures/${id}`, {
    fetch: async (url) => {
      urls.push(String(url));
      throw new Error('offline');
    },
  });
  await assert.rejects(source('polyhaven:dirt'), /offline/);
  assert.deepEqual(
    urls.sort(),
    ['diff', 'disp', 'nor_gl'].map((k) => `https://library.test/big-burn-1910/textures/dirt/dirt_${k}_2k.jpg`),
  );
  await assert.rejects(source('dirt'), /not a Poly Haven id/);
});

// KB-TRACK-SCANBASE1: the track generator's materials name a scanned base (`extras.scan`) and no substrate, so
// installWear refused them and their COLOR_0 masks stayed a tint. A scanned material shows its scan under the masks.
test('installWear shows a scanned-base material (the track) as its scan, with the masks over it', async () => {
  const gravel = { ...record('gravel'), extras: { scan: 'polyhaven:gravel_floor_02', uvMetres: 1 } },
    wood = record('painted-wood-0', 'painted-wood'),
    s = scans();
  const installed = await installWear(model(gravel, wood), { scans: s.source });
  assert.deepEqual(installed.materials, { scanned: 1, 'painted-wood': 1 });
  const layers = gravel.shading.features[0].layers;
  assert.equal(layers[0].map, s.made.get('polyhaven:gravel_floor_02').map, 'the scan is the base');
  assert.equal(layers[0].vertexChannel, undefined, 'the base covers everything');
  assert.deepEqual(
    layers.slice(1).map((l) => l.vertexChannel),
    ['a', 'r', 'g', 'b'],
  );
  const used = new Set(layers.flatMap((l) => [l.map, l.normalMap, l.heightMap].filter(Boolean)));
  assert.equal(used.size, 2);
  // A substrate still wins over a scan; neither still fails closed.
  await assert.rejects(installWear(model(record('bare')), { scans: s.source }), /no wear substrate or base scan/);
});
