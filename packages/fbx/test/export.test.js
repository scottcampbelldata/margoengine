// exportFBX round trips through the package's own importer: files written here are read back with convertFBX and
// compared on the GLB accessors. `readRecords` reads the binary file from its bytes with nothing from this package, so
// a value both sides get wrong the same way still fails. Fixtures are built in the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { exportFBX } from '../dist/export.js';
import { convertFBX } from '../dist/index.js';

function readGLB(buffer) {
  const view = new DataView(buffer),
    jsonLength = view.getUint32(12, true),
    json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength))),
    binary = 28 + jsonLength;
  const accessor = (index) => {
    const a = json.accessors[index],
      b = json.bufferViews[a.bufferView],
      size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type],
      kinds = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array },
      Kind = kinds[a.componentType],
      out = new Kind(a.count * size),
      data = new DataView(buffer, binary + (b.byteOffset ?? 0) + (a.byteOffset ?? 0));
    const stride = b.byteStride ?? size * Kind.BYTES_PER_ELEMENT;
    for (let i = 0; i < a.count; i++)
      for (let k = 0; k < size; k++) {
        const at = i * stride + k * Kind.BYTES_PER_ELEMENT;
        out[i * size + k] =
          Kind === Float32Array
            ? data.getFloat32(at, true)
            : Kind === Uint32Array
              ? data.getUint32(at, true)
              : Kind === Uint16Array
                ? data.getUint16(at, true)
                : data.getUint8(at);
      }
    return out;
  };
  return { json, accessor };
}
const close = (actual, expected, message, tolerance = 1e-5) => {
  assert.equal(actual.length, expected.length, `${message}: length`);
  for (let i = 0; i < actual.length; i++)
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= tolerance * Math.max(1, Math.abs(expected[i])),
      `${message}[${i}]: ${actual[i]} vs ${expected[i]}`,
    );
};
/** Triangle corners as sorted text, so vertex order and splitting do not matter. */
function cornerSet(positions, normals, uvs, indices, round = 4) {
  const out = [];
  for (const v of indices) {
    const item = [
      ...positions.slice(v * 3, v * 3 + 3),
      ...normals.slice(v * 3, v * 3 + 3),
      ...(uvs ? uvs.slice(v * 2, v * 2 + 2) : []),
    ];
    out.push(item.map((x) => (x + 0).toFixed(round).replace(/^-0\.0+$/, (m) => m.slice(1))).join());
  }
  return out.sort();
}
const quad = () => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
});
const forms = [
  ['binary', false],
  ['ascii', true],
];
const convert = async (scene, ascii, options = {}) => {
  const { fbx } = await exportFBX(scene, { ascii, ...options });
  return readGLB(await convertFBX(fbx));
};

for (const [form, ascii] of forms) {
  test(`${form}: mesh positions, indices, normals and UVs come back within float32`, async () => {
    const geometry = quad(),
      { json, accessor } = await convert(
        { nodes: [{ name: 'Quad', translation: [1, 2, 3], scale: [2, 2, 2], geometry }] },
        ascii,
      ),
      node = json.nodes.find((n) => n.name === 'Quad'),
      attributes = json.meshes[node.mesh].primitives[0];
    close(node.translation, [1, 2, 3], 'translation');
    close(node.scale, [2, 2, 2], 'scale');
    const back = attributes.attributes,
      got = cornerSet(
        accessor(back.POSITION),
        accessor(back.NORMAL),
        accessor(back.TEXCOORD_0),
        accessor(attributes.indices),
      ),
      want = cornerSet(geometry.positions, geometry.normals, geometry.uvs, geometry.indices);
    assert.deepEqual(got, want);
  });

  test(`${form}: node clips come back at their key times, with the slerp between keys kept`, async () => {
    const root = { name: 'Root', children: [] },
      child = { name: 'Child', translation: [0, 1, 0], geometry: quad() },
      s = Math.SQRT1_2;
    root.children = [child];
    const rotation = new Float32Array([0, 0, 0, 1, s, 0, 0, s, s, s * 0, s, 0]),
      { json, accessor } = await convert(
        {
          nodes: [root],
          animations: [
            {
              name: 'Walk',
              channels: [
                {
                  node: child,
                  path: 'translation',
                  times: new Float32Array([0, 1]),
                  values: new Float32Array([0, 1, 0, 2, 3, 4]),
                },
                { node: child, path: 'rotation', times: new Float32Array([0, 1, 2]), values: rotation },
              ],
            },
          ],
        },
        ascii,
      );
    const clip = json.animations[0];
    assert.equal(clip.name, 'Walk');
    const nodeIndex = json.nodes.findIndex((n) => n.name === 'Child');
    const channel = (path) => {
      const found = clip.channels.find((c) => c.target.node === nodeIndex && c.target.path === path);
      assert.ok(found, `${path} channel`);
      const sampler = clip.samplers[found.sampler];
      return { times: accessor(sampler.input), values: accessor(sampler.output) };
    };
    const translation = channel('translation');
    const atKey = (track, time, width) => {
      const i = [...track.times].findIndex((t) => Math.abs(t - time) < 1e-5);
      assert.ok(i >= 0, `key at ${time}`);
      return [...track.values.slice(i * width, i * width + width)];
    };
    close(atKey(translation, 0, 3), [0, 1, 0], 'translation at 0');
    close(atKey(translation, 1, 3), [2, 3, 4], 'translation at 1');
    const turn = channel('rotation'),
      same = (a, b) => assert.ok(Math.abs(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) - 1) < 1e-6);
    same(atKey(turn, 0, 4), [0, 0, 0, 1]);
    same(atKey(turn, 1, 4), [s, 0, 0, s]);
    same(atKey(turn, 2, 4), [s, 0, s, 0]);
    // Between keys 1 and 2 the turn is about a tilted axis: straight Euler lines would leave the arc.
    const expected = (alpha) => {
      const angle = Math.PI / 3,
        x = Math.sin((1 - alpha) * angle) / Math.sin(angle),
        y = Math.sin(alpha * angle) / Math.sin(angle);
      return [s * x + s * y, 0, s * y, s * x];
    };
    const samples = [...turn.times].map((t, i) => [t, i]).filter(([t]) => t > 1 && t < 2);
    assert.ok(samples.length, 'keys added between the rotation keys');
    for (const [t, i] of samples) {
      const got = turn.values.slice(i * 4, i * 4 + 4),
        want = expected(t - 1);
      assert.ok(
        Math.abs(Math.abs(got[0] * want[0] + got[1] * want[1] + got[2] * want[2] + got[3] * want[3]) - 1) < 1e-5,
      );
    }
  });

  test(`${form}: skins keep joints, weights and bind matrices`, async () => {
    const hip = { name: 'Hip', translation: [0, 1, 0] },
      knee = { name: 'Knee', translation: [0, 1, 0] };
    hip.children = [knee];
    const geometry = {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        joints: new Uint16Array([0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]),
        weights: new Float32Array([1, 0, 0, 0, 0.25, 0.75, 0, 0, 1, 0, 0, 0]),
      },
      inverseBindMatrices = new Float32Array([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -2, 0, 1,
      ]),
      mesh = { name: 'Leg', geometry, skin: { name: 'Rig', joints: [hip, knee], inverseBindMatrices } },
      { json, accessor } = await convert({ nodes: [hip, mesh] }, ascii),
      skin = json.skins[0];
    assert.deepEqual(
      skin.joints.map((j) => json.nodes[j].name),
      ['Hip', 'Knee'],
    );
    close(accessor(skin.inverseBindMatrices), inverseBindMatrices, 'inverse bind');
    const primitive = json.meshes[json.nodes.find((n) => n.name === 'Leg').mesh].primitives[0],
      positions = accessor(primitive.attributes.POSITION),
      joints = accessor(primitive.attributes.JOINTS_0),
      weights = accessor(primitive.attributes.WEIGHTS_0);
    for (let v = 0; v < positions.length / 3; v++) {
      const original = [0, 1, 2].find(
        (o) =>
          Math.abs(geometry.positions[o * 3] - positions[v * 3]) < 1e-5 &&
          Math.abs(geometry.positions[o * 3 + 1] - positions[v * 3 + 1]) < 1e-5,
      );
      const want = new Map();
      for (let k = 0; k < 4; k++)
        if (geometry.weights[original * 4 + k])
          want.set(geometry.joints[original * 4 + k], geometry.weights[original * 4 + k]);
      for (let k = 0; k < 4; k++)
        if (weights[v * 4 + k]) assert.ok(Math.abs(want.get(joints[v * 4 + k]) - weights[v * 4 + k]) < 1e-5);
    }
  });

  test(`${form}: a sparse morph target (moved rows and indices) writes and imports back sparse`, async () => {
    // exportFBX expands it; the importer keeps the moved vertices only (a sparse accessor where that is smaller).
    const geometry = {
        ...quad(),
        morphs: [{ name: 'Up', positions: new Float32Array([0, 0, 1, 0, 0, 1]), indices: [0, 1] }],
      },
      { json, accessor } = await convert({ nodes: [{ name: 'Face', geometry, morphWeights: [0] }] }, ascii),
      out = json.nodes.find((n) => n.name === 'Face'),
      primitive = json.meshes[out.mesh].primitives[0],
      deltas = accessor(primitive.targets[0].POSITION),
      positions = accessor(primitive.attributes.POSITION);
    for (let v = 0; v < positions.length / 3; v++)
      assert.equal(deltas[v * 3 + 2], positions[v * 3 + 1] === 0 ? 1 : 0, `delta of vertex ${v}`);
    assert.deepEqual(json.meshes[out.mesh].extras.targetNames, ['Up']);
  });

  test(`${form}: morph targets and animated weights come back`, async () => {
    const geometry = {
        ...quad(),
        morphs: [{ name: 'Up', positions: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]) }],
      },
      node = { name: 'Face', geometry, morphWeights: [0.25] },
      { json, accessor } = await convert(
        {
          nodes: [node],
          animations: [
            {
              name: 'Blink',
              channels: [{ node, path: 'weights', times: new Float32Array([0, 1]), values: new Float32Array([0, 1]) }],
            },
          ],
        },
        ascii,
      );
    const out = json.nodes.find((n) => n.name === 'Face'),
      primitive = json.meshes[out.mesh].primitives[0];
    close(out.weights ?? json.meshes[out.mesh].weights, [0.25], 'weights');
    const deltas = accessor(primitive.targets[0].POSITION),
      positions = accessor(primitive.attributes.POSITION);
    for (let v = 0; v < positions.length / 3; v++)
      assert.equal(deltas[v * 3 + 2], positions[v * 3 + 1] === 0 ? 1 : 0, `delta of vertex ${v}`);
    const clip = json.animations[0],
      sampler = clip.samplers[clip.channels[0].sampler];
    assert.equal(clip.channels[0].target.path, 'weights');
    close(accessor(sampler.output), [0, 1], 'weight keys');
  });

  test(`${form}: multi-material nodes, Phong values and embedded textures come back`, async () => {
    const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]),
      red = {
        name: 'Red',
        color: [1, 0, 0, 0.5],
        roughness: 0.5,
        alphaMode: 'BLEND',
        baseColorTexture: { image, mimeType: 'image/png', name: 'skin' },
      },
      blue = { name: 'Blue', color: [0, 0, 1, 1], roughness: 1 },
      geometry = quad(),
      { json, accessor } = await convert(
        {
          nodes: [
            {
              name: 'Two',
              primitives: [
                { geometry: { ...geometry, indices: new Uint32Array([0, 1, 2]) }, material: red },
                { geometry: { ...geometry, indices: new Uint32Array([0, 2, 3]) }, material: blue },
              ],
            },
          ],
        },
        ascii,
      );
    const names = json.materials.map((m) => m.name).sort();
    assert.deepEqual(names, ['Blue', 'Red']);
    const material = json.materials.find((m) => m.name === 'Red');
    close(material.pbrMetallicRoughness.baseColorFactor, [1, 0, 0, 0.5], 'base color');
    close([material.pbrMetallicRoughness.roughnessFactor], [0.5], 'roughness');
    assert.equal(material.alphaMode, 'BLEND');
    const stored = json.images[0],
      view = json.bufferViews[stored.bufferView];
    assert.equal(stored.mimeType, 'image/png');
    assert.equal(view.byteLength, image.length);
    let triangles = 0;
    for (const mesh of json.meshes) for (const p of mesh.primitives) triangles += accessor(p.indices).length / 3;
    assert.equal(triangles, 2);
  });
}

/**
 * The binary file read straight from its bytes, with nothing from this package: records of end offset, property count,
 * property bytes and name, then typed properties, then children up to a zero record. A wrong value in the file cannot
 * hide behind the importer reading it back the same wrong way.
 */
function readRecords(fbx) {
  const view = new DataView(fbx.buffer, fbx.byteOffset, fbx.byteLength),
    latin = new TextDecoder('latin1');
  const scalars = {
    Y: [2, (at) => view.getInt16(at, true)],
    C: [1, (at) => fbx[at]],
    I: [4, (at) => view.getInt32(at, true)],
    F: [4, (at) => view.getFloat32(at, true)],
    D: [8, (at) => view.getFloat64(at, true)],
    L: [8, (at) => view.getBigInt64(at, true)],
  };
  const arrays = { f: Float32Array, d: Float64Array, i: Int32Array, l: BigInt64Array, b: Uint8Array };
  const property = (start) => {
    const type = String.fromCharCode(fbx[start]),
      at = start + 1;
    if (scalars[type]) return [scalars[type][1](at), at + scalars[type][0]];
    if (type === 'S' || type === 'R') {
      const length = view.getUint32(at, true),
        bytes = fbx.subarray(at + 4, at + 4 + length);
      return [type === 'S' ? latin.decode(bytes) : bytes, at + 4 + length];
    }
    const count = view.getUint32(at, true),
      deflated = view.getUint32(at + 4, true) === 1,
      length = view.getUint32(at + 8, true),
      stored = fbx.subarray(at + 12, at + 12 + length),
      raw = deflated ? inflateSync(stored) : stored;
    return [new arrays[type](raw.slice().buffer, 0, count), at + 12 + length];
  };
  const record = (at) => {
    const end = view.getUint32(at, true);
    if (!end) return null;
    const count = view.getUint32(at + 4, true),
      length = fbx[at + 12],
      props = [],
      children = [];
    let place = at + 13 + length;
    const after = place + view.getUint32(at + 8, true);
    for (let i = 0; i < count; i++) {
      const [value, next] = property(place);
      props.push(value);
      place = next;
    }
    assert.equal(place, after, 'the property bytes add up');
    for (place = after; place < end; ) {
      const child = record(place);
      if (!child) break;
      children.push(child);
      place = child.end;
    }
    return { name: latin.decode(fbx.subarray(at + 13, at + 13 + length)), props, children, end };
  };
  const top = [];
  for (let at = 27, next = record(at); next; at = next.end, next = record(at)) top.push(next);
  return top;
}
const child = (node, name) => node.children.find((c) => c.name === name);
const named = (node, name) => node.children.filter((c) => c.name === name);
const setting = (node, name) =>
  child(node, 'Properties70')
    .children.find((p) => p.props[0] === name)
    ?.props.slice(4);
const plain = (value) => Array.from(value, Number);

test('the bytes of the file hold the scene, read with no importer', async () => {
  const seconds = 46186158000n,
    node = {
      name: 'Quad',
      translation: [1, 2, 3],
      scale: [2, 2, 2],
      primitives: [{ geometry: quad(), material: { name: 'Red', color: [1, 0.5, 0, 1], roughness: 1 } }],
    },
    { fbx } = await exportFBX({
      nodes: [node],
      animations: [
        {
          name: 'Walk',
          channels: [
            {
              node,
              path: 'translation',
              times: new Float32Array([0, 1]),
              values: new Float32Array([1, 2, 3, 4, 5, 6]),
            },
          ],
        },
      ],
    }),
    top = readRecords(fbx),
    section = (name) => top.find((c) => c.name === name),
    objects = section('Objects'),
    settings = section('GlobalSettings');
  assert.deepEqual(setting(settings, 'UpAxis'), [1]);
  assert.deepEqual(setting(settings, 'UnitScaleFactor'), [1], 'centimetres');
  const [model] = named(objects, 'Model'),
    [geometry] = named(objects, 'Geometry'),
    [material] = named(objects, 'Material');
  assert.equal(model.props[1], 'Quad\0\x01Model');
  assert.equal(model.props[2], 'Mesh');
  assert.deepEqual(
    setting(model, 'Lcl Translation'),
    [100, 200, 300],
    'metres in the scene are centimetres in the file',
  );
  assert.deepEqual(setting(model, 'Lcl Scaling'), [2, 2, 2]);
  assert.deepEqual(plain(child(geometry, 'Vertices').props[0]), [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0]);
  assert.deepEqual(
    plain(child(geometry, 'PolygonVertexIndex').props[0]),
    [0, 1, -3, 0, 2, -4],
    'a polygon ends on a negated index',
  );
  const normals = child(geometry, 'LayerElementNormal'),
    uvs = child(geometry, 'LayerElementUV');
  assert.equal(child(normals, 'MappingInformationType').props[0], 'ByPolygonVertex');
  assert.deepEqual(plain(child(normals, 'Normals').props[0]), [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(plain(child(normals, 'NormalsIndex').props[0]), [0, 1, 2, 0, 2, 3]);
  assert.deepEqual(
    plain(child(uvs, 'UV').props[0]),
    [0, 0, 1, 0, 1, 1, 0, 1],
    'V runs up in the file and down in glTF',
  );
  assert.deepEqual(plain(child(uvs, 'UVIndex').props[0]), [0, 1, 2, 0, 2, 3]);
  assert.equal(material.props[1], 'Red\0\x01Material');
  assert.deepEqual(setting(material, 'DiffuseColor'), [1, 0.5, 0]);
  const curves = named(objects, 'AnimationCurve');
  assert.equal(curves.length, 3);
  for (const curve of curves)
    assert.deepEqual([...child(curve, 'KeyTime').props[0]], [0n, seconds], 'one second in FBX ticks');
  assert.deepEqual(
    curves.map((curve) => plain(child(curve, 'KeyValueFloat').props[0])),
    [
      [100, 400],
      [200, 500],
      [300, 600],
    ],
  );
  // Each link by id: the file's own graph, not the order the writer happened to use.
  const id = (object) => object.props[0],
    links = section('Connections').children.map((c) => c.props),
    [stack] = named(objects, 'AnimationStack'),
    [layer] = named(objects, 'AnimationLayer'),
    [curveNode] = named(objects, 'AnimationCurveNode'),
    linked = (kind, from, to, field) =>
      links.some((l) => l[0] === kind && l[1] === id(from) && l[2] === (to === 0 ? 0n : id(to)) && l[3] === field);
  assert.ok(linked('OO', model, 0), 'the model hangs from the scene root');
  assert.ok(linked('OO', geometry, model), 'the geometry belongs to the model');
  assert.ok(linked('OO', material, model), 'the material belongs to the model');
  assert.ok(linked('OO', layer, stack), 'the layer belongs to the take');
  assert.ok(linked('OO', curveNode, layer), 'the curve node belongs to the layer');
  assert.ok(linked('OP', curveNode, model, 'Lcl Translation'), 'the curve node drives the translation');
  for (const [i, axis] of ['d|X', 'd|Y', 'd|Z'].entries())
    assert.ok(linked('OP', curves[i], curveNode, axis), `curve ${i} drives ${axis}`);
});

test('a skin in the bytes: each cluster lists its points and weights and hangs from the skin', async () => {
  const bone = { name: 'Bone', translation: [0, 1, 0] },
    other = { name: 'Other', translation: [0, 2, 0] },
    geometry = {
      ...quad(),
      joints: new Uint16Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      weights: new Float32Array([1, 0, 0, 0, 0.25, 0.75, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    },
    skinned = {
      name: 'Skinned',
      geometry,
      skin: {
        joints: [bone, other],
        inverseBindMatrices: new Float32Array([
          1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -2, 0, 1,
        ]),
      },
    },
    { fbx } = await exportFBX({ nodes: [bone, other, skinned] }),
    top = readRecords(fbx),
    objects = top.find((c) => c.name === 'Objects'),
    deformers = named(objects, 'Deformer'),
    skin = deformers.find((d) => d.props[2] === 'Skin'),
    clusters = deformers.filter((d) => d.props[2] === 'Cluster'),
    links = top.find((c) => c.name === 'Connections').children.map((c) => c.props);
  assert.equal(clusters.length, 2);
  const gathered = clusters.map((cluster) => ({
    points: plain(child(cluster, 'Indexes').props[0]),
    weights: plain(child(cluster, 'Weights').props[0]),
  }));
  assert.deepEqual(gathered, [
    { points: [0, 1], weights: [1, 0.25] },
    { points: [1, 2, 3], weights: [0.75, 1, 1] },
  ]);
  for (const cluster of clusters) assert.ok(links.some((l) => l[1] === cluster.props[0] && l[2] === skin.props[0]));
});

test('a second set of influences (JOINTS_1) is written into the same clusters as the first', async () => {
  const bone = { name: 'Bone', translation: [0, 1, 0] },
    other = { name: 'Other', translation: [0, 2, 0] },
    geometry = {
      ...quad(),
      joints: new Uint16Array([0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      weights: new Float32Array([1, 0, 0, 0, 0.25, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      // Vertex 1 keeps its 0.75 on Other in the second set of four.
      joints1: new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      weights1: new Float32Array([0, 0, 0, 0, 0.75, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    },
    skinned = {
      name: 'Skinned',
      geometry,
      skin: {
        joints: [bone, other],
        inverseBindMatrices: new Float32Array([
          1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -2, 0, 1,
        ]),
      },
    },
    { fbx } = await exportFBX({ nodes: [bone, other, skinned] }),
    top = readRecords(fbx),
    objects = top.find((c) => c.name === 'Objects'),
    deformers = named(objects, 'Deformer'),
    skin = deformers.find((d) => d.props[2] === 'Skin'),
    clusters = deformers.filter((d) => d.props[2] === 'Cluster'),
    links = top.find((c) => c.name === 'Connections').children.map((c) => c.props);
  assert.equal(clusters.length, 2);
  const gathered = clusters.map((cluster) => ({
    points: plain(child(cluster, 'Indexes').props[0]),
    weights: plain(child(cluster, 'Weights').props[0]),
  }));
  assert.deepEqual(gathered, [
    { points: [0, 1], weights: [1, 0.25] },
    { points: [1, 2, 3], weights: [0.75, 1, 1] },
  ]);
  for (const cluster of clusters) assert.ok(links.some((l) => l[1] === cluster.props[0] && l[2] === skin.props[0]));
});

test('binary layout: header, 7400 records, deflated arrays, footer', async () => {
  const { fbx } = await exportFBX({ nodes: [{ name: 'Big', geometry: quad() }] }),
    text = new TextDecoder('latin1').decode(fbx),
    view = new DataView(fbx.buffer, fbx.byteOffset, fbx.byteLength);
  assert.equal(text.slice(0, 23), 'Kaydara FBX Binary  \0\x1a\0');
  assert.equal(view.getUint32(23, true), 7400);
  assert.equal((fbx.length - 140) % 16, 0, 'the version, 120 zeros and the end id follow a 16-byte boundary');
  assert.deepEqual([...fbx.subarray(fbx.length - 16, fbx.length - 12)], [0xf8, 0x5a, 0x8c, 0x6a]);
  // Every top-level record's end offset lands on the next record, up to the closing zero record.
  let at = 27,
    names = [];
  while (view.getUint32(at, true)) {
    const length = fbx[at + 12];
    names.push(text.slice(at + 13, at + 13 + length));
    at = view.getUint32(at, true);
  }
  assert.deepEqual(names, [
    'FBXHeaderExtension',
    'FileId',
    'CreationTime',
    'Creator',
    'GlobalSettings',
    'Documents',
    'References',
    'Definitions',
    'Objects',
    'Connections',
    'Takes',
  ]);
});

test('a long array is deflated, and the output is byte for byte repeatable', async () => {
  const positions = new Float32Array(3000),
    normals = new Float32Array(3000),
    indices = new Uint32Array(3000);
  for (let i = 0; i < 1000; i++) {
    positions.set([i % 7, i % 11, i % 13], i * 3);
    normals[i * 3 + 2] = 1;
    indices[i] = i;
  }
  const geometry = { positions, normals, indices: indices.slice(0, 3) },
    a = await exportFBX({ nodes: [{ geometry }] }),
    b = await exportFBX({ nodes: [{ geometry }] });
  assert.deepEqual(a.fbx, b.fbx);
  const raw = 1000 * 3 * 8 + 3000 * 8;
  assert.ok(a.fbx.length < raw, `${a.fbx.length} bytes against ${raw} raw`);
});

test('control points weld: a seam keeps one point with two UV corners', async () => {
  const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
      normals: new Float32Array(18).map((_, i) => (i % 3 === 2 ? 1 : 0)),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1, 0.5, 0, 0, 0.5, 1, 1]),
      indices: new Uint32Array([0, 1, 2, 3, 5, 4]),
    },
    { fbx } = await exportFBX({ nodes: [{ name: 'Seam', geometry }] }, { ascii: true }),
    text = new TextDecoder().decode((await exportFBX({ nodes: [{ name: 'Seam', geometry }] }, { ascii: true })).fbx);
  assert.ok(fbx.length);
  assert.match(text, /Vertices: \*12 /, 'four control points from six vertices');
  assert.match(text, /a: 0,1,-3,1,3,-3/);
  const { json, accessor } = readGLB(await convertFBX(fbx)),
    primitive = json.meshes[0].primitives[0];
  assert.equal(accessor(primitive.attributes.POSITION).length / 3, 6, 'the importer splits the seam again');
});

test('quads stay four-sided polygons', async () => {
  const text = new TextDecoder().decode(
    (await exportFBX({ nodes: [{ geometry: { ...quad(), faceSizes: [4] } }] }, { ascii: true })).fbx,
  );
  assert.match(text, /PolygonVertexIndex: \*4 \{\s+a: 0,1,2,-4/);
});

test('GlobalSettings say centimetres and Y up, positions scale to match', async () => {
  const text = new TextDecoder().decode((await exportFBX({ nodes: [{ geometry: quad() }] }, { ascii: true })).fbx);
  assert.match(text, /"UnitScaleFactor", "double", "Number", "", 1\b/);
  assert.match(text, /"UpAxis", "int", "Integer", "", 1\b/);
  assert.match(text, /Vertices: \*12 \{\s+a: 0,0,0,100,0,0,100,100,0,0,100,0/);
});

test('STEP keys keep their flag; CUBICSPLINE is sampled through its tangents', async () => {
  const node = { name: 'Cel', geometry: quad() },
    { json, accessor } = await convert(
      {
        nodes: [node],
        animations: [
          {
            channels: [
              {
                node,
                path: 'translation',
                interpolation: 'STEP',
                times: new Float32Array([0, 1]),
                values: new Float32Array([0, 0, 0, 1, 1, 1]),
              },
            ],
          },
        ],
      },
      false,
    );
  const clip = json.animations[0],
    sampler = clip.samplers.find((s) => s.interpolation === 'STEP');
  assert.ok(sampler, 'a STEP sampler');
  close(accessor(sampler.output), [0, 0, 0, 1, 1, 1], 'STEP keys');

  const eased = { name: 'Eased', geometry: quad() },
    cubic = await convert(
      {
        nodes: [eased],
        animations: [
          {
            channels: [
              {
                node: eased,
                path: 'translation',
                interpolation: 'CUBICSPLINE',
                times: new Float32Array([0, 1]),
                // in, value, out per key: flat ends, so the middle is the smooth 0.5 and a quarter is 0.15625.
                values: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]),
              },
            ],
          },
        ],
      },
      false,
    ),
    track = cubic.json.animations[0].samplers[0],
    times = cubic.accessor(track.input),
    values = cubic.accessor(track.output);
  const at = (t) => values[[...times].findIndex((x) => Math.abs(x - t) < 1e-5) * 3];
  assert.ok(Math.abs(at(0.5) - 0.5) < 1e-5);
  assert.ok(Math.abs(at(0.25) - 0.15625) < 1e-5);
});

test('embedTextures: false names the texture and returns its bytes', async () => {
  const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9]),
    material = { name: 'M', color: [1, 1, 1, 1], baseColorTexture: { image, mimeType: 'image/png', name: 'wood' } },
    { fbx, textures } = await exportFBX(
      { nodes: [{ geometry: quad(), material }] },
      { ascii: true, embedTextures: false },
    ),
    text = new TextDecoder().decode(fbx);
  assert.deepEqual([...textures.keys()], ['wood.png']);
  assert.deepEqual(textures.get('wood.png'), image);
  assert.match(text, /RelativeFilename: "wood\.png"/);
  assert.doesNotMatch(text, /Content:/);
  const embedded = await exportFBX({ nodes: [{ geometry: quad(), material }] }, { ascii: true });
  assert.equal(embedded.textures.size, 0);
  assert.match(new TextDecoder().decode(embedded.fbx), /Content: "iVBORw0KGgkJ"|Content: "iVBORw0KGgo/);
});

test('a name with a separator or a quote stays one object name in both forms', async () => {
  const name = 'Rig::Arm "left"\u0001x';
  for (const [, ascii] of forms) {
    const { json } = await convert({ nodes: [{ name, geometry: quad() }] }, ascii);
    assert.equal(json.nodes.length, 1);
    assert.ok(json.nodes[0].name.includes('Rig::Arm'), json.nodes[0].name);
  }
});

test('nodes under an uneven parent scale ask for the plain parent x local product', async () => {
  const child = { name: 'Child', geometry: quad() },
    parent = { name: 'Parent', scale: [1, 2, 3], children: [child] },
    plain = { name: 'Plain', scale: [2, 2, 2], children: [{ name: 'Kid', geometry: quad() }] },
    text = new TextDecoder().decode((await exportFBX({ nodes: [parent, plain] }, { ascii: true })).fbx),
    block = (name) =>
      text.slice(text.indexOf(`"Model::${name}"`), text.indexOf('Culling', text.indexOf(`"Model::${name}"`)));
  assert.match(block('Child'), /"InheritType", "enum", "", "", 1/);
  assert.doesNotMatch(block('Parent'), /InheritType/);
  assert.doesNotMatch(block('Kid'), /InheritType/);
});

test('joints are LimbNodes with a Skeleton attribute, plain empties are Nulls', async () => {
  const joint = { name: 'Bone' },
    empty = { name: 'Empty' },
    mesh = {
      name: 'Skin',
      geometry: {
        ...quad(),
        joints: new Uint16Array(16),
        weights: new Float32Array(16).map((_, i) => (i % 4 ? 0 : 1)),
      },
      skin: {
        joints: [joint],
        inverseBindMatrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      },
    },
    text = new TextDecoder().decode((await exportFBX({ nodes: [joint, empty, mesh] }, { ascii: true })).fbx);
  assert.match(text, /"Model::Bone", "LimbNode"/);
  assert.match(text, /"Model::Empty", "Null"/);
  assert.match(text, /"Model::Skin", "Mesh"/);
  assert.match(text, /TypeFlags: "Skeleton"/);
});

test('shared geometry is written once for plain nodes', async () => {
  const geometry = quad(),
    text = new TextDecoder().decode(
      (
        await exportFBX(
          {
            nodes: [
              { name: 'A', geometry },
              { name: 'B', geometry },
            ],
          },
          { ascii: true },
        )
      ).fbx,
    );
  assert.equal(text.match(/Geometry: \d+, /g).length, 1);
});

test('limits: bad options, malformed keys, targets outside the scene, maxBytes', async () => {
  const node = { geometry: quad() };
  await assert.rejects(exportFBX({ nodes: [node] }, { ascii: 'yes' }), TypeError);
  await assert.rejects(exportFBX({ nodes: [node] }, { maxBytes: 0 }), RangeError);
  await assert.rejects(exportFBX({ nodes: [node] }, { maxBytes: 2 ** 32 }), RangeError);
  await assert.rejects(exportFBX({ nodes: [node] }, { maxBytes: 100 }), /raise maxBytes/);
  await assert.rejects(exportFBX({ nodes: [node] }, { ascii: true, maxBytes: 100 }), /raise maxBytes/);
  const bad = (channel) =>
    exportFBX({ nodes: [node], animations: [{ channels: [{ node, path: 'translation', ...channel }] }] });
  await assert.rejects(bad({ times: [0], values: [0, 0] }), /values per key/);
  await assert.rejects(bad({ times: [1, 0], values: [0, 0, 0, 0, 0, 0] }), /strictly increasing/);
  await assert.rejects(
    bad({ node: { name: 'Elsewhere' }, times: [0], values: [0, 0, 0] }),
    /not an exported scene node/,
  );
  const skinned = {
    geometry: { ...quad(), joints: new Uint16Array(16), weights: new Float32Array(16).fill(0.25) },
    skin: { joints: [{ name: 'Outside' }], inverseBindMatrices: new Float32Array(16) },
  };
  await assert.rejects(exportFBX({ nodes: [skinned] }), /not an exported scene node/);
  await assert.rejects(
    exportFBX({ nodes: [{ ...skinned, skin: { joints: [], inverseBindMatrices: new Float32Array(16) } }] }),
    /inverse bind matrix/,
  );
  await assert.rejects(
    exportFBX({
      nodes: [node],
      animations: [{ channels: [{ node, path: 'weights', times: [0], values: [0] }] }],
    }),
    /no morph targets/,
  );
});

test('AbortSignal stops the export, before and during the walk', async () => {
  const stop = new AbortController();
  stop.abort(new Error('stopped'));
  await assert.rejects(exportFBX({ nodes: [{ geometry: quad() }] }, { signal: stop.signal }), /stopped/);
  const late = new AbortController(),
    pending = exportFBX({ nodes: [{ geometry: quad() }] }, { signal: late.signal });
  late.abort(new Error('late'));
  await assert.rejects(pending, /late/);
});

// Regression tests for bugs the writer's round trip found in the importer.
test('a binary name holding :: keeps its namespace (importer cut it at the separator)', async () => {
  const { json } = await convert({ nodes: [{ name: 'Rig::Arm', geometry: quad() }] }, false);
  assert.equal(json.nodes[0].name, 'Rig::Arm');
});

test('the d|DeformPercent curve property reads as the weight curve (importer rejected it as an axis)', async () => {
  const node = {
      name: 'Face',
      geometry: { ...quad(), morphs: [{ positions: new Float32Array(12).fill(1) }] },
      morphWeights: [0],
    },
    { json } = await convert(
      { nodes: [node], animations: [{ channels: [{ node, path: 'weights', times: [0, 1], values: [0, 1] }] }] },
      false,
    );
  assert.equal(json.animations[0].channels[0].target.path, 'weights');
});

const quatY = (degrees) => [0, Math.sin((degrees * Math.PI) / 360), 0, Math.cos((degrees * Math.PI) / 360)];
const near = (a, b, within = 1e-5) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);
/** The world direction of a node's -Z in a glTF document. */
function looks(doc, index) {
  const parents = new Map();
  doc.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parents.set(c, i)));
  let v = [0, 0, -1];
  for (let at = index; at !== undefined; at = parents.get(at)) {
    const [x, y, z, w] = doc.nodes[at].rotation ?? [0, 0, 0, 1],
      t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
    v = [
      v[0] + w * t[0] + y * t[2] - z * t[1],
      v[1] + w * t[1] + z * t[0] - x * t[2],
      v[2] + w * t[2] + x * t[1] - y * t[0],
    ];
  }
  return v;
}

test('cameras and lights keep their projection and aim through the file', async () => {
  const { sceneExtras } = await import('../dist/scene-extras.js');
  const { fbx } = await exportFBX({
      nodes: [
        {
          name: 'rig',
          rotation: quatY(90),
          children: [
            {
              name: 'view',
              camera: { type: 'perspective', perspective: { yfov: 0.7, znear: 0.5, zfar: 80, aspectRatio: 1.5 } },
            },
            {
              name: 'plan',
              camera: { type: 'orthographic', orthographic: { xmag: 4, ymag: 2, znear: 0.25, zfar: 30 } },
            },
            {
              name: 'lamp',
              light: {
                type: 'spot',
                color: [1, 0.5, 0.25],
                intensity: 3,
                range: 12,
                innerConeAngle: 0.2,
                outerConeAngle: 0.6,
              },
            },
            { name: 'sun', light: { type: 'directional', color: [1, 1, 1], intensity: 2 } },
            { name: 'bulb', light: { type: 'point', color: [0, 1, 0], intensity: 0.5 } },
          ],
        },
      ],
    }),
    { json: doc } = readGLB(await convertFBX(fbx, { extensions: [sceneExtras] })),
    cameras = doc.cameras,
    lights = doc.extensions.KHR_lights_punctual.lights;
  assert.equal(cameras.length, 2);
  const view = cameras.find((c) => c.type === 'perspective').perspective,
    plan = cameras.find((c) => c.type === 'orthographic').orthographic;
  near(view.yfov, 0.7);
  near(view.znear, 0.5);
  near(view.zfar, 80, 1e-4);
  near(view.aspectRatio, 1.5);
  near(plan.xmag, 4);
  near(plan.ymag, 2);
  near(plan.znear, 0.25);
  near(plan.zfar, 30, 1e-4);
  const { fbx: tall } = await exportFBX({
    nodes: [{ name: 'tall', camera: { type: 'orthographic', orthographic: { xmag: 1, ymag: 2, znear: 1, zfar: 2 } } }],
  });
  const standing = readGLB(await convertFBX(tall, { extensions: [sceneExtras] })).json.cameras[0].orthographic;
  near(standing.xmag, 1);
  near(standing.ymag, 2);
  const by = (type) => lights.find((l) => l.type === type),
    spot = by('spot');
  assert.deepEqual(spot.color, [1, 0.5, 0.25]);
  near(spot.intensity, 3);
  near(spot.range, 12, 1e-4);
  near(spot.spot.innerConeAngle, 0.2);
  near(spot.spot.outerConeAngle, 0.6);
  near(by('directional').intensity, 2);
  near(by('point').intensity, 0.5);
  assert.equal(by('point').range, undefined);
  // The rig turns a quarter about Y, so all of them look down -X. Each is two nodes down from its own FBX helper.
  for (const [i, n] of doc.nodes.entries()) {
    if (n.camera === undefined && n.extensions?.KHR_lights_punctual === undefined) continue;
    if (lights[n.extensions?.KHR_lights_punctual?.light]?.type === 'point') continue;
    const v = looks(doc, i);
    near(v[0], -1);
    near(v[1], 0);
    near(v[2], 0);
  }
});

test('a node may hold a mesh, a camera and a light at once, and they ride on its children list', async () => {
  const { sceneExtras } = await import('../dist/scene-extras.js'),
    geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint16Array([0, 1, 2]),
    },
    { fbx } = await exportFBX({
      nodes: [
        {
          name: 'head',
          geometry,
          camera: { type: 'perspective', name: 'eye', perspective: { yfov: 1, znear: 0.1 } },
          light: { type: 'point', name: 'torch', color: [1, 1, 1], intensity: 1 },
        },
      ],
    }),
    { json: doc } = readGLB(await convertFBX(fbx, { extensions: [sceneExtras] }));
  assert.equal(doc.meshes.length, 1);
  assert.equal(doc.cameras.length, 1);
  assert.equal(doc.cameras[0].name, 'eye');
  assert.equal(doc.extensions.KHR_lights_punctual.lights[0].name, 'torch');
  // An open far plane has no FBX form: it comes back a million near planes out.
  near(doc.cameras[0].perspective.zfar, 1e5, 1);
});

test('a camera or light glTF would refuse is refused here too', async () => {
  await assert.rejects(exportFBX({ nodes: [{ name: 'a', camera: { type: 'perspective' } }] }), /projection is missing/);
  await assert.rejects(
    exportFBX({ nodes: [{ name: 'a', light: { type: 'point', color: [2, 0, 0], intensity: 1 } }] }),
    /Light color/,
  );
});

test('a binary file past the first 64 KiB buffer is whole and reads back', async () => {
  // The writer grows its buffer as it goes; every write must land in the grown one, not the one it replaced.
  const count = 20000,
    positions = new Float32Array(count * 3).map((_, i) => ((i * 7919) % 1000) / 100),
    normals = new Float32Array(count * 3).map((_, i) => (i % 3 === 2 ? 1 : 0)),
    indices = Uint32Array.from({ length: count - (count % 3) }, (_, i) => i),
    names = Array.from({ length: 400 }, (_, i) => ({ name: `Null${i}` })),
    { fbx } = await exportFBX({ nodes: [{ name: 'Big', geometry: { positions, normals, indices } }, ...names] });
  assert.ok(fbx.byteLength > 65536, `${fbx.byteLength} bytes`);
  const { json } = readGLB(await convertFBX(fbx));
  assert.equal(json.nodes.filter((n) => /^Null\d+$/.test(n.name)).length, 400);
  assert.ok(json.meshes.length >= 1);
});

test('ASCII names with quotes and backslashes come back as they were written', async () => {
  for (const name of ['Arm\\', 'a\\\\b', 'Arm "L"', 'C:\\rig\\"x"']) {
    const { json } = await convert({ nodes: [{ name, geometry: quad() }] }, true);
    assert.equal(json.nodes[0].name, name);
  }
});

test('animation keys that are not finite or a zero rotation are refused at export', async () => {
  const node = { geometry: quad() },
    bad = (path, values) =>
      exportFBX({ nodes: [node], animations: [{ channels: [{ node, path, times: [0, 1], values }] }] });
  await assert.rejects(bad('translation', [0, 0, 0, NaN, 0, 0]), /not finite/);
  await assert.rejects(bad('scale', [1, 1, 1, 1, Infinity, 1]), /not finite/);
  await assert.rejects(bad('rotation', [0, 0, 0, 1, 0, 0, 0, 0]), /zero quaternion/);
});

test('a camera that leaves out its lens properties gets the FbxCamera class defaults', async () => {
  const { sceneExtras } = await import('../dist/scene-extras.js'),
    { fbx } = await exportFBX(
      { nodes: [{ name: 'view', camera: { type: 'perspective', perspective: { yfov: 0.7, znear: 0.5, zfar: 80 } } }] },
      { ascii: true },
    ),
    text = new TextDecoder()
      .decode(fbx)
      .split('\n')
      .filter(
        (line) => !/"(FieldOfView|FieldOfViewX|FieldOfViewY|FocalLength|FilmWidth|FilmHeight|ApertureMode)"/.test(line),
      )
      .join('\n'),
    { json } = readGLB(await convertFBX(new TextEncoder().encode(text), { extensions: [sceneExtras] })),
    yfov = json.cameras[0].perspective.yfov;
  assert.ok(Math.abs(yfov - (25.115 * Math.PI) / 180) < 1e-3, `${yfov}`);
});

test('camera lens and light curves are written on the node attribute and read back as the same keys', async () => {
  const view = { name: 'view', camera: { type: 'perspective', perspective: { yfov: 0.5, znear: 0.1, zfar: 50 } } },
    lamp = { name: 'lamp', light: { type: 'point', color: [1, 0.5, 0.25], intensity: 2 } },
    { fbx } = await exportFBX(
      { nodes: [view, lamp] },
      {
        propertyClips: [
          {
            name: 'rack',
            channels: [
              { node: view, property: 'yfov', times: [0, 1], values: [0.5, 1] },
              { node: lamp, property: 'intensity', times: [0, 2], values: [2, 4] },
              { node: lamp, property: 'color', times: [0, 2], values: [1, 0, 0, 0, 1, 0] },
            ],
          },
        ],
      },
    ),
    objects = readRecords(fbx).find((c) => c.name === 'Objects'),
    links = readRecords(fbx)
      .find((c) => c.name === 'Connections')
      .children.map((c) => c.props),
    attributes = named(objects, 'NodeAttribute'),
    [camera] = attributes.filter((a) => a.props[2] === 'Camera'),
    [light] = attributes.filter((a) => a.props[2] === 'Light'),
    curveNodes = named(objects, 'AnimationCurveNode'),
    curves = named(objects, 'AnimationCurve'),
    fieldOf = (id, property) => links.find((l) => l[0] === 'OP' && l[2] === id && l[3] === property)?.[1];
  assert.equal(named(objects, 'AnimationStack').length, 1, 'one stack named for the clip');
  assert.equal(curveNodes.length, 4, 'field of view, focal length, intensity and colour');
  const keysOf = (node, axis) => {
    const curve = curves.find((c) =>
      links.some((l) => l[0] === 'OP' && l[1] === c.props[0] && l[2] === node && l[3] === axis),
    );
    return [[...child(curve, 'KeyTime').props[0]], [...child(curve, 'KeyValueFloat').props[0]]];
  };
  const fov = keysOf(fieldOf(camera.props[0], 'FieldOfView'), 'd|FieldOfView'),
    focal = keysOf(fieldOf(camera.props[0], 'FocalLength'), 'd|FocalLength'),
    intensity = keysOf(fieldOf(light.props[0], 'Intensity'), 'd|Intensity'),
    red = keysOf(fieldOf(light.props[0], 'Color'), 'd|X'),
    green = keysOf(fieldOf(light.props[0], 'Color'), 'd|Y');
  near(fov[1][0], (0.5 * 180) / Math.PI, 1e-3);
  near(fov[1][1], (1 * 180) / Math.PI, 1e-3);
  near(focal[1][0], 25.4 / (2 * Math.tan(0.25)), 1e-3);
  near(focal[1][1], 25.4 / (2 * Math.tan(0.5)), 1e-3);
  assert.deepEqual(intensity[1], [200, 400], 'a percentage, as the light property is');
  assert.equal(intensity[0][1], 2n * 46186158000n, 'two seconds in FBX ticks');
  assert.deepEqual(red[1], [1, 0]);
  assert.deepEqual(green[1], [0, 1]);
});

test('a camera or light curve that has no matching camera or light is refused with a pointer to the fix', async () => {
  const view = { name: 'view', camera: { type: 'perspective', perspective: { yfov: 0.5, znear: 0.1 } } },
    ortho = { name: 'plan', camera: { type: 'orthographic', orthographic: { xmag: 1, ymag: 1, znear: 1, zfar: 2 } } },
    bare = { name: 'bare' },
    channel = (node, property) => ({ propertyClips: [{ channels: [{ node, property, times: [0], values: [1] }] }] });
  await assert.rejects(exportFBX({ nodes: [bare] }, channel(bare, 'intensity')), /holds no light/);
  await assert.rejects(exportFBX({ nodes: [view] }, channel(view, 'intensity')), /holds a camera/);
  await assert.rejects(exportFBX({ nodes: [ortho] }, channel(ortho, 'yfov')), /needs a perspective camera/);
});

const rack = (...channels) => ({ propertyClips: [{ name: 'rack', channels }] });
const shotCamera = (extra = {}) => ({
  name: 'shot',
  camera: { type: 'perspective', perspective: { yfov: 0.5, znear: 0.1, zfar: 50 }, ...extra },
});
const spotLamp = () => ({
  name: 'lamp',
  light: { type: 'spot', color: [1, 1, 1], intensity: 2, range: 10, innerConeAngle: 0.2, outerConeAngle: 0.6 },
});

test('clip plane, range and cone curves are written in FBX units on properties flagged animatable', async () => {
  const view = shotCamera(),
    lamp = spotLamp(),
    { fbx } = await exportFBX(
      { nodes: [view, lamp] },
      rack(
        { node: view, property: 'znear', times: [0, 1], values: [0.1, 2] },
        { node: view, property: 'zfar', times: [0, 1], values: [50, 80] },
        { node: lamp, property: 'range', times: [0, 1], values: [10, 25] },
        { node: lamp, property: 'innerConeAngle', times: [0, 1], values: [0.2, 0.4] },
        { node: lamp, property: 'outerConeAngle', interpolation: 'STEP', times: [0, 1], values: [0.6, 1] },
      ),
    ),
    records = readRecords(fbx),
    objects = records.find((c) => c.name === 'Objects'),
    links = records.find((c) => c.name === 'Connections').children.map((c) => c.props),
    attributes = named(objects, 'NodeAttribute'),
    curves = named(objects, 'AnimationCurve');
  assert.equal(named(objects, 'AnimationCurveNode').length, 5);
  for (const [kind, property, values] of [
    ['Camera', 'NearPlane', [10, 200]],
    ['Camera', 'FarPlane', [5000, 8000]],
    ['Light', 'FarAttenuationEnd', [1000, 2500]],
    ['Light', 'InnerAngle', [(0.4 * 180) / Math.PI, (0.8 * 180) / Math.PI]],
    ['Light', 'OuterAngle', [(1.2 * 180) / Math.PI, (2 * 180) / Math.PI]],
  ]) {
    const attribute = attributes.find((a) => a.props[2] === kind),
      node = links.find((l) => l[0] === 'OP' && l[2] === attribute.props[0] && l[3] === property)?.[1],
      curve = curves.find((c) =>
        links.some((l) => l[0] === 'OP' && l[1] === c.props[0] && l[2] === node && l[3] === `d|${property}`),
      );
    [...child(curve, 'KeyValueFloat').props[0]].forEach((v, i) => near(v, values[i], 1e-3));
    const written = named(child(attribute, 'Properties70'), 'P').find((p) => p.props[0] === property);
    assert.equal(written.props[3], 'A', `${property} is animatable`);
  }
  // A property no curve drives keeps the flags it had.
  const still = readRecords((await exportFBX({ nodes: [shotCamera()] })).fbx).find((c) => c.name === 'Objects'),
    attribute = named(still, 'NodeAttribute').find((a) => a.props[2] === 'Camera'),
    plane = named(child(attribute, 'Properties70'), 'P').find((p) => p.props[0] === 'NearPlane');
  assert.equal(plane.props[3], '');
});

test('a property curve is held to the bounds glTF puts on the property', async () => {
  const view = shotCamera(),
    lamp = spotLamp(),
    sun = { name: 'sun', light: { type: 'directional', color: [1, 1, 1], intensity: 1 } },
    open = { name: 'open', light: { type: 'point', color: [1, 1, 1], intensity: 1 } },
    refused = (node, property, values, message, times = [0]) =>
      assert.rejects(exportFBX({ nodes: [node] }, rack({ node, property, times, values })), message);
  await refused(view, 'yfov', [0], /above 0 and below PI/);
  await refused(view, 'znear', [0], /above 0/);
  await refused(lamp, 'intensity', [-1], /0 or more/);
  await refused(lamp, 'color', [1, 2, 0], /from 0 to 1/);
  await refused(lamp, 'range', [0], /above 0/);
  await refused(lamp, 'outerConeAngle', [2], /at most PI \/ 2/);
  await refused(lamp, 'innerConeAngle', [-0.1], /below PI \/ 2/);
  await refused(sun, 'range', [1], /point or spot light that sets range/);
  await refused(open, 'range', [1], /point or spot light that sets range/);
  await refused(open, 'outerConeAngle', [1], /needs a spot light/);
  await refused(lamp, 'znear', [1], /holds a light; use one of intensity, color, range/);
  await refused(view, 'range', [1], /holds a camera; use one of yfov, znear, zfar/);
  await refused(view, 'roll', [1], /cannot drive roll/);
  // Against the value the other side of the pair holds.
  await refused(view, 'znear', [60], /zfar is not above znear at 0 s/);
  await refused(lamp, 'innerConeAngle', [0.7], /outerConeAngle is not above innerConeAngle/);
  const twice = { node: view, property: 'znear', times: [0], values: [1] };
  await assert.rejects(exportFBX({ nodes: [view] }, rack(twice, twice)), /Two znear curves/);
  // A held far plane that a rising near plane passes just before the far one steps out.
  await assert.rejects(
    exportFBX(
      { nodes: [view] },
      rack(
        { node: view, property: 'znear', times: [0, 10], values: [1, 10] },
        { node: view, property: 'zfar', interpolation: 'STEP', times: [0, 10], values: [5, 20] },
      ),
    ),
    /zfar is not above znear at 10 s/,
  );
  // Both planes may move past where the other one rests, and an orthographic near plane may sit on the camera.
  const plan = {
    name: 'plan',
    camera: { type: 'orthographic', orthographic: { xmag: 1, ymag: 1, znear: 1, zfar: 2 } },
  };
  await exportFBX(
    { nodes: [view, plan] },
    rack(
      { node: view, property: 'znear', times: [0, 1], values: [0.1, 60] },
      { node: view, property: 'zfar', times: [0, 1], values: [50, 100] },
      { node: plan, property: 'znear', times: [0, 1], values: [0, 1] },
    ),
  );
});

test('the camera flagged defaultCamera is the file default, and reads back flagged', async () => {
  const { sceneExtras } = await import('../dist/scene-extras.js'),
    camera = (name, isDefault) => ({
      name,
      camera: {
        type: 'perspective',
        perspective: { yfov: 0.5, znear: 0.1 },
        ...(isDefault ? { extras: { defaultCamera: true } } : {}),
      },
    });
  for (const ascii of [false, true]) {
    const { fbx } = await exportFBX({ nodes: [camera('wide'), camera('close', true)] }, { ascii }),
      { json } = readGLB(await convertFBX(fbx, { extensions: [sceneExtras] }));
    assert.deepEqual(
      json.cameras.map((c) => [c.name, !!c.extras?.defaultCamera]),
      [
        ['wide camera', false],
        ['close camera', true],
      ],
    );
  }
  const plain = await exportFBX({ nodes: [camera('wide')] }, { ascii: true });
  assert.doesNotMatch(new TextDecoder().decode(plain.fbx), /DefaultCamera/);
  await assert.rejects(exportFBX({ nodes: [camera('a', true), camera('b', true)] }), /one default camera/);
  await assert.rejects(exportFBX({ nodes: [camera('a', true), camera('a')] }), /one default camera/);
  // Cameras that share the default's name and flag, as an imported file's do, name the same default.
  await exportFBX({ nodes: [camera('a', true), camera('a', true)] });
});
