// tools/shot/luma.mjs: the brightness measures of stills, decoded in Node. Moved from Last Train's graphics-luma script
// (2026-12-02, engine first), which decoded in a browser canvas; same measures, any project's stills.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePNG } from '@margoengine/headless';
import { lumaFolder, lumaStats } from '../tools/shot/luma.mjs';

test('lumaStats measures mean, percentiles, crushed and clipped pixels', () => {
  // 10 pixels: 2 black, 3 mid grey (128), 4 light grey (200), 1 white.
  const px = [
    ...Array(2).fill([0, 0, 0, 255]),
    ...Array(3).fill([128, 128, 128, 255]),
    ...Array(4).fill([200, 200, 200, 255]),
    [255, 255, 255, 255],
  ].flat();
  assert.deepEqual(lumaStats(new Uint8Array(px)), {
    mean: 0.564,
    p5: 0,
    p50: 0.502,
    p95: 1,
    crushed: 0.2,
    clipped: 0.1,
  });
});

test('lumaFolder decodes the PNGs it is asked for and writes luma.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'margo-luma-'));
  try {
    const grey = (v) => encodePNG({ width: 2, height: 2, data: new Uint8Array(Array(4).fill([v, v, v, 255]).flat()) });
    writeFileSync(join(dir, 'c3-map-09s.png'), await grey(51));
    writeFileSync(join(dir, 'contact.png'), await grey(255));
    const rows = await lumaFolder(dir, { match: /^[a-z0-9-]+-\d+s\.png$/ });
    assert.deepEqual(Object.keys(rows), ['c3-map-09s']);
    assert.equal(rows['c3-map-09s'].mean, 0.2);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'luma.json'), 'utf8')), rows);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
