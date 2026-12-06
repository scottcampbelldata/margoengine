import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { joinGLB, splitGLB } from '@margoengine/exporters';
import { auditContacts, drawnTerrain, missFamilies, placement } from '../tools/shot/contact-audit.mjs';
import { tagModelContacts } from '../tools/shot/contact-tag.mjs';

/** A floor, a box on it and a box on that, as one GLB; `lift` raises the top box after tagging. */
async function stack(lift, flipTop = false) {
  const bin = new Uint8Array(228);
  new Float32Array(bin.buffer, 0, 12).set([-2, 0, -2, -2, 0, 2, 2, 0, -2, 2, 0, 2]);
  new Uint16Array(bin.buffer, 48, 6).set([0, 1, 2, 1, 3, 2]);
  new Float32Array(bin.buffer, 60, 24).set([
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    0.5,
  ]);
  new Uint16Array(bin.buffer, 156, 36).set([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      [0, 48],
      [48, 12],
      [60, 96],
      [156, 72],
    ].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-2, 0, -2], max: [2, 0, 2] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, 0, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
      { primitives: [{ attributes: { POSITION: 2 }, indices: 3 }] },
    ],
    nodes: [
      { name: 'Set', children: [1, 2, 3] },
      { name: 'Floor', mesh: 0 },
      { name: 'Base', mesh: 1 },
      flipTop
        ? { name: 'Top', mesh: 1, translation: [0, 1, 0], rotation: [0, 0, 1, 0] }
        : { name: 'Top', mesh: 1, translation: [0, 0.5, 0] },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  const tagged = splitGLB((await tagModelContacts(joinGLB({ json, bin, chunks: [] }))).bytes);
  tagged.json.nodes[3].translation[1] += lift;
  return joinGLB(tagged);
}

test('the contact audit loads a GLB on the CPU and lists every missed contact with its gap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    const seated = join(dir, 'seated.glb'),
      lifted = join(dir, 'lifted.glb');
    writeFileSync(seated, await stack(0));
    writeFileSync(lifted, await stack(0.04));
    const ok = await auditContacts([seated]);
    assert.equal(ok.surfaces, 3);
    assert.deepEqual(ok.misses, []);
    const { misses } = await auditContacts([lifted]);
    assert.ok(misses.length > 1, 'every sample of the lifted box is listed, not only the first');
    assert.ok(misses.every((m) => m.name === 'Top' && m.mode === 'supported' && Math.abs(m.gap - 0.04) < 1e-3));
    assert.match(misses[0].message, /^Missing supported contact at Top vertex \d+ .*gap 0\.0400 m/);
    assert.deepEqual(missFamilies(misses), [['Top', misses.length]]);
    await assert.rejects(auditContacts([]), /Name at least one model/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the contact audit lists parts that pass into each other, not only parts that miss their support (KB-TRACK-OVERLAP1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    const seated = join(dir, 'seated.glb'),
      sunk = join(dir, 'sunk.glb');
    writeFileSync(seated, await stack(0));
    writeFileSync(sunk, await stack(-0.1));
    assert.deepEqual((await auditContacts([seated])).overlaps, []);
    const { overlaps } = await auditContacts([sunk]);
    assert.deepEqual(
      overlaps.map((o) => [o.a, o.b].sort()),
      [['Base', 'Top']],
      'the top box sunk 0.1 m into the base is listed once',
    );
    assert.match(overlaps[0].message, /^Posed surfaces interpenetrate: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** One GLB of indexed meshes (its scene extras carry the contact model name), each node `{ name, positions, indices, extras, translation? }` with its own mesh collider. */
function glb(nodes, sceneExtras) {
  const parts = nodes.map(({ positions, indices }) => [Float32Array.from(positions), Uint16Array.from(indices)]);
  const length = parts.reduce((n, [p, i]) => n + p.byteLength + ((i.byteLength + 3) & ~3), 0);
  const bin = new Uint8Array(length),
    json = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: length }],
      bufferViews: [],
      accessors: [],
      meshes: [],
      nodes: [{ name: 'Root', children: nodes.map((_, i) => i + 1) }],
      scenes: [{ nodes: [0], ...(sceneExtras && { extras: sceneExtras }) }],
      scene: 0,
    };
  let at = 0;
  for (const [k, [p, i]] of parts.entries()) {
    bin.set(new Uint8Array(p.buffer), at);
    bin.set(new Uint8Array(i.buffer), at + p.byteLength);
    json.bufferViews.push(
      { buffer: 0, byteOffset: at, byteLength: p.byteLength },
      { buffer: 0, byteOffset: at + p.byteLength, byteLength: i.byteLength },
    );
    at += p.byteLength + ((i.byteLength + 3) & ~3);
    const min = [0, 1, 2].map((a) => Math.min(...p.filter((_, n) => n % 3 === a))),
      max = [0, 1, 2].map((a) => Math.max(...p.filter((_, n) => n % 3 === a)));
    json.accessors.push(
      { bufferView: 2 * k, componentType: 5126, count: p.length / 3, type: 'VEC3', min, max },
      { bufferView: 2 * k + 1, componentType: 5123, count: i.length, type: 'SCALAR' },
    );
    json.meshes.push({ primitives: [{ attributes: { POSITION: 2 * k }, indices: 2 * k + 1 }] });
    const { name, extras, translation } = nodes[k];
    json.nodes.push({
      name,
      mesh: k,
      extras: { 'margo:collider': 'mesh', ...extras },
      ...(translation && { translation }),
    });
  }
  return joinGLB({ json, bin, chunks: [] });
}
/** A closed box from `lo` to `hi`. */
function box(lo, hi) {
  const positions = [];
  for (let i = 0; i < 8; i++) positions.push(i & 4 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 1 ? hi[2] : lo[2]);
  return {
    positions,
    indices: [
      0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6,
    ],
  };
}

// Embedding media (packages/blender/FORMAT.md, "Embedding media"; packages/shared/embed-media.js): a part passes into
// a medium only where it declares it, to its depth; everything else that passes into another part is refused.
test('a declared embedding passes within its depth; too deep, undeclared or into a rigid part is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  // A 0.3 m bed and a post standing in it from 0.1 m: 0.2 m below the bed's top (0.1 m from its bottom).
  const on = { 'margo:contact': 'supported', 'margo:contactTarget': 'Yard' };
  const scene = async (bed, post, foot = 0.1) => {
    const file = join(dir, `scene-${Math.random().toString(36).slice(2)}.glb`);
    writeFileSync(
      file,
      glb([
        // The world anchor, away from both: each part names it as its receiver, so neither declares the other.
        {
          name: 'Yard',
          ...box([5, 0, 5], [6, 0.1, 6]),
          extras: { 'margo:contact': 'fixed' },
        },
        {
          name: 'Bed',
          ...box([-1, 0, -1], [1, 0.3, 1]),
          extras: { ...on, ...bed },
        },
        {
          name: 'Post',
          ...box([-0.05, foot, -0.05], [0.05, 2, 0.05]),
          extras: { ...on, ...post },
        },
      ]),
    );
    return (await auditContacts([file])).overlaps;
  };
  try {
    const ballast = { 'margo:medium': 'ballast' };
    // A rigid overlap: neither part says anything.
    const rigid = await scene({}, {});
    assert.equal(rigid.length, 1);
    assert.match(rigid[0].message, /^Posed surfaces interpenetrate: (Bed and Post|Post and Bed)$/);
    // Declared, within the medium's bound (0.7 m) and within the part's own (0.25 m).
    assert.deepEqual(await scene(ballast, { 'margo:embedsIn': 'ballast' }), []);
    assert.deepEqual(
      await scene(ballast, {
        'margo:embedsIn': ['ballast'],
        'margo:embedDepth': 0.25,
      }),
      [],
    );
    // Past its own depth: measured from the bed's top (0.2 m), not from its nearer bottom (0.1 m).
    const deep = await scene(ballast, {
      'margo:embedsIn': 'ballast',
      'margo:embedDepth': 0.15,
    });
    assert.equal(deep.length, 1);
    assert.equal(deep[0].medium, 'ballast');
    assert.equal(deep[0].allowed, 0.15);
    assert.ok(deep[0].depth > 0.15 && deep[0].depth <= 0.2 + 1e-4, String(deep[0].depth));
    assert.match(deep[0].message, /Post passes 0\.\d+ m into ballast Bed, deeper than its 0\.15 m/);
    // Undeclared: the bed is a medium but the post never says it passes into it.
    assert.equal((await scene(ballast, {})).length, 1);
    // Into the wrong medium, and into a rigid part: the declaration names a medium the other part is not.
    assert.equal((await scene(ballast, { 'margo:embedsIn': 'snow' })).length, 1);
    assert.equal((await scene({}, { 'margo:embedsIn': 'ballast' })).length, 1);
    // A soft medium compresses to its own small bound (upholstery 0.04 m): a frame edge 0.02 m into a cushion passes,
    // 0.1 m does not.
    const cushion = { 'margo:medium': 'upholstery' },
      frame = { 'margo:embedsIn': 'upholstery' };
    assert.deepEqual(await scene(cushion, frame, 0.28), []);
    const pressed = await scene(cushion, frame, 0.2);
    assert.equal(pressed.length, 1);
    assert.equal(pressed[0].medium, 'upholstery');
    // A part's depth can never exceed its medium's bound: the load refuses it with the tag named.
    await assert.rejects(scene(ballast, { 'margo:embedsIn': 'ballast', 'margo:embedDepth': 0.8 }), /margo:embedDepth/);
    await assert.rejects(scene({ 'margo:medium': 'jelly' }, {}), /margo:medium/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the material primitives of one rigid part are one solid: never tested against each other (KB-KIT-OVERLAP1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    const on = { 'margo:contact': 'supported', 'margo:contactTarget': 'Yard' };
    const nodes = [
      {
        name: 'Yard',
        ...box([5, 0, 5], [6, 0.1, 6]),
        extras: { 'margo:contact': 'fixed' },
      },
      { name: 'Left', ...box([0, 0, 0], [1, 1, 1]), extras: on },
      { name: 'Right', ...box([0.5, 0, 0], [1.5, 1, 1]), extras: on },
    ];
    const apart = join(dir, 'apart.glb'),
      one = join(dir, 'one.glb');
    writeFileSync(apart, glb(nodes));
    // The same two crossing boxes as two primitives (a material split) of one node.
    const merged = splitGLB(glb(nodes));
    merged.json.meshes[1].primitives.push(...merged.json.meshes[2].primitives);
    merged.json.nodes.pop();
    merged.json.nodes[0].children.pop();
    writeFileSync(one, joinGLB(merged));
    const separate = await auditContacts([apart]);
    assert.deepEqual(
      separate.overlaps.map((o) => [o.a, o.b].sort()),
      [['Left', 'Right']],
    );
    assert.deepEqual((await auditContacts([one])).overlaps, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a medium defaults from the words of its material name', async () => {
  const { mediumOfMaterialName, embedOf } = await import('../packages/shared/embed-media.js');
  assert.equal(mediumOfMaterialName('Moquette_red'), 'upholstery');
  assert.equal(mediumOfMaterialName('lace.001'), 'cloth');
  assert.equal(mediumOfMaterialName('track_ballast_grey'), 'ballast');
  assert.equal(mediumOfMaterialName('walnut_worn'), undefined);
  assert.equal(mediumOfMaterialName('Sandstone'), undefined, 'a whole word only');
  const doc = {
    materials: [{ name: 'Ballast' }, { name: 'Steel' }],
    meshes: [{ primitives: [{ material: 0 }] }, { primitives: [{ material: 0 }, { material: 1 }] }],
    nodes: [{ mesh: 0 }, { mesh: 1 }, { mesh: 0, extras: { margo: { embed: { medium: 'gravel' } } } }],
  };
  assert.equal(embedOf(doc, 0).medium, 'ballast');
  assert.equal(embedOf(doc, 1).medium, undefined, 'materials that name different media name none');
  assert.equal(embedOf(doc, 2).medium, 'gravel', 'the tag wins over the material');
});

test('contact tagging writes mesh-local directions, so a turned node keeps its contacts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    // The top box is turned half a turn about Z: its local +Y faces world down, so world down is local [0, 1, 0].
    const bytes = await stack(0, true),
      file = join(dir, 'flipped.glb');
    const top = splitGLB(bytes).json.nodes[3].extras.margo.contact;
    assert.ok(
      top.samples.every(
        (sample) => sample.direction.every((v, a) => Math.abs(v - [0, 1, 0][a]) < 1e-6) && sample.vertex >= 4,
      ),
    );
    writeFileSync(file, bytes);
    assert.deepEqual((await auditContacts([file])).misses, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rolling treads are not checkable at rest until the model is placed on its track, and never pass silently', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    const line = join(dir, 'line.glb'),
      train = join(dir, 'train.glb');
    // The rail's head is at y 0 around x = 100; the train's wheel (radius 0.375, axle along x) stands at its own origin.
    writeFileSync(
      line,
      glb(
        [
          {
            name: 'Rail',
            ...box([99, -0.2, -1], [101, 0, 1]),
            extras: { 'margo:contact': 'fixed', 'margo:surface': 'rail' },
          },
        ],
        { 'margo:contactModel': 'line' },
      ),
    );
    const sides = 32,
      positions = [],
      indices = [];
    for (const x of [-0.07, 0.07])
      for (let k = 0; k < sides; k++)
        positions.push(x, 0.375 * Math.sin((2 * Math.PI * k) / sides), 0.375 * Math.cos((2 * Math.PI * k) / sides));
    positions.push(-0.07, 0, 0, 0.07, 0, 0);
    for (let k = 0; k < sides; k++) {
      const n = (k + 1) % sides;
      indices.push(k, n, sides + k, n, sides + n, sides + k, 2 * sides, n, k, 2 * sides + 1, sides + k, sides + n);
    }
    writeFileSync(
      train,
      glb(
        [
          {
            name: 'Wheelset1',
            positions,
            indices,
            translation: [0, 0.375, 0],
            extras: {
              'margo:contact': 'rolling',
              'margo:contactSurface': 'rail',
              'margo:contactTargetModel': 'line',
              'margo:treads': [0, 0, 0, 0.375],
            },
          },
        ],
        { 'margo:contactModel': 'train' },
      ),
    );
    const rest = await auditContacts([train, line]);
    assert.deepEqual(rest.misses, []);
    assert.deepEqual(
      rest.notAtRest.map((m) => m.name),
      ['Wheelset1'],
    );
    const onTrack = await auditContacts([train, line], { place: { [train]: '100,0,0,90' } });
    assert.deepEqual([onTrack.misses, onTrack.notAtRest], [[], []]);
    const off = await auditContacts([train, line], { place: { [train]: [100, 0.03, 0, 0] } });
    assert.equal(off.misses.length, 1);
    assert.match(off.misses[0].message, /Missing rolling contact on rail at Wheelset1 tread 0 \(gap 0\.03/);
    await assert.rejects(
      auditContacts([train], { place: { [line]: '0,0,0,0' } }),
      /placement names a model not audited/,
    );

    const cli = (...args) =>
      spawnSync(process.execPath, ['tools/shot/contact-audit.mjs', ...args], { encoding: 'utf8' });
    const atRest = cli(train, line);
    assert.equal(atRest.status, 3, atRest.stderr);
    assert.match(atRest.stdout, /1 rolling contact not checkable at rest/);
    assert.equal(cli(train, line, '--place', `${train}=100,0,0,0`).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a placed model turned on a curve and a grade keeps its contacts: directions turn with it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    /** A car floor, a seat on it and a plate on the seat's +z side, each contact 2.9 mm (or `plate`) off along its own direction. */
    const car = (plate) => {
      const file = join(dir, `car-${plate}.glb`),
        seat = box([-0.5, 0.0029, -0.5], [0.5, 0.5, 0.5]),
        face = box([-0.3, 0.1, 0.5 + plate], [0.3, 0.4, 0.6]);
      const points = (b, vertices, direction) =>
        vertices.flatMap((v) => [...b.positions.slice(3 * v, 3 * v + 3), ...direction]);
      writeFileSync(
        file,
        glb([
          { name: 'Floor', ...box([-1, -0.2, -1], [1, 0, 1]), extras: { 'margo:contact': 'fixed' } },
          {
            name: 'Seat',
            ...seat,
            extras: {
              'margo:contact': 'supported',
              'margo:contactTarget': 'Floor',
              'margo:contactPoints': points(seat, [0, 1, 4, 5], [0, -1, 0]),
            },
          },
          {
            name: 'Plate',
            ...face,
            extras: {
              'margo:contact': 'attached',
              'margo:contactTarget': 'Seat',
              'margo:contactPoints': points(face, [0, 2, 4, 6], [0, 0, -1]),
            },
          },
        ]),
      );
      return file;
    };
    // Yaw 120 degrees about +Y after a 2 degree pitch about +X, as a column-major 4x4 at (40, 3, -12).
    const [cy, sy, cp, sp] = [
      Math.cos((2 * Math.PI) / 3),
      Math.sin((2 * Math.PI) / 3),
      Math.cos(Math.PI / 90),
      Math.sin(Math.PI / 90),
    ];
    const turned = [cy, 0, -sy, 0, sy * sp, cp, cy * sp, 0, sy * cp, -sp, cy * cp, 0, 40, 3, -12, 1];
    const seated = car(0.0029);
    assert.deepEqual((await auditContacts([seated])).misses, []);
    assert.deepEqual((await auditContacts([seated], { place: { [seated]: turned } })).misses, []);
    assert.deepEqual((await auditContacts([seated], { place: { [seated]: '40,3,-12,30' } })).misses, []);
    const loose = car(0.006),
      { misses } = await auditContacts([loose], { place: { [loose]: turned } });
    assert.deepEqual(
      misses.map((m) => m.name),
      ['Plate', 'Plate', 'Plate', 'Plate'],
    );
    // The cast runs along the plate's posed -z, the third column of the placement turned back.
    for (const m of misses)
      assert.ok(
        m.direction.every((v, a) => Math.abs(v + turned[8 + a]) < 1e-6),
        String(m.direction),
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('terrain contacts need the film terrain: listed apart without it, met against its terrain.json grids and holes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    const rock = join(dir, 'rock.glb');
    // A tetrahedron rock whose ground-line vertex at (2, 501, 3) must be 0 to 0.5 m into the ground.
    writeFileSync(
      rock,
      glb([
        {
          name: 'Rock',
          positions: [0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2],
          indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
          translation: [2, 501, 3],
          extras: {
            'margo:contact': 'embedded',
            'margo:contactTargetModel': 'terrain',
            'margo:contactPoints': [0, 0, 0, 0, -1, 0],
          },
        },
      ]),
    );
    /** A film terrain manifest: a 1 m near grid rising 0.125 m a column from `base` metres, inside a flat 10 m mid grid at 600 m. */
    const manifest = (name, base, extra = {}) => {
      const u16 = (values) => Buffer.from(Uint16Array.from(values).buffer);
      writeFileSync(
        join(dir, name + '-near.u16'),
        u16(Array.from({ length: 25 }, (_, n) => (base - 500 + 0.125 * (n % 5)) * 16)),
      );
      writeFileSync(join(dir, name + '-mid.u16'), u16(new Array(9).fill(100 * 16)));
      const file = join(dir, name + '.json');
      writeFileSync(
        file,
        JSON.stringify({
          encoding: { format: 'little-endian u16, row-major', metres: '500 + sample / 16' },
          grids: {
            near: { file: name + '-near.u16', width: 5, height: 5, spacing: 1, origin: [0, 0], size: [4, 4] },
            mid: { file: name + '-mid.u16', width: 3, height: 3, spacing: 10, origin: [-10, -10], size: [20, 20] },
          },
          ...extra,
        }),
      );
      return file;
    };
    const none = await auditContacts([rock]);
    assert.deepEqual([none.misses, none.notAtRest.length, none.needsTerrain.map((m) => m.name)], [[], 0, ['Rock']]);
    // The near grid, finest first, gives 501.125 m at x = 2: 0.125 m above the point passes; at 500.75 m it misses.
    const seated = manifest('seated', 500.875);
    assert.deepEqual((await auditContacts([rock], { terrain: seated })).misses, []);
    const below = await auditContacts([rock], { terrain: manifest('below', 500.5) });
    assert.equal(below.misses.length, 1);
    assert.match(below.misses[0].message, /Missing embedded contact with the terrain at Rock vertex 0 \(gap 0\.25/);
    // A tunnel mouth cut around the point leaves no ground to meet.
    const holed = manifest('holed', 500.875, {
      holes: {
        polygons: [
          [
            [1.5, 2.5],
            [2.6, 2.5],
            [2.6, 3.6],
            [1.5, 3.6],
          ],
        ],
      },
    });
    assert.equal((await auditContacts([rock], { terrain: holed })).misses.length, 1);
    const strange = manifest('strange', 500.875, {
      encoding: { format: 'little-endian u16, row-major', metres: 'sample / 10' },
    });
    await assert.rejects(auditContacts([rock], { terrain: strange }), /unknown terrain encoding/);

    const cli = (...args) =>
      spawnSync(process.execPath, ['tools/shot/contact-audit.mjs', ...args], { encoding: 'utf8' });
    const without = cli(rock);
    assert.equal(without.status, 4, without.stderr);
    assert.match(without.stdout, /1 contact need the film terrain/);
    assert.equal(cli(rock, '--terrain', seated).status, 0);
    // The drawn ground beside a camera on the near grid's plane is the grid itself.
    const drawn = cli(rock, '--terrain', seated, '--camera', '2,3', '--clipmap', '0.5,64,4');
    assert.equal(drawn.status, 0, drawn.stderr);
    assert.match(drawn.stdout, /drawn ground for a camera at 2, 3/);
    assert.notEqual(cli(rock, '--terrain', seated, '--camera', '2,3').status, 0);
    assert.notEqual(
      cli(rock, '--terrain', seated, '--camera', '2,3', '--clipmap', '0.5,64,4', '--corridor', seated).status,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('terrain contacts meet the ground drawn for a camera: coarse far rings miss a line crest, its corridor band holds it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    // A 4 m wide, 3 m high embankment along z = 37 (between far ring vertices) on flat ground at 500 m, and a rock seated
    // 0.1 m into its crest.
    const survey = (x, z) => 500 + 3 * Math.max(0, 1 - Math.abs(z - 37) / 2);
    const surface = { drawnHeightAt: survey, drawnHoleAt: () => false, origin: [-64, -64] };
    const rock = join(dir, 'rock.glb');
    writeFileSync(
      rock,
      glb([
        {
          name: 'Rock',
          positions: [0, 0, 0, 0.3, 0.2, 0, 0, 0.2, 0.3, -0.2, -0.3, -0.2],
          indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
          translation: [2, 502.9, 37],
          extras: {
            'margo:contact': 'embedded',
            'margo:contactTargetModel': 'terrain',
            'margo:contactPoints': [0, 0, 0, 0, -1, 0],
          },
        },
      ]),
    );
    assert.deepEqual((await auditContacts([rock], { terrain: surface })).misses, []);
    const rings = { cell: 0.5, resolution: 64, rings: 12 };
    // Beside the camera ring 0's half-metre cells hold the crest; 3 km away the rings' cells are wider than the embankment.
    assert.deepEqual(
      (await auditContacts([rock], { terrain: drawnTerrain(surface, { camera: [0, 47], ...rings }) })).misses,
      [],
    );
    const far = await auditContacts([rock], { terrain: drawnTerrain(surface, { camera: [3000, 37], ...rings }) });
    assert.equal(far.misses.length, 1);
    assert.match(
      far.misses[0].message,
      /Missing embedded contact with the terrain at Rock vertex 0 \(no receiver within 1 m/,
    );
    const corridor = {
      centreline: [
        [-50, 500, 37],
        [50, 500, 37],
      ],
      halfWidth: 8,
    };
    const banded = drawnTerrain(surface, { camera: [3000, 37], ...rings, corridor });
    assert.ok(banded.band.contains(2, 37) && !banded.band.contains(2, 67));
    assert.deepEqual((await auditContacts([rock], { terrain: banded })).misses, []);
    assert.throws(() => drawnTerrain(surface, { camera: [0], ...rings }), /needs a camera/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a placement is a position and yaw, or a rigid 4x4', () => {
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  const yaw = placement('1,2,3,90');
  assert.ok(near(yaw.position, [1, 2, 3]) && near(yaw.quaternion, [0, Math.SQRT1_2, 0, Math.SQRT1_2]));
  // The same yaw as a column-major matrix: x maps to -z, z maps to x.
  const matrix = placement([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 2, 3, 1]);
  assert.ok(near(matrix.position, [1, 2, 3]) && near(matrix.quaternion, yaw.quaternion));
  assert.throws(() => placement([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), /rigid/);
  assert.throws(() => placement('1,2,3'), /x,y,z,yawDeg/);
});

/**
 * Two line sections, each a `_lod0` / `_lod1` group with a mast on the floor at each level, and a wire drawn only at
 * section A's level 0, hung from both sections' masts (the valley line's catenary). `named(section)` names the two masts
 * of a section: `<S>_mast` / `<S>_mast1` (levels that share no name) or `<S>_mast_lod0` / `<S>_mast_lod1` (one object's
 * levels, the `_lodN` naming a contact target follows).
 */
function sections(named) {
  const nodes = [{ name: 'Floor', ...box([-10, -0.2, -2], [10, 0, 2]), extras: { 'margo:contact': 'fixed' } }];
  const onFloor = (x) => ({
    'margo:contact': 'supported',
    'margo:contactTarget': 'Floor',
    'margo:contactPoints': [
      [-0.2, -0.2],
      [-0.2, 0.2],
      [0.2, -0.2],
      [0.2, 0.2],
    ].flatMap(([dx, dz]) => [x + dx, 0, dz, 0, -1, 0]),
  });
  for (const [section, x] of [
    ['A', -5],
    ['B', 5],
  ]) {
    const [mast0, mast1] = named(section);
    nodes.push(
      { name: section },
      { name: `${section}_lod0`, parent: section },
      { name: `${section}_lod1`, parent: section },
      { name: mast0, parent: `${section}_lod0`, ...box([x - 0.2, 0, -0.2], [x + 0.2, 2, 0.2]), extras: onFloor(x) },
      { name: mast1, parent: `${section}_lod1`, ...box([x - 0.2, 0, -0.2], [x + 0.2, 2, 0.2]), extras: onFloor(x) },
    );
  }
  const mast = (section) => named(section)[0].replace(/_lod0$/, '');
  nodes.push({
    name: 'A_wire',
    parent: 'A_lod0',
    ...box([-5, 2, -0.05], [5, 2.05, 0.05]),
    extras: {
      'margo:contact': 'supported',
      'margo:contactTarget': [mast('A'), mast('A'), mast('B'), mast('B')],
      'margo:contactPoints': [
        [-5, -0.05],
        [-5, 0.05],
        [5, -0.05],
        [5, 0.05],
      ].flatMap(([x, z]) => [x, 2, z, 0, -1, 0]),
    },
  });
  // One GLB, each mesh node with its own mesh collider, empties for the groups, parents by name.
  const json = {
    asset: { version: '2.0' },
    buffers: [],
    bufferViews: [],
    accessors: [],
    meshes: [],
    nodes: [{ name: 'Root', children: [] }, ...nodes.map(({ name }) => ({ name, children: [] }))],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  const chunks = [];
  let at = 0;
  for (const [k, n] of nodes.entries()) {
    const node = json.nodes[k + 1];
    json.nodes[n.parent ? 1 + nodes.findIndex((p) => p.name === n.parent) : 0].children.push(k + 1);
    if (!n.positions) continue;
    const p = Float32Array.from(n.positions),
      i = Uint16Array.from(n.indices),
      m = json.meshes.length;
    chunks.push(new Uint8Array(p.buffer), new Uint8Array(i.buffer), new Uint8Array((4 - (i.byteLength & 3)) & 3));
    json.bufferViews.push(
      { buffer: 0, byteOffset: at, byteLength: p.byteLength },
      { buffer: 0, byteOffset: at + p.byteLength, byteLength: i.byteLength },
    );
    at += p.byteLength + ((i.byteLength + 3) & ~3);
    const min = [0, 1, 2].map((a) => Math.min(...p.filter((_, q) => q % 3 === a))),
      max = [0, 1, 2].map((a) => Math.max(...p.filter((_, q) => q % 3 === a)));
    json.accessors.push(
      { bufferView: 2 * m, componentType: 5126, count: p.length / 3, type: 'VEC3', min, max },
      { bufferView: 2 * m + 1, componentType: 5123, count: i.length, type: 'SCALAR' },
    );
    json.meshes.push({ primitives: [{ attributes: { POSITION: 2 * m }, indices: 2 * m + 1 }] });
    Object.assign(node, { mesh: m, extras: { 'margo:collider': 'mesh', ...n.extras } });
  }
  for (const node of json.nodes) if (!node.children.length) delete node.children;
  const bin = new Uint8Array(at);
  let o = 0;
  for (const c of chunks) bin.set(c, (o += c.byteLength) - c.byteLength);
  json.buffers.push({ byteLength: at });
  return joinGLB({ json, bin, chunks: [] });
}

test('the audit visits every level state lodSwitch can show: a receiver hidden at a mixed level is a miss', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contact-audit-'));
  try {
    // The valley line's defect: section A's wire hangs on B's level-0 mast by its own name, so with A at level 0 and B
    // at level 1 its receiver is not drawn. All levels drawn at once (the old audit) met it and passed.
    const crossed = join(dir, 'crossed.glb'),
      followed = join(dir, 'followed.glb');
    writeFileSync(
      crossed,
      sections((s) => [`${s}_mast`, `${s}_mast1`]),
    );
    const { misses } = await auditContacts([crossed]);
    assert.ok(
      misses.length >= 2 && misses.every((m) => m.name === 'A_wire'),
      JSON.stringify(misses.map((m) => m.message)),
    );
    assert.ok(
      misses.some(
        (m) =>
          /Unresolved supported contact at A_wire vertex \d+: target .*\(B_mast\) is not a drawn receiver/.test(
            m.message,
          ) &&
          m.levels.includes('A_lod0') &&
          m.levels.includes('B_lod1'),
      ),
    );
    // The masts named as one object's levels: the target `B_mast` follows B's drawn level in every state.
    writeFileSync(
      followed,
      sections((s) => [`${s}_mast_lod0`, `${s}_mast_lod1`]),
    );
    assert.deepEqual((await auditContacts([followed])).misses, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lodStates meets every pair of groups in every pair of levels', async () => {
  const { lodStates } = await import('../tools/shot/contact-audit.mjs');
  for (const counts of [[2], [2, 2], [2, 3, 2, 2, 2], Array(37).fill(2)]) {
    const states = lodStates(counts);
    for (let a = 0; a < counts.length; a++)
      for (let b = a + 1; b < counts.length; b++)
        for (let p = 0; p < counts[a]; p++)
          for (let q = 0; q < counts[b]; q++)
            assert.ok(
              states.some((s) => s[a] === p && s[b] === q),
              `${a}:${p} ${b}:${q}`,
            );
  }
});
