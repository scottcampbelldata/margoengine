import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// KB-GPU-PRECHECKS1: the browser check's CPU ray march called world.overview(), which copies the whole height field,
// once per ray: farForest's three green shares took 130 s of CPU and the check about 4 minutes (past the 4-minute
// limit on the Arc laptop). The overview is now taken once per world and every ray samples it.
test('the biomes browser check copies the world overview once per world, not per ray (KB-GPU-PRECHECKS1)', async () => {
  const html = await readFile(new URL('./browser-check.html', import.meta.url), 'utf8');
  const hit = /function hit\(([^)]*)\)\{([\s\S]*?)\n\}/.exec(html);
  assert.ok(hit, 'the fixture has its ray march');
  assert.doesNotMatch(hit[2], /overview\(/, 'the ray march takes no overview copy');
  assert.equal(hit[1].split(',')[0], 'h', 'the ray march takes a height sampler');
  assert.doesNotMatch(html, /hit\(world,/, 'no caller passes the world to the ray march');
  assert.equal((html.match(/\.overview\(\)/g) ?? []).length, 1, 'the one overview copy is in heights()');
});
