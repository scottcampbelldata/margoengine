// `node packages/physics/scripts/build-soft-kernel.mjs`: cargo, wasm-opt, raw deflate, then src/soft-wasm.ts and the
// shared-memory build's src/soft-threads-wasm.ts (`plain` or `shared` builds one of them), so consumers need no Rust
// toolchain. The record beside each (scripts/wasm-blueprints.mjs) holds a hash of the sources it was built from.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { committedBlueprint } from '../../../scripts/committed-blueprint.mjs';
import { inspectModule, MAX_MEMORY_PAGES, PAGE } from '../../../scripts/physics-modules.mjs';
import { blueprintRustEnv, sourceFolders } from '../../../scripts/rust-wasm-env.mjs';
import { BLUEPRINTS, writeRecord } from '../../../scripts/wasm-blueprints.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const kernel = resolve(root, 'soft-kernel');
const repository = resolve(root, '../..');

/** The flags the blueprint is built with; a change to them is a change to the blueprint. */
export const RUSTFLAGS = '-C target-feature=+simd128';

/** The shared-memory build's flags: atomics, and a shared memory it imports, so workers' instances solve in the one world. */
export const SHARED_RUSTFLAGS = [
  '-C target-feature=+simd128,+atomics,+bulk-memory,+mutable-globals',
  ...['--import-memory', '--shared-memory', `--max-memory=${MAX_MEMORY_PAGES * PAGE}`, '--export=__stack_pointer'].map(
    (flag) => `-C link-arg=${flag}`,
  ),
].join(' ');

/** The names of the columns, in the order of the `columns!` list of soft-kernel/src/api.rs. */
export function softColumns() {
  const source = readFileSync(resolve(kernel, 'src/api.rs'), 'utf8');
  const body = /^columns! \{([\s\S]*?)^\}/m.exec(source)[1];
  return [...body.matchAll(/[a-z_0-9]+/g)].map(([name]) => name);
}

/** The shared kernel parts (cloth contacts) are a path dependency outside the crate: cargo names their files by absolute path, so
 * that folder is remapped too, and the bytes do not depend on where the repository is checked out. Each of its source folders
 * is mapped onto a forward-slash path of its own, as the crate's are (scripts/rust-wasm-env.mjs): a prefix of the folder alone
 * left the rest of the path with the host's separator (kernel-common\src\cloth.rs on Windows). */
function kernelEnv(shared) {
  const common = resolve(root, 'kernel-common');
  // The shared build has a target folder of its own, as the rigid kernel's has (build-kernel.mjs).
  const env = shared
    ? blueprintRustEnv(kernel, SHARED_RUSTFLAGS, { target: resolve(kernel, 'target/threads') })
    : blueprintRustEnv(kernel, RUSTFLAGS);
  env.RUSTFLAGS += ` --remap-path-prefix=${common}=physics/kernel-common`;
  for (const folder of sourceFolders(common))
    env.RUSTFLAGS += ` --remap-path-prefix=${resolve(common, folder)}=physics/kernel-common/${folder}/`;
  return env;
}

/** The names of the tetrahedron and cluster columns, in the order of the `fem_columns!` list of soft-kernel/src/fem_api.rs. */
export function femColumns() {
  const source = readFileSync(resolve(kernel, 'src/fem_api.rs'), 'utf8');
  const body = /^fem_columns! \{([\s\S]*?)^\}/m.exec(source)[1];
  return [...body.matchAll(/\(([a-z_0-9]+),/g)].map(([, name]) => name);
}

function build(shared) {
  // The shared build is the cdylib alone: beside the rlib the native tests use, `core` stays an object of its own,
  // compiled without atomics, which a shared memory refuses; the cdylib's fat LTO compiles it with the kernel's features.
  execFileSync(
    'cargo',
    [
      shared ? 'rustc' : 'build',
      '--locked',
      '--manifest-path',
      resolve(kernel, 'Cargo.toml'),
      ...(shared ? ['--lib', '--crate-type', 'cdylib'] : []),
      '--target',
      'wasm32-unknown-unknown',
      '--release',
    ],
    { stdio: 'inherit', env: kernelEnv(shared) },
  );
  const wasmPath = resolve(
    kernel,
    shared ? 'target/threads' : 'target',
    'wasm32-unknown-unknown/release/margoengine_soft_kernel.wasm',
  );
  const optimized = wasmPath.replace('.wasm', '.optimized.wasm');
  execFileSync(
    process.execPath,
    [
      resolve(repository, 'node_modules/binaryen/bin/wasm-opt'),
      wasmPath,
      '-O3',
      '--enable-simd',
      ...(shared ? ['--enable-threads'] : []),
      '--enable-bulk-memory',
      '--enable-bulk-memory-opt',
      '--enable-nontrapping-float-to-int',
      '--strip-debug',
      '--strip-producers',
      '--strip-target-features',
      '-o',
      optimized,
    ],
    { stdio: 'inherit' },
  );
  const wasm = readFileSync(optimized);
  assert.ok(WebAssembly.validate(wasm), 'Invalid Wasm artifact');
  const text = wasm.toString('latin1');
  for (const leak of ['Users', 'Development', '.cargo', 'rustc'])
    assert.ok(!text.includes(leak), `The blueprint holds a build path (${leak})`);
  const file = resolve(root, shared ? 'src/soft-threads-wasm.ts' : 'src/soft-wasm.ts');
  // The committed string stays when it still inflates to this kernel, so a rebuild gives the same bytes on every machine.
  const compressed = committedBlueprint(file, 'wasmBase64', wasm, inflateRawSync, (bytes) =>
    deflateRawSync(bytes, { level: 9 }),
  );
  assert.deepEqual(inflateRawSync(compressed), wasm, 'Kernel compression must be lossless');
  if (shared) {
    const { imports } = inspectModule(wasm);
    const memory = imports.find((entry) => entry.kind === 'memory');
    assert.ok(
      imports.length === 1 && memory?.shared && memory.max === MAX_MEMORY_PAGES,
      'The shared soft kernel imports a shared env.memory alone',
    );
    writeFileSync(
      file,
      `// Generated by scripts/build-soft-kernel.mjs shared: the soft body kernel built for a shared memory, whose bodies of cells are swept on worker threads; consumers need no Rust toolchain.
/** The kernel's columns, by the id \`soft_column\` takes. */
export const softColumns: readonly string[] = ${JSON.stringify(softColumns())};
/** The tetrahedron and cluster columns, by the id \`soft_fem_column\` takes. */
export const femColumns: readonly string[] = ${JSON.stringify(femColumns())};
/** The pages of the memory the kernel imports: what it starts with, and the most it grows to. */
export const initialPages: number = ${memory.min};
export const maximumPages: number = ${memory.max};
export const wasmBase64: string = '${compressed.toString('base64')}';
`,
    );
    writeRecord(BLUEPRINTS.find((entry) => entry.name === 'soft-kernel-shared'));
    console.log(`soft kernel (shared): ${wasm.length} B raw, ${compressed.length} B deflated`);
    return;
  }
  writeFileSync(
    file,
    `// Generated by scripts/build-soft-kernel.mjs: the soft body kernel's raw-deflate blueprint; consumers need no Rust toolchain.
/** The kernel's columns, by the id \`soft_column\` takes. */
export const softColumns: readonly string[] = ${JSON.stringify(softColumns())};
/** The tetrahedron and cluster columns, by the id \`soft_fem_column\` takes. */
export const femColumns: readonly string[] = ${JSON.stringify(femColumns())};
export const wasmBase64: string = '${compressed.toString('base64')}';
`,
  );
  writeRecord(BLUEPRINTS.find((entry) => entry.name === 'soft-kernel'));
  console.log(`soft kernel: ${wasm.length} B raw, ${compressed.length} B deflated`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const variant = process.argv[2];
  assert.ok(!variant || variant === 'plain' || variant === 'shared', 'Choose the plain or shared soft kernel build.');
  for (const shared of variant ? [variant === 'shared'] : [false, true]) build(shared);
}
