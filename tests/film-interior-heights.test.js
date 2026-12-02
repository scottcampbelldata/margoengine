// KB-TRAIN-DOORHEIGHT1: Last Train's carriages had door leaves 1.48 to 1.66 m and racks 1.57 m over a 1.05 m floor,
// under the walker's 1.61 m eye. tools/shot/interior-heights.mjs measures a model's doors and racks over each
// vehicle's floor; these cases fail without it (or with a check that measures in world space, ignores rotations or
// instance transforms, or reads the binary chunk at the wrong offset).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  checkModel,
  floorsOf,
  interiorHeightFaults,
  interiorHeights,
  MIN_DOORWAY,
  MIN_RACK,
  openGlb,
} from '../tools/shot/interior-heights.mjs';

const half = Math.SQRT1_2;
/** A carriage on a 2 m bank (its node raised and turned): a sliding door leaf turned 90 degrees about y with its mesh
 * on a child `_geo` node, and a rack bracket instanced twice (top at the instance's origin). */
function carriage({ door = 1.98, racks = [2.97, 2.97], floor = 1.05 } = {}) {
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Train', children: [1] },
      {
        name: 'CarA',
        translation: [0, 2, -33],
        rotation: [0, half, 0, half],
        children: [2, 4],
      },
      {
        name: 'CarA_CompartmentDoor1',
        translation: [0.575, floor, 6.3],
        rotation: [0, half, 0, half],
        children: [3],
      },
      { name: 'CarA_CompartmentDoor1_geo', mesh: 0 },
      {
        name: 'CarA_bracket_brass',
        mesh: 1,
        extensions: {
          EXT_mesh_gpu_instancing: {
            attributes: { TRANSLATION: 2, ROTATION: 3 },
          },
        },
      },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }, { primitives: [{ attributes: { POSITION: 1 } }] }],
    accessors: [
      {
        componentType: 5126,
        count: 8,
        type: 'VEC3',
        min: [-0.32, 0, -0.02],
        max: [0.32, door, 0.02],
      },
      {
        componentType: 5126,
        count: 8,
        type: 'VEC3',
        min: [-0.03, -0.26, -0.01],
        max: [0.03, 0, 0.33],
      },
      {
        componentType: 5126,
        count: racks.length,
        type: 'VEC3',
        bufferView: 0,
        byteOffset: 4,
      },
      { componentType: 5126, count: racks.length, type: 'VEC4', bufferView: 1 },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 8,
        byteLength: 4 + racks.length * 16,
        byteStride: 16,
      },
      {
        buffer: 0,
        byteOffset: 8 + 4 + racks.length * 16,
        byteLength: racks.length * 16,
      },
    ],
  };
  // 8 bytes before the views, translations at a 16-byte stride after 4 bytes of padding; every other bracket turned to
  // face the opposite wall
  const floats = [
    0,
    0,
    0,
    ...racks.flatMap((y, i) => [-0.5, y, 0.4 * i, 0]),
    ...racks.flatMap((_, i) => (i % 2 ? [0, 1, 0, 0] : [0, 0, 0, 1])),
  ];
  return { json, bin: Float32Array.from(floats) };
}

const floats = (bin, json) => (index) => {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const width = accessor.type === 'VEC3' ? 3 : 4;
  const stride = (view.byteStride ?? width * 4) / 4;
  const start = ((view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)) / 4;
  return Float32Array.from(
    { length: accessor.count * width },
    (_, k) => bin[start + Math.floor(k / width) * stride + (k % width)],
  );
};

test('doors and racks are measured over the vehicle floor in the vehicle frame', () => {
  const { json, bin } = carriage();
  const heights = interiorHeights(json, floats(bin, json), {
    floors: { CarA: 1.05 },
  });
  assert.deepEqual(
    heights.map((h) => [h.kind, h.node]),
    [
      ['door', 'CarA_CompartmentDoor1'],
      ['rack', 'CarA_bracket_brass'],
    ],
  );
  assert.ok(Math.abs(heights[0].height - 1.98) < 1e-9, `door ${heights[0].height}`);
  assert.ok(Math.abs(heights[1].height - 1.92) < 1e-6, `rack ${heights[1].height}`);
  assert.deepEqual(interiorHeightFaults(heights), []);
});

test('the carriage as preview-02 had it fails: 1.66 m door leaves and racks at 1.57 m', () => {
  const { json, bin } = carriage({ door: 1.66, racks: [2.97, 2.62] });
  const faults = interiorHeightFaults(interiorHeights(json, floats(bin, json), { floors: { CarA: 1.05 } }));
  assert.equal(faults.length, 2);
  assert.match(faults[0], /CarA: door CarA_CompartmentDoor1 stands 1\.660 m over the floor, under 1\.85 m/);
  assert.match(faults[1], /CarA: rack CarA_bracket_brass stands 1\.570 m over the floor, under 1\.80 m/);
  assert.equal(MIN_DOORWAY, 1.85);
  assert.equal(MIN_RACK, 1.8);
});

test('a vehicle with no floor given is not measured', () => {
  const { json, bin } = carriage({ door: 1.0 });
  assert.deepEqual(interiorHeights(json, floats(bin, json), { floors: { CarB: 1.05 } }), []);
});

test('a GLB file is read in place: JSON chunk, strided accessors in the BIN chunk, and the consist floors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interior-heights-'));
  try {
    const { json, bin } = carriage({ door: 1.7, racks: [2.97, 2.97, 2.9] });
    json.buffers = [{ byteLength: bin.byteLength }];
    let text = Buffer.from(JSON.stringify(json));
    text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
    const data = Buffer.from(bin.buffer);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + text.length + 8 + data.length, 8);
    const chunk = (type, body) => {
      const h = Buffer.alloc(8);
      h.writeUInt32LE(body.length, 0);
      h.writeUInt32LE(type, 4);
      return Buffer.concat([h, body]);
    };
    writeFileSync(join(dir, 'car.glb'), Buffer.concat([header, chunk(0x4e4f534a, text), chunk(0x004e4942, data)]));
    writeFileSync(
      join(dir, 'consist.json'),
      JSON.stringify({
        vehicles: [{ node: 'Loco' }, { node: 'CarA', floor_y: 1.05 }],
      }),
    );
    const glb = openGlb(join(dir, 'car.glb'));
    assert.deepEqual(
      [...glb.floats(2)].map((v) => +v.toFixed(3)),
      [-0.5, 2.97, 0, -0.5, 2.97, 0.4, -0.5, 2.9, 0.8],
    );
    glb.close();
    const { faults, lowest } = checkModel(join(dir, 'car.glb'), join(dir, 'consist.json'));
    assert.deepEqual(
      lowest.map((h) => [h.kind, +h.height.toFixed(3)]),
      [
        ['door', 1.7],
        ['rack', 1.85],
      ],
    );
    assert.equal(faults.length, 1);
    assert.match(faults[0], /door CarA_CompartmentDoor1 stands 1\.700 m/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('any model with floors: a storey of a house, its own limits and patterns, from a { floors } file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interior-heights-house-'));
  try {
    const { json, bin } = carriage({ door: 1.9, racks: [2.6, 2.6] });
    json.nodes[1].name = 'House_Storey1';
    json.nodes[2].name = 'House_Storey1_DoorHall';
    json.nodes[3].name = 'House_Storey1_DoorHall_geo';
    json.nodes[4].name = 'House_Storey1_Shelf';
    const heights = interiorHeights(json, floats(bin, json), { floors: { House_Storey1: 1.05 } });
    assert.deepEqual(
      heights.map((h) => [h.kind, h.node, +h.height.toFixed(3)]),
      [
        ['door', 'House_Storey1_DoorHall', 1.9],
        ['rack', 'House_Storey1_Shelf', 1.55],
      ],
    );
    assert.equal(
      interiorHeightFaults(heights, { doorway: 2.0, rack: 1.5 }).length,
      1,
      'a 2.0 m doorway rule fails the door',
    );
    assert.deepEqual(floorsOf({ floors: { House_Storey1: 1.05, Bad: 'x' } }), { House_Storey1: 1.05 });
    assert.deepEqual(floorsOf({ vehicles: [{ node: 'CarA', floor_y: 1.05 }, { node: 'Loco' }] }), { CarA: 1.05 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
