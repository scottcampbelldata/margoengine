import { MargoError } from '@margoengine/math/errors';
import { createNativePhasePool, type NativePhasePool } from '../native-phase-pool.js';
import { canShareMemory, isShared, STACK_BYTES } from '../world/memory.js';
import type { Region, SolverHost } from '../world/solver.js';

// A per-instance downward-growing stack and a step-local workspace occupy one arena lease.
const ALIGNMENT = 16;
// The kernel's job descriptor for helper threads: 10 pointer or size words and the seven zone values, under 128 B.
const JOB_BYTES = 128;
const ERRORS = ' See https://margoengine.com/errors#physics-schooling';

type KernelExports = WebAssembly.Exports & {
  __stack_pointer: WebAssembly.Global;
  school_intent(
    bodies: number,
    count: number,
    medium: number,
    predators: number,
    predatorCount: number,
    output: number,
    repulsion: number,
    orientation: number,
    attraction: number,
    vision: number,
    neighbours: number,
    threat: number,
    prediction: number,
    work: number,
    job: number,
    parts: number,
  ): number;
  school_thread_phase(job: number, stage: number, part: number, parts: number): number;
};

/** The kernel step: `school_intent` without its job and part arguments; the work region holds 2 words a part. */
export type SchoolStep = (
  bodies: number,
  count: number,
  medium: number,
  predators: number,
  predatorCount: number,
  output: number,
  repulsion: number,
  orientation: number,
  attraction: number,
  vision: number,
  neighbours: number,
  threat: number,
  prediction: number,
  work: number,
) => number;

export interface SchoolKernelBuilds {
  readonly plain: WebAssembly.Module;
  readonly shared?: WebAssembly.Module;
  /** Helper workers when `threads` is above 1; the leader runs part 0. */
  readonly pool?: NativePhasePool;
  readonly threads: number;
}

export async function loadSchoolKernel(signal?: AbortSignal, threads = 1): Promise<SchoolKernelBuilds> {
  signal?.throwIfAborted();
  if (!(Number.isInteger(threads) && threads >= 1 && threads <= 8))
    throw new MargoError(
      'unsupported',
      'School threads must be a whole number from 1 to 8 (got ' + threads + ').' + ERRORS,
    );
  if (threads > 1 && !canShareMemory())
    throw new MargoError(
      'unsupported',
      'School threads need shared memory: run in Node or a cross-origin isolated page, or choose threads: 1.' + ERRORS,
    );
  const plainUrl = new URL(/* @vite-ignore */ './school-kernel.wasm?no-inline', import.meta.url);
  const [plain, shared] = await Promise.all([
    compile(plainUrl, signal),
    canShareMemory()
      ? compile(new URL(/* @vite-ignore */ './school-kernel-shared.wasm?no-inline', import.meta.url), signal)
      : undefined,
  ]);
  const pool =
    threads > 1
      ? await createNativePhasePool(threads, {
          subject: 'Schools',
          phaseExport: 'school_thread_phase',
          phase: 'member neighbour queries',
          signal,
        })
      : undefined;
  return { plain, shared, pool, threads };
}

async function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  try {
    if (url.protocol === 'file:') {
      url.search = '';
      const nodeFs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFs);
      const module = await WebAssembly.compile(await readFile(url, { signal }));
      signal?.throwIfAborted();
      return module;
    }
    const response = await fetch(url, { signal });
    if (!response.ok)
      throw new MargoError('failed', 'School Wasm request returned HTTP ' + response.status + '. Check the asset URL.');
    const module = await WebAssembly.compile(await response.arrayBuffer());
    signal?.throwIfAborted();
    return module;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw Object.assign(
      new MargoError('failed', 'School kernel failed to load. Use Wasm SIMD and serve the school-kernel.wasm asset.'),
      { cause },
    );
  }
}

export function schoolKernel(builds: SchoolKernelBuilds, host: SolverHost, memberCount: number): SchoolStep {
  // Geometric Vec growth leaves less than four items allocated per live item in each growing
  // buffer. A point is 12 B, two key–id pairs 64 B, a key 16 B, two counters 8 B and a ranking
  // entry 16 B. 512 B/member also covers reserve rounding and alignment inside the kernel. Each further part
  // reserves one more ranking list, at most 16 B a member, and the list headers take 64 B a part.
  const { pool, threads } = builds;
  const module = isShared(host.memory) ? builds.shared : builds.plain;
  if (!module)
    throw new MargoError(
      'unsupported',
      'The shared school kernel is unavailable. Use plain world memory on this host.',
    );
  if (pool && !isShared(host.memory))
    throw new MargoError(
      'unsupported',
      'School threads need shared world memory: create the PhysicsWorld with shared memory, or choose threads: 1.' +
        ERRORS,
    );
  const bytes = STACK_BYTES + ALIGNMENT + (512 + 16 * (threads - 1)) * memberCount + 64 * threads;
  const lease: Region = host.allocate('school-kernel-scratch', bytes, 'u8', 1);
  const base = Math.ceil(lease.byteOffset / ALIGNMENT) * ALIGNMENT;
  const stackTop = base + STACK_BYTES;
  const limit = lease.byteOffset + lease.byteLength;
  let cursor = stackTop;

  const instance = new WebAssembly.Instance(module, {
    env: {
      memory: host.memory,
      school_alloc: (size: number, alignment: number) => {
        const offset = Math.ceil(cursor / alignment) * alignment;
        const end = offset + (size >>> 0);
        if (end > limit)
          throw new MargoError(
            'state',
            'School kernel exceeded its scratch region. Run the schooling package build to install matching JavaScript and Wasm.',
          );
        cursor = end;
        return offset;
      },
    },
  });
  const kernel = instance.exports as KernelExports;
  const stack = kernel.__stack_pointer;
  if (!(stack instanceof WebAssembly.Global) || typeof kernel.school_thread_phase !== 'function')
    throw new MargoError('failed', 'The school kernel has no stack pointer. Run the schooling package build.');
  const job = host.allocate('school-native-job', JOB_BYTES, 'u8', 1).byteOffset;
  if (pool) {
    const control = host.allocate('school-native-control', 4 * pool.controlWords, 'i32', 1).byteOffset;
    const stackTops = Array.from({ length: threads - 1 }, (_, i) => {
      const { byteOffset, byteLength } = host.allocate('school-helper-stack-' + i, STACK_BYTES + 8, 'u8', 1);
      return Math.floor((byteOffset + byteLength) / ALIGNMENT) * ALIGNMENT;
    });
    pool.init({ memory: host.memory, module, job, control, stackTops });
  }
  const leader = () => kernel.school_thread_phase(job, 0, 0, threads);
  return (...args) => {
    cursor = stackTop;
    stack.value = stackTop;
    const status = kernel.school_intent(...args, job, threads);
    // With helpers the call only prepared the grid: the rows run in parts, the leader taking part 0.
    return status !== 0 || !pool ? status : pool.phase(0, leader);
  };
}
