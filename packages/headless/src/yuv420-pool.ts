// Node only: the sharp 4:2:0 conversion (yuv420.ts) on worker threads, so a film's frames convert on every core while
// the encoder reads them in order. A 1080p frame with much fine colour detail takes seconds on one core.
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { rangeError } from '../../shared/errors.js';
import type { Yuv420Options } from './yuv420.js';

interface Job {
  resolve: (bytes: Uint8Array) => void;
  reject: (error: unknown) => void;
}

/** Workers converting RGBA frames to I420 bytes (`i420Bytes(toYuv420(...))`), one frame per worker at a time. */
export class Yuv420Pool {
  readonly size: number;
  #workers: Worker[] = [];
  #idle: Worker[] = [];
  #waiting: { message: unknown; transfer: ArrayBuffer[]; job: Job }[] = [];
  #jobs = new Map<Worker, Job>();
  #closed = false;

  /** `size` workers; default one fewer than the machine's parallelism, at least one. */
  constructor(size = Math.max(1, availableParallelism() - 1)) {
    if (!Number.isInteger(size) || size < 1)
      throw rangeError(`Yuv420Pool needs a whole number of workers, got ${size}`, 'headless');
    this.size = size;
  }

  #spawn(): Worker {
    // The worker imports this package's built yuv420 entry, beside this module (the name is built at run time, so the
    // bundler leaves it alone); `eval` code is CommonJS, where import() of a file URL works.
    const url = new URL('./' + ['yuv420', 'js'].join('.'), import.meta.url).href,
      worker = new Worker(
        `const { parentPort } = require('node:worker_threads');
const ready = import(${JSON.stringify(url)});
parentPort.on('message', async ({ rgba, width, height, options }) => {
  const { i420Bytes, toYuv420 } = await ready, bytes = i420Bytes(toYuv420(rgba, width, height, options));
  parentPort.postMessage(bytes, [bytes.buffer]);
});`,
        { eval: true },
      );
    worker.on('message', (bytes: Uint8Array) => this.#done(worker, undefined, bytes));
    worker.on('error', (error) => this.#done(worker, error));
    worker.unref();
    this.#workers.push(worker);
    return worker;
  }

  #done(worker: Worker, error: unknown, bytes?: Uint8Array) {
    const job = this.#jobs.get(worker);
    this.#jobs.delete(worker);
    if (error !== undefined) {
      this.#workers = this.#workers.filter((w) => w !== worker);
      job?.reject(error);
    } else {
      job?.resolve(bytes!);
      this.#idle.push(worker);
    }
    this.#next();
  }

  #next() {
    while (this.#waiting.length && (this.#idle.length || this.#workers.length < this.size)) {
      const worker = this.#idle.pop() ?? this.#spawn(),
        { message, transfer, job } = this.#waiting.shift()!;
      this.#jobs.set(worker, job);
      worker.ref();
      worker.postMessage(message, transfer);
    }
    for (const worker of this.#idle) worker.unref();
  }

  /** The I420 bytes of one RGBA frame. `rgba` is copied, so the caller may reuse it at once. */
  convert(rgba: Uint8Array, width: number, height: number, options: Yuv420Options = {}): Promise<Uint8Array> {
    if (this.#closed) return Promise.reject(rangeError('Yuv420Pool is closed', 'headless'));
    const copy = rgba.slice();
    return new Promise<Uint8Array>((resolve, reject) => {
      this.#waiting.push({
        message: { rgba: copy, width, height, options },
        transfer: [copy.buffer as ArrayBuffer],
        job: { resolve, reject },
      });
      this.#next();
    });
  }

  /** Stops every worker; pending conversions reject. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const { job } of this.#waiting.splice(0)) job.reject(rangeError('Yuv420Pool closed', 'headless'));
    await Promise.all(this.#workers.map((w) => w.terminate()));
    this.#workers = [];
    this.#idle = [];
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

/**
 * The I420 bytes of `frames`, in order, converted `pool.size` at a time ahead of the reader. Each frame's data is
 * copied when it is read, so a producer may reuse its buffer.
 */
export async function* yuv420Frames(
  frames:
    | AsyncIterable<{ width: number; height: number; data: Uint8Array }>
    | Iterable<{ width: number; height: number; data: Uint8Array }>,
  pool: Yuv420Pool,
  options: Yuv420Options = {},
): AsyncGenerator<Uint8Array> {
  const ahead: Promise<Uint8Array>[] = [];
  try {
    for await (const frame of frames) {
      ahead.push(pool.convert(frame.data, frame.width, frame.height, options));
      if (ahead.length >= pool.size * 2) yield await ahead.shift()!;
    }
    while (ahead.length) yield await ahead.shift()!;
  } finally {
    for (const pending of ahead) pending.catch(() => {});
  }
}
