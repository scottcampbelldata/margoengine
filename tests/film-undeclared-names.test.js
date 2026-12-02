// KB-FILM-CENTREA1: b8c07c1e8e moved Last Train's consist reference into last-train-line.js but left two uses of
// `centreA` in buildTrain, so every film page threw "ReferenceError: centreA is not defined" while building the train
// (draft-02's bake and chapters 4 and 7 on the dev PC, 2026-12-02). The class: a film module that names something it
// no longer declares, which nothing caught before a page ran. TypeScript's checker on the plain JavaScript (imports
// not followed: an imported name counts as declared) lists every name with no declaration, a name the module only
// re-exports (KB-FILM-CLAMPREF1, film.js's clamp) among them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * `file:line message` for every identifier in `files` that resolves to no declaration (TS2304 and TS2552), from the
 * TypeScript checker on the plain JavaScript (TypeScript 7's command line; its JS API is gone).
 */
export function undeclaredNames(files) {
  const run = spawnSync(
    process.execPath,
    ['node_modules/typescript/bin/tsc', 'node_modules/@webgpu/types/dist/index.d.ts', 'tests/fixtures/node-globals.d.ts', '--noEmit', '--allowJs', '--checkJs', '--noResolve', '--target', 'es2023', '--module', 'esnext', '--lib', 'es2023,dom,dom.iterable', '--types', '', '--pretty', 'false', ...files],
    { encoding: 'utf8', timeout: 240_000 },
  );
  if (run.error) throw run.error;
  return run.stdout
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => /error TS(2304|2552):/.test(line))
    .map((line) => line.replace(/\((\d+),\d+\): error TS\d+: /, ':$1 '));
}

test('undeclaredNames finds a name a module uses but never declares', () => {
  const dir = 'tests/fixtures';
  assert.deepEqual(undeclaredNames([join(dir, 'undeclared-name.fixture.js')]).map((l) => l.replace(/^.*:(\d+) /, '$1 ')), ["4 Cannot find name 'centreA'.", "7 Cannot find name 'clamp'."]);
});

test('no film module uses a name it does not declare', () => {
  const folder = 'examples/showcase-films';
  const files = readdirSync(folder).filter((f) => /\.(m?js)$/.test(f)).map((f) => `${folder}/${f}`);
  assert.deepEqual(undeclaredNames(files), []);
});

test('no production tool module uses a name it does not declare', () => {
  const folder = 'tools/shot';
  const files = readdirSync(folder).filter((f) => /\.(m?js)$/.test(f)).map((f) => `${folder}/${f}`);
  assert.deepEqual(undeclaredNames(files), []);
});
