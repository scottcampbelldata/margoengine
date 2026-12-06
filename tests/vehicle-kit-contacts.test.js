// A kit-built vehicle comes out physics-ready (docs/vehicle-library.md): built by @margoengine/vehicles/kit and set on a
// plain two-rail track, every contact of every level of detail holds in the CPU contact audit (tools/shot/contact-audit.mjs,
// the frame check's own derivation), the wheels rolling on the rails, the body on its trucks and every part on the body.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { exportGLB } from '@margoengine/exporters/gltf';
import { buildVehicle } from '../packages/vehicles/dist/kit.js';
import { box, merge, testBody, testParts, testSpec } from '../packages/vehicles/tests/fixtures/test-caboose.js';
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
