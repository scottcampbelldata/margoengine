// tools/blender-run.mjs, how a render-runner job runs a repository Python script in headless Blender: it fails closed
// with its own exit code for a script outside the repository, no Blender, and a Blender that fails.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT, findBlender, runBlender } from '../tools/blender-run.mjs';

test('blender-run fails closed: bad script, no Blender, a failing Blender', async () => {
  const quiet = { write: () => {}, roots: [] };
  await assert.rejects(
    runBlender('../outside.py', [], { env: { MARGO_BLENDER: process.execPath }, ...quiet }),
    (e) => e.code === EXIT.usage,
  );
  await assert.rejects(
    runBlender('tools/blender-addon/cleanup.py', [], { env: {}, ...quiet }),
    (e) => e.code === EXIT.noBlender,
  );
  await assert.rejects(
    runBlender('tools/blender-addon/cleanup.py', [], { env: { MARGO_BLENDER: 'C:/no/blender.exe' }, ...quiet }),
    (e) => e.code === EXIT.noBlender,
  );
  // node stands in for a Blender that refuses its arguments: a non-zero exit is a failure, never a pass.
  await assert.rejects(
    runBlender('tools/blender-addon/cleanup.py', [], { env: { MARGO_BLENDER: process.execPath }, ...quiet }),
    (e) => e.code === EXIT.failed,
  );
});

test('findBlender: MARGO_BLENDER first, else the newest installed version (the dev PC sets none)', () => {
  const root = mkdtempSync(join(tmpdir(), 'blender-root-'));
  try {
    for (const v of ['4.2', '5.3-beta', '5.10', 'notes']) mkdirSync(join(root, v));
    for (const v of ['4.2', '5.3-beta', '5.10']) writeFileSync(join(root, v, 'blender.exe'), '');
    assert.equal(findBlender({}, [join(root, 'missing'), root]), join(root, '5.10', 'blender.exe'));
    assert.equal(
      findBlender({ MARGO_BLENDER: join(root, '4.2', 'blender.exe') }, [root]),
      join(root, '4.2', 'blender.exe'),
    );
    assert.equal(findBlender({ MARGO_BLENDER: join(root, 'gone.exe') }, [root]), null);
    assert.equal(findBlender({}, [join(root, 'notes')]), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
