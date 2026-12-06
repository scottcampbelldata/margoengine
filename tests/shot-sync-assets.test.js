// tools/shot/sync-assets.mjs: what a sync copies, with ssh and scp replaced (no network). Moved from Last Train's asset
// sync (2026-12-02, engine first). A name the far library lacks is left out; any other ssh failure is not hidden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncAssets } from '../tools/shot/sync-assets.mjs';

test('syncAssets copies what the host has, skips what it lacks, and stops on a failed connection', () => {
  const local = mkdtempSync(join(tmpdir(), 'margo-sync-'));
  try {
    const calls = [];
    const exec = (program, args) => {
      calls.push([program, ...args].join(' '));
      if (program === 'ssh' && args[1].includes('missing.json'))
        throw Object.assign(new Error('exit 1'), { status: 1 });
    };
    const copied = syncAssets({
      host: 'dev',
      remote: ['C:', 'Assets', 'lib'].join(String.fromCharCode(92)),
      local,
      files: { 'scene/models': ['a.glb', 'missing.json'] },
      exec,
      log: () => {},
    });
    assert.deepEqual(copied, ['scene/models/a.glb']);
    assert.equal(calls.filter((c) => c.startsWith('scp')).length, 1);
    assert.match(calls[1], /^scp -q -r dev:C:\/Assets\/lib\/scene\/models\/a\.glb /);
    const down = () => {
      throw Object.assign(new Error('Connection reset'), { status: 255 });
    };
    assert.throws(
      () => syncAssets({ host: 'dev', remote: 'C:/lib', local, files: { x: ['y'] }, exec: down, log: () => {} }),
      /Connection reset/,
    );
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
});
