import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  globalBase,
  inspectModule,
  MAX_MEMORY_PAGES,
  moduleProblems,
  rustFlags,
} from '../../../scripts/physics-modules.mjs';
import { runWithTimeout } from '../../../scripts/run-with-timeout.mjs';
import { blueprintRustEnv } from '../../../scripts/rust-wasm-env.mjs';

const crate = fileURLToPath(new URL('../acoustic-tube-kernel/', import.meta.url));
const variant = process.argv[2];
if (variant && variant !== 'plain' && variant !== 'shared')
  throw new Error('Choose the plain or shared acoustic-tube kernel build.');

const placement = { name: 'acoustic-tube', slot: -1 };
const output = new URL('../src/acoustic-tube/', import.meta.url);
mkdirSync(output, { recursive: true });
for (const shared of variant ? [variant === 'shared'] : [false, true]) {
  const flags = rustFlags(placement, shared).replace('-C target-feature=', '-C target-feature=+simd128,');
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
    throw new Error('Build the acoustic-tube kernel with the pinned Rust toolchain and wasm32 target.');

  const file = join(crate, 'target/wasm32-unknown-unknown/release/margoengine_acoustic_tube_kernel.wasm');
  const bytes = readFileSync(file);
  const problems = moduleProblems(placement, bytes, shared);
  const { active, exports } = inspectModule(bytes);
  if (active.length || exports.__data_end?.value !== globalBase(placement))
    problems.push('the acoustic-tube kernel must contain no static data');
  if (problems.length) throw new Error('Check the acoustic-tube kernel placement. ' + problems.join('. '));

  const memory = new WebAssembly.Memory({ initial: 2, maximum: MAX_MEMORY_PAGES, shared });
  const sentinel = new Uint8Array(memory.buffer).fill(0x4d);
  const { exports: native } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory } });
  if (
    !(native.__stack_pointer instanceof WebAssembly.Global) ||
    typeof native.acoustic_tube_step !== 'function' ||
    !sentinel.every((value) => value === 0x4d)
  ) {
    throw new Error('Export acoustic_tube_step without writing to the imported memory at instantiation.');
  }
  copyFileSync(file, new URL(shared ? 'acoustic-tube-kernel-shared.wasm' : 'acoustic-tube-kernel.wasm', output));
}
