// An Imposter bakes parts given with a base colour map as glTF alphaMode MASK (octahedral far ring, gap A of handoff 87).
// A biome's broadleaf canopy is leaf cards cut out of an atlas by its alpha (scatter `textures`); the bake's core parts
// carried only colour factors, with no uvs and no map, so every card baked as a whole quad. Parts now take `uvs`,
// `baseColor` and `alphaCutoff`: the bake's glTF document samples the map on TEXCOORD_0 and cuts at the alpha.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry, PbrMaterial } from '../../core/dist/index.js';

const { imposterParts, coreDoc, setUvs } = await import('../src/parts.ts');

const quad = () =>
  new Geometry([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2, 0, 2, 3]);
// A 2 x 1 map: left texel cut (alpha 0), right texel kept.
const half = { width: 2, height: 1, data: new Uint8Array([60, 140, 50, 0, 60, 140, 50, 255]) };

test('a textured part bakes through a MASK material sampling its map on uv 0', () => {
  const parts = imposterParts([
      { geometry: quad(), material: new PbrMaterial({ color: [0.5, 1, 1] }) },
      { geometry: quad(), uvs: [0, 1, 1, 1, 1, 0, 0, 0], baseColor: half, alphaCutoff: 0.4 },
    ]),
    { doc, images } = coreDoc(parts);
  assert.equal(doc.materials.length, 2);
  assert.equal(doc.materials[0].alphaMode, undefined, 'an untextured part stays opaque');
  assert.equal(doc.materials[0].pbrMetallicRoughness.baseColorTexture, undefined);
  assert.equal(doc.materials[1].alphaMode, 'MASK');
  assert.equal(doc.materials[1].alphaCutoff, 0.4);
  assert.deepEqual(doc.materials[1].pbrMetallicRoughness.baseColorTexture, { index: 0 });
  assert.deepEqual(doc.textures, [{ source: 0, sampler: 0 }]);
  assert.equal(doc.samplers[0].minFilter, 9987, 'trilinear, so the MASK chain keeps its coverage');
  assert.equal(images.length, 1);
  assert.deepEqual([...images[0].data], [...half.data]);
  assert.equal(images[0].data.constructor, Uint8Array);
  // The map's uvs land in gltf/pbr's uv 0 slot (floats 12 and 13 of each vertex's 20), the rest untouched.
  const out = new Float32Array(4 * 20).fill(7);
  setUvs(out, parts[1].uvs);
  assert.deepEqual(
    [0, 1, 2, 3].map((v) => [out[v * 20 + 12], out[v * 20 + 13]]),
    [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
  );
  assert.equal(out.filter((x) => x === 7).length, 4 * 18);
});

test('a part with no map keeps the old document: no textures, samplers or images', () => {
  const { doc, images } = coreDoc(imposterParts([{ geometry: quad() }]));
  assert.equal(doc.textures, undefined);
  assert.equal(doc.samplers, undefined);
  assert.equal(doc.images, undefined);
  assert.equal(images.length, 0);
});

test('a part keeps its transform and takes the default cut', () => {
  const [p] = imposterParts([
    {
      geometry: quad(),
      matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 0, 0, 1],
      uvs: [0, 1, 1, 1, 1, 0, 0, 0],
      baseColor: half,
    },
  ]);
  assert.equal(p.matrix.constructor, Float32Array);
  assert.equal(p.matrix[12], 5);
  assert.equal(p.alphaCutoff, 0.5);
  assert.ok(p.material instanceof PbrMaterial);
});

test('imposter parts are checked', () => {
  const g = quad(),
    uvs = [0, 1, 1, 1, 1, 0, 0, 0];
  assert.throws(() => imposterParts([]), TypeError);
  assert.throws(() => imposterParts([{ geometry: {} }]), TypeError);
  assert.throws(() => imposterParts([{ geometry: g, material: {} }]), TypeError);
  assert.throws(() => imposterParts([{ geometry: g, matrix: [1, 0, 0] }]), RangeError);
  assert.throws(() => imposterParts([{ geometry: g, uvs: [0, 1] }]), RangeError);
  assert.throws(() => imposterParts([{ geometry: g, baseColor: half }]), /needs uvs/);
  assert.throws(
    () => imposterParts([{ geometry: g, uvs, baseColor: { width: 2, height: 2, data: half.data } }]),
    RangeError,
  );
  assert.throws(() => imposterParts([{ geometry: g, uvs, baseColor: half, alphaCutoff: 2 }]), RangeError);
});
