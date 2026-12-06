// The loader of the native sea surface (sea-surface-kernel, Rust SIMD): stages a SpectralSea's waves and pair table in
// its own Wasm memory and evaluates points there, on the caller alone or with 2 or 4 participants splitting a batch.
// The kernel's sums are the TypeScript query's, step for step (surface.ts), so it answers with the same bits.
import { MargoError } from '@margoengine/math/errors';
import { createNativePhasePool, type NativePhasePool } from '../native-phase-pool.js';
import { MAX_MEMORY_PAGES } from '../world/memory.js';

const PAGE = 65_536;
const JOB = 16;
const CONTROL = 96;
const WORK = 128;
const WORK_WORDS = 4;
/** Numbers of a point's answer, and the points one batch call stages. */
export const SEA_OUT = 20;
export const SEA_BATCH = 4096;

/** Work by one native participant in the last accepted call: points, linear wave terms, pair terms and lane terms. */
export interface SeaNativeWorkerWork {
  readonly points: number;
  /** Linear wave terms (a wave at a point; a choppy sea's label steps included). */
  readonly waves: number;
  /** Bound-wave pair terms (b (b + 1) / 2 a point at order 2). */
  readonly pairs: number;
  /** Pair terms done two to an f64x2 lane (an odd row's last pair is scalar). */
  readonly lanes: number;
}

/** Native work of a {@link SpectralSea} loaded with `SpectralSea.load`, its caller in slot zero. */
export interface SeaNativeWork extends SeaNativeWorkerWork {
  readonly threads: number;
  readonly workers: readonly SeaNativeWorkerWork[];
}

/** The waves a native sea stages (the SpectralSea's own arrays). */
export interface SeaKernelState {
  readonly amp: Float64Array;
  readonly kx: Float64Array;
  readonly kz: Float64Array;
  readonly k: Float64Array;
  readonly omega: Float64Array;
  readonly phase: Float64Array;
  /** A sea riding a current (`ride`): each wave's Doppler shift k . U, rad/s. */
  readonly doppler?: Float64Array;
  /** A sea over a current varying along one direction (`ride` with stations): surface.ts `rideTables`'s block. */
  readonly varying?: Float64Array;
  readonly coth: Float64Array;
  readonly lift: Float64Array;
  readonly count: number;
  readonly pairs: Float64Array;
  readonly bound: number;
  readonly depth: number;
  readonly chop: number;
  /** A sea's `across` grid: its corner, spacing, nodes and each node's amplitude of each wave over the wave's. */
  readonly across?: {
    readonly x0: number;
    readonly z0: number;
    readonly dx: number;
    readonly dz: number;
    readonly nx: number;
    readonly nz: number;
    readonly ratios: Float64Array;
  };
}

export interface SeaKernel {
  /**
   * Makes room for a sea of up to `waves` waves, `bound` paired ones, `grid` node amplitudes (`across`) and a ride:
   * 0 none, 1 a uniform current (the waves' Doppler shifts and phases), 2 or more the stations of a varying current
   * (its tables and the place's rows); throws before anything changes.
   */
  reserve(waves: number, bound: number, grid?: number, ride?: number): void;
  stage(state: SeaKernelState): void;
  /** Three numbers a point (x, z, y), SEA_BATCH points at most. */
  readonly points: () => Float64Array;
  /** SEA_OUT numbers a point. */
  readonly out: () => Float64Array;
  /**
   * Runs `mode` (0 surface, 1 height, 2 pressure, 3 water) over `count` staged points; `parallel` uses the helpers,
   * `keep` adds this call's work to the last one's (a batch in several calls).
   */
  run(mode: number, count: number, t: number, parallel: boolean, keep?: boolean): void;
  workCounts(): SeaNativeWork;
  [Symbol.dispose](): void;
}

const fault = (code: 'failed' | 'unsupported' | 'state', fix: string, cause?: unknown): MargoError =>
  Object.assign(new MargoError(code, `Invalid sea. ${fix} See https://margoengine.com/errors#physics-sea`), { cause });

async function loadModule(shared: boolean, signal?: AbortSignal): Promise<WebAssembly.Module> {
  const url = shared
    ? new URL(/* @vite-ignore */ './sea-surface-kernel-shared.wasm?no-inline', import.meta.url)
    : new URL(/* @vite-ignore */ './sea-surface-kernel.wasm?no-inline', import.meta.url);
  try {
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      return await WebAssembly.compile(await readFile(url, { signal }));
    }
    const response = await fetch(url, { signal });
    if (!response.ok)
      throw fault('failed', `The native sea asset returned HTTP ${response.status}; serve the shipped Wasm file.`);
    return await WebAssembly.compile(await response.arrayBuffer());
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw fault('failed', 'Load the native sea asset in a Wasm SIMD runtime, or use `new SpectralSea`.', cause);
  }
}

export async function loadSeaKernel({
  threads = 1,
  signal,
}: {
  threads?: number;
  signal?: AbortSignal;
} = {}): Promise<SeaKernel> {
  signal?.throwIfAborted();
  if (threads !== 1 && threads !== 2 && threads !== 4)
    throw fault('unsupported', `A native sea runs on 1, 2 or 4 participants (got ${threads}); pass one of them.`);
  const shared = threads > 1;
  const module = await loadModule(shared, signal);
  signal?.throwIfAborted();
  // Low memory: the job, control and work records; then a 64 KiB stack for each participant; then the batch.
  const pointsAt = (threads + 1) * PAGE,
    outAt = pointsAt + 3 * SEA_BATCH * 8,
    wavesAt = outAt + SEA_OUT * SEA_BATCH * 8;
  let memory: WebAssembly.Memory;
  let exports: WebAssembly.Exports;
  try {
    memory = new WebAssembly.Memory({ initial: Math.ceil(wavesAt / PAGE), maximum: MAX_MEMORY_PAGES, shared });
    exports = new WebAssembly.Instance(module, { env: { memory } }).exports;
  } catch (cause) {
    throw fault('failed', 'Run native sea helpers in Node or an isolated browser worker, or choose threads: 1.', cause);
  }
  const { __stack_pointer: stack, sea_surface_thread_phase: phase, sea_surface_stage: prepare } = exports;
  if (!(stack instanceof WebAssembly.Global) || typeof phase !== 'function' || typeof prepare !== 'function')
    throw fault('failed', 'Serve the matching native sea assets with their point evaluation export.');
  stack.value = 2 * PAGE;
  let pool: NativePhasePool | undefined;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    pool?.close();
  }
  try {
    if (shared) {
      pool = await createNativePhasePool(threads, {
        subject: 'Sea surface',
        phaseExport: 'sea_surface_thread_phase',
        phase: 'surface sums',
        signal,
      });
      pool.init({
        memory,
        module,
        job: JOB,
        control: CONTROL,
        stackTops: Array.from({ length: threads - 1 }, (_, i) => (i + 3) * PAGE),
      });
    }
    signal?.addEventListener('abort', close, { once: true });
    signal?.throwIfAborted();
  } catch (cause) {
    close();
    signal?.throwIfAborted();
    throw fault(
      'failed',
      'Start native sea helpers in Node or an isolated browser worker, or choose threads: 1.',
      cause,
    );
  }
  // Views over the memory, made again after it grows.
  let buffer: ArrayBufferLike | undefined;
  let numbers = new Float64Array(0),
    words = new Uint32Array(0),
    pointsView = numbers,
    outView = numbers;
  const view = () => {
    if (buffer !== memory.buffer) {
      buffer = memory.buffer;
      numbers = new Float64Array(buffer);
      words = new Uint32Array(buffer);
      pointsView = new Float64Array(buffer, pointsAt, 3 * SEA_BATCH);
      outView = new Float64Array(buffer, outAt, SEA_OUT * SEA_BATCH);
    }
  };
  const accepted = new Float64Array(WORK_WORDS * threads);
  let pairsAt = wavesAt,
    scratchAt = wavesAt,
    staged = false;
  // The waves' nine rows (the ninth, each wave's 1 + e^(-2 k D), written by the kernel's `sea_surface_stage`), the pair
  // table, a grid's header and node amplitudes, and per participant the paired waves' cos and sin (and with a grid the
  // place's amplitudes, shares and slopes); riding a uniform current, its kind and the Doppler shifts and per participant
  // the phases at the job's time; over a varying current with m stations, its block and per participant the place's
  // amplitudes, shares and slopes and its kx, kz, k, sigma, coth, lift and phases.
  const need = (waves: number, bound: number, grid: number, ride: number) =>
    wavesAt +
    8 *
      (9 * waves +
        3 * bound * (bound + 1) +
        (grid > 0 ? 6 + grid : 0) +
        (ride === 1 ? 1 + waves : ride > 1 ? 8 + 3 * ride + 3 * waves + 3 * ride * waves : 0) +
        (2 * bound + (grid > 0 || ride > 1 ? 4 * waves : 0) + (ride === 1 ? waves : ride > 1 ? 7 * waves : 0)) *
          threads);
  const kernel: SeaKernel = {
    reserve(waves, bound, grid = 0, ride = 0) {
      const bytes = need(waves, bound, grid, ride),
        pages = Math.ceil(bytes / PAGE),
        have = memory.buffer.byteLength / PAGE;
      if (pages <= have) return;
      if (pages > MAX_MEMORY_PAGES)
        throw fault('unsupported', 'A native sea this large does not fit Wasm memory; pass fewer waves, or order 1.');
      try {
        memory.grow(pages - have);
      } catch (cause) {
        throw fault('unsupported', 'The native sea could not grow its memory; pass fewer waves, or order 1.', cause);
      }
    },
    stage(state) {
      const { count: n, bound: b, across, doppler, varying } = state,
        nodes = across ? across.nx * across.nz : 0;
      kernel.reserve(n, b, nodes * n, doppler ? 1 : varying ? varying[1]! : 0);
      view();
      const rows = [state.amp, state.kx, state.kz, state.k, state.omega, state.phase, state.coth, state.lift];
      for (const [r, row] of rows.entries()) numbers.set(row.subarray(0, n), wavesAt / 8 + r * n);
      pairsAt = wavesAt + 72 * n;
      const size = (b * (b + 1)) / 2;
      numbers.set(state.pairs.subarray(0, 6 * size), pairsAt / 8);
      const gridAt = pairsAt + 48 * size;
      scratchAt = gridAt;
      if (across) {
        numbers.set([across.nx, across.nz, across.x0, across.z0, across.dx, across.dz], gridAt / 8);
        numbers.set(across.ratios.subarray(0, nodes * n), gridAt / 8 + 6);
        scratchAt = gridAt + 8 * (6 + nodes * n);
      }
      // A ride's block starts with its kind: 1 a uniform current's Doppler shifts, 2 a varying current's tables.
      const rideAt = doppler || varying ? scratchAt : 0;
      if (doppler) {
        numbers[rideAt / 8] = 1;
        numbers.set(doppler.subarray(0, n), rideAt / 8 + 1);
        scratchAt = rideAt + 8 * (1 + n);
      } else if (varying) {
        numbers.set(varying, rideAt / 8);
        scratchAt = rideAt + 8 * varying.length;
      }
      const job = JOB / 8;
      numbers[job] = 0;
      numbers[job + 1] = state.chop;
      numbers[job + 2] = state.depth;
      words.set(
        [wavesAt, pairsAt, pointsAt, outAt, scratchAt, WORK, n, b, 0, 0, across ? gridAt : 0, rideAt],
        JOB / 4 + 6,
      );
      if ((prepare as (job: number) => number)(JOB) !== 0)
        throw fault('failed', 'Use the matching native sea Wasm and staging layout.');
      staged = true;
    },
    points: () => (view(), pointsView),
    out: () => (view(), outView),
    run(mode, count, t, parallel, keep = false) {
      if (closed) throw fault('state', 'This native sea was disposed; load a new one with SpectralSea.load.');
      if (!staged || !(count >= 1 && count <= SEA_BATCH)) throw fault('state', 'Stage the sea and its points first.');
      view();
      numbers[JOB / 8] = t;
      words[JOB / 4 + 14] = count;
      words[JOB / 4 + 15] = mode;
      const parts = parallel && pool ? threads : 1,
        work = WORK / 8;
      numbers.fill(0, work, work + WORK_WORDS * parts);
      let status: number;
      try {
        const leader = () => phase(JOB, 0, 0, parts) as number;
        status = parts > 1 ? pool!.phase(0, leader) : leader();
      } catch (cause) {
        throw fault('failed', 'Use matching native sea workers and Wasm, or choose threads: 1.', cause);
      }
      if (status !== 0) throw fault('failed', 'Use the matching native sea Wasm and staging layout.');
      if (!keep) accepted.fill(0);
      for (let i = 0; i < WORK_WORDS * parts; i++) accepted[i]! += numbers[work + i]!;
    },
    workCounts() {
      const workers = Array.from({ length: threads }, (_, part) => ({
        points: accepted[part * WORK_WORDS]!,
        waves: accepted[part * WORK_WORDS + 1]!,
        pairs: accepted[part * WORK_WORDS + 2]!,
        lanes: accepted[part * WORK_WORDS + 3]!,
      }));
      const total = (key: keyof SeaNativeWorkerWork) => workers.reduce((sum, w) => sum + w[key], 0);
      return {
        threads,
        points: total('points'),
        waves: total('waves'),
        pairs: total('pairs'),
        lanes: total('lanes'),
        workers,
      };
    },
    [Symbol.dispose]: close,
  };
  return kernel;
}
