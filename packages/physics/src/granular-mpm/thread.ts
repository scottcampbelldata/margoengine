// A worker thread of a threaded granular MPM solver: its own instance of the shared granular kernel over the world's
// shared memory, on a stack region of its own, running its contiguous share of each point pass of a step
// (granular-mpm-kernel/src/lib.rs, `mpm_part`) each time the main thread raises the step's generation. A point's work
// reads only its own row and the grid, so any thread count gives the same bits.

/** The start message: the module, the world's memory, this thread's stack top, the job and control regions. */
interface Start {
  readonly module: WebAssembly.Module;
  readonly memory: WebAssembly.Memory;
  readonly stack: number;
  readonly job: number;
  readonly control: number;
  readonly index: number;
  readonly threads: number;
}

/** Control words (i32): the pass generation, workers done, workers ready, an error flag. */
const GENERATION = 0,
  DONE = 1,
  READY = 2,
  ERROR = 3;

function run(start: Start): void {
  const { exports } = new WebAssembly.Instance(start.module, { env: { memory: start.memory } });
  (exports.__stack_pointer as WebAssembly.Global).value = start.stack;
  const part = exports.mpm_part as (job: number, thread: number, threads: number) => void;
  const control = () => new Int32Array(start.memory.buffer, start.control, 4);
  Atomics.add(control(), READY, 1);
  Atomics.notify(control(), READY);
  let seen = 0;
  for (;;) {
    Atomics.wait(control(), GENERATION, seen);
    seen = Atomics.load(control(), GENERATION);
    try {
      part(start.job, start.index, start.threads);
    } catch {
      Atomics.store(control(), ERROR, 1);
    }
    Atomics.add(control(), DONE, 1);
    Atomics.notify(control(), DONE);
  }
}

const node = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;
if (typeof node === 'string') {
  const name = 'node:worker_threads';
  const { parentPort } = (await import(/* @vite-ignore */ name)) as {
    parentPort: { on(event: 'message', listener: (message: Start) => void): void } | null;
  };
  parentPort?.on('message', run);
} else {
  (globalThis as unknown as { onmessage: (event: MessageEvent<Start>) => void }).onmessage = (event) => run(event.data);
}
