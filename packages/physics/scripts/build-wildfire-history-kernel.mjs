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

const crate = fileURLToPath(new URL('../wildfire-history-kernel/', import.meta.url));
const variant = process.argv[2];
if (variant && variant !== 'plain' && variant !== 'shared')
  throw new Error('Choose the plain or shared wildfire-history kernel build.');

const placement = { name: 'wildfire-history', slot: -1 };
const output = new URL('../src/wildfire-history/', import.meta.url);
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
    throw new Error('Build the wildfire-history kernel with the pinned Rust toolchain and wasm32 target.');

  const file = join(crate, 'target/wasm32-unknown-unknown/release/margoengine_wildfire_history_kernel.wasm');
  const bytes = readFileSync(file);
  const problems = moduleProblems(placement, bytes, shared);
  const { active, exports } = inspectModule(bytes);
  if (active.length || exports.__data_end?.value !== globalBase(placement))
    problems.push('the wildfire-history kernel must contain no static data');
  if (problems.length) throw new Error('Check the wildfire-history kernel placement. ' + problems.join('. '));

  const memory = new WebAssembly.Memory({ initial: 2, maximum: MAX_MEMORY_PAGES, shared });
  const sentinel = new Uint8Array(memory.buffer).fill(0x4d);
  const { exports: native } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory } });
  if (
    !(native.__stack_pointer instanceof WebAssembly.Global) ||
    typeof native.wildfire_history_step !== 'function' ||
    !sentinel.every((value) => value === 0x4d)
  ) {
    throw new Error('Export wildfire_history_step without writing to the imported memory at instantiation.');
  }
  copyFileSync(file, new URL(shared ? 'wildfire-history-kernel-shared.wasm' : 'wildfire-history-kernel.wasm', output));
}
