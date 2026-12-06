// tools/blender-run.mjs, how a render-runner job runs a repository Python script in headless Blender: it fails closed
// with its own exit code for a script outside the repository, no Blender, and a Blender that fails.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT, runBlender } from '../tools/blender-run.mjs';

test('blender-run fails closed: bad script, no Blender, a failing Blender', async () => {
  const quiet = { write: () => {} };
  await assert.rejects(runBlender('../outside.py', [], { env: { MARGO_BLENDER: process.execPath }, ...quiet }), (e) => e.code === EXIT.usage);
  await assert.rejects(runBlender('tools/blender-addon/cleanup.py', [], { env: {}, ...quiet }), (e) => e.code === EXIT.noBlender);
  await assert.rejects(runBlender('tools/blender-addon/cleanup.py', [], { env: { MARGO_BLENDER: 'C:/no/blender.exe' }, ...quiet }), (e) => e.code === EXIT.noBlender);
  // node stands in for a Blender that refuses its arguments: a non-zero exit is a failure, never a pass.
  await assert.rejects(runBlender('tools/blender-addon/cleanup.py', [], { env: { MARGO_BLENDER: process.execPath }, ...quiet }), (e) => e.code === EXIT.failed);
});
