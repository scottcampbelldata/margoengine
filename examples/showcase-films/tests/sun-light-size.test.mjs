import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

// The showcase films' only shadowed light is engine.lighting.direction, the sun (or the moon, the same 0.27 degree
// radius), so their shadows take the shadows package's default lightSize, SUN_LIGHT_SIZE. film.js once hand-set 0.2
// for every film (a light about 23 degrees across), The Kiln Shift 0.35 and Above the Treeline 0.48, which blurred
// every tree's and prop's shadow into an even grey (KB-TREELINE-TREESEP1).
const folder = new URL('../', import.meta.url);

test('no showcase film sets the sun shadow light size by hand', () => {
  const setters = readdirSync(folder)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => /\blightSize\s*:/.test(readFileSync(new URL(name, folder), 'utf8')));
  assert.deepEqual(setters, []);
});
