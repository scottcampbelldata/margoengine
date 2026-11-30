// KB-LOOK-TV-PENUMBRAPLANTS1: a shot that reads `penumbra` over a scene with plants renders the `plants` mask, so the
// grain is read on the ground alone (KB-LOOK-TV-PENUMBRA2). Without it the check reads the foliage's own detail as
// shadow noise: timber-valley blowup's penumbra rose from 0.47 to 0.96 codes when 7e107fda29 drew the near conifer
// sprays as needle shoots, and the same frames read 0.55 with the plants left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

// Scenes whose frames hold plants (trees, undergrowth) inside their shadow penumbrae.
const PLANT_SCENES = new Set(['timber-valley']);

test('KB-LOOK-TV-PENUMBRAPLANTS1: every shot reading penumbra over plants renders the plants mask', async () => {
  const dir = new URL('../tools/shot/shots/', import.meta.url);
  let checked = 0;
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.json'))) {
    const file = JSON.parse(await readFile(new URL(name, dir), 'utf8'));
    const shot = file.shot ?? file;
    if (!PLANT_SCENES.has(shot.scene) || !shot.aovs?.includes('penumbra')) continue;
    checked++;
    assert.ok(shot.aovs.includes('plants'), `${name} reads penumbra over plants without the plants mask`);
  }
  assert.ok(checked >= 8, `expected the 8 timber-valley shots, found ${checked}`);
});
