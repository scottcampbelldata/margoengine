// The generated track passes the engine's own contact audit (tools/shot/contact-audit.mjs, the check a film page and
// the asset gate run): every part of every era at every LOD state bears on its receiver: the ballast rooted in the
// graded ground, the crib and sleepers on the ballast bed, fastenings on the sleepers, rails on their seats. A track
// whose ground is not the ground it was built for fails.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { railTrack } from '@margoengine/physics/rail';
import { buildTrack, trackGround, TRACK_ERAS } from '@margoengine/vehicles/track';
import { auditContacts } from '../tools/shot/contact-audit.mjs';

const stations = [];
for (let i = 0; i <= 40; i++) {
  const a = (i / 40) * 1.2;
  stations.push({
    centre: [Math.sin(a) * 200, 100 + i * 0.09, 200 - Math.cos(a) * 200],
    cant: 0.06 * Math.sin((Math.PI * i) / 40),
  });
}
const route = railTrack(stations);
const natural = (x, z) => 98 + 0.05 * x + 0.03 * z + 0.5 * Math.sin(x / 13) * Math.cos(z / 17);
const dir = mkdtempSync(join(tmpdir(), 'margo-track-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

async function audit(era, drawn) {
  const ground = trackGround(route, era, natural);
  const b = buildTrack(route, { era, to: 70, chunk: 35, ground });
  const file = join(dir, `${era}.glb`);
  writeFileSync(file, b.glb);
  const height = drawn ?? ground;
  return auditContacts([file], { terrain: { drawnHeightAt: height, drawnHoleAt: () => false, origin: [0, 0], spacing: 0.5 } });
}

for (const era of Object.keys(TRACK_ERAS))
  test(`${era}: every part bears on its receiver at every LOD state`, async () => {
    const r = await audit(era);
    assert.equal(r.surfaces, 10, 'two chunks of five parts');
    assert.deepEqual(r.misses.map((m) => m.message), []);
  });

test('a track drawn on ground other than the one it was built for misses its terrain contact', async () => {
  const era = 'us-1880-standard-light';
  const ground = trackGround(route, era, natural);
  const r = await audit(era, (x, z) => ground(x, z) - 1);
  assert.ok(r.misses.some((m) => /ballast/.test(m.message)), r.misses.map((m) => m.message).join('\n'));
});
