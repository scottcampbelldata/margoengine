// The vehicle kit (`@margoengine/vehicles/kit`): spec provenance fails closed, parts land on their sockets with their
// footprints checked, the output is deterministic, passes the library asset rule and the asset manifest reader, carries
// LODs named for intent inheritance, instances fine parts, and wears each numbered instance differently.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bindRailPose, buildVehicle, libraryPart, parsePart, parseVehicleSpec, placeParts } from '../dist/kit.js';
import { exportGLB } from '@margoengine/exporters/gltf';
import { box, merge } from './fixtures/test-caboose.js';
import { assetRuleFindings } from '@margoengine/gltf/asset';
import { parseAssetManifest } from '@margoengine/scenes/library';
import { testBody, testLibraryTruck, testParts, testSpec } from './fixtures/test-caboose.js';
import { measureWear } from '../dist/wear.js';
import { lod0Masks, splitGlb } from '../../../tools/too-clean.mjs';

const font = readFileSync(new URL('../../text/tests/fixtures/fonts/SourceSans3-Regular.ttf', import.meta.url));
const parts = testParts();
const build = (spec = testSpec()) => buildVehicle(spec, { body: testBody(), parts, font });
const glbJson = (glb) =>
  JSON.parse(
    new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true))),
  );
const first = build();

test('parseVehicleSpec fails closed on a value without provenance, by name', () => {
  const spec = testSpec();
  assert.equal(parseVehicleSpec(spec).id, 'test-caboose-17');
  const cases = [
    [{ ...spec, dims: { gauge: { value: 1.435, unit: 'm', kind: 'measured' } } }, /dims.gauge.source/],
    [
      { ...spec, dims: { gauge: { value: 1.435, unit: 'm', kind: 'measured', source: 'nowhere' } } },
      /dims.gauge.source/,
    ],
    [{ ...spec, dims: { len: { value: 9, unit: 'm', kind: 'assumed' } } }, /dims.len.assumed/],
    [{ ...spec, dims: { len: { value: 9, unit: 'm', kind: 'geometry' } } }, /dims.len.from/],
    [{ ...spec, dims: { len: { value: 'long', unit: 'm', kind: 'typical', source: 'cbd' } } }, /dims.len.value/],
    [{ ...spec, livery: { ...spec.livery, colors: { base: 'red' } } }, /livery.colors.base/],
    [{ ...spec, wear: { class: 'rail-steam', maintenance: 'spotless' } }, /wear.maintenance/],
    [
      {
        ...spec,
        parts: [
          {
            part: 'step',
            at: 'a',
            along: [
              [0, 0, 0],
              [1, 0, 0],
            ],
            spacing: 1,
          },
        ],
      },
      /exactly one/,
    ],
    [{ ...spec, sources: {} }, /sources/],
  ];
  for (const [bad, why] of cases)
    assert.throws(
      () => parseVehicleSpec(bad),
      (e) => e.name === 'MargoError' && why.test(e.message) && /margoengine.com\/errors/.test(e.message),
    );
});

test('placeParts mounts parts on sockets, mirrors them, and refuses spacing closer than a footprint', () => {
  const placed = placeParts(testSpec(), testBody(), parts, { seed: 1, misalign: 0 });
  const truck = placed.find((p) => p.name === 'truck-front');
  assert.deepEqual(
    truck.t.map((v) => +v.toFixed(6)),
    [3, 0, 0],
    'the truck mount (0.9 up) sits on the body socket (0.9 up)',
  );
  const grab = placed.filter((p) => p.name.startsWith('grab-front'));
  assert.equal(grab.length, 2);
  assert.ok(Math.abs(grab[0].t[2] + grab[1].t[2]) < 1e-9, 'the mirror is across the centreline');
  assert.equal(placed.filter((p) => p.part.id === 'rivet').length, 2 * 32, '9.3 m at 0.3 m, both ends');
  assert.throws(
    () =>
      placeParts(
        {
          parts: [
            {
              part: 'step',
              along: [
                [0, 0, 0],
                [2, 0, 0],
              ],
              spacing: 0.2,
            },
          ],
        },
        testBody(),
        parts,
        { seed: 1, misalign: 0 },
      ),
    /closer than its 0.45 m footprint/,
  );
  assert.throws(
    () => placeParts({ parts: [{ part: 'nope', at: 'smokejack' }] }, testBody(), parts, { seed: 1, misalign: 0 }),
    /not in the part library/,
  );
  assert.throws(
    () => placeParts({ parts: [{ part: 'step', at: 'nowhere' }] }, testBody(), parts, { seed: 1, misalign: 0 }),
    /socket 'nowhere'/,
  );
});

test('buildVehicle is deterministic and writes a library asset the rule and the manifest reader accept', () => {
  const again = build();
  assert.deepEqual(again.glb, first.glb, 'same spec, same bytes');
  const manifest = parseAssetManifest(JSON.parse(first.files['asset.json']), 'lib/test');
  assert.deepEqual(manifest.parts, ['lib/test/test-caboose-17.glb']);
  assert.equal(manifest.data, 'lib/test/test-caboose-17.vehicle.json');
  assert.ok(first.files['test-caboose-17.spec.json'], 'the class spec hook is written');
  const doc = glbJson(first.glb);
  assert.deepEqual(assetRuleFindings(doc), []);
  const names = doc.nodes.map((n) => n.name);
  for (const level of [0, 1, 2]) assert.ok(names.includes(`carbody_lod${level}`));
  assert.ok(names.includes('proxy_lod3'));
  assert.ok(!names.some((n) => /^rivets.*_lod1$/.test(n)), 'fine parts leave LOD1');
  assert.ok(!names.includes('grab-front_lod2'), 'detail parts leave LOD2');
  const truck0 = doc.nodes.find((n) => n.name === 'truck-front_lod0'),
    truck1 = doc.nodes.find((n) => n.name === 'truck-front_lod1');
  assert.equal(truck0.extras['margo:mass'], 1800, 'intent on LOD0');
  assert.deepEqual(
    truck1.extras,
    { 'margo:collider': 'mesh', 'margo:body': 'kinematic', 'margo:surface': 'bogie' },
    'LOD members inherit the contact from LOD0, each its own collider offering its own surface',
  );
  const rivets = doc.nodes.filter((n) => n.name.startsWith('rivets'));
  assert.equal(new Set(rivets.map((n) => n.mesh)).size, 1, 'every rivet instances one mesh');
  for (const n of doc.nodes.filter((x) => x.mesh !== undefined))
    for (const p of doc.meshes[n.mesh].primitives) {
      assert.ok(p.attributes.COLOR_0 !== undefined, `${n.name} carries wear masks`);
      assert.ok(p.attributes.TEXCOORD_0 !== undefined, `${n.name} carries metre UVs`);
    }
  const [t0, t1, t2, t3] = first.report.triangles;
  assert.ok(t0 > t1 && t1 > t2 && t2 > t3, `LOD triangles fall: ${first.report.triangles}`);
  assert.ok(t0 < 300000, `LOD0 stays a hero-sized mesh: ${t0} triangles (uniform splitting made 1,076,372)`);
  assert.ok(first.report.patches >= 1, 'average upkeep has patched panels');
  const asset = JSON.parse(first.files['asset.json']);
  assert.equal(asset.imperfections.format, 'margo-wear');
  assert.equal(asset.imperfections.stats.fingerprint, first.wear.stats.fingerprint);
});

test("the levels sit under the vehicle's own levels, so a switch hands the whole car over to its proxy (KB-KIT-PROXYLOD1)", () => {
  const doc = glbJson(first.glb),
    parent = new Map();
  doc.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  const id = 'test-caboose-17',
    root = doc.nodes.findIndex((n) => n.name === id);
  assert.deepEqual(
    doc.nodes[root].children.map((c) => doc.nodes[c].name),
    [0, 1, 2, 3].map((l) => `${id}_lod${l}`),
  );
  // Each level's group holds exactly that level's meshes, so a group of pieces follows the vehicle's group (the nested
  // groups of @margoengine/gltf/scene lodSwitch) and the proxy is drawn only when the vehicle's LOD3 is.
  for (const [i, n] of doc.nodes.entries()) {
    if (n.mesh === undefined) continue;
    const level = /_lod(\d)$/.exec(n.name)?.[1];
    assert.ok(level, `${n.name} is a level`);
    assert.equal(doc.nodes[parent.get(i)].name, `${id}_lod${level}`, `${n.name} sits under the vehicle's level`);
  }
  assert.deepEqual(
    doc.nodes[doc.nodes.findIndex((n) => n.name === `${id}_lod3`)].children.map((c) => doc.nodes[c].name),
    ['proxy_lod3'],
  );
  // The too-clean gate reads the _lod0 meshes in file order: the same fingerprint as the wear record's.
  assert.equal(measureWear(lod0Masks(splitGlb(first.glb))).fingerprint, first.wear.stats.fingerprint);
  assert.throws(
    () => buildVehicle({ ...testSpec(), id: 'carbody' }, { body: testBody(), parts, font }),
    /named 'carbody'/,
    'a piece named as the vehicle would be its level group',
  );
});
test('each numbered instance wears differently, and well-kept is cleaner than worn', () => {
  const other = build(testSpec('18'));
  assert.notEqual(other.wear.stats.fingerprint, first.wear.stats.fingerprint);
  assert.notEqual(other.wear.seed, first.wear.seed);
  const kept = build(testSpec('17', 'well-kept')).wear.stats.mean,
    worn = build(testSpec('17', 'worn')).wear.stats.mean;
  for (const c of [0, 1, 2, 3]) assert.ok(worn[c] > kept[c], `channel ${c}: worn ${worn[c]} > kept ${kept[c]}`);
});

test('buildVehicle stops on an aborted signal and names a missing lettering panel or font', () => {
  const controller = new AbortController();
  controller.abort();
  assert.throws(() => buildVehicle(testSpec(), { body: testBody(), parts, font, signal: controller.signal }), {
    name: 'AbortError',
  });
  assert.throws(() => buildVehicle(testSpec(), { body: testBody(), parts }), /pass the font/);
  const spec = testSpec();
  spec.livery.lettering = [{ text: 'X', panel: 'tender_side' }];
  assert.throws(() => buildVehicle(spec, { body: testBody(), parts, font }), /Lettering panel 'tender_side'/);
});

// A part as the library's generators write it (Codex batch 2026-12-06_rail-parts-1): the real grab iron part.json, with a
// small .glb in the same shape (root nodes <name>_lod0..3, two primitives per level named forge and iron, margo: tags on
// LOD0; the real file is 1.4 MB of textured mesh and stays in the library).
const codexJson = JSON.parse(readFileSync(new URL('./fixtures/codex-grab-iron.part.json', import.meta.url), 'utf8'));
function codexGlb({
  names = ['forge', 'iron'],
  tags = { 'margo:contact': 'attached', 'margo:collider': 'mesh' },
  translation,
} = {}) {
  const bar = (w) => merge(box([-0.26, -w, 0.05], [0.26, w, 0.07])),
    legs = (w) => merge(box([-0.18, -w, 0], [-0.16, w, 0.07]), box([0.16, -w, 0], [0.18, w, 0.07]));
  const level = (n, w) => ({
    name: `grab_iron_lod${n}`,
    ...(translation && n === 0 ? { translation } : {}),
    ...(n === 0 ? { extras: { MSFT_screencoverage: [0.28], ...tags } } : {}),
    geometry: merge(bar(w), legs(w)),
    material: { name: names[n % names.length], color: [0.2, 0.2, 0.2, 1], roughness: 0.7, metalness: 0.5 },
  });
  return exportGLB({ nodes: [0, 1, 2, 3].map((n) => level(n, 0.0105)) });
}

test('libraryPart reads a library part.json and .glb: footprint, quaternion sockets, mount, substrate, touch and tags', () => {
  const part = libraryPart(codexJson, codexGlb());
  assert.equal(part.id, 'rail.car-furniture.grab_iron.1870s-1890s');
  assert.deepEqual(
    part.footprint.map((n) => +n.toFixed(4)),
    [0.5212, 0.042, 0.07],
  );
  assert.equal(part.substrate, 'bare-iron', 'forge and iron materials');
  assert.equal(part.detail, 'detail');
  assert.equal(part.lods.length, 4);
  assert.deepEqual(part.intent, { 'margo:contact': 'attached', 'margo:collider': 'mesh' }, 'only margo: tags');
  assert.deepEqual(
    part.wear.touch.map((t) => t.at),
    [
      [-0.1686, 0, 0.061],
      [0.1686, 0, 0.061],
    ],
    'a touch zone at each grip',
  );
  // A socket turned 90 degrees about y: forward (+x) becomes -z, up stays +y.
  const turned = structuredClone(codexJson);
  turned.sockets.mount.orientation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const mount = libraryPart(turned, codexGlb()).sockets.mount;
  assert.deepEqual(
    mount.forward.map((n) => +n.toFixed(6) + 0),
    [0, 0, -1],
  );
  assert.deepEqual(
    mount.up.map((n) => +n.toFixed(6) + 0),
    [0, 1, 0],
  );
  // A node translation is applied to its geometry.
  const moved = libraryPart(codexJson, codexGlb({ translation: [0, 0.5, 0] })).lods[0].positions;
  assert.ok(Math.min(...moved.filter((_, i) => i % 3 === 1)) > 0.48);
});

test('libraryPart fails closed and a kit build takes the library part in place of a hand-made one', () => {
  assert.throws(() => libraryPart(codexJson, codexGlb({ names: ['mystery'] })), /no substrate.*options.substrate/);
  assert.equal(
    libraryPart(codexJson, codexGlb({ names: ['mystery'] }), { substrate: 'brass' }).material.color,
    'brass',
  );
  assert.throws(() => libraryPart({ ...codexJson, footprint: [1, 1, 1] }, codexGlb()), /footprint must be/);
  assert.throws(() => libraryPart({ ...codexJson, placement: { source: 'hook' } }, codexGlb()), /socket 'hook'/);
  assert.throws(() => libraryPart(codexJson, new Uint8Array(40)), /not a binary glTF/);
  const grab = libraryPart(codexJson, codexGlb()),
    lookup = (id) => (id === 'grab-iron' ? grab : parts(id));
  const built = buildVehicle(testSpec(), { body: testBody(), parts: lookup, font });
  const doc = glbJson(built.glb),
    node = doc.nodes.find((n) => n.name === 'grab-front_lod0');
  assert.equal(node.extras['margo:contact'], 'attached', 'its contact intent reaches the vehicle');
  assert.deepEqual(assetRuleFindings(doc), []);
});

// KB-WEAR-LOAD1: a library part of wood and iron wore as its main material only (the substrate with most triangles), so
// the oak tread of a step set got rust and the iron hangers peeling paint. Now each material wears as its own.
function twoMaterialGlb() {
  const iron = merge(box([-0.26, -0.02, 0.05], [0.26, 0.02, 0.07]), box([-0.18, -0.02, 0], [-0.16, 0.02, 0.07])),
    oak = merge(box([-0.2, 0.02, 0], [0.2, 0.05, 0.07]));
  const level = (n) => ({
    name: `grab_iron_lod${n}`,
    ...(n === 0 ? { extras: { 'margo:contact': 'attached' } } : {}),
    primitives: [
      {
        geometry: iron,
        material: { name: n ? 'forge.001' : 'forge', color: [0.2, 0.2, 0.2, 1], roughness: 0.7, metalness: 0.5 },
      },
      // LOD2 and LOD3 drop the oak; a nameless 'void' material goes with the main one.
      ...(n < 2
        ? [{ geometry: oak, material: { name: 'oak', color: [0.4, 0.3, 0.2, 1], roughness: 0.8, metalness: 0 } }]
        : []),
      ...(n === 0
        ? [
            {
              geometry: merge(box([0.2, 0, 0], [0.22, 0.01, 0.01])),
              material: { name: 'void', color: [0, 0, 0, 1], roughness: 1, metalness: 0 },
            },
          ]
        : []),
    ],
  });
  return exportGLB({ nodes: [0, 1, 2, 3].map(level) });
}

test('libraryPart splits a part by material and buildVehicle wears each material as its own substrate', () => {
  const part = libraryPart(codexJson, twoMaterialGlb());
  assert.equal(part.substrate, 'bare-iron', 'the main material');
  assert.deepEqual(
    part.materials.map((m) => m.substrate),
    ['bare-iron', 'painted-wood'],
  );
  assert.equal(part.materials[0].lods[0].indices.length / 3, 3 * 12, 'two iron boxes and the void box');
  assert.equal(part.materials[1].lods[0].indices.length / 3, 12, 'the oak box');
  assert.equal(part.materials[1].lods[2].indices.length, 0, 'no oak at LOD2');
  assert.equal(part.lods[0].indices.length / 3, 4 * 12, 'the whole part is still in lods');
  // A given substrate keeps the part one material.
  assert.equal(libraryPart(codexJson, twoMaterialGlb(), { substrate: 'brass' }).materials, undefined);
  // Paint names before metal names: painted cast iron is painted steel, a painted wood panel painted wood.
  const named = (name) => libraryPart(codexJson, codexGlb({ names: [name] })).substrate;
  assert.deepEqual(['paint_red_wood', 'paint_cast', 'mahogany', 'spring', 'tire_steel', 'glass_amber'].map(named), [
    'painted-wood',
    'painted-steel',
    'painted-wood',
    'bare-iron',
    'bare-iron',
    'glass',
  ]);
  const lookup = (id) => (id === 'grab-iron' ? part : parts(id)),
    built = buildVehicle(testSpec(), { body: testBody(), parts: lookup, font }),
    doc = glbJson(built.glb),
    node = (name) => doc.nodes.find((n) => n.name === name),
    substratesOf = (name) =>
      doc.meshes[node(name).mesh].primitives.map((p) => doc.materials[p.material].extras.substrate);
  // One part, one node: its other material is a second primitive, so it has one collider and one contact.
  assert.deepEqual(substratesOf('grab-front_lod0'), ['bare-iron', 'painted-wood']);
  assert.equal(node('grab-front-painted-wood_lod0'), undefined);
  assert.equal(node('grab-front_lod0').extras['margo:contact'], 'attached', 'intent on the part');
  // Every material carries the substrate the load step needs, the proxy included.
  assert.ok(
    doc.materials.every((m) => typeof m.extras?.substrate === 'string'),
    'every material has a substrate',
  );
  assert.deepEqual(assetRuleFindings(doc), []);
});

test('parsePart checks a part split by material, and a material with no livery role falls back to its natural colour', () => {
  const g = merge(box([0, 0, 0], [0.1, 0.1, 0.1])),
    base = {
      format: 'margo-part',
      version: 1,
      id: 'p',
      sockets: { mount: { at: [0, 0, 0] } },
      footprint: [0.1, 0.1, 0.1],
      detail: 'detail',
      substrate: 'bare-iron',
      material: { color: 'ironwork', roughness: 0.7 },
    };
  const steel = { substrate: 'bare-iron', material: { color: 'ironwork', roughness: 0.7 }, lods: [g] };
  assert.throws(() => parsePart({ ...base, materials: [] }, [g]), /materials must list/);
  assert.throws(() => parsePart({ ...base, materials: [{ ...steel, substrate: 'brass' }] }, [g]), /own substrate/);
  assert.throws(() => parsePart({ ...base, materials: [steel, steel] }, [g]), /repeats substrate/);
  assert.throws(
    () => parsePart({ ...base, materials: [{ ...steel, lods: [{ positions: [], normals: [], indices: [] }] }] }, [g]),
    /triangles at LOD0/,
  );
  // Fitted on the wall, as a plate whose back face is on its mount (a cube mounted by its corner has no face to seat
  // on, and the kit refuses a part it cannot seat clear of the body: KB-KIT-OVERLAP1).
  const plate = merge(box([-0.05, -0.05, 0], [0.05, 0.05, 0.02]));
  const brassy = parsePart(
    {
      ...base,
      id: 'grab-iron',
      materials: [
        { ...steel, lods: [plate] },
        { substrate: 'brass', material: { color: 'brass', roughness: 0.3, metalness: 1 }, lods: [plate] },
      ],
    },
    [plate],
  );
  assert.equal(brassy.materials.length, 2);
  // The test livery names no brass: brass is drawn in its measured specular colour (RTR4 table 9.2), not refused.
  const doc = glbJson(
      buildVehicle(testSpec(), { body: testBody(), parts: (id) => (id === 'grab-iron' ? brassy : parts(id)), font })
        .glb,
    ),
    brass = doc.materials.find((m) => m.extras?.substrate === 'brass');
  assert.deepEqual(
    brass.pbrMetallicRoughness.baseColorFactor.slice(0, 3).map((c) => +c.toFixed(2)),
    [0.91, 0.78, 0.42],
  );
});

// Review V7 (from-dev 2026-12-06) and the Codex parts: libraryPart read only the first `_lod<n>` node, so a truck's
// frame lost its wheelsets (arch_bar_truck_front_axle_lod0 came first), parents' transforms were ignored and a mirrored
// node came in inside out.
test('libraryPart merges every LOD node with its parents and mirrors without turning inside out', () => {
  const plate = merge(box([-0.1, -0.1, 0], [0.1, 0.1, 0.02]));
  const level = (n) => [
    {
      name: `grab_iron_lod${n}`,
      primitives: [
        { geometry: plate, material: { name: 'forge', color: [0.2, 0.2, 0.2, 1], roughness: 0.7, metalness: 0.5 } },
      ],
    },
    {
      name: `rig_${n}`,
      translation: [1, 0, 0],
      children: [
        {
          name: `grab_iron_axle_lod${n}`,
          scale: [-1, 1, 1],
          primitives: [
            { geometry: plate, material: { name: 'forge', color: [0.2, 0.2, 0.2, 1], roughness: 0.7, metalness: 0.5 } },
          ],
        },
      ],
    },
  ];
  const part = libraryPart(codexJson, exportGLB({ nodes: [0, 1, 2, 3].flatMap(level) }));
  const g = part.lods[0];
  assert.equal(g.indices.length / 3, 2 * 12, 'both nodes of the level');
  const xs = [];
  for (let i = 0; i < g.positions.length; i += 3) xs.push(g.positions[i]);
  assert.ok(Math.max(...xs) > 1.05, 'the child sits 1 m along, under its parent');
  // Every triangle's winding agrees with its normal: none inside out.
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => g.indices[t + k] * 3);
    const e1 = [0, 1, 2].map((k) => g.positions[b + k] - g.positions[a + k]),
      e2 = [0, 1, 2].map((k) => g.positions[c + k] - g.positions[a + k]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    assert.ok(
      n[0] * g.normals[a] + n[1] * g.normals[a + 1] + n[2] * g.normals[a + 2] > 0,
      `triangle ${t / 3} faces its normal`,
    );
  }
});

test("libraryPart keeps a truck's wheelsets on their own axles, and buildVehicle hangs them under the truck at its pivot", () => {
  const { json, glb } = testLibraryTruck();
  const truck = libraryPart(json, glb);
  const treads = [0, 0, -0.7475, 0.42, 0, 0, 0.7475, 0.42];
  assert.deepEqual(
    truck.wheelsets.map((w) => [w.name, w.at, w.axle, w.treads, w.lods.length]),
    [
      ['front_axle', [0.76, 0.42, 0], [0, 0, 1], treads, 2],
      ['rear_axle', [-0.76, 0.42, 0], [0, 0, 1], treads, 2],
    ],
  );
  // The frame holds no wheel (nothing of it below the bearing brasses), and each wheelset is about its axle centre.
  const ys = (g) => Array.from(g.positions).filter((_, k) => k % 3 === 1);
  assert.ok(Math.min(...ys(truck.lods[0])) > 0.449);
  assert.ok(Math.abs(Math.min(...ys(truck.wheelsets[0].lods[0])) + 0.42) < 1e-3);
  // The part still rolls as a whole for the kit: all four treads, in the part's frame.
  assert.equal(truck.intent['margo:contact'], 'rolling');
  assert.equal(truck.intent['margo:treads'].length, 16);

  const built = buildVehicle(testSpec(), {
    body: testBody(),
    parts: (id) => (id === 'arch-bar-truck' ? truck : parts(id)),
    font,
  });
  assert.deepEqual(
    built.rig.trucks.map((t) => [t.node, t.pivot, t.wheelsets.map((w) => [w.node, w.at, w.axle, w.radius])]),
    [
      [
        'truck-front',
        [3, 0, 0],
        [
          ['truck-front-front_axle', [3.76, 0.42, 0], [0, 0, 1], 0.42],
          ['truck-front-rear_axle', [2.24, 0.42, 0], [0, 0, 1], 0.42],
        ],
      ],
      [
        'truck-rear',
        [-3, 0, 0],
        [
          ['truck-rear-front_axle', [-2.24, 0.42, 0], [0, 0, 1], 0.42],
          ['truck-rear-rear_axle', [-3.76, 0.42, 0], [0, 0, 1], 0.42],
        ],
      ],
    ],
  );
  assert.deepEqual(built.rig.origin, [0, 0, 0]);
  for (let level = 0; level < 3; level++) {
    const top = built.scene.nodes[0].children[level].children,
      node = top.find((n) => n.name === `truck-front_lod${level}`);
    assert.deepEqual(node.translation, [3, 0, 0]);
    assert.deepEqual(
      node.children.map((c) => [c.name, c.translation]),
      [
        [`truck-front-front_axle_lod${level}`, [0.76, 0.42, 0]],
        [`truck-front-rear_axle_lod${level}`, [-0.76, 0.42, 0]],
      ],
    );
    assert.ok(!top.some((n) => n.name.includes('_axle_')), 'no wheelset is left at the top');
  }
  // The wheelsets roll on the rails and offer their journals; the truck frame bears on them and offers the body a bogie.
  const front = built.scene.nodes[0].children[0].children.find((n) => n.name === 'truck-front_lod0');
  assert.equal(front.extras['margo:contact'], 'supported');
  assert.equal(front.extras['margo:contactTargetSurface'], 'journal');
  assert.equal(front.extras['margo:surface'], 'bogie');
  assert.equal(front.extras['margo:treads'], undefined);
  assert.equal(front.children[0].extras['margo:contact'], 'rolling');
  assert.deepEqual(front.children[0].extras['margo:treads'], treads);
  assert.equal(front.children[0].extras['margo:surface'], 'journal');
  // The too-clean gate reads the same masks out of the file, children included.
  assert.equal(measureWear(lod0Masks(splitGlb(built.glb))).fingerprint, built.wear.stats.fingerprint);
});

test('bindRailPose turns a rail pose into the kit: the truck swivels on its pivot, the wheelset spins on its axle', () => {
  const rig = {
    trucks: [
      { node: 'f', pivot: [3, 0, 0], wheelsets: [{ node: 'f-a', at: [3.76, 0.42, 0], axle: [0, 0, 1], radius: 0.42 }] },
      { node: 'r', pivot: [-3, 0, 0], wheelsets: [{ node: 'r-a', at: [-2.24, 0.42, 0], axle: [0, 0, 1], radius: 0.42 }] },
    ],
    origin: [0, 0.1, 0],
  };
  const about = (axis, a) => [...axis.map((c) => c * Math.sin(a / 2)), Math.cos(a / 2)];
  const turn = ([x, y, z, w], v) => {
    // v + 2w (q x v) + 2 q x (q x v)
    const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
    return [
      v[0] + w * t[0] + (y * t[2] - z * t[1]),
      v[1] + w * t[1] + (z * t[0] - x * t[2]),
      v[2] + w * t[2] + (x * t[1] - y * t[0]),
    ];
  };
  const near = (a, b) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-9, `${a} is not ${b}`));
  const identity = [0, 0, 0, 1],
    yaw = 0.05,
    spin = 0.6;
  // The rail model's axes: +x left, +y up, +z forward. + yaw turns a bogie's front to the left; a wheelset rolling
  // forward turns its up towards forward.
  const pose = {
    body: { position: [10, 2, 5], quaternion: identity },
    bogies: [{ local: { quaternion: about([0, 1, 0], yaw) } }, { local: { quaternion: identity } }],
    wheelsets: [[{ local: { quaternion: about([1, 0, 0], spin) } }], [{ local: { quaternion: identity } }]],
  };
  const { root, nodes } = bindRailPose(rig, pose);
  // The kit's +x forward, +z right: the front truck's front turns towards -z, the wheelset's top towards +x.
  assert.deepEqual(nodes.f.translation, [3, 0, 0]);
  near(turn(nodes.f.rotation, [1, 0, 0]), [Math.cos(yaw), 0, -Math.sin(yaw)]);
  near(nodes['f-a'].translation, [0.76, 0.42, 0]);
  near(turn(nodes['f-a'].rotation, [0, 1, 0]), [Math.sin(spin), Math.cos(spin), 0]);
  near(turn(nodes['f-a'].rotation, [0, 0, 1]), [0, 0, 1]);
  near(nodes.r.rotation, identity);
  // The root: the kit's forward along the body's forward (world +z here), its right along the body's right (world -x),
  // and the rig's rail-level origin on the body's origin.
  near(turn(root.rotation, [1, 0, 0]), [0, 0, 1]);
  near(turn(root.rotation, [0, 0, 1]), [-1, 0, 0]);
  near(root.translation, [10, 1.9, 5]);
  assert.throws(() => bindRailPose(rig, { ...pose, bogies: pose.bogies.slice(0, 1) }), /1 bogies .* 2 trucks/);
});
