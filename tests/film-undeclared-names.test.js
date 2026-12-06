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
import { existsSync } from 'node:fs';

/**
 * `file:line message` for every identifier in `files` that resolves to no declaration (TS2304 and TS2552), from the
 * TypeScript checker on the plain JavaScript (TypeScript 7's command line; its JS API is gone).
 */
export function undeclaredNames(files, { tsc = 'node_modules/typescript/bin/tsc' } = {}) {
  // The check must never pass without having run: no checker, or one that did not finish, is an error.
  if (!existsSync(tsc))
    throw new Error(`the TypeScript checker is missing at ${tsc}: run npm ci, then this check again`);
  const run = spawnSync(
    process.execPath,
    [
      tsc,
      'node_modules/@webgpu/types/dist/index.d.ts',
      'tests/fixtures/node-globals.d.ts',
      'vite-defines.d.ts',
      '--noEmit',
      '--allowJs',
      '--checkJs',
      '--noResolve',
      '--target',
      'es2023',
      '--module',
      'esnext',
      '--lib',
      'es2023,dom,dom.iterable',
      '--types',
      '',
      '--pretty',
      'false',
      ...files,
    ],
    { encoding: 'utf8', timeout: 240_000 },
  );
  if (run.error) throw run.error;
  // tsc exits 0 with no errors, or 1 or 2 with the errors it found listed; a signal, another exit or a failing exit
  // with no error listed means it did not check.
  if (run.signal || ![0, 1, 2].includes(run.status) || (run.status !== 0 && !/error TS\d+:/.test(run.stdout)))
    throw new Error(
      `the TypeScript checker did not finish (${run.signal ?? `exit ${run.status}`}): ${(run.stderr || run.stdout).slice(-400)}`,
    );
  return run.stdout
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => /error TS(2304|2552):/.test(line))
    .map((line) => line.replace(/\((\d+),\d+\): error TS\d+: /, ':$1 '));
}

test('undeclaredNames throws when the checker is missing, so it never passes unchecked', () => {
  assert.throws(
    () =>
      undeclaredNames(['tests/fixtures/undeclared-name.fixture.js'], {
        tsc: 'node_modules/typescript/bin/no-such-tsc',
      }),
    /checker is missing/,
  );
});

test('undeclaredNames finds a name a module uses but never declares', () => {
  const dir = 'tests/fixtures';
  assert.deepEqual(
    undeclaredNames([join(dir, 'undeclared-name.fixture.js')]).map((l) => l.replace(/^.*:(\d+) /, '$1 ')),
    ["4 Cannot find name 'centreA'.", "7 Cannot find name 'clamp'."],
  );
});

test('no film module uses a name it does not declare', () => {
  const folder = 'examples/showcase-films';
  const files = readdirSync(folder)
    .filter((f) => /\.(m?js)$/.test(f))
    .map((f) => `${folder}/${f}`);
  assert.deepEqual(undeclaredNames(files), []);
});

test('no production tool module uses a name it does not declare', () => {
  const folder = 'tools/shot';
  const files = readdirSync(folder)
    .filter((f) => /\.(m?js)$/.test(f))
    .map((f) => `${folder}/${f}`);
  assert.deepEqual(undeclaredNames(files), []);
});
