// tools/shot/bake.mjs: what a page's bake must give before anything is written (no browser). Moved from Last Train's
// own bake script (2026-12-02, engine first): any scene page with showcase.bake bakes and keeps its light this way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBake } from '../tools/shot/bake.mjs';

test('checkBake takes files the manifest names and refuses a path, a missing file or a shape it cannot read', () => {
  const files = { 'station-Hall.mglm': 'AAAA', 'train-CarA_Body.mglm': 'BBBB' };
  const manifest = {
    entries: [
      { model: 'station', file: 'station-Hall.mglm' },
      { model: 'train', file: 'train-CarA_Body.mglm' },
    ],
  };
  assert.equal(checkBake({ files, manifest }).length, 2);
  assert.throws(() => checkBake({ files: { '../x.mglm': 'A' }, manifest: { entries: [] } }), /plain file name/);
  assert.throws(() => checkBake({ files: { 'manifest.json': 'A' }, manifest: { entries: [] } }), /plain file name/);
  assert.throws(() => checkBake({ files, manifest: { entries: [{ file: 'gone.mglm' }] } }), /names gone\.mglm/);
  assert.throws(() => checkBake({ files }), /must give/);
});
