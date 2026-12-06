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

test('keyframed assets: a channel on a part is refused, a declared exception passes, an undeclared or gapless one does not, nothing checked is not a pass (G-b)', () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-keys-'));
  try {
    const doc = (channels) => ({ nodes: [{ name: 'body', mesh: 0 }, { name: 'door', mesh: 0 }], animations: [{ channels }] });
    const door = { target: { node: 1, path: 'translation' } };
    const pointer = { target: { path: 'pointer', extensions: { KHR_animation_pointer: { pointer: '/nodes/1/rotation' } } } };
    writeFileSync(join(root, 'door.glb'), glb(doc([door])));
    writeFileSync(join(root, 'pointer.gltf'), JSON.stringify(doc([pointer])));
    let run = gate(join(root, 'door.glb'));
    assert.equal(run.status, 1);
    assert.match(run.stdout, /FAIL .*door\.glb: door: 'translation' moves a part by keyframes.*\(asset-keyframed-motion\)/);
    run = gate(join(root, 'pointer.gltf'));
    assert.equal(run.status, 1, 'an animation pointer is keyframed motion too');
    assert.match(run.stdout, /\/nodes\/1\/rotation.*\(asset-keyframed-motion\)/);
    const folder = join(root, 'tram');
    mkdirSync(folder);
    writeFileSync(join(folder, 'tram.glb'), glb(doc([door])));
    const manifest = (exceptions) => writeFileSync(join(folder, 'asset.json'), JSON.stringify({ format: 'margo-asset', version: 1, id: 'tram', parts: ['tram.glb'], exceptions }));
    manifest([{ code: 'asset-keyframed-motion', node: 'door', what: 'translation', gap: 'KB-KEYFRAME-VEHICLES1' }]);
    assert.equal(gate(folder).status, 0, 'a declared exception with its gap row passes');
    manifest([{ code: 'asset-keyframed-motion', node: 'body', what: 'translation', gap: 'KB-KEYFRAME-VEHICLES1' }]);
    run = gate(folder);
    assert.equal(run.status, 1, 'an exception for another node covers nothing');
    assert.match(run.stdout, /door: 'translation'/);
    assert.match(run.stdout, /asset-stale-exception/);
    manifest([]);
    assert.equal(gate(folder).status, 1, 'no declaration: refused');
    manifest([{ code: 'asset-keyframed-motion', node: 'door', what: 'translation' }]);
    assert.equal(gate(folder).status, 2, 'an exception with no gap row is not a declaration, and the gate cannot check the asset');
    // An empty asset folder (no parts) checked nothing: not a pass.
    const empty = join(root, 'empty');
    mkdirSync(empty);
    writeFileSync(join(empty, 'asset.json'), JSON.stringify({ format: 'margo-asset', version: 1, id: 'empty', parts: [] }));
    assert.equal(gate(empty).status, 2, 'zero parts checked is not a pass');
    assert.equal(gate().status, 2, 'zero inputs is not a pass');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
