// KB-WEATHER-RAINREPEAT1: Last Tram's roof still, at 4x MSAA, is the same bytes on two renders. Real GPU
// and the asset library (MARGO_ASSET_LIBRARY from a worktree); run from the repository root after building packages:
//   node scripts/run-with-timeout.mjs --max=10 -- node tests/last-tram-rain-repeat.browser.mjs
// Before the fix its rain streaks, blended straight into the 4x target and overlapping one another in one draw, drew
// 52 pixels one level apart from render to render on the RTX A6000 (KB5700f), all on the rain; Weather now draws them
// into a one-sample layer laid over the frame once (shared/particle-overlay.js). Each render is a fresh browser.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { parseShot } from '../tools/shot/shot-file.mjs';
import { shootStills } from '../tools/shot/stills.mjs';

const film = JSON.parse(
  readFileSync(new URL('../examples/showcase-films/last-tram.shot.json', import.meta.url), 'utf8'),
);
// At 4x MSAA, as the other films render, whatever the shot file holds.
const file = parseShot({ ...film, shot: { ...film.shot, msaa: 4, probes: { roof: film.shot.probes.roof } } });
// The dev server serves the repository, and the shot's page path is from its top.
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const dirs = [0, 1].map(() => mkdtempSync(join(tmpdir(), 'last-tram-rain-')));
try {
  const stills = [];
  for (const out of dirs) stills.push(await shootStills(file, { out, log: () => {} }));
  const [a, b] = await Promise.all(dirs.map((d) => sharp(join(d, 'roof.png')).raw().toBuffer()));
  let differ = 0;
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) differ++;
  console.log(`last-tram roof at 4x: ${differ} pixels differ between two renders`);
  assert.equal(differ, 0, 'pixels that differ between two renders');
  assert.equal(stills[0].stills.roof.sha256, stills[1].stills.roof.sha256);
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
