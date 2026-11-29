// BiomeObjects draws a grown broadleaf's far ring as one imposter of the whole tree (handoff 87 gap C): the octahedral
// foliage bake of lod and scatter's ImposterTiles existed, and biomes drew every tree's far ring as crossed boards. The
// engine below only collects what is attached and the bake is stood in for, so the wiring is read without a GPU; the
// pixels are proved by imposter.browser.mjs of scatter, on WebGPU and the WebGL2 layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Imposter } from '@margoengine/lod';
import { ImposterTiles } from '@margoengine/scatter/imposter';
import { BiomeObjects } from '../dist/objects.js';

const bakes = [];
let disposed = 0;
Imposter.bake = (_engine, parts, options) => {
  const imposter = Object.create(Imposter.prototype);
  imposter.dispose = () => disposed++;
  bakes.push({ parts, options, imposter });
  return imposter;
};

const species = (key, mesh) => ({ key, mesh, layer: 1 });
const attach = async (list, options = {}, gpu = true) => {
  const attached = [],
    engine = {
      camera: { position: [0, 0, 0] },
      use: (effect) => attached.push(effect),
      ...(gpu ? { gpu: { limits: { maxTextureDimension2D: 8192 } } } : {}),
    },
    placement = { tile() {}, species: list, details: [], tileSize: 256 },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [-2048, -2048, 2048, 2048],
      ...options,
    });
  return { objects, imposters: attached.filter((effect) => effect instanceof ImposterTiles), attached };
};

test('a broadleaf bakes one imposter of its whole tree per mesh, drawn by its first part and freed with the view', async () => {
  bakes.length = disposed = 0;
  const { objects, imposters, attached } = await attach(
    [
      species('a/oak', 'procedural:broadleaf'),
      species('b/oak', 'procedural:broadleaf'),
      species('c/rock', 'procedural:rock'),
    ],
    { farRing: 'imposter' },
  );
  assert.equal(bakes.length, 1, 'two species of one mesh share a bake');
  const [{ parts, options, imposter }] = bakes;
  assert.deepEqual(options, { foliage: true });
  assert.equal(parts.length, 2, 'trunk and canopy together');
  assert.equal(parts[0].baseColor, undefined, 'the trunk is its bark colour');
  assert.ok(parts[1].baseColor.data.length > 0, 'the canopy bakes its leaf atlas');
  assert.equal(parts[1].uvs.length, (parts[1].geometry.vertices.length / 6) * 2, "the near mesh's own uvs");
  assert.ok(parts[1].alphaCutoff > 0);
  // The near mesh, the finest of the three the scatter draws.
  const canopy = attached.find((effect) => effect.options.textures);
  assert.equal(parts[1].geometry, canopy.geometries[0]);
  assert.equal(imposters.length, 2, 'one drawing part a species');
  for (const drawn of imposters) {
    assert.equal(drawn.imposter, imposter);
    assert.equal(drawn.options.textures, undefined, 'the first part, the trunk');
  }
  objects.dispose();
  assert.equal(disposed, 1);
});

test('trees keep their boards by default, without a device, with states, or when the key is not a grown broadleaf', async () => {
  const oak = [species('a/oak', 'procedural:broadleaf')];
  const asked = { farRing: 'imposter' };
  const cases = [
    ['the default', oak, {}, true],
    ['farRing boards', oak, { farRing: 'boards' }, true],
    ['no device', oak, asked, false],
    [
      'a states response',
      oak,
      { ...asked, states: () => ({ poseCode: () => '', entries: () => [], update() {} }) },
      true,
    ],
    ['not a broadleaf', [species('a/palm', 'procedural:palm')], asked, true],
  ];
  for (const [name, list, options, gpu] of cases) {
    bakes.length = 0;
    const { objects, imposters } = await attach(list, options, gpu);
    assert.equal(bakes.length, 0, name);
    assert.equal(imposters.length, 0, name);
    objects.dispose();
  }
  await assert.rejects(attach(oak, { farRing: 'cards' }), RangeError);
});
