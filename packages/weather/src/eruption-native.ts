import { MargoError } from '@margoengine/math/errors';

const PAGE = 65_536;
const INPUT = 2 * PAGE;
const INPUT_WORDS = 11;
const OUTPUT = INPUT + INPUT_WORDS * Float64Array.BYTES_PER_ELEMENT;
const HEADER = 3;
const ROW = 9;
const ROW_CAPACITY = 200_001;
const OUTPUT_WORDS = HEADER + ROW * ROW_CAPACITY;
const MIN_PAGES = Math.ceil((OUTPUT + OUTPUT_WORDS * Float64Array.BYTES_PER_ELEMENT) / PAGE);

interface Exports {
  readonly __stack_pointer: WebAssembly.Global;
  eruption_profile(input: number, output: number, capacity: number): number;
}

const loadError = (fix: string, cause?: unknown) =>
  Object.assign(new MargoError('failed', fix + ' See https://margoengine.com/errors#weather-eruption'), { cause });

/** Load the optional native axis integrator. The borrowed memory is private scratch for the synchronous profile call. */
export async function loadEruptionNative(signal?: AbortSignal): Promise<{
  readonly run: (params: readonly number[]) => { readonly count: number; readonly rows: Float64Array };
}> {
  signal?.throwIfAborted();
  try {
    const url = new URL(/* @vite-ignore */ './eruption-kernel.wasm?no-inline', import.meta.url);
    let bytes: BufferSource;
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      bytes = await readFile(url, { signal });
    } else {
      const response = await fetch(url, { signal });
      if (!response.ok)
        throw loadError(`Eruption Wasm HTTP ${response.status}. Serve eruption-kernel.wasm beside the weather entry.`);
      bytes = await response.arrayBuffer();
    }
    const module = await WebAssembly.compile(bytes);
    signal?.throwIfAborted();
    const memory = new WebAssembly.Memory({ initial: MIN_PAGES, maximum: 65_536 });
    const kernel = new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports;
    if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.eruption_profile !== 'function')
      throw loadError('Serve the eruption kernel built for this weather package version.');
    kernel.__stack_pointer.value = PAGE;
    return {
      run(params) {
        new Float64Array(memory.buffer, INPUT, INPUT_WORDS).set(params);
        const count = kernel.eruption_profile(INPUT, OUTPUT, ROW_CAPACITY);
        if (count > ROW_CAPACITY) throw loadError('Rebuild and serve the eruption kernel with the package ABI.');
        const words = count > 0 ? HEADER + count * ROW : 0;
        return { count, rows: new Float64Array(memory.buffer, OUTPUT, words) };
      },
    };
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw loadError(
      'Use a browser or Node with Wasm SIMD and serve eruption-kernel.wasm beside the weather entry.',
      cause,
    );
  }
}
