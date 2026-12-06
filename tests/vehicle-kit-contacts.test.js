// A kit-built vehicle comes out physics-ready (docs/vehicle-library.md): built by @margoengine/vehicles/kit and set on a
// plain two-rail track, every contact of every level of detail holds in the CPU contact audit (tools/shot/contact-audit.mjs,
// the frame check's own derivation), the wheels rolling on the rails, the body on its trucks and every part on the body.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { exportGLB } from '@margoengine/exporters/gltf';
import { buildVehicle, parsePart } from '../packages/vehicles/dist/kit.js';
import { box, merge, testBody, testParts, testSpec, wheel } from '../packages/vehicles/tests/fixtures/test-caboose.js';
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
async function audit(built, { top = 0, gauge = 0.7475 } = {}) {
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
    return [await auditContacts([car, track], { place: { [car]: [0, 0, 0, 0] } })].flat().flatMap((s) => s.misses);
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
