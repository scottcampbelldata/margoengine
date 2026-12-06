// The Fauld tools find the shot list, the asset library and its terrain grid from a worktree: the command line's value,
// then the environment variable, then this checkout's private/ folder, then the main checkout's, then the old place
// beside the Projects folder; a missing file names every place looked in (tools/shot/fauld-paths.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauldPath, fauldRoots } from '../tools/shot/fauld-paths.mjs';

test('regression: a worktree finds the Fauld files in the main checkout private folder, or as given, or says where it looked', () => {
  const top = mkdtempSync(join(tmpdir(), 'fauld-paths-')),
    worktree = join(top, 'main/.claude/worktrees/w'),
    main = join(top, 'main');
  try {
    mkdirSync(worktree, { recursive: true });
    const roots = [worktree, main],
      none = {};
    // Nothing anywhere: the error names each place, the flag and the variable.
    assert.throws(
      () => fauldPath('csv', undefined, { env: none, roots }),
      (e) =>
        e.message.includes(join(worktree, 'private/channel-films/fauld-shot-list-recut.csv')) &&
        e.message.includes(join(main, 'private/channel-films/fauld-shot-list-recut.csv')) &&
        e.message.includes('--csv=<path>') &&
        e.message.includes('FAULD_SHOT_LIST'),
    );
    // Kept once beside the main checkout: the worktree finds it there.
    const kept = join(main, 'private/fauld-library/dem/os-terrain-50/fauld_sk12_sk23.f32');
    mkdirSync(join(kept, '..'), { recursive: true });
    writeFileSync(kept, '');
    assert.equal(fauldPath('dem', undefined, { env: none, roots }), kept);
    assert.equal(fauldPath('library', undefined, { env: none, roots }), join(main, 'private/fauld-library'));
    // The worktree's own copy comes first.
    const own = join(worktree, 'private/fauld-library');
    mkdirSync(own, { recursive: true });
    assert.equal(fauldPath('library', undefined, { env: none, roots }), own);
    // The variable beats the folders, the command line beats the variable; either one missing is an error, not a fallback.
    assert.equal(fauldPath('library', undefined, { env: { FAULD_LIBRARY: main }, roots }), main);
    assert.equal(fauldPath('library', top, { env: { FAULD_LIBRARY: main }, roots }), top);
    assert.throws(
      () => fauldPath('library', undefined, { env: { FAULD_LIBRARY: join(top, 'nope') }, roots }),
      /FAULD_LIBRARY/,
    );
    assert.throws(() => fauldPath('dem', join(top, 'nope.f32'), { env: none, roots }), /--dem=/);
    assert.throws(() => fauldPath('sky', undefined, { env: none, roots }), TypeError);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
  // This checkout is always first; a worktree adds its main checkout.
  assert.ok(fauldRoots()[0].length > 0);
});
