import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DYNAMIC_BASE,
  globalBase,
  inspectModule,
  MAX_MEMORY_PAGES,
  moduleProblems,
  PAGE,
  rustFlags,
} from '../../../scripts/physics-modules.mjs';
import { runWithTimeout } from '../../../scripts/run-with-timeout.mjs';
import { blueprintRustEnv } from '../../../scripts/rust-wasm-env.mjs';

const crate = fileURLToPath(new URL('../pbf-kernel/', import.meta.url));
// The linker base is zero. This kernel may import the arena only if it writes no static bytes.
const solver = process.argv[3] ?? 'pbf';
if (solver !== 'pbf' && solver !== 'dfsph') throw new Error('Choose PBF or DFSPH.');
const linker = { name: solver, slot: -1 };
const output = new URL('../src/' + solver + '/', import.meta.url);
mkdirSync(output, { recursive: true });

const variant = process.argv[2];
if (variant && variant !== 'plain' && variant !== 'shared' && !(variant === 'threaded' && solver === 'dfsph'))
  throw new Error('Choose the plain or shared liquid kernel build, or the threaded DFSPH leader.');
for (const name of variant ? [variant] : ['plain', 'shared']) {
  const shared = name !== 'plain';
  const threaded = name === 'threaded';
  const flags = rustFlags(linker, shared).replace('-C target-feature=', '-C target-feature=+simd128,');
  const manifest = join(crate, 'Cargo.toml');
  const result = await runWithTimeout(
    [
      'cargo',
      'build',
      '--locked',
      '--release',
      '--target',
      'wasm32-unknown-unknown',
      '--manifest-path',
      manifest,
      '--no-default-features',
      '--features',
      threaded ? 'dfsph-threads' : solver,
    ],
    { env: blueprintRustEnv(crate, flags), timeoutMs: 120_000 },
  );
  if (result.code !== 0) throw new Error('Liquid kernel build failed. Use the pinned Rust toolchain.');
  const file = join(crate, 'target/wasm32-unknown-unknown/release/margoengine_pbf_kernel.wasm');
  const bytes = readFileSync(file);
  const problems = moduleProblems(linker, bytes, shared).filter(
    (problem) => !threaded || !problem.startsWith('imports '),
  );
  const { active, exports, imports } = inspectModule(bytes);
  if (threaded) {
    const memory = imports.find((entry) => entry.kind === 'memory');
    const join = imports.find((entry) => entry.kind === 'function');
    if (
      imports.length !== 2 ||
      memory?.module !== 'env' ||
      memory.field !== 'memory' ||
      !memory.shared ||
      memory.max !== MAX_MEMORY_PAGES ||
      join?.module !== 'env' ||
      join.field !== 'dfsph_join'
    )
      problems.push('Use only the shared world memory and synchronous dfsph_join barrier for the threaded leader.');
  }
  if (active.length || exports.__data_end?.value !== globalBase(linker))
    problems.push('The stateless liquid module must have an empty data section; move its state into world regions');
  if (problems.length) throw new Error('Liquid kernel placement is invalid. ' + problems.join('. '));
  const memory = new WebAssembly.Memory({ initial: DYNAMIC_BASE / PAGE, maximum: MAX_MEMORY_PAGES, shared });
  const sentinel = new Uint8Array(memory.buffer).fill(0xd7);
  const { exports: native } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    env: { memory, dfsph_join: () => 2 },
  });
  if (solver === 'dfsph' && typeof native.dfsph_thread_phase !== 'function')
    throw new Error('Build the DFSPH pressure phase export in each variant.');
  if (!sentinel.every((value) => value === 0xd7))
    throw new Error('Liquid kernel initialization overwrote the world; put all working data in solver-owned regions.');
  copyFileSync(file, new URL(solver + (shared ? `-kernel-${name}.wasm` : '-kernel.wasm'), output));
}
