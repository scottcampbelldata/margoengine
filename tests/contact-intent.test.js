// tools/shot/contact-intent.mjs: baked contact points become intent with the binary chunk byte for byte unchanged;
// receiver lists fold, rows lose their points, joints are written from data, and a joint that names no node or an
// animated part with no joint is a problem; a file it cannot read fails (exit 2), never converts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { convertContactPoints, convertFile, writeGLB } from '../tools/shot/contact-intent.mjs';

const doc = () => ({
  asset: { version: '2.0' },
  nodes: [
    {
      name: 'Body',
      extras: {
        'margo:collider': 'mesh',
        'margo:contact': 'supported',
        'margo:contactTarget': ['BogieF', 'BogieF', 'BogieR'],
        'margo:contactPoints': [0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 0, 2, 0, 0, 0, -1, 0],
      },
    },
    {
      name: 'Window',
      extras: {
        'margo:collider': 'mesh',
        'margo:contact': 'attached',
        'margo:contactTarget': 'Body',
        'margo:contactPoints': [0, 0, 0, 1, 0, 0],
      },
    },
    {
      name: 'Bench',
      extras: {
        'margo:collider': 'mesh',
        'margo:contact': 'attached',
        margo: {
          contact: {
            instances: [
              {
                instance: 0,
                properties: {
                  'margo:contact': 'attached',
                  'margo:contactTarget': 'Floor',
                  'margo:contactPoints': [0, 0, 0, 0, -1, 0],
                },
              },
              {
                instance: 1,
                properties: {
                  'margo:contact': 'attached',
                  'margo:contactTarget': 'Floor',
                  'margo:contactPoints': [1, 0, 0, 0, -1, 0],
                },
              },
            ],
          },
        },
      },
    },
    {
      name: 'Door',
      extras: {
        'margo:collider': 'mesh',
        'margo:contact': 'attached',
        'margo:contactTarget': 'Body',
        'margo:contactPoints': [0, 0, 0, 1, 0, 0],
      },
    },
    {
      name: 'Wheel',
      extras: {
        'margo:collider': 'mesh',
        'margo:contact': 'rolling',
        'margo:contactSurface': 'rail',
        'margo:treads': [0, 0, 0, 0.4],
      },
    },
  ],
});
const bin = Uint8Array.from({ length: 64 }, (_, i) => (i * 37) & 255);
const glb = (json) => writeGLB(json, Uint8Array.from([64, 0, 0, 0, 0x42, 0x49, 0x4e, 0x00, ...bin]));
const parse = (bytes) =>
  JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true))),
  );

test('baked points become intent; the binary chunk is byte-identical; joints come from data', () => {
  const input = glb(doc());
  const { bytes, report } = convertFile(input, {
    Window: { joint: 'slide', axis: 1, range: [-0.45, 0], guide: 'Body' },
  });
  assert.deepEqual(report, { nodes: 3, rows: 2, joints: 1, cloth: 0, driven: 0, attached: [], held: [], problems: [] });
  const tail = (b) => b.subarray(20 + new DataView(b.buffer, b.byteOffset).getUint32(12, true));
  assert.deepEqual(tail(bytes), tail(input));
  const out = parse(bytes).nodes;
  assert.deepEqual(out[0].extras['margo:contactTarget'], ['BogieF', 'BogieR']);
  assert.equal(out[0].extras['margo:contactPoints'], undefined);
  assert.deepEqual(out[1].extras, {
    'margo:collider': 'mesh',
    'margo:contact': 'attached',
    'margo:contactTarget': 'Body',
    'margo:joint': 'slide',
    'margo:jointAxis': 1,
    'margo:jointRange': [-0.45, 0],
    'margo:jointGuide': 'Body',
  });
  assert.deepEqual(
    out[2].extras.margo.contact.instances.map((r) => r.properties),
    [0, 1].map(() => ({ 'margo:contact': 'attached', 'margo:contactTarget': 'Floor' })),
  );
  assert.deepEqual(out[4].extras, doc().nodes[4].extras);
});

test('known defects: a joint naming no node, a bad joint, an animated part with no joint; an unreadable file fails', () => {
  const animated = { ...doc(), animations: [{ channels: [{ target: { node: 3, path: 'translation' } }] }] };
  const { report } = convertFile(glb(animated), {
    Nowhere: { joint: 'slide', range: [0, 1] },
    Body: { joint: 'twist', range: [0, 1] },
  });
  assert.deepEqual(report.problems, [
    'joint for Nowhere: no node of that name',
    'joint for Body: needs joint slide or hinge, axis 0 to 2 and a range [min, max]',
    'Door: animated, but no joint can be inferred; add it to the joints file',
  ]);
  assert.throws(() => convertFile(new Uint8Array(24)), /Not a glTF 2.0 GLB/);
  const run = spawnSync(process.execPath, ['tools/shot/contact-intent.mjs', 'no-such-file.glb', 'out.glb'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /cannot run/);
});

test("the builder's margo:moving and margo:cloth markers become joints, cloth, driven or held parts by the parts file", () => {
  const tagged = (name, extra = {}) => ({
    name,
    extras: { 'margo:collider': 'mesh', 'margo:contact': 'attached', 'margo:contactTarget': 'Body', ...extra },
  });
  const json = {
    asset: { version: '2.0' },
    accessors: [{ min: [-0.3, 0, -0.03], max: [0.3, 1.98, 0.03] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      { name: 'CarA_Door1', children: [1], extras: { 'margo:moving': 1 } },
      {
        ...tagged('CarA_Door1_geo'),
        mesh: 0,
        extras: {
          ...tagged('').extras,
          margo: { contact: { mode: 'attached', targets: [{ node: 'Body' }], points: [0, 0, 0, 0, -1, 0] } },
        },
      },
      { name: 'CarA_Curtain1', children: [3], extras: { 'margo:moving': 1, 'margo:cloth': 1 } },
      tagged('CarA_Curtain1_geo'),
      { name: 'CarA_Bogie_F', children: [5], extras: { 'margo:moving': 1 } },
      tagged('CarA_Bogie_F_geo'),
      { name: 'CarA_EntryDoor', children: [7], extras: { 'margo:moving': 1 } },
      tagged('CarA_EntryDoor_geo'),
      { name: 'CarA_Lamp', children: [9], extras: { 'margo:moving': 1 } },
      tagged('CarA_Lamp_geo'),
    ],
  };
  const parts = {
    '/_Door\\d+$/': { joint: 'slide', axis: 0, range: ['-size', 0] },
    '/_Curtain\\d+$/': { cloth: 'woolGabardine' },
    '/_Bogie_[FR]$/': { driven: 'rail' },
    CarA_EntryDoor: { hold: 'KB-HINGE-PIVOT1' },
  };
  const { bytes, report } = convertFile(glb(json), parts, false, ['woolGabardine']);
  assert.deepEqual(report.problems, ['CarA_Lamp: a moving or cloth part with no entry in the parts file']);
  assert.deepEqual(
    [report.joints, report.cloth, report.driven, report.held],
    [1, 1, 1, ['CarA_EntryDoor (KB-HINGE-PIVOT1)']],
  );
  const out = parse(bytes).nodes;
  assert.ok(
    out.every((n) => n.extras?.['margo:moving'] === undefined && n.extras?.['margo:cloth'] !== 1),
    'no builder marker is left',
  );
  assert.deepEqual(out[1].extras['margo:jointRange'], [-0.6, 0]);
  assert.equal(out[1].extras.margo, undefined, "the exporter's resolved points are dropped");
  assert.equal(out[3].extras['margo:cloth'], 'woolGabardine');
  // A fabric the engine does not have, and two patterns for one part, are problems.
  const bad = convertFile(glb(json), { ...parts, '/_Curtain/': { cloth: 'velvet' }, CarA_Lamp: { hold: 'x' } }, false, [
    'woolGabardine',
  ]).report.problems;
  assert.deepEqual(bad, [
    'CarA_Curtain1: matches /_Curtain\\d+$/ and /_Curtain/ in the parts file; make one pattern specific',
  ]);
});

test('a supported part whose baked directions do not bear down (held sideways) becomes attached, judged at its world pose', () => {
  // The Last Train bench frames and back cushions (baked toward the bench sideways), the bogie frames (toward their
  // axlebox guides) and wall-table linen were marked supported, so the engine's gravity cast found no point on them
  // (audit 89fc4bfc, 234 misses). Each instance row is judged at its own rotation, read from the binary chunk.
  const s = Math.SQRT1_2,
    rotations = new Float32Array([0, 0, 0, 1, -s, 0, 0, s]);
  const side = (extra = {}) => ({
    'margo:collider': 'mesh',
    'margo:contact': 'supported',
    'margo:contactTarget': 'Walnut',
    'margo:contactPoints': [0, 0, 0, 0, 0, -1],
    ...extra,
  });
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 32 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 32 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: 'VEC4' }],
    nodes: [
      { name: 'Frame', extras: side() },
      { name: 'Seat', extras: side({ 'margo:contactPoints': [0, 0, 0, 0, -1, 0] }) },
      // Turned -90 degrees about X, its local -Z is world down: it bears.
      { name: 'Turned', rotation: [-s, 0, 0, s], extras: side() },
      {
        name: 'Bench',
        extensions: { EXT_mesh_gpu_instancing: { attributes: { ROTATION: 0 } } },
        extras: {
          ...side(),
          margo: {
            contact: {
              instances: [
                { instance: 0, properties: side() },
                { instance: 1, properties: side() },
              ],
            },
          },
        },
      },
    ],
  };
  const data = new Uint8Array(rotations.buffer);
  const chunk = new Uint8Array(8 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length, true);
  new DataView(chunk.buffer).setUint32(4, 0x004e4942, true);
  chunk.set(data, 8);
  const { bytes, report } = convertFile(writeGLB(json, chunk), {});
  assert.deepEqual(report.attached, ['Frame', 'Bench instance 0']);
  // One instanced object has one mode (the loader refuses rows of two): its row held sideways beside a row that bears
  // down is a problem naming the row, reported once (KB review C3).
  assert.deepEqual(report.problems, [
    'Bench: instance rows 0 are held sideways while the others bear down; one instanced object has one mode, so move those rows to an object of their own (attached)',
  ]);
  const out = parse(bytes).nodes;
  assert.deepEqual(
    out.map((n) => n.extras['margo:contact']),
    ['attached', 'supported', 'supported', 'supported'],
  );
  assert.deepEqual(
    out[3].extras.margo.contact.instances.map((r) => r.properties['margo:contact']),
    ['attached', 'supported'],
  );
  // The same with the tags on the object alone, no rows of its own: it was left supported with no problem.
  const bare = structuredClone(json);
  delete bare.nodes[3].extras.margo;
  const { report: plain } = convertFile(writeGLB(bare, chunk), {});
  assert.deepEqual(plain.attached, ['Frame']);
  assert.deepEqual(plain.problems, [
    'Bench: instance rows 0 are held sideways while the others bear down; one instanced object has one mode, so move those rows to an object of their own (attached)',
  ]);
  // A row past the rotation accessor's count is not read from the bytes after it (C4): a problem, never a guess.
  const past = structuredClone(json);
  past.nodes[3].extras.margo.contact.instances[1].instance = 5;
  // Another attribute's 96 bytes follow the rotations in the same buffer, as in an interleaved or packed view.
  past.buffers[0].byteLength = past.bufferViews[0].byteLength = 128;
  const long = new Uint8Array(8 + 128);
  new DataView(long.buffer).setUint32(0, 128, true);
  new DataView(long.buffer).setUint32(4, 0x004e4942, true);
  long.set(data, 8);
  long.set(new Uint8Array(new Float32Array(24).fill(0.5).buffer), 8 + 32);
  const { report: over } = convertFile(writeGLB(past, long), {});
  assert.ok(
    over.problems.some((p) => /Bench instance 5: its instance rotation cannot be read/.test(p)),
    over.problems.join('; '),
  );
  // An instanced row whose rotation cannot be read is a problem, never a guess.
  const { report: unread } = convertFile(writeGLB(json, Uint8Array.from([64, 0, 0, 0, 0x42, 0x49, 0x4e, 0x00])), {});
  assert.ok(
    unread.problems.some((p) => /Bench: its instance rotation cannot be read/.test(p)),
    unread.problems.join('; '),
  );
});

test('receivers that lead back to the part (a glass held by its own wine) are a problem; a chain to an anchor is not', () => {
  const tag = (target, instance) => ({
    'margo:contact': 'attached',
    'margo:contactTarget': target,
    ...(instance === undefined ? {} : { 'margo:contactTargetInstance': instance }),
  });
  const rows = (name, other) => ({
    name,
    extras: {
      margo: {
        contact: {
          instances: [
            { instance: 0, properties: tag('Table') },
            { instance: 1, properties: tag(other, 1) },
          ],
        },
      },
    },
  });
  const loops = {
    nodes: [
      rows('Glass', 'Wine'),
      rows('Wine', 'Glass'),
      { name: 'Table', extras: { 'margo:contact': 'fixed' } },
      { name: 'A', extras: tag('B') },
      { name: 'B', extras: tag('C') },
      { name: 'C', extras: tag('A') },
      { name: 'D', extras: tag('A') },
    ],
  };
  assert.deepEqual(convertContactPoints(loops).problems, [
    'Glass instance 1 -> Wine instance 1 -> Glass instance 1: each is held by the next, so nothing holds them; give one a receiver outside the loop',
    'A -> B -> C -> A: each is held by the next, so nothing holds them; give one a receiver outside the loop',
  ]);
  const chain = {
    nodes: [
      { name: 'Wine', extras: tag('Glass') },
      { name: 'Glass', extras: tag('Table') },
      { name: 'Table', extras: { 'margo:contact': 'fixed' } },
    ],
  };
  assert.deepEqual(convertContactPoints(chain).problems, []);
  // C1: the builder's per-point receiver lists (one entry a point) are judged once folded, so the loop is still found;
  // and a part on two receivers rests when one of them does.
  const points = (target) => ({
    'margo:contact': 'attached',
    'margo:contactTarget': [target, target],
    'margo:contactPoints': [0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 0],
  });
  assert.deepEqual(convertContactPoints({ nodes: [{ name: 'Glass', extras: points('Wine') }, { name: 'Wine', extras: points('Glass') }] }).problems, [
    'Glass -> Wine -> Glass: each is held by the next, so nothing holds them; give one a receiver outside the loop',
  ]);
  const two = {
    nodes: [
      { name: 'Glass', extras: { ...points('Wine'), 'margo:contactTarget': ['Wine', 'Table'] } },
      { name: 'Wine', extras: points('Glass') },
      { name: 'Table', extras: { 'margo:contact': 'fixed' } },
    ],
  };
  assert.deepEqual(convertContactPoints(two).problems, []);
  // C2: a receiver named without an instance is every row of an instanced object, so a loop through it is found.
  const shelf = {
    nodes: [
      rows('Bottle', 'Shelf'),
      { name: 'Shelf', extras: tag('Bottle') },
      { name: 'Table', extras: { 'margo:contact': 'fixed' } },
    ],
  };
  for (const row of shelf.nodes[0].extras.margo.contact.instances) row.properties = tag('Shelf');
  assert.deepEqual(convertContactPoints(shelf).problems, [
    'Bottle instance 0 -> Shelf -> Bottle instance 0: each is held by the next, so nothing holds them; give one a receiver outside the loop',
  ]);
});
