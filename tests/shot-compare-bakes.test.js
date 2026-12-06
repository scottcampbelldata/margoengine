// tools/shot/compare-bakes.mjs: two bakes of a scene, file by file, with the decoding replaced (no GPU, no film). Tells a
// bake tool's change (same geometry, other bytes) from a model's (another fingerprint): criterion 9 for a bake refactor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareBakes } from '../tools/shot/compare-bakes.mjs';

test('compareBakes sorts each file into same, geometry, light, new and gone', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-bakes-'));
  try {
    const a = join(root, 'a'),
      b = join(root, 'b');
    mkdirSync(a);
    mkdirSync(b);
    // A file is "<fingerprint>:<light>" here; the fingerprint reader takes the part before the colon.
    const put = (dir, file, text) => writeFileSync(join(dir, file), text);
    put(a, 'hall.mglm', 'f1:x');
    put(b, 'hall.mglm', 'f1:x');
    put(a, 'roof.mglm', 'f2:x');
    put(b, 'roof.mglm', 'f3:x');
    put(a, 'wall.mglm', 'f4:x');
    put(b, 'wall.mglm', 'f4:y');
    put(b, 'shed.mglm', 'f5:x');
    put(a, 'old.mglm', 'f6:x');
    put(a, 'manifest.json', '{}');
    const rows = compareBakes(a, b, { fingerprint: (bytes) => bytes.toString().split(':')[0] });
    assert.deepEqual(rows, [
      { file: 'hall.mglm', status: 'same' },
      { file: 'old.mglm', status: 'gone' },
      { file: 'roof.mglm', status: 'geometry' },
      { file: 'shed.mglm', status: 'new' },
      { file: 'wall.mglm', status: 'light' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
