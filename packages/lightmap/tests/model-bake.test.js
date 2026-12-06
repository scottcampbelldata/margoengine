// A loaded glTF model's meshes bake at their own UV1 in the model's space (modelLightmapMeshes, ./mesh), and a bake
// keeps in a file a player draws without baking (encodeLightmap and decodeLightmap, ./apply). Before these a film
// could neither hand a glTF model to the baker nor keep its bake, so every load baked for minutes (Last Train, gap 4).
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeLightmap, encodeLightmap, lightmapFingerprint, lightmapTexture } from '../dist/apply.js';
import { bakeDirectionalLightmap } from '../dist/directional.js';
import { bakeMeshLightmap, instanceAtlas, modelLightmapMeshes } from '../dist/mesh.js';

/** 80-byte vertices as gltf/pbr lays them out: position, normal, tangent, uv0 and uv1, colour. */
function vertices(points, uv1s) {
  const out = new Float32Array(points.length * 20);
  points.forEach((p, i) => {
    out.set([...p, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, ...uv1s[i], 1, 1, 1, 1], i * 20);
  });
  return out;
}
const floorPoints = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 0, -4],
  [0, 0, -4],
];
const quadUV = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];
// A parent moved 10 m along x holding the floor node (two primitives: two halves of the quad, as two materials) turned
// a quarter round y; an instanced post with two instances; a primitive without TEXCOORD_1.
const s = Math.SQRT1_2;
const model = {
  asset: {
    doc: {
      scene: 0,
      scenes: [{ nodes: [0, 3] }],
      nodes: [
        { name: 'Yard', translation: [10, 0, 0], children: [1, 2] },
        { name: 'Floor', rotation: [0, s, 0, s] },
        { name: 'Post', translation: [0, 0, 5] },
        { name: 'Sign' },
      ],
      materials: [{}, { alphaMode: 'BLEND' }, { extensions: { KHR_materials_transmission: {} } }],
    },
  },
  primitives: [
    {
      nodeIndex: 1,
      vertices: vertices(floorPoints, quadUV),
      indices: new Uint32Array([0, 1, 2]),
      definition: { attributes: { POSITION: 0, TEXCOORD_1: 1 } },
    },
    {
      nodeIndex: 1,
      vertices: vertices(floorPoints, quadUV),
      indices: new Uint32Array([0, 2, 3]),
      definition: { attributes: { POSITION: 0, TEXCOORD_1: 1 } },
    },
    {
      nodeIndex: 2,
      vertices: vertices(floorPoints, quadUV),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      definition: { attributes: { POSITION: 0, TEXCOORD_1: 1 } },
      instances: {
        count: 2,
        data: Float32Array.from({ length: 48 }, (_, i) =>
          i % 24 < 16 ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][i % 24] : 0,
        ).map((v, i) => (i === 24 + 12 ? 3 : v)),
      },
    },
    {
      nodeIndex: 3,
      vertices: vertices(floorPoints, quadUV),
      indices: new Uint32Array([0, 1, 2]),
      definition: { attributes: { POSITION: 0 } },
    },
    // Window glass on the floor node, blended and transmissive: light passes it, so neither bakes nor blocks.
    {
      nodeIndex: 1,
      vertices: vertices(floorPoints, quadUV),
      indices: new Uint32Array([0, 1, 2]),
      definition: { attributes: { POSITION: 0, TEXCOORD_1: 1 }, material: 1 },
    },
    {
      nodeIndex: 1,
      vertices: vertices(floorPoints, quadUV),
      indices: new Uint32Array([0, 1, 2]),
      definition: { attributes: { POSITION: 0, TEXCOORD_1: 1 }, material: 2 },
    },
  ],
};

test('a node’s opaque primitives bake together at their UV1, placed by the file’s node transforms', async () => {
  const meshes = modelLightmapMeshes(model);
  assert.deepEqual(
    meshes.map((m) => [m.name, m.primitives]),
    [
      ['Floor', [0, 1]],
      ['Post', [2]],
    ],
  );
  const floor = meshes[0];
  // Turned a quarter round y (x to -z) and moved 10 m along x: (4, 0, 0) lands at (10, 0, -4).
  assert.deepEqual(
    Array.from(floor.mesh.positions.subarray(3, 6), (v) => Math.round(v * 1e5) / 1e5),
    [10, 0, -4],
  );
  assert.deepEqual(Array.from(floor.mesh.indices), [0, 1, 2, 4, 6, 7]);
  assert.deepEqual(Array.from(floor.mesh.uv1.subarray(0, 4)), [0, 0, 1, 0]);
  assert.deepEqual(Array.from(floor.mesh.normals.subarray(0, 3), Math.round), [0, 1, 0]);
  // The same light on the extracted floor as on the floor built by hand in the model's space.
  const lights = [{ type: 'directional', direction: [0.3, 1, 0.2], intensity: 2 }];
  const byHand = {
    positions: new Float32Array([10, 0, 0, 10, 0, -4, 6, 0, -4, 6, 0, 0]),
    uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
  const [a, b] = await Promise.all(
    [floor.mesh, byHand].map((mesh) => bakeMeshLightmap(mesh, { width: 8, lights, radiometry: 'physical', aoRays: 4 })),
  );
  assert.deepEqual(a.lightmap, b.lightmap);
});

test('an instanced node keeps its triangles in node space and gives each instance’s matrix in model space', () => {
  const post = modelLightmapMeshes(model, (name) => name === 'Post')[0];
  assert.deepEqual(Array.from(post.mesh.positions.subarray(3, 6)), [4, 0, 0]);
  // Instance 1 sits 3 m along x in the node, the node 5 m along z under a parent 10 m along x.
  assert.deepEqual(Array.from(post.instances.subarray(12, 15)), [10, 0, 5]);
  assert.deepEqual(Array.from(post.instances.subarray(28, 31)), [13, 0, 5]);
  assert.equal(instanceAtlas(post.mesh, post.instances, { tileWidth: 8 }).count, 2);
});

test('a bake keeps in a file and comes back drawing the same texture, directional maps included', async () => {
  const floor = modelLightmapMeshes(model, (name) => name === 'Floor')[0].mesh;
  const lights = [{ type: 'directional', direction: [0.3, 1, 0.2], intensity: 2 }];
  for (const bake of [
    await bakeMeshLightmap(floor, { width: 8, height: 4, lights, radiometry: 'physical', aoRays: 4 }),
    await bakeDirectionalLightmap(floor, { width: 8, lights, radiometry: 'physical', aoRays: 4 }),
  ]) {
    const back = decodeLightmap(encodeLightmap({ ...bake, fingerprint: lightmapFingerprint(floor) }));
    assert.deepEqual(
      [back.width, back.height, back.lightmapScale, back.radiometry],
      [bake.width, bake.height, bake.lightmapScale, 'physical'],
    );
    assert.deepEqual(back.lightmap, bake.lightmap);
    assert.deepEqual(back.directionMap, bake.directionMap);
    assert.deepEqual(back.directionalMap, bake.directionalMap);
    assert.deepEqual(back.ao, bake.ao, 'the sky visibility ambient: occlude reads');
    if (bake.directionalScale !== undefined) assert.equal(back.directionalScale, Math.fround(bake.directionalScale));
    assert.equal(lightmapTexture(back).intensity, bake.lightmapScale);
    assert.equal(back.fingerprint, lightmapFingerprint(floor), 'the geometry it was baked on comes back');
  }
});

test('bytes that are not a whole bake file are refused', async () => {
  const floor = modelLightmapMeshes(model, (name) => name === 'Floor')[0].mesh;
  const bake = await bakeMeshLightmap(floor, { width: 4, aoRays: 1 });
  const file = encodeLightmap({ ...bake, fingerprint: lightmapFingerprint(floor) });
  assert.throws(() => decodeLightmap(file.subarray(0, file.length - 1)), /length/);
  assert.throws(() => decodeLightmap(new Uint8Array(10)), /header/);
  const wrong = file.slice();
  wrong[0] ^= 1;
  assert.throws(() => decodeLightmap(wrong), /not a Margo lightmap/);
  assert.throws(() => modelLightmapMeshes({}), TypeError);
});
