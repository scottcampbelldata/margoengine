import { createNativePhasePool, type NativePhasePool } from '../native-phase-pool.js';
import { shallowError } from './errors.js';

const PAGE = 65_536;
const JOB = 16;
const CONTROL = JOB + 32;
const RECEIPT_WORDS = 2;
const WORK_WORDS = 4;

export interface ShallowStepBuilds {
  readonly module: WebAssembly.Module;
  readonly threads: 1 | 2 | 4;
  readonly pool?: NativePhasePool;
  readonly closed: boolean;
  [Symbol.dispose](): void;
}

/** Cell updates performed by one native participant over the accepted water tick. */
export interface ShallowNativeWorkerWork {
  readonly predictorRows: number;
  readonly correctorRows: number;
  /** Predictor cells advanced in paired SIMD lanes, updating all three conserved quantities. */
  readonly pairedPredictorRows: number;
  /** Corrector cells advanced in paired SIMD lanes, updating all three conserved quantities. */
  readonly pairedCorrectorRows: number;
}

/** Conservative stage work from the last accepted tick. Participant zero is the calling agent. */
export interface ShallowNativeWorkCounts extends ShallowNativeWorkerWork {
  readonly threads: number;
  readonly substeps: number;
  readonly workers: readonly ShallowNativeWorkerWork[];
}

export interface ShallowStepColumns {
  readonly h: Float64Array;
  readonly hu: Float64Array;
  readonly hv: Float64Array;
}

export interface ShallowNativeStep {
  readonly base: ShallowStepColumns;
  readonly predictor: ShallowStepColumns;
  readonly rates: ShallowStepColumns;
  begin(): void;
  predict(dt: number): void;
  correct(dt: number): void;
  accept(): void;
  workCounts(): ShallowNativeWorkCounts | undefined;
  close(): void;
}

async function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  if (url.protocol === 'file:') {
    url.search = '';
    const fs = 'node:fs/promises';
    const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
    return WebAssembly.compile(await readFile(url, { signal }));
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Shallow-step Wasm returned HTTP ${response.status}.`);
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/wasm'
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

export async function loadShallowStep(signal?: AbortSignal, threads: 1 | 2 | 4 = 1): Promise<ShallowStepBuilds> {
  signal?.throwIfAborted();
  if (threads !== 1 && threads !== 2 && threads !== 4)
    throw shallowError('Choose 1, 2 or 4 native water participants.');
  let pool: NativePhasePool | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    pool?.close();
  };
  try {
    const module = await compile(
      threads === 1
        ? new URL(/* @vite-ignore */ './shallow-step-kernel.wasm?no-inline', import.meta.url)
        : new URL(/* @vite-ignore */ './shallow-step-kernel-shared.wasm?no-inline', import.meta.url),
      signal,
    );
    signal?.throwIfAborted();
    if (threads > 1) {
      pool = await createNativePhasePool(threads, {
        subject: 'Shallow water',
        phaseExport: 'shallow_step_phase',
        phase: 'conservative Runge-Kutta stages',
        signal,
      });
    }
    signal?.addEventListener('abort', close, { once: true });
    signal?.throwIfAborted();
    return {
      module,
      threads,
      pool,
      get closed() {
        return closed;
      },
      [Symbol.dispose]: close,
    };
  } catch (cause) {
    close();
    signal?.throwIfAborted();
    throw shallowError(
      'Serve the optional water Wasm assets and run helpers in Node or an isolated browser worker, or choose threads: 1.',
      cause,
    );
  }
}

export function bindShallowStep(builds: ShallowStepBuilds, cells: number): ShallowNativeStep {
  try {
    return bind(builds, cells);
  } catch (cause) {
    builds[Symbol.dispose]();
    throw shallowError('Load a live shallow-water kernel and choose a grid that fits its native workspace.', cause);
  }
}

function bind(builds: ShallowStepBuilds, cells: number): ShallowNativeStep {
  const { module, threads, pool } = builds;
  const bytes = 9 * 8 * cells;
  if (builds.closed || !Number.isSafeInteger(cells) || cells < 1 || bytes > 0x7fff_ffff)
    throw shallowError('Load the water kernel before binding a positive cell count that fits the workspace.');
  const stackPages = threads + 1;
  const work = PAGE * stackPages;
  const pages = stackPages + Math.ceil((bytes + 8 * threads) / PAGE);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: !!pool });
  const {
    __stack_pointer: stack,
    __data_end: end,
    shallow_step_phase: phase,
  } = new WebAssembly.Instance(module, {
    env: { memory },
  }).exports;
  if (
    !(stack instanceof WebAssembly.Global) ||
    !(end instanceof WebAssembly.Global) ||
    end.value !== 0 ||
    typeof phase !== 'function'
  )
    throw shallowError('Rebuild the slot-free water Wasm with both conservative stage exports.');
  stack.value = 2 * PAGE;
  pool?.init({
    memory,
    module,
    control: CONTROL,
    job: JOB,
    stackTops: Array.from({ length: threads - 1 }, (_, part) => (part + 3) * PAGE),
  });

  const buffer = memory.buffer;
  const receipt = new Uint32Array(buffer, work, RECEIPT_WORDS * threads);
  let offset = work + receipt.byteLength;
  function column() {
    const values = new Float64Array(buffer, offset, cells);
    offset += values.byteLength;
    return values;
  }
  const base = { h: column(), hu: column(), hv: column() };
  const predictor = { h: column(), hu: column(), hv: column() };
  const rates = { h: column(), hu: column(), hv: column() };
  const timestep = new Float64Array(buffer, JOB + 24, 1);
  new Uint32Array(buffer, JOB, 5).set([base.h.byteOffset, predictor.h.byteOffset, rates.h.byteOffset, cells, work]);

  const pending = new Float64Array(WORK_WORDS * threads);
  let substeps = 0;
  let accepted: ShallowNativeWorkCounts | undefined;
  const execute = (stage: number, dt: number) => {
    if (builds.closed || !Number.isFinite(dt) || dt <= 0 || !Number.isSafeInteger((substeps + 1) * cells))
      throw shallowError('Use a live water solver and a finite positive interval whose stage work is representable.');
    timestep[0] = dt;
    const own = () => phase(JOB, stage, 0, threads) as number;
    let status: number;
    try {
      status = pool ? pool.phase(stage, own) : own();
    } catch (cause) {
      throw shallowError('Use compatible water Wasm and helpers, or choose threads: 1.', cause);
    }
    if (status !== 0)
      throw shallowError('Reduce water forcing, depth or time scale so each conservative stage stays finite.');
    for (let part = 0; part < threads; part++) {
      const p = WORK_WORDS * part + stage;
      pending[p] = pending[p]! + receipt[RECEIPT_WORDS * part]!;
      pending[p + 2] = pending[p + 2]! + receipt[RECEIPT_WORDS * part + 1]!;
    }
  };
  return {
    base,
    predictor,
    rates,
    begin() {
      pending.fill(0);
      substeps = 0;
    },
    predict(dt) {
      execute(0, dt);
    },
    correct(dt) {
      execute(1, dt);
      substeps++;
    },
    accept() {
      const workers = Array.from({ length: threads }, (_, part) => {
        const p = part * WORK_WORDS;
        return {
          predictorRows: pending[p]!,
          correctorRows: pending[p + 1]!,
          pairedPredictorRows: pending[p + 2]!,
          pairedCorrectorRows: pending[p + 3]!,
        };
      });
      accepted = {
        threads,
        substeps,
        predictorRows: workers.reduce((sum, row) => sum + row.predictorRows, 0),
        correctorRows: workers.reduce((sum, row) => sum + row.correctorRows, 0),
        pairedPredictorRows: workers.reduce((sum, row) => sum + row.pairedPredictorRows, 0),
        pairedCorrectorRows: workers.reduce((sum, row) => sum + row.pairedCorrectorRows, 0),
        workers,
      };
    },
    workCounts() {
      return accepted;
    },
    close() {
      builds[Symbol.dispose]();
    },
  };
}
