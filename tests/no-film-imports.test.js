import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

// AGENTS.md "Engine first", acceptance (10): every package and production tool must work for a project that has none
// of a film's files, so nothing under packages/ or tools/ may import from examples/ (where films live).
const IMPORT = String.raw`(from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*examples/`;

test('no package or tool imports from examples/', () => {
  let found = '';
  try {
    found = execFileSync(
      'git',
      // Package sources and production tools; their own tests may use shared fixtures kept under examples/.
      [
        'grep',
        '-n',
        '-I',
        '-E',
        IMPORT,
        '--',
        ':(glob)packages/*/src/**',
        ':(glob)tools/**',
        ':(exclude,glob)tools/**/test/**',
        ':(exclude,glob)tools/**/tests/**',
      ],
      { cwd: new URL('..', import.meta.url), encoding: 'utf8' },
    );
  } catch (err) {
    if (err.status !== 1) throw err; // git grep exits 1 when nothing matches
  }
  assert.equal(found.trim(), '', 'move what the package or tool needs out of the film, or take it as a parameter');
});

test('the check catches an import from examples/', () => {
  const re = new RegExp(IMPORT);
  assert.ok(re.test(`import { cuts } from '../../examples/showcase-films/last-train.js';`));
  assert.ok(re.test(`const m = await import("../examples/x.mjs")`));
  assert.ok(!re.test(`import { clamp } from '@margoengine/math';`));
});
