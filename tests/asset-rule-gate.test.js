// tools/asset-rule.mjs, the library asset rule gate run at certification and at the add-on's export: findings fail
// (exit 1), declared exceptions in an asset folder's asset.json are applied as the loader applies them, and an input
// it cannot check never passes (exit 2).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const gate = (...args) =>
  spawnSync(process.execPath, ['tools/asset-rule.mjs', ...args], { encoding: 'utf8', timeout: 60_000 });
function glb(doc) {
  const json = Buffer.from(JSON.stringify(doc).padEnd(Math.ceil(JSON.stringify(doc).length / 4) * 4, ' '));
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0), head.writeUInt32LE(2, 4), head.writeUInt32LE(20 + json.length, 8);
  head.writeUInt32LE(json.length, 12), head.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([head, json]);
}

test('asset rule gate: pass, findings, declared exceptions, stale exceptions and unreadable inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-rule-'));
  try {
    const asset = { nodes: [{ name: 'body', extras: { 'margo:collider': 'mesh' } }] };
    const marked = { nodes: [{ name: 'body', extras: { 'margo:collider': 'mesh', 'margo:uv1': 1 } }] };
    writeFileSync(join(root, 'clean.glb'), glb(asset));
    writeFileSync(join(root, 'marked.gltf'), JSON.stringify(marked));
    let run = gate(join(root, 'clean.glb'));
    assert.equal(run.status, 0, run.stderr);
    run = gate(join(root, 'marked.gltf'));
    assert.equal(run.status, 1);
    assert.match(
      run.stdout,
      /FAIL .*marked\.gltf: body: 'margo:uv1' is not in the asset vocabulary.*\(asset-unknown-tag\)/,
    );
    const folder = join(root, 'coach');
    mkdirSync(folder);
    writeFileSync(join(folder, 'coach.gltf'), JSON.stringify(marked));
    const manifest = (exceptions) =>
      writeFileSync(
        join(folder, 'asset.json'),
        JSON.stringify({ format: 'margo-asset', version: 1, id: 'coach', parts: ['coach.gltf'], exceptions }),
      );
    manifest([{ code: 'asset-unknown-tag', what: 'margo:uv1', gap: 'KB-ASSET-BUILD-MARKERS1' }]);
    assert.equal(gate(folder).status, 0);
    writeFileSync(join(folder, 'coach.gltf'), JSON.stringify(asset));
    run = gate(folder);
    assert.equal(run.status, 1);
    assert.match(run.stdout, /matches nothing; remove it \(asset-stale-exception\)/);
    // Fail closed: nothing given, a missing file, a file of another kind, a corrupt glb.
    writeFileSync(join(root, 'notes.txt'), 'x');
    writeFileSync(join(root, 'bad.glb'), Buffer.alloc(24));
    for (const args of [
      [],
      [join(root, 'missing.glb')],
      [join(root, 'notes.txt')],
      [join(root, 'bad.glb')],
      [join(root, 'clean.glb'), join(root, 'missing.glb')],
    ]) {
      run = gate(...args);
      assert.equal(run.status, 2, `${args.join(' ')}: ${run.stdout}`);
      assert.match(run.stderr, /NOT CHECKED/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
