// Real-GPU check that the timber valley's shot page draws the creek's water into its SceneTargets (KB-LOOK-TV-CREEKWATER1
// part 2): where `water-surface` (Water.surfaceTexture) marks the water as the surface drawn, the page's targets must
// hold the water, not the creek bed under it. The water is added as not ground, so the ground masks `lit` (litGround) and
// `shadow` (shadedGround) read 0 there; before the fix the targets held only the terrain and objects, so the bed marked
// lit or shadowed ground on 865,755 of 866,116 water pixels early and every one mid, and the moving checks warped the
// water by the bed's distance (creek mid shimmerMoving 0.171 percent; 0.041 with the water's own distance). Renders the creek's first 1.1 s once (probes early and mid). Run from the repository root after
// building packages:
//   node scripts/run-with-timeout.mjs --max=15 -- node packages/scenes/test/timber-valley-water-check.mjs
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodePNG } from '@margoengine/headless/compare';
import { firstSeconds, parseShot } from '../../../tools/shot/shot-file.mjs';
import { shoot } from '../../../tools/shot/render.mjs';

const root = resolve(import.meta.dirname, '../../..');
process.chdir(root);
const file = parseShot(
  firstSeconds(JSON.parse(readFileSync('tools/shot/shots/timber-valley-creek.json', 'utf8')), 1.1),
);
const out = join(root, 'test-results', 'shots', 'timber-valley-water-check');
rmSync(out, { recursive: true, force: true });
const manifest = await shoot(file, { out, runs: 1, log: () => {} });
const lines = [];
for (const [probe, record] of Object.entries(manifest.probes)) {
  for (const name of ['water-surface', 'lit', 'shadow'])
    assert.ok(record.aovs?.[name], `probe ${probe} has the ${name} mask`);
  const [wet, lit, shadow] = await Promise.all(
    ['water-surface', 'lit', 'shadow'].map(async (name) => decodePNG(readFileSync(join(out, record.aovs[name])))),
  );
  let water = 0,
    bed = 0;
  // Inside the water only (both its neighbours across each axis water too), so the shot's area filter at the banks
  // does not count.
  const { width, height } = wet,
    on = (image, x, y) => image.data[(y * width + x) * 4] >= 128;
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      if (!(on(wet, x, y) && on(wet, x - 1, y) && on(wet, x + 1, y) && on(wet, x, y - 1) && on(wet, x, y + 1)))
        continue;
      water++;
      if (on(lit, x, y) || on(shadow, x, y)) bed++;
    }
  assert.ok(water > 10_000, `probe ${probe}: the creek's water shows (${water} interior pixels)`);
  assert.ok(
    bed / water < 0.001,
    `probe ${probe}: ${bed} of ${water} water pixels hold the bed's ground, not the water`,
  );
  lines.push(`${probe} water ${water}, bed ${bed}`);
}
assert.ok(lines.length >= 2, 'the early and mid probes rendered');
console.log(`ok timber-valley targets hold the water: ${lines.join('; ')}`);
