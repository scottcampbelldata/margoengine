// The threaded route of the granular MPM solver, on worker threads over the world's shared memory
// (granular-mpm/thread.ts). Pass 1: each thread prepares the stress and transfer of a contiguous share of points.
// Pass 2: the sparse page is cut into one slab per thread by x index; each thread deposits every point, in point
// order, onto the nodes its slab owns, so each node sums its shares in the one-thread order, and sorts its slab's
// occupied nodes by coordinate, so the slabs' lists one after another are the one-thread list. Pass 3: each thread
// gathers a share of trial points. The grid update, whose contact impulses sum over the nodes in list order, stays on
// the calling thread. A threaded step therefore gives the one-thread bits.
import { STACK_BYTES } from '../world/memory.js';
import type { Region, SolverHost } from '../world/solver.js';
import { granularMpmError } from './errors.js';

/** The most threads a granular solver steps on. */
export const MAX_GRANULAR_THREADS = 64;
/** f64 words of a point's prepared transfer (`PREPARED` in granular-mpm-kernel/src/lib.rs). */
export const PREPARED_WORDS = 12;
/** f64 words of a job (`Job` in granular-mpm-kernel/src/lib.rs). */
const JOB_WORDS = 18;
const GENERATION = 0,
  DONE = 1,
  READY = 2,
  ERROR = 3;

/** Waits until control word `at` reaches `value`: blocking where the thread may (Node, a worker), spinning in a page. */
function waitFor(control: () => Int32Array, at: number, value: number): void {
  for (let seen = Atomics.load(control(), at); seen < value; seen = Atomics.load(control(), at)) {
    try {
      Atomics.wait(control(), at, seen, 50);
    } catch {
      // A page's main thread may not block: it spins on the load.
    }
  }
}

interface GranularWorker {
  post(message: object): void;
  end(): void;
}

/** Starts a worker on `granular-mpm/thread.ts`: a module worker in a page, a worker_threads one in Node (unreferenced). */
export async function startGranularWorker(): Promise<GranularWorker> {
  const url = new URL(/* @vite-ignore */ './granular-mpm-thread.js', import.meta.url);
  if (typeof globalThis.Worker === 'function') {
    const worker = new globalThis.Worker(url, { type: 'module' });
    return { post: (message) => worker.postMessage(message), end: () => worker.terminate() };
  }
  const name = 'node:worker_threads';
  const { Worker: NodeWorker } = (await import(/* @vite-ignore */ name)) as {
    Worker: new (url: URL) => { postMessage(message: object): void; terminate(): Promise<number>; unref(): void };
  };
  const worker = new NodeWorker(url);
  worker.unref();
  return { post: (message) => worker.postMessage(message), end: () => void worker.terminate() };
}

type Part = (job: number, thread: number, threads: number) => void;
type Compact = (active: number, slots: number, parts: number, counts: number) => number;

/** One solver's worker threads, their stacks, the job, the per-thread statuses and the prepared transfers. */
export class GranularThreads {
  readonly prepared: Region;
  private readonly job: Region;
  private readonly control: Region;
  private readonly status: Region;
  private readonly bounds: Region;
  private readonly counts: Region;
  private readonly ranges: Region;
  private generation = 0;

  constructor(
    private readonly host: SolverHost,
    private readonly workers: GranularWorker[],
    module: WebAssembly.Module,
    private readonly part: Part,
    readonly threads: number,
    count: number,
  ) {
    this.prepared = host.allocate('granular-mpm-prepared-transfers', count * PREPARED_WORDS * 8, 'f64', 1);
    this.job = host.allocate('granular-mpm-thread-job', JOB_WORDS * 8, 'f64', 1);
    this.control = host.allocate('granular-mpm-thread-control', 16, 'i32', 1);
    this.status = host.allocate('granular-mpm-thread-status', 16 * threads, 'f64', 1);
    this.bounds = host.allocate('granular-mpm-thread-bounds', 4 * threads, 'i32', 1);
    this.counts = host.allocate('granular-mpm-thread-counts', 8 * threads, 'f64', 1);
    this.ranges = host.allocate('granular-mpm-thread-ranges', 16 * threads, 'f64', 1);
    workers.forEach((worker, i) => {
      const stack = host.allocate(`granular-mpm-thread-stack-${i + 1}`, STACK_BYTES + 16, 'u8', 1);
      worker.post({
        module,
        memory: host.memory,
        stack: (stack.byteOffset + stack.byteLength) & ~15,
        job: this.job.byteOffset,
        control: this.control.byteOffset,
        index: i + 1,
        threads,
      });
    });
  }

  /**
   * Runs one pass over all points on every thread (this one as thread 0) and returns the status of the lowest failing
   * point, which is the status the one-thread loop stops on, or 0.
   */
  run(
    pass: 1 | 2 | 3 | 4 | 5,
    args: {
      points: number;
      next: number;
      count: number;
      models: number;
      modelCount: number;
      nodes: number;
      slots: number;
      control: number;
      dt: number;
      kicks: number;
      driven: number;
    },
  ): number {
    const words = new Float64Array(this.host.memory.buffer, this.job.byteOffset, JOB_WORDS);
    words.set([
      pass,
      args.points,
      args.next,
      args.count,
      args.models,
      args.modelCount,
      args.nodes,
      args.slots,
      args.control,
      args.dt,
      args.kicks,
      args.driven,
      this.prepared.byteOffset,
      this.status.byteOffset,
      this.active,
      this.bounds.byteOffset,
      this.counts.byteOffset,
      this.ranges.byteOffset,
    ]);
    const control = () => new Int32Array(this.host.memory.buffer, this.control.byteOffset, 4);
    const helpers = this.threads - 1;
    waitFor(control, READY, helpers);
    Atomics.store(control(), DONE, 0);
    this.generation++;
    Atomics.store(control(), GENERATION, this.generation);
    Atomics.notify(control(), GENERATION);
    let thrown: unknown;
    try {
      this.part(this.job.byteOffset, 0, this.threads);
    } catch (cause) {
      thrown = cause;
    }
    waitFor(control, DONE, helpers);
    if (thrown !== undefined || Atomics.load(control(), ERROR) !== 0)
      throw granularMpmError('A granular worker thread trapped; rebuild the shared module.', 'failed', thrown);
    const status = new Float64Array(this.host.memory.buffer, this.status.byteOffset, 2 * this.threads);
    // Shares are contiguous and in order, so the first share that failed holds the lowest failing point.
    for (let t = 0; t < this.threads; t++) if (status[2 * t + 1] !== 0) return status[2 * t + 1]!;
    return 0;
  }

  private active = 0;

  /**
   * Deposits onto the page in slabs (pass 2) and joins the slabs' lists; returns the occupied node count or the status
   * of the first failing slab. Run after pass 1, whose stencil x ranges set the slab bounds: equal widths over them.
   */
  deposit(args: Parameters<GranularThreads['run']>[1], active: number, compact: Compact): number {
    const memory = this.host.memory.buffer;
    const ranges = new Float64Array(memory, this.ranges.byteOffset, 2 * this.threads);
    let low = Infinity,
      high = -Infinity;
    for (let t = 0; t < this.threads; t++) {
      low = Math.min(low, ranges[2 * t]!);
      high = Math.max(high, ranges[2 * t + 1]!);
    }
    if (!(high >= low)) low = high = 0;
    const bounds = new Int32Array(memory, this.bounds.byteOffset, this.threads);
    const width = high - low + 1;
    for (let t = 1; t < this.threads; t++) bounds[t - 1] = low + Math.floor((t * width) / this.threads);
    this.active = active;
    const status = this.run(2, args);
    if (status !== 0) return status;
    return compact(active, args.slots, this.threads, this.counts.byteOffset);
  }

  /** Ends the worker threads. */
  dispose(): void {
    for (const worker of this.workers.splice(0)) worker.end();
  }
}
