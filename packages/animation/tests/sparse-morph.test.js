// Morph deltas stay sparse from file to GPU (morph-table.ts). A Character Creator head (395 targets over 230,909
// vertices) needed 4.4 GB of dense deltas, past every device's storage-binding limit, and could not be animated. The
// table holds only the vertices a target moves, by vertex in target order; walking it as the shader does gives the
// same float32 sums as the dense walk over every target, and the CPU pose (synchronous raycasts) reads the same table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Animation } from '../dist/index.js';
import { GLTFAsset } from '../../gltf/dist/pbr.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { posedVertices } from '../../shared/pose-source.js';

const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;

/** A morph-only primitive of `count` vertices: sparse and dense targets, position and normal rows that differ. */
function fixture(count, targets, tangent) {
  const buffers = [],
    bufferViews = [],
    accessors = [],
    dense = [];
  const view = (data) => (
    buffers.push(data),
    bufferViews.push({
      buffer: buffers.length - 1,
      byteLength: data.byteLength,
    }) - 1
  );
  const add = (values) => {
    accessors.push({
      bufferView: view(values),
      componentType: 5126,
      count: values.length / 3,
      type: 'VEC3',
    });
    return accessors.length - 1;
  };
  const sparse = (rows) => {
    const values = Float32Array.from({ length: rows.length * 3 }, random),
      full = new Float32Array(count * 3);
    rows.forEach((row, i) => full.set(values.subarray(i * 3, i * 3 + 3), row * 3));
    accessors.push({
      componentType: 5126,
      count,
      type: 'VEC3',
      sparse: {
        count: rows.length,
        indices: {
          bufferView: view(Uint32Array.from(rows)),
          componentType: 5125,
        },
        values: { bufferView: view(values) },
      },
    });
    return { id: accessors.length - 1, full };
  };
  const pick = () =>
    [...new Set(Array.from({ length: 1 + (count >> 3) }, () => Math.floor((random() * 0.5 + 0.5) * count)))].sort(
      (a, b) => a - b,
    );
  const position = add(Float32Array.from({ length: count * 3 }, () => random() + 3)),
    normal = add(Float32Array.from({ length: count * 3 }, (_, i) => (i % 3 === 2 ? 1 : 0)));
  const list = [];
  for (let t = 0; t < targets; t++) {
    const p = t === 3 ? undefined : sparse(pick()),
      n = sparse(pick()),
      entry = { POSITION: p?.id, NORMAL: n.id },
      d = { position: p?.full ?? new Float32Array(count * 3), normal: n.full };
    if (t === 3) {
      // A dense target with zero rows, read whole and its zero rows dropped.
      const full = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 5) full.set([random(), random(), random()], i * 3);
      entry.POSITION = add(full);
      d.position = full;
    }
    if (tangent && t % 2) {
      const g = sparse(pick());
      entry.TANGENT = g.id;
      d.tangent = g.full;
    }
    list.push(entry);
    dense.push(d);
  }
  const doc = {
    asset: { version: '2.0' },
    buffers: buffers.map((data) => ({ byteLength: data.byteLength })),
    bufferViews,
    accessors,
    meshes: [
      {
        primitives: [{ attributes: { POSITION: position, NORMAL: normal }, targets: list }],
      },
    ],
    nodes: [{ mesh: 0 }],
  };
  return { doc, buffers, dense };
}

function attach(fx, count, targets) {
  const h = optionalGPU(),
    asset = new GLTFAsset(fx.doc, fx.buffers),
    positions = asset.accessor(0, 'VEC3'),
    vertices = new Float32Array(count * 20);
  for (let i = 0; i < count; i++) {
    vertices.set(positions.subarray(i * 3, i * 3 + 3), i * 20);
    vertices.set([0, 0, 1], i * 20 + 4);
    vertices.set([1, 0, 0, 1], i * 20 + 8);
  }
  h.engine.store.transforms = Object.fromEntries(
    ['x', 'y', 'z', 'qx', 'qy', 'qz', 'qw', 'sx', 'sy', 'sz'].map((name) => [
      name,
      new Float32Array(1).fill(['qw', 'sx', 'sy', 'sz'].includes(name) ? 1 : 0),
    ]),
  );
  const node = { id: 0, engine: h.engine, matrix: identity(), check() {} },
    weights = Float32Array.from({ length: targets }, random),
    primitive = {
      definition: fx.doc.meshes[0].primitives[0],
      nodeIndex: 0,
      node,
      vertices,
      weights,
    };
  const animation = new Animation({
    name: 'sparse',
    root: node,
    nodes: [node],
    primitives: [primitive],
    asset,
    onDispose: () => () => {},
  });
  h.engine.use(animation);
  return { h, animation, primitive, weights };
}

for (const tangent of [false, true])
  test(`a sparse morph table sums as the dense deltas do, ${tangent ? 'with' : 'without'} tangent targets`, () => {
    const count = 150,
      targets = 9,
      fx = fixture(count, targets, tangent),
      { animation, primitive, weights } = attach(fx, count, targets);
    try {
      const slot = animation.resources[0].slot,
        stride = tangent ? 12 : 8,
        words = new Uint32Array(
          slot.page.morphs.buffer.data,
          slot.morphs.range.offset * 16,
          slot.morphs.range.size * 4,
        ),
        floats = new Float32Array(words.buffer, words.byteOffset, words.length),
        header = Math.ceil((count + 1) / 4) * 4;
      assert.equal(slot.morphStride, stride);
      // Only (vertex, target) pairs some attribute of the target moves are stored.
      let moved = 0;
      for (const d of fx.dense)
        for (let i = 0; i < count; i++)
          if (['position', 'normal', 'tangent'].some((k) => d[k]?.subarray(i * 3, i * 3 + 3).some((x) => x !== 0)))
            moved++;
      assert.equal(words[count], moved);
      assert.ok(moved < count * targets * 0.5, 'sparse: ' + moved + ' of ' + count * targets);
      assert.equal(words.length, header + moved * stride);
      // The shader's walk (float32: each product and sum rounded) against the dense walk over every target.
      const f = Math.fround,
        mismatches = [];
      for (let i = 0; i < count; i++) {
        const bind = primitive.vertices.subarray(i * 20, i * 20 + 12),
          sparse = Array.from(bind),
          full = Array.from(bind);
        for (let e = words[i]; e < words[i + 1]; e++) {
          const at = header + e * stride,
            w = f(weights[words[at + 3]]);
          for (let k = 0; k < stride / 4; k++)
            for (let c = 0; c < 3; c++) sparse[k * 4 + c] = f(sparse[k * 4 + c] + f(floats[at + k * 4 + c] * w));
        }
        fx.dense.forEach((d, t) =>
          ['position', 'normal', 'tangent'].forEach((name, k) => {
            for (let c = 0; c < 3; c++)
              full[k * 4 + c] = f(full[k * 4 + c] + f(f(d[name]?.[i * 3 + c] ?? 0) * f(weights[t])));
          }),
        );
        if (sparse.some((x, j) => !Object.is(x, full[j]))) mismatches.push(i);
      }
      assert.deepEqual(mismatches, [], 'vertices whose sparse sum differs from the dense one');
      // The CPU pose reads the same table: positions and normals as the dense sum in double precision.
      const pose = posedVertices(primitive);
      for (let i = 0; i < count; i++) {
        const expected = [0, 1, 2, 4, 5, 6].map((j) => {
          let x = primitive.vertices[i * 20 + j];
          fx.dense.forEach((d, t) => (x += (d[j < 4 ? 'position' : 'normal'][i * 3 + (j % 4)] ?? 0) * weights[t]));
          return x;
        });
        const got = [0, 1, 2, 4, 5, 6].map((j) => pose.vertices[i * 20 + j]),
          length = Math.hypot(...expected.slice(3));
        for (let c = 0; c < 3; c++) assert.ok(Math.abs(got[c] - expected[c]) < 1e-5, `vertex ${i} position`);
        for (let c = 3; c < 6; c++) assert.ok(Math.abs(got[c] - expected[c] / length) < 1e-5, `vertex ${i} normal`);
      }
    } finally {
      animation.dispose();
    }
  });
