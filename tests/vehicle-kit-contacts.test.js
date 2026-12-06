// A kit-built vehicle comes out physics-ready (docs/vehicle-library.md): built by @margoengine/vehicles/kit and set on a
// plain two-rail track, every contact of every level of detail holds in the CPU contact audit (tools/shot/contact-audit.mjs,
// the frame check's own derivation), the wheels rolling on the rails, the body on its trucks and every part on the body.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { exportGLB } from '@margoengine/exporters/gltf';
import { buildVehicle, libraryPart, parsePart } from '../packages/vehicles/dist/kit.js';
import { railBody } from '../packages/vehicles/dist/rail.js';
import { box, merge, testBody, testLibraryTruck, testParts, testSpec, wheel } from '../packages/vehicles/tests/fixtures/test-caboose.js';
import { auditContacts } from '../tools/shot/contact-audit.mjs';

const font = readFileSync(new URL('../packages/text/tests/fixtures/fonts/SourceSans3-Regular.ttf', import.meta.url));

test('a kit vehicle on its rails holds every contact at every level of detail, and fails off them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-contacts-'));
  try {
    const built = buildVehicle(testSpec('17', 'worn'), { body: testBody(), parts: testParts(), font });
    const car = join(dir, `${built.id}.glb`);
    writeFileSync(car, built.glb);
    // The fixture truck's treads stand on y = 0, 0.7475 m either side of the centre line.
    const rail = (z) => box([-8, -0.15, z - 0.04], [8, 0, z + 0.04]);
    const track = join(dir, 'rail_track.glb');
    writeFileSync(
      track,
      exportGLB({
        scene: { extras: { 'margo:contactModel': 'rail_track' } },
        nodes: [
          {
            name: 'rails',
            geometry: merge(rail(-0.7475), rail(0.7475)),
            material: { name: 'steel', color: [0.4, 0.4, 0.4, 1], roughness: 0.4, metalness: 1 },
            extras: { 'margo:collider': 'mesh', 'margo:contact': 'fixed', 'margo:surface': 'rail' },
          },
        ],
      }),
    );
    const on = await auditContacts([car, track], { place: { [car]: [0, 0, 0, 0] } });
    const states = Array.isArray(on) ? on : [on];
    for (const s of states) {
      assert.deepEqual(
        s.misses.map((m) => m.message),
        [],
      );
      assert.deepEqual(s.notAtRest, []);
      // KB-KIT-OVERLAP1: no piece, part, lettering or patch passes into another at any level.
      assert.deepEqual(
        s.overlaps.map((o) => o.message),
        [],
      );
    }
    // Lifted 5 cm off the rails, the wheels no longer roll on them.
    const off = await auditContacts([car, track], { place: { [car]: [0, 0.05, 0, 0] } });
    assert.ok(
      [off].flat().some((s) => s.misses.some((m) => m.mode === 'rolling')),
      'a lifted car fails',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Writes the car and a plain two-rail track (tops at `top`, rails at z = +-gauge) and audits them; the misses of every LOD state. */
async function audit(built, options) {
  return (await states(built, options)).flatMap((s) => s.misses);
}
/** The rail top and half gauge under a built car's treads. */
function treadsOf(built) {
  const glb = Buffer.from(built.glb.buffer, built.glb.byteOffset, built.glb.byteLength),
    doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString()),
    t = doc.nodes.find((n) => n.extras?.['margo:treads']).extras['margo:treads'];
  return { top: t[1] - t[3], gauge: Math.abs(t[2]) };
}
/** As audit, every LOD state whole (misses, overlaps). */
async function states(built, { top = 0, gauge = 0.7475 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-contacts-'));
  try {
    const car = join(dir, `${built.id}.glb`);
    writeFileSync(car, built.glb);
    const rail = (z) => box([-8, top - 0.15, z - 0.04], [8, top, z + 0.04]);
    const track = join(dir, 'rail_track.glb');
    writeFileSync(
      track,
      exportGLB({
        scene: { extras: { 'margo:contactModel': 'rail_track' } },
        nodes: [
          {
            name: 'rails',
            geometry: merge(rail(-gauge), rail(gauge)),
            material: { name: 'steel', color: [0.4, 0.4, 0.4, 1], roughness: 0.4, metalness: 1 },
            extras: { 'margo:collider': 'mesh', 'margo:contact': 'fixed', 'margo:surface': 'rail' },
          },
        ],
      }),
    );
    return [await auditContacts([car, track], { place: { [car]: [0, 0, 0, 0] } })].flat();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** The fixture's grab iron, its geometry moved `dz` out from its mount (negative: into the wall). */
function grab(dz) {
  return parsePart(
    {
      format: 'margo-part',
      version: 1,
      id: 'grab-iron',
      footprint: [0.04, 0.7, 0.08],
      detail: 'detail',
      substrate: 'bare-iron',
      material: { color: 'ironwork', roughness: 0.6, metalness: 0.4 },
      sockets: { mount: { at: [0, 0, 0] } },
    },
    [
      merge(
        box([-0.015, -0.35, 0.04 + dz], [0.015, 0.35, 0.07 + dz]),
        box([-0.015, 0.32, dz], [0.015, 0.35, 0.07 + dz]),
        box([-0.015, -0.35, dz], [0.015, -0.32, 0.07 + dz]),
      ),
    ],
  );
}

test('a fitted part whose geometry starts off its mount is seated on the body face; one beyond reach is left (KB-RAILBODY-SOCKETS1)', async () => {
  const made = testParts();
  const grabMisses = async (dz) => {
    const swap = grab(dz),
      built = buildVehicle(testSpec('17', 'worn'), {
        body: testBody(),
        parts: (id) => (id === 'grab-iron' ? swap : made(id)),
        font,
      });
    return (await audit(built)).filter((m) => m.name.startsWith('grab-'));
  };
  // A foot plate 7 mm over its mount (as the library hand brake's) and a back plate 6 mm into the wall (as the
  // library drawhead's draft plate) are each seated on the wall.
  assert.deepEqual(await grabMisses(0.007), []);
  assert.deepEqual(await grabMisses(-0.006), []);
  // Ten centimetres off is a wrong socket, not a seat: left there, and the check refuses it.
  assert.ok((await grabMisses(0.1)).length > 0, 'a part far off its face still fails');
});

test('the far proxy of a car on flanged wheels stands on the rails at its treads, not at its flanges (KB-RAILBODY-SOCKETS1)', async () => {
  const made = testParts(),
    truck = made('arch-bar-truck'),
    centres = [];
  for (const x of [-0.76, 0.76]) for (const z of [-1.435 / 2 - 0.03, 1.435 / 2 + 0.03]) centres.push([x, 0.42, z]);
  // The fixture truck with a flange on each wheel, 25 mm deeper than its tread, on the gauge side.
  const flanged = parsePart(
    {
      format: 'margo-part',
      version: 1,
      id: 'arch-bar-truck',
      footprint: truck.footprint,
      detail: 'body',
      substrate: 'bare-iron',
      material: { color: 'ironwork', roughness: 0.75, metalness: 0.2 },
      sockets: { mount: { at: [0, 0.9, 0] } },
      intent: truck.intent,
    },
    truck.lods.map((g) =>
      merge(
        g,
        ...centres.map(([x, y, z]) => wheel([x, y, z - Math.sign(z) * 0.08], 0.445, 0.025)),
      ),
    ),
  );
  const built = buildVehicle(testSpec('17', 'worn'), {
    body: testBody(),
    parts: (id) => (id === 'arch-bar-truck' ? flanged : made(id)),
    font,
  });
  // The flange bottoms are 25 mm under the treads; the rails' tops are at the treads.
  assert.deepEqual(
    (await audit(built)).map((m) => m.message),
    [],
  );
});

test('pieces that touch pass; a piece planted through the wall fails (KB-KIT-OVERLAP1)', async () => {
  const W = 1.35;
  const withPlank = (z0, z1) => {
    const body = testBody();
    body.pieces.push({
      name: 'plank',
      geometry: box([-0.5, 1.4, z0], [0.5, 1.5, z1]),
      material: { color: 'trim', roughness: 0.5 },
      substrate: 'painted-wood',
    });
    return buildVehicle(testSpec('17', 'worn'), { body, parts: testParts(), font });
  };
  const overlaps = async (built) => (await states(built)).flatMap((s) => s.overlaps.map((o) => [o.a, o.b].sort().join('~')));
  // On the wall's face: it touches the wall and crosses nothing, at every level.
  assert.deepEqual(await overlaps(withPlank(W, W + 0.03)), []);
  // Through the wall: refused at every level.
  const through = await overlaps(withPlank(W - 0.02, W + 0.03));
  for (const level of [0, 1, 2]) assert.ok(through.includes(`carbody_lod${level}~plank_lod${level}`), `level ${level}: ${through}`);
});

test('a fitted part that passes into the body wherever it can slide is refused (KB-KIT-OVERLAP1)', () => {
  const made = testParts();
  // A bar right across the car, through both side walls, on the grab socket: sliding it out along its mount axis never
  // clears it.
  const bar = parsePart(
    {
      format: 'margo-part',
      version: 1,
      id: 'grab-iron',
      footprint: [0.04, 0.04, 3.2],
      detail: 'detail',
      substrate: 'bare-iron',
      material: { color: 'ironwork', roughness: 0.6, metalness: 0.4 },
      sockets: { mount: { at: [0, 0, 0] } },
    },
    [box([-0.02, -0.02, -3.1], [0.02, 0.02, 0.1])],
  );
  assert.throws(
    () => buildVehicle(testSpec('17', 'worn'), { body: testBody(), parts: (id) => (id === 'grab-iron' ? bar : made(id)), font }),
    /passes into the body wherever it is slid within 0\.05 m out from its socket/,
  );
});

test('a truck with its own wheelsets: they roll on the rails, its frame bears on their journals, and a brass sunk into a journal fails', async () => {
  const withTruck = (sink) => {
    const { json, glb } = testLibraryTruck({ sink }),
      truck = libraryPart(json, glb),
      others = testParts();
    return buildVehicle(testSpec('17', 'worn'), {
      body: testBody(),
      parts: (id) => (id === 'arch-bar-truck' ? truck : others(id)),
      font,
    });
  };
  for (const s of await states(withTruck(0))) {
    assert.deepEqual(
      s.misses.map((m) => m.message),
      [],
    );
    assert.deepEqual(
      s.overlaps.map((o) => o.message),
      [],
    );
  }
  // Each brass 1 cm into its journal: the truck frame and its wheelset cross.
  const sunk = (await states(withTruck(0.01))).flatMap((s) => s.overlaps.map((o) => [o.a, o.b].sort().join('~')));
  assert.ok(sunk.includes('truck-front-front_axle_lod0~truck-front_lod0'), sunk.join(' '));
});

// The Old West cars' own pieces, lettering and patches at every level, with the fixture's stand-in parts (the library
// parts' fit is checked with the real library on the render runner). KB-KIT-OVERLAP1: lettering ran over the plate and
// behind doors, doors through the sill, glass through trim, the cupola into the roof, the running board into the ridge,
// and lower levels sagged along their own chords into each other.
const made = testParts();
const alias = { arch_bar_truck: 'arch-bar-truck', grab_iron: 'grab-iron', step_set: 'step', stove_chimney_jack: 'smokejack' };
const standIn = (id) => made(alias[id] ?? (id in alias ? undefined : 'rivet'));
for (const id of ['oldwest-caboose', 'oldwest-coach', 'oldwest-baggage', 'oldwest-boxcar'])
  test(`${id}: no piece of its body, lettering or patches passes into another at any level (KB-KIT-OVERLAP1)`, async () => {
    const spec = JSON.parse(readFileSync(new URL(`../packages/vehicles/specs/rail/${id}.vehicle.json`, import.meta.url), 'utf8')),
      body = railBody(spec),
      built = buildVehicle(spec, { body, parts: standIn, font }),
      own = new Set(body.pieces.map((p) => p.name)),
      mine = (name) => own.has(name.replace(/_lod\d$/, '')) || /^(lettering|patch)-\d+_lod\d$/.test(name);
    const found = (await states(built, treadsOf(built))).flatMap((s) => s.overlaps).filter((o) => mine(o.a) && mine(o.b));
    assert.deepEqual(
      found.map((o) => o.message),
      [],
    );
  });
