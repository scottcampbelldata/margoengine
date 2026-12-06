import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFilmContactSource } from '../tools/shot/film-contact-source.mjs';
import { checkPackagePage } from '../tools/shot/package-picture.mjs';

// Consumer integration (Node only): the track-check shot passes the gates a production capture applies before it opens
// its page, and warms up past the frame the page marks itself ready on.
test('the track-check shot passes the production page and film source gates and warms up past its ready frame', () => {
  const root = join(import.meta.dirname, '..');
  const { shot } = JSON.parse(readFileSync(join(root, 'examples/track-check/shot.json'), 'utf8'));
  assert.doesNotThrow(() => checkPackagePage(shot.page));
  assert.ok(checkFilmContactSource(join(root, shot.page.path)) > 1);
  const ready = Number(/\+\+frames === (\d+)/.exec(readFileSync(join(root, 'examples/track-check/main.ts'), 'utf8'))?.[1]);
  assert.ok(shot.warmup > ready, `warm-up ${shot.warmup} frames, ready on frame ${ready}`);
});

// Jobs shot-30337b7b and shot-1f3d8ed2 failed at load: the terrain asked for more than heightfieldTerrain's 1024 cells
// a side, and the in-memory track went to loadGLTF as a blob: URL, which takes only HTTP(S).
test('the track-check page stays within the loaders it calls', () => {
  const page = readFileSync(join(import.meta.dirname, '..', 'examples/track-check/main.ts'), 'utf8');
  const resolution = Number(/resolution: (\d+)/.exec(page)?.[1]);
  assert.ok(resolution >= 1 && resolution <= 1024, `terrain resolution ${resolution}`);
  assert.doesNotMatch(page, /createObjectURL|loadGLTF\(/, 'the glb in memory goes to parseGLTFAsync');
  assert.match(page, /parseGLTFAsync\(engine, track\.glb/);
});
