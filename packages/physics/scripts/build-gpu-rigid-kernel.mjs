import { copyFileSync, readFileSync } from 'node:fs';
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

const crate = fileURLToPath(new URL('../gpu-rigid-kernel/', import.meta.url));
const variant = process.argv[2] ?? 'plain';
if (variant !== 'plain') throw new Error('Choose the plain GPU rigid contact kernel build.');
const placement = { name: 'gpu-rigid-kernel', slot: -1 };
const flags = rustFlags(placement, false).replace('-C target-feature=', '-C target-feature=+simd128,');
const result = await runWithTimeout(
  [
    'cargo',
    'build',
    '--locked',
    '--release',
    '--target',
    'wasm32-unknown-unknown',
    '--manifest-path',
    join(crate, 'Cargo.toml'),
  ],
  { env: blueprintRustEnv(crate, flags), timeoutMs: 120_000 },
);
if (result.code !== 0)
  throw new Error('Build the GPU rigid contact kernel with the pinned Rust toolchain and wasm32 target.');

const file = join(crate, 'target/wasm32-unknown-unknown/release/margoengine_gpu_rigid_kernel.wasm');
const bytes = readFileSync(file);
const problems = moduleProblems(placement, bytes, false);
const { active, exports } = inspectModule(bytes);
if (active.length || exports.__data_end?.value !== globalBase(placement))
  problems.push('the stateless contact kernel must contain no static data');
if (problems.length) throw new Error('Check the GPU rigid contact module placement. ' + problems.join('. '));

const memory = new WebAssembly.Memory({ initial: DYNAMIC_BASE / PAGE, maximum: MAX_MEMORY_PAGES });
const sentinel = new Uint8Array(memory.buffer).fill(0x4d);
const { exports: native } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory } });
if (
  !(native.__stack_pointer instanceof WebAssembly.Global) ||
  typeof native.gpu_rigid_pairs !== 'function' ||
  typeof native.gpu_rigid_plane !== 'function' ||
  typeof native.gpu_rigid_settle !== 'function' ||
  !sentinel.every((value) => value === 0x4d)
) {
  throw new Error(
    'Export the GPU rigid contact and settling kernels without writing to the borrowed memory at instantiation.',
  );
}
copyFileSync(file, new URL('../src/gpu-rigid/gpu-rigid-kernel.wasm', import.meta.url));
