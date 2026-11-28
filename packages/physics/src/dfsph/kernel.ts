import { MargoError } from '@margoengine/math/errors';
import { createNativePhasePool, type NativePhasePool } from '../native-phase-pool.js';
import { bindLiquidKernel, loadLiquidKernel, type PbfKernel } from '../pbf/kernel.js';
import { isShared, STACK_BYTES } from '../world/memory.js';
import type { Region, SolverHost } from '../world/solver.js';

const JOB_BYTES = 72;
const WORK_WORDS = 3;

type Phase = (job: number, phase: number, participant: number, participants: number) => number;
type Solve = (
  ...args: [
    ...Parameters<PbfKernel['solve_pbf']>,
    boundaryColor: number,
    pressurePairs: number,
    pressurePairCapacity: number,
    bodyMobility: number,
    viscosityBodies: number,
    impact: number,
  ]
) => number;
type Advance = (...args: [...Parameters<Solve>, participants: number, job: number, work: number]) => number;

/** Native pressure-residual work in one accepted liquid step, with the caller at participant zero. */
export interface DfsphWorkerWork {
  readonly participant: number;
  readonly residualCalls: number;
  readonly particleRows: number;
  readonly neighborEvaluations: number;
}

export interface DfsphBuild {
  readonly module: WebAssembly.Module;
  readonly memory: WebAssembly.Memory;
  readonly helper?: WebAssembly.Module;
  readonly pool?: NativePhasePool;
  readonly signal?: AbortSignal;
  [Symbol.dispose](): void;
}

export async function loadDfsphKernel(
  memory: WebAssembly.Memory,
  threads: 1 | 2 | 4,
  signal?: AbortSignal,
): Promise<DfsphBuild> {
  signal?.throwIfAborted();
  if (threads !== 1 && threads !== 2 && threads !== 4)
    throw new MargoError('state', 'Choose 1, 2 or 4 participants for DFSPH pressure.');
  const shared = isShared(memory);
  if (threads > 1 && !shared)
    throw new MargoError(
      'unsupported',
      'Create a shared PhysicsWorld in Node or an isolated worker, or choose threads: 1.',
    );
  const sharedUrl = new URL(/* @vite-ignore */ './dfsph-kernel-shared.wasm?no-inline', import.meta.url);
  if (threads === 1) {
    const url = shared ? sharedUrl : new URL(/* @vite-ignore */ './dfsph-kernel.wasm?no-inline', import.meta.url);
    return { module: await loadLiquidKernel(url, 'DFSPH', signal), memory, [Symbol.dispose]() {} };
  }
  const [module, helper] = await Promise.all([
    loadLiquidKernel(
      new URL(/* @vite-ignore */ './dfsph-kernel-threaded.wasm?no-inline', import.meta.url),
      'DFSPH',
      signal,
    ),
    loadLiquidKernel(sharedUrl, 'DFSPH worker', signal),
  ]);
  const pool = await createNativePhasePool(threads, {
    subject: 'DFSPH',
    phaseExport: 'dfsph_thread_phase',
    phase: 'pressure residuals',
    signal,
  });
  function dispose() {
    signal?.removeEventListener('abort', dispose);
    pool.close();
  }
  signal?.addEventListener('abort', dispose, { once: true });
  try {
    signal?.throwIfAborted();
    return { module, helper, memory, pool, signal, [Symbol.dispose]: dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function stackTop(stack: Region): number {
  return Math.floor((stack.byteOffset + stack.byteLength) / 16) * 16;
}

function threadedSolve(host: SolverHost, builds: DfsphBuild, pool: NativePhasePool, job: number) {
  const stack = host.allocate('dfsph-stack', STACK_BYTES + 8, 'u8', 1);
  const control = host.allocate('dfsph-native-control', pool.controlWords * 4, 'i32', 1);
  const stacks = Array.from({ length: pool.count - 1 }, (_, participant) =>
    stackTop(host.allocate(`dfsph-helper-stack-${participant + 1}`, STACK_BYTES + 8, 'u8', 1)),
  );
  let phase: Phase;
  let workerFault: unknown;
  function assertAvailable() {
    builds.signal?.throwIfAborted();
    if (workerFault)
      throw Object.assign(
        new MargoError('failed', 'Reload DFSPH after loss of a pressure worker, or choose threads: 1.'),
        { cause: workerFault },
      );
  }
  const { exports } = new WebAssembly.Instance(builds.module, {
    env: {
      memory: host.memory,
      dfsph_join(address: number, stage: number, participants: number): number {
        if (address !== job || stage !== 0 || participants !== pool.count)
          throw new MargoError('state', 'Use matching DFSPH leader and worker assets for the pressure job.');
        try {
          return pool.phase(stage, () => phase(address, stage, 0, participants));
        } catch (error) {
          workerFault = error;
          return 2;
        }
      },
    },
  });
  if (
    !(exports.__stack_pointer instanceof WebAssembly.Global) ||
    typeof exports.solve_dfsph !== 'function' ||
    typeof exports.dfsph_thread_phase !== 'function' ||
    !builds.helper
  )
    throw new MargoError(
      'failed',
      'Serve matching DFSPH leader and helper assets with their stack and pressure exports.',
    );
  exports.__stack_pointer.value = stackTop(stack);
  phase = exports.dfsph_thread_phase as Phase;
  pool.init({ memory: host.memory, module: builds.helper, job, control: control.byteOffset, stackTops: stacks });
  return { solve: exports.solve_dfsph as Advance, assertAvailable };
}

export function bindDfsphKernel(host: SolverHost, builds: DfsphBuild) {
  if (host.memory !== builds.memory)
    throw new MargoError(
      'state',
      'The DFSPH kernel was loaded for another world. Pass the destination world memory to load.',
    );
  const pool = builds.pool;
  const participants = pool?.count ?? 1;
  const job = pool ? host.allocate('dfsph-pressure-job', JOB_BYTES, 'f64', 1).byteOffset : 0;
  const work = host.allocate('dfsph-worker-counts', WORK_WORDS * participants * 8, 'f64', 1).byteOffset;
  const accepted = new Float64Array(WORK_WORDS * participants);
  let threaded: ReturnType<typeof threadedSolve> | undefined;
  let raw: Advance;
  try {
    threaded = pool && threadedSolve(host, builds, pool, job);
    raw = threaded?.solve ?? (bindLiquidKernel(host, builds.module, builds.memory, 'dfsph') as Advance);
  } catch (error) {
    builds[Symbol.dispose]();
    throw error;
  }
  return {
    assertAvailable() {
      threaded?.assertAvailable();
    },
    solve(...args: Parameters<Solve>) {
      const status = raw(...args, participants, job, work);
      threaded?.assertAvailable();
      return status;
    },
    accept() {
      accepted.set(new Float64Array(host.memory.buffer, work, accepted.length));
    },
    workers(): readonly DfsphWorkerWork[] {
      return Array.from({ length: participants }, (_, participant) => {
        const at = participant * WORK_WORDS;
        return {
          participant,
          residualCalls: accepted[at]!,
          particleRows: accepted[at + 1]!,
          neighborEvaluations: accepted[at + 2]!,
        };
      });
    },
  };
}
