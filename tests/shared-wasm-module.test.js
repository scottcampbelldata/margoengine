import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { compileWasm } from '../packages/shared/wasm-module.js';
import { duplicatesGate } from '../scripts/quality/duplicates.js';

// The smallest valid module: magic and version.
const empty = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
const errors = {
  httpError: (status) => Object.assign(new Error(`http ${status}`), { kind: 'http' }),
  loadError: (cause) => Object.assign(new Error('load'), { kind: 'load', cause }),
};

test('compileWasm reads file URLs without their query, maps HTTP and load failures, and honours abort (KB-DUP-WASMCOMPILE1)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'margo-wasm-'));
  try {
    const file = join(dir, 'k.wasm');
    await writeFile(file, empty);
    const url = pathToFileURL(file);
    url.search = '?no-inline';
    assert.ok((await compileWasm(url, errors)) instanceof WebAssembly.Module);
    await writeFile(file, new Uint8Array([1, 2, 3]));
    const bad = await compileWasm(pathToFileURL(file), errors).catch((e) => e);
    assert.equal(bad.kind, 'load');
    assert.ok(bad.cause instanceof Error);
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response('missing', { status: 404 });
      assert.equal((await compileWasm(new URL('https://example.test/k.wasm'), errors).catch((e) => e)).kind, 'http');
      globalThis.fetch = async () => new Response(empty, { headers: { 'content-type': 'application/octet-stream' } });
      assert.ok((await compileWasm(new URL('https://example.test/k.wasm'), errors)) instanceof WebAssembly.Module);
      const controller = new AbortController();
      globalThis.fetch = async () => {
        controller.abort(new Error('stopped'));
        throw new Error('network');
      };
      const aborted = await compileWasm(new URL('https://example.test/k.wasm'), {
        ...errors,
        signal: controller.signal,
      }).catch((e) => e);
      assert.equal(aborted.message, 'stopped');
    } finally {
      globalThis.fetch = original;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the biomes Wasm kernels share the loader instead of copying the physics one (KB-DUP-WASMCOMPILE1)', () => {
  const files = [
    'packages/biomes/src/forest-kernel.ts',
    'packages/biomes/src/growth-kernel.ts',
    'packages/physics/src/accretion/kernel.ts',
    'packages/physics/src/ageing/kernel.ts',
  ];
  const {
    items,
    details: { blocks },
  } = duplicatesGate({ root: process.cwd(), files, packages: [] });
  assert.equal(items['biomes | physics'], undefined, (blocks['biomes | physics'] ?? []).join(', '));
});
