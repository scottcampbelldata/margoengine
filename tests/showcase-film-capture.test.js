// The showcase films' capture settings: every film renders its canvas at 2x the frame and its scene passes at 4x MSAA
// (manager row "films at supersample 2 with 4x MSAA", 2026-11-29). At 2x each output pixel takes four canvas pixels
// whole, where 1.5x shares every other canvas pixel between two output pixels and buys less than its sample count
// (KB-SHOT-RESOLVE1, docs/limits.md); 4x MSAA gives the canvas its own coverage samples at geometry edges (Akeley,
// "Reality Engine Graphics", SIGGRAPH 1993). One sample a pixel had been forced while a multisampled meadow was not
// byte-repeatable on NVIDIA (KB-SCATTER-COVERREPEAT1, fixed). Plain data: no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseShot, renderSize } from '../tools/shot/shot-file.mjs';

const dir = resolve(import.meta.dirname, '../examples/showcase-films');
// Films held at one sample a pixel, each by an open known-bugs row: Last Tram's rain streaks blend 26,000 overlapping
// quads in one draw, and NVIDIA blends those at 4x MSAA in another order from render to render (KB-WEATHER-RAINREPEAT1).
// No film is held at one sample: Last Tram took 4x MSAA once KB-WEATHER-RAINREPEAT1 was fixed (5ad355064c).
const ONE_SAMPLE = new Map();

test('every showcase film renders at 2x supersampling with 4x MSAA, but for an open known bug', () => {
  const films = readdirSync(dir).filter((name) => name.endsWith('.shot.json'));
  assert.ok(films.length >= 18);
  for (const name of films) {
    const { shot } = parseShot(readFileSync(resolve(dir, name), 'utf8'));
    assert.equal(shot.supersample, 2, `${name} supersample`);
    assert.equal(shot.msaa, ONE_SAMPLE.has(name) ? 1 : 4, `${name} msaa`);
    assert.deepEqual(
      renderSize(shot),
      shot.size.map((side) => side * 2),
      `${name} renders at twice its size`,
    );
  }
  const bugs = readFileSync(resolve(dir, '../../docs/known-bugs.md'), 'utf8');
  for (const [name, id] of ONE_SAMPLE)
    assert.ok(
      bugs.split('\n').some((line) => line.startsWith('### Open ') && line.includes(`(${id},`)),
      `${name} is held at one sample only while ${id} is open`,
    );
});
