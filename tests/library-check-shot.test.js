import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFilmContactSource } from '../tools/shot/film-contact-source.mjs';
import { checkPackagePage } from '../tools/shot/package-picture.mjs';

// Consumer integration (Node only): the library-check shot passes the gates a production capture applies before it
// opens its page (job fc38d4c0 failed on the dev PC: the page exposed its stage as libraryCheck, not showcase).
test('the library-check shot passes the production page and film source gates', () => {
  const root = join(import.meta.dirname, '..');
  const { page } = JSON.parse(readFileSync(join(root, 'examples/library-check/shot.json'), 'utf8')).shot;
  assert.doesNotThrow(() => checkPackagePage(page));
  assert.ok(checkFilmContactSource(join(root, page.path)) > 1);
});
