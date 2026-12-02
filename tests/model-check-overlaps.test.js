// tools/shot/interior-heights.mjs glazingCovered and fittingClashes: a fitting hung over glass (Last Train's corridor
// route map over a fixed light, KB-TRAIN-ROUTEMAP1) and a fitting run into another (its coat hooks on the rack
// brackets' tips) were found only by eye. The model check now finds both in any model with parts, from its triangles
// and node bounds; these cases fail without it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fittingClashes, glazingCovered } from '../tools/shot/interior-heights.mjs';

/** A room as glTF JSON with its arrays: a window pane, a print over it, a print on plain wall, a lamp globe, and
 * instanced hooks and brackets. `reader` serves accessors from the arrays. */
function room({ printZ = 0.03, hookX = [0.2, 1.4] } = {}) {
  const arrays = [];
  const add = (data, type) => (
    arrays.push(data),
    {
      componentType: data instanceof Float32Array ? 5126 : 5125,
      count: data.length / (type === 'VEC3' ? 3 : type === 'VEC4' ? 4 : 1),
      type,
    }
  );
  const quad = (x0, x1, y0, y1, z) => new Float32Array([x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z]);
  const box = (h) =>
    new Float32Array([-h, -h, -h, h, -h, -h, h, h, -h, -h, h, -h, -h, -h, h, h, -h, h, h, h, h, -h, h, h]);
  const quadIndices = () => new Uint32Array([0, 1, 2, 0, 2, 3]);
  const accessors = [
    add(quad(-1, 1, 1, 2, 0), 'VEC3'), // 0 window pane
    add(quadIndices(), 'SCALAR'), // 1
    add(quad(-0.3, 0.3, 1.3, 1.7, printZ), 'VEC3'), // 2 print over the pane (or not)
    add(quad(3, 3.6, 1.3, 1.7, 0.03), 'VEC3'), // 3 print on plain wall
    add(quad(-0.1, 0.1, 1.4, 1.6, 0.02), 'VEC3'), // 4 lamp globe in front of the pane
    add(box(0.05), 'VEC3'), // 5 hook
    add(box(0.05), 'VEC3'), // 6 bracket
    add(new Float32Array(hookX.flatMap((x) => [x, 2, 0.05])), 'VEC3'), // 7 hook instances
    add(new Float32Array([0.25, 2, 0.05, 2.5, 2, 0.05]), 'VEC3'), // 8 bracket instances
  ];
  for (const [i, k] of [
    [5, 0.05],
    [6, 0.05],
  ])
    Object.assign(accessors[i], { min: [-k, -k, -k], max: [k, k, k] });
  const json = {
    nodes: [
      { name: 'Room', translation: [10, 0, 0], rotation: [0, 0.6, 0, 0.8], children: [1, 2, 3] },
      { name: 'Room_Body', mesh: 0 },
      { name: 'Room_hook', mesh: 1, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 7 } } } },
      { name: 'Room_bracket', mesh: 2, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 8 } } } },
    ],
    materials: [{ name: 'glass' }, { name: 'prints' }, { name: 'lamp_glass' }, { name: 'brass' }],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0 }, indices: 1, material: 0 },
          { attributes: { POSITION: 2 }, indices: 1, material: 1 },
          { attributes: { POSITION: 3 }, indices: 1, material: 1 },
          { attributes: { POSITION: 4 }, indices: 1, material: 2 },
        ],
      },
      { primitives: [{ attributes: { POSITION: 5 }, material: 3 }] },
      { primitives: [{ attributes: { POSITION: 6 }, material: 3 }] },
    ],
    accessors,
  };
  const reader = { floats: (i) => arrays[i], ints: (i) => arrays[i] };
  return { json, reader };
}

test('a print hung over a window pane is found, in the part frame, and one on plain wall is not', () => {
  const { json, reader } = room();
  const covered = glazingCovered(json, reader, { parts: ['Room'] });
  assert.equal(covered.length, 1);
  assert.equal(covered[0].material, 'prints');
  assert.equal(covered[0].triangles, 2);
  assert.ok(covered[0].at[0] > -0.3 && covered[0].at[0] < 0.3, 'located in the room, not the world');
  const off = room({ printZ: 0.2 });
  assert.deepEqual(glazingCovered(off.json, off.reader, { parts: ['Room'] }), [], '20 cm off the glass: not covering');
  assert.deepEqual(glazingCovered(json, reader, { parts: ['Room'], depth: 0.01 }), [], 'depth is an option');
});

test('a lamp globe is not glazing, and a model without the part checks nothing', () => {
  const { json, reader } = room({ printZ: 0.2 });
  json.materials[1].name = 'walnut'; // no fittings: only the lamp globe stands in front of the pane
  json.materials[2].name = 'lamp_glass';
  assert.deepEqual(
    glazingCovered(json, reader, { parts: ['Room'], fittings: /lamp/ }),
    [],
    'lamp glass is itself not glazing, and it covers none',
  );
  assert.deepEqual(glazingCovered(json, reader, { parts: ['Hall'] }), []);
});

test('a hook on a bracket tip is found, copy by copy; hooks clear of brackets are not', () => {
  const { json, reader } = room();
  const clashes = fittingClashes(json, reader.floats, { parts: ['Room'] });
  assert.deepEqual(
    clashes.map((c) => [c.a, c.b]),
    [['Room_hook#0', 'Room_bracket#0']],
  );
  const clear = room({ hookX: [0.5, 1.4] });
  assert.deepEqual(fittingClashes(clear.json, clear.reader.floats, { parts: ['Room'] }), []);
  assert.equal(
    fittingClashes(json, reader.floats, { parts: ['Room'], margin: 0.2 }).length,
    1,
    'the second hook stays clear at 20 cm',
  );
});
