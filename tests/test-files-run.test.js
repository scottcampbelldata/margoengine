// Fail-open audit row 4 and P2 helper 5 (docs/fail-open-gates.md): 24 test files matched no glob any gate runs (13
// under examples/showcase-films/tests, 11 under examples/package-benchmarks), so they never ran while fixes and known-bugs
// entries cited some; one of them had been failing unseen. Every tracked test file must match a glob that verify, a root
// test script or a workspace's test script passes to `node --test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { globRegExp, nodeTestGlobs, unrunTestFiles } from '../scripts/support/test-coverage.mjs';

const root = resolve(import.meta.dirname, '..');

test('the glob reader takes node --test globs and matches them as the shell does', () => {
  assert.deepEqual(nodeTestGlobs('npm run build && node --test tests/*.test.js test/a.test.mjs', 'packages/x'), [
    'packages/x/tests/*.test.js',
    'packages/x/test/a.test.mjs',
  ]);
  assert.deepEqual(nodeTestGlobs('node scripts/run.mjs tests/a.test.js'), [], 'only node --test runs count');
  assert.ok(globRegExp('tests/*.test.js').test('tests/a.test.js'));
  assert.ok(!globRegExp('tests/*.test.js').test('tests/sub/a.test.js'));
  assert.ok(globRegExp('packages/*/tests/*.test.js').test('packages/lightmap/tests/mesh.test.js'));
});

test('a planted test file no gate runs is found', () => {
  assert.deepEqual(unrunTestFiles(root, { files: ['tests/a.test.js', 'examples/nowhere/zz.test.mjs'] }), [
    'examples/nowhere/zz.test.mjs',
  ]);
  assert.throws(() => unrunTestFiles(root, { files: [] }), /no test files found/);
});

test('every tracked test file is run by some gate', () => {
  assert.deepEqual(unrunTestFiles(root), []);
});
